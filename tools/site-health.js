#!/usr/bin/env node
// Site health: what visitors' browsers reported in the last days (the site's
// js/telemetry.js, kept two weeks: app.js pruneReports).
//   - errors in the site's own scripts, grouped, with where they are in the
//     source (from the deployed source maps, when the file is still the
//     version that failed)
//   - how fast visits felt: the 75th percentile of each Web Vital, on phones
//     and on computers, rated as Google rates them, and each paint timing
//     visit by visit (slow for everyone, or a few visits far out?)
//   - what was behind the slow answers and the layout shifts (tools/site-slow.js)
//   - what browsers older than the site supports ran into, apart: theirs to
//     update, not the site's to fix
//   - a script cut short on its way (it can't be read there, and can here):
//     the visitor's connection, as one that didn't load at all
// Prints Markdown (and writes it to the GitHub job summary). Exits 1 when the
// site needs a look: an error in a script that's still live, one that keeps
// arriving after its script was replaced (pages older than the script are
// being served), a vital rated poor over enough visits, or a script that
// didn't load on that many (fewer: visitors' connections). Exits 75 when
// nothing needs a look as far as it could tell, but the site didn't answer
// this machine, so some errors couldn't be checked against the live scripts:
// no verdict (the workflow runs it again on another machine). Run by
// .github/workflows/site-health.yml;
// by hand: node tools/site-health.js [--days 7]  (needs the bot's .env and
// SITE_URL for the source maps).
"use strict";
var crypto = require("crypto");
var fs = require("fs");
var vm = require("vm");
var slowRows = require("./site-slow").slowRows;

var VITALS = {
  lcp: { label: "Largest paint", unit: "ms", good: 2500, poor: 4000 },
  inp: { label: "Response to input", unit: "ms", good: 200, poor: 500 },
  cls: { label: "Layout shift", unit: "", good: 0.1, poor: 0.25 },
  fcp: { label: "First paint", unit: "ms", good: 1800, poor: 3000 },
  ttfb: { label: "Server response", unit: "ms", good: 800, poor: 1800 }
};
var MIN_VISITS = 20; // fewer visits than this: too few to call a vital poor
// A paint this late (ms) isn't a slow page: it's a tab opened in the
// background, painted when someone first looked at it.
var FAR_OUT = 10000;
// Until this moment the site timed those too (js/telemetry.js leaves them out
// since, as Google's Web Vitals do). Reports from before it have their paint
// timings left out when the first paint was that late. Reports are kept two
// weeks: this rule can go in January 2027.
var TIMED_UNSEEN_UNTIL = Date.UTC(2026, 11, 17);

// ─── Source maps ────────────────────────────────────────────────────────────
var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function vlq(str) {
  var out = [], value = 0, shift = 0;
  for (var i = 0; i < str.length; i++) {
    var d = B64.indexOf(str[i]);
    if (d < 0) throw new Error("bad source map character " + str[i]);
    value += (d & 31) << shift;
    if (d & 32) { shift += 5; continue; }
    out.push(value & 1 ? -(value >> 1) : value >> 1);
    value = 0;
    shift = 0;
  }
  return out;
}

/**
 * Where a position in generated code comes from.
 * @param {{sources: string[], names?: string[], mappings: string}} map
 * @param {number} line - 1-based
 * @param {number} col - 1-based (as browsers report it)
 * @returns {{source: string, line: number, col: number, name: string|null}|null}
 */
function originalPosition(map, line, col) {
  var lines = String(map.mappings || "").split(";");
  var src = 0, oLine = 0, oCol = 0, nameIdx = 0, best = null;
  for (var l = 0; l < lines.length && l < line; l++) {
    var gCol = 0;
    var segs = lines[l] ? lines[l].split(",") : [];
    for (var s = 0; s < segs.length; s++) {
      var f = vlq(segs[s]);
      gCol += f[0];
      if (f.length > 1) { src += f[1]; oLine += f[2]; oCol += f[3]; }
      if (f.length > 4) nameIdx += f[4];
      if (l === line - 1 && f.length > 1 && gCol <= col - 1) {
        best = { source: map.sources[src], line: oLine + 1, col: oCol + 1, name: f.length > 4 && map.names ? map.names[nameIdx] : null };
      }
    }
  }
  return best;
}

/** "js/chat.js?v=abc" → { path: "js/chat.js", v: "abc" } */
function splitFile(f) {
  var m = /^([^?#]*)(?:\?(?:.*&)?v=([0-9a-f]{10}))?/.exec(String(f || ""));
  return { path: m ? m[1] : "", v: m && m[2] ? m[2] : null };
}

// The web host's firewall refuses a machine's requests now and then, one in
// a few or all of them for minutes (December 2026). A script that couldn't be
// read was taken for one that had been replaced, and a run that reached
// nothing passed. So: each read is tried a few times, and one that never got
// an answer says so (unread), which is no verdict at all.
var TRIES = 4;
var PAUSE = 5000; // ms before the second try, growing by as much each time

/**
 * Read an address on the site, trying again when there's no answer (or the
 * server's own error). Once one address has had no answer on every try, the
 * site is taken as not answering this machine and the rest get one try each.
 * @param {string|URL} url
 * @param {{down?: boolean, tries?: number, pause?: number}} state - shared between reads
 * @returns {Promise<Response|null>} null: no answer
 */
async function ask(url, state) {
  var tries = state.down ? 1 : state.tries || TRIES;
  for (var i = 1; i <= tries; i++) {
    try {
      var res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (res.status < 500) return res;
    } catch (e) { /* no answer: again */ }
    if (i < tries) await new Promise(function(r) { setTimeout(r, (state.pause === undefined ? PAUSE : state.pause) * i); });
  }
  state.down = true;
  return null;
}

/**
 * The live copy of a script: its source map when it's still the version a
 * report came from (null: a newer deploy replaced it), when the live copy was
 * last changed (the server's Last-Modified; null when it doesn't say), same:
 * true when it's that version (with or without a map), and unread: true
 * when the site gave no answer, so none of it is known.
 * @param {string} site
 * @param {string} path
 * @param {string} v
 * @param {Object} cache - also holds the reads' shared state (cache.state)
 * @returns {Promise<{map: Object|null, modified: number|null, same?: boolean, unread?: boolean, code?: string}>}
 */
async function liveCopy(site, path, v, cache) {
  var key = path + "?" + v;
  if (key in cache) return cache[key];
  /** @type {{map: Object|null, modified: number|null, same?: boolean, unread?: boolean, code?: string}} */
  var out = cache[key] = { map: null, modified: null };
  var state = cache.state = cache.state || {};
  var res = await ask(new URL(path, site), state);
  if (!res) { out.unread = true; return out; }
  if (!res.ok) return out;
  var when = Date.parse(res.headers.get("last-modified") || "");
  if (isFinite(when)) out.modified = when;
  var code = await res.text().catch(function() { return null; });
  if (code === null) { out.unread = true; return out; }
  if (crypto.createHash("sha256").update(code).digest("hex").slice(0, 10) !== v) return out;
  out.same = true; // still live, whether or not its map can be read (then without the line in the source)
  var ref = /\/\/# sourceMappingURL=(\S+)\s*$/.exec(code);
  out.code = code;
  if (!ref) return out;
  var mres = await ask(new URL(ref[1], new URL(path, site)), state);
  if (mres && mres.ok) out.map = await mres.json().catch(function() { return null; });
  return out;
}

// An error whose script was replaced is done with, unless it keeps arriving:
// this many reports made well after the live copy went up means pages older
// than the script were being served (a deploy that put new scripts under
// pages it couldn't rebuild: every library page's script failed for 30 hours
// in December 2026, and each report named the old version). A tab left open
// since before the change reports once, so a few are expected.
// It's a problem while it's still going on: until it has been quiet for ten
// times as long as its reports were apart (6 hours at least, two days at most).
var STILL_ARRIVING = 10;
var AFTER_REPLACED = 2 * 60 * 60 * 1000;
var QUIET_MIN = 6 * 60 * 60 * 1000;
var QUIET_MAX = 48 * 60 * 60 * 1000;

/**
 * An error's reports made well after its script's live copy was last changed.
 * @param {{times: number[], last: number}} g
 * @param {number|null} modified - the live copy's Last-Modified
 * @param {number} now
 * @returns {{n: number, going: boolean}} n: how many (0 under STILL_ARRIVING,
 *   or when the server doesn't say when); going: they haven't stopped
 */
function arrivingSince(g, modified, now) {
  if (!modified) return { n: 0, going: false };
  var after = (g.times || []).filter(function(t) { return t > modified + AFTER_REPLACED; }).sort(function(x, y) { return x - y; });
  if (after.length < STILL_ARRIVING) return { n: 0, going: false };
  var apart = (after[after.length - 1] - after[0]) / (after.length - 1);
  var quiet = Math.min(QUIET_MAX, Math.max(QUIET_MIN, 10 * apart));
  return { n: after.length, going: now - g.last <= quiet };
}

// ─── Summaries ──────────────────────────────────────────────────────────────
function p75(values) {
  if (!values.length) return null;
  var s = values.slice().sort(function(a, b) { return a - b; });
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.75) - 1)];
}

/** The value a share of visits (0.5: half) came in under. */
function under(values, share) {
  if (!values.length) return null;
  var s = values.slice().sort(function(a, b) { return a - b; });
  return s[Math.min(s.length - 1, Math.ceil(s.length * share) - 1)];
}

/**
 * A paint timing visit by visit: phones and computers, on Live and on
 * Discover. Slow for everyone, or a few visits far out?
 * @param {Object} reports - clientVitals
 * @param {string} name - "lcp" or "fcp"
 * @returns {Array<{who: string, visits: number, n: number, half: number, most: number, nearlyAll: number, far: number, slowest: number}>}
 */
function spread(reports, name) {
  var rows = {};
  Object.values(reports || {}).forEach(function(r) {
    r = counted(r);
    if (!r) return;
    var who = (r.mob ? "phones" : "computers") + ", " + (r.view === "discover" ? "Discover" : "Live");
    var row = rows[who] || (rows[who] = { who: who, visits: 0, values: [] });
    row.visits++;
    if (typeof r[name] === "number") row.values.push(r[name]);
  });
  return Object.keys(rows).sort().map(function(who) {
    var v = rows[who].values;
    return { who: who, visits: rows[who].visits, n: v.length, half: under(v, 0.5), most: under(v, 0.75), nearlyAll: under(v, 0.9),
      far: v.filter(function(x) { return x > FAR_OUT; }).length, slowest: v.length ? Math.max.apply(null, v) : null };
  });
}

function secs(ms) { return ms == null ? "–" : ms >= 10000 ? Math.round(ms / 1000) + " s" : (ms / 1000).toFixed(1) + " s"; }

function spreadRows(reports, name) {
  var rows = spread(reports, name);
  if (!rows.length) return [];
  var lines = ["", "### " + VITALS[name].label + ", visit by visit", "", "| | visits | measured | half under | 3 in 4 under | 9 in 10 under | over " + FAR_OUT / 1000 + " s | slowest |", "|---|---:|---:|---:|---:|---:|---:|---:|"];
  rows.forEach(function(r) {
    lines.push("| " + r.who + " | " + r.visits + " | " + r.n + " | " + secs(r.half) + " | " + secs(r.most) + " | " + secs(r.nearlyAll) + " | " + r.far + " | " + secs(r.slowest) + " |");
  });
  return lines;
}

function rate(name, value) {
  var v = VITALS[name];
  if (value == null) return "";
  return value <= v.good ? "good" : value <= v.poor ? "needs work" : "poor";
}

function fmt(name, value) {
  if (value == null) return "–";
  return name === "cls" ? value.toFixed(2) : Math.round(value) + " ms";
}

// the browser putting off a resize to the next frame: harmless, nothing to fix
// (the site leaves it out since December 2026; older reports still have it)
var NOT_OURS = /ResizeObserver loop/i;
// what the site says when one of its own scripts didn't load (js/telemetry.js):
// the visitor's connection or the host, not the code, unless it's most visits
var DIDNT_LOAD = "A script didn't load";
/**
 * Can this script be read? A "SyntaxError" in one that can, and is the very
 * copy that's live, is a download cut short: the browser had half of it
 * (December 29, 2026: a crawler that left pages mid-load, taken for a broken deploy).
 */
function readable(code) {
  try { new vm.Script(code); return true; } catch (e) { return false; }
}
// what it puts before an error from a browser older than it supports
// (tools/minify.mjs in firetable-user: Safari 15.4 and its day's Chrome and
// Firefox), which can't read its scripts: the browser's to update
var TOO_OLD = "This browser is older than the site supports";
// the same floor by version, for a browser as the site names it ("Chrome 89 / Android")
var FLOOR = { Chrome: 93, Edge: 93, Firefox: 92, Safari: 15.4, Opera: 79, Samsung: 17 };
function belowFloor(browser) {
  var m = /^(\w+) (\d+(?:\.\d+)?) \//.exec(String(browser || ""));
  return !!(m && FLOOR[m[1]] && Number(m[2]) < FLOOR[m[1]]);
}

/** A database key in a message (chatData/-Nx…/reactions) as <key>, so one error is one row. */
function foldKeys(m) {
  return String(m || "").replace(/\/-[A-Za-z0-9_-]{19}(?![A-Za-z0-9_-])/g, "/<key>");
}

/**
 * Errors grouped by what and where, most reported first.
 * @param {Object} reports - clientErrors
 */
function groupErrors(reports) {
  var groups = {};
  Object.keys(reports || {}).forEach(function(id) {
    var r = reports[id] || {};
    var m = foldKeys(r.m);
    if (NOT_OURS.test(m)) return;
    var file = splitFile(r.f);
    var key = [m, file.path, r.l, r.c].join("|");
    var g = groups[key] || (groups[key] = { m: m, old: m.indexOf(TOO_OLD) === 0, path: file.path, v: file.v, l: r.l || 0, c: r.c || 0, st: r.st || "", count: 0, last: 0, times: [], browsers: {}, pages: {} });
    g.count++;
    g.times.push(r.at || 0);
    if ((r.at || 0) > g.last) { g.last = r.at || 0; g.v = file.v; g.st = r.st || g.st; }
    if (r.b) g.browsers[r.b] = (g.browsers[r.b] || 0) + 1;
    if (r.p) g.pages[r.p] = (g.pages[r.p] || 0) + 1;
  });
  return Object.values(groups).map(function(g) {
    // reports from before the site said so itself: every browser that sent it is older than the floor
    var names = Object.keys(g.browsers);
    if (!g.old && names.length && names.every(belowFloor)) g.old = true;
    return g;
  }).sort(function(a, b) { return b.count - a.count || b.last - a.last; });
}

/**
 * A visit's report as it counts: one from before the site left unseen tabs
 * out, whose first paint came that late, without its paint timings.
 */
function counted(r) {
  if (!r || !(r.at < TIMED_UNSEEN_UNTIL) || !(r.fcp > FAR_OUT)) return r;
  var o = Object.assign({}, r);
  delete o.fcp;
  delete o.lcp;
  return o;
}

/**
 * The 75th percentile of each vital, for phones, computers and all visits.
 * @param {Object} reports - clientVitals
 */
function vitalsBy(reports) {
  var rows = { phones: [], computers: [], all: [] };
  Object.values(reports || {}).forEach(function(r) {
    r = counted(r);
    if (!r) return;
    rows.all.push(r);
    rows[r.mob ? "phones" : "computers"].push(r);
  });
  var out = {};
  Object.keys(rows).forEach(function(k) {
    var o = { visits: rows[k].length };
    Object.keys(VITALS).forEach(function(n) {
      o[n] = p75(rows[k].map(function(r) { return r[n]; }).filter(function(x) { return typeof x === "number"; }));
    });
    out[k] = o;
  });
  return out;
}

function esc(s) { return String(s == null ? "" : s).replace(/\|/g, "\\|").replace(/\s+/g, " ").trim(); }
function top(counts, n) {
  return Object.keys(counts).sort(function(a, b) { return counts[b] - counts[a]; }).slice(0, n)
    .map(function(k) { return k + " (" + counts[k] + ")"; }).join(", ");
}

function day(ms) { return ms ? new Date(ms).toISOString().slice(5, 10) : "?"; }

/** The site's own errors, most reported first: the table, what's a problem (pushed to `problems`), and what couldn't be checked (`unchecked`). */
async function errorRows(groups, d, problems, unchecked) {
  var lines = ["| times | error | where | still live | last seen | browsers | pages |", "|---:|---|---|---|---|---|---|"];
  for (var i = 0; i < groups.length && i < 40; i++) {
    var g = groups[i];
    var unloaded = g.m === DIDNT_LOAD;
    var at = unloaded ? { where: g.path, live: g.count >= MIN_VISITS } : await d.live(g);
    if (at.unread) unchecked.push(g.count + "× " + g.m);
    if (at.cut) unloaded = true; // the connection's, as one that didn't load at all
    if (at.live) problems.push(g.count + "× " + g.m + (unloaded ? ": " + g.path : at.arriving ? " (" + at.arriving + "× since its script was replaced: are pages older than the script being served?)" : ""));
    lines.push("| " + g.count + " | " + esc(g.m).slice(0, 160) + " | " + esc(at.where) + " | " + (unloaded ? (at.live ? "**on " + g.count + " visits**" : "the connection, " + g.count + "×") : at.unread ? "**couldn't check**: the site didn't answer" : at.arriving ? "**replaced, yet " + at.arriving + "× since**: pages older than the script?" : at.live ? "**yes**" : "no, since replaced" + (at.arrived ? " (" + at.arrived + "× came after it was, from pages older than the script; stopped " + day(g.last) + ")" : "")) + " | " +
      day(g.last) + " | " + esc(top(g.browsers, 3)) + " | " + esc(top(g.pages, 3)) + " |");
  }
  if (groups.length > 40) lines.push("", "…and " + (groups.length - 40) + " more.");
  return lines.concat("");
}

/** What browsers older than the site supports ran into: listed, never a problem. */
function oldRows(groups) {
  if (!groups.length) return [];
  var lines = ["## In browsers older than the site supports", "",
    "The site's scripts are written for Safari 15.4 (2022) and the Chrome and Firefox of its day; an older browser can't read them, and is told so on the page. Theirs to update, nothing to fix here, unless a browser in this list is one the site should still run in.", "",
    "| times | what it ran into | where | last seen | browsers | pages |", "|---:|---|---|---|---|---|"];
  groups.slice(0, 15).forEach(function(g) {
    var what = g.m.indexOf(TOO_OLD) === 0 ? g.m.slice(TOO_OLD.length).replace(/^:\s*/, "") : g.m;
    lines.push("| " + g.count + " | " + esc(what).slice(0, 160) + " | " + esc(g.path + (g.l ? ":" + g.l + ":" + g.c : "")) + " | " + day(g.last) + " | " +
      esc(top(g.browsers, 3)) + " | " + esc(top(g.pages, 3)) + " |");
  });
  return lines.concat("");
}

/** The vitals table, and which are a problem (pushed to `problems`). */
function vitalRows(vit, problems) {
  var names = Object.keys(VITALS);
  var lines = ["| | visits | " + names.map(function(n) { return VITALS[n].label; }).join(" | ") + " |", "|---|---:|" + names.map(function() { return "---"; }).join("|") + "|"];
  ["phones", "computers", "all"].forEach(function(k) {
    var o = vit[k];
    lines.push("| " + k + " | " + o.visits + " | " + names.map(function(n) {
      var r = rate(n, o[n]);
      if (r === "poor" && o.visits >= MIN_VISITS && k !== "all" && (n === "lcp" || n === "inp" || n === "cls")) problems.push(VITALS[n].label + " on " + k + ": " + fmt(n, o[n]));
      return fmt(n, o[n]) + (r ? " (" + r + ")" : "");
    }).join(" | ") + " |");
  });
  return lines;
}

/**
 * The report and whether the site needs a look.
 * @param {{errors: Object, vitals: Object, slow?: Object|null, place?: function(string, number): Promise<string>, days: number, live: function(Object): Promise<{where: string, live: boolean, cut?: boolean, arriving?: number, arrived?: number, unread?: boolean}>}} d
 *   live(group): where in the source, whether that script is still the live
 *   one, cut when the visitor only got half of it, (replaced, yet still arriving) how many reports since, arrived when
 *   those have stopped, and unread when the site gave no answer
 */
async function report(d) {
  var problems = [];
  var groups = groupErrors(d.errors);
  var ours = groups.filter(function(g) { return !g.old; });
  var unseen = Object.values(d.vitals || {}).filter(function(r) { return r && counted(r) !== r; }).length;
  var lines = ["# Site health: the last " + d.days + " days", "", "## Errors in the site's scripts", ""];
  var unchecked = [];
  lines = lines.concat(ours.length ? await errorRows(ours, d, problems, unchecked) : ["None reported.", ""], oldRows(groups.filter(function(g) { return g.old; })));
  if (unchecked.length) lines.push("**Couldn't check " + unchecked.length + " of these:** the site didn't answer this machine (its host's firewall refuses one now and then), so whether their scripts are still live isn't known. This run is no verdict on them; another machine tries again.", "");
  lines.push("## How fast visits felt (75th percentile)", "");
  lines = lines.concat(vitalRows(vitalsBy(d.vitals), problems));
  lines.push("", "Good / poor: largest paint 2.5 s / 4 s, response to input 200 / 500 ms, layout shift 0.1 / 0.25 (Google's Core Web Vitals). " +
    "A vital counts as a problem when it's poor over " + MIN_VISITS + " or more visits. A paint is timed only on a page that was being looked at: a tab opened in the background paints when it's first shown, which says nothing of the site's speed.");
  if (unseen) lines.push("", unseen + " visit" + (unseen === 1 ? "" : "s") + " from before the site left those out (December 17) had a first paint over " + FAR_OUT / 1000 + " s, and are left out of the paint timings here.");
  lines = lines.concat(spreadRows(d.vitals, "lcp"), spreadRows(d.vitals, "fcp"));
  if (d.slow !== undefined) lines = lines.concat(await slowRows(d.slow, d.place));
  if (problems.length) lines.push("", "**Needs a look:** " + problems.map(esc).join("; "));
  return { markdown: lines.join("\n") + "\n", problems: problems, unchecked: unchecked };
}

// How a run ends: 0 nothing to look at, 1 the site needs a look, and 75 (the
// shell's "try again later") when nothing needs a look as far as could be
// told but some errors couldn't be checked: the workflow then runs it again
// on another machine instead of passing.
var UNCHECKED = 75;
function exitCode(out) { return out.problems.length ? 1 : out.unchecked && out.unchecked.length ? UNCHECKED : 0; }

/**
 * A script and a character in it, as a line of the source: "js/chat.js:120",
 * while that version is live; else the script's name.
 */
async function placeOf(site, f, c, cache) {
  var file = splitFile(f);
  if (!site || !file.v || !/^(js|embed)\//.test(file.path)) return file.path || String(f);
  var copy = await liveCopy(site, file.path, file.v, cache);
  if (!copy.same || !copy.map || !copy.code) return file.path;
  var before = copy.code.slice(0, c).split("\n");
  var o = originalPosition(copy.map, before.length, before[before.length - 1].length + 1);
  return o ? o.source.replace(/^(\.\.\/)+/, "") + ":" + o.line + (o.name ? " (" + o.name + ")" : "") : file.path;
}

// ─── Run ────────────────────────────────────────────────────────────────────
async function main() {
  var args = process.argv.slice(2);
  var days = Number(args[args.indexOf("--days") + 1]) || 7;
  try { process.loadEnvFile(); } catch (e) { /* no .env: the environment's own */ }
  var db = require("./history/firebase").client(process.env);
  var since = Date.now() - days * 24 * 60 * 60 * 1000;
  var read = function(path) { return db.get(path, { orderBy: '"at"', startAt: String(since) }).then(function(v) { return v || {}; }); };
  // (the rules may not know clientSlow yet: the rest is still worth its report)
  var data = await Promise.all([read("clientErrors"), read("clientVitals"), read("clientSlow").catch(function() { return null; })]);
  var site = process.env.SITE_URL ? String(process.env.SITE_URL).replace(/\/*$/, "/") : null;
  var maps = {};
  var out = await report({
    errors: data[0], vitals: data[1], slow: data[2], days: days,
    place: function(f, c) { return placeOf(site, f, c, maps); },
    live: async function(g) {
      var where = g.path + ":" + g.l + ":" + g.c;
      if (!site || !g.v || !/^(js|embed)\//.test(g.path)) return { where: where, live: !g.v };
      var copy = await liveCopy(site, g.path, g.v, maps);
      if (copy.unread) return { where: where, live: false, unread: true };
      if (!copy.same) {
        // a different copy is live now: done with, unless it keeps arriving
        var since = arrivingSince(g, copy.modified, Date.now());
        return { where: where, live: since.going, arriving: since.going ? since.n : 0, arrived: since.n };
      }
      if (/\bSyntaxError\b/.test(g.m) && copy.code && readable(copy.code)) return { where: g.path, live: g.count >= MIN_VISITS, cut: true };
      var o = copy.map ? originalPosition(copy.map, g.l, g.c) : null;
      return { where: o ? o.source.replace(/^(\.\.\/)+/, "") + ":" + o.line + (o.name ? " (" + o.name + ")" : "") : where, live: true };
    }
  });
  process.stdout.write(out.markdown);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out.markdown);
  if (out.problems.length) console.log("::error::The site needs a look: " + out.problems.join("; "));
  else if (out.unchecked.length) console.log("::warning::The site didn't answer this machine, so " + out.unchecked.length + " errors couldn't be checked against the live scripts.");
  process.exitCode = exitCode(out);
}

if (require.main === module) {
  main().catch(function(err) {
    console.log("::error::Site health couldn't run: " + err.message);
    process.exitCode = 1;
  });
}

module.exports = { main: main, ask: ask, exitCode: exitCode, UNCHECKED: UNCHECKED, spread: spread, under: under, counted: counted, TOO_OLD: TOO_OLD, belowFloor: belowFloor, arrivingSince: arrivingSince, liveCopy: liveCopy, foldKeys: foldKeys, originalPosition: originalPosition, splitFile: splitFile, groupErrors: groupErrors, vitalsBy: vitalsBy, p75: p75, report: report, vlq: vlq };
