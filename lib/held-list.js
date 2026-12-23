// A big list the bot reads whole, works on for minutes, then writes back (the
// YOUTUBE MUSIC playlist, lib/ytmsync.js), without paying to be sent its own
// write.
//
// The database sends every write back to whoever is listening there, its
// writer included, and a transaction listens while it runs (and sends the
// list back twice over). Shuffling a 4.6 MB list in a transaction was a 9.2 MB
// download, every day (December 2026: measured in the emulator, and the same
// minute by minute in Google's counters). So:
//   - a listener holds the list from the read to the write: what changes
//     meanwhile (a track played, flagged or moved) comes in on its own, and
//     the write starts from the list as it is then
//   - a write that changes most of it lets go of the listener first, then
//     writes, in one go: nothing comes back
//   - one that changes a few tracks keeps it: only those come back, and a
//     sync an hour later (a catch-up) reads nothing
"use strict";

/** Past this share of its tracks written, the list costs less read again than sent back. */
var MOST = 0.5;

/** The children that differ, as an update (null: gone). */
function changes(before, after) {
  var out = {};
  Object.keys(after).forEach(function(k) {
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) out[k] = after[k];
  });
  Object.keys(before).forEach(function(k) { if (!(k in after)) out[k] = null; });
  return out;
}

/**
 * @param {Object} deps
 * @param {boolean} [deps.keep] - false: let go after every sync, whatever it wrote
 * @param {function(...*): void} deps.log
 */
function createHeldList(deps) {
  var held = null; // {ref, path, fn, snap}: what's listened to, and the list as it is now

  var letGo = function() {
    if (held) held.ref.off("value", held.fn);
    held = null;
  };

  /** The whole list (a snapshot), and hold on to it. */
  var read = function(ref) {
    var path = ref.toString();
    if (typeof ref.on === "function" && (!held || held.path !== path)) {
      letGo();
      var mine = { ref: ref, path: path, snap: null, fn: function(snap) { mine.snap = snap; } };
      held = mine;
      ref.on("value", mine.fn, function(err) {
        deps.log("couldn't follow a playlist (" + (err && err.message) + "); reading it again before it's saved");
        if (held === mine) held = null;
      });
    }
    return ref.once("value"); // the same place: answered from what the listener downloads
  };

  /**
   * Write the list back.
   * @param {Object} ref
   * @param {function((Object|null)): Object} change - the list as it is now -> as it should be
   * @returns {Promise<Object>} the list as written; rejects, with nothing changed, when it's refused
   */
  var write = function(ref, change) {
    var now = held && held.path === ref.toString() && held.snap ? Promise.resolve(held.snap) : ref.once("value");
    return now.then(function(snap) {
      // the newest: from here to the write nothing else runs
      if (held && held.path === ref.toString() && held.snap) snap = held.snap;
      var before = snap.val();
      var after = change(before);
      var todo = changes(before || {}, after);
      var n = Object.keys(todo).length;
      if (!n) return after;
      if (n > Object.keys(after).length * MOST) letGo();
      return ref.update(todo).then(function() { return after; });
    });
  };

  return { read: read, write: write, done: function() { if (deps.keep === false) letGo(); } };
}

module.exports = { createHeldList: createHeldList };
