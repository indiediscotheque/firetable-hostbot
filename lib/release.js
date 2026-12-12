// Every song's release, as a record shop would list it: the album (or EP or
// single) it came out on, that release's label and catalog number, the year,
// and the artist's flag. Like Intergalactic FM's now playing.
//
//   releaseInfo/<track>   public: {y, alb, l, cat} (year, album, label,
//                         catalog number), where each came from
//                         (ys, ls), how many sources agree (c), when (at), and
//                         a mod's corrections (fix: the same fields), which
//                         win and are never looked up again. {none: true}
//                         when nothing was found (looked up again in a month).
//                         <track> is the play history's track (globalSongs),
//                         or "u" + the upload for a song it hasn't linked yet
//   artistInfo/<artist>   public: the artist's country, one for every song of
//                         theirs (lib/artist-country.js). A song's lookup
//                         finds it; the artist keeps the first one found, and
//                         a mod's correction there goes for all their songs
//   releaseCache/         the bot's: each MusicBrainz artist's country
//                         (artists/<mbid>), and how far the look through the
//                         library has got
//
// Every song, as it starts: what's known is published with the song's facts
// (tagUpdate/adamData/release, for the stage and the radio's announcer); a
// song not looked up yet is looked up then, with its YouTube Music upload's
// description as a source too, and published when it's found.
// The library: every RELEASE_PASS_MIN minutes (10) the bot looks up the next
// RELEASE_PAGE songs (40) it hasn't, most played first, until it has them all
// (then it goes round again for those nothing was found for). MusicBrainz's
// one request a second sets the pace: about 200 songs an hour.
// Ahead: as each song starts, the next songs of each DJ on the decks are
// looked up too, so theirs is there the moment they start (lib/release-ahead.js).
// RELEASE_LOOKUPS=false turns it off. !release says the playing song's; mods
// correct it there or on the site (a song's sheet), and the stage has a
// correction the moment it's saved (the artist's country too).
// The sources and how they're weighed: lib/release-sources.js, lib/release-parse.js.
"use strict";

var parse = require("./release-parse");
var sources = require("./release-sources");
var ahead = require("./release-ahead");
var artistCountry = require("./artist-country");
var adopt = require("./release-adopt");

var DAY = 86400000;
var FIELDS = ["y", "alb", "l", "cat"]; // the song's; its flag (cc) is its artist's
// a lookup's own fields (fix is the mods'); cc is the artist's now, and a song's own goes when it's looked up again
var RECORD = ["at", "a", "t", "c", "none", "y", "l", "alb", "cat", "cc", "ys", "ls"];
var CC = /^[A-Z]{2}$/;

/**
 * What's shown: the song's facts with a mod's corrections over them, and its
 * artist's flag (lib/artist-country.js; a song's own, from before artists had
 * one, until its artist does). No empty fields; null when there's nothing.
 */
function shown(info, artist) {
  var fix = (info && info.fix) || {};
  var out = {};
  if (info) FIELDS.forEach(function(f) {
    var v = f in fix ? fix[f] : info[f];
    if (v !== null && v !== undefined && v !== "") out[f] = v;
  });
  var cc = artistCountry.countryOf(artist) || (info && CC.test(String(info.cc || "")) ? info.cc : null);
  if (cc) out.cc = cc;
  return Object.keys(out).length ? out : null;
}

/** Is what's saved good enough not to look again? */
function fresh(info, now) {
  if (!info) return false;
  if (info.none) return now - (info.at || 0) < 30 * DAY;
  return !!(info.y || info.l) && now - (info.at || 0) < 365 * DAY;
}

/** The record to save for what the sources said (null fields left out). */
function recordOf(found, want, now) {
  var r = parse.reconcile(found, { artist: want.artist, until: want.until });
  if (!r.y && !r.l && !r.alb) return { none: true, at: now, a: want.artist, t: want.title };
  var out = { at: now, a: want.artist, t: want.title, c: r.c };
  ["y", "l", "alb", "cat", "ys", "ls"].forEach(function(f) { if (r[f] != null && r[f] !== "") out[f] = r[f]; });
  if (r.cc) out.artistCc = r.cc; // the artist's country: kept with them (lookup), never saved with the song
  return out;
}

// Each part below takes the module's state (r): {deps, src, log, hints, passing, timer}.

function db(r) { return r.deps.db(); }
function now(r) { return r.deps.now(); }

/** The play history's track for an upload ("1abc..."), or the upload's own key; a record saved under the upload before it was linked moves to the track (lib/release-adopt.js). */
function trackOf(r, key) {
  return db(r).ref("globalTracks/" + key + "/song").once("value").then(function(s) {
    var id = s.val() || "u" + key;
    return adopt.adopt(db(r), key, id).then(function() { return id; });
  }, function() { return "u" + key; });
}

function read(r, id) {
  return db(r).ref("releaseInfo/" + id).once("value").then(function(s) { return s.val(); }, function() { return null; });
}

/** Look a song up in every source (its YouTube Music description too, when the bot has it) and save what's found. */
function lookup(r, id, want, description, old) {
  var yt = description ? parse.parseYoutube(description) : {};
  return r.src.all(want).then(function(found) {
    if (yt.y || yt.label || yt.album) found.push({ src: "yt", y: yt.y, label: yt.label, album: yt.album });
    if (yt.by) found.push({ src: "ytby", label: yt.by });
    var rec = recordOf(found, want, now(r));
    // every field but the corrections, which a mod may be saving meanwhile
    var save = {};
    RECORD.forEach(function(f) { save[f] = rec[f] !== undefined ? rec[f] : null; });
    if (old && old.fix) rec.fix = old.fix;
    return db(r).ref("releaseInfo/" + id).update(save).then(function() {
      return rec.artistCc ? r.artists.remember(want.artist, rec.artistCc) : null;
    }).then(function() { return rec; }, function(e) {
      r.log("release: couldn't save " + id + " (" + e.message + "); publish firebase-rules.json");
      return rec;
    });
  });
}

/** Put a song's release, its artist's flag with it, with its facts for the room (tagUpdate), if it's still the song playing. */
function publish(r, songInfo, info) {
  return r.artists.read(songInfo.artist).then(function(artist) {
    // a song's own country from before artists had one: their first
    if (info && CC.test(String(info.cc || "")) && !artistCountry.countryOf(artist)) r.artists.remember(songInfo.artist, info.cc, artist);
    var rel = shown(info, artist);
    songInfo.release = rel; // lib/gts.js adds it to the facts it publishes
    if (r.deps.song() !== songInfo) return null;
    return db(r).ref("tagUpdate/cid").once("value").then(function(s) {
      if (s.val() !== songInfo.cid || r.deps.song() !== songInfo) return null;
      return db(r).ref("tagUpdate/adamData/release").set(rel); // null: a correction emptied it
    });
  }).catch(function() {});
}

/** A song has started: publish its release, looking it up first if it hasn't been. */
function started(r, songInfo) {
  if (!r.on || !songInfo || !songInfo.cid) return Promise.resolve();
  var key = songInfo.type + "" + songInfo.cid;
  var description = r.hints.get(key);
  return trackOf(r, key).then(function(id) {
    ahead.watchFix(r, r.parts, id, songInfo);
    return read(r, id).then(function(info) {
      // known, or filled in by a mod after a lookup (one a mod got to first is still looked up: the fix stays over it)
      if (fresh(info, now(r)) || (info && info.fix && info.at)) return publish(r, songInfo, info);
      return firstPlayYear(r, id).then(function(until) {
        var want = { artist: songInfo.artist, title: songInfo.title, until: until };
        return lookup(r, id, want, description, info).then(function(rec) { return publish(r, songInfo, rec); });
      });
    });
  }).then(function() {
    ahead.ahead(r, r.parts, songInfo); // the songs coming up, while this one plays
  }).catch(function(e) { r.log("release: " + (e && e.message)); });
}

/** The year the room first played a track (a song can't have come out after that). */
function firstPlayYear(r, id) {
  if (/^u/.test(id)) return Promise.resolve(new Date(now(r)).getUTCFullYear());
  return db(r).ref("globalSongs/" + id + "/first_play_date").once("value").then(function(s) {
    return s.val() ? new Date(s.val()).getUTCFullYear() : new Date(now(r)).getUTCFullYear();
  }, function() { return new Date(now(r)).getUTCFullYear(); });
}

/** The song's YouTube Music description, kept from the lookup the bot makes as it starts (app.js). */
function hint(r, key, description) {
  if (!description) return;
  r.hints.set(key, String(description).slice(0, 4000));
  while (r.hints.size > 20) r.hints.delete(r.hints.keys().next().value);
}

/**
 * @param {Object} deps
 * @param {function(): *} deps.db
 * @param {function(): number} deps.now - the database's clock
 * @param {function(): Object} deps.song - the song playing (app.js song)
 * @param {Function} deps.http - lib/http.js
 * @param {function(Array<string>): Promise<Object>} [deps.youtubeSnippets] - lib/media.js: video id -> {description}
 * @param {Object} [deps.env] - RELEASE_LOOKUPS, RELEASE_PASS_MIN, RELEASE_PAGE, DISCOGS_TOKEN
 * @param {{read: Function, write: Function}} [deps.passCopy] - lib/disk-copy.js: what the library pass knows is good (lib/release-pass.js)
 * @param {function(string): void} [deps.log]
 */
function createRelease(deps) {
  var env = deps.env || {};
  var r = {
    deps: deps, log: deps.log || console.log, hints: new Map(), passing: false, timer: null,
    /** @type {any} */ parts: null, ahead: false, /** @type {Array<{ref: any, on: Function}>} */ fixWatch: [], /** @type {any} */ artists: null,
    /** @type {Map<string, number>|null} */ settled: null, /** @type {any} */ passMemo: null,
    on: !/^(false|0|off|no)$/i.test(String(env.RELEASE_LOOKUPS || "true").trim()),
    page: Math.max(5, Math.min(200, Number(env.RELEASE_PAGE) || 40)),
    every: Math.max(2, Number(env.RELEASE_PASS_MIN) || 10)
  };
  r.src = sources.createSources({
    http: deps.http, env: env, now: Date.now,
    artists: {
      get: function(id) { return deps.db().ref("releaseCache/artists/" + id).once("value").then(function(s) { var v = s.val(); return v === null ? undefined : v; }); },
      set: function(id, cc) { return deps.db().ref("releaseCache/artists/" + id).set(cc); }
    }
  });
  r.artists = artistCountry.createArtistCountry({ db: deps.db, now: deps.now, log: r.log });
  var parts = r.parts = { trackOf: trackOf, read: read, lookup: lookup, publish: publish, firstPlayYear: firstPlayYear, fresh: fresh };
  return {
    state: r,
    started: function(songInfo) { return started(r, songInfo); },
    hint: function(key, description) { hint(r, key, description); },
    read: function(id) { return read(r, id); },
    /** An artist's record (lib/artist-country.js): their country, and a mod's correction. */
    artist: function(name) { return r.artists.read(name); },
    /** A mod's correction of an artist's country, for every song of theirs (null: back to what was found). */
    correctCountry: function(name, cc, by) { return r.artists.correct(name, cc, by); },
    trackOf: function(key) { return trackOf(r, key); },
    publish: function(songInfo, info) { return publish(r, songInfo, info); },
    lookupAgain: function(songInfo) {
      var key = songInfo.type + "" + songInfo.cid;
      return trackOf(r, key).then(function(id) {
        return read(r, id).then(function(old) {
          return firstPlayYear(r, id).then(function(until) {
            return lookup(r, id, { artist: songInfo.artist, title: songInfo.title, until: until }, r.hints.get(key), old);
          });
        });
      });
    },
    pass: function() { return libraryPass.pass(r, parts); },
    start: function() {
      setTimeout(function() { r.artists.migrate(); }, 60 * 1000); // songs' countries to their artists, once
      if (!r.on) return r.log("release: off (RELEASE_LOOKUPS=false)");
      r.timer = setInterval(function() { libraryPass.pass(r, parts); }, r.every * 60000);
      setTimeout(function() { libraryPass.pass(r, parts); }, 90 * 1000);
    },
    stop: function() { if (r.timer) clearInterval(r.timer); r.timer = null; }
  };
}

// the look through the library, most played first (lib/release-pass.js)
var libraryPass = require("./release-pass");

module.exports = { createRelease: createRelease, shown: shown, fresh: fresh, recordOf: recordOf, FIELDS: FIELDS };
