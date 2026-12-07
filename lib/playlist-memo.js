// YouTube Music playlists read once for everyone: a playlist's tracks (no
// quota) are remembered for 3 hours, so the swap search, the YOUTUBE MUSIC
// sync and Discover read each year playlist once a night instead of three
// times. A read that fails is forgotten, so the next one asks again.
"use strict";

var KEEP_MS = 3 * 60 * 60 * 1000;

/**
 * @param {Object} deps
 * @param {function(string): Promise<{tracks: Array}>} deps.read - ytmusic.playlistTracks
 * @param {function(): number} [deps.now] - Date.now
 * @param {function(...*): void} [deps.log]
 */
function createPlaylistMemo(deps) {
  var now = deps.now || Date.now;
  var log = deps.log || console.log;
  var memo = {}; // id -> { at, p }

  /** A playlist's tracks, read at most once in 3 hours. */
  function playlist(id) {
    var m = memo[id];
    if (m && now() - m.at < KEEP_MS) return m.p;
    var p = deps.read(id);
    memo[id] = { at: now(), p: p };
    p.catch(function() { if (memo[id] && memo[id].p === p) delete memo[id]; });
    return p;
  }

  /**
   * Every track of these playlists (the year playlists), one after another;
   * one that can't be read is logged and left out.
   * @param {Array<{year: number, id: string}>} sources
   */
  function tracksOf(sources) {
    var all = [];
    return sources.reduce(function(p, src) {
      return p.then(function() {
        return playlist(src.id).then(function(r) { all = all.concat(r.tracks); }, function(err) {
          log("swaps: couldn't read the " + (src.year || "") + " playlist:", err && err.message);
        });
      });
    }, Promise.resolve()).then(function() { return all; });
  }

  return { playlist: playlist, tracksOf: tracksOf };
}

module.exports = { createPlaylistMemo: createPlaylistMemo, KEEP_MS: KEEP_MS };
