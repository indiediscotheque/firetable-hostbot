// Card trades, and wish lists (cardTrades/, cardWants/, wishlist/): members
// offer one of their cards for someone else's on the site; the bot does the
// rest, so the rules never have to let anyone write a card's owner.
// - A new offer: the one it's for hears about it (a notice), once (notified).
// - Accepted: if both still own their cards, the bot swaps them in one write
//   and both hear it; else the trade fails, saying why. Declined: the one who
//   offered hears so. Either way the trade is marked told, so a restart says
//   nothing twice.
// - Open offers older than 7 days expire.
// - Whoever gets a card (a trade, a !grab, a gift) no longer wants it: their
//   wish for it is cleared (gotCard).
"use strict";

var EXPIRE = 7 * 86400000;
var CHECK = 3600000;

/** "Phoenix – 1901", for what's said. */
function nameOfCard(card) {
  card = card || {};
  return (card.artist ? card.artist + " – " : "") + (card.title || "a card");
}

/**
 * @param {Object} room - app.js's room: notify
 * @param {Object} deps
 * @param {function(): Object} deps.db
 * @param {function(): number} deps.now
 * @param {function(string): string} deps.nameOf - a member's name
 * @param {function(...*): void} [deps.log]
 * @param {function(Function, number): any} [deps.setInterval]
 */
function createCardTrades(room, deps) {
  var s = { room: room, deps: deps, log: deps.log || console.log, open: {}, busy: {} };
  return {
    start: function() { return start(s); },
    /** Expire open offers over a week old (the hourly check). */
    expire: function() { return expire(s); },
    gotCard: function(cardId, uid) { return gotCard(s, cardId, uid); }
  };
}

function start(s) {
  var trades = s.deps.db().ref("cardTrades");
  var fail = function(err) { s.log("card trades: couldn't follow trades (" + (err && err.message) + "); publish firebase-rules.json"); };
  var open = trades.orderByChild("state").equalTo("open");
  open.on("child_added", function(snap) { s.open[snap.key] = snap.val(); offered(s, snap.key, snap.val()); }, fail);
  open.on("child_removed", function(snap) { delete s.open[snap.key]; });
  trades.orderByChild("state").equalTo("accepted").on("child_added", function(snap) { accepted(s, snap.key, snap.val()); }, function() {});
  trades.orderByChild("state").equalTo("declined").on("child_added", function(snap) { declined(s, snap.key, snap.val()); }, function() {});
  (s.deps.setInterval || setInterval)(function() { expire(s); }, CHECK);
}

/** Both cards of a trade: [give, want]. */
function cardsOf(s, t) {
  var db = s.deps.db();
  return Promise.all([db.ref("cards/" + t.give).once("value"), db.ref("cards/" + t.want).once("value")]).then(function(snaps) {
    return [snaps[0].val() || {}, snaps[1].val() || {}];
  });
}

function mark(s, id, part) {
  return s.deps.db().ref("cardTrades/" + id).update(part).catch(function(err) {
    s.log("card trades: couldn't update " + id + " (" + (err && err.message) + ")");
  });
}

/** A new offer: tell the one it's for. */
function offered(s, id, t) {
  if (!t || t.notified) return null;
  return cardsOf(s, t).then(function(c) {
    s.room.notify(t.to, s.deps.nameOf(t.from) + " offers their " + nameOfCard(c[0]) + " card for your " + nameOfCard(c[1]) + " card. Open your card case to answer.",
      { card: t.want, kind: "trade", name: s.deps.nameOf(t.to) });
    return mark(s, id, { notified: true });
  });
}

/** Accepted: swap them, if both cards are still where they were. */
function accepted(s, id, t) {
  if (!t || t.told || s.busy[id]) return null;
  s.busy[id] = true;
  return cardsOf(s, t).then(function(c) {
    var ok = c[0].owner === t.from && c[1].owner === t.to;
    var updates = {};
    if (ok) {
      updates["cards/" + t.give + "/owner"] = t.to;
      updates["cards/" + t.want + "/owner"] = t.from;
      [[t.give, t.to], [t.want, t.from]].forEach(function(g) { updates["cardWants/" + g[0] + "/" + g[1]] = null; updates["wishlist/" + g[1] + "/" + g[0]] = null; });
    }
    updates["cardTrades/" + id + "/state"] = ok ? "done" : "failed";
    updates["cardTrades/" + id + "/told"] = true;
    if (!ok) updates["cardTrades/" + id + "/why"] = "One of the cards changed hands before the trade was accepted.";
    return s.deps.db().ref().update(updates).then(function() {
      var tell = function(uid, txt) { s.room.notify(uid, txt, { card: uid === t.from ? t.want : t.give, kind: "trade", name: s.deps.nameOf(uid) }); };
      if (ok) {
        tell(t.from, "Trade done! " + s.deps.nameOf(t.to) + "'s " + nameOfCard(c[1]) + " card is in your card case.");
        tell(t.to, "Trade done! " + s.deps.nameOf(t.from) + "'s " + nameOfCard(c[0]) + " card is in your card case.");
      } else {
        tell(t.from, "Your trade with " + s.deps.nameOf(t.to) + " didn't happen: one of the cards changed hands first.");
        tell(t.to, "Your trade with " + s.deps.nameOf(t.from) + " didn't happen: one of the cards changed hands first.");
      }
      s.log("card trades: " + id + (ok ? " done" : " failed"));
    });
  }).catch(function(err) {
    s.log("card trades: couldn't finish " + id + " (" + (err && err.message) + ")");
  }).then(function() { delete s.busy[id]; });
}

/** Declined: tell the one who offered. */
function declined(s, id, t) {
  if (!t || t.told) return null;
  return cardsOf(s, t).then(function(c) {
    s.room.notify(t.from, s.deps.nameOf(t.to) + " kept their " + nameOfCard(c[1]) + " card this time: your trade was declined.",
      { card: t.give, kind: "trade", name: s.deps.nameOf(t.from) });
    return mark(s, id, { told: true });
  });
}

/** Open offers over a week old expire, and the one who made each hears so. */
function expire(s) {
  var cutoff = s.deps.now() - EXPIRE;
  var old = Object.keys(s.open).filter(function(id) { return s.open[id] && s.open[id].at < cutoff; });
  return Promise.all(old.map(function(id) {
    var t = s.open[id];
    delete s.open[id];
    return mark(s, id, { state: "expired", told: true }).then(function() {
      s.room.notify(t.from, "Your trade offer to " + s.deps.nameOf(t.to) + " expired after a week without an answer.", { card: t.give, kind: "trade", name: s.deps.nameOf(t.from) });
    });
  }));
}

/** Someone got a card: they don't want it any more. */
function gotCard(s, cardId, uid) {
  if (!cardId || !uid) return null;
  var updates = {};
  updates["cardWants/" + cardId + "/" + uid] = null;
  updates["wishlist/" + uid + "/" + cardId] = null;
  return s.deps.db().ref().update(updates).catch(function() {});
}

module.exports = { createCardTrades: createCardTrades, nameOfCard: nameOfCard, EXPIRE: EXPIRE };
