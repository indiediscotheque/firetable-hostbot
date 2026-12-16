// The library's names by artist, so a mod's tag fix reads only what it can
// change (lib/spread-tags.js).
//
//   globalNameRefs/<artist key>/<code> = true
//       every track (code "t<upload>"), song ("s<id>") and work ("w<id>")
//       whose tags name that artist where a fix can reach it: the artist
//       field, its artists, and the featured artists and remixers in the
//       title (lib/retag.js nameKeys)
//   globalNameRefsMeta = {v, at}   which build, and when
//
// What it costs: the database bills every byte it sends, and globalTracks,
// globalSongs and globalWorks together are over 50 MB. A fix that respells an
// artist used to read all three; with the index it reads that artist's
// entries and their records, a few KB. Everything that names a record adds
// it: the bot (each play's upload, track and song, and every fix) and the
// play history's publish (tools/history/name-index.js, which then moves
// globalNameRefsMeta.at past globalSongsMeta/published_at). The index is built
// from one full read (what every such fix cost before) only when it's missing,
// of another build, 4 weeks old (a safety net), or older than a publish that
// couldn't file its names: the log says which. An entry that no longer names
// the artist is harmless: the fix reads the record and leaves it alone.
//
// One whole read at most: the index is over half a million entries (over
// 10 MB as one write, and the database takes 16 MB at most), so it's saved a
// part at a time, and its date last, so only a whole index counts as built.
// If it can't be saved all the same (the rules not published, the connection
// lost), it's kept in memory until the bot stops and the fixes that follow
// read from that, instead of each reading the whole library again (74 MB a
// fix, ten fixes in an evening: December 2026).
// Only the bot reads or writes either (firebase-rules.json).
"use strict";
var tags = require("./tags");
var retag = require("./retag");

var VERSION = 1; // raise when nameKeys changes, so the index is built again
var MAX_AGE_MS = 28 * 86400000;
var READ_AT_ONCE = 50;
var WRITE_ENTRIES = 20000; // index entries a write: about half a MB
var PATHS = { t: "globalTracks/", s: "globalSongs/", w: "globalWorks/" };

// an artist key as a database key (one the database refuses goes by its hash)
function safeKey(key) {
  key = String(key || "");
  if (!key) return null;
  return key.length <= 200 && !/[.$#[\]/\u0000-\u001f\u007f]/.test(key) ? key : "~" + tags.hash(key);
}

/**
 * The index for a whole library: {safe key: {code: true}}.
 * @param {{tracks?: Object, songs?: Object, works?: Object}} lib
 * @returns {Object<string, Object<string, boolean>>}
 */
function buildIndex(lib) {
  /** @type {Object<string, Object<string, boolean>>} */
  var out = {};
  var file = function(code, r) {
    if (!r || typeof r.artist !== "string" || !r.artist) return;
    retag.nameKeys(r.artist, typeof r.title === "string" ? r.title : "").forEach(function(k) {
      var sk = safeKey(k);
      if (sk) (out[sk] = out[sk] || {})[code] = true;
    });
  };
  [["t", lib.tracks], ["s", lib.songs], ["w", lib.works]].forEach(function(pair) {
    Object.keys(pair[1] || {}).forEach(function(id) { file(pair[0] + id, pair[1][id]); });
  });
  return out;
}

/**
 * The records some artists' index entries name, read a few at a time, as a library.
 * @param {Array<Object<string, boolean>|null>} lists - each artist's entries ({code: true})
 * @param {function(string): Promise<*>} read
 * @returns {Promise<{tracks: Object, songs: Object, works: Object, read: number}>}
 */
function recordsOf(lists, read) {
  var lib = { tracks: {}, songs: {}, works: {}, read: 0 };
  var node = { t: lib.tracks, s: lib.songs, w: lib.works };
  var codes = new Set();
  lists.forEach(function(l) { Object.keys(l || {}).forEach(function(c) { if (PATHS[c.charAt(0)] && c.length > 1) codes.add(c); }); });
  var all = Array.from(codes);
  var next = 0;
  var worker = function() {
    if (next >= all.length) return Promise.resolve();
    var c = all[next++];
    return read(PATHS[c.charAt(0)] + c.slice(1)).then(function(r) {
      if (r) node[c.charAt(0)][c.slice(1)] = r;
      lib.read++;
    }).then(worker);
  };
  var workers = [];
  for (var i = 0; i < Math.min(READ_AT_ONCE, all.length); i++) workers.push(worker());
  return Promise.all(workers).then(function() { return lib; });
}

/** Why a saved index can't be used, in words ("" when it can). meta: globalNameRefsMeta; published: the history's last publish. */
function stale(meta, published, now) {
  if (!meta) return "there is none yet";
  if (meta.v !== VERSION) return "it's of another build";
  if (!(now - meta.at < MAX_AGE_MS)) return "it's over 4 weeks old";
  if (!(meta.at >= published)) return "the play history was published since, and didn't file its names";
  return "";
}

/** The index as writes of at most WRITE_ENTRIES entries, an artist's entries never split; its date last. */
function parts(index, at) {
  var out = [], part = {}, n = 0;
  Object.keys(index).forEach(function(sk) {
    part["globalNameRefs/" + sk] = index[sk];
    n += Object.keys(index[sk]).length;
    if (n >= WRITE_ENTRIES) { out.push(part); part = {}; n = 0; }
  });
  if (Object.keys(part).length) out.push(part);
  out.push({ globalNameRefsMeta: { v: VERSION, at: at } });
  return out;
}

/**
 * @param {object} deps
 * @param {function(): any} deps.db - firebase.database()
 * @param {function(): number} [deps.now]
 * @param {function(...*): void} [deps.log]
 */
function createNameRefs(deps) {
  var now = deps.now || Date.now;
  var log = deps.log || console.log;
  var noted = new Set(); // "key|code" written by this process, so a replay doesn't write again
  var warned = false, warnedSave = false; // said once each: an entry that couldn't be added, an index that couldn't be saved
  var read = function(path) { return deps.db().ref(path).once("value").then(function(snap) { return snap.val(); }); };

  var built = 0;   // when this run last built the index from the whole library (the time of that read)
  var held = null; // that index, held only while it couldn't be saved
  var why = "";

  /**
   * Is the index there, of this build, and newer than 4 weeks and the
   * history's last publish? An index this run built since that publish counts
   * whatever became of its save: the library is never read whole twice for one.
   */
  function fresh() {
    return Promise.all([read("globalNameRefsMeta"), read("globalSongsMeta/published_at")]).then(function(v) {
      var published = Number(v[1]) || 0;
      why = stale(v[0], published, now());
      if (!why) { held = null; return true; } // saved (by this run, or a publish that filed it): the copy in memory can go
      if (built && built >= published && now() - built < MAX_AGE_MS) return true;
      held = null;
      built = 0;
      return false;
    }, function(err) {
      why = "it couldn't be read (" + (err && err.message) + ")";
      return !!built;
    });
  }

  /**
   * Save an index built from the whole library (from the read a fix made
   * anyway). Saved or not, the fixes that follow don't read the library again.
   */
  function rebuild(lib) {
    var at = now(); // when the library was read: a publish after this means building again
    var index = buildIndex(lib);
    built = at;
    held = { index: index };
    return parts(index, at).reduce(function(chain, part) {
      return chain.then(function() { return deps.db().ref().update(part); });
    }, Promise.resolve()).then(function() {
      held = null;
      noted.clear();
      log("tags: name index built (" + Object.keys(index).length + " artists)");
      return true;
    }, function(err) {
      if (!warnedSave) log("tags: couldn't save the name index (deploy firebase-rules.json), so it's kept in memory until the bot stops: " + (err && err.message));
      warnedSave = true;
      return false;
    });
  }

  /**
   * File one record under the artists its tags name now.
   * @param {string} code - "t<upload>", "s<id>" or "w<id>"
   * @returns {Promise<any>}
   */
  function note(code, artist, title) {
    if (!code || typeof artist !== "string" || !artist) return Promise.resolve();
    var updates = {};
    retag.nameKeys(artist, typeof title === "string" ? title : "").forEach(function(k) {
      var sk = safeKey(k);
      if (!sk) return;
      if (held) (held.index[sk] = held.index[sk] || {})[code] = true;
      if (noted.has(sk + "|" + code)) return;
      noted.add(sk + "|" + code);
      updates["globalNameRefs/" + sk + "/" + code] = true;
    });
    if (!Object.keys(updates).length) return Promise.resolve();
    return deps.db().ref().update(updates).catch(function(err) {
      Object.keys(updates).forEach(function(p) { noted.delete(p.split("/")[1] + "|" + code); });
      if (!warned) log("tags: couldn't add to the name index (deploy firebase-rules.json): " + (err && err.message));
      warned = true;
    });
  }

  /**
   * The records filed under these artist keys, as a library: {tracks, songs, works}.
   * @param {string[]} keys
   * @returns {Promise<{tracks: Object, songs: Object, works: Object, read: number}>}
   */
  function records(keys) {
    var filed = held ? function(sk) { return Promise.resolve(held.index[sk] || null); } : function(sk) { return read("globalNameRefs/" + sk); };
    return Promise.all(keys.map(function(k) { return filed(safeKey(k)); })).then(function(lists) { return recordsOf(lists, read); });
  }

  return {
    fresh: fresh, rebuild: rebuild, note: note, records: records,
    /** Why the last fresh() found the saved index unusable, in words ("" when it was usable). */
    why: function() { return why; },
    /** Is this run working from an index it built and couldn't save? */
    inMemory: function() { return !!held; }
  };
}

module.exports = { createNameRefs: createNameRefs, buildIndex: buildIndex, safeKey: safeKey, VERSION: VERSION };
