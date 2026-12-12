// What a restart (one on every merge) and the bot's everyday running download
// from the database: copies on disk (lib/disk-copy.js) and memos instead of
// reading the same things again. No emulators needed:
//   cd test && node --test restarts.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { fakeDb } from "./fake-db.mjs";

const require = createRequire(import.meta.url);
const { createDiskCopy, codeVersion } = require("../lib/disk-copy.js");
const T0 = Date.UTC(2026, 11, 12, 12);
const DAY = 86400000;

/** A copy that lives as long as the test (a restart keeps it, as the disk would). */
function memoryCopy(start) {
  let kept = start;
  return { read: () => (kept === undefined ? undefined : JSON.parse(JSON.stringify(kept))), write: async (v) => { kept = JSON.parse(JSON.stringify(v)); return true; }, get value() { return kept; } };
}

test("a copy on disk: kept and read back; never one from another database or of another shape", async () => {
  const dir = mkdtempSync(join(tmpdir(), "copy-"));
  try {
    const env = { CACHE_DIR: dir, FIREBASE_DB: "https://room.example" };
    const c = createDiskCopy({ name: "thing", env });
    assert.equal(c.read(), undefined, "none yet");
    assert.equal(await c.write({ a: 1 }), true);
    assert.deepEqual(createDiskCopy({ name: "thing", env }).read(), { a: 1 }, "a restart reads it back");
    assert.equal(createDiskCopy({ name: "thing", env: { CACHE_DIR: dir, FIREBASE_DB: "https://test.example" } }).read(), undefined, "another database's");
    assert.equal(createDiskCopy({ name: "thing", env, version: 2 }).read(), undefined, "another shape's");
    writeFileSync(join(dir, "thing.json"), "{half");
    assert.equal(c.read(), undefined, "a broken file is none");
    assert.match(codeVersion(["discover"]), /^[0-9a-f]{12}$/);
    assert.notEqual(codeVersion(["discover"]), codeVersion(["charts"]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------ discover links

const dp = require("../lib/discover-play.js");
const SONGS = [["Phoenix", "Lisztomania", 1, "good0000001", 50]];
function discoverJob(db, copies) {
  return dp.createDiscoverPlay({
    db, now: () => T0, wait: async () => {}, diskIndex: copies.index, diskSaved: copies.saved,
    verify: async (ids) => Object.fromEntries(ids.map((id) => [id, { problem: 0, audio: true, dur: 200 }])),
    scStatus: async () => null, uploadsOf: async () => [], lookup: async (items) => ({ picks: items.map(() => []), looked: items.map(() => true), stats: { units: 0 } })
  });
}

test("Discover's links after a restart: the song index and what's saved from disk while the database says they're current", async () => {
  const db = fakeDb({ discover: { lib: { meta: { songs: 1, songsHash: "h1" }, songs: { 0: SONGS } } } });
  const copies = { index: memoryCopy(), saved: memoryCopy() };
  await discoverJob(db, copies).pass();
  assert.ok(db.reads.includes("discover/lib/songs/0") && db.reads.includes("discoverCache/play"), "the first start reads them");
  const stamp = db.get("discoverCache/playStamp");
  assert.ok(stamp && copies.saved.value.stamp === stamp, "a save stamps the database and the copy alike");
  assert.ok(copies.saved.value.records["1good0000001"], "the copy holds the records");

  db.reads.length = 0;
  await discoverJob(db, copies).pass(); // a restart
  assert.ok(!db.reads.includes("discover/lib/songs/0"), "the index comes from disk: the same songsHash");
  assert.ok(!db.reads.includes("discoverCache/play") && !db.reads.includes("discover/play"), "what's saved too: the same stamp");
  assert.ok(db.reads.includes("discoverCache/playStamp"));

  // something saved since that the copy doesn't have (a crash between): read from the database
  await db.ref("discoverCache/playStamp").set("other");
  db.reads.length = 0;
  await discoverJob(db, copies).pass();
  assert.ok(db.reads.includes("discoverCache/play") && db.reads.includes("discover/play"), "a stamp that differs: the database");
  // a new index: read again
  await db.ref("discover/lib/meta/songsHash").set("h2");
  db.reads.length = 0;
  await discoverJob(db, copies).pass();
  assert.ok(db.reads.includes("discover/lib/songs/0"), "a new songsHash: the index is read");
});

// ------------------------------------------------------------ release

const ahead = require("../lib/release-ahead.js");
const pass = require("../lib/release-pass.js");
const release = require("../lib/release.js");

test("songs coming up: each one's release is read until it's settled, then not again song after song", async () => {
  const db = fakeDb({
    table: [{ id: "dj1" }],
    users: { dj1: { selectedList: "L" } },
    playlists: { dj1: { L: { list: { a: { type: 1, cid: "next0000001", name: "Phoenix - Lisztomania" } } } } },
    releaseInfo: { t1: { y: 2009, at: T0 } }
  });
  const reads = [];
  const r = { on: true, deps: { db: () => db, now: () => T0 }, log: () => {}, hints: new Map() };
  const parts = {
    trackOf: async () => { reads.push("track"); return "t1"; },
    read: async (rr, id) => { reads.push("read"); return db.get("releaseInfo/" + id); },
    fresh: release.fresh, lookup: async () => ({}), firstPlayYear: async () => 2009
  };
  await ahead.ahead(r, parts, null);
  await ahead.ahead(r, parts, null);
  await ahead.ahead(r, parts, null);
  assert.deepEqual(reads, ["track", "read"], "read once, then remembered as settled");
});

test("the library pass: a record it knows is good isn't read again, across a restart; one that's due is", async () => {
  const songs = { s1: { artist: "A", title: "One", plays: 9 }, s2: { artist: "B", title: "Two", plays: 5 } };
  const db = fakeDb({ globalSongs: songs, releaseInfo: { s1: { y: 2010, at: T0 - DAY }, s2: { none: true, at: T0 - 40 * DAY } } });
  const copy = memoryCopy();
  const looked = [];
  const make = () => ({ on: true, page: 40, passing: false, deps: { db: () => db, now: () => T0, passCopy: copy }, log: () => {}, hints: new Map() });
  const parts = {
    read: async (rr, id) => db.get("releaseInfo/" + id),
    fresh: release.fresh,
    lookup: async (rr, id) => { looked.push(id); const rec = { none: true, at: T0 }; await db.ref("releaseInfo/" + id).set(rec); return rec; }
  };
  const readsOf = () => db.reads.filter((p) => p.startsWith("releaseInfo/")).length;
  await pass.pass(make(), parts);
  assert.deepEqual(looked, ["s2"], "the stale one is looked up");
  assert.ok(copy.value.until.s1 > T0 && copy.value.until.s2 > T0, "both are known good now, and kept on disk");
  // the round's end, and the next round (a day later), after a restart
  await db.ref("releaseCache/cursor").set(null);
  db.reads.length = 0;
  looked.length = 0;
  const parts2 = Object.assign({}, parts, { read: async (rr, id) => { db.reads.push("releaseInfo/" + id); return db.get("releaseInfo/" + id); } });
  await pass.pass(make(), parts2);
  assert.equal(readsOf(), 0, "nothing re-read: both still good");
  assert.deepEqual(looked, []);
});

// ------------------------------------------------------------ name claims, push

test("name claims: followed with one listener; the 6-hourly check reads nothing and claims what's missing", async () => {
  const db = fakeDb({ nameClaim: { alice: "u1" } });
  const users = { u1: { username: "Alice", joined: 1 }, u2: { username: "Bob", joined: 2 } };
  let every = null;
  const nc = require("../lib/name-claims.js").createNameClaims({ db: () => db, users: () => users, log: () => {}, setInterval: (fn) => { every = fn; } });
  assert.equal(await nc.start(), 1);
  assert.equal(db.get("nameClaim/bob"), "u2");
  db.reads.length = 0;
  users.u3 = { username: "Cara", joined: 3 };
  assert.equal(await every(), 1);
  assert.equal(db.get("nameClaim/cara"), "u3");
  assert.deepEqual(db.reads, [], "the check reads nothing: the listener has the claims");
});

test("push: devices are pruned once a day, a restart included", async () => {
  const db = fakeDb({ pushSubs: { u1: { d1: { seen: 1, endpoint: "https://fcm.googleapis.com/x" } } } });
  const copy = memoryCopy();
  const make = () => require("../lib/push.js").createPush({ db: () => db, env: {}, users: () => ({}), botid: () => "bot", serverNow: () => T0, uidLookup: () => false,
    shallowKeys: async () => [], log: () => {}, pruneCopy: copy });
  const p1 = make();
  p1.vapid = true;
  p1.prune();
  await new Promise((r) => setTimeout(r, 10));
  const p2 = make(); // a restart
  p2.vapid = true;
  db.reads.length = 0;
  p2.prune();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(db.reads, [], "pruned less than a day ago: nothing read");
  assert.equal(db.get("pushSubs/u1/d1"), null, "the stale device went the first time");
});
