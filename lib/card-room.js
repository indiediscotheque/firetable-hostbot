// The trading cards, put together: every part that prints, puts up, trades and
// collects them, wired to each other, with the few hooks app.js calls.
// - lib/card-rules.js     what every card must pass, and who's a rookie
// - lib/cards.js          printing, !grab (and the DJ's minute), lost cards' offer
// - lib/card-drops.js     surprise cards, every DJ's caps, the crowd factor
// - lib/card-moments.js   hot-streak, milestone, anniversary and first-play cards
// - lib/lost-cards.js     unclaimed cards turning up again
// - lib/card-trades.js    trades and wish lists
// - lib/card-sets.js      each DJ's set count, and the Card of the Week
// - lib/rookie-share.js   rookie cards to social media, for those who ask
// CARD_DROPS=false turns off everything that prints or picks by itself
// (surprise, lost, hot-streak, milestone, anniversary, Card of the Week);
// fresh-track cards, !printcard, trades and wish lists stay.
"use strict";

/**
 * @param {Object} room - app.js's room
 * @param {Object} deps
 * @param {function(): Object} deps.db
 * @param {function(): number} deps.now - the server's time
 * @param {function(): {color: string, txt: string}} deps.colors
 * @param {function(): {room: string, forced: (string|null)}} deps.avatarStyle
 * @param {function(): string} deps.botid
 * @param {Object<string, string|undefined>} deps.env
 */
function createCardRoom(room, deps) {
  var auto = deps.env.CARD_DROPS !== "false";
  var tz = deps.env.TZ;
  var base = { db: deps.db, now: deps.now };
  var with_ = function(extra) { return Object.assign({}, base, extra); };
  var nameOf = function(uid) { return ((room.users || {})[uid] || {}).username || "someone"; };
  var drops, sets, share, trades;
  var rules = require("./card-rules").createCardRules(with_({
    botid: deps.botid, nameOf: nameOf, others: function(uid) { return drops.othersActive(uid); }
  }));
  var cards = require("./cards").createCards(room, {
    db: deps.db, colors: deps.colors, avatarStyle: deps.avatarStyle, rules: rules,
    // automatic cards count toward a DJ's caps; every card adds to its DJ's set; a rookie card may go to social media
    printed: function(card, kind, id) { drops.printed(card, kind); sets.printed(card); share.printed(card, id); },
    gotCard: function(id, uid) { trades.gotCard(id, uid); }
  });
  drops = require("./card-drops").createCardDrops(room, with_({ print: cards.print, enabled: auto, isRookie: rules.isRookie }));
  var lost = require("./lost-cards").createLostCards(room, with_({ cards: cards, drops: drops, enabled: auto }));
  var moments = require("./card-moments").createCardMoments(room, with_({ drops: drops, print: cards.print, tz: tz, enabled: auto }));
  trades = require("./card-trades").createCardTrades(room, with_({ nameOf: nameOf }));
  sets = require("./card-sets").createCardSets(room, with_({ tz: tz, enabled: auto }));
  share = require("./rookie-share").createRookieShare(room, base);
  return {
    cards: cards,
    /** Once signed in and the room's loaded: read the records, then start everything that runs by itself. */
    load: function() {
      return drops.load().then(function() { return Promise.all([moments.load(), lost.start(), trades.start(), sets.start()]); });
    },
    /** A song began. */
    started: function(songInfo) { drops.started(songInfo); moments.started(songInfo); },
    /** A song ended (as Recent saves it), with its fires, and whether it was new to the room. */
    ended: function(entry, fires, isNew) { return moments.ended(entry, fires, isNew); },
    /** A member's profile changed (sharing their rookie card turned on or off). */
    userChanged: function(uid, before, after) { return share.userChanged(uid, before, after); },
    /** Someone got a card some other way (a gift). */
    gotCard: function(id, uid) { return trades.gotCard(id, uid); }
  };
}

module.exports = { createCardRoom: createCardRoom };
