// Every song's release, ready before it plays, and a correction shown the
// moment it's saved (lib/release.js).
//
//   - ahead: when a song starts, the next songs of each DJ on the decks
//     (`table`: their chosen playlist, else their queue, in the order the bot
//     plays them) are looked up if they haven't been, so the release is on the
//     stage the moment each one starts instead of a few seconds in. One at a
//     time, at the sources' own pace; at most AHEAD_PER_DJ a DJ.
//   - watchFix: while a song plays, its record's corrections (fix: set from
//     the site's song sheet, or !release in chat) and its artist's country's
//     (lib/artist-country.js) are followed, and the stage gets them as soon
//     as they're saved.
"use strict";

var AHEAD_PER_DJ = 2;
var AHEAD_DJS = 6;
// What it costs: each song coming up is read (its track, its record, the
// upload's record) until it's settled, then remembered for SETTLED_MS: the
// same next songs are coming up song after song until they play, and a mod's
// correction is followed by watchFix once it plays.
var SETTLED_MS = 12 * 3600 * 1000;
var SETTLED_MAX = 1000;

/** Is this upload's release known to be there (found, a mod's, or just looked up)? */
function settled(r, key) {
  var at = r.settled && r.settled.get(key);
  return !!at && r.deps.now() - at < SETTLED_MS;
}
function settle(r, key) {
  r.settled = r.settled || new Map();
  r.settled.delete(key);
  r.settled.set(key, r.deps.now());
  while (r.settled.size > SETTLED_MAX) r.settled.delete(r.settled.keys().next().value);
}

/** A list's next tracks, as the bot plays them: the oldest first, flagged ones left out. */
function nextOf(db, djid, n) {
  return db.ref("users/" + djid + "/selectedList").once("value").then(function(s) {
    var list = s.val();
    var ref = list && list !== "0" ? db.ref("playlists/" + djid + "/" + list + "/list") : db.ref("queues/" + djid);
    // a plain limit orders by key, the order tracks were added and are played in
    return ref.limitToFirst(n + 4).once("value");
  }).then(function(s) {
    var out = [];
    s.forEach(function(c) {
      var t = c.val();
      if (out.length < n && t && t.cid && t.name && !(t.flagged && t.flagged.date)) out.push(t);
    });
    return out;
  }, function() { return []; });
}

/** The tracks coming up: each DJ on the decks, their next few. */
function upcoming(db, perDj) {
  return db.ref("table").once("value").then(function(s) {
    var table = s.val() || [];
    var djs = (Array.isArray(table) ? table : Object.keys(table).map(function(k) { return table[k]; }))
      .filter(function(d) { return d && d.id; }).slice(0, AHEAD_DJS);
    return Promise.all(djs.map(function(d) { return nextOf(db, d.id, perDj); }));
  }).then(function(lists) { return [].concat.apply([], lists); }, function() { return []; });
}

/**
 * Look up the songs coming up that haven't been (r: lib/release.js's state,
 * parts: its read, trackOf, lookup, firstPlayYear, fresh). Never two runs at
 * once; the song playing is the caller's.
 * @returns {Promise<number>} how many were looked up
 */
function ahead(r, parts, playing) {
  if (!r.on || r.ahead) return Promise.resolve(0);
  r.ahead = true;
  var db = r.deps.db(), done = 0;
  var skip = playing ? playing.type + "" + playing.cid : "";
  return upcoming(db, AHEAD_PER_DJ).then(function(tracks) {
    var seen = {};
    return tracks.reduce(function(p, t) {
      var key = (t.type || 1) + "" + t.cid;
      if (key === skip || seen[key]) return p;
      seen[key] = true;
      return p.then(function() { return one(r, parts, key, t); }).then(function(looked) { if (looked) done++; });
    }, Promise.resolve());
  }).then(function() {
    if (done) r.log("release: looked up " + done + " songs coming up");
    return done;
  }, function(e) {
    r.log("release: looking ahead stopped (" + (e && e.message) + ")");
    return done;
  }).then(function(n) { r.ahead = false; return n; });
}

/** One track coming up: looked up unless it's known (or a mod has filled it in). */
function one(r, parts, key, t) {
  var sep = String(t.name).indexOf(" - ");
  var artist = sep === -1 ? t.name : t.name.slice(0, sep), title = sep === -1 ? "" : t.name.slice(sep + 3);
  if (!artist || !title || settled(r, key)) return Promise.resolve(false);
  return parts.trackOf(r, key).then(function(id) {
    return parts.read(r, id).then(function(info) {
      if (parts.fresh(info, r.deps.now()) || (info && info.fix && info.at)) { settle(r, key); return false; }
      return parts.firstPlayYear(r, id).then(function(until) {
        return parts.lookup(r, id, { artist: artist, title: title, until: until }, r.hints.get(key), info).then(function() { settle(r, key); return true; });
      });
    });
  }).catch(function() { return false; });
}

/** Follow the playing song's corrections, and its artist's country's; publish them as they're saved. */
function watchFix(r, parts, id, songInfo) {
  (r.fixWatch || []).forEach(function(w) { if (w.ref.off) w.ref.off("value", w.on); });
  var refs = [r.deps.db().ref("releaseInfo/" + id + "/fix"), r.artists ? r.artists.fixRef(songInfo.artist) : null];
  r.fixWatch = refs.filter(Boolean).map(function(ref) {
    var first = true;
    var on = function() {
      if (first) { first = false; return; } // what's there now was published with the song
      if (r.deps.song() !== songInfo) return;
      parts.read(r, id).then(function(info) { return parts.publish(r, songInfo, info); }).catch(function() {});
    };
    ref.on("value", on);
    return { ref: ref, on: on };
  });
}

module.exports = { ahead: ahead, upcoming: upcoming, nextOf: nextOf, watchFix: watchFix, AHEAD_PER_DJ: AHEAD_PER_DJ };
