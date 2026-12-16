// The play history toolkit (tools/history) where a mistake can't be taken back
// or is paid for (CLAUDE.md, "Tests"): a mod's fix is never written over, a
// publish can be undone, a name hidden on request stays hidden, the year-end
// countdown's list, and what a run reads from the database. On small made-up
// exports shaped like the real ones. No emulators needed:
//   cd test && npm run test:history
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { execFileSync } from "child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const require = createRequire(import.meta.url);
const tags = require("../lib/tags.js");
const ROOT = new URL("..", import.meta.url).pathname;
const FIX = new URL("./fixtures/history/", import.meta.url).pathname;
const key = (a, t) => tags.trackKey(a, t);

test("a mod's fix is final: since November 2026 it names the track and the artist letter for letter, over the most played spelling, YouTube Music's accents and the tags it replaced", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  const fixedAt = Date.UTC(2026, 11, 3);
  try {
    // "Drems" was played 600 times before a mod fixed it; the artist was respelled on one song and
    // the fix spread to the others; an older fix (2024) keeps the old rule (capitals, never accents)
    const playLog = {};
    for (let i = 0; i < 600; i++) playLog["-p" + i] = { k: "1dreams00001", a: "Fleetwood Mac", t: "Drems", dj: "Chris", w: 1700000000000 + i * 60000 };
    writeFileSync(join(dir, "fb.json"), JSON.stringify({
      globalTracks: {
        "1dreams00001": { artist: "Fleetwood Mac", title: "Dreams", type: 1, first_play_date: 1700000000000 },
        "1overpow0001": { artist: "Roisin Murphy", title: "Overpowered", type: 1, first_play_date: 1600000000000 },
        "1ramalam0001": { artist: "Roisin Murphy", title: "Ramalama (Bang Bang)", type: 1, first_play_date: 1600000000000 },
        "1innerbl0001": { artist: "Rufus Du Sol", title: "Innerbloom", type: 1, first_play_date: 1600000000000 },
        "1totale00001": { artist: "Sebastian", title: "Total", type: 1, first_play_date: 1600000000000 }
      },
      playLog,
      tagLog: {
        "-f1": { k: "1dreams00001", a: "Fleetwood Mac", t: "Dreams", fa: "Fleetwood Mac", ft: "Drems", by: "boss", at: fixedAt },
        // written without accents on purpose, against YouTube Music's "Róisín Murphy"
        "-f2": { k: "1overpow0001", a: "Roisin Murphy", t: "Overpowered", fa: "Róisín Murphy", ft: "Overpowered", by: "boss", at: fixedAt },
        "-f3": { k: "1innerbl0001", a: "RÜFÜS DU SOL", t: "Innerbloom", fa: "Rufus Du Sol", ft: "Innerbloom", by: "boss", at: fixedAt },
        "-f4": { k: "1totale00001", a: "SebastiAn", t: "Total", by: "boss", at: 1715000000000 }
      }
    }));
    run("import-firebase", join(dir, "fb.json"));
    const store = require("../tools/history/store.js");
    const db = store.open(dir);
    db.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES ('ytm', 'roisinmurphy', ?, 1)").run(JSON.stringify({ names: ["Róisín Murphy", "Róisín Murphy", "Róisín Murphy"] }));
    db.close();
    run("reconcile");
    assert.match(run("lookup", "Fleetwood Mac - Dreams"), /track \S+: Fleetwood Mac - Dreams\n/, "the fix beats 600 plays of the old spelling");
    assert.match(run("lookup", "Roisin Murphy - Overpowered"), /track \S+: Roisin Murphy - Overpowered\n/, "letter for letter: no accents put back over a mod's fix");
    assert.match(run("lookup", "Roisin Murphy - Ramalama (Bang Bang)"), /track \S+: Roisin Murphy - Ramalama \(Bang Bang\)\n/, "and the artist is written that way on their other songs");
    assert.match(run("lookup", "Rufus Du Sol - Innerbloom"), /track \S+: RÜFÜS DU SOL - Innerbloom\n/, "the tags a fix replaced are never taken for a fix");
    assert.match(run("lookup", "Sebastian - Total"), /track \S+: SebastiAn - Total\n/, "an older fix keeps the old rule (its capitals stand)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a mod's fix is final when publishing: an upload retagged since the history read it, or fixed while the run went, keeps its tags and its track's name", async () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  const fb = require("../tools/history/firebase.js");
  const realClient = fb.client;
  try {
    const fixture = JSON.parse(readFileSync(FIX + "firebase-tidy.json", "utf8"));
    writeFileSync(join(dir, "fb.json"), JSON.stringify(fixture));
    run("import-firebase", join(dir, "fb.json"));
    run("reconcile");
    const store = require("../tools/history/store.js");
    const readAt = Date.now() - 60000;
    let db = store.open(dir);
    store.setState(db, "fb:readAt", readAt);
    db.close();
    // since the history read the room: a mod's spread respelled one upload, and another was fixed (tagLog)
    const root = { globalTracks: JSON.parse(JSON.stringify(fixture.globalTracks)), tagLog: {} };
    root.globalTracks["1eeeeeeeeee"].artist = "TAME IMPALA";
    root.globalTracks["1ggggggggggg"].title = "Get Lucky (a mod's fix)";
    root.globalTracks["1ggggggggggg"].song = "tFIXEDSONG";
    root.tagLog["-late"] = { k: "1ggggggggggg", a: root.globalTracks["1ggggggggggg"].artist, t: "Get Lucky (a mod's fix)", at: readAt + 1000 };
    const at = (p) => p.split("/").filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), root);
    const put = (p, v) => {
      const ks = p.split("/").filter(Boolean);
      let o = root;
      ks.slice(0, -1).forEach((k) => { o = o[k] = o[k] && typeof o[k] === "object" ? o[k] : {}; });
      if (v === null) delete o[ks[ks.length - 1]];
      else o[ks[ks.length - 1]] = JSON.parse(JSON.stringify(v, (k, x) => (x && x[".sv"] ? Date.now() : x)));
    };
    const asked = [];
    fb.client = () => ({
      get: async (p, q) => {
        asked.push(p + (q && q.startAt ? "?startAt" : ""));
        if (p === "tagLog" && q && q.startAt) return Object.fromEntries(Object.entries(root.tagLog).filter(([, v]) => v.at >= Number(q.startAt)));
        return JSON.parse(JSON.stringify(at(p) ?? null));
      },
      getPaged: async (p, size, onPage) => onPage(JSON.parse(JSON.stringify(at(p) || {}))),
      update: async (u) => { Object.entries(u).forEach(([p, v]) => put(p, v)); },
      uid: async () => "bot"
    });
    const { publish } = require("../tools/history/publish.js");
    db = store.open(dir);
    const said = [];
    const r = await publish(db, {}, { dir, write: true, tidy: "junk", restoreAccents: true }, (m) => said.push(m));
    db.close();
    assert.equal(root.globalTracks["1eeeeeeeeee"].artist, "TAME IMPALA", "retagged since the history read it: kept, not tidied back");
    assert.equal(root.globalTracks["1ggggggggggg"].title, "Get Lucky (a mod's fix)", "fixed while the run went: kept");
    assert.equal(root.globalSongs && root.globalSongs.tFIXEDSONG, undefined, "and its track's name isn't written over");
    assert.ok(asked.includes("tagLog?startAt"), "the run's new fixes: one query");
    assert.ok(said.some((m) => /changed since the history was read keep their tags \(1 fixed while this ran\)/.test(m)), said.join("\n"));
    assert.ok(r.keptChanged >= 1);
  } finally {
    fb.client = realClient;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("undo: a publish backs up the tags it changes; a refused value is left out; undo-tags undoes every publish (not over a later fix)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  const fb = require("../tools/history/firebase.js");
  const realClient = fb.client;
  try {
    const fixture = JSON.parse(readFileSync(FIX + "firebase-tidy.json", "utf8"));
    // a story pasted in as a title (longer than the rules allow), and a tag the database refuses
    fixture.globalTracks["1storystory1"] = { artist: "Writer", title: "Story (Official Video) " + "and then ".repeat(70), type: 1, first_play_date: 1710000000000 };
    fixture.globalTracks["1refuseme001"] = { artist: "REFUSED", title: "Kept Out Of The Database (Official Video)", type: 1, first_play_date: 1710000000000 };
    writeFileSync(join(dir, "fb.json"), JSON.stringify(fixture));
    run("import-firebase", join(dir, "fb.json"));
    run("reconcile");
    // the room's database, in memory, with the rules' 500-character limit
    const root = { globalTracks: JSON.parse(JSON.stringify(fixture.globalTracks)) };
    const at = (p) => p.split("/").filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), root);
    const put = (p, v) => {
      const ks = p.split("/").filter(Boolean);
      let o = root;
      ks.slice(0, -1).forEach((k) => { o = o[k] = o[k] && typeof o[k] === "object" ? o[k] : {}; });
      if (v === null) delete o[ks[ks.length - 1]];
      else o[ks[ks.length - 1]] = JSON.parse(JSON.stringify(v, (k, x) => (x && x[".sv"] ? Date.now() : x)));
    };
    let failAfter = Infinity;
    fb.client = () => ({
      get: async (p) => JSON.parse(JSON.stringify(at(p) ?? null)),
      getPaged: async (p, size, onPage) => onPage(JSON.parse(JSON.stringify(at(p) || {}))),
      update: async (u) => {
        if (failAfter-- <= 0) throw new Error("network went away");
        const bad = Object.entries(u).some(([p, v]) => /^globalTracks\/[^/]+\/(artist|title)$/.test(p) && v !== null && (typeof v !== "string" || v.length > 500 || /REFUSED/.test(v)));
        if (bad) { const e = new Error("permission denied for "); e.denied = true; throw e; }
        Object.entries(u).forEach(([p, v]) => put(p, v));
      },
      uid: async () => "bot"
    });
    const store = require("../tools/history/store.js");
    const { publish, undoTags } = require("../tools/history/publish.js");
    const db = store.open(dir);
    const quiet = () => {};
    const said = [];
    // the first publish stops half way (backups written, some batches not)
    failAfter = 2; // the backups are written, then the connection drops
    await assert.rejects(publish(db, {}, { dir, write: true, tidy: "junk", restoreAccents: true }, quiet));
    failAfter = Infinity;
    await publish(db, {}, { dir, write: true, tidy: "junk", restoreAccents: true }, (m) => said.push(m));
    db.close();
    assert.equal(root.globalSongsMeta.ready, true, "the re-run finished");
    assert.equal(root.globalTracks["1eeeeeeeeee"].artist, "Tame Impala", "the publish tidied the upload's tags");
    assert.match(root.globalTracks["1storystory1"].title, /Official Video/, "a title too long for the rules is left as it is");
    assert.equal(root.globalTracks["1refuseme001"].title, "Kept Out Of The Database", "only the refused value is left out; the rest of its batch is written...");
    assert.ok(said.some((m) => /values the database refused were left out: globalTracks\/1refuseme001\//.test(m)), "...and named");
    assert.equal(Object.keys(root.historyArchive.tagBackupRuns).length, 2);
    // a mod retags a changed upload afterwards
    root.globalTracks["1ggggggggggg"].title = "Get Lucky (fixed by a mod)";
    const r = await undoTags({}, { write: true }, quiet);
    assert.equal(root.globalTracks["1eeeeeeeeee"].artist, "TameImpalaVEVO", "undo puts the old tags back, from both publishes");
    assert.equal(root.globalTracks["1eeeeeeeeee"].title, "Feels Like We Only Go Backwards (Official Video) HD");
    assert.equal(root.globalTracks["1ggggggggggg"].title, "Get Lucky (fixed by a mod)", "a fix made since is left alone");
    assert.ok(r.restored >= 1 && r.kept >= 1);
    assert.ok(Object.values(root.historyArchive.tagBackupRuns).every((x) => x.undone), "both publishes are marked undone");
    await assert.rejects(undoTags({}, { write: true }, quiet), /undone already/);
  } finally {
    fb.client = realClient;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Discover's library: genres, DJs, artists, years, Rising and On this day, and names hidden on request", () => {
  const dir = mkdtempSync(join(tmpdir(), "library-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    run("import-adam", FIX + "adam-trax.csv");
    run("import-lastfm", FIX + "lastfm.csv", "--user", "room");
    run("import-firebase", FIX + "firebase.json");
    run("reconcile");
    const store = require("../tools/history/store.js");
    const library = require("../tools/history/library.js");
    const db = store.open(dir);
    // genres as the genres step would leave them
    db.exec("CREATE TABLE IF NOT EXISTS track_genres (track_id TEXT PRIMARY KEY, genres TEXT, why TEXT)");
    const ids = db.prepare("SELECT id, artist FROM tracks WHERE plays > 0 ORDER BY plays DESC").all();
    ids.forEach((t, i) => db.prepare("INSERT OR REPLACE INTO track_genres VALUES (?, ?, '')").run(t.id, JSON.stringify(i % 2 ? ["Nu-Disco", "Disco"] : ["Indie Dance", "Nu-Disco"])));
    const djs = db.prepare("SELECT name FROM djs ORDER BY plays DESC").all().map((d) => d.name);
    const upload = db.prepare("SELECT cid, track_id FROM uploads WHERE type = 1 AND cid IS NOT NULL LIMIT 1").get();
    // a second upload of the same song, also on the year's playlist
    db.prepare("INSERT OR REPLACE INTO uploads (type, cid, track_id, artist, title) VALUES (1, 'sameSong002', ?, 'A', 'B')").run(upload.track_id);
    const users = { u1: { username: djs[0] }, u2: { username: djs[1], publicName: false } };
    const built = library.buildLibrary(db, {
      users, bpm: {}, cards: { c1: { owner: "u1" } },
      years: { 2017: [{ cid: upload.cid, artist: "A", title: "B" }, { cid: "sameSong002", artist: "A", title: "B" }, { cid: "notplayed01", artist: "New", title: "Find" }] },
      now: Date.UTC(2026, 10, 11), genreYearMin: 1
    });
    const u = built.updates;
    // every song, for the site's search: one row per song, most played first, counted in meta
    const songs = u["discover/lib/songs/0"];
    assert.ok(Array.isArray(songs) && songs.length >= 2, "the song index has the room's songs");
    assert.ok(songs.every((r) => r.length === 5 && typeof r[0] === "string" && r[1] && typeof r[2] === "number" && typeof r[3] === "string" && typeof r[4] === "number"), "rows are [artist, title, type, cid, plays]");
    assert.ok(songs.every((r, i) => i === 0 || songs[i - 1][4] >= r[4]), "most played first");
    assert.equal(new Set(songs.map((r) => r[2] + "_" + r[3])).size, songs.length, "each upload once");
    assert.equal(u["discover/lib/meta"].songs, songs.length);
    assert.match(u["discover/lib/meta"].songsHash, /^[0-9a-f]{16}$/);
    assert.equal(library.buildLibrary(db, { users, bpm: {}, cards: {}, now: Date.UTC(2027, 0, 1) }).updates["discover/lib/meta"].songsHash, u["discover/lib/meta"].songsHash,
      "the hash changes only when the songs do, so the site's deploy reads them only then");
    assert.ok(u["discover/lib/genres"]["nu-disco"].songs >= 2, "every track in its genres");
    assert.deepEqual(u["discover/lib/genres"]["indie-dance"].next, ["nu-disco"], "next door: genres that share songs");
    assert.equal(u["discover/lib/genres"]["nu-disco"].x, 0.64, "the sound map position from genre-axis.csv");
    assert.match(u["discover/lib/genres"]["nu-disco"].about, /^Disco's grooves/, "one line about it, from genre-about.csv");
    // a few sentences about it, from genre-stories.md: on the genre's own page, not in the list every page reads
    const story = u["discover/lib/genre/nu-disco"].story;
    assert.ok(Array.isArray(story) && story.length >= 2 && story.length <= 3 && /^Nu-disco is disco rebuilt/.test(story[0]) && story.every((p) => p.length <= 700 && !/\n/.test(p)), "its write-up, a paragraph at a time");
    assert.equal(u["discover/lib/genres"]["nu-disco"].story, undefined);
    const told = library.readStories(null), named = Object.keys(u["discover/lib/genres"]).map((k) => u["discover/lib/genres"][k].name);
    assert.ok(named.every((g) => told[g]), "every genre in the library has a write-up");
    assert.deepEqual(Object.keys(told).filter((g) => !/^[A-Z]/.test(g) || told[g].some((p) => /—|–/.test(p))), [], "write-ups: named as the genres are, no dashes for commas");
    const dec = u["discover/lib/genres"]["nu-disco"].dec;
    assert.ok(Object.keys(dec).length && Object.keys(dec).every((d) => /^\d{3}0$/.test(d)) && Object.values(dec).reduce((a, b) => a + b, 0) > 0, "plays by decade, for the sound map (" + JSON.stringify(dec) + ")");
    const fav = u["discover/lib/genre/nu-disco"].fav;
    assert.ok(fav.length && fav[0].cid && fav[0].a && typeof fav[0].plays === "number", "rows can be played: an upload, tags and plays");
    assert.ok(fav.every((r, i) => i === 0 || fav[i - 1].plays >= r.plays), "favorites: most played first");
    assert.ok(Object.values(u).every((v) => !JSON.stringify(v).includes('"' + djs[1] + '"')), "a DJ who hid their name shows nowhere");
    assert.ok(!Object.keys(u["discover/lib/djs"]).some((k) => u["discover/lib/djs"][k].name === djs[1]), "and has no DJ page");
    // the room's bot (house-djs.csv): not in "who plays it", no DJ page, but its plays still count for songs
    const whoIn = (lib) => Object.keys(lib).filter((k) => /^discover\/lib\/genre\//.test(k)).flatMap((k) => (lib[k].who || []).map((x) => x.dj));
    const bot = whoIn(u)[0];
    assert.ok(bot, "someone plays a genre");
    store.setState(db, "house_djs", [bot]);
    const asBot = library.buildLibrary(db, { users, bpm: {}, cards: {}, now: Date.UTC(2026, 10, 11) }).updates;
    assert.ok(!whoIn(asBot).includes(bot), "a bot isn't in who plays a genre");
    assert.ok(!Object.values(asBot["discover/lib/djs"]).some((d) => d.name === bot), "and has no DJ page");
    assert.equal(asBot["discover/lib/genres"]["nu-disco"].plays, u["discover/lib/genres"]["nu-disco"].plays, "its plays still count");
    const year = u["discover/lib/year/2017"];
    assert.equal(year.more[0].cid, "notplayed01", "a year's songs not played here yet are its finds");
    assert.equal(u["discover/lib/years"][2017].songs, 2, "one song under two uploads is one song");
    assert.equal(u["discover/lib/years"][2017].played, 1);
    assert.deepEqual(u["discover/lib/years"][2017].covers, [year.top[0].type + "_" + year.top[0].cid], "a year's covers: its most played");
    assert.equal(year.top.length, 1, "and is listed once in Most played here");
    // a genre's songs released in a year (the year's playlist says which): a page of their own, listed on the genre
    const gy = u["discover/lib/genreYear/nu-disco_2017"];
    assert.ok(gy && gy.songs === 1 && gy.top.length === 1 && gy.top[0].cid === year.top[0].cid && gy.plays === year.top[0].plays, "the genre's songs of that year, most played first (" + JSON.stringify(gy) + ")");
    assert.deepEqual(u["discover/lib/genres"]["nu-disco"].ys, [2017], "and the genre lists the years it has");
    const strict = library.buildLibrary(db, { users, bpm: {}, cards: {}, years: { 2017: [{ cid: upload.cid, artist: "A", title: "B" }] }, now: Date.UTC(2026, 10, 11) }).updates;
    assert.ok(strict["discover/lib/year/2017"] && !Object.keys(strict).some((k) => /^discover\/lib\/genreYear\//.test(k)) && !strict["discover/lib/genres"]["nu-disco"].ys,
      "a year with fewer than 8 of a genre's songs has no page of its own");
    // the audit: no list on any library page holds a song twice (same upload, or same artist and title)
    const repeats = [];
    Object.keys(u).forEach((path) => {
      const page = u[path];
      if (!page || typeof page !== "object") return;
      Object.keys(page).forEach((name) => {
        const list = page[name];
        if (!Array.isArray(list) || !list.length || typeof list[0] !== "object" || !("cid" in list[0])) return;
        const seen = new Set();
        list.forEach((r) => {
          for (const key of [r.type + "_" + r.cid, String(r.a).toLowerCase() + "|" + String(r.t).toLowerCase()]) {
            if (seen.has(key)) repeats.push(path + "/" + name + ": " + key);
            seen.add(key);
          }
        });
      });
    });
    assert.deepEqual(repeats, [], "no library list repeats a song");
    assert.ok(Object.keys(u).some((k) => /^discover\/lib\/onThisDay\/\d\d-\d\d$/.test(k)), "On this day, by date");
    assert.ok(Object.keys(u["discover/lib/artistIndex"]).length > 0, "artist pages");
    // an artist's sound, and who sounds like them: only artists with a page, never themselves
    const artistPages = Object.keys(u["discover/lib/artistIndex"]).map((k) => [k, u["discover/lib/artist/" + k]]);
    assert.ok(artistPages.every(([, a]) => Array.isArray(a.g) && a.g.length >= 1 && a.g.length <= 3 && a.g.every((g) => u["discover/lib/genres"][library.slugOf(g)])),
      "every artist has one to three genres, each with a genre page (" + JSON.stringify(artistPages.map(([, a]) => a.g)) + ")");
    assert.ok(artistPages.every(([k, a]) => Array.isArray(a.sim) && a.sim.length <= 8 && a.sim.every((x) => x.k !== k && u["discover/lib/artistIndex"][x.k] && u["discover/lib/artistIndex"][x.k][0] === x.n)),
      "Sounds like: other artists with pages, by slug and name");
    // who sounds like whom, on artists made for it: A and B share DJs and a genre, C shares neither, D made a song with A
    const T = new Map([["a1", { plays: 40 }], ["b1", { plays: 30 }], ["c1", { plays: 50 }], ["ad", { plays: 30 }], ["d1", { plays: 5 }]]);
    const G = new Map([["a1", ["Nu-Disco", "Disco"]], ["b1", ["Nu-Disco"]], ["c1", ["Techno"]], ["ad", ["Nu-Disco"]], ["d1", ["Synthpop"]]]);
    const mk = (name, tracks, djsOf) => ({ name, slug: name.toLowerCase(), plays: tracks.reduce((n, id) => n + T.get(id).plays, 0), tracks, djs: new Map(Object.entries(djsOf)) });
    const made = [mk("A", ["a1", "ad"], { x: 20, y: 15, z: 5 }), mk("B", ["b1"], { x: 12, y: 10, z: 8 }), mk("C", ["c1"], { q: 30, r: 15, s: 5 }), mk("D", ["d1", "ad"], { q: 9, r: 9, s: 2 })];
    library.similarArtists(made, T, G);
    const [A, B, C, D] = made;
    assert.deepEqual([A.genres, B.genres, D.genres], [["Nu-Disco", "Disco"], ["Nu-Disco"], ["Nu-Disco"]], "an artist's genres: the first, and any other with a fifth of their plays");
    assert.equal(A.similar[0], B, "the same DJs and the same genre: alike");
    assert.ok(B.similar.includes(A) && !A.similar.includes(C) && !C.similar.includes(A), "it goes both ways, and other DJs with another genre aren't alike");
    assert.ok(A.similar.includes(D) && D.similar.includes(A), "a song made together counts");
    assert.ok(made.every((a) => !a.similar.includes(a) && !("gv" in a)), "nobody sounds like themselves, and the working numbers are gone");
    assert.equal(library.slugOf("Röyksopp & Robyn"), "royksopp-and-robyn");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the weekly read is incremental: the play log since the last run, the lists of DJs seen since then", async () => {
  const fb = require("../tools/history/firebase.js");
  const store = require("../tools/history/store.js");
  const sources = require("../tools/history/sources.js");
  const realClient = fb.client;
  const dir = mkdtempSync(join(tmpdir(), "hist-incr-"));
  const now = Date.now();
  const day = 86400000;
  const root = {
    users: {
      bot: { username: "bot", hostbot: true }, here: { username: "here", status: true },
      lately: { username: "lately", offlineAt: now - day }, away: { username: "away", offlineAt: now - 60 * day }, old: { username: "old" }
    },
    playLog: { "-a1": { k: "1aaa", a: "A", t: "One", dj: "here", w: now - 3 * day }, "-a2": { k: "1bbb", a: "B", t: "Two", dj: "here", w: now - 2 * day } },
    queues: {}, playlists: {}
  };
  ["bot", "here", "lately", "away", "old"].forEach((u) => { root.queues[u] = { q1: { type: 1, cid: "c" + u, name: "Artist " + u + " - Song " + u } }; });
  const at = (p) => p.split("/").filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), root);
  const asked = [];
  fb.client = () => ({
    get: async (p) => { asked.push(p); return JSON.parse(JSON.stringify(at(p) ?? null)); },
    getPaged: async (p, size, onPage, after) => {
      asked.push(p + (after ? ">" + after : ""));
      const all = at(p) || {};
      await onPage(Object.fromEntries(Object.keys(all).sort().filter((k) => !after || k > after).map((k) => [k, all[k]])));
    },
    update: async () => {}, uid: async () => "bot"
  });
  const db = store.open(dir);
  try {
    const opts = { dir, only: "playLog,queues" };
    await sources.fetchFirebase(db, {}, opts, () => {});
    assert.ok(asked.includes("playLog"), "the first run reads the whole log");
    assert.equal(asked.filter((p) => p.startsWith("queues/")).length, 5, "and everyone's lists");
    // a week later: one new play, and a list changed by someone who was away
    asked.length = 0;
    root.playLog["-a3"] = { k: "1ccc", a: "C", t: "Three", dj: "here", w: now - 1000 };
    root.queues.away.q2 = { type: 1, cid: "new", name: "Artist New - Song New" };
    root.users.newbie = { username: "newbie" };
    root.queues.newbie = { q1: { type: 1, cid: "nb", name: "Artist NB - Song NB" } };
    await sources.fetchFirebase(db, {}, opts, () => {});
    assert.deepEqual(asked.filter((p) => p.startsWith("playLog")), ["playLog>-a2"], "only the plays after the last one read");
    assert.deepEqual(asked.filter((p) => p.startsWith("queues/")).sort(), ["queues/bot", "queues/here", "queues/lately", "queues/newbie"],
      "the bot, whoever's here, whoever's been here since, and new members; not those away since before");
    const plays = db.prepare("SELECT count(*) n FROM obs WHERE source = 'fb:playLog'").get().n;
    assert.equal(plays, 3, "the new play joins the ones already in the history");
    // --full (and every 28 days) reads it all again
    asked.length = 0;
    await sources.fetchFirebase(db, {}, Object.assign({ full: true }, opts), () => {});
    assert.ok(asked.includes("playLog") && asked.includes("queues/away"));
    assert.ok(db.prepare("SELECT 1 FROM obs WHERE source = 'fb:queues' AND cid = 'new'").get(), "the away DJ's change is caught on the full read");
    assert.equal(sources.listsToRead({ a: {} }, { at: now, full: now - 29 * day, read: { a: 1 } }, now).full, true, "everyone again after 28 days");
  } finally {
    db.close();
    fb.client = realClient;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("countdown ranking: many DJs beat one DJ's devotion, votes fade, Last.fm only nudges, holidays and a fourth song by an artist are out", () => {
  const score = require("../tools/history/countdown-score.js");
  const Y = (y, m = 5) => Date.UTC(y, m, 10, 20);
  const now = Y(2026, 11);
  const plays = [];
  // "loved": 12 DJs over the years, once or twice each
  for (let d = 0; d < 12; d++) for (let y = 2016 + (d % 6); y <= 2016 + (d % 6) + 1; y++) plays.push({ song: "loved", at: Y(y), dj: "dj" + d });
  // "hobby": one DJ, 400 plays over 3 years, and 3 more DJs once
  for (let i = 0; i < 400; i++) plays.push({ song: "hobby", at: Y(2023 + (i % 3), i % 12), dj: "fan" });
  for (let d = 0; d < 3; d++) plays.push({ song: "hobby", at: Y(2025), dj: "x" + d });
  // "faded": the same 12 DJs as "loved", but all of it ten years ago
  for (let d = 0; d < 12; d++) for (let y = 2013; y <= 2014; y++) plays.push({ song: "faded", at: Y(y), dj: "dj" + d });
  // "early": the years before the logs named DJs: anonymous plays over 5 years
  for (let y = 2012; y <= 2016; y++) for (let i = 0; i < 30; i++) plays.push({ song: "early", at: Y(y, i % 12), dj: null });
  // "xmas": popular, but a holiday song
  for (let d = 0; d < 20; d++) plays.push({ song: "xmas", at: Y(2025, 11), dj: "dj" + d });
  const s = score.roomScores(plays, { year: 2026, now, tz: "America/Chicago" });
  assert.equal(s.get("loved").djs, 12);
  assert.ok(s.get("loved").room > s.get("hobby").room * 1.5, "12 DJs beat one DJ's 400 plays");
  assert.ok(s.get("loved").room > s.get("faded").room, "a song the room still plays beats one it moved on from");
  assert.ok(s.get("faded").room > s.get("loved").room * 0.5, "but a classic never loses more than half");
  assert.equal(s.get("early").djs, 0);
  const info = { loved: { a: "Band A", t: "Loved" }, hobby: { a: "Band B", t: "Hobby" }, faded: { a: "Band C", t: "Faded" }, early: { a: "Band D", t: "Early" }, xmas: { a: "Band E", t: "Christmas Song" } };
  const list = score.candidates(s, (k) => info[k]);
  assert.deepEqual(list.map((c) => c.s).sort(), ["early", "faded", "hobby", "loved"], "the holiday song is out; four years of anonymous plays are in");
  // the world can't reorder a big gap in the room, but it does break a close one
  const lfm = { loved: 5000, hobby: 9e6, faded: 3e6, early: 100 };
  const ranked = score.rank(list, (c) => lfm[c.s], 10);
  assert.equal(ranked[0].s, "loved", "Last.fm's millions don't lift a one-DJ song over the room's favourite");
  assert.ok(ranked.every((r) => r.score >= r.room * 0.8 - 1e-9 && r.score <= r.room * 1.2 + 1e-9), "Last.fm moves a score 20% at most");
  assert.match(ranked[0].why, /^Played by 12 DJs over \d+ years · 5,000 listeners on Last\.fm$/);
  const close = score.rank([{ s: "p", a: "P", t: "p", room: 100, djs: 5, y0: 2020 }, { s: "q", a: "Q", t: "q", room: 101, djs: 5, y0: 2020 }], (c) => ({ p: 2e6, q: 3000 })[c.s], 2);
  assert.equal(close[0].s, "p", "between two songs the room loves about the same, the one the world knows comes first");
  // an artist gets three songs at most
  const many = [1, 2, 3, 4].map((i) => ({ s: "m" + i, a: i === 4 ? "The Band feat. Someone" : "the band", t: "Song " + i, room: 50 - i, djs: 5, y0: 2015 }));
  assert.deepEqual(score.rank(many, () => null, 10).map((r) => r.s), ["m1", "m2", "m3"]);
  const capped = [];
  assert.deepEqual(score.rank(many, () => null, 10, { perArtist: 2, capped }).map((r) => r.s), ["m1", "m2"], "the cap is a setting");
  assert.deepEqual(capped.map((r) => r.s), ["m3", "m4"], "and what it left out is kept, for countdown.csv");
  // an artist's songs at least 5 places apart: never 3, 2 and 1 by one artist
  const top = [{ s: "a1", a: "Cut Copy", t: "1", room: 100 }, { s: "a2", a: "Cut Copy", t: "2", room: 99 }, { s: "a3", a: "Cut Copy feat. X", t: "3", room: 98 },
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ s: "o" + i, a: "Other " + i, t: String(i), room: 90 - i }))].map((x) => ({ ...x, djs: 5, y0: 2015 }));
  const spaced = score.rank(top, () => null, 11);
  const at = (id) => spaced.findIndex((r) => r.s === id);
  assert.deepEqual([at("a1"), at("a2"), at("a3")], [0, 5, 10], "the best stays on top; the others move down just far enough");
  assert.ok(spaced[at("a2")].spaced && !spaced[at("a1")].spaced);
  assert.deepEqual(spaced.filter((r) => /^o/.test(r.s)).map((r) => r.s), ["o1", "o2", "o3", "o4", "o5", "o6", "o7", "o8"], "everything else keeps its order");
  assert.deepEqual(score.rank(top, () => null, 3, { gap: 1 }).map((r) => r.s), ["a1", "a2", "a3"], "a gap of 1 turns it off");
  // the year of a play is the room's own (Chicago): just before midnight on Dec 31 is still the old year
  const yearOf = score.yearOf("America/Chicago");
  assert.equal(yearOf(Date.UTC(2027, 0, 1, 3)), 2026);
  assert.equal(yearOf(Date.UTC(2027, 0, 1, 7)), 2027);
});

test("countdown ranking from the history: songs with their uploads, saved for the bot only with --write", async () => {
  const dir = mkdtempSync(join(tmpdir(), "countdown-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    run("import-adam", FIX + "adam-trax.csv");
    run("import-lastfm", FIX + "lastfm.csv", "--user", "room");
    run("import-firebase", FIX + "firebase.json");
    run("reconcile");
    const store = require("../tools/history/store.js");
    const countdown = require("../tools/history/countdown.js");
    const db = store.open(dir);
    const quiet = () => {};
    // the fixture is small: let every played song in
    const ranked = await countdown.publishRank(db, { TZ: "UTC" }, { dir, write: false, now: Date.UTC(2026, 11, 20), min: { djs: 1, years: 1 } }, quiet);
    assert.ok(ranked.length >= 2, "the fixture's songs are ranked");
    assert.ok(ranked.every((r) => r.cid && r.type && r.a && r.t && r.why), "each with an upload to play and a reason");
    assert.ok(ranked.every((r, i) => i === 0 || ranked[i - 1].score >= r.score), "best first");
    assert.match(readFileSync(join(dir, "countdown.csv"), "utf8"), /^rank,artist,title,score,room,world,djs/);
    const sent = [];
    await countdown.publishRank(db, { TZ: "UTC" }, { write: true, client: { update: async (u) => sent.push(u) }, now: Date.UTC(2026, 11, 20) }, quiet);
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.keys(sent[0]), ["countdownRank"]);
    assert.equal(sent[0].countdownRank.year, 2026);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("countdown backfill: each earlier year as the history stood then, moving year to year; a live year is never written over", async () => {
  const dir = mkdtempSync(join(tmpdir(), "backfill-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    run("import-adam", FIX + "adam-trax.csv");
    run("import-lastfm", FIX + "lastfm.csv", "--user", "room");
    run("import-firebase", FIX + "firebase.json");
    run("reconcile");
    const store = require("../tools/history/store.js");
    const backfill = require("../tools/history/countdown-backfill.js");
    const db = store.open(dir);
    const sent = [];
    // 2024 was counted down live (its list has no about.backfilled)
    const client = {
      get: async (p, q) => (p === "countdown/years" && q ? { 2024: true } : p === "countdown/years/2024/about" ? null : null),
      update: async (u) => sent.push(u)
    };
    // (the Wayback Machine, stood in for: no saved pages)
    const noPages = { fetch: async () => ({ ok: true, status: 200, text: async () => "[]" }), wait: async () => {} };
    const out = await backfill.backfill(db, { TZ: "UTC" }, { write: true, client, now: Date.UTC(2026, 11, 20), min: { djs: 1, years: 1 }, minSongs: 1, ...noPages }, () => {});
    const years = Object.keys(out).map(Number);
    assert.ok(years.length >= 2, "the fixture's years: " + years);
    assert.ok(years.every((y) => y >= 2016 && y < 2024), "from 2016, and only before the first live year");
    const published = sent.filter((u) => Object.keys(u).some((p) => /^countdown\/years\//.test(p)));
    assert.equal(published.length, years.length, "each year published as it's done (a run cut off keeps the years it finished)");
    const paths = published.flatMap((u) => Object.keys(u));
    assert.ok(paths.every((p) => /^countdown\/years\/\d{4}$/.test(p) && !/2024/.test(p)));
    const first = published[0]["countdown/years/" + years[0]];
    assert.equal(first.about.backfilled, true);
    assert.equal(first[1].first, true, "the first year has nothing to move against");
    const later = out[years[years.length - 1]];
    assert.ok(later.every((r) => r.move !== undefined && !r.first), "later years say how each song moved");
    assert.ok(later.every((r) => !("fd" in r)), "no DJ named");
    // --to stops it early
    const early = backfill.yearsToDo({}, { to: 2017 }, Date.UTC(2026, 11, 20), "UTC");
    assert.deepEqual(early, [2016, 2017]);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a publish files the names it leaves in the bot's name index: all of it the first time, then only what's new, never what it took out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "names-"));
  try {
    const store = require("../tools/history/store.js");
    const refs = require("../lib/name-refs.js");
    const { keep } = require("../tools/history/name-index.js");
    const { writeAll } = require("../tools/history/publish.js");
    const db = store.open(dir);
    const ins = db.prepare("INSERT INTO uploads (type, cid, track_id, artist, title) VALUES (?, ?, ?, ?, ?)");
    ins.run(1, "aaaaaaaaaaa", "t1", "POOLSIDE", "Harvest Moon");      // retagged by this publish
    ins.run(1, "bbbbbbbbbbb", "t1", "Poolside", "Harvest Moon (Official Video)");
    ins.run(1, "ccccccccccc", "t2", "Unavailable", "Video");           // a placeholder taken out
    ins.run(2, "123", "t3", null, null);                                // ADAM only: no room tags
    let root = {};
    const sent = [];
    const c = {
      get: async (p) => (p === "globalNameRefsMeta" ? root.meta || null : null),
      update: async (u) => {
        sent.push(u);
        Object.entries(u).forEach(([p, v]) => {
          if (p === "globalNameRefsMeta") root.meta = { v: v.v, at: 1 };
          else if (p === "globalNameRefsMeta/at") root.meta.at = 2;
        });
      }
    };
    const updates = {
      "globalTracks/1aaaaaaaaaaa/artist": "Poolside", "globalTracks/1aaaaaaaaaaa/title": "Harvest Moon", "globalTracks/1aaaaaaaaaaa/song": "t1",
      "globalTracks/1ccccccccccc": null,
      "globalTracks/2123/song": "t3",
      "globalSongs/t1/artist": "Poolside", "globalSongs/t1/title": "Harvest Moon", "globalSongs/t1/plays": 3,
      "globalSongs/tGONE": null,
      "globalWorks/w1/artist": "Poolside", "globalWorks/w1/title": "Harvest Moon",
      "globalTracks/1ddddddddddd": { artist: "Someone", title: "Tune (Poolside Remix)", type: 1, song: "t9" } // a placeholder named again
    };
    const paths = (u) => Object.keys(u).filter((p) => p.startsWith("globalNameRefs/")).sort();

    assert.equal(await keep(db, c, updates, () => {}, writeAll), 6);
    const first = sent.flatMap(paths);
    assert.deepEqual(first, [
      "globalNameRefs/poolside/st1", "globalNameRefs/poolside/t1aaaaaaaaaaa", "globalNameRefs/poolside/t1bbbbbbbbbbb",
      "globalNameRefs/poolside/t1ddddddddddd", "globalNameRefs/poolside/ww1", "globalNameRefs/someone/t1ddddddddddd"
    ].sort(), "every record under each artist its tags name, as this publish leaves them; nothing it took out");
    assert.deepEqual(root.meta, { v: refs.VERSION, at: 1 }, "no index yet: the whole of it, and which build");
    assert.ok(!first.some((p) => /POOLSIDE|ccccccc|2123/.test(p)), "not the old spelling, the placeholder or an upload without room tags");

    sent.length = 0;
    updates["globalSongs/t2/artist"] = "New Act";
    updates["globalSongs/t2/title"] = "First Song";
    assert.equal(await keep(db, c, updates, () => {}, writeAll), 1);
    const newAct = refs.safeKey(require("../lib/retag.js").nameKeys("New Act", "First Song")[0]);
    assert.deepEqual(sent.flatMap(paths), ["globalNameRefs/" + newAct + "/st2"], "the next publish sends only what's new");
    assert.equal(root.meta.at, 2, "and says the index has this publish in it");

    root = {};
    sent.length = 0;
    assert.equal(await keep(db, c, updates, () => {}, writeAll), 7, "the index gone (or of another build): all of it again");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("globalTracks: whole every 28 days; in between only the uploads played or fixed since; whole again while the index isn't published", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tracks-"));
  try {
    const store = require("../tools/history/store.js");
    const { readTracks, TRACKS_FULL_DAYS } = require("../tools/history/tracks-since.js");
    const db = store.open(dir);
    const live = {
      "1aaaaaaaaaaa": { artist: "Poolside", title: "Harvest Moon", last_play_date: 1000 },
      "1bbbbbbbbbbb": { artist: "Someone", title: "Old", last_play_date: 500 },
      "1ccccccccccc": { artist: "Fixed", title: "By A Mod", last_play_date: 400 }
    };
    let indexed = true;
    const asked = [];
    const c = {
      getPaged: async (p, size, onPage) => { asked.push("whole " + p); await onPage(JSON.parse(JSON.stringify(live))); },
      get: async (p, q) => {
        asked.push(p + (q && q.orderBy ? " by " + JSON.parse(q.orderBy) : ""));
        if (p === "globalTracks" && q) {
          if (!indexed) throw Object.assign(new Error("database answered 400: Index not defined"), { refused: true });
          return Object.fromEntries(Object.entries(live).filter(([, v]) => v.last_play_date >= Number(q.startAt)));
        }
        if (p === "tagLog") return { "-t1": { k: "1ccccccccccc", at: Number(q.startAt) + 1 }, "-t2": { k: "1aaaaaaaaaaa", at: Number(q.startAt) + 2 }, "-t3": { k: "bad/key" } };
        return JSON.parse(JSON.stringify(live[p.split("/")[1]] ?? null));
      }
    };
    const fakeObs = (node) => { const w = store.obsWriter(db); Object.keys(node).forEach((k) => w.add({ source: "fb:globalTracks", ref: k, artist: node[k].artist, title: node[k].title, role: "tag" })); };

    let r = await readTracks(db, c, {}, () => {});
    assert.equal(r.full, true, "a new history reads it whole");
    assert.deepEqual(asked, ["whole globalTracks"]);
    fakeObs(r.node);
    r.done();

    asked.length = 0;
    const now = Date.now();
    live["1aaaaaaaaaaa"].last_play_date = now;
    const said = [];
    r = await readTracks(db, c, {}, (m) => said.push(m));
    assert.equal(r.full, false);
    assert.deepEqual(Object.keys(r.node).sort(), ["1aaaaaaaaaaa", "1ccccccccccc"], "the upload played since, and the one a mod fixed since; not the rest");
    assert.deepEqual(asked, ["globalTracks by last_play_date", "tagLog by at", "globalTracks/1ccccccccccc"], "one query, the run's fixes, one small read per fix not played");
    assert.ok(said.some((m) => /1 uploads played and 1 more fixed since the last run/.test(m)), said.join("\n"));
    r.done();

    asked.length = 0;
    indexed = false;
    r = await readTracks(db, c, {}, (m) => said.push(m));
    assert.equal(r.full, true, "the index not published yet: whole, as before");
    assert.ok(said.some((m) => /publish firebase-rules\.json/.test(m)));
    r.done();

    indexed = true;
    asked.length = 0;
    r = await readTracks(db, c, { full: true }, () => {});
    assert.deepEqual(asked, ["whole globalTracks"], "--full reads it whole");
    r.done();
    store.setState(db, "fb:globalTracks:read", { at: now, full: now - (TRACKS_FULL_DAYS + 1) * 86400000 });
    asked.length = 0;
    r = await readTracks(db, c, {}, () => {});
    assert.equal(r.full, true, "and so does the first run after 28 days");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("library fingerprints: one per page, by collection; none for meta, the song search, pages that go or pages written in parts", () => {
  const { hashes } = require("../tools/history/lib-hashes.js");
  const h = hashes({
    "discover/lib/meta": { at: 1 },
    "discover/lib/songs/0": [["a"]],
    "discover/lib/genres": { "nu-disco": { name: "Nu-Disco" } },
    "discover/lib/artist/poolside": { plays: 3 },
    "discover/lib/artist/gone": null,
    "discover/lib/genreYear/nu-disco_2020": [1],
    "discover/lib/dj/abc": { a: 1 },
    "discover/lib/dj/abc/extra": 2,
    "discover/new": { x: 1 }
  });
  assert.deepEqual(Object.keys(h).sort(), ["artist", "dj", "genreYear", "genres"]);
  assert.deepEqual(Object.keys(h.artist), ["poolside"]);
  assert.deepEqual(h.dj, {}, "a page written in parts gets none");
  assert.match(h.genres, /^[0-9a-f]{12}$/);
  assert.equal(hashes({ "discover/lib/artist/poolside": { plays: 3 } }).artist.poolside, h.artist.poolside, "the same page, the same fingerprint");
  assert.notEqual(hashes({ "discover/lib/artist/poolside": { plays: 4 } }).artist.poolside, h.artist.poolside, "a changed page, a new one");
});

test("a library publish writes the pages' fingerprints before the pages", async () => {
  const dir = mkdtempSync(join(tmpdir(), "libhash-"));
  try {
    const store = require("../tools/history/store.js");
    const { publishLibrary } = require("../tools/history/library.js");
    const db = store.open(dir);
    const writes = [];
    const client = { get: async () => null, keys: async () => [], update: async (u) => { writes.push(Object.keys(u)); } };
    await publishLibrary(db, {}, { client, write: true, fetchYears: false, years: {}, dir, now: Date.UTC(2026, 11, 12) }, () => {});
    db.close();
    assert.deepEqual(writes[0], ["discover/lib/hashes"], "the fingerprints go first");
    assert.ok(writes.slice(1).some((k) => k.includes("discover/lib/meta")), "then the pages and the meta");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the room's database client: a write asks for no answer, so what it sent isn't downloaded back", async () => {
  const fb = require("../tools/history/firebase.js");
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, opts) => {
    url = new URL(url);
    if (url.hostname === "identitytoolkit.googleapis.com") return Response.json({ idToken: "a." + Buffer.from(JSON.stringify({ user_id: "bot" })).toString("base64url") + ".c", refreshToken: "r", expiresIn: "3600" });
    asked.push({ method: (opts && opts.method) || "GET", path: url.pathname, print: url.searchParams.get("print"), shallow: url.searchParams.get("shallow"), body: opts && opts.body });
    // as the database answers: nothing for a silent write, the value for a read
    if (url.searchParams.get("print") === "silent") return new Response(null, { status: 204 });
    return Response.json(url.searchParams.get("shallow") ? { a: true, b: true } : { plays: 3 });
  };
  try {
    const c = fb.client({ FIREBASE_DB: "https://room.example/", FIREBASE_KEY: "k", FIRETABLE_USER: "bot@room.example", FIRETABLE_PASS: "p" });
    assert.equal(await c.update({ "globalSongs/t1/plays": 3, "globalNameRefs/poolside/st1": true }), null, "nothing comes back");
    assert.deepEqual(await c.get("globalSongs/t1"), { plays: 3 });
    assert.deepEqual(await c.keys("countdown/years"), ["a", "b"]);
    assert.deepEqual(asked.map((a) => [a.method, a.path, a.print]), [["PATCH", "/.json", "silent"], ["GET", "/globalSongs/t1.json", null], ["GET", "/countdown/years.json", null]]);
    assert.deepEqual(JSON.parse(asked[0].body), { "globalSongs/t1/plays": 3, "globalNameRefs/poolside/st1": true });
  } finally {
    globalThis.fetch = realFetch;
  }
});
