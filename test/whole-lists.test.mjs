// The nightly swap search's playlists with a format set (lib/whole-lists.js):
// read whole once a week, not every night. The bill (CLAUDE.md, "Tests").
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { createWholeLists } = require("../lib/whole-lists.js");

const DAY = 86400000;
/** A list of tracks that counts what it sends. */
function listOf(tracks, sent) {
  const ref = (after) => ({
    toString: () => "https://room.example/playlists/u1/p1/list",
    orderByKey: () => ({ startAfter: (k) => ref(k) }),
    once: async () => {
      const keys = Object.keys(tracks).sort().filter((k) => after === undefined || k > after);
      sent.n += keys.length;
      return { forEach: (fn) => keys.forEach((k) => fn({ key: k, val: () => tracks[k] })) };
    }
  });
  return ref();
}

test("a list with a format is read whole once a week; the nights between, only what's flagged or new; whole again for whoever isn't done", async () => {
  const tracks = Object.fromEntries(Array.from({ length: 500 }, (_, i) => ["a" + String(i).padStart(3, "0"), { cid: "c" + i }]));
  const sent = { n: 0 };
  let now = Date.UTC(2026, 11, 1, 9), kept;
  const copy = { read: () => kept && JSON.parse(kept), write: (v) => { kept = JSON.stringify(v); } };
  const flagged = async () => Object.keys(tracks).filter((k) => tracks[k].flagged).map((k) => ({ key: k, track: tracks[k] }));
  const make = () => createWholeLists({ now: () => now, copy, flagged });
  const l = { uid: "u1", ref: listOf(tracks, sent), format: "ytm" };
  /** A night: what was looked at, and how many tracks it downloaded unflagged. */
  const night = async (lists, done = 1, list = l) => {
    sent.n = 0;
    const got = (await lists.read(list)).map((r) => r.key);
    lists.finish({ u1: done });
    now += DAY;
    return { got, sent: sent.n };
  };

  assert.equal((await night(make())).sent, 500, "not read before: whole");
  tracks.b000 = { cid: "new" };
  tracks.a007.flagged = { code: 5 };
  // a restart in between: what's known is on disk
  assert.deepEqual(await night(make()), { got: ["a007", "b000"], sent: 1 }, "the flagged one and the new one");
  tracks.b000.flagged = { code: 5 };
  tracks.b001 = { cid: "newer", flagged: { code: 5 } };
  assert.deepEqual(await night(make(), 0), { got: ["a007", "b000", "b001"], sent: 1 }, "a new one that's flagged is looked at once");
  assert.equal((await night(make())).sent, 502, "a song of theirs still waited: whole, so it's seen again");
  assert.equal((await night(make(), 1, { ...l, format: "video" })).sent, 502, "another format: whole");
  assert.equal((await night(make(), 1, { ...l, format: "video" })).sent, 0, "and then nothing new, nothing sent");
  now += 7 * DAY;
  assert.equal((await night(make(), 1, { ...l, format: "video" })).sent, 502, "a week on: whole");
});
