// Collecting: how many cards of each DJ have been printed (cardSets/<djid>:
// {name, printed}, public), so the site can show "3 of 12" and a complete
// set; and the Card of the Week (cardOfWeek, public): every Monday from 7pm
// (TZ), the card members want most (cardWants/) among everyone's featured
// cards (users/<uid>/featured), ties drawn at random, announced in chat with
// the card, and its owner hears it.
// The counts are read from every card once (when cardSets is empty), then
// kept up as cards print.
"use strict";

var WEEK_DAY = 1, WEEK_HOUR = 19; // Monday, 7pm
var CHECK = 15 * 60000;

/** The ISO week ("2026-W50") and its weekday (1 Monday … 7 Sunday) and hour, of a time in a time zone. */
function weekOf(at, tz) {
  var parts = {};
  new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" })
    .formatToParts(new Date(at)).forEach(function(p) { parts[p.type] = p.value; });
  var day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday) + 1;
  var d = new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day));
  d.setUTCDate(d.getUTCDate() + 4 - day); // the Thursday of its week names the week's year
  var year = d.getUTCFullYear();
  var week = Math.ceil(((d.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return { week: year + "-W" + (week < 10 ? "0" : "") + week, day: day, hour: +parts.hour };
}

/**
 * @param {Object} room - app.js's room: users, talk, notify
 * @param {Object} deps
 * @param {function(): Object} deps.db
 * @param {function(): number} deps.now
 * @param {string} [deps.tz]
 * @param {function(): number} [deps.random]
 * @param {function(...*): void} [deps.log]
 * @param {function(Function, number): any} [deps.setInterval]
 * @param {boolean} [deps.enabled] - false: no Card of the Week (the counts are kept)
 */
function createCardSets(room, deps) {
  var s = { room: room, deps: deps, log: deps.log || console.log, random: deps.random || Math.random, picking: false };
  return {
    start: function() { return start(s); },
    printed: function(card) { return printed(s, card); },
    /** Pick this week's card, if it's time and it hasn't been picked (the 15-minute check). */
    checkWeek: function() { return checkWeek(s); }
  };
}

function start(s) {
  var db = s.deps.db();
  (s.deps.setInterval || setInterval)(function() { checkWeek(s); }, CHECK);
  return db.ref("cardSets").limitToFirst(1).once("value").then(function(snap) {
    if (snap.val()) return;
    return db.ref("cards").once("value").then(function(all) {
      var sets = {};
      all.forEach(function(c) {
        var card = c.val() || {};
        if (!card.djid) return;
        var set = sets[card.djid] = sets[card.djid] || { name: card.djname || "", printed: 0 };
        set.printed++;
        if (card.djname) set.name = card.djname;
      });
      s.log("card sets: counted the cards of " + Object.keys(sets).length + " DJs");
      return db.ref("cardSets").set(sets);
    });
  }).catch(function(err) {
    s.log("card sets: couldn't count the cards (" + (err && err.message) + "); publish firebase-rules.json");
  });
}

/** A card was printed: one more in its DJ's set. */
function printed(s, card) {
  if (!card || !card.djid) return null;
  return s.deps.db().ref("cardSets/" + card.djid).transaction(function(set) {
    set = set || { name: "", printed: 0 };
    return { name: card.djname || set.name || "", printed: (set.printed || 0) + 1 };
  }).catch(function(err) {
    s.log("card sets: couldn't count a card (" + (err && err.message) + ")");
  });
}

/** Everyone's featured cards: [{card, owner}]. */
function featured(s) {
  var users = s.room.users || {}, out = [];
  Object.keys(users).forEach(function(uid) {
    var f = (users[uid] || {}).featured;
    if (!f || typeof f !== "object") return;
    Object.keys(f).forEach(function(slot) { if (typeof f[slot] === "string") out.push({ card: f[slot], owner: uid }); });
  });
  return out;
}

function checkWeek(s) {
  if (s.deps.enabled === false || s.picking) return Promise.resolve(null);
  var now = s.deps.now(), w = weekOf(now, s.deps.tz);
  if (w.day < WEEK_DAY || (w.day === WEEK_DAY && w.hour < WEEK_HOUR)) return Promise.resolve(null);
  s.picking = true;
  var db = s.deps.db();
  return db.ref("cardOfWeek/week").once("value").then(function(snap) {
    if (snap.val() === w.week) return null;
    return pick(s).then(function(best) {
      if (!best) return s.log("card of the week: no featured cards to pick from");
      var owner = (s.room.users || {})[best.owner] || {};
      var entry = { card: best.card, owner: best.owner, ownerName: owner.username || "", wants: best.wants, at: now, week: w.week };
      return db.ref("cardOfWeek").set(entry).then(function() {
        var wanted = best.wants ? ", wanted by " + best.wants + " member" + (best.wants === 1 ? "" : "s") : "";
        s.room.talk(":star: Card of the Week: " + (owner.username || "a member") + "'s " + best.name + " card" + wanted + "!", best.card);
        s.room.notify(best.owner, ":star: Your " + best.name + " card is the Card of the Week!", { card: best.card, kind: "card-week", name: owner.username || "" });
        return entry;
      });
    });
  }).catch(function(err) {
    s.log("card of the week: couldn't pick (" + (err && err.message) + ")");
  }).then(function(v) { s.picking = false; return v; });
}

/** The featured card most wanted (still its owner's), ties at random; null when there are none. */
function pick(s) {
  var db = s.deps.db();
  return Promise.all(featured(s).map(function(f) {
    return Promise.all([db.ref("cards/" + f.card).once("value"), db.ref("cardWants/" + f.card).once("value")]).then(function(snaps) {
      var card = snaps[0].val();
      if (!card || card.owner !== f.owner) return null;
      return { card: f.card, owner: f.owner, wants: Object.keys(snaps[1].val() || {}).length, name: (card.artist ? card.artist + " – " : "") + (card.title || "") };
    });
  })).then(function(all) {
    var best = null, ties = 0;
    all.forEach(function(c) {
      if (!c) return;
      if (!best || c.wants > best.wants) { best = c; ties = 1; } else if (c.wants === best.wants && s.random() < 1 / ++ties) best = c;
    });
    return best;
  });
}

module.exports = { createCardSets: createCardSets, weekOf: weekOf };
