// What every new trading card must pass, so the cards stay varied and nobody's
// card case fills up with the same few DJs (lib/cards.js asks before printing):
// - never the same card twice: the same song by the same DJ is printed once;
// - never a third card of the same DJ in a row (whatever printed them);
// - the bot's own songs (when it DJs): at most BOT_MONTH cards in any 30 days;
// - automatic cards only (fresh-track and surprise): not for a DJ already on a
//   quarter or more of the last RECENT cards while other DJs have been playing
//   this week, so others get their turn.
// A DJ's first card ever is their rookie card (isRookie: lib/cards.js stamps
// it, and lib/card-drops.js makes sure one prints on their first song).
// A supermod's !printcard is held to the first three, and told which one it broke;
// an automatic card that breaks any is quietly skipped (the log says why).
"use strict";

var RECENT = 40;
var SHARE = 0.25;
var IN_A_ROW = 2;
var BOT_MONTH = 2;
var MONTH = 30 * 86400000;
var PUSH_CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";

/** The first push key made at `ms` (push keys start with their time), to read cards from then on. */
function keyAt(ms) {
  var out = "";
  for (var i = 0; i < 8; i++) {
    out = PUSH_CHARS.charAt(ms % 64) + out;
    ms = Math.floor(ms / 64);
  }
  return out;
}

/** A DJ's name, for what's said. */
function djName(deps, entry) {
  return (deps.nameOf && entry.djid && deps.nameOf(entry.djid)) || entry.dj || "that DJ";
}

/** The reason a card of the song played by the DJ was already printed, or "": the recent cards, else a lookup by song. */
function printedBefore(deps, recent, entry, log) {
  var said = djName(deps, entry) + "'s card of " + (entry.artist ? entry.artist + " – " : "") + (entry.title || "that song") + " was already printed";
  var seen = recent.filter(function(c) { return c.cid == entry.cid && c.djid == entry.djid; })[0];
  if (seen) return Promise.resolve(said + (seen.num ? " (#" + seen.num + ")" : ""));
  return deps.db().ref("cards").orderByChild("cid").equalTo(entry.cid).once("value").then(function(snap) {
    var num = null;
    snap.forEach(function(c) {
      var card = c.val() || {};
      if (card.djid == entry.djid && num === null) num = card.cardnum || 0;
    });
    return num === null ? "" : said + (num ? " (#" + num + ")" : "");
  }, function(err) {
    log("card rules: couldn't look for an earlier copy (" + (err && err.message) + ")");
    return "";
  });
}

/**
 * Whether a DJ has never had a card: the recent cards, else a lookup by DJ
 * (the cards/djid index). Unsure (a lookup that fails) is "no".
 * @param {Object<string, boolean>} known - DJs found to have one already
 */
function firstCard(deps, recent, known, djid, log) {
  if (!djid || known[djid] || (deps.botid && djid === deps.botid())) return Promise.resolve(false);
  if (recent.some(function(c) { return c.djid == djid; })) {
    known[djid] = true;
    return Promise.resolve(false);
  }
  return deps.db().ref("cards").orderByChild("djid").equalTo(djid).limitToFirst(1).once("value").then(function(snap) {
    var any = false;
    snap.forEach(function() { any = true; });
    if (any) known[djid] = true;
    return !any;
  }, function(err) {
    log("card rules: couldn't look for a DJ's earlier cards (" + (err && err.message) + ")");
    return false;
  });
}

/**
 * @param {Object} deps
 * @param {function(): Object} deps.db
 * @param {function(string): number} [deps.others] - how many other DJs have played this week
 * @param {function(string): string} [deps.nameOf] - a DJ's name
 * @param {function(): string} [deps.botid] - the bot's uid
 * @param {function(): number} [deps.now]
 * @param {function(...*): void} [deps.log]
 */
function createCardRules(deps) {
  var log = deps.log || console.log;
  var now = deps.now || Date.now;
  var recent = []; // the last RECENT cards printed, oldest first: {djid, cid, num}
  var botCards = []; // when the bot's own cards of the last 30 days were printed
  /** @type {Object<string, boolean>} */
  var carded = {}; // DJs known to have a card (no rookie card for them)
  var loaded = null;

  /** Read the last cards printed, and the bot's of the last 30 days (once; later ones are noted as they print). */
  function load() {
    if (!loaded) {
      var cards = deps.db().ref("cards");
      loaded = Promise.all([
        cards.limitToLast(RECENT).once("value"),
        cards.orderByKey().startAt(keyAt(now() - MONTH)).once("value")
      ]).then(function(snaps) {
        var got = [];
        snaps[0].forEach(function(c) { got.push(brief(c.val())); });
        recent = got.concat(recent).slice(-RECENT);
        var bot = deps.botid && deps.botid();
        snaps[1].forEach(function(c) {
          var card = c.val() || {};
          if (bot && card.djid === bot) botCards.push(card.date || now());
        });
      }).catch(function(err) {
        log("card rules: couldn't read the latest cards (" + (err && err.message) + ")");
      });
    }
    return loaded;
  }

  function brief(card) {
    return { djid: (card && card.djid) || null, cid: (card && card.cid) || null, num: (card && card.cardnum) || 0 };
  }

  /** Whether the bot's own songs have had their cards this month. */
  function botFull(entry) {
    if (!deps.botid || !entry.djid || entry.djid !== deps.botid()) return "";
    var since = now() - MONTH;
    botCards = botCards.filter(function(at) { return at >= since; });
    if (botCards.length < BOT_MONTH) return "";
    return "the bot's own songs get at most " + BOT_MONTH + " cards a month, and it's had " + botCards.length;
  }

  /** What a third card in a row, or (automatic) a crowded DJ, would break; "" when fine. */
  function variety(entry, auto) {
    var last = recent.slice(-IN_A_ROW);
    if (last.length === IN_A_ROW && last.every(function(c) { return c.djid == entry.djid; })) {
      return "the last " + IN_A_ROW + " cards were both " + djName(deps, entry) + "'s";
    }
    if (!auto) return "";
    var mine = recent.filter(function(c) { return c.djid == entry.djid; }).length;
    if (recent.length >= 8 && mine >= SHARE * recent.length && deps.others && deps.others(entry.djid) > 0) {
      return djName(deps, entry) + " is on " + mine + " of the last " + recent.length + " cards";
    }
    return "";
  }

  return {
    load: load,
    /**
     * Why this card can't be printed ("" when it can).
     * @param {Object} entry - {djid, dj, cid, artist, title}
     * @param {boolean} auto - printed by itself (fresh-track or surprise)
     * @returns {Promise<string>}
     */
    check: function(entry, auto) {
      if (!entry || !entry.cid) return Promise.resolve("");
      return load().then(function() {
        return botFull(entry) || variety(entry, auto) || printedBefore(deps, recent, entry, log);
      });
    },
    /** Whether this DJ's next card is their first (a rookie card). */
    isRookie: function(djid) {
      return load().then(function() { return firstCard(deps, recent, carded, djid, log); });
    },
    /** A card was printed. */
    printed: function(card) {
      recent.push(brief(card));
      if (card && card.djid) carded[card.djid] = true;
      if (deps.botid && card && card.djid === deps.botid()) botCards.push(now());
      if (recent.length > RECENT) recent.shift();
    }
  };
}

module.exports = { createCardRules: createCardRules, keyAt: keyAt, RECENT: RECENT, SHARE: SHARE, BOT_MONTH: BOT_MONTH };
