// Write only what changed in a value the bot publishes again and again (the
// week's chart and the night's theme after every song, the stage summary a few
// times a song).
//
// What it costs: the database bills every byte it sends, and a write is sent
// to everyone following that path as written: setting a whole 8 KB chart sends
// 8 KB to every browser with Discover open, even when one song moved up a
// place. Written as the leaves that changed ("…/rows/3/plays": 5), only those
// are sent. Browsers following the path get the same value either way (the
// SDK and the REST stream both apply a partial write to what they hold).
//
// It remembers what it last wrote to each path, so it must be the only writer
// of that path's content: another write there (a tag fix's rows/3/a) is fine,
// since the next diff writes that field again if it differs. Nothing is
// remembered until a write succeeds, a failed write is forgotten (the next one
// is whole), and each path's writes go one at a time, so two diffs never
// start from the same value.
"use strict";

var isObj = function(v) { return v !== null && typeof v === "object"; };
// as the database holds it: no undefined, no empty objects
var norm = function(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); };

function walk(path, before, after, out) {
  var gone = function(v) { return v === null || v === undefined || (isObj(v) && !Object.keys(v).length); };
  if (gone(before) && gone(after)) return;
  if (!isObj(before) || !isObj(after) || Array.isArray(before) !== Array.isArray(after)) {
    if (JSON.stringify(before) !== JSON.stringify(after)) out[path] = gone(after) ? null : after;
    return;
  }
  var keys = new Set(Object.keys(before).concat(Object.keys(after)));
  keys.forEach(function(k) { walk(path + "/" + k, before[k], after[k], out); });
}

/**
 * The multi-path update that turns `before` into `after` at `path`: one entry
 * per changed leaf (null where something went). Empty when they're the same.
 * @param {string} path
 * @param {*} before
 * @param {*} after
 * @returns {Object<string, *>}
 */
function changedPaths(path, before, after) {
  var out = {};
  walk(path, norm(before), norm(after), out);
  return out;
}

/**
 * @returns {{write: function(string, *, function(Object<string, *>): Promise<any>): Promise<any>, update: function(object, Object<string, *>, function(string): boolean): Promise<void>, forget: function(string): void}}
 *   write(path, value, send): sends `value` to `path` as `send(updates)`, a
 *   multi-path update (whole the first time, or when that's smaller; else
 *   the changed leaves). `send` may add other paths to the same update.
 */
function createDiffWriter() {
  var last = new Map(); // path -> JSON of what it holds
  var queue = new Map(); // path -> the write in flight

  var updatesFor = function(path, value) {
    var whole = {};
    whole[path] = value;
    if (!last.has(path)) return whole;
    var diff = changedPaths(path, JSON.parse(last.get(path)), value);
    return JSON.stringify(diff).length < JSON.stringify(whole).length ? diff : whole;
  };

  var write = function(path, value, send) {
    var v = norm(value);
    var run = function() {
      return Promise.resolve(send(updatesFor(path, v))).then(function(r) {
        last.set(path, JSON.stringify(v));
        return r;
      }, function(err) {
        last.delete(path); // what it holds now is unknown: whole next time
        throw err;
      });
    };
    var mine = (queue.get(path) || Promise.resolve()).then(run, run);
    queue.set(path, mine);
    var done = function() { if (queue.get(path) === mine) queue.delete(path); };
    mine.then(done, done);
    return mine;
  };

  /**
   * One multi-path update, with the paths `pick` chooses sent as the parts
   * that changed; the rest go with the first write. A path set to null is
   * forgotten (the next value there is written whole).
   * @param {object} db - firebase.database()
   * @param {Object<string, *>} updates
   * @param {function(string): boolean} pick
   * @returns {Promise<void>}
   */
  var update = function(db, updates, pick) {
    var diffed = Object.keys(updates).filter(function(p) { return updates[p] !== null && pick(p); });
    var rest = Object.assign({}, updates);
    diffed.forEach(function(p) { delete rest[p]; });
    Object.keys(rest).forEach(function(p) { if (rest[p] === null) last.delete(p); });
    var send = function(part) {
      var all = Object.assign({}, rest, part);
      rest = {};
      return db.ref().update(all);
    };
    return diffed.reduce(function(chain, p) {
      return chain.then(function() { return write(p, updates[p], send); });
    }, Promise.resolve()).then(function() {
      if (Object.keys(rest).length) return send({});
    });
  };

  return { write: write, update: update, forget: function(path) { last.delete(path); } };
}

module.exports = { changedPaths: changedPaths, createDiffWriter: createDiffWriter };
