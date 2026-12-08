// What every new card must pass (lib/card-rules.js), and lib/cards.js asking it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createCardRules, keyAt } = require("../lib/card-rules.js");
const { createCards } = require("../lib/cards.js");

const DAY = 86400000;
const NOW = 1800000000000;
const tick = () => new Promise((resolve) => setImmediate(resolve));

// cards/ in memory, keyed by push keys made from each card's date
function fakeDb(list, o = {}) {
  const cards = {};
  list.forEach((c, i) => { cards[keyAt(c.date || NOW - (list.length - i) * 60000) + String(i).padStart(12, "0")] = c; });
  const snap = (obj) => ({ forEach: (fn) => Object.keys(obj).sort().forEach((k) => fn({ key: k, val: () => obj[k] })) });
  const pick = (fn) => Object.fromEntries(Object.entries(cards).filter(fn));
  const queries = [];
  const ref = () => ({
    limitToLast: (n) => ({ once: async () => snap(Object.fromEntries(Object.entries(cards).sort().slice(-n))) }),
    orderByKey: () => ({ startAt: (k) => ({ once: async () => snap(pick(([key]) => key >= k)) }) }),
    orderByChild: (child) => ({
      equalTo: (v) => {
        const once = async () => {
          queries.push(v);
          if (o.lookupFails) throw new Error("no index");
          return snap(pick(([, c]) => c[child] === v));
        };
        return { once, limitToFirst: () => ({ once }) };
      }
    })
  });
  return { ref, cards, queries };
}

function rules(list, o = {}) {
  const db = fakeDb(list, o);
  const logs = [];
  const r = createCardRules({
    db: () => db, now: () => NOW, botid: () => "bot",
    nameOf: (uid) => ({ ana: "Ana", ben: "Ben", bot: "Robot" })[uid],
    others: () => (o.others === undefined ? 2 : o.others),
    log: (...a) => logs.push(a.join(" "))
  });
  return { r, db, logs };
}

const song = (djid, cid, extra) => Object.assign({ djid, cid, artist: "Phoenix", title: "Song " + cid }, extra);

test("card rules: push keys from a time sort with the keys made then", () => {
  assert.equal(keyAt(0), "--------");
  assert.ok(keyAt(NOW) < keyAt(NOW + 1) && keyAt(NOW - DAY) < keyAt(NOW));
});

test("card rules: never a third card of the same DJ in a row, whoever asks", async () => {
  const { r } = rules([song("ben", "a"), song("ana", "b"), song("ana", "c")]);
  assert.equal(await r.check(song("ana", "d"), false), "the last 2 cards were both Ana's");
  assert.equal(await r.check(song("ana", "d"), true), "the last 2 cards were both Ana's");
  assert.equal(await r.check(song("ben", "d"), false), "");
  r.printed(song("ben", "d"));
  assert.equal(await r.check(song("ana", "e"), false), "", "someone else in between: fine again");
});

test("card rules: never the same song by the same DJ twice, even long ago", async () => {
  const fillers = Array.from({ length: 40 }, (_, i) => song("x" + i, "f" + i));
  const { r, db } = rules([song("ana", "old", { cardnum: 7, date: NOW - 400 * DAY })].concat(fillers, [song("ben", "x", { cardnum: 9 })]));
  assert.equal(await r.check(song("ana", "old"), false), "Ana's card of Phoenix – Song old was already printed (#7)");
  assert.deepEqual(db.queries, ["old"], "looked up by the song's id");
  assert.equal(await r.check(song("ben", "old"), false), "", "the same song by another DJ is another card");
  assert.equal(await r.check(song("ben", "x"), true), "Ben's card of Phoenix – Song x was already printed (#9)", "a recent copy is found without a lookup");
  assert.deepEqual(db.queries, ["old", "old"]);
});

test("card rules: a lookup that fails doesn't stop the card (logged)", async () => {
  const { r, logs } = rules([], { lookupFails: true });
  assert.equal(await r.check(song("ana", "z"), false), "");
  assert.match(logs[0], /couldn't look for an earlier copy/);
});

test("card rules: the bot's own songs: 2 cards in any 30 days, !printcard included", async () => {
  const { r } = rules([song("bot", "b1", { date: NOW - 40 * DAY }), song("bot", "b2", { date: NOW - 10 * DAY }), song("ana", "a1")]);
  assert.equal(await r.check(song("bot", "b3"), false), "", "one this month");
  r.printed(song("bot", "b3"));
  r.printed(song("ana", "a2"));
  assert.equal(await r.check(song("bot", "b4"), false), "the bot's own songs get at most 2 cards a month, and it's had 2");
  assert.equal(await r.check(song("ana", "a3"), false), "", "nobody else is held back");
});

test("card rules: automatic cards skip a DJ on a quarter of the recent cards while others play", async () => {
  const list = [];
  for (let i = 0; i < 12; i++) list.push(song(i % 3 ? "x" + i : "ana", "s" + i));
  const busy = rules(list);
  assert.equal(await busy.r.check(song("ana", "new"), true), "Ana is on 4 of the last 12 cards");
  assert.equal(await busy.r.check(song("ana", "new"), false), "", "a supermod's !printcard isn't held to it");
  const alone = rules(list, { others: 0 });
  assert.equal(await alone.r.check(song("ana", "new"), true), "", "nobody else has been playing: fine");
});

test("cards: !printcard that breaks a rule says why; an automatic one is skipped quietly", async () => {
  const said = [], logs = [];
  let count = 0;
  const pushed = [];
  const db = () => ({
    ref: () => ({
      transaction: async (fn) => { count = fn(count); return { committed: true, snapshot: { val: () => count } }; },
      push: (val, done) => { pushed.push(val); setImmediate(() => done(null)); return { key: "k" + pushed.length }; }
    })
  });
  const room = { song: { cid: "abc", djid: "ana", djname: "Ana", artist: "Phoenix", title: "1901" }, users: {}, talk: (t, c, o) => said.push(t) };
  const verdicts = { "": "", fresh: "the last 2 cards were both Ana's" };
  const cards = createCards(room, {
    db, colors: () => ({ color: "#000", txt: "#fff" }), avatarStyle: () => ({ room: null, forced: null }), random: () => 0,
    log: (...a) => logs.push(a.join(" ")),
    rules: { check: async (entry, auto) => (auto ? verdicts.fresh : "Ana's card of Phoenix – 1901 was already printed (#3)"), printed: () => {} }
  });
  await cards.print();
  assert.deepEqual(said, ["I can't print that card: Ana's card of Phoenix – 1901 was already printed (#3)."]);
  await cards.print(undefined, { kind: "fresh" });
  assert.equal(said.length, 1, "nothing said for an automatic one");
  assert.match(logs[0], /no fresh card \(the last 2 cards were both Ana's\)/);
  assert.equal(pushed.length, 0);
  await tick();
});

test("card rules: a DJ's first card ever is their rookie card", async () => {
  const fillers = Array.from({ length: 40 }, (_, i) => song("x" + i, "f" + i));
  const { r, db } = rules([song("old", "o1")].concat(fillers));
  assert.equal(await r.isRookie("new"), true, "never had one");
  assert.equal(await r.isRookie("x3"), false, "one among the recent cards");
  assert.equal(await r.isRookie("old"), false, "one long ago, found by looking up the DJ");
  assert.equal(await r.isRookie("bot"), false, "never the bot");
  r.printed(song("new", "n1"));
  const asked = db.queries.length;
  assert.equal(await r.isRookie("new"), false, "only the first");
  assert.equal(db.queries.length, asked, "known now: no lookup");
  const failing = rules([], { lookupFails: true });
  assert.equal(await failing.r.isRookie("new"), false, "unsure: not a rookie card");
});

test("cards: a rookie card is stamped and announced as one", async () => {
  const said = [], pushed = [];
  let count = 0;
  const db = () => ({
    ref: () => ({
      transaction: async (fn) => { count = fn(count); return { committed: true, snapshot: { val: () => count } }; },
      push: (val, done) => { pushed.push(val); setImmediate(() => done(null)); return { key: "k" + pushed.length }; }
    })
  });
  const room = { song: { cid: "abc", djid: "ana", djname: "Ana", artist: "Phoenix", title: "1901" }, users: {}, talk: (t) => said.push(t) };
  let first = true;
  const cards = createCards(room, {
    db, colors: () => ({ color: "#000", txt: "#fff" }), avatarStyle: () => ({ room: null, forced: null }), random: () => 0, log: () => {},
    rules: { check: async () => "", isRookie: async () => first, printed: () => { first = false; } }
  });
  await cards.print();
  await tick();
  assert.equal(pushed[0].rookie, true);
  assert.equal(said[0], "A new trading card has been printed: Ana's rookie card!");
  room.song.cid = "def";
  await cards.print();
  await tick();
  assert.ok(!pushed[1].rookie, "the next isn't");
  assert.equal(said[1], "A new trading card has been printed!");
});
