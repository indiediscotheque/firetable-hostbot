// Discover's playable links (lib/discover-play.js): a pass reads nothing it
// read within the week. Against an in-memory database. No emulators needed:
//   cd test && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { fakeDb } from "./fake-db.mjs";

const require = createRequire(import.meta.url);
const dp = require("../lib/discover-play.js");

const DAY = 86400000;
const T0 = Date.UTC(2026, 10, 30, 12);

// ------------------------------------------------------------ helpers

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

// --------------------------------------------------------------- siblings
