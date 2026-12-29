// The playlists the swap search looks through track by track (lib/swaps.js):
// those with a format set, where every track that doesn't fit gets a copy
// that does. Reading them whole every night was most of what a night's run
// downloaded (the database bills what it sends): thousands of tracks looked
// at the night before, for the few added since.
//
//   - once every FULL_DAYS a list is read whole, and when its format has
//     changed, or it hasn't been read before
//   - the nights between, only its flagged tracks (their index) and those
//     added after the last one seen (a new track's key sorts after the rest)
//   - a person whose lists aren't done (a song still waits for a search) is
//     read whole again next time, so nothing waiting is lost sight of
// What's known is kept on disk (lib/disk-copy.js), so a restart doesn't read
// them all again. A track swapped or changed in place is seen at the next
// whole read, a week at most.
"use strict";

var FULL_DAYS = 7;
var FORGET_DAYS = 60;
var DAY = 86400000;

/** A list's own path ("queues/<uid>", "playlists/<uid>/<list>/list"), the same after a restart. */
function pathOf(ref) { return ref.toString().replace(/^https?:\/\/[^/]*\//, ""); }

/**
 * @param {Object} deps
 * @param {function(): number} deps.now
 * @param {function(Object): Promise<Array<{key: string, track: Object}>>} deps.flagged - a list's flagged tracks (lib/flagged.js)
 * @param {{read: function(): *, write: function(*): *}} [deps.copy] - lib/disk-copy.js
 */
function createWholeLists(deps) {
  /** @type {Object<string, {f: string, at: number, last: string|null}>|null} */
  var known = null; // path -> the format it was read for, when it was read whole, the last key seen
  var pending = {}; // uid -> {path: what to remember once they're done}
  var load = function() { return known || (known = (deps.copy && deps.copy.read()) || {}); };

  /** Tracks as [{key, track}], in the list's order. */
  var rows = function(query) {
    return query.once("value").then(function(snap) {
      var out = [];
      snap.forEach(function(c) { out.push({ key: c.key, track: c.val() }); });
      return out;
    });
  };

  return {
    /**
     * The tracks of a list to look at now.
     * @param {{uid: string, ref: Object, format: string}} l
     * @param {boolean} [full] - all of them, whatever's known
     * @returns {Promise<Array<{key: string, track: Object}>>}
     */
    read: function(l, full) {
      var path = pathOf(l.ref), was = load()[path], t = deps.now();
      var whole = full || !was || was.f !== l.format || !was.last || !(t - was.at < FULL_DAYS * DAY);
      var added = rows(whole ? l.ref : l.ref.orderByKey().startAfter(was.last));
      return Promise.all([added, whole ? [] : deps.flagged(l.ref)]).then(function(got) {
        var fresh = got[0], seen = new Set(fresh.map(function(r) { return r.key; }));
        var last = fresh.length ? fresh[fresh.length - 1].key : whole ? null : was.last;
        (pending[l.uid] = pending[l.uid] || {})[path] = { f: l.format, at: whole ? t : was.at, last: last };
        return got[1].filter(function(r) { return !seen.has(r.key); }).concat(fresh);
      });
    },
    /**
     * A run is over: remember the lists of whoever is done, forget those of
     * whoever isn't (read whole next time).
     * @param {*} done - uid -> when, or 0 when something of theirs still waits
     */
    finish: function(done) {
      var uids = Object.keys(pending);
      if (!uids.length) return;
      uids.forEach(function(uid) {
        Object.keys(pending[uid]).forEach(function(path) {
          if (done[uid]) load()[path] = pending[uid][path]; else delete load()[path];
        });
      });
      pending = {};
      Object.keys(known || {}).forEach(function(path) { if (deps.now() - known[path].at > FORGET_DAYS * DAY) delete known[path]; }); // lists that are gone
      if (deps.copy) deps.copy.write(known);
    }
  };
}

module.exports = { createWholeLists: createWholeLists, FULL_DAYS: FULL_DAYS };
