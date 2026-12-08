// Trading cards (lib/cards.js): what a card is printed with, and who gets it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createCards, cardStats, cardAvatar } = require("../lib/cards.js");

const tick = () => new Promise((resolve) => setImmediate(resolve));

// A database that keeps cardCount, cards/ and cardSpecial in memory.
function setup(o = {}) {
  const data = { cardCount: o.count || 0, cards: {}, cardSpecial: o.special || null };
  const said = [], notes = [], logs = [];
  let keys = 0;
  const listeners = {};
  const db = () => ({
    ref: (path) => ({
      transaction: async (fn) => {
        if (o.txFails) throw new Error("denied");
        data.cardCount = fn(data.cardCount);
        return { committed: true, snapshot: { val: () => data.cardCount } };
      },
      push: (val, done) => {
        const key = "card" + ++keys;
        data.cards[key] = val;
        setImmediate(() => done(o.pushFails ? new Error("refused") : null));
        return { key };
      },
      set: async (v) => {
        if (o.setFails) throw new Error("refused");
        const [, id] = path.split("/");
        data.cards[id].owner = v;
      },
      on: (ev, fn) => { listeners[path] = fn; fn({ val: () => data[path] }); }
    })
  });
  const room = {
    song: o.song === undefined ? { cid: "abc", artist: "Phoenix", title: "Lisztomania", djid: "dj1", djname: "Ana", image: "https://i.ytimg.com/x.jpg", started: 5 } : o.song,
    theDJ: { id: "dj1", name: "Ana" },
    theme: "Indie",
    users: { dj1: { username: "Ana" } },
    talk: (t, card, opts) => said.push({ t, card, opts }),
    notify: (uid, t, opts) => notes.push({ uid, t, opts })
  };
  const cards = createCards(room, {
    db,
    colors: () => ({ color: "#123456", txt: "#fff" }),
    avatarStyle: () => ({ room: "robohash:set2", forced: null }),
    random: o.random || (() => 0),
    log: (...a) => logs.push(a.join(" "))
  });
  return { cards, data, said, notes, logs, listeners };
}

test("cards: a card's rating is 1–9 and its temperature mostly 110–129, sometimes higher", () => {
  assert.deepEqual(cardStats(() => 0), { num: 1, temp: 110 });
  const seq = (...v) => { let i = 0; return () => v[i++]; };
  assert.deepEqual(cardStats(seq(0.99, 0.80, 0)), { num: 9, temp: 131 }, "weight 81: the middle range");
  assert.deepEqual(cardStats(seq(0.5, 0.99, 0.999)), { num: 5, temp: 419 }, "weight 100: the rare range");
  for (let i = 0; i < 200; i++) {
    const s = cardStats();
    assert.ok(s.num >= 1 && s.num <= 9 && s.temp >= 110 && s.temp < 420, JSON.stringify(s));
  }
});

test("cards: the DJ's avatar as the room draws them today", () => {
  assert.deepEqual(cardAvatar({}, "robohash:set2", null), { avs: "robohash:set2", set: "set2" });
  assert.equal(cardAvatar(undefined, "robohash:set1", null).set, "set1", "someone not in users/ still gets the room's");
  const bm = "2.5.7.12.3.30.4.40.10.1.20.18.21.8.40.9.1.33.20", on = { boulet: bm, bouletOn: true };
  assert.deepEqual(cardAvatar(on, null, null), { avs: "bouletmaton", set: "set1", bm }, "the room's default: the DJ's own Bouletmaton");
  assert.deepEqual(cardAvatar({}, null, null), { avs: "robohash:set1", set: "set1" }, "a DJ without one: a robot bust");
  assert.deepEqual(cardAvatar(on, "robohash:set1", null), { avs: "robohash:set1", set: "set1" }, "a supermod's robot busts cover Bouletmatons");
});

test("cards: !printcard prints the song playing now, numbered, and the room hears it with a GRAB button", async () => {
  const s = setup({ count: 41 });
  await s.cards.print();
  await tick();
  const card = s.data.cards.card1;
  assert.equal(card.cardnum, 42);
  assert.equal(s.data.cardCount, 42);
  assert.deepEqual([card.djname, card.djid, card.cid, card.title, card.artist, card.image], ["Ana", "dj1", "abc", "Lisztomania", "Phoenix", "https://i.ytimg.com/x.jpg"]);
  assert.deepEqual(card.colors, { color: "#123456", txt: "#fff" });
  assert.deepEqual([card.num, card.temp, card.owner, card.special, card.set], [1, 110, false, false, "set2"]);
  assert.equal(s.said[0].t, "A new trading card has been printed!");
  assert.equal(s.said[0].opts.grab, "card1");
  assert.equal(s.cards.forGrabs(), "card1");
});

test("cards: nothing playing, nothing printed", async () => {
  const s = setup({ song: null });
  await s.cards.print();
  assert.equal(s.said[0].t, "Nothing's playing, so there's no card to print.");
  assert.equal(s.data.cardCount, 0);
});

test("cards: the first !grab gets it; a button for a card that's gone says so, quietly", async () => {
  const s = setup();
  await s.cards.print({ dj: "Ben", djid: "dj2", cid: "xyz", title: "1901", artist: "Phoenix", colors: { color: "#000", txt: "#fff" } });
  await tick();
  await s.cards.give("u1", "Cy", "card1");
  assert.equal(s.data.cards.card1.owner, "u1");
  assert.deepEqual([s.said[1].t, s.said[1].card], ["Cy grabbed the card!", "card1"]);
  assert.equal(s.cards.forGrabs(), null);

  assert.deepEqual([s.notes[0].uid, s.notes[0].t, s.notes[0].opts.kind], ["dj2", "Cy grabbed your card of Phoenix – 1901!", "card-grabbed"], "the DJ on it hears who has it");
  s.cards.give("u2", "Di", "card1");
  assert.equal(s.notes[1].uid, "u2");
  assert.equal(s.notes[1].opts.kind, "grab-missed");
  s.cards.give("u3", "Ed", "");
  assert.equal(s.notes.length, 2, "a typed !grab with nothing to grab: nothing said");
  assert.equal(s.data.cards.card1.owner, "u1");
});

test("cards: a supermod's special mark goes on the cards printed while it's set", async () => {
  const s = setup({ special: "holiday" });
  s.cards.start();
  await s.cards.print();
  await tick();
  assert.equal(s.data.cards.card1.special, "holiday");
  s.data.cardSpecial = null;
  s.listeners.cardSpecial({ val: () => null });
  await s.cards.print();
  await tick();
  assert.equal(s.data.cards.card2.special, false);
});

test("cards: a card that can't be printed or given is logged, and nobody's told it was", async () => {
  const s = setup({ txFails: true });
  await s.cards.print();
  assert.match(s.logs[0], /couldn't print a card: denied/);
  assert.equal(s.said.length, 0);

  const p = setup({ pushFails: true });
  await p.cards.print();
  await tick();
  assert.match(p.logs[0], /couldn't print a card: refused/);
  assert.equal(p.cards.forGrabs(), null, "not printed: nothing to grab");
});

test("cards: a DJ's own new card is the room's for a minute; their rookie card is theirs to grab straight away", async () => {
  const s = setup();
  await s.cards.print({ dj: "Ben", djid: "dj2", cid: "xyz", title: "1901", artist: "Phoenix", colors: { color: "#000", txt: "#fff" } });
  await tick();
  s.cards.give("dj2", "Ben", "card1");
  assert.equal(s.data.cards.card1.owner, false, "not yet");
  assert.equal(s.notes[0].opts.kind, "grab-wait");
  assert.match(s.notes[0].t, /^That's your own card: give the room a minute\. You can grab it in (59|60) seconds/);
  assert.equal(s.cards.forGrabs(), "card1", "still up for the room");
  await s.cards.give("u1", "Cy", "card1");
  assert.equal(s.data.cards.card1.owner, "u1", "anyone else can");

  const realNow = Date.now;
  await s.cards.print({ dj: "Ben", djid: "dj2", cid: "abc", title: "Lisztomania", artist: "Phoenix", colors: { color: "#000", txt: "#fff" } });
  await tick();
  Date.now = () => realNow() + 61000;
  try { await s.cards.give("dj2", "Ben", "card2"); } finally { Date.now = realNow; }
  assert.equal(s.data.cards.card2.owner, "dj2", "a minute on, the DJ may take it");
});

test("cards: 1 in 50 cards is a foil, and the room hears so", async () => {
  const s = setup({ random: () => 0.99 });
  await s.cards.print();
  await tick();
  assert.equal(s.data.cards.card1.foil, true);
  assert.equal(s.said[0].t, "A new trading card has been printed! It's a foil!");
  const plain = setup();
  await plain.cards.print();
  await tick();
  assert.ok(!plain.data.cards.card1.foil);
});
