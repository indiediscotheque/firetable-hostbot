// Lost cards: a card nobody grabbed turns up again in chat, now and then,
// with its picture and a GRAB button, while the room is lively (3 or more
// members green: on the site, tab open, not idle). Like the surprise cards
// (lib/card-drops.js) it's never announced or on a schedule anyone can learn:
// the wait between them is random (on average MEAN, never under MIN; the
// share over MIN shrinks in a livelier room and grows in a quiet one), at most
// PER_DAY in any 24 hours, and never within the room's gap after another
// automatic card or one a supermod just printed. A check that finds the room
// too quiet tries again a few minutes later, so a crowd that gathers soon
// gets one.
//
// It picks at random among the newest POOL cards whose owner is false (the
// cards/ owner index), skipping the one already up and any printed in the
// last FRESH minutes (still in everyone's chat).
"use strict";

var cardDrops = require("./card-drops");

var MIN = 60000;
var RULES = {
  greens: 3,
  mean: 75 * MIN,
  min: 30 * MIN,
  retry: [5 * MIN, 15 * MIN], // a check that couldn't show one: the next, between these
  perDay: 4,
  pool: 50,
  fresh: 15 * MIN
};

/**
 * @param {Object} room - app.js's room: users
 * @param {Object} deps
 * @param {function(): Object} deps.db
 * @param {function(): number} deps.now - the server's time
 * @param {Object} deps.cards - lib/cards.js: offer(id, card), forGrabs(), upAt()
 * @param {Object} deps.drops - lib/card-drops.js: lastAuto(), noteAuto(at)
 * @param {function(): number} [deps.random]
 * @param {function(Function, number): any} [deps.setTimeout]
 * @param {function(...*): void} [deps.log]
 * @param {boolean} [deps.enabled]
 * @param {Object} [deps.rules] - RULES and the room gap (roomGap), for tests
 */
function createLostCards(room, deps) {
  var s = {
    room: room, deps: deps, shown: [], timer: null,
    rules: Object.assign({ roomGap: cardDrops.RULES.roomGap }, RULES, deps.rules),
    random: deps.random || Math.random, log: deps.log || console.log, later: deps.setTimeout || setTimeout
  };
  return {
    /** Start the random checks. */
    start: function() { if (deps.enabled !== false) schedule(s, wait(s)); },
    /** One check now (what the timer runs). */
    check: function() { return check(s); },
    /** Lost cards shown in the last 24 hours. */
    shownToday: function() { return recent(s).length; }
  };
}

/** A random wait: MIN plus an exponential share, so it averages MEAN (shorter in a livelier room: lib/card-drops.js crowd). */
function wait(s) {
  var r = s.rules;
  return r.min + -Math.log(1 - s.random()) * (r.mean - r.min) / cardDrops.crowd(s.room.users);
}

function schedule(s, ms) {
  s.timer = s.later(function() {
    s.timer = null;
    check(s).then(function(shown) {
      var r = s.rules.retry;
      schedule(s, shown ? wait(s) : r[0] + s.random() * (r[1] - r[0]));
    });
  }, ms);
}

function recent(s) {
  var since = s.deps.now() - 86400000;
  s.shown = s.shown.filter(function(at) { return at >= since; });
  return s.shown;
}

/** Why a lost card can't turn up now ("" when it can). */
function blocker(s, now) {
  var r = s.rules;
  if (cardDrops.greens(s.room.users) < r.greens) return "fewer than " + r.greens + " green";
  if (recent(s).length >= r.perDay) return r.perDay + " today";
  if (now - s.deps.drops.lastAuto() < r.roomGap) return "an automatic card was just printed";
  if (s.deps.cards.forGrabs() && Date.now() - s.deps.cards.upAt() < r.roomGap) return "a card is up";
  return "";
}

/** Show one, if the room's lively and there's one to show; resolves whether it did. */
function check(s) {
  var now = s.deps.now();
  if (blocker(s, now)) return Promise.resolve(false);
  return s.deps.db().ref("cards").orderByChild("owner").equalTo(false).limitToLast(s.rules.pool).once("value").then(function(snap) {
    var up = s.deps.cards.forGrabs();
    var picks = [];
    snap.forEach(function(c) {
      var card = c.val() || {};
      if (c.key !== up && !(card.date > now - s.rules.fresh)) picks.push({ id: c.key, card: card });
    });
    if (!picks.length || blocker(s, s.deps.now())) return false;
    var pick = picks[Math.floor(s.random() * picks.length)];
    var id = pick.id;
    s.shown.push(now);
    s.deps.drops.noteAuto(now);
    s.log("lost cards: " + id + " turned up");
    s.deps.cards.offer(id, pick.card);
    return true;
  }).catch(function(err) {
    s.log("lost cards: couldn't look for one (" + (err && err.message) + ")");
    return false;
  });
}

module.exports = { createLostCards: createLostCards, RULES: RULES };
