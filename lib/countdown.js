// The year-end countdown: every New Year's Eve the bot counts down the songs
// the room has loved most (the ranking: tools/history/countdown.js), with
// number one starting on the stroke of midnight. All on its own, every year.
//
// Through December: the plan is put together each day from the latest ranking
// (lib/countdown-build.js), and fixed 36 hours before the start, when the
// start time has been announced. After that every upload is checked again
// every few hours; a song whose uploads all stopped playing drops out and the
// songs below it move up.
//
// On the night (in COUNTDOWN_TZ, else TZ, else America/Detroit: midnight Eastern):
//   - reminders in chat a day, 6 hours, 2 hours, an hour and 30 minutes before
//   - COUNTDOWN_HOLD_MIN (15) minutes before the start, the bot holds the
//     decks: everyone waiting or seated steps down (whoever is playing
//     finishes their song) and nobody can hop on, mods included, until number
//     one starts. The bot keeps the music going and cuts its last song to end
//     when the countdown starts
//   - the countdown: the bot plays the list from the bottom, each song's
//     length worked out as it starts so that number one starts at midnight
//     (lib/countdown-plan.js). The DJ's track comes from the plan, not the
//     bot's playlist, which is never touched; the "no repeats" rule doesn't
//     apply. Each song is announced in chat, revealed to everyone
//     (countdown/years/<year>/<rank>) and in songToPlay.cd for the site's
//     stage and the radio's announcer
//   - number one starts: the decks open again, and once it ends the bot's
//     next turn plays its own playlist as always
// Social posts are started at the moments that matter (lib/social.js).
//
// Where it lives: countdownPlan/<year> (bot only: the order is a secret until
// it plays), countdown/info and countdown/years/<year> (public), and each
// song's Last.fm listeners on the night, countdownLfm/<year> (bot only,
// lib/countdown-lfm.js). A restart
// picks up where it was: the plan and how far it got are saved after every
// song, and the song playing carries on (app.js loadRoom).
//
// !countdown (anyone): when, or how far along. Supermods: !countdown build,
// check, stop, and rehearse [songs] [time]: a short countdown of songs from
// below the list, ending at that time, to see it all work.
"use strict";

var plan = require("./countdown-plan");
var builder = require("./countdown-build");
var words = require("./countdown-words");

var HOUR = 3600000, MIN = 60000;
var REMIND = [24 * HOUR, 6 * HOUR, 2 * HOUR, HOUR, 30 * MIN];
var LOCK_BEFORE = 36 * HOUR; // the plan (and its start time) is fixed this long before the start
var REBUILD_EVERY = 6 * HOUR;
var RECHECK_EVERY = 6 * HOUR;
var LIVE_LEAD = 60 * 1000; // the countdown's first song may start this early
var REFUSED = ["addme", "add", "skip", "upbot", "downbot", "lock", "unlock", "move"];

/** Is the countdown on (COUNTDOWN), and its settings. */
function settings(env) {
  env = env || {};
  return {
    on: !/^(false|0|off|no)$/i.test(String(env.COUNTDOWN || "true").trim()),
    name: String(env.COUNTDOWN_NAME || "The Indie Discotheque 100").slice(0, 60),
    size: Math.max(10, Math.min(200, Number(env.COUNTDOWN_SIZE) || 100)),
    tz: plan.zoneOf(env), // COUNTDOWN_TZ, else TZ, else America/Detroit
    hold: Math.max(2, Math.min(60, Number(env.COUNTDOWN_HOLD_MIN) || 15))
  };
}

/** What anyone may see of a song once it has played. */
function publicRow(item, extra) {
  var row = {
    rank: item.rank, s: item.s, a: item.a, t: item.t, type: item.type, cid: item.cid, djs: item.djs, years: item.years, y0: item.y0, y1: item.y1,
    plays: item.plays, yd: item.yd, fd: item.fd, lfm: item.lfm, why: item.why, move: item.move, last: item.last
  };
  return JSON.parse(JSON.stringify(Object.assign(row, extra || {}))); // no undefined fields
}


function db(c) { return c.deps.db(); }
function now(c) { return c.deps.now(); }

/** The plan that has the room now: a rehearsal under way, else this year's. */
function active(c) {
  var r = c.plans.rehearsal;
  if (r && (r.status === "planned" || r.status === "live")) return r;
  var y = c.plans[String(plan.zoned(now(c), c.cfg.tz).y)] || c.plans[String(plan.zoned(now(c), c.cfg.tz).y - 1)];
  return y || null;
}

/** How long before the start the decks are held. */
function holdMs(c, p) { return (p.rehearsal ? 2 : c.cfg.hold) * MIN; }

/** Before, holding, live (playing the list) or off (none, over, stopped, or missed entirely). */
function phase(c, p, t) {
  if (!p || p.status === "done" || p.status === "stopped") return "off";
  if (p.status === "live") return "live";
  if (t >= p.midnight + HOUR) return "off";
  if (t >= p.start - LIVE_LEAD) return "live";
  if (t >= p.start - holdMs(c, p)) return "hold";
  return "before";
}

function save(c, p) {
  return db(c).ref("countdownPlan/" + p.key).set(JSON.parse(JSON.stringify(p))).catch(function(e) { c.log("countdown: couldn't save the plan (" + e.message + "); publish firebase-rules.json"); });
}

function saveProgress(c, p) {
  var keep = { pos: p.pos, bonus: p.bonus, status: p.status, gap: p.gap, current: p.current || null, said: p.said || {}, alt: p.alt || {}, skipped: p.skipped || [] };
  return db(c).ref("countdownPlan/" + p.key).update(JSON.parse(JSON.stringify(keep))).catch(function(e) { c.log("countdown: couldn't save its progress (" + e.message + ")"); });
}

/** countdown/info: what everyone may know (never the list). */
function publishInfo(c, p, extra) {
  var info = {
    key: p.key, year: p.year, name: p.name, size: p.size, start: p.start, midnight: p.midnight, tz: p.tz, status: p.status,
    rehearsal: !!p.rehearsal, first: !!p.first, since: words.since(p), revealed: p.pos, at: now(c),
    // the list is as long as it should be (the social posting announces nothing without it)
    full: !!p.rehearsal || (p.list || []).length >= c.cfg.size
  };
  return db(c).ref("countdown/info").set(JSON.parse(JSON.stringify(Object.assign(info, extra || {})))).catch(function(e) { c.log("countdown: couldn't publish countdown/info (" + e.message + ")"); });
}

function load(c) {
  return db(c).ref("countdownPlan").once("value").then(function(snap) {
    var all = snap.val() || {};
    Object.keys(all).forEach(function(k) { if (all[k] && Array.isArray(all[k].list)) c.plans[k] = all[k]; });
  }, function(e) { c.log("countdown: couldn't read its plans (" + e.message + "); publish firebase-rules.json"); }).then(function() { c.loaded = true; });
}

// ------------------------------------------------------------ building

/**
 * The weekly ranking's time, followed with a listener (a few bytes, sent
 * only when it changes), so the check every 30 seconds through December reads
 * it from memory instead of asking the database each time.
 */
function followRank(c) {
  if (c.rankFollowed) return;
  var ref = db(c).ref("countdownRank/at");
  if (typeof ref.on !== "function") return;
  c.rankFollowed = true;
  ref.on("value", function() {}, function() { c.rankFollowed = false; });
}

/** This year's plan: built through December, fixed once it's close. */
function maybeBuild(c, t) {
  var z = plan.zoned(t, c.cfg.tz);
  if (z.m !== 12) return Promise.resolve();
  var key = String(z.y);
  var p = c.plans[key];
  var midnight = plan.midnightAfter(z.y, c.cfg.tz);
  var full = p && p.list && p.list.length >= c.cfg.size;
  if (p && (p.status !== "planned" || (full && t >= p.start - LOCK_BEFORE))) return maybeRecheck(c, p, t);
  if (t >= midnight - 30 * MIN) return Promise.resolve();
  followRank(c);
  return (p ? db(c).ref("countdownRank/at").once("value").then(function(s) { return s.val(); }, function() { return null; }) : Promise.resolve(null)).then(function(rankedAt) {
    // again when the weekly ranking is new, else once a day (the uploads may have changed)
    var short = p && p.list && p.list.length < c.cfg.size;
    // (and at once when the time zone changed: its midnight moved)
    var moved = p && p.tz !== c.cfg.tz;
    if (p && !short && !moved && rankedAt === p.rankedAt && t - p.built < 4 * REBUILD_EVERY) return null;
    if (p && !short && !moved && t - p.built < REBUILD_EVERY) return null;
    return build(c, { key: key, year: z.y, midnight: midnight });
  }).then(function(np) {
    if (!np) return;
    // too late to start on time (the bot was down until now): start as soon as it can and catch up
    if (np.start < t + c.cfg.hold * MIN) {
      np.start = Math.ceil((t + c.cfg.hold * MIN) / (5 * MIN)) * 5 * MIN;
      save(c, np);
      publishInfo(c, np);
    }
    c.log("countdown: " + np.size + " songs, from the " + np.from + ", starting " + new Date(np.start).toISOString() + (np.left.length ? "; " + np.left.length + " left out (nothing that plays)" : ""));
  });
}

function build(c, o) {
  return builder.build({ db: db(c), media: c.deps.media, checks: c.deps.checks }, {
    key: o.key, year: o.year, tz: c.cfg.tz, size: o.size || c.cfg.size, midnight: o.midnight, name: c.cfg.name, skip: o.skip, now: now(c)
  }).then(function(np) {
    if (!np.list.length) { c.log("countdown: no songs to count down (no ranking or play history yet)"); return null; }
    // the real countdown is never announced short: a full list or nothing (a rehearsal is as long as asked)
    if (o.key !== "rehearsal" && np.list.length < (o.size || c.cfg.size)) {
      c.log("countdown: only " + np.list.length + " of " + (o.size || c.cfg.size) + " songs could be put together (from the " + np.from + "); not published, tried again later");
      var before = c.plans[o.key];
      if (before && before.status === "planned" && before.list.length < c.cfg.size) {
        // a short plan from before is taken back, so nothing says the countdown is short
        delete c.plans[o.key];
        return Promise.all([db(c).ref("countdownPlan/" + o.key).remove(), db(c).ref("countdown/info").remove()]).catch(function() {}).then(function() { return null; });
      }
      return null;
    }
    var old = c.plans[o.key];
    if (old && old.said && !o.fresh) np.said = old.said;
    c.plans[o.key] = np;
    return Promise.all([save(c, np), publishInfo(c, np)]).then(function() { return np; });
  });
}

/** The day of the show: check every upload again (on a schedule, and just before the start). */
function maybeRecheck(c, p, t) {
  if (p.status !== "planned" || t >= p.start) return Promise.resolve();
  var due = !p.checked || t - p.checked > RECHECK_EVERY || (t >= p.start - 45 * MIN && p.checked < p.start - 45 * MIN);
  if (!due) return Promise.resolve();
  return builder.recheck({ media: c.deps.media, checks: c.deps.checks }, p).then(function(dropped) {
    if (dropped) c.log("countdown: " + dropped + " song(s) stopped playing everywhere; the list moved up");
    return Promise.all([save(c, p), publishInfo(c, p)]);
  });
}

// ------------------------------------------------------------ the room

/** Seat the bot (quietly) when it isn't at the decks. */
function seatBot(c) {
  if (c.room.addCheck(c.room.botid) === 2) return false;
  var u = c.room.users[c.room.botid] || {};
  var seat = { name: u.username || "jarvis", id: c.room.botid, plays: 0 };
  if (!c.room.table.length) {
    c.room.table.push(seat);
    c.room.playDex = 0;
    c.room.startSong(true);
    return true;
  }
  c.room.seatDJ(seat);
  c.room.updateThings();
  return true;
}

/** Whether anyone else is waiting or seated (and not already stepping down), or the bot isn't seated. */
function decksFree(c) {
  if (c.room.queue.length || c.room.addCheck(c.room.botid) !== 2) return true;
  return c.room.table.some(function(seat) { return seat && seat.id !== c.room.botid && !seat.removeAfter; });
}

/** Everyone off the decks but the one playing, who finishes their song; nobody waiting. */
function takeDecks(c, p) {
  if (!decksFree(c)) return;
  var playing = c.room.theDJ && c.room.theDJ.id !== c.room.botid ? c.room.theDJ : null;
  c.room.queue.splice(0, c.room.queue.length);
  c.room.updateWaitlist();
  for (var i = c.room.table.length - 1; i >= 0; i--) {
    var seat = c.room.table[i];
    if (!seat || seat.id === c.room.botid) continue;
    if (playing && seat.id === playing.id) { seat.removeAfter = true; playing.removeAfter = true; continue; }
    c.room.removeMe(seat.id);
  }
  seatBot(c);
  c.room.updateThings();
  if (!(p.said || {}).hold) {
    say(c, p, "hold", words.holding(p, playing && playing.name));
  }
}

function say(c, p, what, text) {
  p.said = p.said || {};
  if (p.said[what]) return;
  p.said[what] = now(c);
  c.room.talk(text);
  saveProgress(c, p);
}

/**
 * At the start, a song that isn't the countdown's and runs on past it ends
 * now. Never before: Broadcast Pal and the site fade it out to this moment
 * (countdown/info start), and Eve opens the show over it.
 */
function cutIfNeeded(c, p, t) {
  var s = c.room.song;
  if (t < p.start || !s || !s.cid || (s.cd && s.cd.key === p.key)) return;
  if (c.pending || c.room.songLoading) return;
  var ends = (s.started || 0) + (s.duration || 0) * 1000;
  if (ends > t + 3000) c.room.nextSong();
}

/** The start, on the second: the tick alone would come up to 30 seconds late. */
function cutOnTime(c, p, t) {
  if (c.startTimer || t >= p.start || p.start - t > 2 * MIN) return;
  c.startTimer = setTimeout(function() {
    c.startTimer = null;
    var left = p.start - now(c);
    if (active(c) !== p || p.status === "done" || p.status === "stopped") return;
    if (left > 0) return cutOnTime(c, p, now(c)); // the clock was set, or the start moved
    cutIfNeeded(c, p, now(c));
  }, p.start - t);
  if (c.startTimer.unref) c.startTimer.unref();
}

function remind(c, p, t) {
  REMIND.forEach(function(before) {
    var left = p.start - t;
    if (left <= before && left > before - 20 * MIN && left > 0) say(c, p, "r" + before, words.reminder(p, left, c.cfg.hold));
  });
}

/**
 * A rehearsal that's over (its number one played out, or it was stopped) gives
 * countdown/info back to the real countdown, once: with the rehearsal still in
 * it, the site and the social posts say nothing of New Year's Eve until the
 * next build, up to a day later.
 */
function afterRehearsal(c, t) {
  var r = c.plans.rehearsal, p = c.plans[String(plan.zoned(t, c.cfg.tz).y)];
  if (!r || r.handedBack || (r.status !== "done" && r.status !== "stopped") || !p || p.status !== "planned") return;
  if (r.status === "done" && r.current && t < r.current.ends) return;
  r.handedBack = true;
  save(c, r);
  publishInfo(c, p);
}

/** Once a minute: build, remind, hold, start. */
function tick(c) {
  if (!c.cfg.on || !c.loaded || !c.room.started || c.busy) return Promise.resolve();
  var t = now(c);
  c.busy = true;
  var work = c.plans.rehearsal && c.plans.rehearsal.status === "planned" ? Promise.resolve() : maybeBuild(c, t);
  return work.catch(function(e) { c.log("countdown: " + (e && e.message)); }).then(function() {
    var p = active(c);
    // on the night: Last.fm's listeners as they stand at the year's end, kept (lib/countdown-lfm.js)
    if (p && !p.rehearsal) c.yearEnd.maybe(p).then(function(changed) { if (changed) save(c, p); });
    var ph = phase(c, p, t);
    afterRehearsal(c, t);
    if (ph === "before" && !p.rehearsal) remind(c, p, t);
    if (ph === "hold" || ph === "live") { takeDecks(c, p); cutOnTime(c, p, t); }
    if (ph === "live") {
      if (p.status === "planned") { p.status = "live"; say(c, p, "start", words.starting(p)); publishInfo(c, p); kick(c, p, "start"); }
      cutIfNeeded(c, p, t);
    }
    if (p && p.status === "live" && t >= p.midnight + HOUR) finish(c, p, "done"); // number one never started
  }).catch(function(e) { c.log("countdown: " + (e && e.stack || e)); }).then(function() { c.busy = false; });
}

// ------------------------------------------------------------ songs

function listRef(c, djid) {
  var p = active(c);
  if (!p || djid !== c.room.botid || phase(c, p, now(c)) !== "live") return null;
  return db(c).ref("countdownPlan/" + p.key + "/played");
}

function uploadOf(c, item, alt) {
  if (!alt) return { type: item.type, cid: item.cid, dur: item.dur };
  var a = (item.alts || [])[alt - 1];
  return a ? { type: a[0], cid: a[1], dur: a[2] || item.dur } : null;
}

/** The songs left before number one, in full, this one first. */
function durationsFrom(c, p, idx) {
  var out = [];
  for (var i = idx; i >= 1; i--) out.push(p.list[i].dur);
  return out;
}

/** The countdown's next track for the bot ({key, track} as repeats.firstPlayable answers), or null when it's over. */
function pick(c) {
  var p = active(c);
  if (!p || p.pos >= p.list.length) return Promise.resolve(null);
  var idx = p.list.length - 1 - p.pos;
  var r = plan.lengthNow({ now: now(c), midnight: p.midnight, durs: durationsFrom(c, p, idx), gap: p.gap });
  var reserve = p.reserves[p.bonus];
  if (r.short && reserve && idx > 0) {
    c.pending = { key: p.key, kind: "bonus", n: p.bonus, item: reserve, seconds: plan.bonusLength(reserve.dur, r.short), up: uploadOf(c, reserve, 0) };
  } else {
    var alt = (p.alt || {})[idx] || 0;
    var up = uploadOf(c, p.list[idx], alt);
    if (!up) return skip(c, p, idx).then(function() { return pick(c); });
    c.pending = { key: p.key, kind: "item", idx: idx, item: p.list[idx], up: up };
  }
  var it = c.pending.item;
  return Promise.resolve({ key: (c.pending.kind === "bonus" ? "b" : "r") + it.rank, track: { type: c.pending.up.type, cid: c.pending.up.cid, name: it.a + " - " + it.t } });
}

/** A song none of whose uploads would play: left out where it stands (its place shows it). */
function skip(c, p, idx) {
  var item = p.list[idx];
  if (item.fd && c.deps.publicName) item.fd = c.deps.publicName(item.fd);
  p.skipped = (p.skipped || []).concat([item.rank]);
  p.pos++;
  c.log("countdown: #" + item.rank + " " + item.a + " - " + item.t + " couldn't be played");
  return db(c).ref("countdown/years/" + p.key + "/" + item.rank).set(publicRow(item, { skipped: true, at: now(c) })).catch(function() {}).then(function() { return saveProgress(c, p); });
}

/** app.js flagAndRetry: the track just picked can't play. The next upload of the song, or the next song. */
function failed(c, key) {
  var pend = c.pending;
  if (!pend || !key || key !== (pend.kind === "bonus" ? "b" : "r") + pend.item.rank) return;
  var p = c.plans[pend.key];
  c.pending = null;
  if (pend.kind === "bonus") { p.bonus++; return saveProgress(c, p); }
  p.alt = p.alt || {};
  p.alt[pend.idx] = (p.alt[pend.idx] || 0) + 1;
  return saveProgress(c, p);
}

/**
 * app.js beginSong, before the song is published: a countdown song gets its
 * length and its countdown details (songInfo.cd); the bot's last song before
 * the start is cut to end on time. True for a countdown song.
 */
function begin(c, songInfo) {
  var p = active(c);
  var t = songInfo.started || now(c);
  var pend = c.pending;
  c.pending = null;
  if (!p || songInfo.djid !== c.room.botid) return false;
  if (!pend || pend.key !== p.key || songInfo.cid !== pend.up.cid) {
    if (phase(c, p, t) === "hold" || (phase(c, p, t) === "before" && p.start - t < 2 * HOUR)) {
      var left = plan.beforeStart(songInfo.duration, t, p.start, p.gap);
      songInfo.duration = left == null ? Math.max(5, Math.round((p.start - t) / 1000)) : left;
    }
    return false;
  }
  if (p.current && p.current.ends) p.gap = plan.measuredGap(p.gap, (t - p.current.ends) / 1000);
  var item = pend.item;
  if (item.fd && c.deps.publicName) item.fd = c.deps.publicName(item.fd); // a DJ who keeps their name off public pages isn't named
  if (songInfo.duration > 0) item.dur = songInfo.duration;
  var seconds;
  if (pend.kind === "bonus") {
    seconds = Math.min(item.dur, pend.seconds);
    p.bonus++;
  } else {
    seconds = plan.lengthNow({ now: t, midnight: p.midnight, durs: durationsFrom(c, p, pend.idx), gap: p.gap }).seconds || item.dur;
    p.pos++;
  }
  songInfo.duration = seconds;
  var cut = Math.max(0, Math.round(item.dur - seconds));
  var extra = { at: t, cut: cut || null, img: songInfo.image || null, bonus: pend.kind === "bonus" || null };
  songInfo.cd = publicRow(item, { key: p.key, size: p.size, name: p.name, year: p.year, rehearsal: !!p.rehearsal, first: !!p.first, bonus: extra.bonus, cut: extra.cut, midnight: p.midnight });
  p.current = { rank: item.rank, bonus: !!extra.bonus, started: t, ends: t + seconds * 1000 };
  revealed(c, p, item, pend.kind, extra);
  return true;
}

/** A countdown song has started: everyone may see it now. */
function revealed(c, p, item, kind, extra) {
  var path = kind === "bonus" ? "countdown/years/" + p.key + "/bonus/" + (p.bonus - 1) : "countdown/years/" + p.key + "/" + item.rank;
  db(c).ref(path).set(publicRow(item, extra)).catch(function(e) { c.log("countdown: couldn't reveal #" + item.rank + " (" + e.message + ")"); });
  c.room.talk(kind === "bonus" ? words.bonus(item) : words.song(p, item));
  if (kind !== "bonus" && item.rank === 1) {
    finish(c, p, "done");
    kick(c, p, "one");
  } else {
    saveProgress(c, p);
    publishInfo(c, p, { now: p.current });
    if (kind !== "bonus" && item.rank === 10) kick(c, p, "top10");
    else if (kind !== "bonus" && item.rank % 10 === 0) kick(c, p, "block");
  }
}

/** It's over (number one started, or it was stopped): the decks open again. */
function finish(c, p, status) {
  p.status = status;
  saveProgress(c, p);
  publishInfo(c, p, { now: p.current || null });
  if (c.room.autoDJ) c.room.autoDJ.check();
  c.log("countdown: " + p.key + " " + status);
}

/** Start a social post now (the real countdown only). */
function kick(c, p, why) {
  if (p.rehearsal || !c.room.socialTrigger) return;
  c.room.socialTrigger.dispatch("countdown").then(function(ok) { if (ok) c.log("countdown: social posting started (" + why + ")"); });
}

// ------------------------------------------------------------ the decks and commands

/** Whether the countdown holds the decks now (hold, or playing the list). */
function holds(c) {
  var p = active(c);
  var ph = phase(c, p, now(c));
  return ph === "hold" || ph === "live";
}

/**
 * A command the held decks turn down (said in chat); true when refused. A
 * DJ finishing their last song before the countdown may still skip it.
 */
function refuses(c, command, m) {
  if (REFUSED.indexOf(command) === -1 || !holds(c)) return false;
  if (command === "skip" && (!m.senderIsMod || (c.room.theDJ && c.room.theDJ.id !== c.room.botid))) return false;
  c.room.talk(words.held(active(c), m.namebo));
  return true;
}

/**
 * @param {Object} room - app.js's room: talk, table, queue, theDJ, song, botid, users, nextSong, startSong,
 *   seatDJ, removeMe, updateThings, updateWaitlist, autoDJ, socialTrigger
 * @param {Object} deps
 * @param {function(): *} deps.db
 * @param {Object} deps.media - lib/media.js
 * @param {Object} deps.checks - lib/checks.js
 * @param {function(): number} deps.now - the database's clock
 * @param {Object} [deps.env]
 * @param {function(string): ?string} [deps.publicName] - a DJ's name as public pages may show it (null: hidden)
 * @param {Function} [deps.http] - lib/http.js (Last.fm's listeners at the year's end: lib/countdown-lfm.js)
 * @param {function(string): void} [deps.log]
 */
function createCountdown(room, deps) {
  var c = { room: room, deps: deps, cfg: settings(deps.env), log: deps.log || console.log, plans: {}, pending: null, busy: false, loaded: false, timer: null, startTimer: null };
  c.yearEnd = require("./countdown-lfm").createYearEndListeners({ db: deps.db, now: deps.now, apiKey: (deps.env || {}).LASTFM_APIKEY, http: deps.http, log: c.log });
  var api = {
    settings: c.cfg, plans: c.plans,
    load: function() { return load(c); },
    tick: function() { return tick(c); },
    active: function() { return active(c); },
    phase: function(p, t) { return phase(c, p, t); },
    build: function(o) { return build(c, o); },
    listRef: function(djid) { return listRef(c, djid); },
    pick: function() { return pick(c); },
    begin: function(songInfo) { return begin(c, songInfo); },
    failed: function(key) { return failed(c, key); },
    holds: function() { return holds(c); },
    refuses: function(command, m) { return refuses(c, command, m); },
    finish: function(p, status) { return finish(c, p, status); },
    publishInfo: function(p, extra) { return publishInfo(c, p, extra); },
    save: function(p) { return save(c, p); },
    takeDecks: function(p) { return takeDecks(c, p); },
    status: function() { var p = active(c); return words.status(p, now(c), phase(c, p, now(c)) === "live"); },
    fx: require("./stage-fx").createStageFx(room, { db: deps.db, now: deps.now, tz: c.cfg.tz, log: c.log }), // the disco balls: !discoball, and midnight
    start: function() {
      api.fx.start(); // (every New Year, countdown or not)
      if (!c.cfg.on) return c.log("countdown: off (COUNTDOWN=false)");
      load(c).then(function() { return tick(c); });
      c.timer = setInterval(function() { tick(c); }, 30 * 1000);
    },
    stop: function() { clearInterval(c.timer); clearTimeout(c.startTimer); c.timer = c.startTimer = null; api.fx.stop(); }
  };
  api.command = require("./countdown-command").createCountdownCommand(room, api, deps);
  return api;
}

module.exports = { createCountdown: createCountdown, settings: settings, publicRow: publicRow, REFUSED: REFUSED };
