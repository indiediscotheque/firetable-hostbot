// The play log's recent weeks, kept in memory for Discover (lib/discover.js):
// one listener downloads them once at start, then only each new play, so the
// chart after every song and the day's jobs read nothing they already hold.
// What it costs: the database bills every byte it sends.
"use strict";

var DAY = 86400000;
var WINDOW_DAYS = 70; // this week and last, this month and last, recent theme nights

/**
 * The last `days` of playLog, kept in memory by one listener: downloaded once
 * at start, then only each new play. Entries older than the window are let
 * go as time passes.
 * @param {object} db - firebase.database()
 * @param {object} [opts]
 * @param {number} [opts.days] - how far back it keeps (default 70)
 * @param {function(): number} [opts.now]
 * @param {function(string): void} [opts.log]
 * @returns {{between: function(number, number): Promise<Array|null>, reaches: function(): Promise<number|null>, ready: Promise<boolean>, size: function(): number}}
 *   between(from, to): the plays in [from, to), oldest first, or null when the
 *   window doesn't reach back to `from` (or couldn't be read): read those instead
 */
function playLogWindow(db, opts) {
  opts = opts || {};
  var now = opts.now || Date.now;
  var keep = (opts.days || WINDOW_DAYS) * DAY;
  var covered = now() - keep; // the oldest play it still holds
  var byKey = new Map();
  var sorted = null;
  var query = db.ref("playLog").orderByChild("w").startAt(covered);
  var put = function(snap) {
    var v = snap.val();
    if (v && typeof v.w === "number") byKey.set(snap.key, v); else byKey.delete(snap.key);
    sorted = null;
  };
  var failed = false;
  query.on("child_added", put, function(err) {
    failed = true;
    if (opts.log) opts.log("discover: couldn't keep the play log in memory (" + (err && err.message) + "); reading it as needed");
  });
  query.on("child_changed", put);
  query.on("child_removed", function(snap) { if (byKey.delete(snap.key)) sorted = null; });
  // the same query, so this is answered from what the listener downloaded
  var ready = query.once("value").then(function() { return true; }, function() { return false; });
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
    size: function() { return byKey.size; }
  };
}

module.exports = { playLogWindow: playLogWindow, WINDOW_DAYS: WINDOW_DAYS };
