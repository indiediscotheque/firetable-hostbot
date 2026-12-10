// The week in numbers (lib/room-stats.js) against an in-memory database. No
// emulators needed:
//   cd test && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { fakeDb } from "./fake-db.mjs";

const require = createRequire(import.meta.url);
const stats = require("../lib/room-stats.js");
const charts = require("../lib/charts.js");
const playLog = require("../lib/play-log.js");

const local = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const play = (s, w, extra) => Object.assign({ k: "1" + s.toLowerCase(), s, a: "Artist " + s, t: "Title " + s, dj: "dj1", djid: "u1", w, p: 200, d: 210, sk: false, pc: 3 }, extra);

test("a week's numbers: plays that count, songs, artists, DJs, time, fires, first plays, days and hours", () => {
  const w = stats.weekNumbers([
    play("A", local(2026, 12, 7, 9), { f: 2 }),            // Monday
    play("A", local(2026, 12, 7, 21), { djid: "u2", k: "1a2", pc: 0 }),
    play("B", local(2026, 12, 9, 9), { a: " artist a ", sk: true, p: 40 }), // Wednesday, skipped after 40 s: counts
    play("C", local(2026, 12, 13, 23), { sk: true, p: 10 }), // skipped after 10 s: doesn't count
    play("D", local(2026, 12, 13, 23), { djid: "bot", p: 500 }) // Sunday, longer than the song: its length
  ], { house: (u) => u === "bot" });
  assert.equal(w.plays, 4);
  assert.equal(w.songs, 3);
  assert.equal(w.artists, 2, "the same artist line, spelled loosely, is one artist");
  assert.equal(w.djs, 2, "the room's own bot isn't a DJ");
  assert.equal(w.secs, 200 + 200 + 40 + 210);
  assert.equal(w.fires, 2);
  assert.equal(w.ended, 3);
  assert.equal(w.firsts, 1);
  assert.deepEqual(w.days, [2, 0, 1, 0, 0, 0, 1]);
  assert.equal(w.hours.reduce((a, b) => a + b, 0), 4);
  assert.equal(w.hours[new Date(local(2026, 12, 7, 9)).getUTCHours()] >= 1, true, "hours are UTC, for each visitor's own clock");
});

test("first plays are only counted when the plays say (the log has them since December 2026)", () => {
  const w = stats.weekNumbers([play("A", 1, { pc: undefined }), play("B", 2, { pc: 0 })]);
  assert.equal(w.firsts, null);
});

test("the play log says how often the room played a song before", () => {
  const s = { cid: "abc", type: 1, started: 1000, artist: "A", title: "T", playcount: "4" };
  assert.equal(playLog.entryFor(s, { ranOut: true, fires: 0, now: 200000 }).pc, 4);
  assert.equal(playLog.entryFor(Object.assign({}, s, { playcount: 0 }), { ranOut: true, fires: 0, now: 200000 }).pc, 0);
  assert.equal(playLog.entryFor(Object.assign({}, s, { playcount: undefined }), { ranOut: true, fires: 0, now: 200000 }).pc, null, "unknown: nothing saved (the database drops a null)");
  assert.equal(playLog.isFresh({ postedDate: 0, playcount: 0 }, 5 * 86400000), true);
  assert.equal(playLog.isFresh({ postedDate: 0, playcount: "2" }, 5 * 86400000), false);
  assert.equal(playLog.isFresh({ postedDate: 0 }, 40 * 86400000), false);
});

test("genres week by week: the most played named, the rest Other, this week's top", () => {
  const g = { A: "house", B: "house", C: "synthpop", D: "indie", E: null };
  const weeks = [
    { id: "2026-W49", plays: [play("A", 1), play("C", 2), play("E", 3)] },
    { id: "2026-W50", plays: [play("A", 4), play("B", 5), play("D", 6), play("D", 7, { sk: true, p: 5 })] }
  ];
  const got = stats.genreWeeks(weeks, (e) => g[e.s]);
  assert.deepEqual(got.weeks, ["2026-W49", "2026-W50"]);
  assert.deepEqual(got.names, ["house", "indie", "synthpop"]);
  assert.deepEqual(got.n, [[1, 2], [0, 1], [1, 0]]);
  assert.deepEqual(got.other, [0, 0]);
  assert.deepEqual(got.top, [["house", 2], ["indie", 1]]);
  assert.equal(stats.genreWeeks([{ id: "x", plays: [play("E", 1)] }], () => null), null);
});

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

test("the publisher: this week from the window only, written once, and its id listed", async () => {
  const db = fakeDb({ globalSongs: { A: { genres: ["house"] }, B: { genres: ["indie", "pop"] } } });
  const now = local(2026, 12, 10, 15);
  const id = charts.weekId(now);
  const from = charts.rangeOf("week", id).from;
  const plays = [play("A", from - 3 * 86400000), play("A", from + 3600000), play("B", from + 7200000)];
  const asked = [];
  const written = {};
  const rs = stats.createRoomStats({
    db, now: () => now,
    reaches: () => Promise.resolve(from - 20 * 86400000), // two whole weeks before this one, and a bit
    playsBetween: (a, b) => { asked.push([a, b]); return Promise.resolve(plays.filter((e) => e.w >= a && e.w < b)); },
    write: (path, value) => { written[path] = value; return Promise.resolve(true); }
  });
  assert.equal(await rs.refresh(), true);
  assert.ok(asked[0][0] >= from - 20 * 86400000, "never reads past what the window holds");
  const s = written["discover/stats/" + id];
  assert.equal(s.plays, 2);
  assert.equal(s.prev.plays, 1);
  assert.deepEqual(s.genres.top, [["house", 1], ["indie", 1]]);
  assert.equal(written["discover/statsIds/" + id], true);
  // a week with no plays isn't published
  const empty = stats.createRoomStats({ db, now: () => now, playsBetween: () => Promise.resolve([]), write: () => { throw new Error("wrote"); } });
  assert.equal(await empty.refresh(), false);
});
