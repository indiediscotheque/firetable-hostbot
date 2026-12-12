// The room's tags (globalTracks) as the play history reads them: whole every
// TRACKS_FULL_DAYS (28, as the playlists), with --full, or when the history is
// new; in between, only the uploads that can have changed since the last run.
//
// What it costs: the database bills every byte it sends, and globalTracks is
// over 130,000 uploads (about 20 MB). Between full reads a run asks for:
//   - the uploads played since (the bot stamps last_play_date on every play,
//     new uploads included): one query on the index firebase-rules.json keeps
//   - the uploads mods fixed since (tagLog, indexed by "at"): one read each
// What's read replaces what the history had for those uploads; the rest stays
// as the last run read it. Copies the bot respelled after a fix (lib/spread-
// tags.js) are read again at the next full read, and a publish never writes
// over them meanwhile: its guard (mod-fixes.js changedSince) reads the live
// tags of every upload it would retag. Uploads taken out of the room's tags
// are let go at full reads only.
// Until the index is published, every run reads it whole, as before.
"use strict";
var store = require("./store");

var TRACKS_FULL_DAYS = 28;
var MARGIN_MS = 10 * 60000; // a clock between here and the database's that's a little off misses nothing
var STATE = "fb:globalTracks:read";

// The room's tags are what they are now: an upload taken out of globalTracks
// (by a publish, or by hand) leaves its old tags behind in the history unless
// they're let go. Only the tags go: its first and last plays were plays, and
// stay. Not done on a read that came back much smaller than what the history
// has (a failed read).
function pruneGone(db, source, node) {
  var keep = new Set(Object.keys(node || {}));
  var rows = db.prepare("SELECT id, ref FROM obs WHERE source = ? AND role = 'tag'").all(source);
  var known = new Set(rows.map(function(r) { return String(r.ref).split(/[:/]/)[0]; }));
  if (!keep.size || keep.size < known.size * 0.9) return 0;
  var del = db.prepare("DELETE FROM obs WHERE id = ?");
  return store.tx(db, function() {
    var n = 0;
    rows.forEach(function(r) { if (!keep.has(String(r.ref).split(/[:/]/)[0])) { del.run(r.id); n++; } });
    return n;
  });
}

/** Whether this run reads the whole of globalTracks; else from when. */
function plan(db, now, full) {
  var last = store.getState(db, STATE);
  var have = db.prepare("SELECT 1 FROM obs WHERE source = 'fb:globalTracks' LIMIT 1").get();
  if (full || !have || !last || !last.full || now - last.full > TRACKS_FULL_DAYS * 86400000) return { full: true, last: last };
  return { full: false, since: last.at - MARGIN_MS, last: last };
}

/** Every upload, a page at a time. */
async function whole(c, log) {
  var node = {};
  await c.getPaged("globalTracks", 20000, function(page) { Object.assign(node, page); log("  globalTracks: " + Object.keys(node).length + "..."); });
  return node;
}

/** The uploads played or fixed since `since`. */
async function changed(c, since) {
  var node = (await c.get("globalTracks", { orderBy: JSON.stringify("last_play_date"), startAt: String(since) })) || {};
  var played = Object.keys(node).length;
  var fixes = (await c.get("tagLog", { orderBy: JSON.stringify("at"), startAt: String(since) })) || {};
  var keys = Array.from(new Set(Object.keys(fixes).map(function(k) { return fixes[k] && fixes[k].k; })))
    .filter(function(k) { return typeof k === "string" && k && !/[.#$[\]/]/.test(k) && !(k in node); });
  for (var i = 0; i < keys.length; i += 25) {
    await Promise.all(keys.slice(i, i + 25).map(async function(k) {
      var v = await c.get("globalTracks/" + k);
      if (v) node[k] = v;
    }));
  }
  return { node: node, played: played, fixed: keys.length };
}

/**
 * Read globalTracks for this run.
 * @param {*} db - the history's database
 * @param {{get: Function, getPaged: Function}} c - the room's database
 * @param {{full?: boolean}} opts
 * @param {function(string): void} log
 * @returns {Promise<{node: Object, full: boolean, done: function(): number}>} done: call once what was read is
 *   kept; after a full read it lets go of the tags of uploads no longer there, and says how many
 */
async function readTracks(db, c, opts, log) {
  var now = Date.now();
  var p = plan(db, now, opts.full);
  var node = null;
  if (!p.full) {
    try {
      var got = await changed(c, p.since);
      node = got.node;
      log("  globalTracks: " + got.played + " uploads played and " + got.fixed + " more fixed since the last run (all of them again within " + TRACKS_FULL_DAYS + " days)");
    } catch (e) {
      if (!e.refused) throw e;
      log("  globalTracks: reading it whole (publish firebase-rules.json for its last_play_date index: " + e.message.slice(0, 120) + ")");
    }
  }
  var full = node === null;
  if (full) node = await whole(c, log);
  return {
    node: node,
    full: full,
    done: function() {
      store.setState(db, STATE, { at: now, full: full ? now : p.last.full });
      return full ? pruneGone(db, "fb:globalTracks", node) : 0;
    }
  };
}

module.exports = { readTracks: readTracks, plan: plan, pruneGone: pruneGone, TRACKS_FULL_DAYS: TRACKS_FULL_DAYS };
