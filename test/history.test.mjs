// The tag engine (lib/tags.js) and the play history toolkit (tools/history)
// on small made-up exports shaped like the real ones. No emulators needed:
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

test("the same recording, however it was tagged, has one key", () => {
  const same = [
    ["Foals", "My Number"], ["FOALS", "My Number"], ["Foals", "My Number - Radio Edit"], ["Foals", "My Number (Official Video)"],
    ["Foals", "My Number [HD]"], ["Foals - Topic", "My Number"], ["FoalsVEVO", "My Number (2013 Remaster)"], ["Unknown", "Foals - My Number"],
    ["Foals", "My Number | Warner Records"], ["Foals", "My Number (feat. Nobody)"], ["Foals", "My  Number "], ["Foals", "My Number (Extended Mix)"]
  ];
  for (const [a, t] of same) assert.equal(key(a, t), "foals|mynumber|", a + " - " + t);
});

test("versions that sound different stay apart; the song key still joins them", () => {
  assert.notEqual(key("Foals", "My Number (Lemaitre Remix)"), key("Foals", "My Number"));
  assert.notEqual(key("Foals", "My Number - Live at KEXP"), key("Foals", "My Number"));
  assert.notEqual(key("Foals", "My Number (Acoustic)"), key("Foals", "My Number"));
  assert.equal(key("Foals", "My Number (Lemaitre Remix)"), key("Foals", "My Number [Lemaitre Remix] (Official Audio)"));
  assert.equal(tags.songKey("Foals", "My Number (Lemaitre Remix)"), tags.songKey("Foals", "My Number"));
  assert.notEqual(key("Artist", "Song Part 1"), key("Artist", "Song Part 2"));
});

test("sameVersion: an original is never its remix; a remixer's name may be spelled two ways", () => {
  const v = (a, t) => tags.keysOf(tags.parse(a, t)).version;
  assert.equal(tags.sameVersion(v("Geographer", "Kites"), v("Geographer", "Kites (Original Mix)")), true);
  assert.equal(tags.sameVersion(v("Geographer", "Kites"), v("Geographer", "Kites (Limousines Remix)")), false);
  assert.equal(tags.sameVersion(v("Geographer", "Kites (Limousines Remix)"), v("Geographer", "Kites")), false);
  assert.equal(tags.sameVersion(v("Toro Y Moi", "Still Sound"), v("Toro Y Moi", "Still Sound (Live)")), false);
  assert.equal(tags.sameVersion(v("Box of Wolves", "Let's Start Again (Aimes Remix)"), v("Box of Wolves", "Let's Start Again (Meloder Remix)")), false);
  assert.equal(tags.sameVersion(v("Metronomy", "The Bay (2 Bears Remix)"), v("Metronomy", "The Bay (The 2 Bears Remix)")), true);
  assert.equal(tags.sameVersion(v("DATA", "One in a Million (Drixxxé Remix)"), v("DATA", "One in a Million (Drixxxie Remix)")), true);
  assert.equal(tags.sameVersion(v("Miike Snow", "Silvia (Robotberget Remix)"), v("Miike Snow", "Silvia (Roboberget Remix)")), true);
});

test("toolkit: an upload tagged as the original and as its remix is the remix (its tag now), and the original keeps its own uploads", async () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8", env: { PATH: process.env.PATH } });
  const fb = join(dir, "remix.json");
  const t0 = 1700000000000;
  writeFileSync(fb, JSON.stringify({
    users: { uidChris: { username: "Chris" } },
    globalTracks: {
      "1origorigori": { artist: "Geographer", title: "Kites", first_play_date: t0, first_play_dj: "Chris", last_play_date: t0 + 9e8, last_play_dj: "Chris", type: 1 },
      "1remixremixr": { artist: "Geographer", title: "Kites (Limousines Remix)", first_play_date: t0 + 1e8, first_play_dj: "Chris", last_play_date: t0 + 8e8, last_play_dj: "Chris", type: 1 },
      "1remix2remix": { artist: "Geographer", title: "Kites (Limousines Remix)", first_play_date: t0 + 2e8, first_play_dj: "Chris", last_play_date: t0 + 2e8, last_play_dj: "Chris", type: 1 }
    },
    // the remix upload was played three times under the original's name before a mod fixed it
    songHistory: {
      "-r1": { artist: "Geographer", title: "Kites", dj: "Chris", djid: "uidChris", type: 1, cid: "remixremixr", when: t0 + 3e8 },
      "-r2": { artist: "Geographer", title: "Kites", dj: "Chris", djid: "uidChris", type: 1, cid: "remixremixr", when: t0 + 4e8 },
      "-r3": { artist: "Geographer", title: "Kites", dj: "Chris", djid: "uidChris", type: 1, cid: "remixremixr", when: t0 + 5e8 },
      "-o1": { artist: "Geographer", title: "Kites", dj: "Chris", djid: "uidChris", type: 1, cid: "origorigori", when: t0 + 6e8 }
    }
  }));
  try {
    run("import-firebase", fb);
    run("reconcile");
    const store = require("../tools/history/store.js");
    const db = store.open(dir);
    const trackOf = (cid) => db.prepare("SELECT t.id, t.title FROM uploads u JOIN tracks t ON t.id = u.track_id WHERE u.cid = ?").get(cid);
    const orig = trackOf("origorigori");
    const remix = trackOf("remixremixr");
    assert.equal(orig.title, "Kites");
    assert.equal(remix.title, "Kites (Limousines Remix)");
    assert.notEqual(orig.id, remix.id, "the remix upload isn't filed under the original");
    assert.equal(trackOf("remix2remix").id, remix.id, "both remix uploads are one track");
    const playsOn = (cid) => db.prepare("SELECT DISTINCT track_id FROM plays WHERE cid = ?").all(cid).map((r) => r.track_id);
    assert.deepEqual(playsOn("remixremixr"), [remix.id], "plays of the remix upload count for the remix, whatever it was called then");
    assert.deepEqual(playsOn("origorigori"), [orig.id]);
    assert.equal(db.prepare("SELECT song_id FROM tracks WHERE id = ?").get(orig.id).song_id, db.prepare("SELECT song_id FROM tracks WHERE id = ?").get(remix.id).song_id, "still one song (all versions)");

    // published over a history that had them as one track (tOLD): one keeps
    // the room's id, the other gets its own, so they stay two tracks there
    const { publish } = require("../tools/history/publish.js");
    const both = {};
    [["Geographer", "Kites"], ["Geographer", "Kites (Limousines Remix)"]].forEach(([a, t]) => { both[tags.hash(tags.trackKey(a, t))] = "tOLD"; });
    const sent = {};
    const client = {
      get: async (p) => (p === "globalSongKeys" ? both : p === "globalSongsMeta" ? { tracks: 1, plays: 1 } : null),
      update: async (u) => { Object.assign(sent, u); }
    };
    await publish(db, {}, { dir, write: true, client, force: true }, () => {});
    const origId = sent["globalTracks/1origorigori/song"];
    const remixId = sent["globalTracks/1remixremixr/song"];
    assert.ok(origId && remixId && origId !== remixId, "two tracks, two ids");
    assert.ok([origId, remixId].includes("tOLD"), "one of them keeps the room's id");
    assert.equal(sent["globalTracks/1remix2remix/song"], remixId);
    assert.equal(sent["globalSongs/" + origId + "/title"], "Kites");
    assert.equal(sent["globalSongs/" + remixId + "/title"], "Kites (Limousines Remix)");
    assert.equal(sent["globalSongKeys/" + tags.hash(tags.trackKey("Geographer", "Kites (Limousines Remix)"))], remixId);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("artists: order, &/and, accents and case don't matter; 'The X' and 'X' are different artists", () => {
  assert.equal(key("Simon & Garfunkel", "The Boxer"), key("Simon and Garfunkel", "The Boxer"));
  assert.notEqual(key("The Rolling Stones", "Angie"), key("Rolling Stones", "Angie"));
  assert.equal(key("Beatles, The", "Help!"), key("The Beatles", "Help!"));
  assert.equal(key("Beyoncé", "Halo"), key("BEYONCE", "Halo"));
  assert.equal(key("Sigur Rós", "Hoppípolla"), key("Sigur Ros", "Hoppipolla"));
  assert.equal(key("Mura Masa x Charli XCX", "1 Night"), key("Charli XCX & Mura Masa", "1 Night"));
});

test("Rohn Standard Notation is suggested, never forced", () => {
  const f = (a, t) => tags.format(tags.parse(a, t));
  assert.equal(f("Calvin Harris", "One Kiss (feat. Dua Lipa) [Official Video]"), "Calvin Harris - One Kiss feat. Dua Lipa");
  assert.equal(f("ODESZA", "Say My Name (feat. Zyra) [RL Grime Edit]"), "ODESZA - Say My Name feat. Zyra (RL Grime Edit)");
  assert.equal(f("Daft Punk ft. Pharrell Williams", "Get Lucky - Live at the Grammys"), "Daft Punk - Get Lucky feat. Pharrell Williams (Live at the Grammys)");
  assert.equal(f("Rolling Stones", "(I Can't Get No) Satisfaction"), "Rolling Stones - (I Can't Get No) Satisfaction");
  assert.ok(tags.quality("Foals", "My Number") > tags.quality("FOALS", "MY NUMBER (OFFICIAL VIDEO)"));
});

test("titles Google Sheets damaged are flagged with what they probably were", () => {
  const p = tags.parse("Bear Hands", "2:00 AM");
  assert.equal(p.suspect, "time");
  assert.ok(p.altTitles.map(tags.titleKeyOf).includes("2am"));
  assert.equal(tags.parse("Lemaitre", "1:18").suspect, null); // a real title
});

test("vague tags are never matched across uploads", () => {
  assert.ok(tags.parse("Unknown", "Intro").weak);
  assert.ok(tags.parse("Various Artists", "Track 3").weak);
  assert.ok(!tags.parse("Foals", "Inhaler").weak);
});

test("hash is short, stable and safe as a database key", () => {
  const h = tags.hash("foals|mynumber|");
  assert.equal(h, tags.hash("foals|mynumber|"));
  assert.match(h, /^[A-Za-z0-9_-]{16}$/);
});

test("toolkit: ADAM + Last.fm + Firebase become one history", async () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    run("import-adam", FIX + "adam-trax.csv");
    run("import-lastfm", FIX + "lastfm.csv", "--user", "room");
    run("import-firebase", FIX + "firebase.json");
    run("reconcile");
    run("report");
    const foals = run("lookup", "Foals - My Number");
    assert.match(foals, /track t\S+: Foals - My Number\n/);
    assert.match(foals, /5 plays \(3 on Last\.fm\), 3 DJs, 2 uploads, 4 spellings/);
    assert.match(foals, /first: 2017-03-04 18:00 by girlkris/, "true first play comes from ADAM, not the 2023 upload");
    assert.match(foals, /all 2 versions: 6 plays/);
    assert.match(run("lookup", "Bear Hands - 2AM"), /2 spellings/, "the Sheets-damaged '2:00 AM' joined '2AM'");
    assert.match(run("lookup", "Calvin Harris & Dua Lipa - One Kiss"), /3 spellings/, "feat. and & spellings joined");
    // "Sigur Rós" is in 3 logs (ADAM, a playlist), but an artist's name changes
    // on all their songs only as YouTube Music writes it: until it's looked up,
    // it stays, and the artist is listed for check-artists
    assert.match(run("lookup", "Sigur Ros - Hoppipolla"), /track \S+: Sigur Ros - Hoppipolla\n/, "not checked on YouTube Music yet: left as it is");
    assert.match(readFileSync(join(dir, "artist_accents.csv"), "utf8"), /Sigur Ros,Sigur Rós \(\d+ logs\),,left as it is until YouTube Music is checked,Sigur Ros/);
    {
      const store = require("../tools/history/store.js");
      const db = store.open(dir);
      const wanted = store.getState(db, "ytm_wanted");
      assert.ok(wanted.some((w) => w.key === "sigurros" && w.song === "Hoppipolla"), "check-artists would search for its most played song");
      // what check-artists found: the "Sigur Rós - Topic" channel
      db.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES ('ytm', 'sigurros', ?, 1)").run(JSON.stringify({ names: ["Sigur Rós"] }));
      db.close();
    }
    run("reconcile");
    run("report");
    // "Hoppípolla" is in only 1 log (one playlist entry): not enough, the title stays as it is
    assert.match(run("lookup", "Sigur Ros - Hoppipolla"), /track \S+: Sigur Rós - Hoppipolla\n/, "YouTube Music writes it 'Sigur Rós': restored; a single log isn't enough for the title");
    assert.match(readFileSync(join(dir, "restore_accents.csv"), "utf8"), /Sigur Ros - Hoppipolla,Sigur Rós - Hoppipolla,/);
    assert.match(readFileSync(join(dir, "summary.md"), "utf8"), /\| plays \| 19 /);

    run("publish", "--restore-accents");
    const preview = JSON.parse(readFileSync(join(dir, "publish-preview.json"), "utf8"));
    assert.equal(preview.counts.accents, 1);
    assert.equal(preview.counts.retags, 0, "no tag is rewritten without --retag");
    assert.equal(preview.counts.checks, "passed");
    assert.ok(preview.sample.some(([p, v]) => /^globalSongKeys\//.test(p) && /^t/.test(v)));

    // the safety checks: a history with fewer tracks or plays than the one
    // already published is refused
    const store = require("../tools/history/store.js");
    const { publish } = require("../tools/history/publish.js");
    const db = store.open(dir);
    const quiet = () => {};
    const worse = await publish(db, {}, { dir, previous: { tracks: 1000, plays: 99999 } }, quiet);
    assert.ok(worse.checks.some((p) => /tracks fell/.test(p)) && worse.checks.some((p) => /plays fell/.test(p)), "a worse history fails the checks");
    const same = await publish(db, {}, { dir, previous: { tracks: 8, plays: 18 } }, quiet); // "Unknown - Intro" is too vague to publish
    assert.equal(same.checks, "passed");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("toolkit: YouTube/SoundCloud answers add evidence, catch dead uploads and link by ISRC", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8", env: { PATH: process.env.PATH } });
  try {
    run("import-firebase", FIX + "firebase.json");
    const store = require("../tools/history/store.js");
    const db = store.open(dir);
    const save = db.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES (?, ?, ?, ?)");
    // what the platforms would answer (stored, so nothing is fetched)
    save.run("yt", "aaaaaaaaaaa", JSON.stringify({ title: "My Number", channel: "Foals - Topic", dur: 245 }), Date.now());
    save.run("yt", "bbbbbbbbbbb", JSON.stringify({ dead: true }), Date.now());
    save.run("yt", "ccccccccccc", JSON.stringify({ title: "Tame Impala - The Less I Know The Better (Official Audio)", channel: "Tame Impala", dur: 216 }), Date.now());
    save.run("yt", "ddddddddddd", JSON.stringify({ title: "Calvin Harris, Dua Lipa - One Kiss (Official Video)", channel: "Calvin Harris", dur: 214 }), Date.now());
    save.run("sc", "123456", JSON.stringify({ title: "Hoppípolla", user: "sigurros", artist: "Sigur Rós", release: "Hoppípolla", isrc: "GBAYE0500001" }), Date.now());
    db.close();
    const out = run("verify-uploads");
    assert.match(out, /checked 0 YouTube and 0 SoundCloud uploads/, "answers already known aren't asked again");
    run("reconcile");
    run("report");
    const dead = readFileSync(join(dir, "dead_uploads.csv"), "utf8");
    assert.match(dead, /https:\/\/youtu\.be\/bbbbbbbbbbb,Foals - My Number,\d+,https:\/\/youtu\.be\/aaaaaaaaaaa/, "a dead upload comes with a working copy of the same track");
    assert.match(run("lookup", "Foals - My Number"), /yt:topic/, "YouTube's Topic channel counts as a spelling");
    assert.match(run("lookup", "Sigur Ros - Hoppipolla"), /Sigur Rós - Hoppípolla/, "SoundCloud's own artist/title restores accents too");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tidy never loses what a tag says about the song: only upload junk goes, RSN only moves feat. and brackets", () => {
  const rsn = (a, t) => { const r = tags.tidy(a, t, "rsn", { titleCase: false }); return r.artist + " - " + r.title; };
  const junk = (a, t) => { const r = tags.tidy(a, t, "junk"); return r.artist + " - " + r.title; };
  // laid out
  assert.equal(rsn("Steve Angello", "Remember (feat. The Presets)"), "Steve Angello - Remember feat. The Presets");
  assert.equal(rsn("Kris Menace feat. Black Hills", "Waiting For You (Oliver Remix)"), "Kris Menace - Waiting For You feat. Black Hills (Oliver Remix)");
  assert.equal(rsn("RAC", "Hollywood (feat. Penguin Prison) (Felix Da Housecat Remix)"), "RAC - Hollywood feat. Penguin Prison (Felix Da Housecat Remix)");
  assert.equal(rsn("Analog People In a Digital World", "Liar - Guys In Venice Remix"), "Analog People In a Digital World - Liar (Guys In Venice Remix)");
  assert.equal(rsn("Gramatik", "Corporate Demons Feat. Luxas"), "Gramatik - Corporate Demons feat. Luxas");
  assert.equal(rsn("Grum", "Heartbeats [Worship Remix]"), "Grum - Heartbeats (Worship Remix)");
  assert.equal(rsn("N.A.S.A.", "Gifted (Aston Shuffle Remix feat. Kanye West, Santigold & Lykke Li) (Bonus Track)"),
    "N.A.S.A. - Gifted (Aston Shuffle Remix feat. Kanye West, Santigold & Lykke Li) (Bonus Track)", "a credit inside a version's brackets stays there");
  assert.equal(rsn("Major Lazer feat. Amber (of Dirty Projectors)", "Get Free"), "Major Lazer - Get Free feat. Amber (of Dirty Projectors)");
  assert.equal(rsn("September 87", "Bad Dream Baby feat. Dream Fiend (Dream Fiend Cut)"), "September 87 - Bad Dream Baby feat. Dream Fiend (Dream Fiend Cut)");
  assert.equal(junk("MNDR", "#1 in Heaven"), "MNDR - #1 in Heaven", "'#1' is not a hashtag");
  assert.equal(junk("Artist", "Song #tbt #house"), "Artist - Song");
  assert.equal(junk("#Xinobi#", "#Bmx# [#Moullinex remix#]"), "#Xinobi# - #Bmx# [#Moullinex remix#]", "a title written in hashtags stays");
  assert.equal(junk("Miike Snow", "Paddling Out (Jacques Lu Cont Remix (Audio))"), "Miike Snow - Paddling Out (Jacques Lu Cont Remix)");
  assert.equal(junk("Mitch Murder", "Kiesza - Hideaway (Mitch Murder Remix) FREE DOWNLOAD"), "Mitch Murder - Kiesza - Hideaway (Mitch Murder Remix)", "only the junk at the end goes");
  assert.equal(rsn("Can", "Vitamin C (Live - 2004)"), "Can - Vitamin C (Live - 2004)", "a dash inside brackets stays");
  assert.equal(rsn("Can", "Vitamin C (2004 Remaster)"), "Can - Vitamin C", "same-recording notes go: one track holds them all");
  assert.equal(rsn("Bag Raiders", "Shooting Stars (Radio Edit)"), "Bag Raiders - Shooting Stars");
  assert.equal(rsn("Lian Ross", "Fantasy (12\" Version)"), "Lian Ross - Fantasy");
  for (const keep of ["Blood Makes Noise (Remix)", "This Emotion (Rework)", "Time (Vocal Mix)", "Two Of Us (Naked Version / Remastered 2013)", "Song (Club Mix)", "Song (VIP)"])
    assert.equal(rsn("Artist", keep), "Artist - " + keep, "another version keeps its name: " + keep);
  assert.equal(rsn("Foals", "My Number (Lemaitre Remix)"), "Foals - My Number (Lemaitre Remix)", "a remix is its own track and keeps its name");
  assert.equal(rsn("PREMIERE: Interstate", "Get Down [Play Label Records]"), "Interstate - Get Down", "blog premieres and labels are upload junk");
  assert.equal(junk("Lace", "Can't Play Around ( Mark Curse ReEdit )"), "Lace - Can't Play Around (Mark Curse ReEdit)");
  assert.equal(tags.apTitleCase('ACTORS: "In Real Life"'), 'ACTORS: "In Real Life"');
  // upload junk out
  assert.equal(junk("Datarock", "Bulldozer [Official Music Video]"), "Datarock - Bulldozer");
  assert.equal(junk("Oleska", "Road Trip (Original Mix) [OUT NOW ON THE BEARDED MAN]"), "Oleska - Road Trip (Original Mix)");
  assert.equal(junk("Ella Henderson", "Mirror Man (Henry Krinkle Remix) [Thissongissick.com Premiere]"), "Ella Henderson - Mirror Man (Henry Krinkle Remix)");
  // left as typed
  for (const [a, t] of [
    ["Azari & III", "Reckless (With Your Love)"], ["Walker & Royce", "Take Me To Your Leader feat. Dances With White Girls"],
    ["Matthew Dear", "Bad Ones feat. Tegan and Sara"], ["karensyork", "Disclosure | You & Me (Flume Remix)"], ["Flight Facilities", "37,000 ft Mixtape (2013)"],
    ["Willie Hutch", "Brother's Gonna Work It Out (The Mack/Soundtrack Version)"], ["Reva DeVito", "So Bad (Prod. Kaytranada)"],
    ["Black Gold", "C'mon Stop (1983)"], ["Breakbot", "Peanuts (Bonus Track)"], ["SebastiAn", "Embody"], ["A R I Z O N A", "Electric Touch"],
    ["Late Nite Tuff Guy", "Bless The Rains [LNTG Epic Journey]"]
  ]) assert.equal(rsn(a, t), a + " - " + t, a + " - " + t);
  // AP title case (on by default at rsn): English titles only, slips only
  const ap = tags.apTitleCase;
  assert.equal(ap("The Less I Know The Better"), "The Less I Know the Better");
  assert.equal(ap("walking on a dream"), "Walking on a Dream");
  assert.equal(ap("Waiting For You feat. Black Hills (Oliver Remix)"), "Waiting for You feat. Black Hills (Oliver Remix)");
  assert.equal(ap("Hollywood feat. Penguin Prison (felix da housecat remix)"), "Hollywood feat. Penguin Prison (felix da housecat Remix)", "names in parentheses as typed");
  assert.equal(tags.tidy("Flight Facilities", "37,000 ft Mixtape (2013)", "rsn").title, "37,000 ft Mixtape (2013)", "units after numbers as typed");
  for (const keep of ["Comme des enfants", "Je ne regrette rien", "ISLANDS", "iPhone Love", "Where Are Ü Now", "Mr. Brightside", "Dancing in the Moonlight", "2 Hearts"]) assert.equal(ap(keep), keep, keep);
  assert.equal(tags.tidy("Tame Impala", "The Less I Know The Better", "rsn").title, "The Less I Know the Better");
  assert.equal(tags.tidy("Tame Impala", "The Less I Know The Better", "junk").title, "The Less I Know The Better", "junk never changes capitals");
});

test("a mod's fix sets an artist's capitals everywhere, never their accents (those follow YouTube Music)", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    writeFileSync(join(dir, "fb.json"), JSON.stringify({
      globalTracks: {
        "1embody00001": { artist: "Sebastian", title: "Embody (Official Video)", type: 1, first_play_date: 1600000000000 },
        "1totale00001": { artist: "Sebastian", title: "Total (Official Video)", type: 1, first_play_date: 1600000000000 },
        "1joga0000001": { artist: "Björk", title: "Jóga (Official Video)", type: 1, first_play_date: 1600000000000 },
        "1army0000001": { artist: "Bjork", title: "Army of Me", type: 1, first_play_date: 1600000000000 }
      },
      // mods' fixes: one for capitals, one that took the accent out (the old Last.fm bug)
      tagLog: {
        "-t1": { k: "1totale00001", a: "SebastiAn", t: "Total", by: "boss", at: 1715000000000 },
        "-t2": { k: "1army0000001", a: "Bjork", t: "Army of Me", by: "boss", at: 1715000000000 }
      }
    }));
    run("import-firebase", join(dir, "fb.json"));
    run("reconcile");
    run("report");
    let preview = readFileSync(join(dir, "tidy_preview.csv"), "utf8");
    assert.match(preview, /SebastiAn - Embody \(Official Video\),SebastiAn - Embody,/, "the mod's 'SebastiAn' is the artist's one name, on their other songs too");
    assert.match(preview, /Björk - Jóga \(Official Video\),Björk - Jóga,/, "the mod's 'Bjork' doesn't take the accent out (no YouTube Music answer yet)");
    const store = require("../tools/history/store.js");
    const db = store.open(dir);
    db.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES ('ytm', 'bjork', ?, 1)").run(JSON.stringify({ names: ["Björk"] }));
    db.close();
    run("reconcile");
    run("report");
    preview = readFileSync(join(dir, "tidy_preview.csv"), "utf8");
    assert.match(preview, /Björk - Jóga \(Official Video\),Björk - Jóga,/, "with YouTube Music's 'Björk', the accent stays");
    assert.match(run("lookup", "Bjork - Army of Me"), /track \S+: Björk - Army of Me\n/, "and goes back on the song the mod took it off");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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

test("one artist, one name: YouTube Music's spelling when well attested; it never takes accents off on one upload's word", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8", env: { PATH: process.env.PATH } });
  try {
    const t = (artist, title) => ({ artist, title, type: 1, first_play_date: 1600000000000 });
    writeFileSync(join(dir, "fb.json"), JSON.stringify({ globalTracks: {
      "1lemaitre001": t("Lemâitre", "Cut To Black"), "1lemaitre002": t("Lemâitre", "Coffee Table"), "1lemaitre003": t("lemaitre", "Nishio"),
      "1evora000001": t("Cesária Évora", "Angola"), "1evora000002": t("Cesária Évora", "Sodade"), "1evora000003": t("Cesaria Evora", "Petit Pays")
    } }));
    run("import-firebase", join(dir, "fb.json"));
    const store = require("../tools/history/store.js");
    const db = store.open(dir);
    const yt = db.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES ('yt', ?, ?, 1)");
    // the room's uploads came from these Topic channels: Lemaitre three times, Cesaria Evora once
    yt.run("lemaitre001", JSON.stringify({ title: "Cut To Black", channel: "Lemaitre - Topic" }));
    yt.run("lemaitre002", JSON.stringify({ title: "Coffee Table", channel: "Lemaitre - Topic" }));
    yt.run("lemaitre003", JSON.stringify({ title: "Nishio", channel: "Lemaitre - Topic" }));
    yt.run("evora000003", JSON.stringify({ title: "Petit Pays", channel: "Cesaria Evora - Topic" }));
    db.close();
    run("verify-uploads");
    run("reconcile");
    const look = (q) => run("lookup", q).split("\n").find((l) => /^track /.test(l));
    assert.match(look("Lemaitre - Nishio"), /: Lemaitre - Nishio$/, "YouTube Music on 3 uploads: its spelling, capitals included");
    assert.match(look("Lemaitre - Cut To Black"), /: Lemaitre - Cut To Black$/, "and the room's 'Lemâitre' follows it");
    assert.match(look("Cesaria Evora - Angola"), /: Cesária Évora - Angola$/, "one upload's auto channel doesn't take the accents off");
  } finally {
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

test("genres: Last.fm tags, Discogs styles and SoundCloud's genre, in the room's own genres; a remix leans on its remixer", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8", env: { PATH: process.env.PATH } });
  try {
    const t = (artist, title, type) => ({ artist, title, type: type || 1, first_play_date: 1600000000000, first_play_dj: "ana" });
    writeFileSync(join(dir, "fb.json"), JSON.stringify({ globalTracks: {
      "1mynumber001": t("Foals", "My Number"), "1mynumber002": t("Foals", "My Number (Lemaitre Remix)"),
      "2555000111": t("Kerri Chandler", "Rain", 2), "1cherokee001": t("Cherokee", "Take Care of You"),
      "1cherokee002": t("Foals", "Spanish Sahara (Cherokee Remix)"), "1cherokee003": t("Cherokee", "Lust (Lemaitre Remix)")
    } }));
    writeFileSync(join(dir, "genre-map.csv"), "tag,genre\nindie rock,Indie Rock\nindie,Indie Rock\nseen live,\nnu disco,Nu-Disco\nnu-disco,Nu-Disco\ndeep house,Deep House\nhouse,House\nfrench house,French House\n");
    writeFileSync(join(dir, "genre-overrides.csv"), "Cherokee,French House\n");
    run("import-firebase", join(dir, "fb.json"));
    run("reconcile");
    const store = require("../tools/history/store.js");
    const db = store.open(dir);
    const save = db.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES (?, ?, ?, 1)");
    save.run("lfm-artist", "foals", JSON.stringify({ name: "Foals", tags: [["indie rock", 100], ["seen live", 90], ["glimmerwave", 40]] }));
    save.run("lfm-artist", "lemaitre", JSON.stringify({ name: "Lemaitre", tags: [["nu disco", 100], ["electronic", 60]] }));
    save.run("sc", "555000111", JSON.stringify({ title: "Rain", user: "kerri", genre: "Deep House" }));
    const rain = db.prepare("SELECT id FROM tracks WHERE title = 'Rain'").get().id;
    save.run("discogs", rain, JSON.stringify({ n: 2, styles: [["Deep House", 2], ["House", 1]], genres: [["Electronic", 2]] }));
    db.close();
    run("genres");
    run("report");
    const look = (q) => run("lookup", q).split("\n").find((l) => /^  genres:/.test(l)) || "";
    assert.match(look("Foals - My Number"), /genres: Indie Rock /, "the artist's tags, in the room's genres; 'seen live' is ignored");
    assert.match(look("Foals - My Number (Lemaitre Remix)"), /genres: Nu-Disco /, "a remix sounds like its remixer (the original artist counts for less)");
    assert.match(look("Kerri Chandler - Rain"), /genres: Deep House  \(Deep House: discogs\+soundcloud\)/, "Discogs styles and SoundCloud's genre; a weak second genre is left out");
    assert.match(look("Cherokee - Take Care of You"), /genres: French House .*genre-overrides\.csv/, "set by hand");
    assert.match(look("Foals - Spanish Sahara (Cherokee Remix)"), /genres: French House .*genre-overrides\.csv/, "an artist's remixes of others follow them");
    assert.match(look("Cherokee - Lust (Lemaitre Remix)"), /genres: Nu-Disco .*lastfm remixer/, "someone else's remix of theirs follows the remixer");
    const tagsCsv = readFileSync(join(dir, "genre_tags.csv"), "utf8");
    assert.match(tagsCsv, /glimmerwave,\d+,Foals,\n/, "a tag not in the list yet shows up, to add");
    assert.match(readFileSync(join(dir, "summary.md"), "utf8"), /\| genres \| 6 of 6 played tracks/);
    run("publish");
    const preview = JSON.parse(readFileSync(join(dir, "publish-preview.json"), "utf8"));
    assert.equal(preview.counts.genres, 4, "four genres in the index (Indie Rock, Nu-Disco, Deep House, French House)");
    assert.equal(preview.counts.withGenres, 6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tidy: junk out, RSN layout opt-in, one artist spelling, a mod's fix and exceptions left alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    writeFileSync(join(dir, "tag-exceptions.csv"), "!!!\n");
    run("import-firebase", FIX + "firebase-tidy.json");
    run("reconcile");
    run("report");
    const csvText = readFileSync(join(dir, "tidy_preview.csv"), "utf8");
    assert.match(csvText, /Tame Impala - Feels Like We Only Go Backwards \(Official Video\) HD,Tame Impala - Feels Like We Only Go Backwards,/,
      "junk out, and the artist shown with their one name ('TameImpalaVEVO' is 'Tame Impala')");
    assert.match(csvText, /Daft Punk ft\. Pharrell Williams - Get Lucky \| Columbia Records,Daft Punk ft\. Pharrell Williams - Get Lucky,Daft Punk - Get Lucky feat\. Pharrell Williams,/,
      "junk keeps 'ft.' as typed; rsn lays it out");
    assert.match(csvText, /ODESZA - Say My Name ft\. Zyra \[RL Grime Edit\],.*yes \(a mod's fix/, "a logged mod fix is left alone");
    assert.match(csvText, /!!! - One Girl \/ One Boy \(Official Video\),.*yes/, "tag-exceptions.csv is respected");

    run("publish", "--tidy", "junk");
    let preview = JSON.parse(readFileSync(join(dir, "publish-preview.json"), "utf8"));
    const changed = (p) => preview.tagChanges.find((c) => c.upload === p);
    assert.equal(changed("1eeeeeeeeee").to, "Tame Impala - Feels Like We Only Go Backwards");
    assert.equal(changed("1ggggggggggg").to, "Daft Punk ft. Pharrell Williams - Get Lucky");
    assert.ok(!changed("1fffffffffff") && !changed("1hhhhhhhhhhh") && !changed("1ccccccccccc"), "fixed, excepted and clean tags untouched");
    run("publish", "--tidy", "rsn");
    preview = JSON.parse(readFileSync(join(dir, "publish-preview.json"), "utf8"));
    assert.equal(changed("1ggggggggggg").to, "Daft Punk - Get Lucky feat. Pharrell Williams");
    assert.ok(!changed("1fffffffffff"), "a mod's fix stays even with rsn");
    run("publish");
    preview = JSON.parse(readFileSync(join(dir, "publish-preview.json"), "utf8"));
    assert.equal(preview.tagChanges.length, 0, "without --tidy nothing is tidied");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("accents: decoration (♫, block letters, emoji), other scripts and one upload's data are never put back on an artist's songs", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8", env: { PATH: process.env.PATH } });
  try {
    const t = (artist, cid) => ({ artist, title: "Someday", type: 1, first_play_date: 1600000000000 });
    writeFileSync(join(dir, "fb.json"), JSON.stringify({ globalTracks: {
      "1someday0001": t("Two Door Cinema Club"), "1someday0002": t("Two Door Cinema Club"), "1someday0003": t("Two Door Cinema Club"),
      "1someday0004": t("♫ Two Door Cinema Club"), "1someday0005": t("♫ Two Door Cinema Club"),
      "1someday0006": t("█▬█ █ ▀█▀ Two Door Cinema Club"), "1someday0007": t("█▬█ █ ▀█▀ Two Door Cinema Club"),
      "1friends0001": { artist: "Friends", title: "I'm His Girl", type: 1 }, "1friends0002": { artist: "Friends諝", title: "I'm His Girl", type: 1 },
      "1friends0003": { artist: "Friends諝", title: "I'm His Girl", type: 1 }, "1friends0004": { artist: "Friends", title: "I'm His Girl", type: 1 },
      "1friends0005": { artist: "Friends", title: "I'm His Girl", type: 1 },
      "1sigurros001": { artist: "Sigur Ros", title: "Hoppipolla", type: 1 }, "1sigurros002": { artist: "Sigur Rós", title: "Hoppipolla", type: 1 },
      "1sigurros003": { artist: "Sigur Rós", title: "Hoppipolla", type: 1 },
      // the room's Marina, and an upload SoundCloud says is by "Márina" (another artist)
      "1marina00001": { artist: "Marina", title: "Primadonna", type: 1 }, "1marina00002": { artist: "Marina", title: "Primadonna", type: 1 },
      "2300259189": { artist: "Marina", title: "Around", type: 2 }
    } }));
    run("import-firebase", join(dir, "fb.json"));
    const store = require("../tools/history/store.js");
    const db = store.open(dir);
    db.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES ('sc', '300259189', ?, 1)").run(JSON.stringify({ title: "Around", user: "marina", artist: "Márina", release: "Around" }));
    db.close();
    run("verify-uploads");
    run("reconcile");
    assert.match(run("lookup", "Marina - Primadonna"), /track \S+: Marina - Primadonna\n/, "one upload's SoundCloud data doesn't respell the artist everywhere");
    assert.match(run("lookup", "Marina - Around"), /track \S+: Márina - Around\n/, "only on its own track");
    assert.match(run("lookup", "Two Door Cinema Club - Someday"), /track \S+: Two Door Cinema Club - Someday\n/, "the plain name stays");
    assert.match(run("lookup", "Friends - I'm His Girl"), /track \S+: Friends - I'm His Girl\n/, "letters of another script aren't accents");
    assert.match(run("lookup", "Sigur Ros - Hoppipolla"), /track \S+: Sigur Rós - Hoppipolla\n/, "a real accent is still put back");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("accents: restored when enough logs (or a trusted source) have them, word by word across an artist's songs", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8", env: { PATH: process.env.PATH } });
  try {
    run("import-firebase", FIX + "firebase-accents.json");
    const store = require("../tools/history/store.js");
    const db = store.open(dir);
    // SoundCloud's own artist/title for one upload: a trusted source, once is enough
    db.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES ('sc', '777', ?, 1)").run(JSON.stringify({ title: "Sæglópur", artist: "Sigur Rós", release: "Sæglópur" }));
    db.close();
    run("verify-uploads");
    run("reconcile");
    const look = (q) => run("lookup", q).split("\n").find((l) => /^track /.test(l));
    // an artist's name changes on all their songs only as YouTube Music writes it
    assert.match(look("Bjork - Hyperballad"), /: Bjork - Hyperballad$/, "one artist, one name ('Bjrk' is 'Bjork'); accents wait for YouTube Music");
    assert.match(look("Sigur Ros - Saeglopur"), /: Sigur Rós - Sæglópur$/, "an upload's own SoundCloud tags still put the accents on its own track");
    const db2 = store.open(dir);
    const ytm = db2.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES ('ytm', ?, ?, 1)");
    ytm.run("bjork", JSON.stringify({ names: ["Björk"] })); // what check-artists found: "Björk - Topic"
    ytm.run("dram", JSON.stringify({ names: ["DRÄM"] }));
    ytm.run("foals", JSON.stringify({ names: ["Foals"] }));
    db2.close();
    run("reconcile");
    assert.match(look("Bjork - Joga"), /: Björk - Jóga$/, "two playlists write it with accents: restored");
    assert.match(look("Bjork - Joga (Live)"), /: Björk - Jóga \(Live\)$/, "'Bj?rk' and the live version's title restored from the artist's other songs");
    assert.match(look("Bjork - Hyperballad"), /: Björk - Hyperballad$/, "'Bjrk' (letter dropped) restored");
    assert.match(look("Foals - My Number"), /: Foals - My Number$/, "one odd spelling ('Nümber') isn't enough");
    run("report");
    assert.match(readFileSync(join(dir, "artist_accents.csv"), "utf8"), /Bjork,Björk \(\d+ logs\),Björk \(1\),accents from YouTube Music,Björk/);
    assert.match(look("Gorillaz - Andromeda"), /: Gorillaz - Andromeda feat\. DRÄM$/, "a featured artist's name restored too");
    assert.match(look("Sigur Ros - Saeglopur"), /: Sigur Rós - Sæglópur$/, "SoundCloud's own tags: trusted, restored from one log");
    run("report");
    const why = readFileSync(join(dir, "restore_accents.csv"), "utf8");
    assert.match(why, /Bj\?rk - Joga \(Live\),Björk - Jóga \(Live\),.*Joga→Jóga \(2 logs\)/, "the report says why");
    run("reconcile", "--accent-min", "3");
    assert.match(look("Bjork - Joga"), /: Björk - Joga$/, "--accent-min 3: 'Björk' (YouTube Music) stays, 'Jóga' in 2 logs doesn't");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("'The X' and 'X': different artists, but the same track when the title matches, shown under the more used name", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    const entry = (name, cid) => ({ name, type: 1, cid });
    writeFileSync(join(dir, "fb.json"), JSON.stringify({
      globalTracks: {
        "1naive000001": { artist: "Kooks", title: "Naive", first_play_date: 1700000000000, first_play_dj: "ana", type: 1 },
        "1naive000002": { artist: "The Kooks", title: "Naive", first_play_date: 1600000000000, first_play_dj: "ben", type: 1 },
        "1intro000001": { artist: "The Kills", title: "Intro", first_play_date: 1600000000000, type: 1 },
        "1intro000002": { artist: "Kills", title: "Intro", first_play_date: 1600000000000, type: 1 }
      },
      playlists: { u: { p: { name: "x", list: {
        a: entry("The Kooks - Ooh La", "oohla0000001"), b: entry("The Kooks - She Moved In", "moved0000001"), c: entry("The Kooks - Naive", "naive000002")
      } } } }
    }));
    run("import-firebase", join(dir, "fb.json"));
    run("reconcile");
    const naive = run("lookup", "Kooks - Naive");
    assert.match(naive, /: The Kooks - Naive\n/, "'The Kooks' is used more, so it's the name shown");
    assert.match(naive, /2 uploads/, "both uploads are one track");
    assert.match(naive, /first: 2020-09-13 .* by ben/, "with the true first play");
    assert.match(run("lookup", "The Kills - Intro"), /1 uploads/, "a vague title never joins them");
    assert.notEqual(tags.trackKey("The Kooks", "Ooh La"), tags.trackKey("Kooks", "Ooh La"), "otherwise they stay different artists");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ADAM's history as moved into Firebase: ids, text dates and raw tags are read, and joined to the bot's uploads", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    const out = run("import-firebase", FIX + "firebase-adam.json");
    assert.match(out, /globalTracks: 4 entries; keys: .*number×2.*; fields: .*first_play_date:date-text/, "the layout is described");
    run("reconcile", "--adam-tz", "0");
    const lem = run("lookup", "Lemaitre - 1:18");
    assert.match(lem, /first: 2016-12-11 00:45 by robsclone/, "ADAM's first play, its DJ found by id");
    assert.match(lem, /last: {2}2023-11-14 .* by eve/, "the bot's later play is the last one");
    assert.match(lem, /1 uploads/, "ADAM's raw tag linked the track to the bot's upload by its link");
    const bear = run("lookup", "Bear Hands - 2AM");
    assert.match(bear, /first: 2016-08-23 21:52 by understater/, "artist and DJ ids resolved, the Sheets-style '2:00 AM' joined");
    assert.match(bear, /1 uploads/, "'2123456789' is a SoundCloud upload, '8817' is an ADAM id");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// How the live database holds it: the 2023 "global tag system" folded ADAM's
// first and last plays into the bot's own globalTracks entries ("type + upload
// id" keys, times in ms, DJs by name or now and then by uid).
test("who is who: an account's claimed names are one DJ, shown as the name played most; aliases join, '=' pins", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    const t = (n, first, last) => ({ artist: "Act " + n, title: "Song " + n, type: 1, first_play_date: 1500000000000 + n * 1e9, first_play_dj: first, last_play_date: 1600000000000 + n * 1e9, last_play_dj: last });
    writeFileSync(join(dir, "fb.json"), JSON.stringify({
      users: { uidRob00000000000000000001: { username: "rob" }, uidSnips000000000000000001: { username: "pinksnips" }, uidMatt0000000000000000001: { username: "matt" },
        uidEve0000000000000000001: { username: "eve" } },
      // every name an account took, kept after a rename (lower case now; older claims kept their case)
      nameClaim: { rob: "uidRob00000000000000000001", robsgreenclone: "uidRob00000000000000000001", citizensnips: "uidSnips000000000000000001",
        pinksnips: "uidSnips000000000000000001", citizensips: "uidMatt0000000000000000001", matt: "uidMatt0000000000000000001",
        EVE: "uidRob00000000000000000001", ZED: "uidMatt0000000000000000001", Zed: "uidSnips000000000000000001" },
      globalTracks: {
        "1aaaaaaaaaa1": t(1, "robsgreenclone", "uidRob00000000000000000001"),
        "1aaaaaaaaaa2": t(2, "rob", "rob"),
        "1aaaaaaaaaa3": t(3, "citizensnips", "CitizenSnips"),
        "1aaaaaaaaaa4": t(4, "citizensnips", "pinksnips"),
        "1aaaaaaaaaa5": t(5, "CJ-", "CJ"),
        "1aaaaaaaaaa6": t(6, "CJ", "rocka2"),
        "1aaaaaaaaaa7": t(7, "citizensips", "matt"),
        "1aaaaaaaaaa8": t(8, "matt", "matt"),
        "1aaaaaaaaaa9": t(9, "eve", "EVE"),
        "1aaaaaaaa010": t(10, "ZED", "Zed")
      }
    }));
    run("import-firebase", join(dir, "fb.json"));
    writeFileSync(join(dir, "dj-aliases.csv"), "alias,canonical\nrocka2,=Rocka\n");
    run("reconcile");
    const look = (n) => run("lookup", "Act " + n + " - Song " + n);
    assert.match(look(1), /first: .* by rob\n[^]*last: .* by rob\n/, "a claimed name and the bare account id are the account's DJ");
    assert.match(look(4), /last: .* by citizensnips\n/, "shown as the name played most, not the account's name now");
    assert.match(look(3), /last: .* by citizensnips\n/, "case doesn't matter, the usual spelling shows");
    assert.match(look(7), /first: .* by matt\n/, "a name that looks like someone else's belongs to the account that claimed it");
    assert.match(look(9), /first: .* by eve\n[^]*last: .* by rob\n/, "a name in use is its account's; another account's claim of it in other capitals is theirs");
    assert.match(look(10), /first: .* by matt\n[^]*last: .* by citizensnips\n/, "claims as written: 'ZED' and 'Zed' are two accounts");
    assert.match(look(5), /first: .* by CJ\n/, "tools/history/dj-aliases.csv: 'CJ-' is CJ");
    assert.match(look(6), /last: .* by Rocka\n/, "the data folder's list is read too, and '=' pins the name shown");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// When ADAM's history was moved into globalTracks its UTC times were read as
// US Central time, so they are 5 or 6 hours late; the bot's own, from
// December 2022, are right.
test("ADAM's moved dates: the shift is measured against Last.fm and taken off, so plays count once and keep their DJ", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    const chicago = (ms) => -Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", timeZoneName: "longOffset" })
      .formatToParts(new Date(ms)).find((p) => p.type === "timeZoneName").value.match(/GMT-(\d\d)/)[1]) * 3600000;
    const tracks = {};
    const scrobbles = ["uts,utc_time,artist,artist_mbid,album,album_mbid,track,track_mbid"];
    for (let i = 0; i < 24; i++) {
      const at = Date.UTC(2017, i % 12, 3 + i, 1, 30); // a winter and a summer of plays
      scrobbles.push(Math.floor(at / 1000) + ",,Shift Act " + i + ",,,,Song " + i + ",");
      const moved = at - chicago(at); // UTC read as Chicago time: 5 or 6 hours late
      tracks["1shift" + String(i).padStart(6, "0")] = { artist: "Shift Act " + i, title: "Song " + i, type: 1, first_play_date: moved, first_play_dj: "ana", last_play_date: moved, last_play_dj: "ana" };
    }
    // the bot's own date (2023): already right
    const botAt = Date.UTC(2023, 5, 1, 20, 0);
    scrobbles.push(Math.floor(botAt / 1000) + ",,Bot Era,,,,Song,");
    tracks["1botera00000"] = { artist: "Bot Era", title: "Song", type: 1, first_play_date: botAt, first_play_dj: "ben", last_play_date: botAt, last_play_dj: "ben" };
    writeFileSync(join(dir, "fb.json"), JSON.stringify({ globalTracks: tracks }));
    writeFileSync(join(dir, "lastfm.csv"), scrobbles.join("\n") + "\n");
    run("import-firebase", join(dir, "fb.json"));
    run("import-lastfm", join(dir, "lastfm.csv"), "--user", "room");
    assert.match(run("reconcile"), /ADAM clock \(history moved into globalTracks\): America\/Chicago \(24 of 24 stamps line up\)/);
    const winter = run("lookup", "Shift Act 0 - Song 0");
    assert.match(winter, /1 plays \(1 on Last\.fm\)/, "ADAM's play and the scrobble are one play");
    assert.match(winter, /first: 2017-01-03 01:30 by ana/, "at the scrobble's time, with ADAM's DJ");
    assert.match(run("lookup", "Shift Act 6 - Song 6"), /1 plays[^]*first: 2017-07-09 01:30 by ana/, "summer time too (5 hours, not 6)");
    assert.match(run("lookup", "Bot Era - Song"), /1 plays[^]*first: 2023-06-01 20:00 by ben/, "the bot's own dates are left alone");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a vague spelling (the whole tag saved as the artist) is its upload's track, not a track of its own", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    const entry = (name, cid) => ({ name, type: 2, cid });
    writeFileSync(join(dir, "fb.json"), JSON.stringify({
      globalTracks: {
        // the bot couldn't split it: the whole tag is the artist, no title
        "2231205170": { artist: "Remember (feat. The Presets)", type: 2, first_play_date: 1600000000000, first_play_dj: "ana" },
        // a vague spelling on uploads of two different songs stays apart
        "2900000001": { artist: "Intro", type: 2 }, "2900000002": { artist: "Intro", type: 2 }
      },
      playlists: { u: { p: { name: "x", list: {
        a: entry("Steve Angello - Remember (feat. The Presets)", "231205170"), b: entry("Steve Angello - Remember (feat. The Presets)", "231205170"),
        c: entry("The xx - Intro", "900000001"), d: entry("M83 - Intro", "900000002")
      } } } }
    }));
    run("import-firebase", join(dir, "fb.json"));
    run("reconcile");
    run("report");
    const look = run("lookup", "Steve Angello - Remember (feat. The Presets)");
    assert.match(look, /track \S+: Steve Angello - Remember \(feat\. The Presets\)\n/);
    assert.match(look, /1 plays .* 1 uploads, 2 spellings/, "the vague spelling joined its upload's track");
    const tracks = readFileSync(join(dir, "tracks.csv"), "utf8");
    assert.doesNotMatch(tracks, /^[^,]+,Remember \(feat\. The Presets\),/m, "no empty track left behind");
    assert.match(run("lookup", "The xx - Intro"), /1 spellings/, "'Intro' on two songs' uploads joins neither");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ADAM's history as it is in globalTracks: short SoundCloud ids, 'undefined' keys, uid DJs, first after last", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    writeFileSync(join(dir, "fb.json"), JSON.stringify({
      users: { "uidDjRob000000000000000001": { username: "rob" } },
      globalTracks: {
        // an early SoundCloud upload: "2" + "17819", as short as an ADAM id
        "217819": { artist: "Early Act", title: "Fool", type: 2, first_play_date: 1545087896476, first_play_dj: "Wendee", last_play_date: 1706742946446, last_play_dj: "matt" },
        // a bot bug once left the type out of the key
        "undefinedAbCdEfGhIjK": { artist: "Lost Key", title: "Found" },
        "undefinedundefined": { artist: "Fakey", title: "McFakesong" },
        // DJ saved as a uid; the first play logged after the last one; type as text
        "1qwertyuiopa": { artist: "Uid Band", title: "Who", type: "1", first_play_date: 1600000000000, first_play_dj: "uidDjRob000000000000000001", last_play_date: 1500000000000, last_play_dj: "wendee" },
        // only a last play (most entries ADAM had no first play for)
        "1lastonly000": { artist: "Last Only", title: "Once", type: 1, last_play_date: 1480000000000, last_play_dj: "eve" }
      },
      songHistory: {
        "-Nplay000000000000001": { artist: "Early Act", title: "Fool (Free Download)", type: 2, cid: "17819", dj: "eve", when: 1710000000000 }
      }
    }));
    const out = run("import-firebase", join(dir, "fb.json"));
    assert.match(out, /keys: .*number \(type agrees\)×1.*undefined\+id×2/, "the layout is described");
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(join(dir, "history.db"), { readOnly: true });
    const up = (ref) => db.prepare("SELECT type, cid, extra FROM obs WHERE source = 'fb:globalTracks' AND ref = ?").get(ref);
    assert.deepEqual({ ...up("217819") }, { type: 2, cid: "17819", extra: JSON.stringify({ id: "217819" }) }, "'217819' is SoundCloud 17819, not ADAM track 217819");
    assert.equal(up("undefinedAbCdEfGhIjK").cid, "AbCdEfGhIjK", "the YouTube id is recovered from an 'undefined' key");
    assert.equal(up("undefinedundefined").cid, null, "a key with no id stays without an upload");
    db.close();

    run("reconcile");
    const fool = run("lookup", "Early Act - Fool");
    assert.match(fool, /first: 2018-12-17 .* by Wendee/, "ADAM's first play and DJ");
    assert.match(fool, /last: {2}2024-03-09 .* by eve/, "the room's later play is the last one");
    assert.match(fool, /1 uploads/, "the room's play of SoundCloud 17819 is the same upload");
    const who = run("lookup", "Uid Band - Who");
    assert.match(who, /first: 2017-07-14 .* by Wendee/, "a first play logged after the last one: the earlier is first; a DJ shows as most often written");
    assert.match(who, /last: {2}2020-09-13 .* by rob/, "a DJ saved as a uid shows by name");
    assert.match(run("lookup", "Last Only - Once"), /first: 2016-11-24 .* by eve/, "a last play alone is still a play");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ADAM DATA's five tabs: every play keeps its DJ and its upload", () => {
  const dir = mkdtempSync(join(tmpdir(), "adam-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    const sheet = FIX + "adam-sheet/";
    const out = run("import-adam", ...["djs", "artists", "trax", "trax_raw", "playz"].map((t) => sheet + t + ".csv"));
    assert.match(out, /djs\.csv: djs sheet/, "a djs tab (id, name, firsts, lasts) is read as DJs, not artists");
    assert.match(out, /trax_raw\.csv: links sheet/, "TRAX RAW (id, track_id, link, source_id) is read as each track's upload");
    assert.match(out, /playz\.csv: plays sheet/);
    // the copies moved into globalTracks in 2023, on a clock 5 hours off
    const moved = join(dir, "moved.json");
    // the room's own, cleaned-up tags: "Foals - My Number"; ADAM wrote "FOALS - My number" and "BEAR HANDS"
    writeFileSync(moved, JSON.stringify({ globalTracks: {
      "1Wp0y9MZBQE0": { artist: "Foals", title: "My Number", type: 1,
        first_play_date: "2017-03-04 23:00:00", first_play_dj: "citizensips", last_play_date: "2017-03-07 01:00:00", last_play_dj: "eve" },
      "1Agora000001": { artist: "Bear Hands", title: "Agora", type: 1 },
      "1Agora000002": { artist: "Bear Hands", title: "Giants", type: 1 }
    } }));
    run("import-firebase", moved);
    const joined = run("reconcile", "--adam-tz", "0");
    assert.match(joined, /2 plays no play log has, at times one was running, left out: 2 first\/last plays, 0 scrobbles, 0 others/);
    const store = require("../tools/history/store.js");
    const db = store.open(dir);
    const plays = db.prepare("SELECT t.artist, p.dj, p.type, p.cid FROM plays p JOIN tracks t ON t.id = p.track_id ORDER BY p.at").all();
    assert.equal(plays.length, 6, "TRAX's and globalTracks' first and last plays are the same plays as PLAYZ's, counted once");
    assert.deepEqual(plays.map((p) => p.dj), ["citizensips", "eve", "eve", "citizensips", "eve", "citizensips"]);
    assert.ok(plays.filter((p) => p.artist === "Foals").every((p) => p.type === 1 && p.cid === "Wp0y9MZBQE0"), "source_id 1 is YouTube");
    // ADAM's six plays never outvote the room's one tag: the room names its tracks and artists
    const names = db.prepare("SELECT artist || ' - ' || title n FROM tracks WHERE plays > 0 ORDER BY n").all().map((t) => t.n);
    assert.deepEqual(names, ["Bear Hands - 2AM", "Foals - My Number"], "the room's spelling, and its way of writing an artist only ADAM played this song of");
    assert.ok(plays.filter((p) => p.artist === "Bear Hands").every((p) => p.type === 2 && p.cid === "48189395"), "source_id 0 is SoundCloud");
    const djs = Object.fromEntries(db.prepare("SELECT name, plays, first_plays FROM djs").all().map((d) => [d.name, [d.plays, d.first_plays]]));
    assert.deepEqual(djs, { citizensips: [3, 1], eve: [3, 1] }, "every play counts for its DJ, not only first and last plays");
    // eve was the room's bot (house-djs.csv): her plays count for songs, but she gets no DJ page
    assert.deepEqual(store.getState(db, "house_djs"), ["eve"]);
    db.close();
    run("report");
    assert.match(readFileSync(join(dir, "djs.csv"), "utf8"), /\neve,.*,yes\r?\n/, "djs.csv marks the room's bots");
    const summary = readFileSync(join(dir, "summary.md"), "utf8");
    assert.doesNotMatch(summary.split("## most first plays")[1].split("## ADAM's names")[0], /\| eve \|/);
    assert.match(summary, /named by the room's tags, ADAM spelled differently \| 1 \|/);
    assert.match(summary, /only ADAM has them .* \| 1 \|/);
    const adamNames = readFileSync(join(dir, "adam_names.csv"), "utf8");
    assert.match(adamNames, /,only ADAM has it,Bear Hands - 2AM,BEAR HANDS - 2AM,,2/);
    assert.match(adamNames, /,the room's tags,Foals - My Number,FOALS - My number,Foals - My Number,4/);
    run("publish", "--restore-accents");
    const preview = JSON.parse(readFileSync(join(dir, "publish-preview.json"), "utf8"));
    assert.deepEqual(preview.tagChanges, [], "no upload's tags change to ADAM's");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ADAM never outvotes the room's tags: hundreds of ADAM plays leave the room's names and uploads as they are", () => {
  const dir = mkdtempSync(join(tmpdir(), "adam-names-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    const q = (...v) => v.map((x) => JSON.stringify(String(x))).join(",");
    const day = (i) => new Date(Date.UTC(2017, 0, 1) + i * 86400000).toISOString().slice(0, 19).replace("T", " ");
    const trax = [q("id", "artist_id", "artist name", "name", "first_play_dj", "first DJ name", "first_play_date", "last_play_dj", "last DJ name", "last_play_date"),
      q(1, 10, "FOALS", "My number", 1, "chris", day(0), 1, "chris", day(299)), q(2, 11, "BEAR HANDS", "2AM", 1, "chris", day(0), 1, "chris", day(299))];
    const raw = [q("id", "track_id", "link", "source_id"), q(1, 1, "Wp0y9MZBQE0", 1), q(2, 2, "48189395", 0)];
    const playz = [q("id", "track_id", "dj_id", "played_at", "artist", "track", "DJ")];
    for (let i = 0; i < 300; i++) playz.push(q(2 * i + 1, 1, 1, day(i), "FOALS", "My number", "chris"), q(2 * i + 2, 2, 1, day(i).replace(" 00:", " 12:"), "BEAR HANDS", "2AM", "chris"));
    for (const [f, rows] of [["trax.csv", trax], ["trax_raw.csv", raw], ["playz.csv", playz]]) writeFileSync(join(dir, f), rows.join("\n") + "\n");
    // the room's cleaned-up tags: one entry each
    writeFileSync(join(dir, "room.json"), JSON.stringify({ globalTracks: {
      "1Wp0y9MZBQE0": { artist: "Foals", title: "My Number", type: 1 },
      "1Agora000001": { artist: "Bear Hands", title: "Agora", type: 1 }
    } }));
    run("import-adam", join(dir, "trax.csv"), join(dir, "trax_raw.csv"), join(dir, "playz.csv"));
    run("import-firebase", join(dir, "room.json"));
    run("reconcile", "--adam-tz", "0");
    const store = require("../tools/history/store.js");
    const db = store.open(dir);
    const names = db.prepare("SELECT artist || ' - ' || title n, plays FROM tracks WHERE plays > 0 ORDER BY n").all().map((t) => t.n + ":" + t.plays);
    db.close();
    assert.deepEqual(names, ["Bear Hands - 2AM:300", "Foals - My Number:300"], "300 ADAM plays each, named as the room writes them");
    run("publish", "--restore-accents");
    const preview = JSON.parse(readFileSync(join(dir, "publish-preview.json"), "utf8"));
    assert.deepEqual(preview.tagChanges, [], "no upload's tags change to ADAM's");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a dropped connection to YouTube is tried again, and never stops the run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ytm-"));
  const fb = require("../tools/history/firebase.js");
  const store = require("../tools/history/store.js");
  const verify = require("../tools/history/verify.js");
  const realFetch = globalThis.fetch;
  const realSleep = fb.sleep;
  fb.sleep = async () => {};
  const db = store.open(dir);
  try {
    store.setState(db, "ytm_wanted", [{ key: "sigurros", name: "Sigur Ros", song: "Hoppipolla" }, { key: "bjork", name: "Bjork", song: "Joga" }]);
    const dropped = () => { throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }); };
    // drops twice, then answers; then never answers again
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (calls <= 2 || calls > 3) dropped();
      return new Response(JSON.stringify({ items: [{ snippet: { channelTitle: "Sigur Rós - Topic", title: "Hoppípolla" } }] }), { status: 200 });
    };
    const lines = [];
    const got = await verify.checkArtists(db, { YOUTUBE_KEY: "k" }, {}, (l) => lines.push(l));
    assert.equal(got.checked, 1, "the first artist was looked up after two dropped connections");
    assert.equal(got.quotaUsed, 100, "only the call YouTube answered used quota");
    assert.match(lines.join("\n"), /YouTube Music check stopped: no answer from YouTube \(ECONNRESET\); the next run carries on/);
    assert.deepEqual(JSON.parse(db.prepare("SELECT result FROM lookups WHERE kind = 'ytm' AND query = 'sigurros'").get().result).names, ["Sigur Rós"]);
  } finally {
    globalThis.fetch = realFetch;
    fb.sleep = realSleep;
    db.close();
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

test("Discover's library: when a DJ usually plays", () => {
  const library = require("../tools/history/library.js");
  const fri = (h, w) => new Date(2026, 9, 2 + 7 * w, h).getTime(); // Fridays
  const times = [];
  for (let w = 0; w < 6; w++) [21, 22, 23].forEach((h) => times.push(fri(h, w)));
  for (let w = 0; w < 6; w++) times.push(new Date(2026, 9, 3 + 7 * w, 1).getTime()); // 1am Saturday: still Friday night
  assert.equal(library.usualTime(times), "Friday nights");
  assert.equal(library.usualTime(times.slice(0, 5)), null, "too few plays to say");
});

test("placeholder tags ('Unavailable', 'Advert;') aren't songs: each upload gets its real name from its other logs, or is left out", () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    const T = 1600000000000, MIN = 60000;
    const U = { artist: "unavailable", title: "Unavailable", type: 1 };
    const play = (cid, at, dj, a = "unavailable", t = "Unavailable") => ({ artist: a, title: t, type: 1, cid, when: at, dj });
    writeFileSync(join(dir, "fb.json"), JSON.stringify({
      globalTracks: {
        "1stay0000001": { ...U, first_play_date: T, first_play_dj: "eve" },   // a DJ's playlist still has its name
        "1retag000002": { ...U },                                             // the tag before the retag (tagLog)
        "1scrob000003": { ...U },                                             // two scrobbles sent as it played
        "1promo000004": { artist: "Advert", title: "Advert;", type: 1 },      // only YouTube's title: left out
        "1fixed000005": { ...U },                                             // answered by hand
        "1onesc000006": { ...U }                                              // one scrobble: only a suggestion
      },
      songHistory: {
        h1: play("stay0000001", T, "eve"), h2: play("stay0000001", T + 60 * MIN, "eve"),
        h3: play("retag000002", T + 120 * MIN, "chris"),
        h4: play("scrob000003", T + 180 * MIN, "eve"), h5: play("scrob000003", T + 300 * MIN, "eve"),
        h6: play("promo000004", T + 400 * MIN, "chris", "Advert", "Advert;"),
        h7: play("fixed000005", T + 500 * MIN, "eve"),
        h8: play("onesc000006", T + 600 * MIN, "eve")
      },
      playlists: { eve: { p: { name: "x", list: { a: { name: "MNDR - Stay", type: 1, cid: "stay0000001" } } } } },
      tagLog: { l1: { k: "1retag000002", a: "unavailable", t: "Unavailable", fa: "Popular Computer", ft: "Lointain (Robotaki Remix)", by: "chris", at: T } }
    }));
    writeFileSync(join(dir, "scrobbles.csv"), "artist,track,uts\n" +
      ["Max Essa,M.O.D.F.D.M.V.," + (T + 180 * MIN + 30000) / 1000, "Max Essa,M.O.D.F.D.M.V.," + (T + 300 * MIN - 20000) / 1000,
        "Someone,Next Song," + (T + 600 * MIN + 40000) / 1000].join("\n"));
    writeFileSync(join(dir, "placeholder-fixes.csv"), "upload,artist,title\nhttps://youtu.be/fixed000005,Satin Jackets,You Make Me Feel Good\n");
    run("import-firebase", join(dir, "fb.json"));
    run("import-lastfm", join(dir, "scrobbles.csv"), "--user", "room");
    // YouTube's answer for the promo reel: a title, not a song the room logged
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(join(dir, "history.db"));
    db.prepare("INSERT INTO obs (source, ref, artist, title, type, cid, role, weight) VALUES ('yt', 'promo000004', ?, NULL, 1, 'promo000004', 'tag', 0.3)").run("New Collaboration Album 'Far Far Away' Previews");
    db.close();
    run("reconcile");
    run("report");

    const tracks = readFileSync(join(dir, "tracks.csv"), "utf8");
    assert.doesNotMatch(tracks, /,Unavailable,|,Advert;,/i, "no placeholder song");
    assert.match(run("lookup", "MNDR - Stay"), /2 plays/, "named from a DJ's playlist, both plays");
    assert.match(run("lookup", "Popular Computer - Lointain (Robotaki Remix)"), /1 plays/, "named from the tag before the retag");
    assert.match(run("lookup", "Max Essa - M.O.D.F.D.M.V."), /2 plays/, "named from two scrobbles sent as it played");
    assert.match(run("lookup", "Satin Jackets - You Make Me Feel Good"), /1 plays/, "answered in placeholder-fixes.csv");

    const audit = readFileSync(join(dir, "placeholder_uploads.csv"), "utf8").trim().split("\n");
    const row = (cid) => audit.find((l) => l.includes(cid)) || "";
    assert.equal(audit.length, 7, "every placeholder upload is listed");
    assert.match(row("stay0000001"), /renamed,MNDR - Stay,DJs' playlists/);
    assert.match(row("retag000002"), /renamed,Popular Computer - Lointain \(Robotaki Remix\),the name before the retag/);
    assert.match(row("scrob000003"), /renamed,Max Essa - M\.O\.D\.F\.D\.M\.V\.,Last\.fm at play time ×2/);
    assert.match(row("promo000004"), /removed,,only YouTube's title/);
    assert.match(row("fixed000005"), /renamed,Satin Jackets - You Make Me Feel Good,placeholder-fixes\.csv/);
    assert.match(row("onesc000006"), /removed,,only Last\.fm at play time \(not enough to go on\),Someone - Next Song/);
    assert.match(readFileSync(join(dir, "summary.md"), "utf8"), /6 uploads: 4 named from their other logs, 2 left out/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("placeholders: tags match whatever the case and punctuation; uploads are read from ids and links", () => {
  const ph = require("../tools/history/placeholders.js");
  const p = ph.load();
  assert.ok(p.is("Unavailable", "Unavailable") && p.is("unavailable", "UNAVAILABLE") && p.is("Advert", "Advert;") && p.is("ADVERT", "advert"));
  assert.ok(!p.is("Unavailable", "Song") && !p.is("Foals", "My Number") && !p.is("", ""));
  assert.equal(ph.uploadOf("https://youtu.be/7aNium-m3l0"), "17aNium-m3l0");
  assert.equal(ph.uploadOf("https://www.youtube.com/watch?v=7aNium-m3l0&t=3"), "17aNium-m3l0");
  assert.equal(ph.uploadOf("https://api.soundcloud.com/tracks/303999483"), "2303999483");
  assert.equal(ph.uploadOf("2303999483"), "2303999483");
});

test("placeholders, published: named uploads get their real tags, the rest leave the room's tags with the fake songs, and undo-tags puts them back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  const fb = require("../tools/history/firebase.js");
  const realClient = fb.client;
  try {
    const T = 1600000000000;
    const fakeKey = tags.hash(tags.keysOf(tags.parse("unavailable", "Unavailable")).track);
    const fakeWork = tags.hash(tags.keysOf(tags.parse("unavailable", "Unavailable")).song);
    const room = {
      globalTracks: {
        "1stay0000001": { artist: "unavailable", title: "Unavailable", type: 1, song: "tFAKE", first_play_date: T, first_play_dj: "eve" },
        "1gone0000002": { artist: "unavailable", title: "Unavailable", type: 1, song: "tFAKE", first_play_date: T + 1000, first_play_dj: "eve" }
      },
      songHistory: { h1: { artist: "unavailable", title: "Unavailable", type: 1, cid: "stay0000001", when: T, dj: "eve" },
        h2: { artist: "unavailable", title: "Unavailable", type: 1, cid: "gone0000002", when: T + 1000, dj: "eve" } },
      playlists: { eve: { p: { name: "x", list: { a: { name: "MNDR - Stay", type: 1, cid: "stay0000001" } } } } }
    };
    writeFileSync(join(dir, "fb.json"), JSON.stringify(room));
    run("import-firebase", join(dir, "fb.json"));
    run("reconcile");
    const root = { globalTracks: JSON.parse(JSON.stringify(room.globalTracks)),
      globalSongs: { tFAKE: { artist: "unavailable", title: "Unavailable", plays: 205, work: "sFAKE" } }, globalWorks: { sFAKE: { plays: 205 } },
      globalSongKeys: { [fakeKey]: "tFAKE" }, globalWorkKeys: { [fakeWork]: "sFAKE" } };
    const at = (p) => p.split("/").filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), root);
    const put = (p, v) => {
      const ks = p.split("/").filter(Boolean);
      let o = root;
      ks.slice(0, -1).forEach((k) => { o = o[k] = o[k] && typeof o[k] === "object" ? o[k] : {}; });
      if (v === null) delete o[ks[ks.length - 1]];
      else o[ks[ks.length - 1]] = JSON.parse(JSON.stringify(v, (k, x) => (x && x[".sv"] ? Date.now() : x)));
    };
    fb.client = () => ({
      get: async (p) => JSON.parse(JSON.stringify(at(p) ?? null)),
      getPaged: async (p, size, onPage) => onPage(JSON.parse(JSON.stringify(at(p) || {}))),
      update: async (u) => { Object.entries(u).forEach(([p, v]) => put(p, v)); },
      uid: async () => "bot"
    });
    const store = require("../tools/history/store.js");
    const { publish, undoTags } = require("../tools/history/publish.js");
    const db = store.open(dir);
    const counts = await publish(db, {}, { dir, write: true }, () => {});
    db.close();
    assert.equal(root.globalTracks["1stay0000001"].artist, "MNDR", "named: its real tags, without --retag");
    assert.equal(root.globalTracks["1stay0000001"].title, "Stay");
    assert.notEqual(root.globalTracks["1stay0000001"].song, "tFAKE");
    assert.equal(root.globalTracks["1gone0000002"], undefined, "no name anywhere: out of the room's tags");
    assert.equal(root.globalSongs.tFAKE, undefined, "the fake song goes");
    assert.equal(root.globalWorks.sFAKE, undefined);
    assert.equal(root.globalSongKeys[fakeKey], undefined);
    assert.equal(counts.placeholdersNamed, 1);
    assert.equal(counts.placeholdersRemoved, 1);
    await undoTags({}, { write: true }, () => {});
    assert.equal(root.globalTracks["1stay0000001"].artist, "unavailable", "undo puts the old tags back...");
    assert.equal(root.globalTracks["1gone0000002"].first_play_dj, "eve", "...and a removed upload back whole");
  } finally {
    fb.client = realClient;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("placeholders named through their links: ADAM's plays and the scrobbles sent then, the upload's own page, and a gone video's archived page", async () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    const q = (...v) => v.map((x) => JSON.stringify(String(x))).join(",");
    // ADAM's form, "unavailable" and no title, on a SoundCloud upload that's gone; the scrobbles sent as ADAM played it name it
    writeFileSync(join(dir, "trax.csv"), [q("id", "artist_id", "artist name", "name", "first_play_dj", "first DJ name", "first_play_date", "last_play_dj", "last DJ name", "last_play_date"),
      q(7, 1, "unavailable", "", 1, "chris", "2018-03-01 20:00:00", 1, "chris", "2018-03-08 20:00:00")].join("\n") + "\n");
    writeFileSync(join(dir, "trax_raw.csv"), [q("id", "track_id", "link", "source_id"), q(7, 7, "283002195", 0)].join("\n") + "\n");
    writeFileSync(join(dir, "playz.csv"), [q("id", "track_id", "dj_id", "played_at", "artist", "track", "DJ"),
      q(1, 7, 1, "2018-03-01 20:00:00", "unavailable", "", "chris"), q(2, 7, 1, "2018-03-08 20:00:00", "unavailable", "", "chris")].join("\n") + "\n");
    const uts = (d) => Date.parse(d.replace(" ", "T") + "Z") / 1000;
    writeFileSync(join(dir, "scrobbles.csv"), "artist,track,uts\n" + ["Rabo & Snob,So Hard To Reach," + (uts("2018-03-01 20:00:00") + 40), "Rabo & Snob,So Hard To Reach," + (uts("2018-03-08 20:00:00") + 25)].join("\n"));
    // the room's placeholders: one still on YouTube, one on SoundCloud, one with only its channel name, one gone
    const U = { artist: "Unavailable", title: "Unavailable", type: 1 };
    writeFileSync(join(dir, "fb.json"), JSON.stringify({ globalTracks: {
      "1live0000001": { ...U }, "2555000002": { ...U, type: 2 }, "1chan0000003": { ...U }, "1gone0000004": { ...U }
    } }));
    run("import-adam", join(dir, "trax.csv"), join(dir, "trax_raw.csv"), join(dir, "playz.csv"));
    run("import-lastfm", join(dir, "scrobbles.csv"), "--user", "room");
    run("import-firebase", join(dir, "fb.json"));
    const store = require("../tools/history/store.js");
    const verify = require("../tools/history/verify.js");
    const db = store.open(dir);
    const look = db.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES (?, ?, ?, 1)");
    look.run("yt", "live0000001", JSON.stringify({ title: "Hercules & Love Affair - Blind! (Official Video)", channel: "damianfs1" }));
    look.run("sc", "555000002", JSON.stringify({ title: "Dream Reader", user: "FRANKIIE", genre: null }));
    look.run("yt", "chan0000003", JSON.stringify({ title: "best song ever", channel: "smashin1992" }));
    look.run("yt", "gone0000004", JSON.stringify({ dead: true }));
    look.run("sc", "283002195", JSON.stringify({ dead: true }));
    look.run("wb", "1gone0000004", JSON.stringify({ title: "Hit The Heartbrakes", channel: "Black Kids - Topic", at: 20130624 }));
    verify.toObservations(db);
    db.close();
    run("reconcile", "--adam-tz", "0");
    run("report");
    const audit = readFileSync(join(dir, "placeholder_uploads.csv"), "utf8");
    const row = (id) => audit.split("\n").find((l) => l.includes(id)) || "";
    assert.match(row("283002195"), /renamed,Rabo & Snob - So Hard To Reach,Last\.fm at play time ×2/, "ADAM's 'unavailable' is a placeholder; its plays, through TRAX RAW's link, line up with the scrobbles");
    assert.match(row("live0000001"), /renamed,Hercules & Love Affair - Blind!,YouTube's title/, "named from its own YouTube title, upload junk gone");
    assert.match(row("555000002"), /renamed,FRANKIIE - Dream Reader,SoundCloud's title/, "a bare SoundCloud title is the uploader's");
    assert.match(row("chan0000003"), /removed,,only YouTube's title \(not enough to go on\),smashin1992 - best song ever/, "a YouTube channel never names the artist");
    assert.match(row("gone0000004"), /renamed,Black Kids - Hit The Heartbrakes,its YouTube page in the Wayback Machine/, "a gone video, from its archived page");
    assert.match(run("lookup", "Rabo & Snob - So Hard To Reach"), /2 plays/, "ADAM's two plays moved to the real song");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("archived YouTube pages: the title and channel from any layout, nothing from an 'unavailable' page; looked up only for gone placeholder videos", async () => {
  const verify = require("../tools/history/verify.js");
  assert.deepEqual(verify.parseYoutubePage('<title>Alexander Holland - City Full of Lights (Gigamesh Remix) - YouTube</title><meta name="title" content="Alexander Holland - City Full of Lights (Gigamesh Remix)"><span itemprop="author" itemscope itemtype="http://schema.org/Person"><link itemprop="url" href="x"><link itemprop="name" content="GigameshMusic"></span>'),
    { title: "Alexander Holland - City Full of Lights (Gigamesh Remix)", channel: "GigameshMusic" });
  assert.deepEqual(verify.parseYoutubePage('<meta property="og:title" content="Tom &amp; Jerry"> "ownerChannelName":"Black Kids \\u0026 Co - Topic"'), { title: "Tom & Jerry", channel: "Black Kids & Co - Topic" });
  assert.equal(verify.parseYoutubePage("<title>YouTube</title>"), null);
  assert.equal(verify.parseYoutubePage('<meta property="og:title" content="Video unavailable">'), null);

  const dir = mkdtempSync(join(tmpdir(), "wb-"));
  const store = require("../tools/history/store.js");
  const fb = require("../tools/history/firebase.js");
  const realFetch = globalThis.fetch, realSleep = fb.sleep;
  fb.sleep = async () => {};
  const db = store.open(dir);
  try {
    const add = db.prepare("INSERT INTO obs (source, ref, artist, title, type, cid, role, weight) VALUES ('fb:globalTracks', ?, ?, ?, 1, ?, 'tag', 4)");
    add.run("1gone0000004", "Unavailable", "Unavailable", "gone0000004");
    add.run("1live0000001", "Unavailable", "Unavailable", "live0000001");
    add.run("1fine0000009", "Foals", "My Number", "fine0000009");
    const look = db.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES ('yt', ?, ?, 1)");
    look.run("gone0000004", JSON.stringify({ dead: true }));
    look.run("live0000001", JSON.stringify({ title: "x - y", channel: "c" }));
    look.run("fine0000009", JSON.stringify({ dead: true }));
    const asked = [];
    globalThis.fetch = async (url) => {
      asked.push(String(url));
      if (/cdx/.test(url)) return new Response(JSON.stringify([["timestamp", "original"], ["20130624111658", "http://www.youtube.com/watch?v=gone0000004"], ["20250815103708", "https://www.youtube.com/watch?v=gone0000004"]]), { status: 200 });
      return new Response('<title>Hit The Heartbrakes - YouTube</title> "ownerChannelName":"Black Kids - Topic"', { status: 200 });
    };
    const got = await verify.archivePages(db, { dir }, () => {});
    assert.deepEqual(got, { checked: 1, found: 1 }, "only the gone video that carried a placeholder");
    assert.ok(asked.every((u) => u.includes("gone0000004")), "never a live video, or a gone one with a real name");
    assert.match(asked[1], /\/web\/20130624111658id_\/http:\/\/www\.youtube\.com\/watch\?v=gone0000004$/, "the earliest snapshot, as it was served");
    assert.deepEqual(JSON.parse(db.prepare("SELECT result FROM lookups WHERE kind = 'wb'").get().result), { at: 20130624, title: "Hit The Heartbrakes", channel: "Black Kids - Topic" });
    assert.ok(db.prepare("SELECT 1 FROM obs WHERE source = 'yt:archive' AND cid = 'gone0000004' AND artist = 'Black Kids'").get(), "an observation for the history");
    assert.deepEqual(await verify.archivePages(db, { dir }, () => {}), { checked: 0, found: 0 }, "asked once");
  } finally {
    globalThis.fetch = realFetch;
    fb.sleep = realSleep;
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("placeholders, published: an upload an earlier publish took out comes back under its real name, its old entry kept, and undo takes it out again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  const fb = require("../tools/history/firebase.js");
  const realClient = fb.client;
  try {
    const T = 1600000000000;
    // the room's logs still have it as a placeholder; the room's tags don't have it any more
    writeFileSync(join(dir, "fb.json"), JSON.stringify({ songHistory: { h1: { artist: "Unavailable", title: "Unavailable", type: 1, cid: "back0000001", when: T, dj: "eve" } } }));
    run("import-firebase", join(dir, "fb.json"));
    const store = require("../tools/history/store.js");
    const verify = require("../tools/history/verify.js");
    let db = store.open(dir);
    db.prepare("INSERT INTO lookups (kind, query, result, fetched_at) VALUES ('yt', 'back0000001', ?, 1)").run(JSON.stringify({ title: "Popular Computer - Lointain (Robotaki Remix)", channel: "Popular Computer" }));
    verify.toObservations(db);
    db.close();
    run("reconcile");
    const old = { artist: "Unavailable", title: "Unavailable", type: 1, first_play_date: T, first_play_dj: "eve" };
    const root = { globalTracks: {}, historyArchive: { tagBackupRuns: { 1700000000000: { at: 1 } }, tagBackups: { 1700000000000: { "1back0000001": { removed: true, entry: old, a: "Unavailable", t: "Unavailable", na: null, nt: null } } } } };
    const at = (p) => p.split("/").filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), root);
    const put = (p, v) => {
      const ks = p.split("/").filter(Boolean);
      let o = root;
      ks.slice(0, -1).forEach((k) => { o = o[k] = o[k] && typeof o[k] === "object" ? o[k] : {}; });
      if (v === null) delete o[ks[ks.length - 1]];
      else o[ks[ks.length - 1]] = JSON.parse(JSON.stringify(v, (k, x) => (x && x[".sv"] ? Date.now() : x)));
    };
    fb.client = () => ({
      get: async (p) => JSON.parse(JSON.stringify(at(p) ?? null)),
      getPaged: async (p, size, onPage) => onPage(JSON.parse(JSON.stringify(at(p) || {}))),
      update: async (u) => { Object.entries(u).forEach(([p, v]) => put(p, v)); },
      uid: async () => "bot"
    });
    const { publish, undoTags } = require("../tools/history/publish.js");
    db = store.open(dir);
    const counts = await publish(db, {}, { dir, write: true }, () => {});
    db.close();
    const back = root.globalTracks["1back0000001"];
    assert.deepEqual([back.artist, back.title, back.type, back.first_play_dj], ["Popular Computer", "Lointain (Robotaki Remix)", 1, "eve"], "back under its name, with its old entry's dates and DJs");
    assert.ok(back.song, "linked to its song");
    assert.equal(counts.placeholdersBack, 1);
    const latest = Object.keys(root.historyArchive.tagBackupRuns).sort().pop();
    await undoTags({}, { write: true, run: latest }, () => {});
    assert.equal(root.globalTracks["1back0000001"], undefined, "undoing this publish takes it out again");
  } finally {
    fb.client = realClient;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the room's tags as they are now: an upload taken out of globalTracks loses its old tags (not its plays), and its placeholder comes back named through the proper path", () => {
  const store = require("../tools/history/store.js");
  const sources = require("../tools/history/sources.js");
  const dir = mkdtempSync(join(tmpdir(), "prune-"));
  const db = store.open(dir);
  try {
    const w = store.obsWriter(db);
    for (let i = 0; i < 20; i++) w.add({ source: "fb:globalTracks", ref: "1keep00000" + String(i).padStart(2, "0"), artist: "A", title: "T" + i, type: 1, cid: "keep00000" + String(i).padStart(2, "0") });
    w.add({ source: "fb:globalTracks", ref: "1gone0000001", artist: "Unavailable", title: "Unavailable", type: 1, cid: "gone0000001" });
    w.add({ source: "fb:globalTracks", ref: "1gone0000001:first", artist: "Unavailable", title: "Unavailable", type: 1, cid: "gone0000001", role: "first", at: 1600000000000, dj: "eve" });
    const now = {};
    for (let i = 0; i < 20; i++) now["1keep00000" + String(i).padStart(2, "0")] = {};
    assert.equal(sources.pruneGone(db, "fb:globalTracks", {}), 0, "an empty read lets nothing go");
    assert.equal(sources.pruneGone(db, "fb:globalTracks", { "1keep0000000": {} }), 0, "nor a read much smaller than what the history has");
    assert.equal(sources.pruneGone(db, "fb:globalTracks", now), 1, "the gone upload's tag goes");
    assert.ok(db.prepare("SELECT 1 FROM obs WHERE ref = '1gone0000001:first'").get(), "its first play stays");
    assert.equal(db.prepare("SELECT count(*) n FROM obs WHERE source = 'fb:globalTracks' AND role = 'tag'").get().n, 20);
    const ph = require("../tools/history/placeholders.js").load();
    assert.ok(ph.is("video inavailable", "Video Unavailable") && ph.is("unavailable", "Unavvailable") && ph.is("unavailable @chris", "Don't Work"), "the room's misspelled placeholders");
    assert.ok(!ph.is("unavailable", "Airline Boarding Methods"), "a real video tagged with 'unavailable' as its artist isn't one");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Discord play log: read a message at a time, tests and chat skipped, each play's DJ, used only between ADAM's end and the play log's start", async () => {
  const discord = require("../tools/history/discord.js");
  const dir = mkdtempSync(join(tmpdir(), "discord-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  try {
    const bot = { id: "1", name: "eve", isBot: true };
    const emb = (title, by, url, dj) => [{ title, url, description: "by " + by, footer: { text: dj + " is DJing" } }];
    const msg = (id, at, content, embeds, author = bot) => ({ id, type: "Default", timestamp: at, content, author, embeds });
    const messages = [
      msg("1", "2018-01-12T14:50:28.294-06:00", "chris sucks and also CJ- started playing Run Alone by 360. https://i.ytimg.com/vi/CIDO36isBUc/hqdefault.jpg", [{ url: "x" }]),
      msg("2", "2018-01-12T15:00:00-06:00", "ban citizensips {not json} \"quoted\" ]", [], { id: "9", name: "mxew", isBot: false }),
      msg("3", "2022-03-01T20:00:00-06:00", "", emb("My Number", "FOALS", "https://youtube.com/watch?v=aaaaaaaaaaa", "Chris")),             // ADAM has it
      msg("4", "2024-05-01T20:00:00-05:00", "...", emb("My Number", "FOALS", "https://www.youtube.com/watch?v=aaaaaaaaaaa", "scytheria")), // the gap
      msg("5", "2024-05-01T20:05:00-05:00", "", emb("Hit The Heartbrakes", "Black Kids", "http://soundcloud.com/black-kids/hit", "jarvis")),
      msg("6", "2026-11-05T20:00:00-06:00", "", emb("My Number", "FOALS", "https://youtube.com/watch?v=aaaaaaaaaaa", "Chris"))              // the play log has it
    ];
    const json = join(dir, "export.json");
    writeFileSync(json, JSON.stringify({ guild: { id: "g", name: "Indie Discotheque" }, channel: { name: "last-played" }, messages }, null, 2));
    const seen = [];
    assert.equal(await discord.eachMessage(json, (m) => { seen.push(m.id); }, 7), 6, "read in 7-byte pieces, strings with braces and brackets in them");
    assert.deepEqual(seen, ["1", "2", "3", "4", "5", "6"]);
    assert.deepEqual(messages.map((m) => discord.playOf(m) && discord.playOf(m).dj), [null, null, "Chris", "scytheria", "jarvis", "Chris"], "the January 2018 tests and people's messages aren't plays");
    assert.deepEqual(discord.uploadOfLink("https://www.youtube.com/watch?v=aaaaaaaaaaa"), { type: 1, cid: "aaaaaaaaaaa" });

    const q = (...v) => v.map((x) => JSON.stringify(String(x))).join(",");
    writeFileSync(join(dir, "trax.csv"), [q("id", "artist_id", "artist name", "name", "first_play_dj", "first DJ name", "first_play_date", "last_play_dj", "last DJ name", "last_play_date"), q(1, 1, "FOALS", "My number", 1, "Chris", "2022-03-02 02:00:00", 1, "Chris", "2022-03-02 02:00:00")].join("\n") + "\n");
    writeFileSync(join(dir, "trax_raw.csv"), [q("id", "track_id", "link", "source_id"), q(1, 1, "aaaaaaaaaaa", 1)].join("\n") + "\n");
    writeFileSync(join(dir, "playz.csv"), [q("id", "track_id", "dj_id", "played_at", "artist", "track", "DJ"), q(1, 1, 1, "2022-03-02 02:00:00", "FOALS", "My number", "Chris"), q(2, 1, 1, "2022-11-10 23:00:00", "FOALS", "My number", "Chris")].join("\n") + "\n");
    writeFileSync(join(dir, "room.json"), JSON.stringify({ globalTracks: { "1aaaaaaaaaaa": { artist: "Foals", title: "My Number", type: 1 } },
      playLog: { p1: { a: "Foals", t: "My Number", k: "1aaaaaaaaaaa", w: Date.parse("2026-11-05T20:00:30-06:00"), dj: "Chris", djid: "u1", p: 200 } } }));
    run("import-adam", join(dir, "trax.csv"), join(dir, "trax_raw.csv"), join(dir, "playz.csv"));
    run("import-firebase", join(dir, "room.json"));
    // Last.fm: one scrobble of a Discord play, one doubled 40 minutes on while the Discord bot ran, one while it was down
    const uts = (iso) => Date.parse(iso) / 1000;
    writeFileSync(join(dir, "scrobbles.csv"), "artist,track,uts\n" + [
      "Foals,My Number," + uts("2024-05-02T01:00:30Z"), "Foals,My Number," + uts("2024-05-02T01:40:00Z"), "Foals,My Number," + uts("2024-08-01T12:00:00Z")].join("\n"));
    run("import-lastfm", join(dir, "scrobbles.csv"), "--user", "room");
    const out = run("import-discord", json, "--all");
    assert.match(out, /6 messages, 4 plays by 3 DJs \(2022-03-02 to 2026-11-06\); 4 kept/);
    const joined = run("reconcile", "--adam-tz", "0");
    assert.match(joined, /Discord play log: 2 plays used, 2 left to ADAM's log and the bot's play log/);
    assert.match(joined, /1 plays no play log has, at times one was running, left out: 0 first\/last plays, 1 scrobbles, 0 others/);
    const store = require("../tools/history/store.js");
    const db = store.open(dir);
    const plays = db.prepare("SELECT t.artist || ' - ' || t.title s, p.dj, p.sources FROM plays p JOIN tracks t ON t.id = p.track_id ORDER BY p.at").all();
    db.close();
    assert.deepEqual(plays.map((p) => [p.s, p.dj]), [
      ["Foals - My Number", "Chris"], ["Foals - My Number", "Chris"],   // ADAM's two
      ["Foals - My Number", "scytheria"], ["Black Kids - Hit The Heartbrakes", "jarvis"], // the gap, from Discord (one scrobbled too)
      ["Foals - My Number", null],                                         // scrobbled while the Discord bot was down
      ["Foals - My Number", "Chris"]                                       // the play log's
    ], "each play once, named as the room writes it, with its DJ; a scrobble doubled while a log ran isn't a play");
    assert.ok(plays.some((p) => p.sources === "discord"), "the gap's plays come from Discord");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Discord plays kept in the room's database come back on a rebuild", async () => {
  const zlib = await import("zlib");
  const archive = require("../tools/history/archive.js");
  const discord = require("../tools/history/discord.js");
  const store = require("../tools/history/store.js");
  const dir = mkdtempSync(join(tmpdir(), "discord-archive-"));
  const db = store.open(dir);
  try {
    const csvText = "id,at,dj,artist,title,link\n7,2024-05-02T01:00:00.000Z,scytheria,Foals,My Number,https://youtube.com/watch?v=aaaaaaaaaaa\n";
    const gz = zlib.gzipSync(Buffer.from(csvText)).toString("base64");
    const remote = { "historyArchive/files": { "discord-plays_csv": { name: "discord-plays.csv", kind: "discord", chunks: 1, at: 5 } }, "historyArchive/chunks/discord-plays_csv/0": gz };
    const sources = require("../tools/history/sources.js");
    let kinds = [];
    const n = await archive.restoreFiles(db, { get: async (p) => remote[p] ?? null }, dir, (file, kind) => { kinds.push(kind); return kind === "discord" ? discord.importCsv(db, file) : null; }, () => {});
    assert.equal(n, 1);
    assert.deepEqual(kinds, ["discord"]);
    assert.ok(db.prepare("SELECT 1 FROM obs WHERE source = 'discord' AND dj = 'scytheria' AND cid = 'aaaaaaaaaaa'").get());
    assert.ok(typeof sources.pruneGone === "function");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ADAM's YouTube ids that lost a hyphen are repaired to the room's upload, or name none; a publish takes out the bare links an earlier one made for them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "broken-"));
  const run = (...args) => execFileSync(process.execPath, ["--no-warnings", "tools/history/cli.js", "--dir", dir, ...args], { cwd: ROOT, encoding: "utf8" });
  const fb = require("../tools/history/firebase.js");
  const realClient = fb.client;
  try {
    const sources = require("../tools/history/sources.js");
    assert.ok(sources.validUpload(1, "aaaaaaaaaaa") && sources.validUpload(2, "283002195"));
    assert.ok(!sources.validUpload(1, "Jm-9WefnhM") && !sources.validUpload(2, "abc"));
    assert.equal(sources.repairAdamId("Jm-9WefnhM", new Set(["1Jm--9WefnhM"])), "Jm--9WefnhM");
    assert.equal(sources.repairAdamId("Jm-9WefnhM", new Set()), null, "not one the room has: can't be told");
    assert.equal(sources.repairAdamId("a-b-cdefgh", new Set(["1a--b-cdefgh", "1a-b--cdefgh"])), null, "two that fit: can't be told");
    const q = (...v) => v.map((x) => JSON.stringify(String(x))).join(",");
    writeFileSync(join(dir, "trax.csv"), [q("id", "artist_id", "artist name", "name", "first_play_dj", "first DJ name", "first_play_date", "last_play_dj", "last DJ name", "last_play_date"),
      q(1, 1, "Foals", "My Number", 1, "Chris", "2018-03-01 20:00:00", 1, "Chris", "2018-03-01 20:00:00"),
      q(2, 2, "Kraftwerk", "Radioactivity", 1, "Chris", "2018-03-02 20:00:00", 1, "Chris", "2018-03-02 20:00:00")].join("\n") + "\n");
    writeFileSync(join(dir, "trax_raw.csv"), [q("id", "track_id", "link", "source_id"), q(1, 1, "Jm-9WefnhM", 1), q(2, 2, "X-F5b5IdqU", 1)].join("\n") + "\n");
    writeFileSync(join(dir, "playz.csv"), [q("id", "track_id", "dj_id", "played_at", "artist", "track", "DJ"),
      q(1, 1, 1, "2018-03-01 20:00:00", "Foals", "My Number", "Chris"), q(2, 2, 1, "2018-03-02 20:00:00", "Kraftwerk", "Radioactivity", "Chris")].join("\n") + "\n");
    run("import-adam", join(dir, "trax.csv"), join(dir, "trax_raw.csv"), join(dir, "playz.csv"));
    // the room has Kraftwerk's upload, with both hyphens
    writeFileSync(join(dir, "room.json"), JSON.stringify({ globalTracks: { "1X--F5b5IdqU": { artist: "Kraftwerk", title: "Radioactivity", type: 1 } } }));
    run("import-firebase", join(dir, "room.json"));
    const joined = run("reconcile", "--adam-tz", "0");
    assert.match(joined, /ADAM's YouTube ids that lost a hyphen: 1 of 2 matched to the room's upload/);
    const store = require("../tools/history/store.js");
    let db = store.open(dir);
    assert.equal(db.prepare("SELECT count(*) n FROM uploads WHERE cid IN ('Jm-9WefnhM', 'X-F5b5IdqU')").get().n, 0, "no upload under a broken id");
    assert.equal(db.prepare("SELECT count(*) n FROM plays WHERE cid = 'X--F5b5IdqU'").get().n, 1, "ADAM's play of the repaired one is the room's upload's");
    assert.equal(db.prepare("SELECT plays FROM tracks WHERE artist = 'Foals'").get().plays, 1, "the other's play joins by its tags");
    const root = { globalTracks: { "1Jm-9WefnhM": { song: "tOLD" }, "1X--F5b5IdqU": { artist: "Kraftwerk", title: "Radioactivity", type: 1 } } };
    fb.client = () => ({ get: async (p) => JSON.parse(JSON.stringify(p.split("/").filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), root) ?? null)),
      getPaged: async () => {}, update: async (u) => { Object.entries(u).forEach(([p, v]) => { const ks = p.split("/").filter(Boolean); let o = root; ks.slice(0, -1).forEach((k) => { o = o[k] = o[k] || {}; }); if (v === null) delete o[ks[ks.length - 1]]; else o[ks[ks.length - 1]] = v; }); }, uid: async () => "bot" });
    const { publish } = require("../tools/history/publish.js");
    const counts = await publish(db, {}, { dir, write: true, force: true }, () => {});
    db.close();
    assert.equal(counts.brokenLinksRemoved, 1);
    assert.equal(root.globalTracks["1Jm-9WefnhM"], undefined, "the bare link under a broken id goes");
    assert.equal(root.globalTracks["1X--F5b5IdqU"].artist, "Kraftwerk", "the room's own upload stays");
  } finally {
    fb.client = realClient;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("how new members found the room: the Discover page they first landed on, by month, totals only", () => {
  const { foundViaReport, writeFoundVia } = require("../tools/history/library.js");
  const at = (y, m, d) => new Date(y, m - 1, d, 12).getTime();
  const report = foundViaReport({
    a: { joined: at(2026, 11, 2), foundVia: "discover/genres/nu-disco" },
    b: { joined: at(2026, 11, 5), foundVia: "discover/genres/nu-disco" },
    c: { joined: at(2026, 11, 6), foundVia: "discover/djs/moonboots" },
    d: { joined: at(2026, 11, 7) },                                   // joined without Discover
    e: { joined: at(2026, 10, 30), foundVia: "discover/charts/week/2026-W44" },
    f: { joined: at(2026, 11, 8), foundVia: "discover", hostbot: true } // the bot isn't a member
  }, { "nu-disco": { name: "Nu-Disco" } });
  assert.deepEqual(report.months.map((m) => [m.month, m.joined, m.viaDiscover]), [["2026-11", 4, 3], ["2026-10", 1, 1]]);
  assert.deepEqual(report.months[0].pages, [["Genre: Nu-Disco", 2], ["DJ page", 1]], "DJ pages are counted together: no names");
  const dir = mkdtempSync(join(tmpdir(), "history-"));
  try {
    writeFileSync(join(dir, "summary.md"), "# Play history\n\n| | |\n|---|---|\n\n## sources\nrows\n");
    writeFoundVia(dir, report);
    writeFoundVia(dir, report); // runs again: one table, not two
    const summary = readFileSync(join(dir, "summary.md"), "utf8");
    assert.equal(summary.split("## how new members found the room").length, 2);
    assert.ok(summary.indexOf("## how new members") < summary.indexOf("## sources"), "before the details, so a public repository shows it");
    assert.match(summary, /\| 2026-11 \| 4 \| 3 \| Genre: Nu-Disco \(2\), DJ page \(1\) \|/);
    assert.match(readFileSync(join(dir, "found_via.csv"), "utf8"), /2026-11,Genre: Nu-Disco,2/);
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

test("Last.fm at a past year's end: read from its pages as the Wayback Machine saved them, else estimated (ranked by, never shown); kept, and never asked again", async () => {
  const past = require("../tools/history/lfm-past.js");
  const store = require("../tools/history/store.js");
  // the pages, as Last.fm wrote them: 2015 on, 2020 on, and before
  assert.equal(past.listenersIn('<h4 class="header-metadata-title">Listeners</h4>\n<p class="header-metadata-display"><abbr class="intabbr js-abbreviated-counter" title="123,456">123K</abbr></p>'), 123456);
  assert.equal(past.listenersIn('<h4 class="header-metadata-tnew-title">Listeners</h4><div class="header-metadata-tnew-display"><p><abbr class="intabbr js-abbreviated-counter" title="1,234,567">1.2M</abbr></p></div>'), 1234567);
  assert.equal(past.listenersIn('<li class="listeners"><b>45,678</b> listeners</li>'), 45678);
  assert.equal(past.listenersIn("<h4>Listeners</h4><p>2.5M</p>"), 2500000);
  assert.equal(past.listenersIn("no such track"), null);
  assert.equal(past.pageUrl("Cut Copy", "Lights & Music"), "www.last.fm/music/Cut+Copy/_/Lights+%26+Music");
  const D = 86400000, at = Date.UTC(2017, 0, 1);
  assert.equal(past.atMoment([{ ms: at - 10 * D, n: 1000 }, { ms: at + 10 * D, n: 2000 }], at), 1500, "the copies either side, in proportion");
  assert.equal(past.atMoment([{ ms: at - 30 * D, n: 900 }], at), 900, "one copy alone, close enough");
  assert.equal(past.atMoment([{ ms: at - 400 * D, n: 900 }], at), null, "too far off");
  assert.equal(past.lifeShare(2012, 2016, 2026), 5 / 15);

  const dir = mkdtempSync(join(tmpdir(), "lfmpast-"));
  const db = store.open(dir);
  try {
    // six songs: four with pages saved around Dec 31 2016 (their numbers then a fifth of today's), one with
    // none, and one already kept (the bot's, or an earlier run's)
    const list = [1, 2, 3, 4, 5, 6].map((i) => ({ s: "s" + i, a: "Band " + i, t: "Song " + i, lead: "Band " + i, base: "Song " + i, y0: 2014 }));
    const today = (c) => ({ s1: 10000, s2: 20000, s3: 30000, s4: 40000, s5: 50000, s6: 60000 })[c.s];
    const page = (n) => '<h4 class="header-metadata-title">Listeners</h4><abbr class="intabbr js-abbreviated-counter" title="' + n.toLocaleString("en-US") + '">x</abbr>';
    const asked = [];
    const fetchStub = async (url) => {
      asked.push(url);
      const u = new URL(url);
      if (u.pathname === "/cdx/search/cdx") {
        const i = Number(/Band\+(\d)/.exec(u.searchParams.get("url"))[1]);
        if (i === 5) return { ok: true, status: 200, text: async () => "" };
        return { ok: true, status: 200, text: async () => JSON.stringify([["timestamp", "original"], ["20161222000000", "https://www.last.fm/music/Band+" + i + "/_/Song+" + i], ["20170111000000", "https://www.last.fm/music/Band+" + i + "/_/Song+" + i]]) };
      }
      const i = Number(/Band\+(\d)/.exec(url)[1]), before = /2016122/.test(url);
      return { ok: true, status: 200, text: async () => page(i * (before ? 1900 : 2100)) };
    };
    const saved = { s6: { n: 7777, how: "dec31", at: 1, a: "Band 6", t: "Song 6" } };
    const sent = [];
    const client = { get: async (p) => (p === "countdownLfm/2016" ? saved : null), update: async (u) => sent.push(u) };
    const logs = [];
    const fn = await past.yearEnd(db, { year: 2016, at, list, now: today, client, fetch: fetchStub, wait: async () => {}, log: (m) => logs.push(m) });
    assert.equal(fn(list[0]), 2000, "between the copies either side");
    assert.equal(fn(list[3]), 8000);
    assert.equal(fn(list[5]), 7777, "kept: never asked again");
    assert.ok(!asked.some((u) => /Band\+6/.test(u)));
    // no page: today's 50,000 scaled back by its life then (3 of 13 years), corrected by the archived songs' (x0.87)
    const est = fn(list[4]);
    assert.ok(est > 9000 && est < 11000, "estimated near a fifth of today's, as the archived ones were: " + est);
    assert.equal(fn.shown(list[0]), true);
    assert.equal(fn.shown(list[4]), false, "an estimate ranks, but no number is shown");
    assert.deepEqual(Object.keys(sent[0]).sort(), ["countdownLfm/2016/s1", "countdownLfm/2016/s2", "countdownLfm/2016/s3", "countdownLfm/2016/s4", "countdownLfm/2016/s5"]);
    assert.equal(sent[0]["countdownLfm/2016/s1"].how, "archived");
    assert.equal(sent[0]["countdownLfm/2016/s5"].how, "estimated");
    assert.ok(/4 from saved pages, 1 estimated, 1 kept/.test(logs[0]), logs[0]);
    // the same pages again (another year): from the history's lookups, not asked again
    const n = asked.length;
    await past.yearEnd(db, { year: 2016, at, list: list.slice(0, 2), now: today, fetch: fetchStub, wait: async () => {}, log: () => {} });
    assert.equal(asked.length, n, "kept in the history's lookups");
    // the run's limit: what's left isn't saved, so the next run asks for it
    const sent2 = [];
    const fresh = [7, 8].map((i) => ({ s: "n" + i, a: "Band " + i, t: "Song " + i, lead: "Band " + i, base: "Song " + i, y0: 2014 }));
    await past.yearEnd(db, { year: 2018, at: Date.UTC(2019, 0, 1), list: fresh, now: () => 1000, client: { get: async () => null, update: async (u) => sent2.push(u) },
      state: { max: 0 }, fetch: fetchStub, wait: async () => {}, log: () => {} });
    assert.equal(sent2.length, 0, "nothing saved when nothing could be looked up");
    // and its time limit: archive.org can be slow, and the run must still finish (and publish) in time
    const sent3 = [], before = asked.length;
    await past.yearEnd(db, { year: 2019, at: Date.UTC(2020, 0, 1), list: fresh, now: () => 1000, client: { get: async () => null, update: async (u) => sent3.push(u) },
      state: { maxMs: -1 }, fetch: fetchStub, wait: async () => {}, log: () => {} });
    assert.equal(asked.length, before, "past the run's minutes: nothing more asked");
    assert.equal(sent3.length, 0);
    // archive.org refusing the run (it blocks an address that asks too fast): DOWN_AFTER in a row with no answer, and it's left alone
    const many = Array.from({ length: 20 }, (_, i) => ({ s: "r" + i, a: "Gone " + i, t: "Song " + i, y0: 2014 }));
    let tries = 0;
    const logs4 = [], state = {};
    await past.yearEnd(db, { year: 2020, at: Date.UTC(2021, 0, 1), list: many, now: () => 1000, client: { get: async () => null, update: async () => {} }, state,
      fetch: async () => { tries++; throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } }); }, wait: async () => {}, log: (m) => logs4.push(m) });
    assert.equal(tries, past.DOWN_AFTER, "stopped after " + past.DOWN_AFTER + " requests in a row went unanswered");
    assert.ok(state.down && /archive\.org stopped answering \(ECONNRESET\)/.test(logs4[0]), logs4[0]);
    assert.match(logs4[0], /2 looked up: .* 2 not answered/, "the first song three tries, the second two");
    // why the others had no number: none saved, none near
    assert.match(logs[0], /5 looked up: 1 with no saved page, 0 none near the year.s end, 0 unreadable, 0 not answered/, logs[0]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("wayback-lfm: the backfilled years' songs looked up from another computer; only what's found is saved, an estimate looked up again, a live year left alone", async () => {
  const wayback = require("../tools/history/wayback-lfm.js");
  const store = require("../tools/history/store.js");
  const dir = mkdtempSync(join(tmpdir(), "wayback-"));
  const db = store.open(dir);
  try {
    assert.deepEqual(wayback.candidateOf({ s: "k", a: "Phoenix", t: "Lisztomania (Alex Metric Remix)" }).lead, "Phoenix");
    const years = {
      2016: { about: { backfilled: true }, 1: { s: "s1", a: "Band 1", t: "Song 1" }, 2: { s: "s2", a: "Band 2", t: "Song 2" }, 3: { s: "s3", a: "Band 3", t: "Song 3" } },
      2024: { about: {}, 1: { s: "s9", a: "Band 9", t: "Song 9" } } // counted down live: the bot's own numbers
    };
    const saved = { "countdownLfm/2016": { s2: { n: 5, how: "estimated" }, s3: { n: 4321, how: "archived" } } };
    const sent = [];
    const client = {
      get: async (p, q) => (p === "countdown/years" && q ? { 2016: true, 2024: true } : p.startsWith("countdownLfm/") ? saved[p] || null
        : /^countdown\/years\/\d{4}\/about$/.test(p) ? years[p.split("/")[2]].about : years[p.split("/")[2]]),
      update: async (u) => sent.push(u)
    };
    const asked = [];
    const page = (n) => '<h4 class="header-metadata-title">Listeners</h4><abbr title="' + n.toLocaleString("en-US") + '">x</abbr>';
    const fetchStub = async (url) => {
      asked.push(url);
      const u = new URL(url);
      if (u.pathname === "/cdx/search/cdx") {
        const i = Number(/Band\+(\d)/.exec(u.searchParams.get("url"))[1]);
        if (i === 1) return { ok: true, status: 200, text: async () => "" }; // never saved
        return { ok: true, status: 200, text: async () => JSON.stringify([["timestamp", "original"], ["20161230000000", "https://www.last.fm/music/Band+" + i + "/_/Song+" + i]]) };
      }
      return { ok: true, status: 200, text: async () => page(2468) };
    };
    const logs = [];
    const dry = await wayback.gather(db, {}, { client, fetch: fetchStub, wait: async () => {} }, (m) => logs.push(m));
    assert.deepEqual(dry.years, [2016], "backfilled years only");
    assert.equal(sent.length, 0, "without --write nothing is saved");
    assert.equal(dry.found, 1);
    assert.ok(!asked.some((u) => /Band\+3|Band\+9/.test(u)), "a kept number isn't asked again, and a live year isn't looked up");
    const done = await wayback.gather(db, {}, { client, write: true, fetch: fetchStub, wait: async () => {} }, () => {});
    assert.equal(done.found, 1);
    assert.deepEqual(Object.keys(sent[0]), ["countdownLfm/2016/s2"], "the estimate replaced by what was found; nothing for a song with no page");
    assert.equal(sent[0]["countdownLfm/2016/s2"].n, 2468);
    assert.equal(sent[0]["countdownLfm/2016/s2"].how, "archived");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Last.fm refusing a method for good (Pro only) is asked once, kept from the cache and leaves the rest of the run alone", async () => {
  const lastfm = require("../tools/history/lastfm.js");
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    const method = new URL(url).searchParams.get("method");
    asked.push(method);
    if (method === "user.getrecenttracks") return new Response(JSON.stringify({ error: 33, message: "Pro Required" }));
    return new Response(JSON.stringify({ track: { listeners: "1234" } }));
  };
  try {
    for (let i = 0; i < 3; i++) {
      await assert.rejects(lastfm.lastfmCall({ method: "user.getrecenttracks", user: "room" }, "k"), (e) => lastfm.lastfmRefused(e) && e.code === 33);
    }
    assert.deepEqual(asked, ["user.getrecenttracks"], "asked once; the others failed at once");
    const j = await lastfm.lastfmCall({ method: "track.getInfo", artist: "Foals", track: "My Number" }, "k");
    assert.equal(j.track.listeners, "1234", "other methods still answer");
    assert.equal(lastfm.lastfmRefused(Object.assign(new Error("x"), { code: 6 })), false, "not found is an answer, not a refusal");
  } finally {
    globalThis.fetch = realFetch;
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
