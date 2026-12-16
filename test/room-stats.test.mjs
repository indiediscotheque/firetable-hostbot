// The week in numbers (lib/room-stats.js): DJs are named only when they show
// their name. No emulators needed:
//   cd test && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const stats = require("../lib/room-stats.js");
const charts = require("../lib/charts.js");

const play = (s, w, extra) => Object.assign({ k: "1" + s.toLowerCase(), s, a: "Artist " + s, t: "Title " + s, dj: "dj1", djid: "u1", w, p: 200, d: 210, sk: false, pc: 3 }, extra);

test("a week's stats: the week before, the average, top artists and DJs (named only when they show it)", () => {
  const id = "2026-W50";
  const at = (wid, h) => charts.rangeOf("week", wid).from + h * 3600000;
  const weeks = [
    { id: "2026-W48", plays: [play("A", at("2026-W48", 10))] },
    { id: "2026-W49", plays: [play("A", at("2026-W49", 10)), play("B", at("2026-W49", 11))] },
    { id, plays: [play("A", at(id, 10)), play("A", at(id, 30), { djid: "hid", dj: "Hidden" }), play("B", at(id, 50), { djid: "u2", dj: "old name", f: 3 })] }
  ];
  const s = stats.buildStats(id, weeks, { now: at(id, 60), hidden: (u) => u === "hid", nameOf: (u) => (u === "u2" ? "New Name" : null), genreOf: () => "house" });
  assert.equal(s.id, id);
  assert.equal(s.final, false);
  assert.equal(s.plays, 3);
  assert.equal(s.prev.plays, 2);
  assert.equal(s.artists, 2, "the count of artists stays a count beside the top artists");
  assert.equal(s.avg.weeks, 2);
  assert.equal(s.avg.plays, 1.5);
  assert.equal(s.avg.days.length, 7);
  assert.deepEqual(s.topArtists.map((a) => [a.a, a.n]), [["Artist A", 2], ["Artist B", 1]]);
  assert.equal(s.topArtists[0].cid, "a");
  assert.deepEqual(s.topDjs.map((d) => [d.dj, d.n]), [["New Name", 1], ["dj1", 1]], "most plays first, then the latest");
  assert.equal(s.topDjs.some((d) => d.djid === "hid"), false, "a DJ who hides their name isn't listed");
  assert.equal(s.topDjs.find((d) => d.djid === "u2").dj, "New Name", "DJs go by their name now");
  assert.equal(s.topDjs.find((d) => d.djid === "u2").f, 3);
  assert.deepEqual(s.genres.weeks, ["2026-W48", "2026-W49", id]);
  assert.equal(JSON.stringify(s).includes("undefined"), false);
});
