// The year-end countdown's ranking, from the history (countdown-score.js says
// how songs are scored). Each library publish (every Monday run) works it out
// again and saves it where only the bot can read it, countdownRank, so the
// order stays a surprise until the bot plays it on New Year's Eve
// (lib/countdown.js). countdown.csv in history-data/ has every candidate's
// numbers, for anyone who wants to check the list makes sense.
//
// Last.fm's listeners for each candidate (track.getInfo, one call a song) are
// kept for 30 days in lookups ("lfm-pop"), so a run asks about new songs only.
"use strict";

var path = require("path");
var tags = require("../../lib/tags");
var store = require("./store");
var csv = require("./csv");
var score = require("./countdown-score");

var SIZE = 160; // the list (100) and the songs that stand by for it
var CANDIDATES = 400; // the room's best, before Last.fm has its say
var POP_DAYS = 30;
var MAX_ALTS = 6;

/** The plays that count (the room's own bots' left out), each with its song. */
function readPlays(db) {
  var house = new Set(store.getState(db, "house_djs") || []);
  var songOf = new Map();
  db.prepare("SELECT id, song_id FROM tracks").all().forEach(function(t) { songOf.set(t.id, t.song_id || ("t" + t.id)); });
  var out = [];
  db.prepare("SELECT track_id, at, dj FROM plays").all().forEach(function(p) {
    if (p.dj && house.has(p.dj)) return;
    var song = songOf.get(p.track_id);
    if (song) out.push({ song: song, at: p.at, dj: p.dj || null });
  });
  return out;
}

/** Each song's name, its most played track's uploads (working ones first) and who played it first. */
function songInfo(db) {
  var house = new Set(store.getState(db, "house_djs") || []);
  var dead = new Set(db.prepare("SELECT query FROM lookups WHERE kind = 'yt' AND result LIKE '%\"dead\":true%'").all().map(function(r) { return r.query; }));
  var best = new Map(); // song -> its most played track
  db.prepare("SELECT id, song_id, artist, title, plays, first_play_dj, first_play_at FROM tracks WHERE plays > 0").all().forEach(function(t) {
    var song = t.song_id || ("t" + t.id);
    var b = best.get(song);
    if (!b || t.plays > b.plays) best.set(song, t);
  });
  var uploads = new Map(); // track -> [[type, cid]] by last play, newest first
  db.prepare("SELECT track_id, type, cid, max(at) at FROM plays WHERE cid IS NOT NULL AND cid != '' GROUP BY track_id, type, cid ORDER BY at DESC").all().forEach(function(u) {
    if (!uploads.has(u.track_id)) uploads.set(u.track_id, []);
    uploads.get(u.track_id).push([Number(u.type) || 1, String(u.cid)]);
  });
  var cache = new Map();
  return function(song) {
    if (cache.has(song)) return cache.get(song);
    var t = best.get(song);
    var info = null;
    var ups = t ? (uploads.get(t.id) || []).slice() : [];
    // working uploads first, the one played last first among them
    ups.sort(function(x, y) { return (dead.has(x[1]) ? 1 : 0) - (dead.has(y[1]) ? 1 : 0); });
    if (t && ups.length) {
      var p = tags.parse(t.artist || "", t.title || "");
      info = {
        a: t.artist, t: t.title, base: p.title || t.title, lead: (p.artists && p.artists[0]) || t.artist, track: t.id,
        type: ups[0][0], cid: ups[0][1], alts: ups.slice(1, 1 + MAX_ALTS),
        fd: t.first_play_dj && !house.has(t.first_play_dj) ? t.first_play_dj : null, fa: t.first_play_at || null
      };
    }
    cache.set(song, info);
    return info;
  };
}

/** Last.fm's listeners for each candidate, asked once a month a song. */
async function fetchListeners(db, apiKey, list, log) {
  var have = new Map();
  db.prepare("SELECT query, result, fetched_at FROM lookups WHERE kind = 'lfm-pop'").all().forEach(function(r) {
    have.set(r.query, { n: r.result ? JSON.parse(r.result).n : null, at: r.fetched_at });
  });
  var fresh = Date.now() - POP_DAYS * 86400000;
  var todo = list.filter(function(c) { var h = have.get(c.s); return !h || h.at < fresh; });
  if (apiKey && todo.length) {
    log("countdown: asking Last.fm how many listen to " + todo.length + " songs...");
    var call = require("./lastfm").lastfmCall;
    var save = db.prepare("INSERT OR REPLACE INTO lookups (kind, query, result, fetched_at) VALUES ('lfm-pop', ?, ?, ?)");
    var refused = require("./lastfm").lastfmRefused;
    /** @type {any} */
    var no = null; // a refusal, kept by the calls below
    for (var i = 0; i < todo.length && !no; i += 4) {
      await Promise.all(todo.slice(i, i + 4).map(async function(c) {
        var n = null;
        try {
          var j = await call({ method: "track.getInfo", artist: c.lead, track: c.base, autocorrect: 1 }, apiKey);
          n = Number(j && j.track && j.track.listeners) || null;
        } catch (e) {
          // refused for good: the list goes on with what's kept, unnudged for the rest
          if (refused(e)) { no = e; return; }
          if (e.code !== 6) { log("  " + c.a + " - " + c.t + ": " + e.message); return; }
        }
        save.run(c.s, JSON.stringify({ n: n }), Date.now());
        have.set(c.s, { n: n, at: Date.now() });
      }));
      await new Promise(function(r) { setTimeout(r, 400); });
    }
    if (no) log("::warning::countdown: Last.fm's listeners skipped: " + no.message);
  } else if (!apiKey) {
    log("countdown: no LASTFM_APIKEY, so the list is the room's alone");
  }
  return function(c) { var h = have.get(c.s); return h ? h.n : null; };
}

/** The row the bot gets for each song. url: its page in the room's Last.fm profile (lfm-links.js), when it has one. */
function rowOf(c) {
  return {
    url: c.url || null,
    s: c.s, a: c.a, t: c.t, type: c.type, cid: c.cid, alts: c.alts, djs: c.djs, years: c.years, y0: c.y0, y1: c.y1,
    plays: c.plays, yd: c.yd, fd: c.fd, fa: c.fa, lfm: c.lfm, score: Math.round(c.score * 10) / 10, why: c.why
  };
}

/**
 * Work out the ranking; with `write`, save it for the bot.
 * @param {*} db - the history (store.open)
 * @param {Object} env - LASTFM_APIKEY, TZ, COUNTDOWN_PER_ARTIST, COUNTDOWN_ARTIST_GAP, and the bot's login to write with
 * @param {{dir?: string, write?: boolean, client?: Object, now?: number, min?: {djs: number, years: number}}} opts
 * @param {function(string): void} log
 */
/**
 * The ranking as the history stood at `o.now`: only the plays before then,
 * votes fading from then, and "this year" that year's (a past year's list,
 * for countdown-backfill.js, or today's).
 * @param {*} db
 * @param {Object} env - LASTFM_APIKEY, TZ, COUNTDOWN_PER_ARTIST, COUNTDOWN_ARTIST_GAP
 * @param {{now: number, size?: number, min?: {djs: number, years: number}, plays?: Array<Object>, info?: Function,
 *   yearEnd?: function(Array<Object>, Function, number): Promise<Function>}} o - yearEnd: Last.fm as it stood then
 * @param {function(string): void} log
 */
async function rankAt(db, env, o, log) {
  var tz = require("../../lib/countdown-plan").zoneOf(env); // the countdown's own (COUNTDOWN_TZ, TZ, else America/Detroit)
  var year = score.yearOf(tz)(o.now - 1);
  var plays = (o.plays || readPlays(db)).filter(function(p) { return p.at < o.now; });
  var scores = score.roomScores(plays, { year: year, now: o.now, tz: tz });
  var list = score.candidates(scores, o.info || songInfo(db), CANDIDATES, o.min);
  /** @type {any} */
  var listeners = await fetchListeners(db, env.LASTFM_APIKEY, list, log);
  // a year gone by: Last.fm as it stood at that year's end, not today (lfm-past.js, from countdown-backfill.js)
  if (o.yearEnd) listeners = await o.yearEnd(list, listeners, year);
  // an artist's songs in the list: COUNTDOWN_PER_ARTIST, else 3
  var perArtist = Math.max(1, Math.min(10, Number(env.COUNTDOWN_PER_ARTIST) || score.PER_ARTIST));
  // and how many places apart they must be: COUNTDOWN_ARTIST_GAP, else 5
  var gap = Math.max(1, Math.min(20, Number(env.COUNTDOWN_ARTIST_GAP) || score.ARTIST_GAP));
  var capped = [];
  var ranked = score.rank(list, listeners, o.size || SIZE, { perArtist: perArtist, gap: gap, capped: capped, shown: listeners.shown });
  return { ranked: ranked, capped: capped, perArtist: perArtist, gap: gap, scores: scores, year: year, tz: tz };
}

async function publishRank(db, env, opts, log) {
  opts = opts || {};
  var now = opts.now || Date.now();
  var got = await rankAt(db, env, { now: now, min: opts.min }, log);
  var ranked = got.ranked, capped = got.capped, perArtist = got.perArtist, gap = got.gap, scores = got.scores, year = got.year, tz = got.tz;
  if (opts.dir) {
    // the list, then the songs the artist cap left out (rank "capped"), best first
    var line = function(c, place) {
      return [place, c.a, c.t, c.score.toFixed(1), c.room.toFixed(1), c.world.toFixed(2), c.djs, c.years, c.y0, c.y1, c.plays, c.yd, c.lfm || "", c.why,
        c.spaced ? "moved down to keep " + gap + " places from another song by the artist" : ""];
    };
    csv.writeCsv(path.join(opts.dir, "countdown.csv"), ["rank", "artist", "title", "score", "room", "world", "djs", "years", "first_year", "last_year", "plays", "djs_this_year", "lastfm_listeners", "why", "note"],
      ranked.map(function(c, i) { return line(c, i + 1); }).concat(capped.filter(function(c) { return ranked.length && c.score >= ranked[ranked.length - 1].score; }).map(function(c) {
        return line(c, "capped (" + perArtist + " an artist)");
      })));
  }
  log("countdown: " + ranked.length + " songs ranked from " + scores.size.toLocaleString("en-US") + (ranked.length ? "; number one today: " + ranked[0].a + " - " + ranked[0].t : ""));
  if (!opts.write) return ranked;
  var pages = require("./lfm-links").songPages(db, env.LASTFM_USERNAME, ranked.map(function(r) { return r.track; }));
  ranked.forEach(function(r) { r.url = pages.get(r.track) || null; });
  log("countdown: " + pages.size + " of them have a page in the room's Last.fm profile, linked in chat");
  var c = opts.client || require("./firebase").client(env);
  await c.update({ countdownRank: { at: now, year: year, tz: tz, rows: ranked.map(rowOf) } });
  log("countdown: saved for the bot (countdownRank)");
  return ranked;
}

module.exports = { publishRank: publishRank, rankAt: rankAt, readPlays: readPlays, songInfo: songInfo, rowOf: rowOf, SIZE: SIZE };
