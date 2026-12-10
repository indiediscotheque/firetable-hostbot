// Discover's playable links (lib/discover-play.js) and the room's other
// uploads of a song (lib/siblings.js), against an in-memory database. No
// emulators needed:
//   cd test && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { fakeDb } from "./fake-db.mjs";

const require = createRequire(import.meta.url);
const dp = require("../lib/discover-play.js");
const { createSiblings } = require("../lib/siblings.js");

const DAY = 86400000;
const T0 = Date.UTC(2026, 10, 30, 12);

// ------------------------------------------------------------ helpers

test("keys, records and rows", () => {
  assert.equal(dp.keyOf(1, "abcdefghijk"), "1abcdefghijk");
  assert.equal(dp.keyOf("2", 12345), "212345");
  assert.equal(dp.keyOf(1, "bad/id"), null);
  const r = { at: T0, p: 2, a: false, d: 215, lk: 0, to: "1zzzzzzzzzzz" };
  assert.deepEqual(dp.unpackRecord(dp.packRecord(r)), r);
  assert.equal(dp.unpackRecord("junk"), null);
  // anything published: rows with a cid and a title, however deep
  const rows = dp.rowsIn([{ rows: [{ type: 1, cid: "aaaaaaaaaaa", a: "A", t: "One" }, { type: 2, cid: "77", a: "B", t: "Two" }] },
    { tracks: [{ cid: "bbbbbbbbbbb", a: "C", t: "Three", rel: 1 }] }, null]);
  assert.deepEqual(rows.map((x) => [x.key, x.name]), [["1aaaaaaaaaaa", "A - One"], ["277", "B - Two"], ["1bbbbbbbbbbb", "C - Three"]]);
  assert.deepEqual(dp.indexSongs([[["A", "One", 1, "aaaaaaaaaaa", 9], ["", "Lone", 2, "5", 1], ["x"]]]).map((x) => x.key + "|" + x.name),
    ["1aaaaaaaaaaa|A - One", "25|Lone"]);
});

// --------------------------------------------------------------- passes

// The library: four songs in the song index, most played first
//   good: a YouTube Music audio track that plays          -> nothing
//   vid:  a music video that plays; YouTube Music has it   -> its audio track
//   gone: a deleted video; YouTube Music has nothing, but
//         the room played it on SoundCloud too             -> the SoundCloud copy
//   dead: deleted, no copy anywhere                         -> stays as it is
const SONGS = [
  ["Phoenix", "Lisztomania", 1, "good0000001", 50],
  ["Beach House", "Space Song", 1, "vid00000001", 40],
  ["MGMT", "Kids", 1, "gone0000001", 30],
  ["Grimes", "Oblivion", 1, "dead0000001", 20]
];
const library = (extra = {}) => fakeDb({
  discover: { lib: { meta: { songs: SONGS.length, songsHash: "h1" }, songs: { 0: SONGS } },
    chartIds: { week: { "2026-W48": true, "2026-W49": true } },
    charts: { week: { "2026-W49": { rows: [{ type: 1, cid: "chart000001", a: "Robyn", t: "Dancing On My Own" }] } } }, ...extra }
});
const videos = {
  good0000001: { problem: 0, audio: true, dur: 200 },
  vid00000001: { problem: 0, audio: false, dur: 260 },
  chart000001: { problem: 0, audio: true, dur: 180 },
  ytm00000001: { problem: 0, audio: true, dur: 210 }
};
function job(db, over = {}) {
  const calls = { verify: [], lookup: [], sc: [] };
  const deps = {
    db, now: () => over.now || T0, wait: async () => {},
    verify: async (ids) => { calls.verify.push(ids); return Object.fromEntries(ids.filter((id) => videos[id]).map((id) => [id, videos[id]])); },
    scStatus: async (cid) => { calls.sc.push(cid); return cid === "900" ? { id: 900, permalink_url: "https://soundcloud.com/gone/song", artwork_url: "https://i1.sndcdn.com/a.jpg", duration: 210000 } : null; },
    uploadsOf: async (u) => (u.cid === "gone0000001" ? [{ type: 2, cid: "900" }] : []),
    lookup: async (items) => {
      calls.lookup.push(items.map((it) => it.name + (it.audio ? "" : " (video)")));
      return { picks: items.map((it) => (it.audio && it.name === "Beach House - Space Song" ? [{ cid: "ytm00000001", audio: true }] : [])),
        looked: items.map(() => true), stats: { units: 1 } };
    },
    ...over.deps
  };
  return { job: dp.createDiscoverPlay(deps), calls };
}

test("Discover plays a song's YouTube Music audio track, else a working copy of a broken one, and leaves the rest", async () => {
  const db = library();
  const { job: j, calls } = job(db);
  const s = await j.pass();
  const play = db.get("discover/play");
  assert.deepEqual(Object.keys(play).sort(), ["1gone0000001", "1vid00000001"]);
  assert.deepEqual({ ...play["1vid00000001"], at: 0 }, { t: 1, c: "ytm00000001", k: "a", at: 0 });
  assert.equal(play["1gone0000001"].t, 2);
  assert.equal(play["1gone0000001"].c, "900");
  assert.equal(play["1gone0000001"].k, "s");
  assert.equal(play["1gone0000001"].u, "https://soundcloud.com/gone/song");
  // the dead one keeps its link, and is recorded as looked up
  assert.equal(play["1dead0000001"], undefined);
  const rec = dp.unpackRecord(db.get("discoverCache/play/1dead0000001"));
  assert.equal(rec.p, 2);
  assert.equal(rec.lk, T0);
  assert.equal(s.checked, 5);
  assert.equal(s.toAudio, 1);
  assert.equal(s.toSoundcloud, 1);
  assert.equal(s.stillBroken, 1);
  // the chart's song, a working audio track, is checked first; nothing to do for it
  assert.equal(calls.verify[0][0], "chart000001");
  // one YouTube call for every upload; audio lookups for the three that need them, a video lookup for the dead one
  assert.deepEqual(calls.lookup, [["Beach House - Space Song", "MGMT - Kids", "Grimes - Oblivion"], ["Grimes - Oblivion (video)"]]);
  assert.match(dp.summary(s), /2 now play another copy \(1 YouTube Music, 1 SoundCloud/);
});

test("the countdown's lists come first: each year's songs, by rank, its bonus songs too, get their audio track or a working copy", async () => {
  // 2025's number one is a music video YouTube Music has as an audio track; 2024's is the library's broken MGMT upload
  // (the room's SoundCloud copy plays); its bonus song is fine. Every year is a page of Discover's all year
  const db = fakeDb({
    discover: { lib: { meta: { songs: SONGS.length, songsHash: "h1" }, songs: { 0: SONGS } } },
    countdown: { info: { key: "2026", status: "planned" }, years: {
      2024: { 1: { rank: 1, a: "MGMT", t: "Kids", type: 1, cid: "gone0000001" }, about: { backfilled: true } },
      2025: { 2: { rank: 2, a: "Phoenix", t: "Lisztomania", type: 1, cid: "good0000001" }, 1: { rank: 1, a: "Beach House", t: "Space Song", type: 1, cid: "vid00000001" },
        bonus: { 0: { rank: 3, a: "Robyn", t: "Dancing On My Own", type: 1, cid: "chart000001" } } },
      rehearsal: { 1: { rank: 1, a: "Not", t: "Real", type: 1, cid: "rehearse001" } }
    } }
  });
  const { job: j, calls } = job(db);
  await j.pass();
  // newest year first, by rank, then its bonus songs; then the earlier year; then the library
  assert.deepEqual(calls.verify[0].slice(0, 4), ["vid00000001", "good0000001", "chart000001", "gone0000001"]);
  assert.ok(!calls.verify.flat().includes("rehearse001"), "a rehearsal's songs aren't a list anyone sees");
  const play = db.get("discover/play");
  assert.equal(play["1vid00000001"].c, "ytm00000001");
  assert.equal(play["1vid00000001"].k, "a");
  assert.equal(play["1gone0000001"].k, "s");
  assert.deepEqual(dp.countdownRows({ 2026: { 10: { cid: "b" }, 9: { cid: "a" }, about: {} }, x: {} }), [[{ cid: "a" }, { cid: "b" }, undefined]]);
});

test("the order, everywhere in Discover: a YouTube Music audio track, then SoundCloud in full, then a YouTube video", async () => {
  // working music videos: one the room also played as an audio track (and on SoundCloud), one it played on
  // SoundCloud, one with no other copy; a SoundCloud upload that plays (no audio track anywhere); a broken
  // video whose only SoundCloud copy is a Go+ preview (the artist's video then); a SoundCloud upload whose
  // old link was a video, now worse than the upload itself
  const songs = [["Air", "Sexy Boy", 1, "vidaudio001", 60], ["Daft Punk", "Digital Love", 1, "vidsc000001", 50], ["Justice", "D.A.N.C.E.", 1, "vidonly0001", 40],
    ["Lindstrom", "I Feel Space", 2, "555", 30], ["Royksopp", "Eple", 1, "brokenvid01", 20], ["Todd Terje", "Inspector Norse", 2, "556", 10]];
  const db = fakeDb({ discover: { lib: { meta: { songs: songs.length, songsHash: "h1" }, songs: { 0: songs } },
    play: { 2556: { t: 1, c: "oldvideo001", k: "v", at: 1 } } } });
  const yt = { vidaudio001: { problem: 0, audio: false, dur: 250 }, roomaudio01: { problem: 0, audio: true, dur: 240 }, roomvideo01: { problem: 0, audio: false, dur: 260 },
    vidsc000001: { problem: 0, audio: false, dur: 300 }, vidonly0001: { problem: 0, audio: false, dur: 280 }, artistvid01: { problem: 0, audio: false, dur: 270 }, oldvideo001: { problem: 0, audio: false, dur: 1 } };
  const full = (id) => ({ id, permalink_url: "https://soundcloud.com/x/" + id, duration: 200000, full_duration: 200000 });
  const sc = { 555: full(555), 556: full(556), 901: full(901), 902: full(902), 903: { ...full(903), policy: "SNIP", duration: 30000 } };
  const room = { vidaudio001: [{ type: 1, cid: "roomvideo01" }, { type: 1, cid: "roomaudio01" }, { type: 2, cid: "902" }], vidsc000001: [{ type: 2, cid: "901" }], brokenvid01: [{ type: 2, cid: "903" }] };
  const { job: j, calls } = job(db, { deps: {
    verify: async (ids) => Object.fromEntries(ids.filter((id) => yt[id]).map((id) => [id, yt[id]])),
    scStatus: async (cid) => sc[cid] || null,
    uploadsOf: async (u) => room[u.cid] || [],
    lookup: async (items) => {
      calls.lookup.push(items.map((it) => it.name + (it.audio ? "" : " (video)")));
      return { picks: items.map((it) => (!it.audio && it.name === "Royksopp - Eple" ? [{ cid: "artistvid01", audio: false }] : [])), looked: items.map(() => true), stats: {} };
    }
  } });
  const s = await j.pass();
  const play = db.get("discover/play") || {};
  const kind = (k) => (play[k] ? play[k].k + ":" + play[k].c : "itself");
  assert.equal(kind("1vidaudio001"), "a:roomaudio01", "another upload of the song that's its audio track beats SoundCloud");
  assert.equal(kind("1vidsc000001"), "s:901", "a working music video gives way to SoundCloud in full");
  assert.equal(kind("1vidonly0001"), "itself", "a working video with nothing better stays");
  assert.equal(kind("2555"), "itself", "a SoundCloud upload that plays stays, short of an audio track");
  assert.equal(kind("1brokenvid01"), "v:artistvid01", "a Go+ preview never plays: the artist's video does");
  assert.equal(kind("2556"), "itself", "a video published for a SoundCloud upload that plays is cleared");
  assert.deepEqual(calls.lookup, [["Air - Sexy Boy", "Daft Punk - Digital Love", "Justice - D.A.N.C.E.", "Lindstrom - I Feel Space", "Royksopp - Eple", "Todd Terje - Inspector Norse"],
    ["Royksopp - Eple (video)"]], "only a broken link looks for the artist's video");
  assert.equal(s.toAudio, 1);
  assert.equal(s.toSoundcloud, 1);
  assert.equal(s.toVideo, 1);
});

test("the next pass within a week reads nothing new and looks nothing up; a week later it checks again", async () => {
  const db = library();
  let now = T0;
  const { job: j, calls } = job(db, { deps: { now: () => now } });
  await j.pass();
  const verified = calls.verify.length, looked = calls.lookup.length, reads = db.reads.length;
  now = T0 + 2 * 3600 * 1000;
  const s = await j.pass();
  assert.equal(s.checked, 0);
  assert.equal(s.looked, 0);
  assert.equal(calls.verify.length, verified);
  assert.equal(calls.lookup.length, looked);
  // the song index is read again only when the library was republished
  assert.deepEqual(db.reads.slice(reads), ["discover/lib/meta"]);
  now = T0 + 8 * DAY;
  const later = await j.pass();
  assert.equal(later.checked, 5);
});

test("a broken link with no copy anywhere gets one when a copy turns up", async () => {
  const db = library();
  let now = T0;
  let found = false;
  const { job: j } = job(db, { deps: {
    now: () => now,
    lookup: async (items) => ({ picks: items.map((it) => (found && it.audio && it.name === "Grimes - Oblivion" ? [{ cid: "ytm00000001", audio: true }] : [])),
      looked: items.map(() => true), stats: {} })
  } });
  await j.pass();
  assert.equal(db.get("discover/play/1dead0000001"), null);
  found = true;
  now = T0 + 8 * DAY;
  await j.pass();
  assert.equal(db.get("discover/play/1dead0000001").c, "ytm00000001");
});

test("a song the search limits left for later waits, and nothing is saved for it", async () => {
  const db = library();
  const { job: j } = job(db, { deps: { lookup: async (items) => ({ picks: items.map(() => []), looked: items.map(() => false), stats: {} }) } });
  const s = await j.pass();
  assert.equal(s.waiting, 3);
  assert.equal(db.get("discover/play"), null);
  assert.equal(dp.unpackRecord(db.get("discoverCache/play/1vid00000001")).lk, 0);
});

test("a song whose own upload plays again loses its link; YouTube not answering checks nothing", async () => {
  const db = library({ play: { "1good0000001": { t: 1, c: "old00000001", k: "a", at: 1 } } });
  const { job: j } = job(db);
  const s = await j.pass();
  assert.equal(db.get("discover/play/1good0000001"), null);
  assert.equal(s.cleared, 1);
  const db2 = library();
  const { job: j2 } = job(db2, { deps: { verify: async () => { throw new Error("quota"); } } });
  const s2 = await j2.pass();
  assert.equal(s2.checked, 0);
  assert.match(s2.stopped, /YouTube didn't answer/);
  assert.equal(db2.get("discoverCache/play"), null);
});

test("a republished library clears links for uploads Discover no longer shows", async () => {
  const db = library({ play: { "1old00000001": { t: 1, c: "ytm00000001", k: "a", at: 1 } } });
  const { job: j } = job(db);
  await j.pass();
  assert.equal(db.get("discover/play/1old00000001"), null);
});

test("passes wait their turn and for the nightly swap run", async () => {
  const db = library();
  let busy = true, now = T0;
  const { job: j } = job(db, { deps: { busy: () => busy, now: () => now, minutes: 60 } });
  assert.equal(await j.tick(), null);
  busy = false;
  assert.ok(await j.tick());
  now += 30 * 60 * 1000;
  assert.equal(await j.tick(), null);
  now += 31 * 60 * 1000;
  assert.ok(await j.tick());
});

// --------------------------------------------------------------- siblings

test("siblings: the room's other uploads of a song, YouTube and SoundCloud", async () => {
  const db = fakeDb({ globalTracks: {
    "1aaaaaaaaaaa": { song: "s1", artist: "A", title: "One" },
    "1bbbbbbbbbbb": { song: "s1", artist: "A", title: "One (video)" },
    "2123": { song: "s1", artist: "A", title: "One" },
    "1ccccccccccc": { song: "s2", artist: "C", title: "Two" }
  } });
  const sib = createSiblings({ db });
  assert.deepEqual((await sib.all({ type: 1, cid: "aaaaaaaaaaa" })).map((u) => u.type + u.cid).sort(), ["1bbbbbbbbbbb", "2123"]);
  assert.deepEqual((await sib.youtube([{ type: 1, cid: "aaaaaaaaaaa" }])).map((u) => u.cid).sort(), ["aaaaaaaaaaa", "bbbbbbbbbbb"]);
  assert.deepEqual(await sib.all({ type: 1, cid: "zzzzzzzzzzz" }), []);
});
