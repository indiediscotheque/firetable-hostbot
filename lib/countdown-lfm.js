// The countdown's Last.fm listeners as they stood at the year's end (the
// owner, December 11, 2026): each year's list keeps the numbers of its own
// New Year's Eve, never today's, so a song that took off later doesn't show
// (or rank) as if it had then.
//
//   countdownLfm/<year>/<song>   bot only: {n, how, at, a, t}, the song's
//                                listeners at that year's end, how they're known:
//                                  "dec31"     asked of Last.fm on the night (this file)
//                                  "archived"  read from Last.fm's page as the
//                                              Wayback Machine saved it then
//                                  "estimated" today's, scaled back (no page saved)
//                                (tools/history/lfm-past.js, for the years worked
//                                out afterwards)
//
// On New Year's Eve (in the countdown's zone; up to January 3 if the bot was
// down) the bot asks Last.fm once for every song in that night's plan and its
// reserves (track.getInfo, a few at a time), saves the numbers, and puts them
// on the plan's songs (their lfm, and the "· 1.2 million listeners on Last.fm"
// in why each one is there), and on any already revealed. A song Last.fm
// doesn't answer for keeps the ranking's number. The ranking itself, fixed 36
// hours before, isn't changed.
"use strict";
var plan = require("./countdown-plan");
var tags = require("./tags");

var API = "https://ws.audioscrobbler.com/2.0/";
var AT_ONCE = 4;

/** "1.8 million", "240,000", "9,500" (the history's whyOf writes the same) */
function bigNumber(n) {
  if (n >= 1e6) return (Math.round(n / 1e5) / 10) + " million";
  return Math.round(n).toLocaleString("en-US");
}
/** The why line's Last.fm part: " · 1.8 million listeners on Last.fm", or "" */
function listenersText(n) { return n > 0 ? " · " + bigNumber(n) + " listeners on Last.fm" : ""; }
/** A why line with its Last.fm part (if any) said again for `n`. */
function withListeners(why, n) {
  return String(why || "").replace(/ · [\d.,]+(?: million)? listeners on Last\.fm$/, "") + listenersText(n);
}

/** Is `t` the night to ask, for this plan: its New Year's Eve, or the 3 days after (the bot was down)? */
function dueOn(p, t) {
  if (!p || p.rehearsal || p.lfmAt || !(p.list || []).length) return false;
  var z = plan.zoned(t, p.tz);
  return (z.y === Number(p.year) && z.m === 12 && z.d === 31) || (z.y === Number(p.year) + 1 && z.m === 1 && z.d <= 3);
}

/** Last.fm's listeners for one song now (its lead artist and title without the version's dressing), or null. */
function askOne(c, item) {
  var p = tags.parse(item.a || "", item.t || "");
  var url = new URL(API);
  url.searchParams.set("method", "track.getInfo");
  url.searchParams.set("artist", (p.artists && p.artists[0]) || item.a);
  url.searchParams.set("track", p.title || item.t);
  url.searchParams.set("autocorrect", "1");
  url.searchParams.set("api_key", c.key);
  url.searchParams.set("format", "json");
  return c.http(url, { timeout: 15000 }).then(function(res) {
    var n = res && res.status === 200 && res.json && res.json.track ? Number(res.json.track.listeners) : NaN;
    return n > 0 ? n : null;
  }, function() { return null; });
}

/**
 * Ask for every song in the plan (and its reserves), save the numbers, and
 * put them on the plan and on the rows already revealed.
 * @returns {Promise<number>} the songs Last.fm answered for
 */
function capture(c, p) {
  var t = c.now();
  var z = plan.zoned(t, p.tz);
  var how = z.m === 12 ? "dec31" : "jan" + z.d;
  var items = (p.list || []).concat(p.reserves || []).filter(function(x) { return x && x.s && x.a && x.t; });
  var answered = 0, updates = {};
  /** @type {Promise<any>} */
  var chain = Promise.resolve();
  for (var i = 0; i < items.length; i += AT_ONCE) {
    (function(batch) {
      chain = chain.then(function() {
        return Promise.all(batch.map(function(item) {
          return askOne(c, item).then(function(n) {
            if (!n) return;
            answered++;
            updates["countdownLfm/" + p.year + "/" + item.s] = { n: n, how: how, at: t, a: item.a, t: item.t };
            item.lfm = n;
            item.why = withListeners(item.why, n);
            // already revealed (the bot came back during the show): its public row too
            if (item.rank && p.pos && item.rank > (p.size || 0) - p.pos) {
              updates["countdown/years/" + p.key + "/" + item.rank + "/lfm"] = n;
              updates["countdown/years/" + p.key + "/" + item.rank + "/why"] = item.why;
            }
          });
        }));
      });
    })(items.slice(i, i + AT_ONCE));
  }
  return chain.then(function() {
    p.lfmAt = t;
    if (!Object.keys(updates).length) return 0;
    return c.db().ref().update(updates).then(function() { return answered; });
  }).then(function(n) {
    c.log("countdown: Last.fm's listeners at the year's end saved for " + n + " of " + items.length + " songs (countdownLfm/" + p.year + ")");
    return n;
  }, function(err) {
    c.log("countdown: couldn't save Last.fm's listeners at the year's end (" + (err && err.message) + "; publish firebase-rules.json)");
    return 0;
  });
}

/**
 * @param {object} deps
 * @param {function(): any} deps.db
 * @param {function(): number} deps.now
 * @param {string} [deps.apiKey] - LASTFM_APIKEY (none: nothing is asked)
 * @param {Function} [deps.http] - lib/http.js
 * @param {Function} [deps.log]
 */
function createYearEndListeners(deps) {
  var c = { db: deps.db, now: deps.now, key: deps.apiKey, http: deps.http || require("./http"), log: deps.log || function() {}, busy: false };
  return {
    /** Called every tick: asks once, on the night. Resolves true when the plan changed (save it). */
    maybe: function(p) {
      if (!c.key || c.busy || !dueOn(p, c.now())) return Promise.resolve(false);
      c.busy = true;
      return capture(c, p).then(function() { c.busy = false; return true; });
    }
  };
}

module.exports = { createYearEndListeners: createYearEndListeners, dueOn: dueOn, bigNumber: bigNumber, listenersText: listenersText, withListeners: withListeners };
