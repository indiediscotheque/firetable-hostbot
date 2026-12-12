// The bot's name index (lib/name-refs.js), kept up to date by each publish.
//
// A mod's tag fix reads only the records filed under its artist in
// globalNameRefs. A publish renames songs and uploads, so the bot used to
// treat the index as out of date after every publish and build it again from
// a read of globalTracks, globalSongs and globalWorks whole (over 50 MB, which
// the database bills) at the next fix. The publish already knows every
// name it leaves in the library, so it files them itself:
//   - every upload the room has tags for (as this run read them, or as it
//     retagged them), every track (globalSongs) and every song (globalWorks)
//     under each artist its tags name (lib/retag.js nameKeys, the bot's rule)
//   - only what it hasn't sent before: what was sent is kept in the history's
//     own database (name_refs_sent), so a weekly run writes a few hundred
//     entries, not the whole index
//   - only additions: an entry the bot added meanwhile stays, and one that no
//     longer names its artist is harmless (the fix reads the record)
//   - then globalNameRefsMeta.at, after globalSongsMeta.published_at, so the
//     bot knows the index has this publish in it
// With no index yet (or one of another build), it writes all of it and says
// which build it is. Writing costs nothing; only reading is billed.
"use strict";
var refs = require("../../lib/name-refs");

var SENT = "CREATE TABLE IF NOT EXISTS name_refs_sent (ref TEXT PRIMARY KEY)";

/** What a publish's updates leave at a path's artist and title: {artist, title}, null when it's removed, undefined when it doesn't write it. */
function written(updates, base) {
  if (base in updates) return updates[base] && typeof updates[base] === "object" ? updates[base] : null;
  if (!(base + "/artist" in updates)) return undefined;
  return { artist: updates[base + "/artist"], title: updates[base + "/title"] };
}

/**
 * The library's names as the publish leaves them: {tracks, songs, works} as
 * lib/name-refs.js buildIndex takes them.
 * @param {*} db - the history's database (tools/history/store.js)
 * @param {Object<string, *>} updates - what the publish writes
 */
function libraryOf(db, updates) {
  var lib = { tracks: {}, songs: {}, works: {} };
  db.prepare("SELECT type, cid, artist, title FROM uploads WHERE artist IS NOT NULL").all().forEach(function(u) {
    var key = u.type + "" + u.cid;
    var w = written(updates, "globalTracks/" + key);
    if (w === null) return; // taken out of the room's tags
    lib.tracks[key] = w || { artist: u.artist, title: u.title || "" };
  });
  Object.keys(updates).forEach(function(p) {
    var m = /^global(Songs|Works|Tracks)\/([^/]+)(?:\/artist)?$/.exec(p);
    if (!m) return;
    var node = m[1] === "Songs" ? lib.songs : m[1] === "Works" ? lib.works : lib.tracks;
    var w = written(updates, "global" + m[1] + "/" + m[2]);
    if (w && typeof w.artist === "string" && w.artist) node[m[2]] = w;
  });
  return lib;
}

/** Each index entry as one path: {"globalNameRefs/<artist>/<code>": true}. */
function entriesOf(lib) {
  var index = refs.buildIndex(lib);
  var out = {};
  Object.keys(index).forEach(function(sk) {
    Object.keys(index[sk]).forEach(function(code) { out["globalNameRefs/" + sk + "/" + code] = true; });
  });
  return out;
}

/**
 * File what this publish leaves in the library in the bot's name index.
 * Never stops the publish: if it can't, the bot builds the index itself.
 * @param {*} db - the history's database
 * @param {{get: Function, update: Function}} c - the room's database (tools/history/firebase.js)
 * @param {Object<string, *>} updates - what the publish wrote
 * @param {function(string): void} log
 * @param {function(*, Object, function(string): void, boolean=): Promise<string[]>} writeAll - tools/history/publish.js
 * @returns {Promise<number>} how many entries it sent
 */
async function keep(db, c, updates, log, writeAll) {
  db.exec(SENT);
  var store = require("./store");
  if (store.getState(db, "nameRefs:v") !== refs.VERSION) {
    db.exec("DELETE FROM name_refs_sent");
    store.setState(db, "nameRefs:v", refs.VERSION);
  }
  var meta = await c.get("globalNameRefsMeta");
  var whole = !meta || meta.v !== refs.VERSION; // no index of this build: all of it
  var all = entriesOf(libraryOf(db, updates));
  var has = db.prepare("SELECT 1 FROM name_refs_sent WHERE ref = ?");
  var send = {};
  Object.keys(all).forEach(function(p) { if (whole || !has.get(p)) send[p] = true; });
  var n = Object.keys(send).length;
  var skipped = n ? await writeAll(c, send, log, n > 50000) : [];
  if (skipped.length) {
    log("  name index: the database refused " + skipped.length + " entries (publish firebase-rules.json); the bot builds it itself");
    return n - skipped.length;
  }
  await c.update(whole ? { globalNameRefsMeta: { v: refs.VERSION, at: { ".sv": "timestamp" } } } : { "globalNameRefsMeta/at": { ".sv": "timestamp" } });
  var add = db.prepare("INSERT OR IGNORE INTO name_refs_sent (ref) VALUES (?)");
  store.tx(db, function() { Object.keys(send).forEach(function(p) { add.run(p); }); });
  log("  name index: " + n.toLocaleString("en-US") + " entries filed" + (whole ? " (the whole index, build " + refs.VERSION + ")" : "") + ", so tag fixes don't read the whole library");
  return n;
}

module.exports = { keep: keep, libraryOf: libraryOf, entriesOf: entriesOf };
