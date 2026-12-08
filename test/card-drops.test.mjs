// Surprise cards for DJs back after a while (lib/card-drops.js), lost cards
// turning up again (lib/lost-cards.js), and the fixed-length lists
// (lib/trimmed-list.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const drops = require("../lib/card-drops.js");
const { createLostCards } = require("../lib/lost-cards.js");
const { trimmedList } = require("../lib/trimmed-list.js");

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const NOW = 1800000000000;
const flush = () => new Promise((resolve) => setImmediate(resolve));

// A database in memory: paths, update(), once("value"), and the two queries used.
function fakeDb(data = {}, o = {}) {
  const get = (path) => path.split("/").filter(Boolean).reduce((v, k) => (v == null ? undefined : v[k]), data);
  const put = (path, val) => {
    const keys = path.split("/").filter(Boolean);
    let at = data;
    keys.slice(0, -1).forEach((k) => { at = at[k] = at[k] && typeof at[k] === "object" ? at[k] : {}; });
    at[keys[keys.length - 1]] = val;
  };
  const snap = (val, key) => ({
    key, val: () => (val === undefined ? null : val),
    forEach: (fn) => Object.keys(val || {}).sort().forEach((k) => fn(snap(val[k], k)))
  });
  const ref = (path = "") => {
    let filter = null;
    const q = {
      once: async () => {
        if (o.refuse && o.refuse.test(path)) throw new Error("permission denied");
        let v = get(path);
        if (filter) v = filter(v || {});
        return snap(v, path.split("/").pop());
      },
      update: async (part) => {
        if (o.refuse && o.refuse.test(path)) throw new Error("permission denied");
        Object.keys(part).forEach((k) => put(path ? path + "/" + k : k, part[k]));
      },
      orderByChild: (child) => ({
        startAt: (from) => { filter = (v) => Object.fromEntries(Object.entries(v).filter(([, c]) => c[child] >= from)); return q; },
        equalTo: (want) => ({
          limitToLast: (n) => {
            filter = (v) => Object.fromEntries(Object.entries(v).filter(([, c]) => c[child] === want).sort().slice(-n));
            return q;
          }
        })
      })
    };
    return q;
  };
  return { ref, data };
}

const here = (extra) => Object.assign({ status: true, idle: { isIdle: false } }, extra);

function setup(o = {}) {
  let now = o.now || NOW;
  const db = fakeDb(o.data || { cardDrops: { seeded: 1, djs: {} } }, o);
  const timers = [], printed = [], logs = [];
  const room = {
    botid: "bot",
    users: o.users || { ana: here({ username: "Ana" }), ben: here({ username: "Ben" }), bot: here({ hostbot: true }) },
    song: null
  };
  let rolls = o.rolls ? o.rolls.slice() : null;
  const d = drops.createCardDrops(room, {
    db: () => db,
    now: () => now,
    print: (entry, opts) => { printed.push(opts); d.printed({ djid: room.song.djid }, opts.kind); return Promise.resolve(); },
    random: () => (rolls && rolls.length ? rolls.shift() : 0),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
    log: (...a) => logs.push(a.join(" ")),
    enabled: o.enabled,
    isRookie: o.rookie === undefined ? undefined : async () => o.rookie
  });
  // a song by `djid`, begun now, of `secs`
  const play = (djid, secs = 200) => {
    room.song = { djid, started: now, duration: secs };
    return d.started(room.song);
  };
  const fire = () => { const t = timers[timers.length - 1]; if (t && t.fn) { const fn = t.fn; t.fn = null; fn(); } };
  return { d, db, room, timers, printed, logs, play, fire, at: (t) => { now = t; }, now: () => now, ready: o.load === false ? null : d.load() };
}

test("card drops: green is on the site, tab open, not idle, and not the bot", () => {
  assert.equal(drops.isGreen(here()), true);
  assert.equal(drops.isGreen({ status: true }), true, "no idle report yet");
  assert.equal(drops.isGreen(here({ idle: { isIdle: true } })), false);
  assert.equal(drops.isGreen({ status: false }), false);
  assert.equal(drops.isGreen(here({ hostbot: true })), false);
  assert.equal(drops.greens({ a: here(), b: { status: false }, c: here() }), 2);
});

test("card drops: the chance is highest on the first songs back and fades", () => {
  const r = drops.RULES;
  const first = drops.chance(r.expect.long, 0, r.lead);
  const hourIn = drops.chance(r.expect.long, HOUR, HOUR + r.lead);
  const late = drops.chance(r.expect.long, 3 * HOUR, 3 * HOUR + r.lead);
  assert.ok(first > 0.15 && first < 0.4, "a real chance on the first song: " + first);
  assert.ok(hourIn < first / 2 && late < hourIn / 4, "fading: " + [first, hourIn, late]);
  assert.ok(drops.chance(r.expect.away, 0, r.lead) < first, "shorter absences: smaller");
  const visit = drops.chance(r.expect.long, 0, 10 * HOUR);
  assert.ok(Math.abs(visit - (1 - Math.exp(-r.expect.long))) < 0.01, "a whole visit adds up to what's expected");
});

test("card drops: a new DJ's first song may print a card mid-song, greeted by name", async () => {
  const s = setup({ rolls: [0.01, 0.5] });
  await s.ready;
  const delay = s.play("ana", 200);
  assert.ok(delay >= 20000 && delay <= 180000, "in the middle of the song: " + delay);
  assert.equal(s.db.data.cardDrops.djs.ana.gap, -1, "never DJ'd: saved as -1");
  s.at(NOW + delay);
  s.fire();
  assert.equal(s.printed.length, 1);
  assert.equal(s.printed[0].kind, "surprise");
  assert.equal(s.printed[0].say, "Welcome to the decks, Ana! A surprise trading card has been printed.");
  assert.equal(Object.values(s.db.data.cardDrops.djs.ana.cards)[0], "surprise", "counted toward Ana's caps");
});

test("card drops: a regular (played two days ago) gets no draw at all", async () => {
  const s = setup({ data: { cardDrops: { seeded: 1, djs: { ana: { last: NOW - 2 * DAY, back: NOW - 2 * DAY, gap: 0 } } } } });
  await s.ready;
  assert.equal(s.play("ana"), null);
  assert.equal(s.timers.length, 0);
  assert.equal(s.db.data.cardDrops.djs.ana.last, NOW, "the visit is still noted");
});

test("card drops: back after 4 days: a new visit; songs within it keep the visit", async () => {
  const s = setup({ data: { cardDrops: { seeded: 1, djs: { ana: { last: NOW - 4 * DAY, back: NOW - 5 * DAY, gap: 0 } } } } });
  await s.ready;
  s.play("ana");
  const rec = s.d.record("ana");
  assert.deepEqual([rec.back, rec.gap], [NOW, 4 * DAY]);
  s.at(NOW + 20 * MIN);
  s.play("ana");
  assert.deepEqual([s.d.record("ana").back, s.d.record("ana").last], [NOW, NOW + 20 * MIN], "same visit");
  s.at(NOW + 5 * HOUR);
  s.play("ana");
  assert.deepEqual([s.d.record("ana").back, s.d.record("ana").gap], [NOW + 5 * HOUR, 5 * HOUR - 20 * MIN], "a new visit, but not an absence");
  assert.equal(s.play("ana"), null, "so no draw");
});

test("card drops: the card waits for the middle of the song, and a skip cancels it", async () => {
  const s = setup({ rolls: [0, 0] });
  await s.ready;
  s.play("ana");
  s.at(NOW + 30000);
  s.play("ben"); // ana's song skipped: ben's starts (and ben is new too)
  assert.equal(s.timers[0].fn, null, "ana's card is cancelled");
  s.room.song = { djid: "ana", started: 1, duration: 200 };
  s.fire();
  assert.equal(s.printed.length, 0, "ben's draw finds a song that isn't his own");
});

test("card drops: only while the DJ is green, and with someone to grab it", async () => {
  const away = setup({ rolls: [0, 0], data: { cardDrops: { seeded: 1, djs: { ana: { last: NOW - 5 * DAY, back: 0, gap: 0 } } } } });
  await away.ready;
  away.play("ana");
  away.room.users.ana.idle.isIdle = true;
  away.fire();
  assert.equal(away.printed.length, 0);
  assert.match(away.logs[0], /the DJ isn't green/);

  const alone = setup({ rolls: [0, 0], users: { ana: here({ username: "Ana" }), ben: { status: false } },
    data: { cardDrops: { seeded: 1, djs: { ana: { last: NOW - 5 * DAY, back: 0, gap: 0 } } } } });
  await alone.ready;
  alone.play("ana");
  alone.fire();
  assert.equal(alone.printed.length, 0);
  assert.match(alone.logs[0], /nobody else is green/);

  const longGone = setup({ rolls: [0, 0], users: { ana: here({ username: "Ana" }) },
    data: { cardDrops: { seeded: 1, djs: { ana: { last: NOW - 40 * DAY, back: 0, gap: 0 } } } } });
  await longGone.ready;
  longGone.play("ana");
  longGone.fire();
  assert.equal(longGone.printed.length, 1, "back after a month: theirs even alone");
  assert.match(longGone.printed[0].say, /^Welcome back, Ana! It's been a while/);
});

test("card drops: 2 a day and 6 a month per DJ, fresh-track cards included", () => {
  const cards = (times) => Object.fromEntries(times.map((t, i) => [String(t), i % 2 ? "fresh" : "surprise"]));
  const rec = (c) => ({ last: NOW - 5 * DAY, back: NOW, gap: 5 * DAY, cards: c });
  const users = { ana: here(), ben: here() };
  assert.equal(drops.blocker(rec({}), users, "ana", NOW, 0), "");
  assert.equal(drops.blocker(rec(cards([NOW - HOUR, NOW - 2 * HOUR])), users, "ana", NOW, 0), "2 today");
  const month = cards([1, 2, 3, 4, 5, 6].map((d) => NOW - d * 2 * DAY));
  assert.equal(drops.blocker(rec(month), users, "ana", NOW, 0), "6 this month");
  assert.equal(drops.blocker(rec(cards([NOW - 31 * DAY])), users, "ana", NOW, 0), "", "older than 30 days: forgotten");
  assert.equal(drops.blocker(rec({}), users, "ana", NOW, NOW - 5 * MIN), "a card was just printed", "the room's gap");
  assert.equal(drops.blocker(Object.assign(rec({}), { back: NOW - 5 * HOUR }), users, "ana", NOW, 0), "back too long ago");
});

test("card drops: fresh-track cards are counted, !printcard's aren't", () => {
  const s = setup();
  s.d.printed({ djid: "ana" }, "fresh");
  s.d.printed({ djid: "ana" }, "");
  s.d.printed({ djid: "ana" }, "fresh");
  const kept = s.db.data.cardDrops.djs.ana.cards;
  assert.deepEqual(Object.values(kept), ["fresh", "fresh"], "two in one millisecond are both kept");
  assert.equal(s.d.lastAuto(), NOW, "and keep the room's gap");
});

test("card drops: the first start reads the play log once, so nobody's 'new' on day one", async () => {
  const s = setup({ data: { playLog: {
    p1: { djid: "ana", w: NOW - 2 * DAY }, p2: { djid: "ana", w: NOW - HOUR }, p3: { djid: "ben", w: NOW - 10 * DAY }, old: { djid: "cy", w: NOW - 60 * DAY }
  } }, load: false });
  await s.d.load();
  const saved = s.db.data.cardDrops;
  assert.equal(saved.seeded, NOW);
  assert.deepEqual(saved.djs.ana, { last: NOW - HOUR, back: NOW - HOUR, gap: 0 });
  assert.equal(saved.djs.ben.last, NOW - 10 * DAY);
  assert.equal(saved.djs.cy, undefined, "not in the last month: counts as long gone");
  assert.equal(s.play("ana"), null, "ana played an hour ago: no draw");
});

test("card drops: unreadable records or play log: no surprise cards, logged, nothing breaks", async () => {
  const s = setup({ refuse: /^cardDrops/, load: false });
  await s.d.load();
  assert.match(s.logs[0], /couldn't read cardDrops/);
  assert.equal(s.play("ana"), null);

  const p = setup({ data: {}, refuse: /^playLog/, load: false });
  await p.d.load();
  assert.match(p.logs[0], /couldn't read the play log/);
  assert.equal(p.play("ana"), null, "not seeded: nobody's judged new");
});

test("card drops: off (CARD_DROPS=false) still notes visits, and never draws; the bot's own songs are skipped", async () => {
  const s = setup({ enabled: false });
  await s.ready;
  assert.equal(s.play("ana"), null);
  assert.equal(s.d.record("ana").gap, -1);
  const b = setup();
  await b.ready;
  assert.equal(b.play("bot"), null);
  assert.equal(b.d.record("bot"), null);
});

// lost cards
function lostSetup(o = {}) {
  let now = NOW;
  const cards = o.cards || {
    old1: { owner: false, date: NOW - 3 * DAY }, old2: { owner: false, date: NOW - DAY },
    mine: { owner: "eve", date: NOW - DAY }, fresh: { owner: false, date: NOW - 2 * MIN }
  };
  const db = fakeDb({ cards }, o);
  const offered = [], timers = [], logs = [];
  let up = o.up || null, upFake = 0, last = o.lastAuto || 0;
  const users = o.users || { a: here(), b: here(), c: here() };
  const lost = createLostCards({ users }, {
    db: () => db,
    now: () => now,
    // the card's "up since" on the real clock, as lib/cards.js keeps it, moved along with the fake one
    cards: { offer: (id) => { offered.push(id); up = id; upFake = now; }, forGrabs: () => up, upAt: () => Date.now() - (now - upFake) },
    drops: { lastAuto: () => last, noteAuto: (at) => { last = at; } },
    random: () => 0.5,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); },
    log: (...a) => logs.push(a.join(" ")),
    enabled: o.enabled
  });
  return { lost, offered, timers, logs, users, last: () => last, at: (t) => { now = t; } };
}

test("lost cards: with 3 green, an unclaimed card turns up (not one just printed, not one with an owner)", async () => {
  const s = lostSetup();
  assert.equal(await s.lost.check(), true);
  assert.ok(["old1", "old2"].includes(s.offered[0]), s.offered[0]);
  assert.equal(s.last(), NOW, "it counts toward the room's gap");
  assert.equal(await s.lost.check(), false, "not again straight away");
});

test("lost cards: fewer than 3 green, nothing; nothing unclaimed, nothing", async () => {
  const s = lostSetup({ users: { a: here(), b: here(), c: here({ idle: { isIdle: true } }) } });
  assert.equal(await s.lost.check(), false);
  const none = lostSetup({ cards: { mine: { owner: "eve", date: 1 } } });
  assert.equal(await none.lost.check(), false);
  assert.equal(none.offered.length, 0);
});

test("lost cards: at most 4 a day, and a random wait of at least 30 minutes", async () => {
  const s = lostSetup();
  for (let i = 0; i < 6; i++) {
    s.at(NOW + i * HOUR);
    await s.lost.check();
  }
  assert.equal(s.offered.length, 4);
  s.at(NOW + 25 * HOUR);
  assert.equal(await s.lost.check(), true, "a day later, again");
  s.lost.start();
  assert.ok(s.timers[0].ms >= 30 * MIN && s.timers[0].ms < 2 * HOUR, String(s.timers[0].ms));
  const off = lostSetup({ enabled: false });
  off.lost.start();
  assert.equal(off.timers.length, 0, "CARD_DROPS=false: never");
});

test("lost cards: a quiet room is checked again in 5–15 minutes; a shown card waits the long way", async () => {
  const s = lostSetup({ users: { a: here() } });
  s.lost.start();
  s.timers[0].fn();
  await flush(); await flush();
  assert.ok(s.timers[1].ms >= 5 * MIN && s.timers[1].ms <= 15 * MIN, String(s.timers[1].ms));
  s.users.b = here(); s.users.c = here();
  s.timers[1].fn();
  await flush(); await flush();
  assert.equal(s.offered.length, 1);
  assert.ok(s.timers[2].ms >= 30 * MIN, String(s.timers[2].ms));
});

test("lost cards: an unreadable card list is logged, and nothing shown", async () => {
  const s = lostSetup({ refuse: /^cards/ });
  assert.equal(await s.lost.check(), false);
  assert.match(s.logs[0], /couldn't look for one/);
});

test("trimmed list: keeps the newest `max`, oldest removed first", async () => {
  const ref = (path) => ({ path });
  const listeners = {}, removed = [];
  let n = 0;
  const db = { ref: (path) => Object.assign(ref(path), {
    on: (ev, fn) => { listeners[ev] = fn; },
    push: () => { const key = "k" + ++n; const p = Promise.resolve(); return Object.assign(p, { key }); },
    child: (key) => ({ remove: () => removed.push(key) })
  }) };
  const list = trimmedList(db, "songHistory", 2, () => {});
  ["k3", "k1", "k2"].forEach((key) => listeners.child_added({ key }));
  assert.equal(await list.add({ a: 1 }), "k1");
  assert.deepEqual(removed, ["k1"], "three kept, two allowed: the oldest goes");
  listeners.child_removed({ key: "k1" });
  listeners.child_added({ key: "k4" }); // what the push brings back
  await list.add({ a: 2 });
  assert.deepEqual(removed, ["k1", "k2"]);
});

test("card drops: who else has played this week (for lib/card-rules.js)", async () => {
  const s = setup({ data: { cardDrops: { seeded: 1, djs: {
    ana: { last: NOW - DAY, back: 0, gap: 0 }, ben: { last: NOW - 2 * DAY, back: 0, gap: 0 },
    cy: { last: NOW - 9 * DAY, back: 0, gap: 0 }, bot: { last: NOW, back: 0, gap: 0 }
  } } } });
  await s.ready;
  assert.equal(s.d.othersActive("ana"), 1, "ben; not cy (9 days ago), not the bot");
  assert.equal(s.d.othersActive("dee"), 2);
});

test("card drops: a DJ's first song ever, never carded: their rookie card, certainly, even right after another card", async () => {
  const s = setup({ rookie: true, rolls: [0.99, 0.5] });
  await s.ready;
  s.d.noteAuto(NOW - MIN); // a card a minute ago
  const delay = await s.play("ana");
  assert.ok(delay >= 20000, "scheduled mid-song although the draw's roll was 0.99: " + delay);
  s.at(NOW + delay);
  s.fire();
  assert.equal(s.printed.length, 1);
  assert.equal(s.printed[0].say, "Welcome to the decks, Ana! Here's your rookie card.");
});

test("card drops: a first song by someone already carded is the usual draw; a skipped one is nothing", async () => {
  const s = setup({ rookie: false, rolls: [0.99] });
  await s.ready;
  assert.equal(await s.play("ana"), null, "the usual draw, lost");
  const k = setup({ rookie: true });
  await k.ready;
  const p = k.play("ben");
  k.room.song = { djid: "ana", started: NOW, duration: 200 }; // skipped before the answer came
  assert.equal(await p, null);
  assert.equal(k.timers.length, 0);
});
