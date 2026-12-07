// The YOUTUBE MUSIC playlist's songs (lib/ytmsync.js): which year playlists
// to follow, what counts as the same song (title, artists and version, within
// a few seconds of the same length), which copies are duplicates, which
// tracks are from DJ-mixed compilations, and the shuffle. Nothing here reads
// or writes anything.
"use strict";

var crypto = require("crypto");
var tags = require("./tags");
var match = require("./swap-match");

// The official Indie Discotheque year playlists (lib/year-playlists.js).
var SOURCES = require("./year-playlists");
var DAY = 24 * 60 * 60 * 1000;

/** A playlist id from a link ("…?list=PL…&si=…") or the id itself. */
function playlistIdOf(s) {
  s = String(s || "").trim();
  var m = /[?&]list=([A-Za-z0-9_-]+)/.exec(s);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{10,64}$/.test(s) ? s : "";
}

/**
 * The year playlists from YTMUSIC_SOURCES ("2027=link, 2026=link" or just
 * links/ids, comma or space separated), or the official ones when unset.
 */
function parseSources(text) {
  if (!text || !String(text).trim()) return SOURCES.slice();
  var out = [];
  String(text).split(/[\s,]+/).forEach(function(part) {
    if (!part) return;
    var m = /^(\d{4})[=:](.+)$/.exec(part);
    var id = playlistIdOf(m ? m[2] : part);
    if (id && !out.some(function(s) { return s.id === id; })) out.push({ year: m ? Number(m[1]) : 0, id: id });
  });
  return out;
}

// A track from a DJ-mixed compilation: "(Mixed)" / "[Mixed]" / "(… / Mixed)"
// in the title, or an album "Mixed by …", "(Mixed)", "Continuous Mix", "DJ
// Mix", "Mix Cut". Remixes ("Remixed"), unmixed DJ editions ("Unmixed DJ
// Format") and songs called "Mixed Emotions" aren't.
var MIXED_TITLE = /[([][^)\]]*\bmixed\s*[)\]]|\bmixed by\b|\b(?:continuous|non[- ]?stop|dj)[- ]?mix\b|\bmix[- ]cut\b/i;
var MIXED_ALBUM = /[([]\s*mixed\s*[)\]]|\b(?:compiled and )?mixed by\b|\bmix(?:\s+\d+)?\s+by\b|\b(?:continuous|non[- ]?stop|dj)[- ]?mix(?:ed)?\b|\bmix[- ]cut\b/i;
function isMixed(t) {
  if (!t) return false;
  return MIXED_TITLE.test(String(t.title || t.name || "")) || MIXED_ALBUM.test(String(t.album || ""));
}

// When a Firebase push key was made (ms), or 0 for any other key.
var PUSH_CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
function pushTime(key) {
  if (typeof key !== "string" || key.length !== 20) return 0;
  var ms = 0;
  for (var i = 0; i < 8; i++) {
    var v = PUSH_CHARS.indexOf(key.charAt(i));
    if (v < 0) return 0;
    ms = ms * 64 + v;
  }
  return ms > Date.UTC(2012, 0, 1) && ms < Date.now() + DAY ? ms : 0;
}

/** "Artist - Title" for a YouTube Music row or a video (" - Topic" channels give the artist). */
function nameOf(artist, title) {
  artist = String(artist || "").replace(/\s+-\s+Topic$/, "").trim();
  title = String(title || "").trim();
  if (!title) return "";
  // "Various Artists" and "Release" are YouTube's stand-in channels, no artist's
  return artist && !match.isStandIn(artist) ? artist + " - " + title : title;
}

/** A YouTube Music audio track ("Art Track"): uploaded by an "Artist - Topic" channel. */
function isTopic(channel) {
  return / - Topic$/.test(String(channel || ""));
}

/** An artist name from a video's channel: "DaftPunkVEVO" -> "DaftPunk", "Band Official" -> "Band". */
function channelArtist(channel) {
  return String(channel || "").replace(/\s+-\s+Topic$/, "").replace(/\s*VEVO$/i, "")
    .replace(/\s+(?:official|music|records|tv)$/i, "").trim();
}

// How far a music video's length may be from its audio track's (intros,
// outros and skits): 45 seconds or 30%, whichever is more.
function videoSlack(dur) {
  return Math.max(45, (Number(dur) || 0) * 0.3);
}

/** What makes a song the same song: its title, version and artists. Null when the name can't tell. */
function identity(name) {
  var p = tags.parse(String(name || ""));
  if (p.weak || !p.title || !p.artists.length) return null;
  var k = tags.keysOf(p);
  var main = p.artists.map(tags.artistKeyOf).filter(Boolean);
  if (!main.length || !k.title) return null;
  var vtext = p.versions.map(function(v) { return tags.squash(v.text || ""); }).sort().join(",");
  return { song: k.title + "|" + k.version, vtext: vtext, main: main, all: main.concat(p.featured.map(tags.artistKeyOf).filter(Boolean)) };
}

/**
 * The same song? Same title and version, an artist in common (featured
 * artists may sit in either field) and lengths within `tol` seconds. With
 * `loose`, an unknown length doesn't rule it out, but then the version must
 * be spelled the same ("Club Version" never stands in for the original).
 */
function sameSong(a, b, tol, loose) {
  if (!a.ident || !b.ident || a.ident.song !== b.ident.song) return false;
  var shared = a.ident.main.some(function(x) { return b.ident.all.indexOf(x) !== -1; }) ||
    b.ident.main.some(function(x) { return a.ident.all.indexOf(x) !== -1; });
  if (!shared) return false;
  if (!a.dur || !b.dur) return !!loose && a.ident.vtext === b.ident.vtext;
  return Math.abs(a.dur - b.dur) <= tol;
}

// Entries by the title and version sameSong compares first, in list order,
// so finding a song's copy only looks through that song's entries.
function bySong(list) {
  var index = new Map();
  list.forEach(function(w) {
    if (!w.ident) return; // never the same song as anything
    var g = index.get(w.ident.song);
    if (g) g.push(w); else index.set(w.ident.song, [w]);
  });
  return index;
}

// The first entry of `index` (bySong) that's the same song as e.
function firstCopy(index, e, tol, skip) {
  var g = e.ident && index.get(e.ident.song);
  if (!g) return undefined;
  for (var i = 0; i < g.length; i++) {
    if (g[i] !== skip && sameSong(e, g[i], tol, true)) return g[i];
  }
  return undefined;
}

function shuffle(a, random) {
  for (var i = a.length - 1; i > 0; i--) {
    var j = random ? Math.floor(random() * (i + 1)) : crypto.randomInt(i + 1);
    var x = a[i];
    a[i] = a[j];
    a[j] = x;
  }
  return a;
}

/**
 * Duplicates among `entries` ({id, type, cid, ident, dur, added, order,
 * available, deliberate}): every copy after the first of the same upload, and
 * every copy of the same song within `tol` seconds. Kept: a copy someone
 * flagged (so the flag stays), else the earliest YouTube Music track (`audio`)
 * that can play, else the earliest copy that can play, else the earliest.
 * Returns the ids to drop.
 */
function duplicates(entries, tol) {
  var parent = entries.map(function(e, i) { return i; });
  var root = function(i) { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  var join = function(a, b) { a = root(a); b = root(b); if (a !== b) parent[b] = a; };
  var byUpload = {};
  var bySong = {};
  entries.forEach(function(e, i) {
    var u = String(e.type) + ":" + String(e.cid);
    if (u in byUpload) join(byUpload[u], i); else byUpload[u] = i;
    if (e.ident) (bySong[e.ident.song] = bySong[e.ident.song] || []).push(i);
  });
  Object.keys(bySong).forEach(function(k) {
    var g = bySong[k];
    for (var x = 0; x < g.length; x++) {
      for (var y = x + 1; y < g.length; y++) {
        if (sameSong(entries[g[x]], entries[g[y]], tol)) join(g[x], g[y]);
      }
    }
  });
  var groups = {};
  entries.forEach(function(e, i) { (groups[root(i)] = groups[root(i)] || []).push(e); });
  var drop = [];
  Object.keys(groups).forEach(function(r) {
    var g = groups[r];
    if (g.length < 2) return;
    g.sort(function(a, b) { return (a.added - b.added) || (a.order - b.order); });
    var keep = g.filter(function(e) { return e.deliberate; })[0] ||
      g.filter(function(e) { return e.available && e.audio; })[0] ||
      g.filter(function(e) { return e.available; })[0] || g[0];
    g.forEach(function(e) { if (e !== keep) drop.push(e.id); });
  });
  return drop;
}

module.exports = {
  playlistIdOf: playlistIdOf,
  parseSources: parseSources,
  isMixed: isMixed,
  pushTime: pushTime,
  nameOf: nameOf,
  isTopic: isTopic,
  channelArtist: channelArtist,
  videoSlack: videoSlack,
  identity: identity,
  sameSong: sameSong,
  bySong: bySong,
  firstCopy: firstCopy,
  shuffle: shuffle,
  duplicates: duplicates
};
