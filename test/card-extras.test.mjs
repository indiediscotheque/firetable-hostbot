// The cards' extras: hot-streak, milestone, anniversary and first-play cards
// (lib/card-moments.js), trades and wish lists (lib/card-trades.js), sets and
// the Card of the Week (lib/card-sets.js), rookie cards to social media
// (lib/rookie-share.js), the crowd factor, and the play log (lib/play-log.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { fakeDb } from "./fake-db.mjs";

const require = createRequire(import.meta.url);
const moments = require("../lib/card-moments.js");
const { createCardTrades } = require("../lib/card-trades.js");
const { createCardSets, weekOf } = require("../lib/card-sets.js");
const { createRookieShare } = require("../lib/rookie-share.js");
const drops = require("../lib/card-drops.js");
const { entryFor } = require("../lib/play-log.js");

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 8, 20, 0); // Tuesday 8 December 2026, 20:00 UTC
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
// The fake keeps emptied branches and nulls the real database drops.
const gone = (v) => v == null || (typeof v === "object" && Object.keys(v).length === 0);
const pruned = (v) => JSON.parse(JSON.stringify(v, (k, x) => (x === null ? undefined : x)));
const here = (extra) => Object.assign({ status: true, idle: { isIdle: false } }, extra);

/** fakeDb with transactions. */
function db(data) {
  const d = fakeDb(data);
  const ref = d.ref;
  d.ref = (p = "") => Object.assign(ref(p), {
    transaction: async (fn) => { const v = fn(d.get(p)); await ref(p).set(v); return { committed: true, snapshot: { val: () => v } }; }
  });
  return d;
}

test("crowd: half the odds with 2 or fewer green, normal at 4, double from 8", () => {
  const users = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => ["u" + i, here()]));
  assert.equal(drops.crowd(users(1)), 0.5);
  assert.equal(drops.crowd(users(4)), 1);
  assert.equal(drops.crowd(users(6)), 1.5);
  assert.equal(drops.crowd(users(12)), 2);
});

test("play log: what each play saves", () => {
  const e = entryFor({ type: 1, cid: "abc", artist: "A", title: "T", djid: "d", djname: "D", started: 1000, duration: 200 }, { ranOut: true, fires: 3, now: 61000, theme: "Indie" });
  assert.deepEqual(e, { k: "1abc", a: "A", t: "T", s: null, dj: "D", djid: "d", w: 1000, d: 200, p: 60, sk: false, th: "Indie", f: 3, pc: null });
  // the room's plays of it before this one, when the bot knows them (0: its first play here)
  assert.equal(entryFor({ type: 1, cid: "abc", started: 1000, playcount: 0 }, { ranOut: true, fires: 0, now: 61000 }).pc, 0);
  assert.equal(entryFor({ cid: "x" }, { now: 1 }), null, "not started: nothing");
});

// ------------------------------------------------------------------ moments
function momentsSetup(o = {}) {
  const d = db(o.data || {});
  const printed = [], timers = [], logs = [];
  const recs = o.recs || {};
  const room = { botid: "bot", users: o.users || { ana: here({ username: "Ana" }), ben: here({ username: "Ben" }) }, song: null };
  const dropsFake = {
    record: (uid) => recs[uid] || null,
    update: (uid, part) => { recs[uid] = Object.assign({}, recs[uid], part); },
    ready: () => true,
    freshDraw: () => !!o.fresh
  };
  const m = moments.createCardMoments(room, {
    db: () => d, now: () => o.now || NOW, drops: dropsFake, tz: "UTC", random: () => 0.5,
    print: (entry, opts) => { printed.push({ entry, opts }); return Promise.resolve(); },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {},
    log: (...a) => logs.push(a.join(" ")), enabled: o.enabled
  });
  const play = (djid, extra) => { room.song = Object.assign({ djid, started: NOW, duration: 200, djname: djid }, extra); return m.started(room.song); };
  const fire = () => timers[timers.length - 1].fn();
  return { m, d, printed, timers, logs, recs, room, play, fire };
}

test("hot streak: 3 or more fires and the most tonight, at most 2 a night; else the first-play draw", async () => {
  const s = momentsSetup({ fresh: true });
  const song = { cid: "a", title: "1901", djid: "ana" };
  await s.m.ended(song, 2, true);
  assert.equal(s.printed[0].opts.kind, "fresh", "2 fires: no hot streak; new to the room: the first-play draw");
  assert.equal(s.printed[0].opts.say, "A first play in the room! A first-play card has been printed.");
  await s.m.ended(Object.assign({}, song, { cid: "b" }), 3, true);
  assert.deepEqual([s.printed[1].opts.kind, s.printed[1].opts.stamp], ["hot", { fires: 3 }]);
  assert.match(s.printed[1].opts.say, /^:fire: Hot streak! 3 fires for 1901, the most tonight/);
  await s.m.ended(Object.assign({}, song, { cid: "c" }), 3, false);
  assert.equal(s.printed.length, 2, "3 again isn't more than tonight's best");
  await s.m.ended(Object.assign({}, song, { cid: "d" }), 5, false);
  await s.m.ended(Object.assign({}, song, { cid: "e" }), 9, false);
  assert.deepEqual(s.printed.map((p) => p.opts.kind), ["fresh", "hot", "hot"], "2 a night");
  assert.deepEqual(s.d.get("cardDrops/hot"), { night: "2026-12-08", n: 2, max: 5 });
});

test("hot streak: a new night starts at 4am", () => {
  assert.equal(moments.nightOf(Date.UTC(2026, 11, 9, 3, 59), "UTC"), "2026-12-08");
  assert.equal(moments.nightOf(Date.UTC(2026, 11, 9, 4, 0), "UTC"), "2026-12-09");
});

test("milestones: the 100th, 250th, 500th, 1000th song, then every 1000th", () => {
  assert.deepEqual([99, 100, 250, 500, 750, 1000, 1500, 2000, 3000].map(moments.isMilestone), [false, true, true, true, false, true, false, true, true]);
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 100, 101, 112].map(moments.ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "100th", "101st", "112th"]);
});

test("milestone: a DJ's 100th song prints mid-song while they're green; away, it waits for their next song", async () => {
  const s = momentsSetup({ recs: { ana: { plays: 99, gap: 0, back: 1 } } });
  s.room.users.ana.idle.isIdle = true;
  const delay = s.play("ana");
  assert.ok(delay >= 20000 && delay <= 180000, String(delay));
  assert.equal(s.recs.ana.plays, 100);
  s.fire();
  assert.equal(s.printed.length, 0);
  assert.match(s.logs[0], /milestone card for ana waits/);
  s.room.users.ana.idle.isIdle = false;
  s.play("ana", { started: NOW + 300000 });
  s.fire();
  assert.equal(s.printed[0].opts.kind, "milestone");
  assert.deepEqual(s.printed[0].opts.stamp, { milestone: 100 });
  assert.equal(s.printed[0].opts.say, "That's Ana's 100th song in the room! A milestone card has been printed.");
  assert.equal(s.recs.ana.ms, 0);
  assert.equal(s.recs.ana.plays, 101);
});

test("milestone: DJs with no count aren't counted, except someone brand new; the bot never", () => {
  const s = momentsSetup({ recs: { ben: { gap: 0, back: 1 }, cy: { gap: -1, back: NOW } } });
  s.play("ben");
  assert.equal(s.recs.ben.plays, undefined);
  s.play("cy");
  assert.equal(s.recs.cy.plays, 1, "brand new: from 1");
  assert.equal(s.play("bot"), null);
});

test("anniversary: their first song in the week from a year since their first set", async () => {
  const since = Date.UTC(2024, 11, 5, 21, 0);
  assert.equal(moments.anniversaryAt(since, NOW, "UTC"), 2, "3 days after the second anniversary");
  assert.equal(moments.anniversaryAt(since, Date.UTC(2026, 11, 4), "UTC"), 0, "the day before");
  assert.equal(moments.anniversaryAt(since, Date.UTC(2026, 11, 12), "UTC"), 0, "a week on");
  assert.equal(moments.anniversaryAt(Date.UTC(2026, 0, 1), NOW, "UTC"), 0, "not a year yet");
  const s = momentsSetup({ recs: { ana: { since, gap: 0, back: 1 } } });
  s.play("ana");
  s.fire();
  assert.deepEqual([s.printed[0].opts.kind, s.printed[0].opts.stamp], ["anniversary", { anniv: 2 }]);
  assert.equal(s.printed[0].opts.say, "Happy 2nd anniversary in the room, Ana! An anniversary card has been printed.");
  assert.equal(s.play("ana", { started: NOW + 400000 }), null, "once a year");
  const joined = momentsSetup({ users: { ana: here({ username: "Ana", joined: Date.UTC(2025, 11, 7) }) }, recs: { ana: { gap: 0, back: 1 } } });
  joined.play("ana");
  joined.fire();
  assert.equal(joined.printed[0].opts.say, "Happy first anniversary in the room, Ana! An anniversary card has been printed.", "no first set on record: when they joined");
});

test("moments: song counts come from the DJ pages, once", async () => {
  const s = momentsSetup({ data: { discover: { lib: { djs: { ana: { djid: "ana", plays: 480, since: 5 }, old: { name: "Old", plays: 30 } } } } } });
  await s.m.load();
  assert.deepEqual(s.recs.ana, { plays: 480, since: 5 });
  assert.equal(typeof s.d.get("cardDrops/seededPlays"), "number");
  s.recs.ana.plays = 481;
  await s.m.load();
  assert.equal(s.recs.ana.plays, 481, "not again");
});

test("moments: off (CARD_DROPS=false), no hot-streak or milestone cards; the first-play draw stays", async () => {
  const s = momentsSetup({ enabled: false, fresh: true, recs: { ana: { plays: 99 } } });
  await s.m.ended({ cid: "a", title: "T" }, 9, true);
  assert.equal(s.printed[0].opts.kind, "fresh");
  assert.equal(s.play("ana"), null);
  assert.equal(s.recs.ana.plays, 100, "still counted");
});

// ------------------------------------------------------------------ trades
function tradesSetup(data) {
  const d = db(Object.assign({ cards: {
    ca: { owner: "ana", artist: "Phoenix", title: "1901" }, cb: { owner: "ben", artist: "Air", title: "Kelly" }
  } }, data));
  const notes = [], logs = [];
  const t = createCardTrades({ notify: (uid, txt, o) => notes.push({ uid, txt, o }) }, {
    db: () => d, now: () => NOW, nameOf: (uid) => ({ ana: "Ana", ben: "Ben" })[uid] || uid,
    log: (...a) => logs.push(a.join(" ")), setInterval: () => 0
  });
  return { t, d, notes, logs };
}

test("trades: a new offer is told to the one it's for, once", async () => {
  const s = tradesSetup({ cardTrades: { t1: { from: "ana", to: "ben", give: "ca", want: "cb", at: NOW, state: "open" } } });
  s.t.start();
  await flush();
  assert.equal(s.notes.length, 1);
  assert.deepEqual([s.notes[0].uid, s.notes[0].o.kind], ["ben", "trade"]);
  assert.equal(s.notes[0].txt, "Ana offers their Phoenix – 1901 card for your Air – Kelly card. Open your card case to answer.");
  assert.equal(s.d.get("cardTrades/t1/notified"), true);
});

test("trades: accepted, the cards swap and both hear; wishes for them are cleared", async () => {
  const s = tradesSetup({
    cardTrades: { t1: { from: "ana", to: "ben", give: "ca", want: "cb", at: NOW, state: "open", notified: true } },
    cardWants: { ca: { ben: true, cy: true } }, wishlist: { ben: { ca: true } }
  });
  s.t.start();
  await s.d.ref("cardTrades/t1/state").set("accepted");
  await flush();
  assert.equal(s.d.get("cards/ca/owner"), "ben");
  assert.equal(s.d.get("cards/cb/owner"), "ana");
  assert.equal(s.d.get("cardTrades/t1/state"), "done");
  assert.equal(s.d.get("cardTrades/t1/told"), true);
  assert.deepEqual(s.d.get("cardWants/ca"), { cy: true }, "Ben has it now; Cy still wants it");
  assert.ok(gone(s.d.get("wishlist/ben")));
  assert.deepEqual(s.notes.map((n) => n.uid + ": " + n.txt), [
    "ana: Trade done! Ben's Air – Kelly card is in your card case.",
    "ben: Trade done! Ana's Phoenix – 1901 card is in your card case."
  ]);
});

test("trades: a card that changed hands first fails the trade, saying why", async () => {
  const s = tradesSetup({ cardTrades: { t1: { from: "ana", to: "ben", give: "ca", want: "cb", at: NOW, state: "accepted", notified: true } } });
  s.d.get("cards").ca.owner = "cy";
  s.t.start();
  await flush();
  assert.equal(s.d.get("cards/ca/owner"), "cy");
  assert.equal(s.d.get("cards/cb/owner"), "ben");
  assert.equal(s.d.get("cardTrades/t1/state"), "failed");
  assert.match(s.d.get("cardTrades/t1/why"), /changed hands/);
  assert.equal(s.notes.length, 2);
});

test("trades: declined is told to the one who offered, once; a week-old offer expires", async () => {
  const s = tradesSetup({ cardTrades: {
    t1: { from: "ana", to: "ben", give: "ca", want: "cb", at: NOW, state: "declined", notified: true },
    t2: { from: "ana", to: "ben", give: "ca", want: "cb", at: NOW - 8 * DAY, state: "open", notified: true },
    t3: { from: "ana", to: "ben", give: "ca", want: "cb", at: NOW, state: "declined", notified: true, told: true }
  } });
  s.t.start();
  await flush();
  assert.deepEqual(s.notes.map((n) => n.uid + ": " + n.txt), ["ana: Ben kept their Air – Kelly card this time: your trade was declined."]);
  await s.t.expire();
  assert.equal(s.d.get("cardTrades/t2/state"), "expired");
  assert.equal(s.notes[1].txt, "Your trade offer to Ben expired after a week without an answer.");
});

test("trades: whoever gets a card no longer wants it", async () => {
  const s = tradesSetup({ cardWants: { ca: { ben: true } }, wishlist: { ben: { ca: true, cb: true } } });
  await s.t.gotCard("ca", "ben");
  assert.ok(gone(s.d.get("cardWants/ca")));
  assert.deepEqual(s.d.get("wishlist/ben"), { cb: true });
});

// ------------------------------------------------------------------ sets and the Card of the Week
function setsSetup(o = {}) {
  const d = db(o.data || {});
  const said = [], notes = [];
  const room = { users: o.users || {}, talk: (t, c) => said.push({ t, c }), notify: (uid, t, opts) => notes.push({ uid, t, opts }) };
  const sets = createCardSets(room, { db: () => d, now: () => o.now || NOW, tz: "UTC", random: () => 0.9, log: () => {}, setInterval: () => 0, enabled: o.enabled });
  return { sets, d, said, notes };
}

test("card sets: counted from every card once, then kept up as cards print", async () => {
  const s = setsSetup({ data: { cards: { a: { djid: "ana", djname: "Ana" }, b: { djid: "ana", djname: "Ana" }, c: { djid: "ben", djname: "Ben" }, x: {} } } });
  await s.sets.start();
  assert.deepEqual(s.d.get("cardSets"), { ana: { name: "Ana", printed: 2 }, ben: { name: "Ben", printed: 1 } });
  await s.sets.printed({ djid: "ana", djname: "Ana" });
  await s.sets.printed({ djid: "cy", djname: "Cy" });
  assert.equal(s.d.get("cardSets/ana/printed"), 3);
  assert.deepEqual(s.d.get("cardSets/cy"), { name: "Cy", printed: 1 });
});

test("weeks: ISO weeks in the room's time zone", () => {
  assert.deepEqual(weekOf(Date.UTC(2026, 11, 7, 19, 0), "UTC"), { week: "2026-W50", day: 1, hour: 19 });
  assert.equal(weekOf(Date.UTC(2027, 0, 1, 12), "UTC").week, "2026-W53", "1 January 2027 is in 2026's last week");
  assert.equal(weekOf(Date.UTC(2026, 11, 8, 2, 0), "America/Chicago").day, 1, "still Monday evening in Chicago");
});

test("card of the week: Monday from 7pm, the featured card most wanted, once a week", async () => {
  const s = setsSetup({
    now: Date.UTC(2026, 11, 7, 19, 30),
    users: { ana: { username: "Ana", featured: { 0: "ca", 1: "gone" } }, ben: { username: "Ben", featured: { 0: "cb" } } },
    data: {
      cards: { ca: { owner: "ana", artist: "Phoenix", title: "1901" }, cb: { owner: "ben", artist: "Air", title: "Kelly" }, gone: { owner: "cy", title: "Not hers" } },
      cardWants: { cb: { ana: true, cy: true }, ca: { ben: true }, gone: { a: true, b: true, c: true } }
    }
  });
  const picked = await s.sets.checkWeek();
  assert.deepEqual(picked, { card: "cb", owner: "ben", ownerName: "Ben", wants: 2, at: Date.UTC(2026, 11, 7, 19, 30), week: "2026-W50" }, "a featured card she gave away doesn't count");
  assert.deepEqual(s.said[0], { t: ":star: Card of the Week: Ben's Air – Kelly card, wanted by 2 members!", c: "cb" });
  assert.equal(s.notes[0].opts.kind, "card-week");
  assert.equal(await s.sets.checkWeek(), null, "not twice in a week");
  const early = setsSetup({ now: Date.UTC(2026, 11, 7, 18, 0), users: { ben: { featured: { 0: "cb" } } }, data: { cards: { cb: { owner: "ben" } } } });
  assert.equal(await early.sets.checkWeek(), null, "Monday before 7pm: not yet");
});

// ------------------------------------------------------------------ rookie cards to social media
function shareSetup(users, data) {
  const d = db(data || {});
  const share = createRookieShare({ users }, { db: () => d, now: () => NOW, log: () => {} });
  return { share, d };
}

test("rookie share: only for DJs who asked, with a public name", async () => {
  const card = { rookie: true, djid: "ana", djname: "Ana", title: "1901", artist: "Phoenix", cardnum: 7, date: NOW, colors: { color: "#000", txt: "#fff" } };
  const s = shareSetup({ ana: { username: "Ana", shareRookie: true }, ben: { username: "Ben" }, cy: { username: "Cy", shareRookie: true, publicName: false } });
  await s.share.printed(card, "c1");
  assert.deepEqual(pruned(s.d.get("rookieShare/c1")), { card: "c1", djid: "ana", name: "Ana", title: "1901", artist: "Phoenix", cardnum: 7, date: NOW, colors: { color: "#000", txt: "#fff" } });
  assert.equal(s.share.printed(Object.assign({}, card, { djid: "ben" }), "c2"), null, "Ben didn't ask");
  assert.equal(s.share.printed(Object.assign({}, card, { djid: "cy" }), "c3"), null, "Cy's name is hidden");
  assert.equal(s.share.printed(Object.assign({}, card, { rookie: null }), "c4"), null, "only rookie cards");
});

test("rookie share: turning it on shares a recent rookie card; off takes it back", async () => {
  const s = shareSetup({ ana: { username: "Ana", shareRookie: true } }, {
    cards: { c1: { djid: "ana", rookie: true, title: "1901", date: NOW - 3 * DAY }, c2: { djid: "ana", title: "Later", date: NOW } }
  });
  await s.share.userChanged("ana", { username: "Ana" }, { username: "Ana", shareRookie: true });
  assert.equal(s.d.get("rookieShare/c1/title"), "1901");
  await s.share.userChanged("ana", { shareRookie: true }, { shareRookie: true, publicName: false });
  assert.ok(gone(s.d.get("rookieShare")));
  assert.equal(s.share.userChanged("ana", { username: "x" }, { username: "y" }), null, "nothing changed about sharing");
  const old = shareSetup({ ana: {} }, { cards: { c1: { djid: "ana", rookie: true, date: NOW - 30 * DAY } } });
  await old.share.userChanged("ana", {}, { shareRookie: true });
  assert.ok(gone(old.d.get("rookieShare")), "a rookie card from long ago isn't shared");
});
