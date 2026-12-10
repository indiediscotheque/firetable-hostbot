// The room's week in numbers, for Discover's Charts (firetable-user
// js/discover-stats.js draws it above the week's chart). Each chart week is
// published once it has plays, and again a minute after each play:
//
//   discover/stats/<week id>     plays, songs, artists, DJs, hours of music,
//                                fires, songs played to the end, first plays,
//                                each day and each hour, the week before and
//                                the average of the weeks before, the top
//                                artists and DJs, and the room's genres
//   discover/statsIds/<week id> = true   the weeks that have them
//
// It never repeats the chart: the week's songs are the chart's (Discover
// shows them under it), so this holds the shape of the week, not its rows.
//
// What it costs: plays come from the play log's window in memory
// (lib/playlog-window.js), never beyond what it holds, so a refresh reads
// nothing from the database but each song's genre the first time it's seen
// (globalSongs/<id>/genres/0, a few bytes, kept for a week). A week that
// didn't change isn't written again (lib/discover.js write).
"use strict";
var charts = require("./charts");

var DAY = charts.DAY;
var AVG_WEEKS = 8;     // the average: up to the 8 weeks before this one, last week included
var GENRE_WEEKS = 6;   // the genres over time: this week and the 5 before
var GENRES_SHOWN = 6;  // genres named over time (the rest are "Other")
var TOP = 10;          // top artists and DJs
var GENRE_KEEP = 7 * DAY;
var GENRE_READS = 40;  // genre lookups at once

function zeros(n) { var a = []; for (var i = 0; i < n; i++) a.push(0); return a; }

/** A play's song: the history's song id, else its upload. */
function songKey(e) { return e.s || "u" + e.k; }

/** A play's artist line as one key ("Cut Copy" and "cut copy " are one artist). */
function artistKey(e) { return String(e.a || "").trim().toLowerCase(); }

/** Monday 0 … Sunday 6, in the bot's time zone (the chart week's). */
function dayIndex(ms) { return (new Date(ms).getDay() + 6) % 7; }

/** Seconds of a play that sounded (what played, never past the song's length). */
function heard(e) {
  var p = typeof e.p === "number" && e.p > 0 ? e.p : 0;
  var d = typeof e.d === "number" && e.d > 0 ? e.d : 0;
  return d ? Math.min(p, d) : p;
}

/**
 * One week's plays as numbers.
 * @param {Array} plays - playLog entries of the week
 * @param {{house?: function(string): boolean}} [opts]
 * @returns {{plays: number, songs: number, artists: number, djs: number, secs: number, fires: number, ended: number,
 *   firsts: number|null, days: number[], hours: number[]}}
 */
function weekNumbers(plays, opts) {
  var house = (opts && opts.house) || function() { return false; };
  var songs = new Set(), artists = new Set(), djs = new Set();
  var w = { plays: 0, songs: 0, artists: 0, djs: 0, secs: 0, fires: 0, ended: 0, firsts: 0, days: zeros(7), hours: zeros(24) };
  var known = 0;
  plays.forEach(function(e) {
    if (!charts.counts(e)) return;
    w.plays++;
    songs.add(songKey(e));
    if (artistKey(e)) artists.add(artistKey(e));
    if (e.djid && !house(e.djid)) djs.add(e.djid);
    w.secs += heard(e);
    w.fires += Number(e.f) || 0;
    if (!e.sk) w.ended++;
    // the room's plays of it before this one (logged since December 2026)
    if (typeof e.pc === "number") { known++; if (e.pc === 0) w.firsts++; }
    w.days[dayIndex(e.w)]++;
    w.hours[new Date(e.w).getUTCHours()]++; // UTC: the site shows each visitor their own hours
  });
  w.songs = songs.size;
  w.artists = artists.size;
  w.djs = djs.size;
  w.secs = Math.round(w.secs);
  // first plays only when nearly every play says (older plays don't)
  return Object.assign(w, { firsts: w.plays && known >= w.plays * 0.9 ? w.firsts : null });
}

/** The average of a few weeks' numbers (each count, each day, each hour), to one decimal. */
function average(weeks) {
  if (!weeks.length) return null;
  var r1 = function(x) { return Math.round(x * 10) / 10; };
  var mean = function(get) { return r1(weeks.reduce(function(s, w) { return s + get(w); }, 0) / weeks.length); };
  var out = { weeks: weeks.length };
  ["plays", "songs", "artists", "djs", "secs", "fires", "ended"].forEach(function(k) { out[k] = mean(function(w) { return w[k]; }); });
  out.days = zeros(7).map(function(_, i) { return mean(function(w) { return w.days[i]; }); });
  out.hours = zeros(24).map(function(_, i) { return mean(function(w) { return w.hours[i]; }); });
  return out;
}

/**
 * The week's most played artists (each as a row with the upload of their
 * latest play, for its cover) and DJs (those who show their name).
 */
function tops(plays, opts) {
  var hidden = opts.hidden || function() { return false; };
  var house = opts.house || function() { return false; };
  var nameOf = opts.nameOf || function() { return null; };
  var artists = new Map(), djs = new Map();
  plays.forEach(function(e) {
    if (!charts.counts(e)) return;
    var ak = artistKey(e);
    if (ak) {
      var a = artists.get(ak) || { n: 0, last: 0, songs: new Set() };
      a.n++;
      a.songs.add(songKey(e));
      if (e.w >= a.last) { a.last = e.w; a.a = String(e.a).trim(); a.k = e.k; }
      artists.set(ak, a);
    }
    if (e.djid && !house(e.djid)) {
      var d = djs.get(e.djid) || { n: 0, f: 0, last: 0, name: null };
      d.n++;
      d.f += Number(e.f) || 0;
      if (e.w >= d.last) { d.last = e.w; d.name = e.dj || d.name; }
      djs.set(e.djid, d);
    }
  });
  var most = function(x, y) { return y[1].n - x[1].n || y[1].last - x[1].last || (x[0] < y[0] ? -1 : 1); };
  return {
    artists: Array.from(artists.entries()).sort(most).slice(0, TOP).map(function(p) {
      var a = p[1];
      return { a: a.a, n: a.n, songs: a.songs.size, type: Number(String(a.k).charAt(0)) || 1, cid: String(a.k).slice(1) };
    }),
    djs: Array.from(djs.entries()).filter(function(p) { return !hidden(p[0]); }).sort(most).slice(0, TOP).map(function(p) {
      return { djid: p[0], dj: nameOf(p[0]) || p[1].name || null, n: p[1].n, f: p[1].f || null };
    })
  };
}

/**
 * The room's genres week by week (a play's genre is its song's first), the
 * most played named and the rest as Other; plays with no genre known aren't
 * counted.
 * @param {Array<{id: string, plays: Array}>} weeks - oldest first
 * @param {function(Object): (string|null)} genreOf - a play's genre
 * @returns {{weeks: string[], names: string[], n: number[][], other: number[], top: Array<Array>}|null}
 */
function genreWeeks(weeks, genreOf) {
  var per = weeks.map(function(wk) {
    var m = new Map();
    wk.plays.forEach(function(e) {
      if (!charts.counts(e)) return;
      var g = genreOf(e);
      if (g) m.set(g, (m.get(g) || 0) + 1);
    });
    return m;
  });
  var total = new Map();
  per.forEach(function(m) { m.forEach(function(n, g) { total.set(g, (total.get(g) || 0) + n); }); });
  if (!total.size) return null;
  var names = Array.from(total.entries()).sort(function(x, y) { return y[1] - x[1] || (x[0] < y[0] ? -1 : 1); }).slice(0, GENRES_SHOWN).map(function(p) { return p[0]; });
  var named = new Set(names);
  var last = per[per.length - 1];
  return {
    weeks: weeks.map(function(wk) { return wk.id; }),
    names: names,
    n: names.map(function(g) { return per.map(function(m) { return m.get(g) || 0; }); }),
    other: per.map(function(m) { var o = 0; m.forEach(function(n, g) { if (!named.has(g)) o += n; }); return o; }),
    // this week's genres, most played first
    top: Array.from(last.entries()).sort(function(x, y) { return y[1] - x[1] || (x[0] < y[0] ? -1 : 1); }).slice(0, TOP)
  };
}

/**
 * A week's stats from its plays and the weeks before it.
 * @param {string} id - the week ("2026-W49")
 * @param {Array<{id: string, plays: Array}>} weeks - this week last, up to AVG_WEEKS + 1 of them, oldest first
 * @param {{now: number, hidden?: function(string): boolean, house?: function(string): boolean, nameOf?: function(string): (string|null), genreOf?: function(Object): (string|null)}} opts
 */
function buildStats(id, weeks, opts) {
  var range = charts.rangeOf("week", id);
  var cur = weeks[weeks.length - 1];
  var before = weeks.slice(0, -1).map(function(wk) { return weekNumbers(wk.plays, opts); });
  var w = weekNumbers(cur.plays, opts);
  var t = tops(cur.plays, opts);
  var prev = before.length ? before[before.length - 1] : null;
  var genres = opts.genreOf ? genreWeeks(weeks.slice(-GENRE_WEEKS), opts.genreOf) : null;
  return JSON.parse(JSON.stringify(Object.assign({
    id: id, from: range.from, to: range.to, final: opts.now >= range.to,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || null // the days are the room's (the chart week's)
  }, w, {
    prev: prev,
    avg: average(before.slice(-AVG_WEEKS)),
    topArtists: t.artists,
    topDjs: t.djs,
    genres: genres
  })));
}

// ------------------------------------------------------------- service

/**
 * Reads each song's genre once a week: globalSongs/<id>/genres/0.
 * @param {object} db
 * @param {function(): number} now
 */
function genreLookup(db, now) {
  var cache = new Map(); // song id -> {g, at}
  var fresh = function(id) { var c = cache.get(id); return c && now() - c.at < GENRE_KEEP; };
  return {
    load: function(ids) {
      var want = Array.from(new Set(ids.filter(function(id) { return id && /^[^.#$[\]/]{1,200}$/.test(id) && !fresh(id); })));
      var i = 0;
      var next = function() {
        if (i >= want.length) return Promise.resolve();
        var batch = want.slice(i, i += GENRE_READS);
        return Promise.all(batch.map(function(id) {
          return db.ref("globalSongs/" + id + "/genres/0").once("value").then(function(s) {
            var g = s.val();
            cache.set(id, { g: typeof g === "string" && g ? g.slice(0, 80) : null, at: now() });
          }, function() { cache.set(id, { g: null, at: now() }); });
        })).then(next);
      };
      return next();
    },
    of: function(e) { var c = e && e.s ? cache.get(e.s) : null; return c ? c.g : null; }
  };
}

/**
 * The publisher.
 * @param {object} deps
 * @param {object} deps.db - firebase.database()
 * @param {function(): number} deps.now
 * @param {function(number, number): Promise<Array>} deps.playsBetween - playLog entries in [from, to)
 * @param {function(): Promise<number|null>} [deps.reaches] - how far back the play log's window holds every play
 * @param {function(string, *): Promise<boolean>} deps.write - publish a value (unchanged ones aren't sent)
 * @param {function(string): boolean} [deps.hidden]
 * @param {function(string): boolean} [deps.house]
 * @param {function(string): (string|null)} [deps.nameOf]
 */
function createRoomStats(deps) {
  var genres = genreLookup(deps.db, deps.now);
  /**
   * Publish a week's stats (this week when no id is given).
   * @param {string} [id]
   * @returns {Promise<boolean>} whether a week with plays was published
   */
  var refresh = function(id) {
    var now = deps.now();
    id = id || charts.weekId(now);
    var range = charts.rangeOf("week", id);
    if (!range || range.from > now) return Promise.resolve(false);
    var reach = deps.reaches ? deps.reaches() : Promise.resolve(null);
    return reach.then(function(covered) {
      // the weeks before, as far back as the window holds whole weeks (never a database read of older plays)
      var weeks = [];
      for (var wid = id, n = 0; n <= AVG_WEEKS; n++, wid = charts.previousId("week", wid)) {
        var r = charts.rangeOf("week", wid);
        if (n > 0 && (covered == null || r.from < covered)) break;
        weeks.unshift({ id: wid, from: r.from, to: r.to, plays: [] });
      }
      return deps.playsBetween(weeks[0].from, range.to).then(function(plays) {
        (plays || []).forEach(function(e) {
          var wk = weeks.find(function(x) { return e.w >= x.from && e.w < x.to; });
          if (wk) wk.plays.push(e);
        });
        if (!weeks[weeks.length - 1].plays.some(charts.counts)) return false;
        var recent = weeks.slice(-GENRE_WEEKS);
        var ids = [];
        recent.forEach(function(wk) { wk.plays.forEach(function(e) { if (e.s) ids.push(e.s); }); });
        return genres.load(ids).then(function() {
          var stats = buildStats(id, weeks, { now: now, hidden: deps.hidden, house: deps.house, nameOf: deps.nameOf, genreOf: genres.of });
          return deps.write("discover/stats/" + id, stats)
            .then(function() { return deps.write("discover/statsIds/" + id, true); })
            .then(function() { return true; });
        });
      });
    });
  };
  return {
    refresh: refresh,
    // the week that just ended, once more, so its numbers are final
    finish: function() { return refresh(charts.previousId("week", charts.weekId(deps.now()))); }
  };
}

module.exports = {
  createRoomStats: createRoomStats,
  buildStats: buildStats,
  weekNumbers: weekNumbers,
  genreWeeks: genreWeeks,
  average: average,
  AVG_WEEKS: AVG_WEEKS
};
