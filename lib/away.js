// Away DJs. Being idle never costs anyone their seat: you can DJ for as long
// as the room is open in your browser. When you go offline:
// - you closed the browser (or the tab, or left the site): the site marks
//   users/<uid>/closed. After AWAY_CLOSED_MIN minutes you get one "are you
//   there?" (a notice, and a push if you turned them on); AWAY_ANSWER_MIN
//   minutes later you catch the bus: you step down after your next song (or
//   this one, if it's playing), or leave the waitlist.
// - only the connection dropped (the computer slept, the browser froze the
//   tab, a phone put the browser away): you keep your seat. Only after
//   AWAY_LOST_HOURS offline do you get the same question and bus.
// Coming back online at any point cancels it all, and takes you off a bus
// this put you on (not one you caught yourself).
"use strict";

var CHECK_MS = 30000;

// Each part takes the checker's context (a): {room, closedMs, answerMs,
// lostMs, now, log, started, djs}.

/**
 * How long someone has been offline: from the database's record of when
 * their connection dropped, else from when the bot saw it (or started).
 */
function offlineFor(a, id) {
  var u = a.room.users[id] || {};
  if (typeof u.offlineAt === "number") return a.room.serverNow() - u.offlineAt;
  return a.now() - Math.max(a.room.lastBlipped[id] || 0, a.started);
}

function seatOf(a, id) {
  return a.room.table.filter(function(p) { return p && p.id == id; })[0] || null;
}

function awayName(a, id, fallback) {
  var u = a.room.users[id];
  return (u && u.username) || (fallback && fallback.name) || id;
}

/** Put someone who left on the bus; whether this put them on one. */
function busFor(a, id) {
  var room = a.room;
  var seat = seatOf(a, id);
  var name = awayName(a, id, seat);
  if (!seat) {
    // in the waitlist: there's no song to finish, so just step out of line
    if (room.removeMe(id)) room.talk(":bus: " + name + " left, so they're off the waitlist.");
    return false;
  }
  if (seat.removeAfter) return false; // already on a bus of their own
  var playing = room.theDJ && room.theDJ.id == id;
  seat.removeAfter = true;
  if (playing) room.theDJ.removeAfter = true;
  room.updateTable();
  room.talk(":bus: " + name + " left, so they're catching the bus after " + (playing ? "this song." : "their next song."));
  return true;
}

/** Back online: forget it, and take them off a bus this put them on. */
function welcomeBack(a, id) {
  var room = a.room;
  var away = a.djs[id];
  delete a.djs[id];
  if (!away || !away.bused) return;
  var seat = seatOf(a, id);
  if (!seat || !seat.removeAfter) return;
  seat.removeAfter = false;
  if (room.theDJ && room.theDJ.id == id) room.theDJ.removeAfter = false;
  room.updateTable();
  room.talk("Welcome back, " + awayName(a, id, seat) + "! You're staying on the decks.");
}

/** Offline long enough: one "are you there?" (a notice, and a push). */
function ask(a, id, u, closed) {
  a.djs[id] = { askedAt: a.now(), bused: false };
  var mins = Math.max(1, Math.round(a.answerMs / 60000));
  a.log(id + " is away (" + (closed ? "closed the browser" : "offline") + "): asked");
  a.room.notify(id, "Are you there? You've left the room, so you'll catch the bus in " + mins + " minute" + (mins == 1 ? "" : "s") +
    " (step down after your next song) unless you come back.",
  { kind: "away", ttl: Math.round(a.answerMs / 1000) + 60, tag: "away", topic: "away", name: u.username || id });
}

/** One DJ or waitlister: back, asked, or on the bus. */
function checkOne(a, id) {
  var u = a.room.users[id] || {};
  if (u.status) {
    if (a.djs[id]) welcomeBack(a, id);
    return;
  }
  var away = a.djs[id];
  if (away && away.bused) return;
  var closed = typeof u.closed === "number";
  if (!away) {
    if (offlineFor(a, id) >= (closed ? a.closedMs : a.lostMs)) ask(a, id, u, closed);
    return;
  }
  if (a.now() - away.askedAt < a.answerMs) return;
  a.log(id + " didn't come back: catching the bus");
  away.bused = busFor(a, id);
  if (!away.bused) delete a.djs[id];
}

/** Everyone on the decks and in the waitlist (not the bot). */
function check(a) {
  var room = a.room;
  var ids = room.table.concat(room.queue).map(function(p) { return p && p.id; }).filter(function(id) {
    return id && id != room.botid;
  });
  Object.keys(a.djs).forEach(function(id) {
    if (ids.indexOf(id) === -1) delete a.djs[id]; // stepped down or was removed
  });
  ids.forEach(function(id) { checkOne(a, id); });
}

/**
 * @param {Object} room - app.js's room (lib/commands.js): table, queue, theDJ,
 *   users, botid, lastBlipped, serverNow, talk, notify, removeMe, updateTable
 * @param {Object} [deps]
 * @param {number} [deps.closedMs] - closed the browser: asked after this (5 minutes)
 * @param {number} [deps.answerMs] - asked: on the bus after this (5 minutes)
 * @param {number} [deps.lostMs] - only the connection dropped: asked after this (3 hours)
 * @param {function(): number} [deps.now] - Date.now
 * @param {function(...*): void} [deps.log]
 * @param {function(Function, number): *} [deps.setTimeout]
 */
function createAway(room, deps) {
  deps = deps || {};
  var now = deps.now || Date.now;
  var a = {
    room: room,
    closedMs: deps.closedMs == null ? 5 * 60000 : deps.closedMs,
    answerMs: deps.answerMs == null ? 5 * 60000 : deps.answerMs,
    lostMs: deps.lostMs == null ? 3 * 3600000 : deps.lostMs,
    now: now,
    log: deps.log || console.log,
    started: now(),
    djs: {} // id -> { askedAt, bused }
  };
  var later = deps.setTimeout || setTimeout;

  /** Check every 30 seconds, for as long as the bot runs. */
  function start() {
    later(function loop() {
      try { check(a); } catch (e) { a.log("away check failed:", e); }
      later(loop, CHECK_MS);
    }, CHECK_MS);
  }

  return {
    check: function() { check(a); },
    start: start,
    /** Who's been asked or bused (id -> {askedAt, bused}). */
    djs: function() { return a.djs; }
  };
}

module.exports = { createAway: createAway, CHECK_MS: CHECK_MS };
