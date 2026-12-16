// Discover's public data (lib/discover.js): what it reads from the database
// and writes back (once, then only what changed), and names left out for
// members who asked. Against an in-memory database. No emulators needed:
//   cd test && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { fakeDb } from "./fake-db.mjs";

const require = createRequire(import.meta.url);
const discover = require("../lib/discover.js");

const local = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();

// ------------------------------------------------------------ periods

// --------------------------------------------------------------- charts

const play = (s, w, extra) => Object.assign({ k: "1" + s.toLowerCase(), s, a: "Artist " + s, t: "Title " + s, dj: "dj1", djid: "u1", w, p: 200, sk: false }, extra);

// ------------------------------------------------------------- releases

// ------------------------------------------------------- the publisher

function setup(data, extra = {}) {
  const db = fakeDb(data);
  const users = { u1: { username: "dj1" }, u2: { username: "dj2" }, u3: { username: "quiet", publicName: false } };
  const logs = [];
  const d = discover.createDiscover(Object.assign({
    db, now: () => local(2026, 11, 10),
    hidden: (uid) => !!(users[uid] && users[uid].publicName === false),
    uidOf: (name) => Object.keys(users).find((k) => users[k].username === name) || false,
    nameOf: (uid) => (users[uid] || {}).username || null,
    playlist: async () => ({ tracks: [] }), snippets: async () => ({}), colors: async () => ({ color: "#123456", txt: "#fff" }),
    sources: [{ year: 2026, id: "PL2026" }],
    log: (m) => logs.push(m)
  }, extra));
  return { db, d, logs };
}

test("theme nights: one theme, plays no more than 2 hours apart; short ones and opted-out names left out", () => {
  const H = 3600000, T = local(2026, 11, 6, 20);
  const plays = [
    play("A", T, { th: "Italo Night", f: 2 }), play("B", T + 0.1 * H, { th: "Italo Night", djid: "u3", dj: "quiet" }), play("C", T + 0.2 * H, { th: "Italo Night" }),
    play("D", T + 0.3 * H, { th: "Italo Night", sk: true, p: 5 }),        // a skip doesn't count
    play("E", T + 3 * H, { th: "Italo Night" }),                          // 2+ hours later: another night (too short)
    play("F", T + 3.1 * H, { th: "Synth Sunday" }), play("G", T + 3.2 * H, { th: "Synth Sunday" }), play("H", T + 3.3 * H, { th: "Synth Sunday" }),
    play("I", T + 3.4 * H)                                                // no theme saved
  ];
  const nights = discover.themeNights(plays, { hidden: (uid) => uid === "u3" });
  assert.deepEqual(nights.map((n) => [n.theme, n.n]), [["Italo Night", 3], ["Synth Sunday", 3]]);
  assert.equal(nights[0].id, "n" + T.toString(36), "the id is the night's first play: it never changes as the night grows");
  assert.deepEqual(nights[0].djs, ["dj1"]);
  assert.equal(nights[0].rows[1].dj, null, "opted out");
  assert.equal(nights[0].rows[0].f, 2);
});

test("fires earned: each DJ's fires and most-fired songs; opted-out names, skips and plays without fires left out", () => {
  const T = local(2026, 11, 6, 20);
  const plays = [
    play("A", T, { f: 3 }), play("A", T + 1, { f: 2 }), play("B", T + 2, { f: 4 }), play("C", T + 3),
    play("D", T + 4, { f: 5, djid: "u3", dj: "quiet" }),          // opted out: not listed (still counts for "since")
    play("E", T + 5, { f: 9, sk: true, p: 5 }),                   // a skip doesn't count
    play("F", T + 6, { f: 1, djid: "u2", dj: "dj2" })
  ];
  const got = discover.djFires(plays, { hidden: (uid) => uid === "u3" });
  assert.equal(got.since, T);
  assert.deepEqual(Object.keys(got.djs).sort(), ["u1", "u2"]);
  assert.deepEqual([got.djs.u1.fires, got.djs.u1.plays], [9, 3]);
  assert.deepEqual(got.djs.u1.songs.map((r) => [r.key, r.fires, r.plays, r.top]), [["A", 5, 2, 3], ["B", 4, 1, 4]]);
  assert.deepEqual(got.index.map((x) => [x.djid, x.fires]), [["u1", 9], ["u2", 1]]);
});

// ------------------------------------------------- what it costs to run

test("the play log window: downloaded once, then each new play; older spans are left to a read", async () => {
  const now = local(2026, 11, 10);
  const { db } = setup({ playLog: { a: play("A", now - 80 * 86400000), b: play("B", now - 3 * 86400000), c: play("C", now - 86400000) } });
  const win = discover.playLogWindow(db, { now: () => now, days: 70 });
  assert.equal(await win.ready, true);
  assert.equal(win.size(), 2, "80 days back is outside the window");
  assert.deepEqual((await win.between(now - 7 * 86400000, now + 1)).map((e) => e.s), ["B", "C"]);
  assert.equal(await win.between(now - 90 * 86400000, now), null, "older than the window: read it instead");
  const readsBefore = db.reads.length;
  await db.ref("playLog").push(play("D", now - 1000));
  await db.ref("playLog").push(play("E", now - 2000));
  assert.deepEqual((await win.between(now - 86400000 - 1, now + 1)).map((e) => e.s), ["C", "E", "D"], "oldest first");
  assert.equal(db.reads.length, readsBefore, "new plays arrive without a read");
});

test("the play log window on disk: a restart reads only the plays since the copy", async () => {
  const fs = require("fs"), os = require("os"), path = require("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ft-window-"));
  const file = path.join(dir, "cache", "playlog-window.json");
  const D = 86400000;
  let now = local(2026, 11, 10);
  const playLog = {};
  for (let i = 0; i < 40; i++) playLog["p" + String(i).padStart(2, "0")] = play("S" + i, now - (40 - i) * D);
  const { db } = setup({ playLog });
  const sent = () => db.fetched.filter((f) => f.p === "playLog").reduce((n, f) => n + f.n, 0);
  const logs = [];
  const first = discover.playLogWindow(db, { now: () => now, file, log: (m) => logs.push(m) });
  await first.ready;
  assert.equal(sent(), 40, "no copy yet: the whole window");
  assert.equal(await first.save(), true);
  assert.ok(fs.existsSync(file) && !fs.existsSync(file + ".tmp"), "written whole, then renamed");

  // a day later the bot restarts; two plays came in meanwhile
  now += D;
  await db.ref("playLog").push(play("N1", now - 3 * 3600000));
  await db.ref("playLog").push(play("N2", now - 3600000));
  const before = sent();
  const second = discover.playLogWindow(db, { now: () => now, file, log: (m) => logs.push(m) });
  await second.ready;
  assert.ok(sent() - before <= 3, "only the last play's overlap and what's new: " + (sent() - before));
  assert.equal(second.size(), 42, "the 40 from disk and the two new ones");
  const all = await second.between(now - 70 * D, now + 1);
  assert.deepEqual(all.slice(-3).map((e) => e.s), ["S39", "N1", "N2"], "the copy and the database, merged in order");
  assert.ok(logs.some((m) => /play log from disk \(40 plays\)/.test(m)), logs.join("\n"));

  // the bot's own settings name the same place: CACHE_DIR and FIREBASE_DB
  const b0 = sent();
  const fromEnv = discover.playLogWindow(db, { now: () => now, env: { CACHE_DIR: path.dirname(file) } });
  await fromEnv.ready;
  assert.ok(sent() - b0 <= 3, "CACHE_DIR finds the copy");
  assert.equal(fromEnv.size(), 42);

  // a copy from another database, that doesn't reach back far enough, or is unreadable, is ignored
  const b1 = sent();
  await discover.playLogWindow(db, { now: () => now, file, source: "https://other.example" }).ready;
  assert.equal(sent() - b1, 42, "another database's copy: the whole window");
  fs.writeFileSync(file, JSON.stringify({ v: 1, source: "", covered: now, plays: [] }));
  const b2 = sent();
  await discover.playLogWindow(db, { now: () => now, file }).ready;
  assert.equal(sent() - b2, 42, "too short: the whole window again");
  fs.writeFileSync(file, "{not json");
  const b3 = sent();
  const fresh = discover.playLogWindow(db, { now: () => now, file });
  await fresh.ready;
  assert.equal(sent() - b3, 42, "unreadable: the whole window again");
  assert.equal(fresh.size(), 42);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the day's archive read downloads only what's older than the window", async () => {
  const now = local(2026, 12, 20), D = 86400000;
  const playLog = {
    o1: play("A", now - 200 * D), o2: play("A", now - 150 * D), o3: play("B", now - 100 * D), // older than the window
    w1: play("A", now - 20 * D), w2: play("C", now - 2 * D) // the window holds these
  };
  const db0 = setup({ playLog }, { now: () => now });
  const win = discover.playLogWindow(db0.db, { now: () => now });
  const { d } = setup({}, { db: db0.db, now: () => now, playLog: win });
  await win.ready;
  const before = db0.db.fetched.length;
  await d.refreshPeriod("year");
  const sent = db0.db.fetched.slice(before).filter((f) => f.p === "playLog").reduce((n, f) => n + f.n, 0);
  assert.equal(sent, 3, "only the three older plays were downloaded");
  assert.equal(db0.db.get("discover/charts/year/2026").plays, 5, "the chart still counts all five");
});

test("with the window on disk, the day's older plays come from disk: each day downloads only the day that left the window", async () => {
  const fs = require("fs"), os = require("os"), path = require("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ft-archive-"));
  const file = path.join(dir, "playlog-window.json");
  const D = 86400000;
  let now = local(2026, 12, 20);
  const playLog = {};
  // one play a day for 300 days: 70 in the window, 230 older
  for (let i = 1; i <= 300; i++) playLog["p" + String(i).padStart(3, "0")] = play("S" + (i % 7), now - i * D + 3600000);
  const db0 = setup({ playLog }, { now: () => now });
  const db = db0.db;
  const sent = () => db.fetched.filter((f) => f.p === "playLog").reduce((n, f) => n + f.n, 0);
  const day = async () => {
    const win = discover.playLogWindow(db, { now: () => now, file }); // a restart each day: the worst case
    const { d } = setup({}, { db, now: () => now, playLog: win });
    await win.ready;
    const before = sent();
    await Promise.all([d.refreshPeriod("year"), d.refreshThemes(24 * 400), d.refreshFires()]);
    return { older: sent() - before, d };
  };
  const first = await day();
  assert.ok(first.older >= 200, "the first day reads the older plays: " + first.older);
  const plays = db.get("discover/charts/year/2026").plays;
  assert.ok(fs.existsSync(path.join(dir, "playlog-archive.json")), "and keeps them beside the window's copy");

  now += D;
  const second = await day();
  assert.ok(second.older <= 2, "the next day reads only the day that left the window: " + second.older);
  assert.equal(db.get("discover/charts/year/2026").plays, plays, "the same chart");

  // an unreadable copy: read whole again, and saved again
  fs.writeFileSync(path.join(dir, "playlog-archive.json"), "{oops");
  now += D;
  const third = await day();
  assert.ok(third.older >= 200, "unreadable: read whole: " + third.older);
  now += D;
  assert.ok((await day()).older <= 2, "and kept again");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the chart after each song reads no play log, and an unchanged chart isn't sent again", async () => {
  let now = local(2026, 11, 5);
  const playLog = { p0: play("A", local(2026, 10, 28)), p1: play("A", local(2026, 11, 3)), p2: play("B", local(2026, 11, 4)) };
  const db0 = setup({ playLog }, { now: () => now });
  const win = discover.playLogWindow(db0.db, { now: () => now });
  const db = db0.db;
  const { d } = setup({}, { db, now: () => now, playLog: win });
  await win.ready; // its first download (one listener; the SDK answers this from it)
  const base = db.reads.filter((p) => p === "playLog").length;
  await d.refreshPeriod("week");
  const reads = () => db.reads.filter((p) => p === "playLog").length - base;
  const chartWrites = () => db.sent.filter((w) => w.paths.some((p) => p.startsWith("discover/charts/week/"))).length;
  assert.equal(reads(), 0, "the window answers for this week and last");
  const written = chartWrites();
  assert.equal(written, 2, "last week finished, this week's made");
  const before = db.reads.length;
  now += 60000;
  await d.refreshPeriod("week");
  assert.equal(chartWrites(), written, "nothing new: nothing sent");
  assert.equal(db.reads.length, before, "last week's chart and list are remembered, not read again");
  await db.ref("playLog").push(play("B", now));
  now += 60000;
  await d.refreshPeriod("week");
  assert.equal(chartWrites(), written + 1, "a new play: the week's chart again");
  const last = db.sent[db.sent.length - 1];
  assert.ok(last.paths.every((p) => !/^discover\/charts\/week\/[^/]+$/.test(p)), "only the parts that changed: " + last.paths.join(", "));
  assert.ok(last.paths.some((p) => /^discover\/charts\/week\/2026-W45\/rows\//.test(p)));
  assert.deepEqual(db.get("discover/charts/week/2026-W45").rows.map((r) => r.key + ":" + r.plays), ["B:2", "A:1"]);
  assert.equal(reads(), 0);
});

test("the day's long spans (the year, theme nights, fires) share one read of the play log", async () => {
  const now = local(2026, 11, 10, 23);
  const playLog = {};
  for (let i = 0; i < 6; i++) playLog["p" + i] = play("S" + i, now - (i * 50 + 1) * 86400000, { f: 1, th: "Old Night" });
  const db0 = setup({ playLog, discover: { charts: { year: { 2025: { final: true, rows: [] } } } } }, { now: () => now });
  const win = discover.playLogWindow(db0.db, { now: () => now });
  const db = db0.db;
  const { d } = setup({}, { db, now: () => now, playLog: win });
  await win.ready;
  const base = db.reads.filter((p) => p === "playLog").length;
  const reads = () => db.reads.filter((p) => p === "playLog").length - base;
  await Promise.all([d.refreshPeriod("year"), d.refreshThemes(24 * 400), d.refreshFires()]);
  assert.equal(reads(), 1, "one read for all three");
  assert.equal(db.get("discover/charts/year/2026").plays, 6);
  await d.refreshFires();
  assert.equal(reads(), 1, "and it serves the day's other jobs");
});

test("only the theme nights that changed are written", async () => {
  const H = 3600000, now = local(2026, 11, 10, 23);
  const playLog = {};
  ["A", "B", "C"].forEach((s, i) => { playLog["p" + i] = play(s, now - (3 - i * 0.1) * H, { th: "Italo Night" }); });
  const { db, d } = setup({ playLog }, { now: () => now });
  await d.refreshThemes(36);
  const n = db.writes.length;
  await d.refreshThemes(36);
  assert.equal(db.writes.length, n);
});
