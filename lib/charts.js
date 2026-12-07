// Discover's charts, worked out from plays (lib/discover.js publishes them):
//   periods:      chart weeks (Monday to Monday, in the bot's time zone),
//                 months and years, and the one before each
//   charts:       the most played songs of a span, each under the room's
//                 tags and its best upload, with who played it first
//   theme nights: the songs of each night a theme ran
//   fires earned: each DJ's fires, and their most-fired songs
//   movement:     each row's place last time (up, down, new)
//   releases:     library songs released in the last 90 days
// Nothing here reads or writes the database.
"use strict";
var tags = require("./tags");

var DAY = 86400000;
var CHART_ROWS = 40;
var NEW_DAYS = 90;
var NEW_MAX = 200;
var MIN_PLAY_SECONDS = 30;

// ------------------------------------------------------------- periods
// In the bot's time zone (TZ): a chart week runs Monday 00:00 to Monday 00:00.

function pad(n) { return (n < 10 ? "0" : "") + n; }

function mondayOf(ms) {
  var d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

/** The ISO week a moment falls in, e.g. "2026-W45". */
function weekId(ms) {
  var thu = mondayOf(ms);
  thu.setDate(thu.getDate() + 3); // the week belongs to the year of its Thursday
  var year = thu.getFullYear();
  var jan4 = mondayOf(new Date(year, 0, 4).getTime());
  var week = 1 + Math.round((mondayOf(ms).getTime() - jan4.getTime()) / (7 * DAY));
  return year + "-W" + pad(week);
}
function monthId(ms) { var d = new Date(ms); return d.getFullYear() + "-" + pad(d.getMonth() + 1); }
function yearId(ms) { return String(new Date(ms).getFullYear()); }

/** {from, to} in ms for a period id ("2026-W45", "2026-11", "2026"). */
function rangeOf(period, id) {
  var m;
  if (period === "week" && (m = /^(\d{4})-W(\d\d)$/.exec(id))) {
    var from = mondayOf(new Date(Number(m[1]), 0, 4).getTime());
    from.setDate(from.getDate() + (Number(m[2]) - 1) * 7);
    var to = new Date(from.getTime());
    to.setDate(to.getDate() + 7);
    return { from: from.getTime(), to: to.getTime() };
  }
  if (period === "month" && (m = /^(\d{4})-(\d\d)$/.exec(id))) {
    return { from: new Date(Number(m[1]), Number(m[2]) - 1, 1).getTime(), to: new Date(Number(m[1]), Number(m[2]), 1).getTime() };
  }
  if (period === "year" && (m = /^(\d{4})$/.exec(id))) {
    return { from: new Date(Number(m[1]), 0, 1).getTime(), to: new Date(Number(m[1]) + 1, 0, 1).getTime() };
  }
  return null;
}
var idOf = { week: weekId, month: monthId, year: yearId };

/** The period before this one (for movement and finishing last week). */
function previousId(period, id) {
  var r = rangeOf(period, id);
  return r ? idOf[period](r.from - 1) : null;
}

// --------------------------------------------------------------- charts

/** Does this playLog entry count as a play? */
function counts(e) {
  if (!e || !e.k || typeof e.w !== "number") return false;
  return !e.sk || (typeof e.p === "number" && e.p >= MIN_PLAY_SECONDS);
}

/**
 * The upload to play for a track (globalSongs/<id>): the latest played of
 * those the room tags as the track's own version, else the latest played.
 * @param {{artist?, title?}} song
 * @param {Object<string, {artist?, title?, last_play_date?}>} uploads - globalTracks entries by key
 * @returns {string|null} the upload's key ("1<cid>")
 */
function pickUpload(song, uploads) {
  var version = song && song.title ? tags.keysOf(tags.parse(song.artist || "", song.title)).version : null;
  var best = null;
  var bestFits = false;
  var bestAt = -1;
  Object.keys(uploads || {}).forEach(function(k) {
    var u = uploads[k] || {};
    var fits = version == null || !u.title || tags.sameVersion(version, tags.keysOf(tags.parse(u.artist || "", u.title)).version);
    var at = Number(u.last_play_date) || 0;
    if (best === null || (fits && !bestFits) || (fits === bestFits && at > bestAt)) { best = k; bestFits = fits; bestAt = at; }
  });
  return best;
}

/**
 * A chart from playLog entries: one row per song (the history's song id, or
 * the upload when the history doesn't know it), most plays first, then the
 * most recently played. Each row names the DJ who played it most.
 * @param {Array<object>} plays - playLog entries {k, s, a, t, dj, djid, w, p, sk}
 * The room's own bots (opts.house) aren't DJs: their plays count for the songs,
 * but never in the DJ count or as the DJ who played a song most.
 * @param {{hidden?: function(string): boolean, house?: function(string): boolean, rows?: number}} [opts]
 */
function buildChart(plays, opts) {
  opts = opts || {};
  var hidden = opts.hidden || function() { return false; };
  var house = opts.house || function() { return false; };
  var songs = new Map();
  var djs = new Set();
  var total = 0;
  plays.forEach(function(e) {
    if (!counts(e)) return;
    total++;
    var dj = e.djid && !house(e.djid);
    if (dj) djs.add(e.djid);
    var key = e.s || "u" + e.k;
    var row = songs.get(key);
    if (!row) songs.set(key, row = { key: key, plays: 0, fires: 0, last: 0, by: new Map() });
    row.plays++;
    row.fires += Number(e.f) || 0; // shown beside the plays, never part of the ranking
    if (e.w >= row.last) {
      row.last = e.w;
      row.k = e.k;
      row.a = e.a || "";
      row.t = e.t || "";
    }
    if (dj) {
      var b = row.by.get(e.djid) || { n: 0, name: e.dj || null, first: e.w };
      b.n++;
      if (e.dj) b.name = e.dj;
      b.first = Math.min(b.first, e.w);
      row.by.set(e.djid, b);
    }
  });
  var rows = Array.from(songs.values()).sort(function(x, y) {
    return y.plays - x.plays || y.last - x.last || (x.key < y.key ? -1 : 1);
  }).slice(0, opts.rows || CHART_ROWS).map(function(r) {
    var top = /** @type {{djid: string, name: string, n: number, first: number}|null} */ (null);
    r.by.forEach(function(b, djid) {
      if (!top || b.n > top.n || (b.n === top.n && b.first < top.first)) top = { djid: djid, name: b.name, n: b.n, first: b.first };
    });
    var show = top && !hidden(top.djid);
    return {
      key: r.key,
      type: Number(String(r.k).charAt(0)) || 1,
      cid: String(r.k).slice(1),
      a: r.a,
      t: r.t,
      plays: r.plays,
      fires: r.fires || null,
      dj: show ? top.name : null,
      djid: show ? top.djid : null
    };
  });
  return { plays: total, djs: djs.size, rows: rows };
}

// ---------------------------------------------------------- theme nights
// A theme night: plays under one room theme, no more than 2 hours apart. The
// bot saves the theme with each play (playLog th) since November 2026, so the
// archive starts there and grows.
// A run longer than a day isn't a night: it's the room's standing sound (the
// theme left up between events), which ran to 15 days and 5,000+ songs, 775 KB
// that every visitor opening it downloaded. Those runs aren't published, and a
// copy already published is removed (themeRuns: .long).
var THEME_GAP = 2 * 3600 * 1000;
var THEME_MIN_SONGS = 3;
var THEME_MAX_SPAN = 24 * 3600 * 1000;

/**
 * Theme nights, and the ids of runs too long to be one.
 * @param {Array} plays - playLog entries
 * @param {{hidden?: Function, house?: Function}} [opts]
 * @returns {{nights: Array<{id, theme, from, to, n, djs, rows}>, long: Array<{id: string, from: number}>}}
 */
function themeRuns(plays, opts) {
  var all = themeNightsAnyLength(plays, opts);
  var long = function(n) { return n.to - n.from > THEME_MAX_SPAN; };
  return {
    nights: all.filter(function(n) { return !long(n); }),
    long: all.filter(long).map(function(n) { return { id: n.id, from: n.from }; })
  };
}

/**
 * @param {Array} plays - playLog entries
 * @param {{hidden?: Function, house?: Function}} [opts]
 * @returns {Array<{id, theme, from, to, n, djs, rows}>}
 */
function themeNights(plays, opts) {
  return themeRuns(plays, opts).nights;
}

/**
 * Every run of plays under one theme, whatever its length.
 * @param {Array} plays - playLog entries
 * @param {{hidden?: Function, house?: Function}} [opts]
 * @returns {Array<{id, theme, from, to, n, djs, rows}>}
 */
function themeNightsAnyLength(plays, opts) {
  opts = opts || {};
  var hidden = opts.hidden || function() { return false; };
  var house = opts.house || function() { return false; };
  var nights = [];
  var cur = null;
  plays.filter(function(e) { return e && e.th && e.k && e.w && counts(e); })
    .sort(function(a, b) { return a.w - b.w; })
    .forEach(function(e) {
      if (!cur || cur.theme !== e.th || e.w - cur.to > THEME_GAP) {
        cur = { id: "n" + Number(e.w).toString(36), theme: String(e.th).slice(0, 80), from: e.w, to: e.w, rows: [], djs: new Map() };
        nights.push(cur);
      }
      cur.to = e.w;
      var show = e.djid && !hidden(e.djid);
      cur.rows.push({
        type: Number(String(e.k).charAt(0)) || 1, cid: String(e.k).slice(1), a: e.a || "", t: e.t || "",
        dj: show ? e.dj || null : null, djid: show ? e.djid : null, w: e.w, f: Number(e.f) || null
      });
      if (show && e.dj && !house(e.djid)) cur.djs.set(e.djid, e.dj);
    });
  return nights.filter(function(n) { return n.rows.length >= THEME_MIN_SONGS; }).map(function(n) {
    return { id: n.id, theme: n.theme, from: n.from, to: n.to, n: n.rows.length, djs: Array.from(n.djs.values()).slice(0, 8), rows: n.rows };
  });
}

// ---------------------------------------------------------- fires earned
// Each DJ's fires (the room's !hot on their plays), from the play log, which
// keeps them since November 2026. Only DJs who show their name are listed.
var FIRE_SONGS = 10;

/**
 * @param {Array} plays - playLog entries
 * @param {{hidden?: Function, house?: Function}} [opts]
 * @returns {{since: number|null, djs: Object<string, {name: string, fires: number, plays: number, songs: Array}>, index: Array}}
 */
function djFires(plays, opts) {
  opts = opts || {};
  var hidden = opts.hidden || function() { return false; };
  var house = opts.house || function() { return false; };
  var since = null;
  var djs = new Map();
  plays.forEach(function(e) {
    var f = Number(e && e.f) || 0;
    if (f <= 0 || !counts(e)) return;
    if (since == null || e.w < since) since = e.w;
    if (!e.djid || hidden(e.djid) || house(e.djid)) return;
    var d = djs.get(e.djid);
    if (!d) djs.set(e.djid, d = { name: e.dj || null, last: 0, fires: 0, plays: 0, songs: new Map() });
    d.fires += f;
    d.plays++;
    if (e.w >= d.last) { d.last = e.w; if (e.dj) d.name = e.dj; }
    var key = e.s || "u" + e.k;
    var song = d.songs.get(key);
    if (!song) d.songs.set(key, song = { key: key, k: e.k, a: e.a || "", t: e.t || "", fires: 0, plays: 0, w: 0, top: 0 });
    song.fires += f;
    song.plays++;
    song.top = Math.max(song.top, f);
    if (e.w >= song.w) { song.w = e.w; song.k = e.k; song.a = e.a || song.a; song.t = e.t || song.t; }
  });
  var out = /** @type {Object<string, {name: string, fires: number, plays: number, songs: Array}>} */ ({});
  var index = [];
  djs.forEach(function(d, djid) {
    var songs = Array.from(d.songs.values()).sort(function(x, y) {
      return y.fires - x.fires || y.w - x.w || (x.key < y.key ? -1 : 1);
    }).slice(0, FIRE_SONGS).map(function(r) {
      return { key: r.key, type: Number(String(r.k).charAt(0)) || 1, cid: String(r.k).slice(1), a: r.a, t: r.t, fires: r.fires, plays: r.plays, top: r.top, w: r.w };
    });
    out[djid] = { name: d.name, fires: d.fires, plays: d.plays, songs: songs };
    index.push({ djid: djid, dj: d.name, fires: d.fires, plays: d.plays });
  });
  index.sort(function(x, y) { return y.fires - x.fires || y.plays - x.plays || (x.djid < y.djid ? -1 : 1); });
  return { since: since, djs: out, index: index };
}

/**
 * Movement against the chart before: "new" (first time on the chart), "re"
 * (back after a gap), or places up (+) / down (-) / 0. wks counts the weeks
 * in a row a song has been on the chart, this one included.
 */
function withMovement(rows, prev) {
  var before = new Map();
  ((prev && prev.rows) || []).forEach(function(r, i) { before.set(r.key, { rank: i + 1, wks: r.wks || 1, seen: true }); });
  var everSeen = (prev && prev.seen) || {};
  return rows.map(function(r, i) {
    var p = before.get(r.key);
    var out = Object.assign({}, r);
    if (p) {
      out.mv = p.rank - (i + 1);
      out.wks = p.wks + 1;
    } else {
      out.mv = everSeen[r.key] ? "re" : "new";
      out.wks = 1;
    }
    return out;
  });
}

/** The keys a weekly chart has ever had, carried forward week to week (capped). */
function seenKeys(prev, rows) {
  var seen = Object.assign({}, (prev && prev.seen) || {});
  rows.forEach(function(r) { seen[r.key] = 1; });
  var keys = Object.keys(seen);
  if (keys.length > 2000) keys.slice(0, keys.length - 2000).forEach(function(k) { delete seen[k]; });
  return seen;
}

// ------------------------------------------------------------- releases

/**
 * A YouTube upload's release date. "Artist - Topic" uploads say "Released on:
 * 2026-09-12" in their description; otherwise the upload date is used.
 * @param {{description?: string, publishedAt?: string}} snippet
 * @returns {{d: string, src: string}|null} d as YYYY-MM-DD
 */
function releaseDate(snippet) {
  if (!snippet) return null;
  var m = /Released on:\s*(\d{4}-\d{2}-\d{2})/i.exec(String(snippet.description || ""));
  if (m) return { d: m[1], src: "yt" };
  m = /^(\d{4}-\d{2}-\d{2})/.exec(String(snippet.publishedAt || ""));
  if (m) return { d: m[1], src: "upload" };
  return null;
}

// the day a moment falls on, in the bot's time zone, as YYYY-MM-DD
function dayOf(ms) {
  var d = new Date(ms);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

function dayMs(d) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ""));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : NaN;
}

/**
 * The library's new releases: released in the last 90 days (not in the
 * future), newest first. A track with no release date falls back to the day
 * it joined the year playlist, when known.
 * @param {Array<{cid, title, artist, album, dur, added?}>} tracks
 * @param {Object<string, {d, src}>} releases - by cid
 */
function newReleases(tracks, releases, now, days) {
  var since = now - (days || NEW_DAYS) * DAY;
  var seen = {};
  var out = [];
  tracks.forEach(function(t) {
    if (!t || !t.cid || seen[t.cid]) return;
    seen[t.cid] = true;
    var r = releases[t.cid];
    var d = r && r.d;
    var src = r && r.src;
    if (!d && t.added) { d = dayOf(t.added); src = "added"; }
    var at = dayMs(d);
    if (!(at >= since && at <= now)) return;
    out.push({ cid: t.cid, a: t.artist || "", t: t.title || "", al: t.album || "", dur: t.dur || 0, rel: d, relSrc: src, at: at });
  });
  out.sort(function(x, y) { return y.at - x.at || (x.cid < y.cid ? -1 : 1); });
  return out.slice(0, NEW_MAX).map(function(t) { delete t.at; return t; });
}

module.exports = {
  DAY: DAY,
  CHART_ROWS: CHART_ROWS,
  NEW_DAYS: NEW_DAYS,
  NEW_MAX: NEW_MAX,
  MIN_PLAY_SECONDS: MIN_PLAY_SECONDS,
  weekId: weekId,
  monthId: monthId,
  yearId: yearId,
  rangeOf: rangeOf,
  previousId: previousId,
  counts: counts,
  pickUpload: pickUpload,
  buildChart: buildChart,
  themeRuns: themeRuns,
  themeNights: themeNights,
  themeNightsAnyLength: themeNightsAnyLength,
  djFires: djFires,
  withMovement: withMovement,
  seenKeys: seenKeys,
  releaseDate: releaseDate,
  newReleases: newReleases,
  idOf: idOf,
  THEME_GAP: THEME_GAP
};
