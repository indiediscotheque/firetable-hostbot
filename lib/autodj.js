// The autopilot DJ. The bot keeps the music going: it takes the decks whenever
// no one is DJing, and once 3 people are DJing it catches the bus (steps down
// after its next song, never mid-song). If the count drops below 3 before it
// leaves, it stays.
//
// Overrides: !upbot (stay on), !downbot (stay off), and a mod's !add, !remove,
// !removeafter or !dontremove aimed at the bot. An override lasts until the
// next trigger (the decks emptying, or the DJ count reaching 3); then the
// autopilot takes over again. !autodj shows the state; mods can say
// !autodj auto to end an override now. AUTODJ=false turns the autopilot off.
//
// The mode and whether the autopilot set the bot's bus are kept in autodj/,
// so a restart picks up where it was.
"use strict";

var CROWD = 3; // human DJs on deck that send the bot home
var EMPTY_CRATE_WAIT = 15 * 60000; // the bot's playlist was empty: wait this long

/**
 * Whether AUTODJ (from the environment) leaves the autopilot on.
 * @param {string} [value]
 * @returns {boolean}
 */
function enabledBy(value) {
  return !/^(false|0|off|no)$/i.test(String(value || "true").trim());
}

// Each part below takes the autopilot (a): {room, deps, log, later} and its
// state (mode, autoBus, lastHumans, emptyUntil, loaded, pending).

/** How many people (not the bot) are on the decks. */
function humans(a) {
  var n = 0;
  a.room.table.forEach(function(seat) { if (seat && seat.id != a.room.botid) n++; });
  return n;
}

function botName(a) {
  var users = a.room.users;
  return (users && users[a.room.botid] && users[a.room.botid].username) || a.room.botid;
}

/** The bot's seat at the table, or null. */
function botSeat(a) {
  var table = a.room.table;
  for (var i = 0; i < table.length; i++) {
    if (table[i] && table[i].id == a.room.botid) return table[i];
  }
  return null;
}

function save(a) {
  a.deps.db().ref("autodj").set({ mode: a.mode, autoBus: a.autoBus }).catch(function(e) {
    a.log("autodj save failed: " + e.message);
  });
}

function setMode(a, mode) {
  if (a.mode === mode) return;
  a.mode = mode;
  a.log("autodj mode: " + mode);
  save(a);
}

// A command overrides the autopilot. Triggers are measured from now.
function override(a, mode) {
  a.lastHumans = humans(a);
  a.autoBus = false;
  a.mode = mode;
  a.log("autodj mode: " + mode);
  save(a);
}

// Track the human DJ count. A trigger (decks emptied, or the count reached
// 3) ends any override.
function observe(a) {
  var now = humans(a);
  var prev = a.lastHumans;
  a.lastHumans = now;
  if (prev === null || prev === now || a.mode === "auto") return now;
  if (now === 0 || (prev < CROWD && now >= CROWD)) setMode(a, "auto");
  return now;
}

function ready(a) {
  var users = a.room.users;
  return !!(a.enabled && a.loaded && a.room.started && a.room.botid && users && users[a.room.botid]);
}

function shouldJoin(a, now) {
  return a.mode === "auto" && now === 0 && !a.room.addCheck(a.room.botid) && Date.now() >= a.emptyUntil;
}

function seatBot(a) {
  a.room.table.push({ name: botName(a), id: a.room.botid, plays: 0 });
  a.room.playDex = 0;
  a.room.talk("No one's on the decks, so I'll keep the music going. Hop on anytime!");
}

// Whether the year-end countdown holds the decks (lib/countdown.js): the bot
// plays, whatever the autopilot would do
function countdownHolds(a) {
  return !!(a.room.countdown && a.room.countdown.holds());
}

// startSong() found the deck empty: seat the bot so it plays next, no gap.
function fillEmptyTable(a) {
  if (!ready(a) || a.room.table.length) return false;
  if (countdownHolds(a)) {
    a.room.table.push({ name: botName(a), id: a.room.botid, plays: 0 });
    a.room.playDex = 0;
    return true;
  }
  if (!shouldJoin(a, observe(a))) return false;
  seatBot(a);
  return true;
}

// Run after the table or waitlist changes, once per tick.
function check(a) {
  if (a.pending) return;
  a.pending = true;
  setImmediate(function() {
    a.pending = false;
    run(a);
  });
}

function run(a) {
  if (!ready(a) || countdownHolds(a)) return;
  var now = observe(a);
  var seat = botSeat(a);
  if (!seat && a.autoBus) {
    a.autoBus = false;
    save(a);
  }
  if (a.mode !== "auto") return;
  if (shouldJoin(a, now)) {
    if (!a.room.table.length) {
      seatBot(a);
      a.room.startSong(true);
    }
  } else if (now >= CROWD) {
    catchBus(a, seat);
  } else if (seat && a.autoBus && seat.removeAfter) {
    stayOn(a, seat, now);
  }
}

// Waiting in line: no song to finish, just step out.
function leaveLine(a) {
  var queue = a.room.queue;
  for (var i = 0; i < queue.length; i++) {
    if (queue[i].id == a.room.botid) {
      queue.splice(i, 1);
      a.room.updateWaitlist();
      a.room.updateLimit();
      return;
    }
  }
}

function catchBus(a, seat) {
  if (!seat) return leaveLine(a);
  if (seat.removeAfter) return; // already leaving
  var theDJ = a.room.theDJ;
  var playing = !!(theDJ && theDJ.id == a.room.botid);
  seat.removeAfter = true;
  if (playing) theDJ.removeAfter = true;
  a.autoBus = true;
  save(a);
  a.room.talk(CROWD + " DJs on deck! I'll catch the bus after " + (playing ? "this song." : "my next song."));
  a.room.updateTable();
}

function stayOn(a, seat, now) {
  var theDJ = a.room.theDJ;
  seat.removeAfter = false;
  if (theDJ && theDJ.id == a.room.botid) theDJ.removeAfter = false;
  a.autoBus = false;
  save(a);
  a.room.talk("Down to " + now + " DJ" + (now == 1 ? "" : "s") + ", so I'll stay on after all.");
  a.room.updateTable();
}

// The bot's DJ playlist has nothing playable: stop trying for a while.
function crateEmpty(a) {
  a.emptyUntil = Date.now() + EMPTY_CRATE_WAIT;
  a.room.talk("My DJ playlist is empty, so I can't keep the music going. Add some tracks to it and I'll be back.");
  a.later(function() { check(a); }, EMPTY_CRATE_WAIT + 1000);
}

function status(a) {
  if (!a.enabled) return "Autopilot is off.";
  if (a.mode === "up") return "Autopilot is paused: I'm staying on the decks until they empty or " + CROWD + " people are DJing.";
  if (a.mode === "down") return "Autopilot is paused: I'm staying off the decks until they empty or " + CROWD + " people are DJing.";
  return "Autopilot is on: I DJ when no one else is, and catch the bus once " + CROWD + " people are DJing.";
}

// The saved mode, read once; the autopilot waits for it before it acts.
function load(a) {
  return a.deps.db().ref("autodj").once("value").then(function(snap) {
    var saved = snap.val() || {};
    if (saved.mode === "up" || saved.mode === "down") a.mode = saved.mode;
    a.autoBus = !!saved.autoBus;
  }).catch(function(e) {
    a.log("autodj load failed: " + e.message);
  }).then(function() {
    a.loaded = true;
    check(a);
  });
}

var METHODS = {
  humans: humans, botName: botName, botSeat: botSeat, save: save, setMode: setMode, override: override,
  observe: observe, ready: ready, countdownHolds: countdownHolds, shouldJoin: shouldJoin, seatBot: seatBot, fillEmptyTable: fillEmptyTable,
  check: check, run: run, catchBus: catchBus, stayOn: stayOn, crateEmpty: crateEmpty, status: status, load: load
};

/**
 * @param {Object} room - app.js's room (lib/commands.js): table, queue, theDJ,
 *   users, botid, started, playDex (set), talk, addCheck, startSong,
 *   updateTable, updateWaitlist, updateLimit
 * @param {Object} deps
 * @param {function(): Object} deps.db - the database (firebase.database())
 * @param {boolean} [deps.enabled] - false when AUTODJ turns it off
 * @param {function(string): void} [deps.log]
 * @param {function(Function, number): any} [deps.setTimeout]
 * @returns {Object} the autopilot: its state (enabled, mode, autoBus,
 *   lastHumans, emptyUntil, loaded) and the parts above, room first
 */
function createAutoDJ(room, deps) {
  /** @type {Object} */
  var a = {
    room: room,
    deps: deps,
    log: deps.log || console.log,
    later: deps.setTimeout || setTimeout,
    enabled: deps.enabled !== false,
    mode: "auto", // "auto", "up" (stay on) or "down" (stay off)
    autoBus: false, // the autopilot set the bot's bus, so it may cancel it
    lastHumans: null, // human DJs on deck at the last check (null: no baseline yet)
    emptyUntil: 0,
    loaded: false,
    pending: false
  };
  Object.keys(METHODS).forEach(function(name) {
    a[name] = function() { return METHODS[name].apply(null, [a].concat(Array.prototype.slice.call(arguments))); };
  });
  return a;
}

module.exports = { createAutoDJ: createAutoDJ, enabledBy: enabledBy, CROWD: CROWD, EMPTY_CRATE_WAIT: EMPTY_CRATE_WAIT };
