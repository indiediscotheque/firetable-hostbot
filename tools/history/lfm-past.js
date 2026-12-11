// Last.fm's listeners as they were at the end of a year gone by (the owner,
// December 11, 2026), for the countdown's years worked out afterwards
// (countdown-backfill.js). Last.fm gives today's number only: a song that took
// off in 2022 shouldn't rank, or show, in the 2016 list as it stands now.
//
// For each year, each candidate's number comes from, first to last:
//   1. what's saved (countdownLfm/<year>/<song>: the bot's on the night, or
//      an earlier run's), never asked again
//   2. "archived": the song's Last.fm page as the Wayback Machine saved it
//      around that December 31 (its "Listeners"): the two copies either side,
//      in proportion, or one alone within WINDOW_DAYS. One lookup of the
//      page's copies a song (all years), then a page a copy, kept in the
//      history's lookups, and the year's number saved in countdownLfm
//   3. "estimated": today's number scaled back: by the share of the song's
//      life (from its first year in the room) that had passed then, corrected
//      by how far that was off for the year's songs that were archived.
//      Ranked by, never shown (why each song is there says no number)
// Only the year's best CANDIDATES_ASKED by the room's own score are looked up
// (the rest can't reach the list on Last.fm's nudge alone, up to 20%), each
// DELAY_MS apart (archive.org allows about 15 requests a minute and blocks an
// address that asks faster, for an hour or more: the run of December 11, 2026
// asked a second apart and got nothing back), at most MAX_REQUESTS a run and
// MAX_MINUTES (a run must finish, and publish, inside the job's time limit).
// When DOWN_AFTER requests in a row get no answer, archive.org is taken to be
// refusing this run and isn't asked again until the next. Each year's numbers
// are saved as it's done, and songs left for later aren't saved, so the next
// run asks for them.
"use strict";

var WAYBACK = "https://web.archive.org";
var WINDOW_DAYS = 120;           // one copy alone counts this close to Dec 31
var SPAN_DAYS = 3 * 365;         // two copies around it at most this far either side
var CANDIDATES_ASKED = 200;
var MAX_REQUESTS = 3000;
var MAX_MINUTES = 90;            // a run's lookups stop here, whatever's left (the job has its own time limit)
var DELAY_MS = 4000;              // 15 a minute
var DOWN_AFTER = 5;               // requests in a row with no answer: archive.org isn't answering this run
var DAY = 86400000;

/** A Last.fm page's path for a song: "www.last.fm/music/Cut+Copy/_/Lights+%26+Music" */
function pageUrl(artist, title) {
  var enc = function(s) { return encodeURIComponent(String(s || "").trim()).replace(/%20/g, "+"); };
  return "www.last.fm/music/" + enc(artist) + "/_/" + enc(title);
}

/** "1,234,567" / "1.2M" / "12K" -> a number, or null */
function toNumber(s) {
  var m = /^([\d.,]+)\s*([KkMm])?$/.exec(String(s || "").trim());
  if (!m) return null;
  var n = m[2] ? parseFloat(m[1].replace(/,/g, "")) * (/m/i.test(m[2]) ? 1e6 : 1e3) : Number(m[1].replace(/[.,]/g, ""));
  return n > 0 ? Math.round(n) : null;
}

/**
 * The listeners a saved Last.fm track page shows, whatever its layout: the
 * 2015-on header ("Listeners" over a counter whose title is the full number)
 * or the older "12,345 listeners".
 */
function listenersIn(html) {
  html = String(html || "");
  var m = /Listeners\s*<\/h\d>[\s\S]{0,600}?title="([\d,]+)"/i.exec(html) ||
    /Listeners\s*<\/h\d>[\s\S]{0,600}?>\s*([\d.,]+\s*[KkMm]?)\s*</i.exec(html) ||
    /([\d,]{1,15})\s*(?:<\/[a-z]+>\s*)*listeners\b/i.exec(html);
  return m ? toNumber(m[1]) : null;
}

/** "20161230084512" -> ms */
function tsMs(ts) {
  var s = String(ts);
  return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10) || 0, +s.slice(10, 12) || 0, +s.slice(12, 14) || 0);
}

/**
 * The number at `at` from copies [{ms, n}]: the two either side in
 * proportion, else one alone close enough; null when none will do.
 */
function atMoment(copies, at) {
  /** @type {any} */
  var before = null;
  /** @type {any} */
  var after = null;
  copies.forEach(function(c) {
    if (!(c.n > 0)) return;
    if (c.ms <= at && (!before || c.ms > before.ms)) before = c;
    if (c.ms > at && (!after || c.ms < after.ms)) after = c;
  });
  if (before && after && at - before.ms <= SPAN_DAYS * DAY && after.ms - at <= SPAN_DAYS * DAY) {
    return Math.round(before.n + (after.n - before.n) * (at - before.ms) / (after.ms - before.ms));
  }
  var one = [before, after].filter(function(c) { return c && Math.abs(c.ms - at) <= WINDOW_DAYS * DAY; })
    .sort(function(x, y) { return Math.abs(x.ms - at) - Math.abs(y.ms - at); })[0];
  return one ? one.n : null;
}

/** The share of a song's Last.fm listeners it likely had at the end of `year`, from its first year: in proportion to its life so far. */
function lifeShare(firstYear, year, nowYear) {
  var y0 = Math.min(Number(firstYear) || year, year);
  return Math.max(0.05, Math.min(1, (year - y0 + 1) / (nowYear - y0 + 1)));
}

/** The median of a list (1 when empty). */
function median(xs) {
  if (!xs.length) return 1;
  var s = xs.slice().sort(function(a, b) { return a - b; });
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

// ------------------------------------------------------- the Wayback Machine

function lookup(db, kind, query) {
  var r = db.prepare("SELECT result FROM lookups WHERE kind = ? AND query = ?").get(kind, query);
  return r ? JSON.parse(r.result) : undefined;
}
function keep(db, kind, query, value) {
  db.prepare("INSERT OR REPLACE INTO lookups (kind, query, result, fetched_at) VALUES (?, ?, ?, ?)").run(kind, query, JSON.stringify(value), Date.now());
}

/** A request that got no answer: noted (the first one's reason is logged), and DOWN_AFTER in a row stop the run's lookups. */
function noAnswer(c, why) {
  if (!c.firstError) c.firstError = why;
  c.fails = (c.fails || 0) + 1;
  if (c.fails >= DOWN_AFTER) { c.down = true; c.over = true; }
}

/** One polite request (DELAY_MS apart; a refusal or an outage is tried again, then given up on: null). */
async function ask(c, url) {
  if (c.requests >= c.max || Date.now() - c.started > c.maxMs) c.over = true;
  if (c.over) return null;
  for (var attempt = 0; attempt < 3; attempt++) {
    c.requests++;
    await c.wait(DELAY_MS * (attempt ? 4 * attempt : 1));
    try {
      var res = await c.fetch(url, { headers: { "User-Agent": "firetable-history (year-end listeners for a countdown)" }, signal: AbortSignal.timeout(30000) });
      if (res.status === 429 || res.status >= 500) { noAnswer(c, "HTTP " + res.status); if (c.down) return null; continue; }
      c.fails = 0;
      return res.ok ? await res.text() : "";
    } catch (e) {
      noAnswer(c, String((e && (e.cause && e.cause.code || e.name)) || e));
      if (c.down) return null;
    }
  }
  return null;
}

/** The page's copies the Wayback Machine has (each year's, a few around year-ends): [{ts, url}], null when it couldn't say. */
async function copiesOf(c, page) {
  var kept = lookup(c.db, "wb-cdx", page);
  if (kept) return kept;
  var text = await ask(c, WAYBACK + "/cdx/search/cdx?url=" + encodeURIComponent(page) + "&output=json&fl=timestamp,original&filter=statuscode:200&collapse=timestamp:8&limit=2000");
  if (text == null) return null;
  var rows = [];
  try { rows = text.trim() ? JSON.parse(text).slice(1) : []; } catch (e) { return null; }
  var out = rows.map(function(r) { return { ts: r[0], url: r[1] }; });
  keep(c.db, "wb-cdx", page, out);
  return out;
}

/** Listeners on one saved copy (kept), null when unreadable or not asked (over the run's limit). */
async function copyListeners(c, copy) {
  var q = copy.ts + " " + copy.url;
  var kept = lookup(c.db, "wb-page", q);
  if (kept !== undefined) return kept;
  var html = await ask(c, WAYBACK + "/web/" + copy.ts + "id_/" + copy.url);
  if (html == null) return null;
  var n = listenersIn(html);
  keep(c.db, "wb-page", q, n);
  return n;
}

/**
 * A song's listeners at `at` from its saved pages; {n}, or {none} saying why no copy will do
 * ("copies": none saved, "near": none near enough, "pages": none readable); null when it can't tell yet.
 */
async function archivedAt(c, cand, at) {
  var copies = await copiesOf(c, pageUrl(cand.lead || cand.a, cand.base || cand.t));
  if (!copies) return null;
  if (!copies.length) return { none: "copies" };
  // the copies that can count: the nearest either side of the moment, read one at a time
  var near = copies.map(function(x) { return Object.assign({ ms: tsMs(x.ts) }, x); }).filter(function(x) { return Math.abs(x.ms - at) <= SPAN_DAYS * DAY; });
  var before = near.filter(function(x) { return x.ms <= at; }).sort(function(x, y) { return y.ms - x.ms; }).slice(0, 2);
  var after = near.filter(function(x) { return x.ms > at; }).sort(function(x, y) { return x.ms - y.ms; }).slice(0, 2);
  // each side: its nearest copy, the next only when that one can't be read
  var read = [];
  for (var side of [before, after]) {
    for (var x of side) {
      var n = await copyListeners(c, x);
      if (n == null && c.over) return null;
      read.push({ ms: x.ms, n: n });
      if (n > 0) break;
    }
  }
  var n0 = atMoment(read, at);
  return n0 ? { n: n0 } : { none: read.length ? (read.some(function(x) { return x.n > 0; }) ? "near" : "pages") : "near" };
}

/**
 * Each candidate's listeners at a year's end.
 * @param {*} db - the history (lookups kept here)
 * @param {Object} o
 * @param {number} o.year
 * @param {number} o.at - the year's midnight (ms)
 * @param {Array<Object>} o.list - the candidates, the room's best first ({s, a, t, lead, base, y0})
 * @param {function(Object): ?number} o.now - today's listeners
 * @param {Object} [o.client] - the room's database (firebase.js): what's saved is read, and what's found saved
 * @param {Object} [o.state] - shared between the years of a run: requests made, the limit
 * @param {Function} [o.fetch] - fetch (tests stand in)
 * @param {Function} [o.wait] - (ms) -> Promise
 * @param {Function} [o.log]
 * @returns {Promise<Function>} candidate -> listeners then; its .shown(candidate) says whether to show the number
 */
async function yearEnd(db, o) {
  var log = o.log || function() {};
  var c = o.state || {};
  Object.assign(c, { db: db, fetch: o.fetch || c.fetch || fetch, wait: o.wait || c.wait || function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); } });
  c.requests = c.requests || 0;
  c.max = c.max != null ? c.max : MAX_REQUESTS;
  c.started = c.started || Date.now();
  c.maxMs = c.maxMs != null ? c.maxMs : MAX_MINUTES * 60000;
  var saved = o.client ? (await o.client.get("countdownLfm/" + o.year)) || {} : {};
  var nowYear = new Date().getUTCFullYear();
  var got = new Map(), updates = {}, asked = 0, none = { copies: 0, near: 0, pages: 0 }, unanswered = 0;
  for (var i = 0; i < o.list.length; i++) {
    var cand = o.list[i];
    var have = saved[cand.s];
    if (have && have.n > 0) { got.set(cand.s, { n: have.n, how: have.how }); continue; }
    if (i >= CANDIDATES_ASKED || c.over) continue;
    asked++;
    var arch = await archivedAt(c, cand, o.at);
    if (!arch) { unanswered++; continue; } // not this run
    if (arch.none) none[arch.none]++;
    var today = o.now(cand);
    if (arch.n) got.set(cand.s, { n: arch.n, how: "archived" });
    if (arch.n || today > 0) updates["countdownLfm/" + o.year + "/" + cand.s] = arch.n ? { n: arch.n, how: "archived", at: Date.now(), a: cand.a, t: cand.t } : null;
  }
  // the estimate, corrected by how far it was off for this year's archived songs
  var off = [];
  o.list.forEach(function(cand) {
    var g = got.get(cand.s), today = o.now(cand);
    if (g && g.how === "archived" && today > 0) off.push(g.n / (today * lifeShare(cand.y0, o.year, nowYear)));
  });
  var fix = off.length >= 3 ? median(off) : 1;
  o.list.forEach(function(cand) {
    if (got.has(cand.s)) return;
    var today = o.now(cand);
    if (!(today > 0)) return;
    var n = Math.round(today * Math.min(1, lifeShare(cand.y0, o.year, nowYear) * fix));
    got.set(cand.s, { n: n, how: "estimated" });
    // saved once it's known no page will do (an estimate stands in for good), or a song past those looked up
    if (updates["countdownLfm/" + o.year + "/" + cand.s] === null || o.list.indexOf(cand) >= CANDIDATES_ASKED) {
      updates["countdownLfm/" + o.year + "/" + cand.s] = { n: n, how: "estimated", at: Date.now(), a: cand.a, t: cand.t };
    }
  });
  Object.keys(updates).forEach(function(k) { if (updates[k] === null) delete updates[k]; });
  if (o.client && Object.keys(updates).length) await o.client.update(updates);
  var counts = { saved: 0, archived: 0, estimated: 0 };
  got.forEach(function(g) { counts[g.how === "archived" ? "archived" : g.how === "estimated" ? "estimated" : "saved"]++; });
  log("countdown backfill: " + o.year + ": Last.fm at the year's end: " + counts.archived + " from saved pages, " + counts.estimated + " estimated, " + counts.saved +
    " kept from before (" + asked + " looked up: " + none.copies + " with no saved page, " + none.near + " none near the year's end, " + none.pages + " unreadable, " +
    unanswered + " not answered; estimate x" + fix.toFixed(2) + " from " + off.length + " archived)" +
    (c.down ? "; archive.org stopped answering (" + c.firstError + "): the rest next run" : c.over ? "; the run's lookups ran out: the rest next run" : ""));
  var fn = function(cand) { var g = got.get(cand.s); return g ? g.n : null; };
  fn.shown = function(cand) { var g = got.get(cand.s); return !!g && g.how !== "estimated"; };
  return fn;
}

module.exports = { DELAY_MS: DELAY_MS, DOWN_AFTER: DOWN_AFTER, yearEnd: yearEnd, pageUrl: pageUrl, listenersIn: listenersIn, atMoment: atMoment, lifeShare: lifeShare, tsMs: tsMs, toNumber: toNumber, MAX_REQUESTS: MAX_REQUESTS };
