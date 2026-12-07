// The swap search's last free looks (lib/swaps.js), for songs every search
// missed, each step only when the ones before found nothing:
//   twin:   YouTube Music's Song / Video toggle: a music video's own audio
//           track (or an audio track's video)
//   apple:  the albums Apple's catalog (iTunes Search) says the song is on
//   artist: the artist's YouTube Music page: its top songs, then the single
//           named after the song and the albums Apple named
//   album:  those albums' YouTube Music playlists ("OLAK5uy_…"), from
//           YouTube's playlist search
// One is made for each run of the search: it remembers the artist and album
// pages it read, and stops asking a service that stopped answering (saying
// why in the run's stats: twinOff, artistOff, appleOff).
"use strict";

var tags = require("./tags");
var match = require("./swap-match");

/** One after another: fn(x) for each x, each waiting for the one before. */
function each(list, fn) {
  return list.reduce(function(p, x) { return p.then(function() { return fn(x); }); }, Promise.resolve());
}

// Each part takes the run's context (c): {deps, stats, twinCap, paceGate,
// addPicks, matchesIn, slackFor, readLists, errs, artistMemo, albumMemo}.

/** The Song / Video toggle for up to 3 of these uploads; resolves whether it added a pick. */
function twinsOf(c, job, cids) {
  var deps = c.deps, stats = c.stats;
  if (!deps.counterpart || stats.twinOff) return Promise.resolve(false);
  var before = (job.picks || []).length;
  var seen = {};
  return each(cids.filter(function(id) { return !seen[id] && (seen[id] = true); }).slice(0, 3), function(cid) {
    if (stats.twinOff || (job.picks || []).length > before) return;
    if (stats.twinAsked >= c.twinCap) { job.capped = true; return; }
    stats.twinAsked++;
    return c.paceGate("twin", deps.twinDelayMs == null ? 1000 : deps.twinDelayMs).then(function() {
      return deps.counterpart(cid);
    }).then(function(row) {
      c.errs.twin = 0;
      job.looked = true;
      if (row) c.addPicks(job, c.matchesIn(job, [Object.assign({ kind: row.kind || (job.audio ? match.ATV : match.OMV), official: !job.audio }, row)], "twin"));
    }, function(err) {
      if (++c.errs.twin >= 3 || err.status === 429) stats.twinOff = "YouTube Music's Song / Video toggle isn't answering (" + err.message + ")";
    });
  }).then(function() { return (job.picks || []).length > before; });
}

/** The artist's YouTube Music page (read once a run), or null. */
function artistFor(c, name, pace) {
  var deps = c.deps, stats = c.stats;
  var key = tags.artistKeyOf(name);
  if (!key || !deps.artists || !deps.artistPage || stats.artistOff) return Promise.resolve(null);
  if (c.artistMemo[key]) return c.artistMemo[key];
  c.artistMemo[key] = pace().then(function() { return deps.artists(name); }).then(function(found) {
    c.errs.artist = 0;
    var a = (found || []).filter(function(x) { return tags.artistKeyOf(x.name) === key; })[0];
    if (!a) return null;
    stats.artistPages++;
    return deps.artistPage(a.id).then(function(page) {
      if (page && !page.name) page.name = a.name;
      return page;
    });
  }).catch(function(err) {
    if (++c.errs.artist >= 3 || err.status === 429) stats.artistOff = "YouTube Music's artist pages aren't answering (" + err.message + ")";
    delete c.artistMemo[key];
    return null;
  });
  return c.artistMemo[key];
}

/** An album's YouTube Music page (read once a run), or null. */
function albumOf(c, id) {
  if (!c.deps.album) return Promise.resolve(null);
  if (!c.albumMemo[id]) {
    c.stats.albumPages++;
    c.albumMemo[id] = c.deps.album(id).catch(function() { delete c.albumMemo[id]; return null; });
  }
  return c.albumMemo[id];
}

/** Up to 2 albums Apple's catalog says the song is on. */
function appleAlbums(c, job) {
  var deps = c.deps, stats = c.stats;
  if (!deps.apple || stats.appleOff) return Promise.resolve([]);
  return c.paceGate("apple", deps.appleDelayMs == null ? 3200 : deps.appleDelayMs).then(function() {
    stats.appleSearched++;
    return deps.apple(job.query);
  }).then(function(rows) {
    c.errs.apple = 0;
    var albums = [];
    match.rankMatches(job.name, rows || [], { dur: job.dur, slack: job.dur ? c.slackFor(job) : null }).forEach(function(r) {
      if (r.album && albums.indexOf(r.album) === -1) albums.push(r.album);
    });
    return albums.slice(0, 2);
  }, function(err) {
    if (++c.errs.apple >= 3 || err.status === 403 || err.status === 429) stats.appleOff = "Apple's catalog isn't answering (" + err.message + ")";
    return [];
  });
}

/** Do two release titles name the same song or album? */
function sameTitle(a, b) {
  var ka = tags.keysOf(tags.parse("x", a)).title;
  return !!ka && ka === tags.keysOf(tags.parse("x", b)).title;
}

/** The artist's page: its songs, then the single named after the song and the albums Apple named. */
function fromArtistPage(c, job, artist, albums, pace) {
  var has = function() { return (job.picks || []).length > 0; };
  var title = tags.parse(job.name).title;
  return artistFor(c, artist, pace).then(function(page) {
    if (!page) return;
    job.looked = true;
    c.addPicks(job, c.matchesIn(job, (page.songs || []).map(function(r) { return Object.assign({ kind: match.ATV }, r); }), "artist"));
    if (has()) return;
    var picks = (page.releases || []).filter(function(r) {
      return r.kind === "single" && sameTitle(r.title, title);
    }).concat((page.releases || []).filter(function(r) {
      return albums.some(function(a) { return sameTitle(r.title, a); });
    })).slice(0, 3);
    return each(picks, function(rel) {
      if (has()) return;
      return albumOf(c, rel.id).then(function(al) { if (al) c.addPicks(job, c.matchesIn(job, al.tracks, "album")); });
    });
  });
}

/** The albums' YouTube Music playlists ("OLAK5uy_…"), from YouTube's playlist search. */
function fromAlbumLists(c, job, artist, albums, pace) {
  var deps = c.deps, stats = c.stats;
  var has = function() { return (job.picks || []).length > 0; };
  if (has() || !albums.length || !deps.playlistSearch || !deps.playlist || stats.listsOff) return Promise.resolve();
  return each(albums, function(album) {
    if (has()) return;
    return pace().then(function() {
      stats.listSearched++;
      return deps.playlistSearch(artist + " " + album);
    }).then(function(pls) {
      var official = (pls || []).filter(function(pl) { return /^OLAK5uy_/.test(pl.id); });
      return c.readLists(job, official.length ? official.slice(0, 2) : (pls || []).slice(0, 1), "album");
    }, function() {});
  });
}

/** One song every search missed: each step only when the ones before found nothing. */
function deepLook(c, job, pace) {
  var has = function() { return (job.picks || []).length > 0; };
  var artist = tags.parse(job.name).artists[0] || "";
  var albums = [];
  return twinsOf(c, job, job.webVideos || []).then(function() {
    if (has()) return;
    return appleAlbums(c, job).then(function(a) { albums = a; if (a.length) job.looked = true; });
  }).then(function() {
    if (has() || !artist) return;
    return fromArtistPage(c, job, artist, albums, pace);
  }).then(function() {
    return fromAlbumLists(c, job, artist, albums, pace);
  });
}

/**
 * The deep look for one run of the swap search.
 * @param {Object} ctx
 * @param {Object} ctx.deps - the swapper's deps (counterpart, artists, artistPage, album, apple,
 *   playlistSearch, playlist, twinDelayMs, appleDelayMs)
 * @param {Object} ctx.stats - the run's stats (counted and stopped here)
 * @param {number} ctx.twinCap - Song / Video toggles a run may ask
 * @param {function(string, number): Promise} ctx.paceGate - one pace per service
 * @param {function(Object, Array): void} ctx.addPicks
 * @param {function(Object, Array, string): Array} ctx.matchesIn
 * @param {function(Object): number} ctx.slackFor
 * @param {function(Object, Array, string): Promise} ctx.readLists
 * @returns {{twinsOf: function(Object, Array<string>): Promise<boolean>, deepLook: function(Object, function(): Promise): Promise}}
 */
function createDeepLook(ctx) {
  var c = Object.assign({ errs: { twin: 0, artist: 0, apple: 0 }, artistMemo: {}, albumMemo: {} }, ctx);
  return {
    twinsOf: function(job, cids) { return twinsOf(c, job, cids); },
    deepLook: function(job, pace) { return deepLook(c, job, pace); }
  };
}

module.exports = { createDeepLook: createDeepLook, sameTitle: sameTitle };
