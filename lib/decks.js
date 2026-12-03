// The decks' house rules, which only the bot changes (roomSettings/, read by
// everyone so the site can show them):
// - !lock / !unlock (mods): while locked only mods and resident DJs
//   (users/<uid>/resident, set by mods on the site) can hop on. Mods can still
//   !add anyone.
// - !move name 2 (mods): put someone at that place in the waitlist (1 is next;
//   "top" and "last" work too).
// - !maxlength 10 / !maxlength off (mods): a track longer than that is passed
//   over: it goes to the bottom of the DJ's list (not flagged), the DJ is told
//   privately and their next track plays. Five long ones in a row pass the
//   decks along.
// Each mod's change goes in the mod log (lib/moderation.js).
"use strict";

var MAX_MINUTES = 180;
var LONG_IN_A_ROW = 5;

/** "4:05", "1:02:09" */
function clock(seconds) {
  var s = Math.max(0, Math.round(seconds));
  var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  var pad = function(n) { return (n < 10 ? "0" : "") + n; };
  return h ? h + ":" + pad(m) + ":" + pad(r) : m + ":" + pad(r);
}

/**
 * "!move name 2": who, and where to (0-based; last = the end of the line).
 * @param {string} args
 * @param {number} length - people in the waitlist
 * @returns {{name: string, to: number}|null}
 */
function parseMove(args, length) {
  var m = /^(.*\S)\s+(\d{1,3}|top|first|next|last|bottom|end)$/i.exec(String(args || "").trim());
  if (!m) return null;
  var where = m[2].toLowerCase();
  var to = /^(top|first|next)$/.test(where) ? 0 : /^(last|bottom|end)$/.test(where) ? length - 1 : Number(where) - 1;
  return { name: m[1].replace(/^@/, ""), to: Math.max(0, Math.min(length - 1, to)) };
}

/**
 * @param {Object} room - app.js's room (lib/commands.js): talk, notify, users,
 *   queue, theDJ, botid, uidLookup, updateWaitlist
 * @param {Object} deps
 * @param {function(): *} deps.db
 * @param {function(): Object} deps.moderation - lib/moderation.js (settings, log, isStaff)
 * @param {function(*, string, Object): Promise<*>} deps.moveToBottom - (listRef, key, entry)
 * @param {function(number): void} deps.retrySameDJ - the DJ's next track, after a pause
 * @param {function(boolean=): void} deps.nextSong
 * @param {function(Object, Object, boolean): Object} deps.endOfSet - lib/bus.js endOfSet
 */
function createDecks(room, deps) {
  var long = { turn: null, count: 0 };

  function settings() { return deps.moderation().settings() || {}; }

  function save(key, value) {
    return deps.db().ref("roomSettings/" + key).set(value).then(function() { return true; }, function(err) {
      console.log("decks: couldn't save roomSettings/" + key + " (" + (err && err.message) + "); publish firebase-rules.json");
      room.talk("I couldn't save that just now.");
      return false;
    });
  }

  /** May this person hop on the decks themselves? */
  function canJoin(uid) {
    if (!settings().decksLocked) return true;
    var u = room.users[uid] || {};
    return !!(u.resident || deps.moderation().isStaff(uid));
  }

  /** !lock / !unlock */
  function setLock(on, m) {
    if (!!settings().decksLocked === on) return room.talk(on ? "The decks are already locked." : "The decks aren't locked.");
    save("decksLocked", on).then(function(saved) {
      if (!saved) return;
      room.talk(on ? ":lock: The decks are locked: only mods and resident DJs can hop on for now." : ":unlock: The decks are open again. Hop on!");
      deps.moderation().log({ act: on ? "lock" : "unlock", by: m.chatData.id });
    });
  }

  /** !move name 2 */
  function move(m) {
    var queue = room.queue;
    var parsed = parseMove(m.args, queue.length);
    if (!parsed) return room.talk("Like this, " + m.namebo + ": !move name 2 (1 is next in line).");
    var uid = room.uidLookup(parsed.name);
    var from = -1;
    for (var i = 0; i < queue.length; i++) if (queue[i].id == uid) from = i;
    if (from === -1) return room.talk(parsed.name + " isn't in the waitlist.");
    var seat = queue.splice(from, 1)[0];
    queue.splice(parsed.to, 0, seat);
    room.updateWaitlist();
    room.talk("Moved " + seat.name + " to " + (parsed.to === 0 ? "the front of" : "place " + (parsed.to + 1) + " in") + " the waitlist.");
    deps.moderation().log({ act: "move", by: m.chatData.id, who: seat.id, name: seat.name, detail: "place " + (from + 1) + " to " + (parsed.to + 1) });
  }

  /** !maxlength 10, !maxlength off, !maxlength (what it is) */
  function maxLength(m) {
    var arg = String(m.args || "").trim().toLowerCase().replace(/\s*(m|min|mins|minutes)$/, "");
    var now = Number(settings().maxSongMinutes) || 0;
    if (!arg) return room.talk(now ? "Tracks can be up to " + now + " minutes long." : "There's no limit on how long a track can be.");
    var minutes = /^(off|none|0|no)$/.test(arg) ? 0 : Number(arg);
    if (!(minutes >= 0 && minutes <= MAX_MINUTES && Math.floor(minutes) === minutes)) {
      return room.talk("A number of minutes up to " + MAX_MINUTES + ", or off, " + m.namebo + ".");
    }
    save("maxSongMinutes", minutes).then(function(saved) {
      if (!saved) return;
      room.talk(minutes ? ":stopwatch: Tracks can be up to " + minutes + " minutes long. Longer ones are passed over." : "No limit on track length any more.");
      deps.moderation().log({ act: "maxlength", by: m.chatData.id, detail: minutes ? minutes + " minutes" : "off" });
    });
  }

  /**
   * A track over the limit, just looked up (app.js beginSong): pass it over.
   * True when it was (the caller plays nothing).
   */
  function overLimit(listRef, key, track, songInfo) {
    var limit = Number(settings().maxSongMinutes) || 0;
    var dj = room.theDJ;
    if (!limit || !dj || !(songInfo.duration > limit * 60)) return false;
    var turn = dj.id + ":" + dj.plays;
    if (long.turn !== turn) long = { turn: turn, count: 0 };
    long.count++;
    deps.moveToBottom(listRef, key, deps.endOfSet(dj, Object.assign({}, track), false)).catch(function() {});
    var name = (songInfo.artist ? songInfo.artist + " - " : "") + (songInfo.title || "That track");
    if (long.count >= LONG_IN_A_ROW) {
      room.notify(dj.id, "Your next tracks are all longer than the room's " + limit + "-minute limit, so the decks moved on. Put a shorter one at the top of your list.", { kind: "track", name: dj.name, ttl: 60 * 60 });
      if (dj.plays > 0) dj.plays--; // nothing played this turn
      long = { turn: null, count: 0 };
      deps.nextSong(true);
      return true;
    }
    if (long.count === 1) { // told once a turn, however many are passed over
      room.notify(dj.id, "\"" + name + "\" is " + clock(songInfo.duration) + " long and the room's limit is " + limit + " minutes, so I moved it to the bottom of your list and played your next one.", { kind: "track", name: dj.name, ttl: 60 * 60 });
    }
    deps.retrySameDJ(1000);
    return true;
  }

  return { canJoin: canJoin, setLock: setLock, move: move, maxLength: maxLength, overLimit: overLimit, settings: settings };
}

module.exports = { createDecks: createDecks, parseMove: parseMove, clock: clock, MAX_MINUTES: MAX_MINUTES };
