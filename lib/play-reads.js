// Discover's reads of the play log (lib/discover.js): the plays in a span,
// from the cheapest place that has them.
//
//   - the last 70 days: from memory (lib/playlog-window.js), nothing read
//   - older (the year's chart, theme nights over 400 days, fires since
//     November 2026): read once a day and shared by the day's jobs for 15
//     minutes
//
// What it costs: the database bills every byte it sends, and the older span is
// most of a year of plays. With the window on disk (CACHE_DIR), the older span
// is kept there too (playlog-archive.json): only the bot writes playLog, and
// only adds to it, so plays older than the window never change. Each day then
// downloads only the day that just left the window, instead of the whole span
// again. A copy that's missing, unreadable or from another database is ignored,
// and the span is read whole and saved again.
"use strict";
var fs = require("fs");
var path = require("path");

var DAY = 86400000;
var ARCHIVE_DAYS = 400; // the daily jobs' widest span (theme nights)
var ARCHIVE_KEEP_MS = 15 * 60 * 1000; // an older span read once serves the day's jobs this long
var FILE_VERSION = 1;

/**
 * The older plays kept on disk: one span [from, to) of plays, oldest first.
 * Asked for a span, it reads from the database only what the copy lacks
 * (before its start, after its end), and saves the wider span.
 * @param {string} file
 * @param {string} source - the database's address: another's copy is ignored
 * @param {function(number, number): Promise<Array>} readPlays - the database's plays in [from, to)
 * @param {Function} log
 * @returns {function(number, number): Promise<Array>}
 */
function diskArchive(file, source, readPlays, log) {
  var load = function() {
    return fs.promises.readFile(file, "utf8").then(function(text) {
      var a = JSON.parse(text);
      var ok = a && a.v === FILE_VERSION && a.source === source && typeof a.from === "number" && typeof a.to === "number" && Array.isArray(a.plays);
      return ok ? a : null;
    }).catch(function() { return null; });
  };
  var save = function(a) {
    var tmp = file + ".tmp";
    return fs.promises.mkdir(path.dirname(file), { recursive: true })
      .then(function() { return fs.promises.writeFile(tmp, JSON.stringify(a)); })
      .then(function() { return fs.promises.rename(tmp, file); })
      .catch(function(err) { log("discover: couldn't save the older plays to disk (" + (err && err.message) + ")"); });
  };
  return function(from, to) {
    return load().then(function(a) {
      // what the copy lacks: all of it, or what's before its start and after its end
      if (!a || to < a.from || from > a.to) a = { v: FILE_VERSION, source: source, from: from, to: from, plays: [] };
      var before = from < a.from ? readPlays(from, a.from) : Promise.resolve([]);
      var after = to > a.to ? readPlays(a.to, to) : Promise.resolve([]);
      return Promise.all([before, after]).then(function(v) {
        var grew = v[0].length || v[1].length || from < a.from || to > a.to;
        a.plays = v[0].concat(a.plays, v[1]);
        a.from = Math.min(a.from, from);
        a.to = Math.max(a.to, to);
        if (grew) log("discover: older plays from disk (" + (a.plays.length - v[0].length - v[1].length) + "), " + (v[0].length + v[1].length) + " read");
        return (grew ? save(a) : Promise.resolve()).then(function() {
          return a.plays.filter(function(e) { return e && e.w >= from && e.w < to; });
        });
      });
    });
  };
}

/**
 * @param {object} deps
 * @param {object} deps.db - firebase.database()
 * @param {function(): number} deps.now
 * @param {object} [deps.playLog] - a playLogWindow (its `disk` says where it keeps its copy)
 * @param {Function} [deps.log]
 * @returns {{between: function(number, number): Promise<Array>}}
 *   between(from, to): the playLog entries in [from, to), oldest first
 */
function createPlayReads(deps) {
  var db = deps.db;
  var log = deps.log || function() {};
  var readPlays = function(from, to) {
    return db.ref("playLog").orderByChild("w").startAt(from).endAt(to - 1).once("value").then(function(snap) {
      var out = [];
      snap.forEach(function(c) { out.push(c.val()); });
      return out;
    });
  };
  var disk = deps.playLog && deps.playLog.disk;
  // plays older than the window: from disk when the window keeps a copy there
  var readOlder = disk ? diskArchive(path.join(disk.dir, "playlog-archive.json"), disk.source, readPlays, log) : readPlays;

  // [from, to): the part the window holds comes from memory, so only what's
  // older is downloaded (the window's 70 days were already, at start)
  var archiveRead = function(from, to) {
    var reach = deps.playLog && deps.playLog.reaches ? deps.playLog.reaches() : Promise.resolve(null);
    return reach.then(function(edge) {
      if (edge == null || edge <= from || edge >= to) return readPlays(from, to);
      return Promise.all([readOlder(from, edge), deps.playLog.between(edge, to)]).then(function(v) {
        return v[1] ? v[0].concat(v[1]) : readPlays(edge, to).then(function(rest) { return v[0].concat(rest); });
      });
    });
  };
  // a span older than the window: the widest the day's jobs need, read once
  // and shared by them (the year's chart, theme nights and fires all at once)
  var archive = null; // {from, at, plays: Promise<Array>}
  var olderPlays = function(from) {
    var t = deps.now();
    if (archive && archive.from <= from && t - archive.at < ARCHIVE_KEEP_MS) return archive.plays;
    var start = Math.min(from, t - ARCHIVE_DAYS * DAY);
    var mine = { from: start, at: t, plays: null };
    mine.plays = archiveRead(start, t + 1).catch(function(err) {
      if (archive === mine) archive = null;
      throw err;
    });
    archive = mine;
    // let it go once the day's jobs are done with it
    var timer = setTimeout(function() { if (archive === mine) archive = null; }, ARCHIVE_KEEP_MS);
    if (timer && timer.unref) timer.unref();
    return mine.plays;
  };

  return {
    between: function(from, to) {
      if (!deps.playLog) return readPlays(from, to);
      return deps.playLog.between(from, to).then(function(got) {
        if (got) return got;
        return olderPlays(from).then(function(all) {
          return all.filter(function(e) { return e && e.w >= from && e.w < to; });
        });
      });
    }
  };
}

module.exports = { createPlayReads: createPlayReads, ARCHIVE_DAYS: ARCHIVE_DAYS };
