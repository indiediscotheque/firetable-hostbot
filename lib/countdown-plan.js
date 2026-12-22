// The year-end countdown's plan and its clock: which songs, in what order,
// from which upload, when it starts, and how long each song plays so that
// number one starts on the stroke of midnight. Pure (no database, no timers),
// so a whole night can be run in a test with a made-up clock
// (test/countdown.test.mjs). lib/countdown.js runs it in the room.
//
// The clock: every time a song starts, the time left until midnight is set
// against the songs still to play before number one, played in full.
//   - Too many songs for the time (the usual case: the start time is rounded
//     up to 5 minutes, and a restart or a slow lookup costs seconds): each
//     song gives up a share of the difference from its end. First the last
//     fifth of a song (at most a minute: the fade, the outro), then, only if
//     that isn't enough, down to a minute of it, then down to 30 seconds.
//     Number one is never shortened.
//   - Too few (a song couldn't be played): a song that just missed the list
//     plays next, as a bonus, shortened to fit when it's longer than the gap.
// The last song before number one ends exactly when the time runs out.
"use strict";

var MIN = 60000;
var GAP = 2; // seconds between one song ending and the next starting (looking it up); measured as it runs
var MAX_SONG = 12 * 60; // longer songs (DJ mixes, live sets) are left out
var MIN_SONG = 60;
var ROUND_MIN = 5; // the start time, rounded up to this many minutes
var BONUS_AT = 4; // seconds short before a bonus song is worth it
// How much a song of d seconds may give up at each tier (each at least the one before)
var outro = function(d) { return Math.min(d * 0.2, 60); };
var TIERS = [
  outro, // the outro
  function(d) { return Math.max(outro(d), d - 60); }, // down to a minute of it
  function(d) { return Math.max(outro(d), d - 30); } // down to 30 seconds
];

/**
 * Midnight at the end of `year` in a time zone (the first moment of Jan 1, year + 1).
 * @param {number} year
 * @param {string} tz
 * @returns {number} ms
 */
function midnightAfter(year, tz) {
  var utc = Date.UTC(year + 1, 0, 1);
  var parts = new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC", hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
    .formatToParts(new Date(utc));
  var get = function(t) { return Number((parts.find(function(p) { return p.type === t; }) || {}).value); };
  var shown = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return utc - (shown - utc);
}

// The countdown's time zone: COUNTDOWN_TZ, else the room's TZ, else Eastern
// (the owner, December 10, 2026: number one at midnight Eastern). A name the
// clock doesn't know is passed over.
var DEFAULT_TZ = "America/Detroit";
function knownZone(z) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: z }); return true; } catch (e) { return false; }
}
/** @param {Object} [env] - COUNTDOWN_TZ, TZ */
function zoneOf(env) {
  env = env || {};
  var z = [env.COUNTDOWN_TZ, env.TZ].map(function(v) { return String(v || "").trim(); }).filter(function(v) { return v && knownZone(v); })[0];
  return z || DEFAULT_TZ;
}

/** The year, month (1-12), day and hour of a moment in a time zone. */
function zoned(ms, tz) {
  var parts = new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC", hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })
    .formatToParts(new Date(ms));
  var get = function(t) { return Number((parts.find(function(p) { return p.type === t; }) || {}).value); };
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour"), min: get("minute") };
}

/**
 * The next time a clock in a time zone shows h:m (today, or tomorrow if that's passed).
 * @returns {number} ms
 */
function nextClock(now, tz, h, m) {
  var z = zoned(now, tz);
  var offset = Date.UTC(z.y, z.m - 1, z.d, z.h, z.min) - Math.floor(now / 60000) * 60000;
  var at = Date.UTC(z.y, z.m - 1, z.d, h, m) - offset;
  return at <= now ? at + 86400000 : at;
}

/** "21:30", "9:30pm", "9 pm" -> {h, m}; null when it isn't a time. */
function parseClock(text) {
  var t = /^(\d{1,2})(?::(\d\d))?\s*(am|pm)?$/i.exec(String(text || "").trim());
  if (!t) return null;
  var h = Number(t[1]), m = Number(t[2] || 0);
  if (t[3]) { if (h < 1 || h > 12) return null; h = h % 12 + (/pm/i.test(t[3]) ? 12 : 0); }
  return h <= 23 && m <= 59 ? { h: h, m: m } : null;
}

/** The uploads to try for a song, best first: Discover's working copy, then the room's own uploads. */
function uploadsOf(row, better) {
  var list = [];
  var add = function(type, cid) {
    if (!cid || list.some(function(u) { return u.type === type && u.cid === cid; })) return;
    list.push({ type: Number(type) || 1, cid: String(cid) });
  };
  if (better) add(better.t, better.c);
  add(row.type, row.cid);
  (row.alts || []).forEach(function(a) { add(a[0], a[1]); });
  return list;
}

/** What a song carries through the night (and shows, once it has played). alts: its other uploads that play, [type, cid, seconds]. */
function itemOf(row, upload, dur, lastYear, alts) {
  var item = {
    s: row.s, a: row.a, t: row.t, type: upload.type, cid: upload.cid, dur: dur, alts: alts || [], djs: row.djs || 0, years: row.years || 0,
    y0: row.y0 || null, y1: row.y1 || null, plays: row.plays || 0, yd: row.yd || 0, fd: row.fd || null, fa: row.fa || null,
    lfm: row.lfm || 0, why: row.why || "", url: row.url || null
  };
  if (lastYear) item.last = lastYear;
  return item;
}

/**
 * Pick each song's upload and length, and put the list together.
 * @param {Array<Object>} rows - countdownRank's rows, best first
 * @param {Object} o
 * @param {function(Object): Array<{type, cid}>} o.uploads - each row's uploads to try, best first
 * @param {Object<string, {dur: number, problem: number}>} o.checked - "type_cid" -> what YouTube / SoundCloud said
 * @param {number} o.size - songs in the list
 * @param {number} o.reserves - songs standing by
 * @param {Object<string, number>} [o.lastYear] - song -> its place in last year's list
 * @param {Object<string, boolean>} [o.ever] - songs on any earlier year's list
 * @returns {{list: Array<Object>, reserves: Array<Object>, left: Array<string>}} list[0] is number one
 */
function choose(rows, o) {
  var list = [], reserves = [], left = [];
  rows.forEach(function(row) {
    if (list.length >= o.size && reserves.length >= o.reserves) return;
    var good = o.uploads(row).filter(function(u) {
      var c = o.checked[u.type + "_" + u.cid];
      return c && !c.problem && c.dur >= MIN_SONG && c.dur <= MAX_SONG;
    }).map(function(u) { return [u.type, u.cid, o.checked[u.type + "_" + u.cid].dur]; });
    if (!good.length) { left.push(row.a + " - " + row.t); return; }
    var item = itemOf(row, { type: good[0][0], cid: good[0][1] }, good[0][2], o.lastYear && o.lastYear[row.s], good.slice(1, 4));
    if (o.ever && o.ever[row.s]) item.ever = true;
    if (list.length < o.size) list.push(item); else reserves.push(item);
  });
  list = spaceArtists(list);
  number(list, reserves);
  return { list: list, reserves: reserves, left: left };
}

/** Where a song moved since last year: "new", "re" (back after a year out) or places up (+) or down (-). */
function movement(item) {
  if (item.last) return item.last - item.rank;
  return item.ever ? "re" : "new";
}

var ARTIST_GAP = 5; // an artist's songs at least this many places apart (as the ranking has them)

/** A song's lead artist, for spacing (tools/history/countdown-score.js artistKey). */
function artistOf(item) {
  return String(item.a || "").split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\band\b|\bvs\.?|\bwith\b)\s*/i)[0]
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, "");
}

/**
 * Keep an artist's songs ARTIST_GAP places apart again (a song left out, or
 * dropped on the day, can bring two together): the lower one moves down just
 * far enough, everything else keeps its order. `list` is best first.
 */
function spaceArtists(list, gap) {
  var g = gap || ARTIST_GAP, pending = list.slice(), out = [];
  while (pending.length) {
    var recent = out.slice(-(g - 1)).map(artistOf);
    var i = pending.findIndex(function(x) { return recent.indexOf(artistOf(x)) === -1; });
    out.push(pending.splice(i === -1 ? 0 : i, 1)[0]);
  }
  return out;
}

/** Number the list (1 is number one) and the reserves after it, with each song's movement. */
function number(list, reserves) {
  list.forEach(function(item, i) { item.rank = i + 1; item.move = movement(item); });
  reserves.forEach(function(item, i) { item.rank = list.length + i + 1; delete item.move; });
}

/**
 * When the countdown starts: early enough that every song before number one,
 * played in full, would end on the stroke of midnight, rounded up to 5 minutes
 * (the few minutes over come off the songs' ends).
 */
function startTime(list, midnight, gap) {
  var g = gap == null ? GAP : gap;
  var before = 0;
  for (var i = 1; i < list.length; i++) before += list[i].dur + g;
  var exact = midnight - before * 1000;
  var step = ROUND_MIN * MIN;
  return Math.ceil(exact / step) * step;
}

/** How much each tier could take off these songs, in total. */
function capacity(durs, tier) {
  return durs.reduce(function(sum, d) { return sum + TIERS[tier](d); }, 0);
}

/**
 * Seconds to take off the first of `durs` (the songs still to play before
 * number one, this one first) when they're `over` seconds too long for the
 * time left: its fair share, from the gentlest tier that covers it all.
 */
function cutFor(durs, over) {
  if (!(over > 0) || !durs.length) return 0;
  if (durs.length === 1) return Math.min(over, TIERS[2](durs[0]));
  var prev = 0, prevCut = 0;
  for (var t = 0; t < TIERS.length; t++) {
    var all = capacity(durs, t);
    var mine = TIERS[t](durs[0]);
    if (over <= all) {
      // what the gentler tier already took, then a share of the rest by what this tier adds
      var extra = all - prev;
      return extra > 0 ? prevCut + (over - prev) * (mine - prevCut) / extra : prevCut;
    }
    prev = all;
    prevCut = mine;
  }
  return TIERS[2](durs[0]); // as short as songs go; number one will be late
}

/**
 * The song starting now: how long it plays, or that a bonus song should go first.
 * @param {Object} at
 * @param {number} at.now - ms
 * @param {number} at.midnight - ms: when number one starts
 * @param {Array<number>} at.durs - the full lengths of the songs left before number one, this one first (empty: this is number one)
 * @param {number} [at.gap] - seconds between songs
 * @returns {{seconds: number, cut: number, short: number}} short: seconds a bonus song should fill first (0: none)
 */
function lengthNow(at) {
  var g = at.gap == null ? GAP : at.gap;
  if (!at.durs.length) return { seconds: null, cut: 0, short: 0 };
  var left = (at.midnight - at.now) / 1000 - g * at.durs.length; // the time the songs themselves get
  var full = at.durs.reduce(function(s, d) { return s + d; }, 0);
  var over = full - left;
  if (over < -BONUS_AT) return { seconds: null, cut: 0, short: -over };
  var cut = Math.max(0, Math.min(cutFor(at.durs, over), at.durs[0] - 1));
  var seconds = at.durs.length === 1 ? Math.max(1, at.durs[0] - cut) : Math.max(1, Math.round(at.durs[0] - cut));
  return { seconds: seconds, cut: at.durs[0] - seconds, short: 0 };
}

/**
 * A bonus song filling `short` seconds before the rest: all of it, or as much
 * as fits (never under 45 seconds: the songs after it give up the difference).
 */
function bonusLength(dur, short) {
  return Math.round(Math.min(dur, Math.max(45, short)));
}

/**
 * A song before the countdown (the bot keeping the decks warm): cut to end when
 * the countdown starts. Null when there's too little time for a song: the
 * countdown starts now.
 */
function beforeStart(dur, now, start, gap) {
  var left = (start - now) / 1000 - (gap == null ? GAP : gap);
  if (left < 45) return null;
  return Math.round(Math.min(dur, left));
}

/** The time between songs, measured: a running average, kept between 0.5 and 8 seconds. */
function measuredGap(gap, seen) {
  if (!(seen >= 0) || seen > 30) return gap;
  return Math.max(0.5, Math.min(8, gap * 0.7 + seen * 0.3));
}

module.exports = {
  GAP: GAP, MAX_SONG: MAX_SONG, MIN_SONG: MIN_SONG, ROUND_MIN: ROUND_MIN, TIERS: TIERS,
  midnightAfter: midnightAfter, zoned: zoned, zoneOf: zoneOf, DEFAULT_TZ: DEFAULT_TZ, nextClock: nextClock, parseClock: parseClock, uploadsOf: uploadsOf, choose: choose, movement: movement, number: number, spaceArtists: spaceArtists, artistOf: artistOf, ARTIST_GAP: ARTIST_GAP, startTime: startTime,
  cutFor: cutFor, lengthNow: lengthNow, bonusLength: bonusLength, beforeStart: beforeStart, measuredGap: measuredGap
};
