// Cards for a moment worth keeping, printed by themselves (lib/cards.js print):
// - Hot streak: a song that ends with 3 or more !hot fires, more than any song
//   so far tonight (the night runs 4am to 4am in TZ), at most 2 a night. The
//   card carries its fires.
// - Milestone: a DJ's 100th, 250th, 500th and 1,000th song here, then every
//   1,000th. Their count starts from the play history's DJ pages
//   (discover/lib/djs, read once: cardDrops/seededPlays) and goes up with each
//   song; a DJ who isn't on those pages counts only if they're brand new here.
// - Anniversary: a year (or two, or ten) since a DJ's first set (the history's
//   `since`, else when they joined): their first song in the week from that day.
// Milestone and anniversary cards print mid-song, while the DJ is green; one
// that can't (the DJ's away) waits for their next song. All three count toward
// the DJ's caps (lib/card-drops.js) but are never stopped by them, like
// fresh-track cards; the card rules (lib/card-rules.js) still apply.
// ended() also makes the fresh-track draw for a song new to the room, when the
// song didn't earn a hot-streak card.
"use strict";

var cardDrops = require("./card-drops");

var DAY = 86400000;
var HOT_MIN = 3, HOT_PER_NIGHT = 2;
var NIGHT_STARTS = 4; // hours after midnight

/** Whether a DJ's nth song is a milestone. */
function isMilestone(n) {
  return n === 100 || n === 250 || n === 500 || (n >= 1000 && n % 1000 === 0);
}

/** "1st", "2nd", "100th". */
function ordinal(n) {
  var t = n % 100, u = n % 10;
  return n + (t >= 11 && t <= 13 ? "th" : u === 1 ? "st" : u === 2 ? "nd" : u === 3 ? "rd" : "th");
}

/** The night a time falls in (YYYY-MM-DD of its evening), in the room's time zone. */
function nightOf(at, tz) {
  return new Date(at - NIGHT_STARTS * 3600000).toLocaleDateString("en-CA", { timeZone: tz || "UTC" });
}

/** How many years a DJ has been here, when `at` is in the week from an anniversary of `since` (else 0). */
function anniversaryAt(since, at, tz) {
  if (!(since > 0) || at <= since) return 0;
  var day = function(t) { return new Date(t).toLocaleDateString("en-CA", { timeZone: tz || "UTC" }); };
  var first = day(since).split("-"), now = day(at).split("-");
  var years = +now[0] - +first[0];
  if (years < 1) return 0;
  var mark = Date.UTC(+now[0], +first[1] - 1, +first[2]), today = Date.UTC(+now[0], +now[1] - 1, +now[2]);
  return today >= mark && today - mark < 7 * DAY ? years : 0;
}

/**
 * @param {Object} room - app.js's room: users, song, botid, talk
 * @param {Object} deps
 * @param {function(): Object} deps.db
 * @param {function(): number} deps.now - the server's time
 * @param {Object} deps.drops - lib/card-drops.js: record, update, ready, freshDraw
 * @param {function(Object=, Object=): Promise<any>} deps.print - lib/cards.js print(entry, opts)
 * @param {string} [deps.tz]
 * @param {function(): number} [deps.random]
 * @param {function(Function, number): any} [deps.setTimeout]
 * @param {function(any): void} [deps.clearTimeout]
 * @param {function(...*): void} [deps.log]
 * @param {boolean} [deps.enabled] - false: no hot-streak, milestone or anniversary cards (the fresh draw stays)
 */
function createCardMoments(room, deps) {
  var s = {
    room: room, deps: deps, log: deps.log || console.log, random: deps.random || Math.random,
    later: deps.setTimeout || setTimeout, cancel: deps.clearTimeout || clearTimeout,
    hot: { night: "", n: 0, max: 0 }, timer: null
  };
  return {
    load: function() { return load(s); },
    ended: function(entry, fires, isNew) { return ended(s, entry, fires, isNew); },
    started: function(songInfo) { return started(s, songInfo); }
  };
}

/** Read tonight's hot streak, and fill in every DJ's song count once. */
function load(s) {
  var db = s.deps.db();
  return Promise.all([db.ref("cardDrops/hot").once("value"), db.ref("cardDrops/seededPlays").once("value")]).then(function(snaps) {
    s.hot = Object.assign(s.hot, snaps[0].val());
    if (snaps[1].val()) return;
    return db.ref("discover/lib/djs").once("value").then(function(snap) {
      var djs = snap.val();
      if (!djs) return s.log("card moments: no DJ pages yet (the play history isn't published); milestones count from new DJs only");
      var n = 0;
      Object.keys(djs).forEach(function(k) {
        var d = djs[k] || {};
        if (!d.djid || typeof d.plays !== "number") return;
        var part = { plays: d.plays };
        if (d.since > 0) part.since = d.since;
        s.deps.drops.update(d.djid, part);
        n++;
      });
      s.log("card moments: song counts for " + n + " DJs from their pages");
      return db.ref("cardDrops/seededPlays").set(s.deps.now());
    });
  }).catch(function(err) {
    s.log("card moments: couldn't read cardDrops (" + (err && err.message) + "); publish firebase-rules.json");
  });
}

/** A song ended: a hot-streak card if it earned one, else (new to the room) the fresh-track draw. */
function ended(s, entry, fires, isNew) {
  if (!entry || !entry.cid) return null;
  var now = s.deps.now();
  var night = nightOf(now, s.deps.tz);
  if (s.hot.night !== night) s.hot = { night: night, n: 0, max: 0 };
  if (s.deps.enabled !== false && fires >= HOT_MIN && fires > s.hot.max && s.hot.n < HOT_PER_NIGHT) {
    s.hot = { night: night, n: s.hot.n + 1, max: fires };
    s.deps.db().ref("cardDrops/hot").set(s.hot).catch(function() {});
    s.log("card moments: a hot-streak card (" + fires + " fires)");
    return s.deps.print(entry, {
      kind: "hot", stamp: { fires: fires },
      say: ":fire: Hot streak! " + fires + " fires for " + (entry.title || "that song") + ", the most tonight: a hot-streak card has been printed!"
    });
  }
  if (isNew && s.deps.drops.freshDraw()) return s.deps.print(entry, { kind: "fresh", say: "A first play in the room! A first-play card has been printed." });
  return null;
}

/** A DJ's song began: count it, and print a milestone or anniversary card due during it. */
function started(s, songInfo) {
  if (s.timer) s.cancel(s.timer);
  s.timer = null;
  var uid = songInfo && songInfo.djid, drops = s.deps.drops;
  if (!uid || uid === s.room.botid || !drops.ready()) return null;
  var rec = drops.record(uid) || {};
  var part = {};
  // counted only once their count is known (from their DJ page), or for someone brand new here
  if (typeof rec.plays === "number" || (rec.gap < 0 && rec.back === songInfo.started && !rec.ms)) {
    part.plays = (rec.plays || 0) + 1;
    if (isMilestone(part.plays)) part.ms = part.plays;
  }
  if (Object.keys(part).length) drops.update(uid, part);
  if (s.deps.enabled === false || !(songInfo.duration >= 60)) return null;
  rec = drops.record(uid) || {};
  var years = anniversaryAt(rec.since || ((s.room.users || {})[uid] || {}).joined, songInfo.started, s.deps.tz);
  var due = rec.ms ? { kind: "milestone", n: rec.ms } : years && rec.anniv !== years ? { kind: "anniversary", n: years } : null;
  if (!due) return null;
  var secs = songInfo.duration;
  var delay = Math.min(Math.max(20, secs * (0.3 + 0.4 * s.random())), secs - 20) * 1000;
  s.timer = s.later(function() { s.timer = null; moment(s, uid, songInfo.started, due); }, delay);
  return delay;
}

/** The moment came: print it if the song's still on and the DJ's here; else it waits for their next song. */
function moment(s, uid, at, due) {
  var song = s.room.song;
  if (!song || song.djid !== uid || song.started !== at) return null;
  if (!cardDrops.isGreen((s.room.users || {})[uid])) return s.log("card moments: " + due.kind + " card for " + uid + " waits (the DJ isn't green)");
  var name = ((s.room.users || {})[uid] || {}).username || song.djname || "the DJ";
  var milestone = due.kind === "milestone";
  s.deps.drops.update(uid, milestone ? { ms: 0 } : { anniv: due.n });
  s.log("card moments: a " + due.kind + " card for " + uid + " (" + due.n + ")");
  return s.deps.print(undefined, {
    kind: due.kind, stamp: milestone ? { milestone: due.n } : { anniv: due.n },
    say: milestone ? "That's " + name + "'s " + ordinal(due.n) + " song in the room! A milestone card has been printed."
      : "Happy " + (due.n === 1 ? "first" : ordinal(due.n)) + " anniversary in the room, " + name + "! An anniversary card has been printed."
  });
}

module.exports = { createCardMoments: createCardMoments, isMilestone: isMilestone, ordinal: ordinal, nightOf: nightOf, anniversaryAt: anniversaryAt };
