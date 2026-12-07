// The swap search's last free looks (lib/swap-deep.js): the Song / Video
// toggle, Apple's albums, the artist's page and the albums' playlists, each
// only when the ones before found nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createDeepLook, sameTitle } = require("../lib/swap-deep.js");

function stats() {
  return { twinAsked: 0, appleSearched: 0, artistPages: 0, albumPages: 0, listSearched: 0, twinOff: "", artistOff: "", appleOff: "", listsOff: "" };
}

// A run's context: every row a source gives counts as a match (the matching
// itself is lib/swap-match.js's, tested on its own), tagged with its source.
function setup(deps, o = {}) {
  const st = stats();
  const asked = [];
  const ctx = {
    deps,
    stats: st,
    twinCap: o.twinCap || 600,
    paceGate: (name) => { asked.push("pace " + name); return Promise.resolve(); },
    matchesIn: (job, rows, src) => (rows || []).filter((r) => r.title === o.title || !o.title).map((r) => ({ cid: r.cid, src })),
    addPicks: (job, picks) => { job.picks = (job.picks || []).concat(picks); },
    slackFor: () => 20,
    readLists: (job, pls, src) => Promise.all(pls.map((pl) => deps.playlist(pl.id))).then((rs) => {
      rs.forEach((r) => { job.picks = (job.picks || []).concat((r.tracks || []).map((t) => ({ cid: t.cid, src }))); });
    })
  };
  return { look: createDeepLook(ctx), stats: st, asked };
}

const pace = () => Promise.resolve();
const job = (o = {}) => ({ name: "Phoenix - Lisztomania", query: "Phoenix Lisztomania", dur: 241, audio: true, cids: [], ...o });

test("swap-deep: release titles match however they're written", () => {
  assert.equal(sameTitle("Lisztomania", "lisztomania"), true);
  assert.equal(sameTitle("Lisztomania", "1901"), false);
  assert.equal(sameTitle("", "Lisztomania"), false);
});

test("swap-deep: the Song / Video toggle stops at the first pick, and at the run's cap", async () => {
  const asked = [];
  const deps = { counterpart: async (cid) => { asked.push(cid); return cid === "b" ? { cid: "audio000001", artist: "Phoenix", title: "Lisztomania" } : null; } };
  const s = setup(deps);
  const j = job();
  assert.equal(await s.look.twinsOf(j, ["a", "a", "b", "c", "d"]), true);
  assert.deepEqual(asked, ["a", "b"], "each upload once, none after a pick");
  assert.deepEqual(j.picks, [{ cid: "audio000001", src: "twin" }]);
  assert.equal(j.looked, true);
  assert.equal(s.stats.twinAsked, 2);

  const capped = setup(deps, { twinCap: 1 });
  const k = job();
  assert.equal(await capped.look.twinsOf(k, ["a", "b"]), false);
  assert.equal(k.capped, true, "over the cap: it waits for another pass");
});

test("swap-deep: a toggle that keeps failing is let go for the run, and says why", async () => {
  const s = setup({ counterpart: async () => { throw Object.assign(new Error("busy"), { status: 429 }); } });
  await s.look.twinsOf(job(), ["a", "b"]);
  assert.match(s.stats.twinOff, /Song \/ Video toggle isn't answering \(busy\)/);
  assert.equal(s.stats.twinAsked, 1, "stopped after the first refusal");
});

test("swap-deep: the artist's songs, then the single named after the song, then Apple's album", async () => {
  const calls = [];
  const deps = {
    apple: async (q) => { calls.push("apple " + q); return [{ artist: "Phoenix", title: "Lisztomania", album: "Wolfgang Amadeus Phoenix", dur: 241 }]; },
    artists: async (name) => { calls.push("artists " + name); return [{ id: "other", name: "Phoenix Foundation" }, { id: "ph", name: "Phoenix" }]; },
    artistPage: async (id) => { calls.push("page " + id); return { songs: [], releases: [{ id: "s1", title: "Lisztomania", kind: "single" }, { id: "al", title: "Wolfgang Amadeus Phoenix", kind: "album" }, { id: "x", title: "Other", kind: "single" }] }; },
    album: async (id) => { calls.push("album " + id); return { tracks: id === "al" ? [{ cid: "album000001", title: "Lisztomania" }] : [] }; }
  };
  const s = setup(deps);
  const j = job();
  await s.look.deepLook(j, pace);
  assert.deepEqual(calls, ["apple Phoenix Lisztomania", "artists Phoenix", "page ph", "album s1", "album al"]);
  assert.deepEqual(j.picks, [{ cid: "album000001", src: "album" }]);
  assert.equal(s.stats.artistPages, 1);
  assert.equal(s.stats.albumPages, 2);
  assert.equal(s.stats.appleSearched, 1);

  // the same artist again this run: the page isn't read again
  await s.look.deepLook(job({ name: "Phoenix - 1901", query: "Phoenix 1901" }), pace);
  assert.equal(calls.filter((x) => x === "page ph").length, 1);
});

test("swap-deep: found by the toggle, nothing else is asked", async () => {
  const calls = [];
  const deps = {
    counterpart: async () => ({ cid: "audio000001", artist: "Phoenix", title: "Lisztomania" }),
    apple: async () => { calls.push("apple"); return []; },
    artists: async () => { calls.push("artists"); return []; },
    artistPage: async () => ({})
  };
  const s = setup(deps);
  const j = job({ webVideos: ["video000001"] });
  await s.look.deepLook(j, pace);
  assert.deepEqual(calls, []);
  assert.deepEqual(j.picks, [{ cid: "audio000001", src: "twin" }]);
});

test("swap-deep: the album's YouTube Music playlist (OLAK5uy_) before anyone else's", async () => {
  const read = [];
  const deps = {
    apple: async () => [{ artist: "Phoenix", title: "Lisztomania", album: "Wolfgang Amadeus Phoenix", dur: 241 }],
    playlistSearch: async (q) => { read.push("search " + q); return [{ id: "PLfan" }, { id: "OLAK5uy_abc" }]; },
    playlist: async (id) => { read.push("list " + id); return { tracks: [{ cid: "olak0000001", title: "Lisztomania" }] }; }
  };
  const s = setup(deps);
  const j = job();
  await s.look.deepLook(j, pace);
  assert.deepEqual(read, ["search Phoenix Wolfgang Amadeus Phoenix", "list OLAK5uy_abc"]);
  assert.deepEqual(j.picks, [{ cid: "olak0000001", src: "album" }]);
  assert.equal(s.stats.listSearched, 1);
  assert.equal(j.looked, true, "Apple named an album: the song was looked at");
});

test("swap-deep: Apple refusing stops its lookups for the run; artist pages that fail are asked again next time", async () => {
  let pages = 0;
  const deps = {
    apple: async () => { throw Object.assign(new Error("forbidden"), { status: 403 }); },
    artists: async () => { pages++; throw new Error("timeout"); },
    artistPage: async () => ({})
  };
  const s = setup(deps);
  await s.look.deepLook(job(), pace);
  assert.match(s.stats.appleOff, /Apple's catalog isn't answering \(forbidden\)/);
  await s.look.deepLook(job(), pace);
  assert.equal(s.stats.appleSearched, 1, "not asked again this run");
  assert.equal(pages, 2, "a failed artist page isn't remembered");
  assert.equal(s.stats.artistOff, "", "two failures: still asked");
});
