// The play log's recent weeks, kept in memory for Discover (lib/discover.js):
// one listener downloads them once at start, then only each new play, so the
// chart after every song and the day's jobs read nothing they already hold.
//
// What it costs: the database bills every byte it sends, and 70 days of plays
// are a few MB. With `file`, the window is also kept on disk (written a few
// minutes after each new play), and a restart reads only the plays since the
// copy was saved, a few KB. Only the bot writes playLog, and only adds to it
// (app.js logPlay), so a saved play never goes out of date. A copy that's
// missing, unreadable, from another database or doesn't reach back far
// enough is ignored, and the whole window is read as before.
"use strict";
var fs = require("fs");
var path = require("path");

var DAY = 86400000;
var WINDOW_DAYS = 70; // this week and last, this month and last, recent theme nights
var FILE_VERSION = 1;
var OVERLAP = 6 * 3600000; // read again from a little before the copy's last play (a play is logged when its song ends)
var SAVE_DELAY = 5 * 60000;

/**
 * The plays a saved copy holds from `covered` on, and where to read from after
 * them; null when it can't be used.
 * @param {string} file
 * @param {number} covered - the oldest play the window keeps
 * @param {string} source - the database it must be from
 * @returns {{plays: Array<Array<any>>, from: number}|null}
 */
function loadSaved(file, covered, source) {
  var saved;
  try { saved = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return null; }
  if (!saved || saved.v !== FILE_VERSION || saved.source !== source || typeof saved.covered !== "number" || saved.covered > covered || !Array.isArray(saved.plays)) return null;
  var last = 0;
  var plays = saved.plays.filter(function(p) {
    var ok = Array.isArray(p) && typeof p[0] === "string" && p[1] && typeof p[1].w === "number" && p[1].w >= covered;
    if (ok && p[1].w > last) last = p[1].w;
    return ok;
  });
  return { plays: plays, from: Math.max(covered, last - OVERLAP) };
}

/**
 * Writes the window to `file` (a temporary file, then renamed, so a crash
 * never leaves half of one) at most once per `delay`.
 * @returns {{soon: function(): void, now: function(): Promise<boolean>}}
 */
function createSaver(file, snapshot, delay, log) {
  var timer = null;
  var writing = Promise.resolve(true);
  var save = function() {
    timer = null;
    writing = writing.then(function() {
      var tmp = file + ".tmp";
      return fs.promises.mkdir(path.dirname(file), { recursive: true })
        .then(function() { return fs.promises.writeFile(tmp, JSON.stringify(snapshot())); })
        .then(function() { return fs.promises.rename(tmp, file); })
        .then(function() { return true; }, function(err) {
          if (log) log("discover: couldn't save the play log to disk (" + (err && err.message) + ")");
          return false;
        });
    });
    return writing;
  };
  return {
    soon: function() {
      if (timer) return;
      timer = setTimeout(save, delay);
      if (timer.unref) timer.unref();
    },
    now: function() {
      if (timer) clearTimeout(timer);
      return save();
    }
  };
}

/**
 * The last `days` of playLog, kept in memory by one listener: downloaded once
 * at start, then only each new play. Entries older than the window are let
 * go as time passes.
 * @param {object} db - firebase.database()
 * @param {object} [opts]
 * @param {number} [opts.days] - how far back it keeps (default 70)
 * @param {function(): number} [opts.now]
 * @param {function(string): void} [opts.log]
 * @param {string} [opts.file] - where to keep a copy on disk, so a restart reads only what's new
 * @param {string} [opts.source] - the database's address: a copy from another database is ignored
 * @param {Object<string, string|undefined>} [opts.env] - the bot's settings, for both: CACHE_DIR (default cache/
 *   beside app.js) and FIREBASE_DB
 * @param {number} [opts.saveDelay] - how long after a new play the copy is written (default 5 minutes)
 * @returns {{between: function(number, number): Promise<Array|null>, reaches: function(): Promise<number|null>, ready: Promise<boolean>, size: function(): number, save: function(): Promise<boolean>, disk: {dir: string, source: string}|null}}
 *   between(from, to): the plays in [from, to), oldest first, or null when the
 *   window doesn't reach back to `from` (or couldn't be read): read those instead
 */
function playLogWindow(db, opts) {
  opts = Object.assign({}, opts);
  if (opts.env) {
    opts.file = opts.file || path.join(opts.env.CACHE_DIR || path.join(__dirname, "..", "cache"), "playlog-window.json");
    opts.source = opts.source || opts.env.FIREBASE_DB || "";
  }
  var now = opts.now || Date.now;
  var keep = (opts.days || WINDOW_DAYS) * DAY;
  var covered = now() - keep; // the oldest play it still holds
  var byKey = new Map();
  var sorted = null;
  var saved = opts.file ? loadSaved(opts.file, covered, opts.source || "") : null;
  if (saved) saved.plays.forEach(function(p) { byKey.set(p[0], p[1]); });
  var query = db.ref("playLog").orderByChild("w").startAt(saved ? saved.from : covered);
  var saver = opts.file ? createSaver(opts.file, function() {
    return { v: FILE_VERSION, source: opts.source || "", covered: covered, plays: Array.from(byKey.entries()) };
  }, opts.saveDelay || SAVE_DELAY, opts.log) : null;
  var put = function(snap) {
    var v = snap.val();
    if (v && typeof v.w === "number") byKey.set(snap.key, v); else byKey.delete(snap.key);
    sorted = null;
    if (!loaded) arrived++;
    else if (saver) saver.soon();
  };
  var loaded = false;
  var arrived = 0; // plays the first download brought
  var failed = false;
  query.on("child_added", put, function(err) {
    failed = true;
    if (opts.log) opts.log("discover: couldn't keep the play log in memory (" + (err && err.message) + "); reading it as needed");
  });
  query.on("child_changed", put);
  query.on("child_removed", function(snap) { if (byKey.delete(snap.key)) sorted = null; });
  // the same query, so this is answered from what the listener downloaded
  var ready = query.once("value").then(function() {
    loaded = true;
    if (opts.log && saved) opts.log("discover: play log from disk (" + saved.plays.length + " plays), " + arrived + " read since");
    if (saver && !failed) saver.soon();
    return true;
  }, function() { return false; });
  var prune = function() {
    var cutoff = now() - keep;
    if (cutoff - covered < DAY) return;
    byKey.forEach(function(v, k) { if (v.w < cutoff) byKey.delete(k); });
    covered = cutoff;
    sorted = null;
  };
  var list = function() {
    if (!sorted) {
      sorted = [];
      byKey.forEach(function(v, k) { sorted.push({ k: k, v: v }); });
      sorted.sort(function(a, b) { return a.v.w - b.v.w || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0); });
      sorted = sorted.map(function(x) { return x.v; });
    }
    return sorted;
  };
  return {
    ready: ready,
    between: function(from, to) {
      return ready.then(function(ok) {
        if (!ok || failed) return null;
        prune();
        if (from < covered) return null;
        return list().filter(function(e) { return e.w >= from && e.w < to; });
      });
    },
    // how far back it holds every play, or null when it can't be used
    reaches: function() {
      return ready.then(function(ok) {
        if (!ok || failed) return null;
        prune();
        return covered;
      });
    },
    size: function() { return byKey.size; },
    // where it keeps its copy (lib/play-reads.js keeps the older plays beside it), or null
    disk: opts.file ? { dir: path.dirname(opts.file), source: opts.source || "" } : null,
    // write the copy on disk now (when there's a file)
    save: function() { return saver && !failed ? saver.now() : Promise.resolve(false); }
  };
}

module.exports = { playLogWindow: playLogWindow, WINDOW_DAYS: WINDOW_DAYS, FILE_VERSION: FILE_VERSION };
