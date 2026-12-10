// Tag fixes everywhere Discover shows a song (lib/tag-fixes.js), against an
// in-memory database. No emulators needed:
//   cd test && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { fakeDb } from "./fake-db.mjs";

const require = createRequire(import.meta.url);
const { createTagFixes, fixFor, artistKey } = require("../lib/tag-fixes.js");
const { eachRow } = require("../lib/discover.js");

const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 10, 12);

test("fixFor: a row's upload, else its track, else its artist respelled; nothing when it shows them already", () => {
  const fixes = {
    "1aaa": { a: "Fleetwood Mac", t: "Dreams", at: 1 },
    "sTRACK1": { a: "Miami Horror", t: "I Look to You", at: 1 },
    [artistKey("POOLSIDE")]: { a: "Poolside", at: 1 }
  };
  assert.deepEqual(fixFor({ type: 1, cid: "aaa", a: "Fleetwood Mac", t: "Drems" }, fixes), { a: "Fleetwood Mac", t: "Dreams" });
  assert.deepEqual(fixFor({ type: 1, cid: "zzz", key: "TRACK1", a: "Miami Horor", t: "I Look To You" }, fixes), { a: "Miami Horror", t: "I Look to You" }, "a chart row's track");
  assert.deepEqual(fixFor({ type: 1, cid: "zzz", s: "TRACK1", a: "x", t: "y" }, fixes), { a: "Miami Horror", t: "I Look to You" }, "a countdown row's track");
  assert.equal(fixFor({ type: 1, cid: "zzz", key: "u1TRACK1", a: "x", t: "y" }, fixes), null, "a chart row keyed by its upload names no track");
  assert.deepEqual(fixFor({ type: 1, cid: "q", a: "POOLSIDE", t: "Harvest Moon" }, fixes), { a: "Poolside", t: "Harvest Moon" }, "an artist respelled");
  assert.equal(fixFor({ type: 1, cid: "q", a: "POOLSIDE & Friend", t: "X" }, fixes), null, "only the artist field that's exactly the old spelling");
  assert.equal(fixFor({ type: 1, cid: "aaa", a: "Fleetwood Mac", t: "Dreams" }, fixes), null, "already right");
  assert.equal(artistKey("Mr. Oizo"), "aMr%2E%20Oizo", "safe as a database key");
});

test("a fix is noted for every page: its uploads now, the artist respelled, and its tracks' new names a moment later", async () => {
  const db = fakeDb({
    globalTracks: { "1aaa": { song: "t1" }, "1bbb": { song: "t1" } },
    globalSongs: { t1: { artist: "Poolside", title: "Harvest Moon", plays: 9 } }
  });
  const waits = [];
  const f = createTagFixes({ db: () => db, now: () => T0, eachRow, wait: async (ms) => { waits.push(ms); }, log: () => {} });
  const n = await f.record({ "1aaa": { artist: "Poolside", title: "Harvest Moon" }, "1bbb": { artist: "Poolside", title: "Harvest Moon" },
    "a:POOLSIDE": { artist: "Poolside" }, "a:Same": { artist: "Same" }, "junk/key": { artist: "x" } });
  const fixes = db.get("discover/fixes");
  assert.deepEqual(Object.keys(fixes).sort(), ["1aaa", "1bbb", "aPOOLSIDE", "st1"]);
  assert.deepEqual(fixes["1aaa"], { a: "Poolside", t: "Harvest Moon", at: T0 });
  assert.deepEqual(fixes.aPOOLSIDE, { a: "Poolside", at: T0 });
  assert.deepEqual(fixes.st1, { a: "Poolside", t: "Harvest Moon", at: T0 }, "the track as it's named now (globalSongs)");
  assert.equal(n, 4);
  assert.deepEqual(waits, [15000], "its track is looked up once the fix has renamed it");
  assert.ok(!db.reads.includes("globalSongs/t1"), "two small reads a track, never its whole record");
});

test("daily: new fixes go on every chart (finished ones too) and every countdown year; nothing read on a day without one; let go once the library has them", async () => {
  const row = (cid, a, t, extra) => ({ type: 1, cid, a, t, plays: 3, ...extra });
  const db = fakeDb({
    discover: {
      fixes: {
        "1aaa": { a: "Fleetwood Mac", t: "Dreams", at: T0 - 2 * DAY },
        sT9: { a: "Miami Horror", t: "I Look to You", at: T0 - 2 * DAY },
        [artistKey("POOLSIDE")]: { a: "Poolside", at: T0 - DAY }
      },
      chartIds: { week: { "2026-W40": true, "2026-W49": true }, year: { 2026: true } },
      charts: {
        week: { "2026-W40": { rows: [row("aaa", "Fleetwood Mac", "Drems", { key: "T1" })] }, "2026-W49": { rows: [row("ok1", "Fine", "Song", { key: "T5" })] } },
        year: { 2026: { rows: [row("zzz", "Miami Horor", "I Look To You", { key: "T9" }), row("ppp", "POOLSIDE", "Harvest Moon", { key: "T7" })] } },
        all: { all: { rows: [row("aaa", "Fleetwood Mac", "Drems", { key: "T1" })] } }
      },
      lib: { meta: { at: T0 - 3 * DAY } }
    },
    countdown: { years: { 2025: { 1: { rank: 1, s: "T9", ...row("zzz", "Miami Horor", "I Look To You") }, about: { backfilled: true },
      bonus: { 0: { rank: 101, ...row("aaa", "Fleetwood Mac", "Drems") } } } } }
  });
  let now = T0;
  const said = [];
  const f = createTagFixes({ db: () => db, now: () => now, eachRow, wait: async () => {}, log: (m) => said.push(m) });
  const r = await f.sweep();
  assert.equal(r.rows, 6);
  assert.equal(db.get("discover/charts/week/2026-W40").rows[0].t, "Dreams", "a finished week");
  assert.equal(db.get("discover/charts/all/all").rows[0].t, "Dreams", "the all-time chart");
  assert.deepEqual(db.get("discover/charts/year/2026").rows.map((x) => x.a + " - " + x.t), ["Miami Horror - I Look to You", "Poolside - Harvest Moon"], "by track, and an artist respelled");
  assert.equal(db.get("countdown/years/2025/1").a, "Miami Horror", "a countdown year, by its track");
  assert.equal(db.get("countdown/years/2025/bonus/0").t, "Dreams", "and its bonus songs");
  assert.equal(db.get("discover/charts/week/2026-W49").rows[0].t, "Song", "rows with no fix stay");
  assert.ok(db.sent.every((s) => s.paths.every((p) => /\/[at]$|discoverCache|discover\/fixes/.test(p))), "only the fields that change");
  assert.equal(db.get("discoverCache/fixesSwept"), T0 - DAY);
  assert.equal(Object.keys(db.get("discover/fixes")).length, 3, "the library is older than every fix: all kept");
  // the next day: nothing new, so no chart is read
  const reads = db.reads.length;
  now = T0 + DAY;
  await f.sweep();
  assert.deepEqual(db.reads.slice(reads).sort(), ["discover/fixes", "discover/lib/meta/at", "discoverCache/fixesSwept"]);
  // the library is rebuilt with the first two: they go; the respelling (after it) stays
  await db.ref("discover/lib/meta").update({ at: T0 - DAY + 12 * 3600000 - 1 });
  await f.sweep();
  assert.deepEqual(Object.keys(db.get("discover/fixes")), [artistKey("POOLSIDE")]);
  // and after 30 days whatever happens
  now = T0 + 31 * DAY;
  await f.sweep();
  assert.equal(Object.keys(db.get("discover/fixes") || {}).length, 0);
  assert.ok(said.some((m) => /6 published rows fixed/.test(m)));
});
