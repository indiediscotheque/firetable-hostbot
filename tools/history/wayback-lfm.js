// The countdown's earlier years' Last.fm listeners, as the Wayback Machine
// saved Last.fm's pages around each December 31 (the owner, December 11,
// 2026), gathered from a computer archive.org will answer.
//
// archive.org refuses GitHub's runners (HTTP 429 at the first request, the run
// of December 11, 2026), so the Play history run can only estimate them. This
// runs anywhere else with the bot's .env (a home computer, the bot's server):
// for each backfilled year it takes the songs on the published list
// (countdown/years/<year>), finds each one's number then the way the Play
// history run would (lfm-past.js: the copies either side of midnight, in
// proportion, at archive.org's pace), and with --write saves what it found in
// countdownLfm/<year>/<song> ({how: "archived"}). The next Play history run
// with countdown_backfill reads those first: it ranks by them, shows them, and
// never asks for them again. Nothing is estimated or saved for a song with no
// usable copy (the Play history run estimates those).
//
// The pages it reads are kept in the history's lookups (history-data/), so a
// run stopped part way picks up where it left off.
//
//   npm run history -- wayback-lfm [--from 2016] [--to 2025] [--minutes 600] [--write]
"use strict";

var tags = require("../../lib/tags");
var plan = require("../../lib/countdown-plan");
var lfmPast = require("./lfm-past");

var MINUTES = 600; // archive.org's pace is 15 requests a minute: ten years can take a few hours

/** A published row as a candidate lfm-past.js can look up: its lead artist and base title, as the ranking names them. */
function candidateOf(r) {
  var p = tags.parse(r.a || "", r.t || "");
  return { s: r.s, a: r.a, t: r.t, lead: (p.artists && p.artists[0]) || r.a, base: p.title || r.t };
}

/** Saved year-end numbers, less the estimates. */
function withoutEstimates(saved) {
  var out = {};
  Object.keys(saved || {}).forEach(function(k) { if (saved[k] && saved[k].how !== "estimated") out[k] = saved[k]; });
  return out;
}

/** The backfilled years (a live year has the bot's own Dec 31 numbers), from..to. */
async function backfilledYears(c, opts) {
  var keys = Object.keys((await c.get("countdown/years", { shallow: "true" })) || {}).filter(function(k) { return /^\d{4}$/.test(k); }).sort();
  var out = [];
  for (var i = 0; i < keys.length; i++) {
    var y = Number(keys[i]);
    if ((opts.from && y < Number(opts.from)) || (opts.to && y > Number(opts.to))) continue;
    var about = await c.get("countdown/years/" + y + "/about");
    if (about && about.backfilled) out.push(y);
  }
  return out;
}

/** A year's published songs, in rank order. */
async function yearSongs(c, y) {
  var year = (await c.get("countdown/years/" + y)) || {};
  return Object.keys(year).filter(function(k) { return /^\d+$/.test(k) && year[k] && year[k].s; })
    .sort(function(a, b) { return Number(a) - Number(b); }).map(function(k) { return candidateOf(year[k]); });
}

/**
 * Look the backfilled years' songs up on the Wayback Machine; with `write`, save what's found.
 * @param {*} db - the history (its lookups keep the pages read)
 * @param {Object} env - the bot's login, TZ / COUNTDOWN_TZ
 * @param {{write?: boolean, client?: Object, from?: number, to?: number, minutes?: number, fetch?: Function, wait?: Function}} opts
 * @param {function(string): void} log
 * @returns {Promise<{years: Array<number>, found: number, refused: ?string}>}
 */
async function gather(db, env, opts, log) {
  opts = opts || {};
  var c = opts.client || require("./firebase").client(env);
  var tz = plan.zoneOf(env);
  var years = await backfilledYears(c, opts);
  if (!years.length) { log("wayback-lfm: no backfilled years to look up (run Play history with countdown_backfill first)"); return { years: [], found: 0, refused: null }; }
  /** @type {any} */
  var state = { maxMs: Number(opts.minutes || MINUTES) * 60000, max: Infinity };
  var found = 0;
  // only what was found is written (and only with --write); a dry run reads the same
  // (an estimate saved by an earlier run is looked up again: a real number replaces it)
  var target = { get: async function(p) { return withoutEstimates(await c.get(p)); }, update: async function(u) { found += Object.keys(u).length; if (opts.write) await c.update(u); } };
  for (var i = 0; i < years.length && !state.down; i++) {
    var list = await yearSongs(c, years[i]);
    // no "today" number: nothing is estimated, so only archived numbers are saved
    await lfmPast.yearEnd(db, { year: years[i], at: plan.midnightAfter(years[i], tz), list: list, now: function() { return 0; }, client: target,
      state: state, fetch: opts.fetch, wait: opts.wait, log: log });
  }
  if (state.down) log("wayback-lfm: archive.org isn't answering this computer either (" + state.firstError + "); try again later, or from another connection");
  else if (state.over) log("wayback-lfm: stopped at the time limit; run it again to carry on (the pages read are kept)");
  log("wayback-lfm: " + found + " year-end numbers " + (opts.write ? "saved" : "found (not saved: add --write)") +
    (found && opts.write ? ". Run Play history with countdown_backfill and publish ticked to rank and show them" : ""));
  return { years: years, found: found, refused: state.down ? state.firstError : null };
}

module.exports = { gather: gather, candidateOf: candidateOf };
