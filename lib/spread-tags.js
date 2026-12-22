// A mod's tag fix (tagLog: the site's tag editor, or !fixtags) goes on every
// copy of those tags and, when an artist was respelled ("POOLSIDE" ->
// "Poolside"), on all their songs (lib/retag.js works out the writes).
//
// What it costs: the database bills every byte it sends. A fix that can't
// spread (another song or version: most of them) reads no library at all. One
// that can reads only the records filed under its artist in the name index
// (lib/name-refs.js), a few KB; only when the index is missing or old does it
// read globalTracks, globalSongs and globalWorks whole (about 70 MB), saying
// why in the log, and the index is built again from that read: once, whether
// or not the index could be saved. Everything it renames is filed under its
// new spelling, so the next fix finds it.
"use strict";
var retag = require("./retag");
var tagCopies = require("./tag-copies");

var BATCH = 500; // paths per write

/** The library a fix can change: from the name index when it's fresh, else whole (and the index built from it). */
function library(ctx, e) {
  return ctx.refs.fresh().then(function(ok) {
    if (ok) {
      return ctx.refs.records(retag.lookupKeys(e, ctx.opts)).then(function(lib) {
        lib.from = "the name index" + (ctx.refs.inMemory() ? " (in memory)" : "") + ", " + lib.read + " records";
        return lib;
      });
    }
    ctx.log("tags: reading the whole library for this fix (about 70 MB), because of the name index: " + ctx.refs.why());
    return Promise.all([ctx.read("globalTracks"), ctx.read("globalSongs"), ctx.read("globalWorks")]).then(function(v) {
      var lib = { tracks: v[0] || {}, songs: v[1] || {}, works: v[2] || {}, from: "the whole library" };
      return ctx.refs.rebuild(lib).then(function() { return lib; });
    });
  });
}

/**
 * Discover's published rows (charts, new releases, theme nights) follow, and
 * every page built before the fix (lib/tag-fixes.js): an artist respelled
 * everywhere goes as "a:<old spelling>".
 */
function retagDiscover(ctx, e, result) {
  var changes = {};
  changes[e.k] = { artist: e.a, title: e.t };
  if (result && result.renamed) Object.assign(changes, result.renamed);
  if (result && result.artistFrom && result.artistCount) changes["a:" + result.artistFrom] = { artist: e.a };
  ctx.deps.discoverDo("retag", function(d) { return d.retag(changes); });
}

/** A fix that names another song or version: just its upload's track, and Discover's rows. */
function fixOne(ctx, e, fromSite) {
  var songOf = fromSite ? ctx.read("globalTracks/" + e.k + "/song") : Promise.resolve(null);
  return songOf.then(function(songId) {
    var linked = songId ? Promise.resolve(ctx.gts.learnSpelling(songId, e.a, e.t, e.k)) : Promise.resolve();
    retagDiscover(ctx, e, null);
    return linked;
  });
}

/** Write the plan in batches, then file what it renamed under its new spelling. */
function apply(ctx, lib, result) {
  var paths = Object.keys(result.updates);
  var batches = [];
  for (var i = 0; i < paths.length; i += BATCH) {
    var part = {};
    paths.slice(i, i + BATCH).forEach(function(p) { part[p] = result.updates[p]; });
    batches.push(part);
  }
  return batches.reduce(function(chain, part) {
    return chain.then(function() { return ctx.deps.db().ref().update(part); });
  }, Promise.resolve()).then(function() {
    var touched = {};
    var nodes = { globalTracks: ["t", lib.tracks], globalSongs: ["s", lib.songs], globalWorks: ["w", lib.works] };
    paths.forEach(function(p) {
      var bits = p.split("/");
      var n = nodes[bits[0]];
      if (!n || !n[1][bits[1]]) return;
      n[1][bits[1]][bits[2]] = result.updates[p];
      touched[n[0] + bits[1]] = n[1][bits[1]];
    });
    return Promise.all(Object.keys(touched).map(function(code) { return ctx.refs.note(code, touched[code].artist, touched[code].title); }));
  }).then(function() { return paths.length; });
}

/** Tell the room (or the mod) what else was fixed, and show the song on the decks its new tags. */
function report(ctx, e, lib, result, fromSite, writes) {
  ctx.log("tags: " + e.fa + " - " + e.ft + " -> " + e.a + " - " + e.t + ": " + writes + " writes (" + result.copies.length + " copies, " +
    result.artistCount + " by the artist; from " + lib.from + ")");
  var playing = ctx.deps.song() && ctx.deps.song().cid ? ctx.deps.song().type + "" + ctx.deps.song().cid : null;
  if (playing && playing !== e.k && result.renamed[playing]) {
    ctx.gts.reportNp(ctx.deps.song(), ctx.deps.currentListRef(), Object.assign({}, lib.tracks[playing], result.renamed[playing]), ctx.gts.lastTrack(ctx.deps.song()));
  }
  var txt = retag.summary(result, e);
  if (txt && fromSite) ctx.deps.notify(e.by, txt, { kind: "track" });
  else if (txt) ctx.deps.talk(txt);
}

/** A fix that can reach other records: plan it on the library it can change, write it, say so. */
function fixAll(ctx, e, fromSite) {
  return Promise.all([library(ctx, e), ctx.read("songHistory")]).then(function(v) {
    var lib = v[0];
    var mine = lib.tracks[e.k] ? Promise.resolve(lib.tracks[e.k]) : ctx.read("globalTracks/" + e.k);
    return mine.then(function(up) {
      up = lib.tracks[e.k] = up || {};
      // the fixed upload as it is now (the library may be from before the fix)
      up.artist = e.a;
      up.title = e.t;
      var result = retag.plan(e, { tracks: lib.tracks, songs: lib.songs, works: lib.works, history: v[1] || {} }, ctx.opts);
      // the site's fix renames the upload's track in the play history, as !fixtags does
      var linked = fromSite && up.song ? Promise.resolve(ctx.gts.learnSpelling(up.song, e.a, e.t, e.k)) : Promise.resolve();
      retagDiscover(ctx, e, result);
      if (!result) return linked;
      return linked.then(function() { return apply(ctx, lib, result); }).then(function(writes) { report(ctx, e, lib, result, fromSite, writes); });
    });
  });
}

/**
 * The fix on the copy of the song Discover plays and sends to the room
 * (lib/tag-copies.js), as a fix of its own: logged for the same mod, so it
 * comes back through run() and its track is renamed too. (It ends there: a
 * copy that has the tags already isn't written.)
 */
function fixCopy(ctx, key, e) {
  return tagCopies.staleCopy(ctx.read, e.k, e.a, e.t).then(function(copy) {
    if (!copy) return;
    var db = ctx.deps.db();
    var updates = tagCopies.tagsUpdate(copy.k, e.a, e.t);
    updates["tagLog/" + db.ref("tagLog").push().key] = { k: copy.k, a: e.a, t: e.t, by: e.by || null, at: ctx.deps.serverNow(), fa: copy.fa, ft: copy.ft };
    return db.ref().update(updates).then(function() {
      ctx.log("tags: " + copy.k + ", the copy of " + e.k + " that Discover plays, is " + e.a + " - " + e.t + " too (was " + copy.fa + " - " + copy.ft + ")");
    });
  }).catch(function(err) { ctx.log("tags: couldn't fix the copy of " + e.k + " that Discover plays (" + key + "):", err && err.message); });
}

/**
 * @param {object} deps
 * @param {function(): any} deps.db - firebase.database()
 * @param {object} deps.gts - learnSpelling, reportNp, lastTrack (lib/gts.js)
 * @param {object} deps.nameRefs - lib/name-refs.js
 * @param {function(): number} deps.serverNow
 * @param {function(): string} deps.botid
 * @param {function(): any} deps.song - the song on the decks
 * @param {function(): any} deps.currentListRef - the playing DJ's list
 * @param {function(string, function(Object): any): any} deps.discoverDo
 * @param {function(string, string, Object=): any} deps.notify
 * @param {function(string): void} deps.talk
 * @param {Function} [deps.isPlaceholder] - (artist, title) -> placeholder tags?
 * @param {function(...*): void} [deps.log]
 */
function createSpreadTags(deps) {
  var log = deps.log || console.log;
  var gts = deps.gts;
  var refs = deps.nameRefs;
  var opts = { isPlaceholder: deps.isPlaceholder || function() { return false; } };
  var read = function(path) { return deps.db().ref(path).once("value").then(function(snap) { return snap.val(); }); };
  var ctx = { deps: deps, log: log, gts: gts, refs: refs, opts: opts, read: read };

  var spreadTags = {
    own: {}, // tagLog keys !fixtags wrote: it has linked those itself
    /** @type {Promise<any>} */
    queue: Promise.resolve(),
    started: false,
    start: function() {
      if (spreadTags.started) return;
      spreadTags.started = true;
      deps.db().ref("tagLog").orderByChild("at").startAt(deps.serverNow()).on("child_added", function(snap) {
        var e = snap.val();
        var key = snap.key;
        // one at a time, in order: each works on the library as the last left it
        spreadTags.queue = spreadTags.queue.then(function() { return spreadTags.run(key, e); }).catch(function(err) {
          log("tag spread error:", err && err.message);
        });
      }, function(err) {
        log("couldn't follow tagLog (deploy firebase-rules.json):", err && err.message);
      });
    },
    run: function(key, e) {
      if (!e || typeof e.k !== "string") return;
      var mine = spreadTags.own[key];
      delete spreadTags.own[key];
      var fromSite = !mine && e.by && e.by !== deps.botid();
      // the fixed upload, filed under its new spelling
      return refs.note("t" + e.k, e.a, e.t).then(function() {
        return retag.spreads(e, opts) ? fixAll(ctx, e, fromSite) : fixOne(ctx, e, fromSite);
      }).then(function() { return fixCopy(ctx, key, e); });
    }
  };
  return spreadTags;
}

module.exports = { createSpreadTags: createSpreadTags };
