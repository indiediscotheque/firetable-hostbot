// Putting the year-end countdown together (lib/countdown.js runs it): the
// ranking the play history saved for the bot (countdownRank; tools/history
// countdown.js), each song's upload checked that it plays here and how long
// it is, last year's list for who moved where, and the start time worked back
// from midnight (lib/countdown-plan.js).
//
// Each song tries Discover's working copy first (a YouTube Music audio track
// when there is one: no video intro or outro to talk over), then the room's
// own uploads of it, most recently played first. A song with nothing that
// plays (or nothing under 12 minutes) is left out and the next one moves up.
// Without a ranking (the history job hasn't run), the room's most played songs stand in.
"use strict";

var plan = require("./countdown-plan");
var pickUpload = require("./charts").pickUpload;

var RESERVES = 25;

var STAND_IN = 400; // songs read for the stand-in list, most played first (more than the list and its reserves need)

/**
 * The ranking, or (before the play history's first ranking) a stand-in: the
 * room's most played songs, each with the upload it was last played from.
 * Never the all-time chart, which keeps only its top 40.
 */
function readRanking(db) {
  return db.ref("countdownRank").once("value").then(function(snap) {
    var r = snap.val();
    if (r && Array.isArray(r.rows) && r.rows.length) return { rows: r.rows, from: "ranking", at: r.at || 0 };
    return db.ref("globalSongs").orderByChild("plays").limitToLast(STAND_IN).once("value").then(function(top) {
      var songs = [];
      top.forEach(function(c) { var v = c.val() || {}; if (v.artist && v.title) songs.push({ id: c.key, v: v }); });
      songs.reverse();
      return Promise.all(songs.map(function(x) {
        return db.ref("globalTracks").orderByChild("song").equalTo(x.id).once("value").then(function(u) { return pickUpload(x.v, u.val()); }, function() { return null; });
      })).then(function(uploads) {
        var rows = [];
        songs.forEach(function(x, i) {
          if (!uploads[i]) return;
          rows.push({ s: x.id, a: x.v.artist, t: x.v.title, type: Number(uploads[i].charAt(0)) || 1, cid: uploads[i].slice(1), plays: x.v.plays || 0,
            y0: x.v.first_play_date ? new Date(x.v.first_play_date).getUTCFullYear() : null, why: x.v.plays ? "Played " + x.v.plays + " times in the room" : "" });
        });
        return { rows: rows, from: "room's most played songs", at: 0 };
      });
    });
  });
}

/** Every earlier year's list: song -> its place last year, and every song ever on a list. */
function readHistory(db, year) {
  return db.ref("countdown/years").once("value").then(function(snap) {
    var years = snap.val() || {};
    var last = {}, ever = {};
    Object.keys(years).forEach(function(y) {
      if (!/^\d{4}$/.test(y) || Number(y) >= year) return;
      var list = years[y] || {};
      Object.keys(list).forEach(function(k) {
        var row = list[k];
        if (!row || !row.s || !/^\d+$/.test(k)) return;
        ever[row.s] = true;
        if (Number(y) === year - 1) last[row.s] = Number(k);
      });
    });
    return { last: last, ever: ever };
  }, function() { return { last: {}, ever: {} }; });
}

/** Discover's working copy for each row's upload, where it has one. */
function readBetter(db, rows) {
  return Promise.all(rows.map(function(r) {
    if (!r.cid) return null;
    return db.ref("discover/play/" + (Number(r.type) || 1) + r.cid).once("value").then(function(s) { return s.val(); }, function() { return null; });
  }));
}

/**
 * Whether each upload plays here, and how long it is: YouTube 50 at a time,
 * SoundCloud one at a time. A lookup that fails leaves that upload unchecked
 * (it's simply not chosen; the next upload or song is).
 * @param {Array<{type, cid}>} uploads
 * @param {Object} media - youtubeVideos(ids), soundcloudStatus(cid)
 * @param {Object} checks - lib/checks.js
 * @returns {Promise<Object<string, {dur: number, problem: number}>>} "type_cid" -> what was found
 */
function checkUploads(uploads, media, checks) {
  /** @type {Object<string, {dur: number, problem: number}>} */
  var out = {};
  var yt = [], sc = [];
  uploads.forEach(function(u) { (u.type === 2 ? sc : yt).push(u.cid); });
  yt = Array.from(new Set(yt));
  sc = Array.from(new Set(sc));
  var batches = [];
  for (var i = 0; i < yt.length; i += 50) batches.push(yt.slice(i, i + 50));
  var ytDone = batches.reduce(function(p, ids) {
    return p.then(function() {
      return media.youtubeVideos(ids).then(function(got) {
        ids.forEach(function(id) {
          // a video YouTube doesn't know is gone
          out["1_" + id] = got[id] ? { problem: got[id].problem || 0, dur: got[id].dur || 0 } : { problem: 4, dur: 0 };
        });
      }, function() {});
    });
  }, Promise.resolve());
  return ytDone.then(function() {
    return sc.reduce(function(p, cid) {
      return p.then(function() {
        return media.soundcloudStatus(cid).then(function(track) {
          out["2_" + cid] = track ? { problem: checks.soundcloudProblem(track) || 0, dur: Math.floor((Number(track.duration) || 0) / 1000) } : { problem: 4, dur: 0 };
        }, function() {});
      });
    }, Promise.resolve());
  }).then(function() { return out; });
}

/**
 * The night's plan.
 * @param {Object} deps
 * @param {*} deps.db
 * @param {Object} deps.media
 * @param {Object} deps.checks
 * @param {Object} o
 * @param {string} o.key - "2026", or "rehearsal"
 * @param {number} o.year
 * @param {string} o.tz
 * @param {number} o.size
 * @param {number} o.midnight - when number one starts (ms)
 * @param {string} o.name
 * @param {number} [o.start] - keep this start time (a plan already announced)
 * @param {number} [o.skip] - leave out the ranking's first this many songs (a rehearsal plays songs from below the list)
 * @param {number} [o.now]
 */
function build(deps, o) {
  var now = o.now || Date.now();
  return Promise.all([readRanking(deps.db), readHistory(deps.db, o.year)]).then(function(got) {
    var ranking = got[0], history = got[1];
    var rows = ranking.rows.slice(o.skip || 0, (o.skip || 0) + o.size + RESERVES + 40);
    return readBetter(deps.db, rows).then(function(better) {
      var uploadLists = rows.map(function(r, i) { return plan.uploadsOf(r, better[i]); });
      var all = [];
      uploadLists.forEach(function(l) { all.push.apply(all, l); });
      return checkUploads(all, deps.media, deps.checks).then(function(checked) {
        var chosen = plan.choose(rows, {
          uploads: function(r) { return uploadLists[rows.indexOf(r)]; }, checked: checked, size: o.size, reserves: o.key === "rehearsal" ? 3 : RESERVES,
          lastYear: o.key === "rehearsal" ? /** @type {Object<string, number>} */ ({}) : history.last, ever: o.key === "rehearsal" ? /** @type {Object<string, boolean>} */ ({}) : history.ever
        });
        var first = !Object.keys(history.ever).length;
        var start = o.start || plan.startTime(chosen.list, o.midnight);
        return /** @type {Object} */ ({
          key: o.key, year: o.year, name: o.name, tz: o.tz, size: chosen.list.length, midnight: o.midnight, start: start,
          built: now, from: ranking.from, rankedAt: ranking.at, first: first, rehearsal: o.key === "rehearsal",
          list: chosen.list, reserves: chosen.reserves, left: chosen.left,
          pos: 0, bonus: 0, gap: plan.GAP, status: "planned"
        });
      });
    });
  });
}

/**
 * The day of the show: every song's upload checked again. One that stopped
 * playing switches to another upload of the song that still plays; a song
 * with none left drops out, the songs below it move up a place and the first
 * reserve joins the bottom of the list. The start time stays as announced.
 * @returns {Promise<number>} how many songs dropped out
 */
function recheck(deps, p) {
  var all = p.list.concat(p.reserves);
  var uploads = [];
  all.forEach(function(item) {
    uploads.push({ type: item.type, cid: item.cid });
    (item.alts || []).forEach(function(a) { uploads.push({ type: a[0], cid: a[1] }); });
  });
  return checkUploads(uploads, deps.media, deps.checks).then(function(checked) {
    var plays = function(type, cid) { var c = checked[type + "_" + cid]; return !c || (!c.problem && c.dur >= plan.MIN_SONG); };
    var keep = function(item) {
      if (plays(item.type, item.cid)) return true;
      var alt = (item.alts || []).find(function(a) { return plays(a[0], a[1]); });
      if (!alt) return false;
      item.alts = item.alts.filter(function(a) { return a !== alt; });
      item.type = alt[0];
      item.cid = alt[1];
      item.dur = alt[2] || item.dur;
      return true;
    };
    var list = p.list.filter(keep);
    var reserves = p.reserves.filter(keep);
    var dropped = p.list.length - list.length;
    while (list.length < p.size && reserves.length) list.push(reserves.shift());
    list = plan.spaceArtists(list);
    plan.number(list, reserves);
    p.list = list;
    p.reserves = reserves;
    p.checked = Date.now();
    return dropped;
  });
}

module.exports = { build: build, recheck: recheck, checkUploads: checkUploads, readRanking: readRanking, readHistory: readHistory, RESERVES: RESERVES };
