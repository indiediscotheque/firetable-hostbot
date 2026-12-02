// Spotify playlists (lib/spotify.js) against a fake embed page. No network:
//   cd test && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const spotify = require("../lib/spotify.js");
const ID = "37i9dQZF1DXcBWIGoYBM5M"; // 22 characters; also the probe check() reads
const MINE = "6rqhFgbbKwnb9MLmUQDhG6";
const PRIVATE = "0000000000000000000000";

const track = (title, subtitle, ms, extra) => Object.assign({ uri: "spotify:track:" + "x".repeat(22), title, subtitle, duration: ms, entityType: "track" }, extra);
const page = (pageProps) => "<html><head></head><body><div id=\"__next\"></div><script id=\"__NEXT_DATA__\" type=\"application/json\">" +
  JSON.stringify({ props: { pageProps } }) + "</script></body></html>";
const playlistPage = (name, by, trackList) => page({ state: { data: { entity: { type: "playlist", name, subtitle: by, trackList } } } });

// a fake Spotify: one public playlist of 120 entries (the embed's 100, then
// some), Spotify's own one, a 404 page for the rest
function fakeHttp(seen = { calls: [] }, opts = {}) {
  return async (url, o = {}) => {
    seen.calls.push(String(url));
    assert.match(String(url), /^https:\/\/open\.spotify\.com\/embed\/playlist\/[A-Za-z0-9]{22}$/);
    assert.match(o.headers["User-Agent"], /Mozilla/);
    if (opts.limited && seen.calls.length === 1) return { status: 429, headers: new Map([["retry-after", "1"]]), body: "" };
    if (opts.changed) return { status: 200, headers: new Map(), body: "<html>a new page</html>" };
    if (String(url).endsWith(MINE)) {
      const list = [];
      for (let i = 0; i < 120; i++) {
        if (i === 5) list.push({ uri: "spotify:episode:" + "y".repeat(22), title: "A Podcast", subtitle: "Someone", duration: 1000, entityType: "episode" });
        else list.push(track("Song " + i, "Artist " + i, 200000 + i));
      }
      return { status: 200, headers: new Map(), body: playlistPage("Night Drive", "Chris", list) };
    }
    if (String(url).endsWith(ID)) return { status: 200, headers: new Map(), body: playlistPage("Today's Top Hits", "Spotify", [track("Babydoll", "Jamie Miller", 178822)]) };
    return { status: 200, headers: new Map(), body: page({ status: 404, title: "Page not found" }) };
  };
}

test("a playlist's id from its link, a spotify: URI or the id", () => {
  assert.equal(spotify.playlistId("https://open.spotify.com/playlist/" + MINE + "?si=abc123"), MINE);
  assert.equal(spotify.playlistId("https://open.spotify.com/intl-de/playlist/" + MINE), MINE);
  assert.equal(spotify.playlistId("https://open.spotify.com/embed/playlist/" + MINE), MINE);
  assert.equal(spotify.playlistId("spotify:playlist:" + MINE), MINE);
  assert.equal(spotify.playlistId("spotify:user:someone:playlist:" + MINE), MINE);
  assert.equal(spotify.playlistId(MINE), MINE);
  assert.equal(spotify.playlistId("https://open.spotify.com/album/" + MINE), null);
  assert.equal(spotify.playlistId("https://example.com/playlist/" + MINE), null);
  assert.equal(spotify.playlistId("night drive"), null);
});

test("a public playlist's songs, its first 100, episodes left out, with no keys", async () => {
  const seen = { calls: [] };
  const sp = spotify.createSpotify({ http: fakeHttp(seen) });
  assert.equal(sp.configured(), true);
  const pl = await sp.playlist(MINE);
  assert.equal(pl.name, "Night Drive");
  assert.equal(pl.by, "Chris");
  assert.equal(pl.tracks.length, spotify.MAX_TRACKS);
  assert.equal(pl.skipped, 1);
  assert.deepEqual(pl.tracks[0], { a: "Artist 0", t: "Song 0", d: 200 });
  assert.equal(pl.tracks[5].t, "Song 6");
  assert.equal(seen.calls.length, 1, "one page");
  // Spotify's own playlists read too
  const own = await sp.playlist(ID);
  assert.equal(own.by, "Spotify");
  assert.deepEqual(own.tracks, [{ a: "Jamie Miller", t: "Babydoll", d: 179 }]);
});

test("errors say what went wrong: a playlist Spotify won't share, a changed page, no answer", async () => {
  const sp = spotify.createSpotify({ http: fakeHttp() });
  await assert.rejects(sp.playlist(PRIVATE), (e) => e.code === "gone");
  await assert.rejects(sp.playlist("nope"), (e) => e.code === "gone");
  const gone404 = spotify.createSpotify({ http: async () => ({ status: 404, headers: new Map(), body: "" }) });
  await assert.rejects(gone404.playlist(MINE), (e) => e.code === "gone");
  const changed = spotify.createSpotify({ http: fakeHttp({ calls: [] }, { changed: true }) });
  await assert.rejects(changed.playlist(MINE), (e) => e.code === "page");
  assert.equal(await changed.check(), false);
  const down = spotify.createSpotify({ http: async () => { throw new Error("socket hang up"); } });
  await assert.rejects(down.playlist(MINE), (e) => e.code === "spotify");
  assert.equal(await down.check(), false);
  const busy = spotify.createSpotify({ http: async () => ({ status: 503, headers: new Map(), body: "" }) });
  await assert.rejects(busy.playlist(MINE), (e) => e.code === "spotify");
});

test("check: true while a playlist that's always there reads", async () => {
  const seen = { calls: [] };
  assert.equal(await spotify.createSpotify({ http: fakeHttp(seen) }).check(), true);
  assert.ok(seen.calls[0].endsWith(ID));
});

test("Spotify asking the bot to slow down: its Retry-After, then the page", async () => {
  const seen = { calls: [] };
  const waited = [];
  const sp = spotify.createSpotify({ http: fakeHttp(seen, { limited: true }), wait: async (ms) => { waited.push(ms); } });
  const pl = await sp.playlist(MINE);
  assert.equal(pl.tracks.length, 100);
  assert.deepEqual(waited, [1000]);
  assert.equal(seen.calls.length, 2);
});

test("songOf: tracks only, and a track's length when it has one", () => {
  assert.equal(spotify.songOf(null), null);
  assert.equal(spotify.songOf({ title: "Ep", entityType: "episode" }), null);
  assert.equal(spotify.songOf({ uri: "spotify:local:a:b:c:1", title: "Mine", subtitle: "Me" }), null);
  assert.deepEqual(spotify.songOf({ title: "Untimed", subtitle: "Someone, Guest" }), { a: "Someone, Guest", t: "Untimed" });
});

test("an album's songs and one song's, from their own embed pages", async () => {
  const ALBUM = "4aawyAB9vmqN3uQ7FjRGTy", SONG = "4uLU6hMCjMI75M1A2tKUQC";
  const calls = [];
  const sp = spotify.createSpotify({ http: async (url) => {
    calls.push(String(url));
    if (String(url).endsWith("/album/" + ALBUM)) return { status: 200, headers: new Map(), body: page({ state: { data: { entity: { type: "album", name: "Global Warming", subtitle: "Pitbull",
      trackList: [track("Global Warming (feat. Sensato)", "Pitbull,\u00a0Sensato", 85400), track("Feel This Moment", "Pitbull", 229000)] } } } }) };
    if (String(url).endsWith("/track/" + SONG)) return { status: 200, headers: new Map(), body: page({ state: { data: { entity: { type: "track", name: "Never Gonna Give You Up",
      uri: "spotify:track:" + SONG, artists: [{ name: "Rick Astley" }], duration: 213573 } } } }) };
    return { status: 200, headers: new Map(), body: page({ status: 404 }) };
  } });
  const album = await sp.read("album", ALBUM);
  assert.equal(album.name, "Global Warming");
  assert.equal(album.by, "Pitbull");
  assert.deepEqual(album.tracks[1], { a: "Pitbull", t: "Feel This Moment", d: 229 });
  const song = await sp.read("track", SONG);
  assert.deepEqual(song.tracks, [{ a: "Rick Astley", t: "Never Gonna Give You Up", d: 214 }]);
  assert.equal(song.name, "Never Gonna Give You Up");
  assert.equal(song.by, "Rick Astley");
  assert.deepEqual(calls, ["https://open.spotify.com/embed/album/" + ALBUM, "https://open.spotify.com/embed/track/" + SONG]);
  await assert.rejects(sp.read("track", "0000000000000000000000"), (e) => e.code === "gone" && /that song/.test(e.message));
  await assert.rejects(sp.read("album", "nope"), (e) => e.code === "gone");
  // the playlist reader is unchanged
  assert.equal(typeof sp.playlist, "function");
});
