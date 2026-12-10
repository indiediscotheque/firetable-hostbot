// !countdown (lib/commands/room.js): anyone hears when the year-end countdown
// is on, or how far along it is. Supermods also have:
//   !countdown build            put this year's plan together now (no spoilers: totals only)
//   !countdown check            check every song's upload again now
//   !countdown stop             stop the countdown or rehearsal under way (the decks open)
//   !countdown resume           undo a stop, if there's still time
//   !countdown rehearse [n] [time]  a short countdown, n songs (3-15, default 5)
//                               from below the list, with its number one at
//                               that time (default: as soon as it can). No
//                               social posts; the radio does its part
"use strict";

var plan = require("./countdown-plan");
var builder = require("./countdown-build");
var words = require("./countdown-words");

var MIN = 60000;

/** "100 songs, 6 hours 48 minutes, from Dec 31 at 4:55 PM" */
function summary(p) {
  var total = p.list.reduce(function(s, i) { return s + i.dur; }, 0) * 1000;
  var day = new Date(p.start).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: p.tz });
  return p.size + " songs from the " + p.from + ", " + words.span(total) + ", from " + day + " at " + words.clock(p.start, p.tz) + " " + words.zoneName(p.tz) +
    (p.left && p.left.length ? ". " + p.left.length + " left out: nothing of theirs plays here" : "");
}

/**
 * @param {Object} room - talk
 * @param {Object} cd - lib/countdown.js (build, plans, active, phase, finish, publishInfo, save, settings, status)
 * @param {Object} deps - db, media, checks, now
 */
function createCountdownCommand(room, cd, deps) {
  function rehearse(args) {
    var n = 5;
    /** @type {?{h: number, m: number}} */
    var at = null;
    args.forEach(function(a) {
      if (/^\d{1,2}$/.test(a) && !at) n = Math.max(3, Math.min(15, Number(a)));
      else at = plan.parseClock(a) || at;
    });
    var now = deps.now();
    var tz = cd.settings.tz;
    var midnight = at ? plan.nextClock(now, tz, at.h, at.m) : Math.ceil((now + 5 * MIN + n * 4.5 * MIN) / (5 * MIN)) * 5 * MIN;
    var y = plan.zoned(now, tz).y;
    room.talk("Putting a " + n + "-song rehearsal together...");
    return deps.db().ref("countdown/years/rehearsal").remove().catch(function() {}).then(function() {
      return cd.build({ key: "rehearsal", year: y, midnight: midnight, size: n, skip: cd.settings.size + builder.RESERVES + 10, fresh: true });
    }).then(function(p) {
      if (!p) return room.talk("I couldn't put a rehearsal together: there's no ranking or all-time chart yet.");
      if (p.start < now + 2 * MIN) p.start = now + 2 * MIN; // hold the decks for a couple of minutes first
      cd.save(p);
      cd.publishInfo(p);
      room.talk(words.reminder(p, p.start - now, 2));
    });
  }

  function stop(p) {
    if (!p || p.status === "done" || p.status === "stopped") return room.talk("There's no countdown on to stop.");
    cd.finish(p, "stopped");
    room.talk(":octagonal_sign: " + (p.rehearsal ? "Rehearsal" : p.name) + " stopped. The decks are open.");
  }

  function resume() {
    var y = String(plan.zoned(deps.now(), cd.settings.tz).y);
    var p = cd.plans[y];
    if (!p || p.status !== "stopped" || deps.now() >= p.midnight) return room.talk("There's no stopped countdown to resume.");
    p.status = p.pos ? "live" : "planned";
    cd.save(p);
    cd.publishInfo(p);
    room.talk(p.name + " is back on.");
  }

  function build() {
    var p = cd.active();
    if (p && cd.phase(p, deps.now()) === "live") return room.talk("Not while it's on.");
    var z = plan.zoned(deps.now(), cd.settings.tz);
    return cd.build({ key: String(z.y), year: z.y, midnight: plan.midnightAfter(z.y, cd.settings.tz) }).then(function(np) {
      room.talk(np ? "Built: " + summary(np) + "." : "No songs to count down yet: there's no ranking or all-time chart.");
    });
  }

  function check() {
    var p = cd.active();
    if (!p || p.status !== "planned") return room.talk("There's no plan waiting to check.");
    return builder.recheck({ media: deps.media, checks: deps.checks }, p).then(function(dropped) {
      cd.save(p);
      room.talk("Checked every song: " + (dropped ? dropped + " stopped playing everywhere, so the songs below moved up." : "they all play.") + " " + summary(p) + ".");
    });
  }

  /** !countdown, with what was said after it. */
  return function command(m) {
    var args = String(m.args || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    var sub = args.shift();
    var run = { build: build, check: check, stop: function() { stop(cd.active()); }, resume: resume, rehearse: function() { return rehearse(args); }, rehearsal: function() { return rehearse(args); } }[sub];
    if (!run || !m.senderIsSupermod) return room.talk(cd.status());
    Promise.resolve(run()).catch(function(e) { room.talk("That didn't work: " + (e && e.message)); });
  };
}

module.exports = { createCountdownCommand: createCountdownCommand, summary: summary };
