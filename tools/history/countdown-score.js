// The year-end countdown's ranking: every song the room has played, scored
// the way a newcomer who knows this music could follow, and that still moves
// from year to year. Pure: it takes the plays and answers with the ranked
// songs, so it's tested on its own (test/history.test.mjs).
//
// What counts, for each song (all its versions together):
//   - DJs: each DJ who has played it is one vote (W.dj points). Playing it
//     again in later years adds a little (W.devotion a year, at most
//     W.devotionCap), always less than one more DJ would, so one DJ who plays
//     a song over and over can't carry it.
//   - Fading: a DJ's vote weighs less the longer since they last played it,
//     down to half after FADE_YEARS. Songs the room keeps playing hold their
//     place; songs it has moved on from drift down. This is what moves the
//     list from one year to the next.
//   - Years: each year the room played it, by anyone (W.year), including the
//     early years when the logs didn't say who played what.
//   - Plays, on a log scale, and only the first PER_DJ_YEAR plays by each DJ
//     each year (and ANON_YEAR plays a year with no DJ known), so a song spun
//     every night by one person gains nothing from it.
//   - This year: each DJ who played it this year (W.thisYear), the room's
//     momentum.
//   - The world: the song's listeners on Last.fm, ranked against the other
//     songs here (0 to 1), moves the score up or down by up to WORLD (20%).
//     It never decides which songs are in: the room's own plays do.
// A song needs MIN_DJS DJs, or MIN_YEARS years of plays, to be in the running.
// Holiday songs are left out (they only get played in December), an artist
// has at most PER_ARTIST songs in the list, and an artist's songs are at least
// ARTIST_GAP places apart (never 3, 2 and 1 by one artist): when two land
// closer, the lower one moves down just far enough, and the rest keep their order.
"use strict";

var W = { dj: 10, devotion: 3, devotionCap: 9, year: 3, plays: 2.5, thisYear: 5 };
var FADE_YEARS = 8; // a DJ's vote is worth half once they last played it this long ago
var PER_DJ_YEAR = 3;
var ANON_YEAR = 12;
var WORLD = 0.2;
var MIN_DJS = 4;
var MIN_YEARS = 4;
var PER_ARTIST = 3;
var ARTIST_GAP = 5;
var HOLIDAY = /\b(christmas|xmas|x-mas|santa|jingle|holiday|noel|navidad|sleigh|mistletoe|snowman|rudolph)\b/i;

/** The year of a time in a time zone, quickly (each year's start worked out once). */
function yearOf(tz) {
  var starts = new Map();
  var startOf = function(y) {
    if (!starts.has(y)) {
      // midnight on Jan 1 in tz: the UTC midnight, moved by the zone's offset then
      var utc = Date.UTC(y, 0, 1);
      var parts = new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC", hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })
        .formatToParts(new Date(utc));
      var get = function(t) { return Number((parts.find(function(p) { return p.type === t; }) || {}).value); };
      var shown = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
      starts.set(y, utc - (shown - utc));
    }
    return starts.get(y);
  };
  return function(ms) {
    var y = new Date(ms).getUTCFullYear();
    if (ms < startOf(y)) return y - 1;
    if (ms >= startOf(y + 1)) return y + 1;
    return y;
  };
}

/** A song's first artist, for the cap on songs an artist may have. */
function artistKey(a) {
  return String(a || "").split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\band\b|\bvs\.?|\bwith\b)\s*/i)[0]
    .normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, "");
}

/**
 * Keep songs by the same artist at least `gap` places apart, the list's order
 * otherwise as it was: a song too close to one by its artist waits (marked
 * `spaced`) until it can go in. Best first in, best first out.
 * @param {Array<Object>} list
 * @param {number} gap
 * @param {function(Object): string} keyOf - the song's lead artist
 */
function spaceArtists(list, gap, keyOf) {
  var pending = list.slice(), out = [];
  while (pending.length) {
    var recent = out.slice(-(gap - 1)).map(keyOf);
    var i = pending.findIndex(function(x) { return recent.indexOf(keyOf(x)) === -1; });
    if (i === -1) i = 0; // nothing else left to put between them
    if (i > 0) pending[0].spaced = true;
    out.push(pending.splice(i, 1)[0]);
  }
  return out;
}

// "1.8 million", "240,000", "9,500": as the bot writes it on the night (lib/countdown-lfm.js)
var bigNumber = require("../../lib/countdown-lfm").bigNumber;

/** Why a song is where it is, in a line anyone can read. */
function whyOf(s) {
  var span = s.y0 === s.y1 ? "in " + s.y0 : s.y0 + " to " + s.y1;
  var room = s.djs > 1 ? "Played by " + s.djs + " DJs over " + s.years + (s.years === 1 ? " year" : " years")
    : s.djs === 1 ? "Played over " + s.years + (s.years === 1 ? " year" : " years")
      : "Played over " + s.years + " years, " + span;
  return room + (s.lfm > 0 ? " · " + bigNumber(s.lfm) + " listeners on Last.fm" : "");
}

/**
 * Each song's room numbers from its plays.
 * @param {Array<{song: string, at: number, dj: ?string}>} plays - house DJs already left out
 * @param {{year: number, now: number, tz: string}} o
 * @returns {Map<string, Object>} song -> {djs, years, y0, y1, plays, yd, room}
 */
function roomScores(plays, o) {
  var yearOfMs = yearOf(o.tz);
  var bySong = new Map();
  plays.forEach(function(p) {
    if (!p.at) return;
    var s = bySong.get(p.song);
    if (!s) bySong.set(p.song, s = { years: new Set(), dj: new Map(), anon: new Map(), plays: 0 });
    var y = yearOfMs(p.at);
    s.years.add(y);
    s.plays++;
    if (!p.dj) { s.anon.set(y, (s.anon.get(y) || 0) + 1); return; }
    var d = s.dj.get(p.dj);
    if (!d) s.dj.set(p.dj, d = { years: new Map(), last: 0 });
    d.years.set(y, (d.years.get(y) || 0) + 1);
    if (p.at > d.last) d.last = p.at;
  });
  var out = new Map();
  bySong.forEach(function(s, song) { out.set(song, scoreOne(s, o)); });
  return out;
}

/** One song's room score from what roomScores gathered. */
function scoreOne(s, o) {
  var YEAR = 365.25 * 86400000;
  var votes = 0, counted = 0, yd = 0;
  s.dj.forEach(function(d) {
    var since = Math.max(0, (o.now - d.last) / YEAR);
    var weight = Math.max(0.5, 1 - since / (2 * FADE_YEARS));
    var devotion = Math.min(W.devotion * (d.years.size - 1), W.devotionCap);
    votes += (W.dj + devotion) * weight;
    d.years.forEach(function(n, y) {
      counted += Math.min(n, PER_DJ_YEAR);
      if (y === o.year) yd++;
    });
  });
  s.anon.forEach(function(n) { counted += Math.min(n, ANON_YEAR); });
  var years = Array.from(s.years).sort();
  var room = votes + W.year * years.length + W.plays * Math.log2(1 + counted) + W.thisYear * yd;
  return { djs: s.dj.size, years: years.length, y0: years[0], y1: years[years.length - 1], plays: s.plays, yd: yd, room: room };
}

/** May this song be in the running (enough of the room behind it, and not a holiday song)? */
function eligible(r, info, min) {
  if (!info || !info.a || !info.t) return false;
  if (HOLIDAY.test(info.t) || HOLIDAY.test(info.a)) return false;
  return r.djs >= ((min && min.djs) || MIN_DJS) || r.years >= ((min && min.years) || MIN_YEARS);
}

/**
 * The songs that could make the list, best room score first (the ones to ask Last.fm about).
 * @param {{djs: number, years: number}} [min] - in place of MIN_DJS / MIN_YEARS (tests)
 */
function candidates(scores, infoOf, max, min) {
  var list = [];
  scores.forEach(function(r, song) {
    var info = infoOf(song);
    if (eligible(r, info, min)) list.push(Object.assign({ s: song }, info, r));
  });
  list.sort(function(a, b) { return b.room - a.room; });
  return list.slice(0, max || 400);
}

/**
 * The ranked list: room score, nudged by where each song's Last.fm listeners
 * stand among the candidates (unknown: the middle), then the artist cap.
 * @param {Array<Object>} list - candidates()
 * @param {function(Object): ?number} listenersOf - Last.fm listeners, or null when unknown
 * @param {number} size - how many to keep
 * @param {{perArtist?: number, gap?: number, capped?: Array<Object>, shown?: function(Object): boolean}} [o] - songs an artist may have (PER_ARTIST),
 *   how far apart they must be (ARTIST_GAP), a list that gets the songs the cap left out (for countdown.csv), and
 *   whether a song's number is shown (an estimate ranks but isn't shown: lfm-past.js)
 */
function rank(list, listenersOf, size, o) {
  var cap = (o && o.perArtist) || PER_ARTIST;
  var known = list.map(function(c) { return listenersOf(c); }).filter(function(n) { return n > 0; }).sort(function(a, b) { return a - b; });
  var place = function(n) {
    if (!(n > 0) || known.length < 2) return 0.5;
    var lo = 0, hi = known.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (known[mid] < n) lo = mid + 1; else hi = mid; }
    return lo / (known.length - 1);
  };
  var scored = list.map(function(c) {
    var lfm = listenersOf(c);
    var world = place(lfm);
    var shown = lfm > 0 && (!o || !o.shown || o.shown(c));
    return Object.assign({}, c, { lfm: shown ? lfm : 0, world: world, score: c.room * (1 - WORLD + 2 * WORLD * world) });
  });
  scored.sort(function(a, b) { return b.score - a.score || b.djs - a.djs || a.y0 - b.y0; });
  var perArtist = new Map();
  var out = [];
  scored.forEach(function(c) {
    if (out.length >= size) return;
    var k = artistKey(c.a);
    if ((perArtist.get(k) || 0) >= cap) {
      if (o && o.capped) o.capped.push(Object.assign(c, { why: whyOf(c), capped: true }));
      return;
    }
    perArtist.set(k, (perArtist.get(k) || 0) + 1);
    c.why = whyOf(c);
    out.push(c);
  });
  var gap = (o && o.gap) || ARTIST_GAP;
  return gap > 1 ? spaceArtists(out, gap, function(c) { return artistKey(c.a); }) : out;
}

module.exports = {
  W: W, FADE_YEARS: FADE_YEARS, PER_DJ_YEAR: PER_DJ_YEAR, ANON_YEAR: ANON_YEAR, WORLD: WORLD, MIN_DJS: MIN_DJS, MIN_YEARS: MIN_YEARS, PER_ARTIST: PER_ARTIST, ARTIST_GAP: ARTIST_GAP, spaceArtists: spaceArtists,
  yearOf: yearOf, artistKey: artistKey, whyOf: whyOf, roomScores: roomScores, scoreOne: scoreOne, eligible: eligible, candidates: candidates, rank: rank, bigNumber: bigNumber
};
