// lib/diff-paths.js: a value published again and again is sent as the parts
// that changed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { fakeDb } from "./fake-db.mjs";

const require = createRequire(import.meta.url);
const { changedPaths, createDiffWriter } = require("../lib/diff-paths.js");

test("changedPaths: one entry per changed leaf, null where something went", () => {
  const before = { at: 1, plays: 9, rows: [{ a: "A", p: 3 }, { a: "B", p: 2 }, { a: "C", p: 1 }], djs: { u1: 2 } };
  const after = { at: 2, plays: 10, rows: [{ a: "B", p: 3 }, { a: "A", p: 3 }], djs: { u1: 2, u2: 1 } };
  assert.deepEqual(changedPaths("c", before, after), {
    "c/at": 2, "c/plays": 10, "c/rows/0/a": "B", "c/rows/1/a": "A", "c/rows/1/p": 3, "c/rows/2": null, "c/djs/u2": 1
  });
  assert.deepEqual(changedPaths("c", before, JSON.parse(JSON.stringify(before))), {}, "the same: nothing");
  assert.deepEqual(changedPaths("c", { x: { y: 1 } }, { x: 5 }), { "c/x": 5 }, "an object that became a value is written whole");
  assert.deepEqual(changedPaths("c", { x: null, y: {} }, { z: undefined }), {}, "absent, null and empty are all nothing to the database");
  assert.deepEqual(changedPaths("c", { x: 1 }, null), { c: null });
});

test("the writer: whole the first time, then the parts; whole again after a failure", async () => {
  const db = fakeDb({});
  const w = createDiffWriter();
  const send = (u) => db.ref().update(u);
  const rows = Array.from({ length: 20 }, (_, i) => ({ a: "Artist " + i, t: "Title " + i, plays: 20 - i }));
  await w.write("chart", { at: 1, rows }, send);
  assert.deepEqual(db.sent[0].paths, ["chart"]);
  const next = rows.map((r) => Object.assign({}, r));
  next[5].plays = 99;
  await w.write("chart", { at: 2, rows: next }, send);
  assert.deepEqual(db.sent[1].paths, ["chart/at", "chart/rows/5/plays"]);
  assert.ok(db.sent[1].bytes < db.sent[0].bytes / 10, db.sent[1].bytes + " bytes, not " + db.sent[0].bytes);
  assert.deepEqual(db.get("chart"), { at: 2, rows: next }, "the database holds the whole new value");

  // a change bigger than the value: written whole
  await w.write("chart", { other: 1 }, send);
  assert.deepEqual(db.sent[2].paths, ["chart"]);

  // a failed write: what's there is unknown, so the next is whole
  await assert.rejects(w.write("chart", { other: 2 }, () => Promise.reject(new Error("PERMISSION_DENIED"))));
  await w.write("chart", { other: 3 }, send);
  assert.deepEqual(db.sent[3].paths, ["chart"]);
});

test("the writer: one write at a time per path, so diffs never start from the same value", async () => {
  const db = fakeDb({});
  const w = createDiffWriter();
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = (u) => gate.then(() => db.ref().update(u));
  const send = (u) => db.ref().update(u);
  await w.write("s", { a: 1, b: 1 }, send);
  const first = w.write("s", { a: 2, b: 1 }, slow);
  const second = w.write("s", { a: 1, b: 2 }, send); // a back to 1: must be written, since the first set it to 2
  release();
  await Promise.all([first, second]);
  assert.deepEqual(db.get("s"), { a: 1, b: 2 });
});

test("update: the picked paths as their parts, the rest with the first write, removals forgotten", async () => {
  const db = fakeDb({});
  const w = createDiffWriter();
  const night = (n) => ({ theme: "Italo", n, rows: Array.from({ length: n }, (_, i) => ({ a: "A" + i, t: "T" + i })) });
  const pick = (p) => p.startsWith("nights/");
  await w.update(db, { "nights/x": night(10), "index/x": { n: 10 } }, pick);
  await w.update(db, { "nights/x": night(11), "index/x": { n: 11 } }, pick);
  assert.deepEqual(db.sent[1].paths.sort(), ["index/x", "nights/x/n", "nights/x/rows/10"]);
  await w.update(db, { "nights/x": null, "index/x": null }, pick);
  assert.equal(db.get("nights/x"), null);
  await w.update(db, { "nights/x": night(3) }, pick);
  assert.deepEqual(db.sent[3].paths, ["nights/x"], "gone, then back: written whole");
  const before = db.sent.length;
  await w.update(db, {}, pick);
  assert.equal(db.sent.length, before, "nothing to write: nothing sent");
});
