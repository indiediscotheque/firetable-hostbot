// The Indie Discotheque 100 for the years before it was counted down live:
// each worked out as the room's history stood on that year's December 31 (in
// TZ). Only the plays before then count, every DJ's vote fades from then, and
// "this year" is that year (countdown.js rankAt). Published beside the live
// years (countdown/years/<year>, with about.backfilled), so the list's page
// has every year and the first live countdown already has last year's list to
// move against.
//
// Which years: from 2016, the first year the room's logs (ADAM's, from May)
// name who played each song, the votes the list is made of; Last.fm's
// scrobbles before that have the plays but no DJs. Up to the year before the
// first one counted down live. A year counted down live is never written over;
// a backfilled one is worked out again each time this runs.
//
// What's different from a live year: Last.fm's listener counts are as they
// stood at that year's end, read from Last.fm's pages as the Wayback Machine
// saved them, else estimated from today's and not shown (lfm-past.js, kept in
// countdownLfm/<year>); and the first DJ isn't named (the live list leaves out
// those who keep their names off public pages; this run doesn't read members).
//
//   npm run history -- countdown-backfill [--from 2016] [--to 2025] [--write]
// The weekly run does it once by itself (ensureBackfill), when no year has been.
"use strict";

var countdown = require("./countdown");
var plan = require("../../lib/countdown-plan");
var lfmPast = require("./lfm-past");

var FIRST_YEAR = 2016;
var SIZE = 100;
var MIN_SONGS = 60; // fewer songs that qualify than this: the year isn't backfilled

/** The years already there: {year: "live" | "backfilled"}. */
async function yearsThere(c) {
  var keys = Object.keys((await c.get("countdown/years", { shallow: "true" })) || {}).filter(function(k) { return /^\d{4}$/.test(k); });
  var out = {};
  for (var i = 0; i < keys.length; i++) {
    var about = await c.get("countdown/years/" + keys[i] + "/about");
    out[keys[i]] = about && about.backfilled ? "backfilled" : "live";
  }
  return out;
}

/** The years to work out: FIRST_YEAR (or --from) up to the year before the first live one (or --to). */
function yearsToDo(there, opts, now, tz) {
  var current = plan.zoned(now, tz).y;
  var live = Object.keys(there).filter(function(y) { return there[y] === "live"; }).map(Number);
  var last = Math.min(live.length ? Math.min.apply(null, live) : current, current) - 1;
  if (opts.to) last = Math.min(last, Number(opts.to));
  var out = [];
  for (var y = Math.max(FIRST_YEAR, Number(opts.from) || FIRST_YEAR); y <= last; y++) if (there[y] !== "live") out.push(y);
  return out;
}

/** One song on a backfilled list, as the list's page shows it. */
function rowOf(r, rank, prev, ever) {
  var row = { rank: rank, s: r.s, a: r.a, t: r.t, type: r.type, cid: r.cid, djs: r.djs, years: r.years, y0: r.y0, y1: r.y1, plays: r.plays, yd: r.yd, lfm: r.lfm || 0, why: r.why };
  if (!prev) row.first = true;
  else if (prev[r.s]) { row.last = prev[r.s]; row.move = prev[r.s] - rank; }
  else row.move = ever[r.s] ? "re" : "new";
  return row;
}

/**
 * Work out every year that can be backfilled; with `write`, publish them.
 * @param {*} db - the history (store.open)
 * @param {Object} env - TZ, LASTFM_APIKEY, COUNTDOWN_PER_ARTIST, COUNTDOWN_ARTIST_GAP, and the bot's login
 * @param {{write?: boolean, client?: Object, from?: number, to?: number, now?: number, min?: Object, minSongs?: number, fetch?: Function, wait?: Function}} opts
 * @param {function(string): void} log
 * @returns {Promise<Object<string, Array<Object>>>} year -> its list
 */
async function backfill(db, env, opts, log) {
  opts = opts || {};
  var now = opts.now || Date.now();
  var tz = plan.zoneOf(env); // the countdown's own (COUNTDOWN_TZ, TZ, else America/Detroit): each year's list as at its midnight
  var c = opts.client || (opts.write ? require("./firebase").client(env) : null);
  var there = c ? await yearsThere(c) : {};
  var years = yearsToDo(there, opts, now, tz);
  if (!years.length) { log("countdown backfill: no years to work out"); return /** @type {Object<string, Array<Object>>} */ ({}); }
  var plays = countdown.readPlays(db), info = countdown.songInfo(db);
  // Last.fm as it stood at each year's end, not today (lfm-past.js): one run's lookups shared by the years
  var lfmState = {};
  var yearEnd = function(list, today, year) {
    return lfmPast.yearEnd(db, { year: year, at: plan.midnightAfter(year, tz), list: list, now: today, client: c, state: lfmState, fetch: opts.fetch, wait: opts.wait, log: log });
  };
  /** @type {Object<string, Array<Object>>} */
  var out = {};
  var prev = null, ever = {};
  for (var i = 0; i < years.length; i++) {
    var y = years[i];
    var got = await countdown.rankAt(db, env, { now: plan.midnightAfter(y, tz), size: SIZE, plays: plays, info: info, min: opts.min, yearEnd: yearEnd }, log);
    if (got.ranked.length < (opts.minSongs || MIN_SONGS)) { log("countdown backfill: " + y + ": only " + got.ranked.length + " songs qualify, left out"); continue; }
    var rows = got.ranked.map(function(r, k) { return rowOf(r, k + 1, prev, ever); });
    out[y] = rows;
    var year = { about: { backfilled: true, at: now, asOf: plan.midnightAfter(y, tz), size: rows.length } };
    rows.forEach(function(r) { year[r.rank] = JSON.parse(JSON.stringify(r)); });
    prev = {};
    rows.forEach(function(r) { prev[r.s] = r.rank; ever[r.s] = true; });
    log("countdown backfill: " + y + ": number one " + rows[0].a + " - " + rows[0].t);
    // published as each year is done: a run cut off by the job's time limit keeps the years it finished
    if (c && opts.write) {
      await c.update({ ["countdown/years/" + y]: year });
      log("countdown backfill: published " + y);
    }
  }
  return out;
}

/** The weekly run: backfill once, when no year has been backfilled or counted down yet. */
async function ensureBackfill(db, env, opts, log) {
  var c = opts.client || require("./firebase").client(env);
  var there = await yearsThere(c);
  if (Object.keys(there).some(function(y) { return there[y] === "backfilled"; })) return null;
  log("countdown backfill: none yet, working out the earlier years");
  return backfill(db, env, Object.assign({}, opts, { client: c, write: true }), log);
}

module.exports = { backfill: backfill, ensureBackfill: ensureBackfill, yearsToDo: yearsToDo, rowOf: rowOf, FIRST_YEAR: FIRST_YEAR };
