// The look through the library for every song's release (lib/release.js):
// a page of songs at a time, most played first, the ones not looked up yet.
// Where it has got to (releaseCache/cursor: the last song's plays and id) is
// saved after each page, so a restart carries on. At the end of the library
// it starts again from the top a day later, for the songs nothing was found
// for a month ago and any the room has played since.
"use strict";

var adopt = require("./release-adopt");

var DAY = 86400000;

/** The next page of the library, most played first, after the cursor. */
function nextPage(r, cursor) {
  var q = r.deps.db().ref("globalSongs").orderByChild("plays");
  if (cursor && cursor.key) q = q.endAt(cursor.plays, cursor.key);
  // after a cursor, one more: the cursor's own song comes back and is skipped
  return q.limitToLast(cursor && cursor.key ? r.page + 1 : r.page).once("value").then(function(snap) {
    var rows = [];
    snap.forEach(function(c) {
      var v = c.val() || {};
      if (cursor && c.key === cursor.key) return;
      if (v.artist && v.title) rows.push({ id: c.key, artist: v.artist, title: v.title, plays: v.plays || 0, first: v.first_play_date || null });
    });
    return rows.reverse();
  });
}

/** Each song's YouTube uploads' descriptions (their YouTube Music "Topic" text), 50 to a request. */
function descriptions(r, rows) {
  if (!r.deps.youtubeSnippets) return Promise.resolve({});
  return Promise.all(rows.map(function(row) {
    return r.deps.db().ref("globalTracks").orderByChild("song").equalTo(row.id).limitToFirst(3).once("value").then(function(s) {
      var ids = [];
      s.forEach(function(c) { if (/^1/.test(c.key)) ids.push(c.key.slice(1)); });
      return ids;
    }, function() { return []; });
  })).then(function(lists) {
    var all = Array.from(new Set([].concat.apply([], lists))).slice(0, 50 * 4);
    var batches = [];
    for (var i = 0; i < all.length; i += 50) batches.push(all.slice(i, i + 50));
    return Promise.all(batches.map(function(b) { return r.deps.youtubeSnippets(b).catch(function() { return {}; }); })).then(function(got) {
      var byVideo = Object.assign.apply(null, [{}].concat(got));
      var out = {};
      rows.forEach(function(row, i) {
        // a YouTube Music upload ("Provided to YouTube by") says the most
        var d = lists[i].map(function(v) { return (byVideo[v] || {}).description || ""; }).sort(function(a, b) { return (/Provided to YouTube/.test(b) ? 1 : 0) - (/Provided to YouTube/.test(a) ? 1 : 0); })[0];
        if (d) out[row.id] = d;
      });
      return out;
    });
  });
}

/** One page: look up the songs on it that need it, one at a time (each source keeps its own pace). */
function pass(r, parts) {
  if (!r.on || r.passing) return Promise.resolve(0);
  r.passing = true;
  var db = r.deps.db(), now = r.deps.now();
  var done = 0;
  // uploads' releases saved before the history linked them, moved to their tracks first (lib/release-adopt.js)
  return adopt.sweep(db, r.log).then(function() { return db.ref("releaseCache/cursor").once("value"); }).then(function(s) {
    var cursor = s.val() || {};
    if (cursor.end && now - cursor.end < DAY) return null; // the whole library done: again tomorrow
    return nextPage(r, cursor.end ? null : cursor).then(function(rows) {
      if (!rows.length) return db.ref("releaseCache/cursor").set({ end: now });
      return Promise.all(rows.map(function(row) { return parts.read(r, row.id); })).then(function(infos) {
        var todo = rows.filter(function(row, i) { return !parts.fresh(infos[i], now) && !(infos[i] && infos[i].fix && infos[i].at); });
        return descriptions(r, todo).then(function(desc) {
          return todo.reduce(function(p, row) {
            return p.then(function() {
              var until = row.first ? new Date(row.first).getUTCFullYear() : new Date(now).getUTCFullYear();
              return parts.lookup(r, row.id, { artist: row.artist, title: row.title, until: until }, desc[row.id], infos[rows.indexOf(row)]).then(function() { done++; });
            });
          }, Promise.resolve());
        }).then(function() {
          var last = rows[rows.length - 1];
          return db.ref("releaseCache/cursor").set({ plays: last.plays, key: last.id, at: now, round: cursor.round || 1 });
        });
      });
    });
  }).then(function() {
    if (done) r.log("release: looked up " + done + " songs in the library");
    return done;
  }, function(e) {
    r.log("release: the library pass stopped (" + (e && e.message) + "); it carries on next time");
    return done;
  }).then(function(n) { r.passing = false; return n; });
}

module.exports = { pass: pass, nextPage: nextPage, descriptions: descriptions };
