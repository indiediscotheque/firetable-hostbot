// Spotify playlists for the site's import (redesign step 1.21): the bot reads
// a public playlist's songs (title, artists, length) and lib/imports.js finds
// each one here the way it does a pasted list.
//
// From the playlist's embed page (open.spotify.com/embed/playlist/ID, the
// player sites put on their pages), which needs no keys and shows anyone's
// public playlist, Spotify's own included. Spotify's Web API no longer does:
// since February 2026 (March 9 for existing apps) a development-mode app only
// gets the songs of playlists its signed-in user owns, so client credentials
// get a 403 for every playlist. The embed shows a playlist's first 100 songs;
// the site says so when a playlist reaches that.
"use strict";

var EMBED = "https://open.spotify.com/embed/playlist/";
var ID = /^[A-Za-z0-9]{22}$/;
// the embed page's limit
var MAX_TRACKS = 100;
// a playlist that's always there (Spotify's "Today's Top Hits"), to check the page still reads
var PROBE = "37i9dQZF1DXcBWIGoYBM5M";
var UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
var NEXT_DATA = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/;

/**
 * A Spotify playlist's id from a link, a spotify: URI or the id itself, or null.
 * Takes open.spotify.com/playlist/ID (with or without /intl-xx/ and ?si=…),
 * spotify:playlist:ID and spotify:user:NAME:playlist:ID.
 * @param {string} text
 * @returns {string|null}
 */
function playlistId(text) {
  text = String(text || "").trim();
  var m = text.match(/^https?:\/\/(?:open|play)\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:(?:user\/[^/]+\/)|(?:embed\/))?playlist\/([A-Za-z0-9]{22})(?:[/?#]|$)/i) ||
    text.match(/^spotify:(?:user:[^:]+:)?playlist:([A-Za-z0-9]{22})$/i);
  if (m) return m[1];
  return ID.test(text) ? text : null;
}

/** An embed page's track as a song to look up: {a, t, d}, or null (episodes, local files, removed songs). */
function songOf(item) {
  if (!item || !item.title || (item.entityType && item.entityType !== "track")) return null;
  if (item.uri && !/^spotify:track:/.test(item.uri)) return null;
  var song = { a: String(item.subtitle || "").trim().slice(0, 300), t: String(item.title).trim().slice(0, 300) };
  var d = Math.round((Number(item.duration) || 0) / 1000);
  if (d > 0 && d <= 86400) song.d = d;
  return song;
}

var failure = function(code, msg) { return Object.assign(new Error(msg), { code: code }); };

/**
 * What an embed page says: its playlist, or an error with err.code "gone"
 * (no such playlist, or a private one) or "page" (the page isn't one this reads).
 * @param {string} html
 * @returns {{name: string, by: string, tracks: Array<{a, t, d?}>, skipped: number}}
 */
function parseEmbed(html) {
  var m = NEXT_DATA.exec(String(html || ""));
  var data;
  try {
    data = m && JSON.parse(m[1]);
  } catch (e) {
    data = null;
  }
  var props = data && data.props && data.props.pageProps;
  if (!props) throw failure("page", "Spotify's embed page has no data in it");
  if (Number(props.status) === 404) throw failure("gone", "Spotify won't show that playlist (it's private, or gone)");
  var entity = props.state && props.state.data && props.state.data.entity;
  if (!entity || !Array.isArray(entity.trackList)) throw failure("page", "Spotify's embed page has no song list in it");
  var out = { name: String(entity.name || entity.title || "Spotify playlist").slice(0, 100), by: String(entity.subtitle || "").slice(0, 100), tracks: [], skipped: 0 };
  entity.trackList.forEach(function(item) {
    var s = songOf(item);
    if (!s) out.skipped++;
    else if (out.tracks.length < MAX_TRACKS) out.tracks.push(s);
  });
  return out;
}

/**
 * @param {Object} deps
 *   http(url, opts) -> Promise<{status, headers, body}>   (lib/http.js)
 *   wait(ms) -> Promise   (tests)
 */
function createSpotify(deps) {
  var wait = deps.wait || function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); };

  // the embed page: Spotify's Retry-After on 429 (twice at most)
  var fetchEmbed = function(id, tries) {
    tries = tries || 0;
    return deps.http(EMBED + id, {
      headers: { "User-Agent": UA, "Accept": "text/html", "Accept-Language": "en" },
      timeout: 20000,
      maxBytes: 8 * 1024 * 1024
    }).then(function(res) {
      if (res.status === 429 && tries < 2) {
        var after = Number(res.headers && res.headers.get && res.headers.get("retry-after")) || 2;
        return wait(Math.min(after, 30) * 1000).then(function() { return fetchEmbed(id, tries + 1); });
      }
      if (res.status === 404 || res.status === 400) throw failure("gone", "Spotify won't show that playlist (it's private, or gone)");
      if (res.status !== 200) throw failure("spotify", "Spotify didn't answer (HTTP " + res.status + ")");
      return parseEmbed(res.body);
    });
  };

  return {
    /** Spotify needs nothing set up (kept for lib/imports.js). */
    configured: function() { return true; },
    /** Can the bot read Spotify playlists now? (a playlist that's always there reads) */
    check: function() {
      return fetchEmbed(PROBE).then(function(pl) { return pl.tracks.length > 0; }, function() { return false; });
    },
    /**
     * A public playlist's name, owner and songs (its first 100).
     * @param {string} id
     * @returns {Promise<{name: string, by: string, total: number, tracks: Array<{a, t, d?}>, skipped: number}>}
     *   Rejects with err.code "gone" (no such playlist, or a private one),
     *   "page" (Spotify's page changed) or "spotify" (Spotify didn't answer).
     */
    playlist: function(id) {
      if (!ID.test(String(id))) return Promise.reject(failure("gone", "That isn't a Spotify playlist"));
      return fetchEmbed(String(id)).then(function(pl) {
        pl.total = pl.tracks.length + pl.skipped;
        return pl;
      }).catch(function(err) {
        if (err && err.code) throw err;
        throw failure("spotify", "Spotify didn't answer (" + (err && err.message) + ")");
      });
    }
  };
}

module.exports = { createSpotify: createSpotify, playlistId: playlistId, songOf: songOf, parseEmbed: parseEmbed, MAX_TRACKS: MAX_TRACKS };
