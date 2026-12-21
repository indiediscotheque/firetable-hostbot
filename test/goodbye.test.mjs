// Deleting an account (lib/goodbye.js): it can't be put back, so it clears
// the member who asked and nobody else, only while they still ask, and
// leaves the room's plays; and a name taken off stays off what's published.
//   cd test && node --test goodbye.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { fakeDb } from "./fake-db.mjs";

const require = createRequire(import.meta.url);
const { createGoodbye, WHOLE } = require("../lib/goodbye.js");
const { createNameClaims } = require("../lib/name-claims.js");
const goneNames = require("../tools/history/gone-names.js");
const { djAccounts } = require("../tools/history/dj-accounts.js");
const MIN = 60000, T0 = Date.UTC(2027, 0, 15);

/** A room where ann and bob have the same of everything. */
function room() {
  const data = {
    users: { ann: { username: "Ann", mod: true }, bob: { username: "Bob" }, bot: { username: "robot", hostbot: true } },
    nameClaim: { ann: "ann", annie: "ann", bob: "bob", robot: "bot" },
    wishlist: { ann: { c3: true }, bob: { c1: true } }, cardWants: { c3: { ann: true }, c1: { bob: true } },
    importJobs: { ann: { j1: { url: "x" } }, bob: { j2: { url: "x" } } },
    cards: { c1: { owner: "ann", djid: "bob", djname: "Bob" }, c2: { owner: "bob", djid: "ann", djname: "Ann" }, c3: { owner: "bob", djid: "bob", djname: "Bob" } },
    cardTrades: { t1: { from: "ann", to: "zed" }, t2: { from: "bob", to: "ann" }, t3: { from: "bob", to: "zed" } },
    songHistory: { h1: { dj: "Ann", djid: "ann", title: "A" }, h2: { dj: "Bob", djid: "bob", title: "B" } },
    newMusic: { n1: { dj: "Ann", djid: "ann", title: "A" } },
    globalTracks: { "1a": { first_play_dj: "Ann", last_play_dj: "Bob", plays: 2 }, "1b": { first_play_dj: "Bob", last_play_dj: "Ann", plays: 3 } },
    playLog: { p1: { djid: "ann", dj: "Ann", t: "A" }, p2: { djid: "bob", dj: "Bob", t: "B" } },
    chatFeed: { f1: { chatID: "m1" }, f2: { chatID: "m2" } }, chatData: { m1: { id: "ann", txt: "hi" }, m2: { id: "bob", txt: "yo" } },
    banned: { zed: true }, deleteRequests: {}
  };
  WHOLE.forEach((p) => { data[p] = { ann: { x: 1 }, bob: { x: 1 } }; });
  const db = fakeDb(data);
  const clock = { t: T0, timers: [] };
  const left = [];
  const claims = createNameClaims({ db: () => db, users: () => db.get("users"), log: () => {}, setInterval: () => {} });
  const goodbye = createGoodbye({
    db: () => db, now: () => clock.t, users: () => db.get("users"), claimed: claims.heldBy, leave: (uid) => left.push(uid), log: () => {},
    shallowKeys: async (p) => Object.keys(db.get(p) || {}), setTimeout: (fn, ms) => { clock.timers.push({ at: clock.t + ms, fn }); return clock.timers.length; }
  });
  /** Move the clock on, running what comes due. */
  const pass = async (ms) => {
    clock.t += ms;
    const due = clock.timers.filter((t) => t.at <= clock.t);
    clock.timers = clock.timers.filter((t) => t.at > clock.t);
    due.forEach((t) => t.fn());
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  };
  return { db, claims, goodbye, left, pass };
}

test("deleting an account clears that member, nobody else, and keeps the room's plays", async () => {
  const r = room();
  const before = JSON.parse(JSON.stringify(r.db.get("")));
  await r.claims.start();
  r.goodbye.start();
  await r.db.ref("deleteRequests/ann").set(T0);
  await r.pass(MIN);
  assert.deepEqual(r.db.get("users/ann"), before.users.ann, "nothing goes while they can still take it back");
  await r.pass(2 * MIN);

  const now = r.db.get("");
  assert.deepEqual(now.users.ann, { publicName: false, deleted: T0 + 3 * MIN });
  WHOLE.concat("wishlist", "importJobs").forEach((p) => {
    assert.ok(!(now[p] || {}).ann || !Object.keys(now[p].ann).length, p + " is cleared");
    assert.deepEqual(now[p].bob, before[p].bob, "someone else's " + p + " stays");
  });
  assert.deepEqual(now.users.bob, before.users.bob);
  assert.deepEqual(now.playLog, before.playLog, "every play stays");
  assert.deepEqual(Object.keys(now.songHistory), ["h1", "h2"]);
  assert.deepEqual(now.songHistory.h2, before.songHistory.h2);
  assert.deepEqual([now.cards.c1.owner, now.cards.c2.owner, now.cards.c3], [false, "bob", before.cards.c3], "their cards can be found again");
  assert.deepEqual(Object.keys(now.cardTrades), ["t3"]);
  assert.deepEqual(now.chatData, { m2: before.chatData.m2 });
  assert.deepEqual(now.globalTracks, { "1a": { last_play_dj: "Bob", plays: 2 }, "1b": { first_play_dj: "Bob", plays: 3 } });
  assert.deepEqual(now.banned, before.banned);
  delete now.playLog; delete now.goneNames; delete now.nameClaim; // the bot's alone, and the names it holds
  assert.ok(!/"Ann"/.test(JSON.stringify(now)), "their name is nowhere anyone can read");
  assert.deepEqual(r.left, ["ann"]);

  // another device of theirs, still signed in, writes some back: it goes too, then the request
  await r.db.ref("listens/ann").set({ x: 1 });
  await r.pass(70 * MIN);
  assert.equal(r.db.get("listens/ann"), null);
  assert.equal(r.db.get("deleteRequests/ann"), null);
});

test("a request taken back clears nothing, and nothing clears the bot", async () => {
  const r = room();
  const before = JSON.parse(JSON.stringify(r.db.get("")));
  await r.claims.start();
  r.goodbye.start();
  await r.db.ref("deleteRequests/ann").set(T0);
  await r.db.ref("deleteRequests/ann").remove();
  await r.db.ref("deleteRequests/bot").set(T0);
  await r.pass(3 * MIN);
  await r.pass(3 * 60 * MIN);
  const now = r.db.get("");
  delete now.deleteRequests; delete before.deleteRequests;
  assert.deepEqual(now, before);
});

test("the names they had stay taken, and off the public pages", async () => {
  const r = room();
  await r.claims.start();
  r.goodbye.start();
  await r.db.ref("deleteRequests/ann").set(T0);
  await r.pass(3 * MIN);
  assert.deepEqual(["ann", "annie", "bob"].map((n) => r.db.get("nameClaim/" + n)), ["-gone", "-gone", "bob"]);
  assert.deepEqual(["Ann", "ANNIE", "Bob", null].map(r.goodbye.isGone), [true, true, false, false]);
  const gone = await goneNames.read({ get: async (p) => r.db.get(p) });
  const who = djAccounts([{ name: "Ann", aliases: "" }, { name: "Nan", aliases: "nanna | annie" }, { name: "Bob", aliases: "" }], r.db.get("users"), gone);
  assert.deepEqual(["Ann", "Nan", "Bob"].map(who.hidden), [true, true, false]);
  await assert.rejects(goneNames.read({ get: async () => { throw new Error("database answered 500"); } }), /500/, "a list that can't be read stops a publish");
});
