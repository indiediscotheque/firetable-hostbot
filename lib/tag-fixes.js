// Tag fixes, everywhere Discover shows a song (the owner, December 10, 2026):
// once a mod fixes a song's or an artist's tags, every page shows the fix,
// the ones built before it included.
//
//   discover/fixes/<key>        public: the fixes the published pages may not
//                               have yet, each {a, t, at}:
//                                 "1<cid>" / "2<cid>"  an upload's new tags
//                                 "s<track>"           a track's new name
//                                                      (globalSongs)
//                                 "a<old artist>"      an artist respelled: {a}
//                                                      for rows that name them
//                                                      the old way (the name
//                                                      URI-encoded, "." too)
//   discoverCache/fixesSwept    bot only: the newest fix put on what's published
//
// The site reads discover/fixes once a visit (a few KB: it only holds fixes
// the published pages may not have) and puts them on every row it draws
// (the site's js/discover-fixes.js), so a fix shows everywhere at once: the
// library's pages (rebuilt weekly by the play history), the charts, the
// countdown, search. Once a day (sweep), when there are new fixes, they go
// on what's published for good: every chart (finished weeks, months and
// years too, and the all-time chart) and every year's countdown. A fix is
// let go once the library has been rebuilt with it (its meta's "at", with a
// margin for the run), and after 30 days whatever happens.
//
// The sweep also puts the fixes on the copies Discover plays and sends to the
// room (lib/tag-copies.js): the ones found since a fix was made, and the ones
// a fix missed before December 22, 2026.
//
// What it costs: a fix writes its entries (an artist's respelling at most
// MAX_UPLOADS uploads, the rest covered by its artist entry), and looks up
// the names of the tracks of its first few uploads (two small reads each). A
// sweep reads the charts and the countdown only on a day with new fixes.
"use strict";
var tagCopies = require("./tag-copies");

var DAY = 86400000;
var KEEP_MS = 30 * DAY;            // a fix is let go after this whatever happens
var LIB_MARGIN = 12 * 3600 * 1000; // a library rebuild has the fixes made this long before it was published
var MAX_UPLOADS = 150;             // uploads noted from one fix
var MAX_SONGS = 10;                // their tracks' names looked up
var SONGS_AFTER_MS = 15 * 1000;    // the fix renames its track (lib/gts.js learnSpelling) meanwhile
var BATCH = 500;                   // paths per write
var UPLOAD = /^[12][A-Za-z0-9_-]{1,64}$/;
var TRACK = /^[A-Za-z0-9_-]{1,80}$/;

/** An artist's entry key: "a" and the name, safe as a database key. */
function artistKey(name) {
  name = String(name || "").trim();
  if (!name || name.length > 200) return null;
  return "a" + encodeURIComponent(name).replace(/\./g, "%2E");
}

/** A published row's upload key ("1<cid>"), or null. */
function uploadOf(row) {
  if (!row || row.cid == null || row.cid === "") return null;
  var k = (Number(row.type) === 2 ? "2" : "1") + String(row.cid);
  return UPLOAD.test(k) ? k : null;
}
/** A published row's track: a countdown row's s, a chart row's key (not "u<upload>"). */
function trackOf(row) {
  var s = row && (row.s || row.key);
  return s && !/^u/.test(String(s)) ? String(s) : null;
}

/**
 * The tags a row should show, by the fixes: its upload's, else its track's,
 * else its artist respelled; null when none applies or it shows them already.
 * The same rule as the site's (js/discover-fixes.js).
 * @param {{type?, cid?, a?, t?, s?, key?}} row
 * @param {Object<string, {a: string, t?: string}>} fixes
 * @returns {{a: string, t: string}|null}
 */
function fixFor(row, fixes) {
  if (!row || !fixes) return null;
  var up = uploadOf(row), tr = trackOf(row);
  var f = (up && fixes[up]) || (tr && fixes["s" + tr]);
  var to = f && typeof f.a === "string" && typeof f.t === "string" ? { a: f.a, t: f.t } : null;
  if (!to && typeof row.a === "string") {
    var ak = artistKey(row.a), af = ak && fixes[ak];
    if (af && typeof af.a === "string") to = { a: af.a, t: String(row.t || "") };
  }
  if (!to || (to.a === row.a && to.t === row.t)) return null;
  return to;
}

function read(c, path) { return c.db().ref(path).once("value").then(function(s) { return s.val(); }); }
function write(c, updates) {
  var paths = Object.keys(updates);
  var chain = Promise.resolve();
  for (var i = 0; i < paths.length; i += BATCH) {
    (function(part) {
      chain = chain.then(function() {
        var u = {};
        part.forEach(function(p) { u[p] = updates[p]; });
        return c.db().ref().update(u);
      });
    })(paths.slice(i, i + BATCH));
  }
  return chain.then(function() { return paths.length; });
}

/** The tracks of some uploads, by their names now (globalSongs): ["s<id>", {a, t}]. */
function tracksOf(c, keys) {
  return Promise.all(keys.map(function(k) { return read(c, "globalTracks/" + k + "/song").catch(function() { return null; }); })).then(function(ids) {
    var seen = {};
    ids = ids.filter(function(id) { return id && TRACK.test(String(id)) && !seen[id] && (seen[id] = true); });
    return Promise.all(ids.map(function(id) {
      return Promise.all([read(c, "globalSongs/" + id + "/artist"), read(c, "globalSongs/" + id + "/title")]).then(function(v) {
        return typeof v[0] === "string" && v[0] && typeof v[1] === "string" ? ["s" + id, { a: v[0], t: v[1] }] : null;
      }, function() { return null; });
    }));
  }).then(function(list) { return list.filter(Boolean); });
}

/**
 * A fix (lib/discover.js retag): its uploads' new tags, the artist it
 * respelled, and a moment later its tracks' new names.
 * @param {Object<string, {artist?: string, title?: string}>} changes - by upload key, and "a:<old artist>" for a respelling
 */
function record(c, changes) {
  var now = c.now(), updates = {}, uploads = [];
  Object.keys(changes || {}).forEach(function(k) {
    var ch = changes[k] || {};
    if (typeof ch.artist !== "string" || !ch.artist) return;
    if (UPLOAD.test(k) && uploads.length < MAX_UPLOADS) {
      uploads.push(k);
      updates["discover/fixes/" + k] = { a: ch.artist, t: String(ch.title || ""), at: now };
    } else if (k.indexOf("a:") === 0 && k.slice(2) !== ch.artist) {
      var ak = artistKey(k.slice(2));
      if (ak) updates["discover/fixes/" + ak] = { a: ch.artist, at: now };
    }
  });
  if (!Object.keys(updates).length) return Promise.resolve(0);
  return write(c, updates).then(function(n) {
    return c.wait(SONGS_AFTER_MS).then(function() { return tracksOf(c, uploads.slice(0, MAX_SONGS)); }).then(function(tracks) {
      var more = {};
      tracks.forEach(function(e) { more["discover/fixes/" + e[0]] = Object.assign(e[1], { at: c.now() }); });
      return write(c, more).then(function(m) { return n + m; });
    });
  }).catch(function(err) {
    c.log("tag fixes: couldn't note a fix (" + (err && err.message) + ")");
    return 0;
  });
}

/** Put the fixes on one published value's rows: its updates (fields only). */
function patch(path, value, fixes, eachRow, updates) {
  var n = 0;
  eachRow(value, function(row, at) {
    var to = fixFor(row, fixes);
    if (!to) return;
    if (to.a !== row.a) updates[path + at + "/a"] = to.a;
    if (to.t !== row.t) updates[path + at + "/t"] = to.t;
    n++;
  });
  return n;
}

/** Every chart (all periods, all-time) and every year's countdown, with the fixes on: how many rows changed. */
function patchAll(c, fixes) {
  return read(c, "discover/chartIds").then(function(ids) {
    var paths = ["discover/charts/all/all"];
    Object.keys(ids || {}).forEach(function(period) {
      Object.keys(ids[period] || {}).forEach(function(id) { paths.push("discover/charts/" + period + "/" + id); });
    });
    paths.push("countdown/years");
    var updates = {}, rows = 0;
    // one at a time: a few KB each
    return paths.reduce(function(p, path) {
      return p.then(function() { return read(c, path); }).then(function(v) { if (v) rows += patch(path, v, fixes, c.eachRow, updates); });
    }, Promise.resolve()).then(function() { return write(c, updates); }).then(function() { return rows; });
  });
}

/**
 * The uploads' fixes on the copies that play in their place, one at a time.
 * A copy fixed itself since keeps its own; one done here is noted in
 * discover/fixes too, so it isn't looked at again.
 * @returns {Promise<number>} the copies fixed
 */
function fixCopies(c, fixes) {
  var n = 0;
  return Object.keys(fixes).filter(function(k) { return UPLOAD.test(k) && fixes[k] && fixes[k].t; }).reduce(function(p, k) {
    var f = fixes[k];
    var own = function(copy) { return !!fixes[copy] && Number(fixes[copy].at) >= Number(f.at); };
    return p.then(function() { return tagCopies.staleCopy(function(path) { return read(c, path); }, k, f.a, f.t, own); }).then(function(copy) {
      if (!copy) return;
      var updates = tagCopies.tagsUpdate(copy.k, f.a, f.t);
      updates["discover/fixes/" + copy.k] = fixes[copy.k] = { a: f.a, t: f.t, at: f.at };
      return c.db().ref().update(updates).then(function() { n++; });
    });
  }, Promise.resolve()).then(function() {
    if (n) c.log("tag fixes: " + n + " copies that play in a fixed song's place given its tags");
    return n;
  });
}

/**
 * Daily: new fixes go on everything published; fixes the library has been
 * rebuilt with (or older than 30 days) are let go.
 * @returns {Promise<{fixes: number, rows: number, dropped: number}>}
 */
function sweep(c) {
  return Promise.all([read(c, "discover/fixes"), read(c, "discoverCache/fixesSwept"), read(c, "discover/lib/meta/at")]).then(function(got) {
    var fixes = got[0] || {}, swept = Number(got[1]) || 0, libAt = Number(got[2]) || 0;
    var newest = 0;
    Object.keys(fixes).forEach(function(k) { newest = Math.max(newest, Number(fixes[k] && fixes[k].at) || 0); });
    var work = newest > swept ? fixCopies(c, fixes).then(function() { return patchAll(c, fixes); }) : Promise.resolve(0);
    return work.then(function(rows) {
      var now = c.now(), updates = {}, dropped = 0;
      if (newest > swept) updates["discoverCache/fixesSwept"] = newest;
      Object.keys(fixes).forEach(function(k) {
        var at = Number(fixes[k] && fixes[k].at) || 0;
        if ((libAt && at < libAt - LIB_MARGIN) || now - at > KEEP_MS) { updates["discover/fixes/" + k] = null; dropped++; }
      });
      return write(c, updates).then(function() {
        if (rows || dropped) c.log("tag fixes: " + rows + " published rows fixed, " + dropped + " fixes the library has now let go");
        return { fixes: Object.keys(fixes).length, rows: rows, dropped: dropped };
      });
    });
  });
}

/**
 * @param {object} deps
 * @param {function(): any} deps.db - firebase.database()
 * @param {function(): number} deps.now
 * @param {Function} deps.eachRow - lib/discover.js eachRow
 * @param {function(number): Promise<void>} [deps.wait]
 * @param {Function} [deps.log]
 */
function createTagFixes(deps) {
  var c = {
    db: deps.db, now: deps.now, eachRow: deps.eachRow, log: deps.log || function() {},
    // (a timer that never keeps the bot, or a test, from exiting)
    wait: deps.wait || function(ms) { return new Promise(function(r) { var t = setTimeout(r, ms); if (t.unref) t.unref(); }); }
  };
  return {
    record: function(changes) { return record(c, changes); },
    sweep: function() { return sweep(c); }
  };
}

module.exports = { createTagFixes: createTagFixes, fixFor: fixFor, artistKey: artistKey };
