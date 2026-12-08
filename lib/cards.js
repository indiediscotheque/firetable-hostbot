// Trading cards: the bot prints one now and then for a song new to the room
// (1 in 15), as a surprise for a DJ who's back after a while
// (lib/card-drops.js), or when someone asks (!printcard,
// lib/commands/cards.js); a lost one turns up now and then (lib/lost-cards.js), and
// the first to !grab it gets it (cards/<id>/owner). Each card has a number
// (cardCount, counted in a transaction so two printed at once never share
// one), a 1–9 rating, a temperature (mostly 110–130, now and then up to 420),
// the song's colours, and the DJ's avatar as the room drew them that day.
// A supermod can mark the cards printed for a while as special (cardSpecial).
"use strict";

var avatars = require("./avatars");

/**
 * A card's rating (1–9) and temperature: 75% between 110 and 129, 20% between
 * 131 and 229, 5% between 231 and 419.
 * @param {function(): number} [random] - Math.random
 * @returns {{num: number, temp: number}}
 */
function cardStats(random) {
  random = random || Math.random;
  var num = Math.floor(random() * 9) + 1;
  var weight = Math.floor(random() * 100) + 1;
  var range = weight <= 75 ? [110, 130] : weight <= 95 ? [131, 230] : [231, 420];
  return { num: num, temp: Math.floor(random() * (range[1] - range[0])) + range[0] };
}

/**
 * What a card stamps so it always shows the DJ as the room drew them when it
 * was printed (lib/avatars.js avatarFor): the style (avs: October's monsters,
 * else the room's; with Bouletmaton, the default, "bouletmaton" with their
 * own (bm) when it's on, else robots), and
 * the Robohash set (set, which older copies of the site read; robots for any
 * other style).
 * @param {Object} user - users/<uid>
 * @param {string} roomStyle - the room's avatar style
 * @param {string|null} forced - the season's style, when it's forced
 */
function cardAvatar(user, roomStyle, forced) {
  var a = avatars.avatarFor(user || {}, roomStyle, forced);
  var out = { avs: a.style, set: a.style.indexOf("robohash:") === 0 ? a.style.slice(9) : "set1" };
  if (a.bm) out.bm = a.bm;
  return out;
}

/** The card for the song playing now, as startSong saves a play. */
function entryForSong(room, colors) {
  var song = room.song, theDJ = room.theDJ, theme = room.theme;
  return {
    artist: song.artist,
    title: song.title,
    dj: song.djname || (theDJ && theDJ.name),
    djid: song.djid || (theDJ && theDJ.id),
    type: song.type,
    duration: song.duration,
    url: song.url,
    cid: song.cid,
    colors: { color: colors.color, txt: colors.txt },
    when: song.started,
    postedDate: song.postedDate,
    img: song.image,
    theme: typeof theme === "string" && theme ? theme.slice(0, 80) : null
  };
}

var GRAB_WAIT = 60000; // a DJ's own new card is the room's for this long (their rookie card excepted)
var FOIL = 0.02; // the share of cards printed as foil

/**
 * A new card of `entry`, as it's saved in cards/.
 * @param {Object} entry - a play (entryForSong)
 * @param {{num: number, date: number, special: any, auto: (string|null), rookie: boolean, stamp?: Object}} o - its number,
 *   when, the special mark, why it printed itself, whether it's the DJ's first (the site draws it as a rookie card), and
 *   what its kind adds (fires, milestone, anniv)
 * @param {Object} user - the DJ's users/ record
 * @param {Object} deps - createCards' deps (random, avatarStyle)
 */
function newCard(entry, o, user, deps) {
  var stats = cardStats(deps.random);
  var style = deps.avatarStyle();
  var card = Object.assign({
    djname: entry.dj, djid: entry.djid, cid: entry.cid, num: stats.num, temp: stats.temp, colors: entry.colors,
    cardnum: o.num, title: entry.title, artist: entry.artist, image: entry.img, date: o.date,
    special: o.special, owner: false, auto: o.auto, rookie: o.rookie || null,
    foil: (deps.random || Math.random)() >= 1 - FOIL ? true : null // a rare shiny parallel
  }, o.stamp || {}, cardAvatar(user, style.room, style.forced));
  return JSON.parse(JSON.stringify(card)); // Firebase refuses undefined fields
}

/** "Phoenix – 1901", for what's said about a card. */
function cardName(card) {
  return (card.artist ? card.artist + " – " : "") + (card.title || "that song");
}

// !grab (typed, or the site's GRAB button, which sends "!grab <card id>"): the
// first one gets the card and the room sees it in chat (#245); the DJ on it
// hears who has it. A button for a card that's gone (grabbed, or a newer one
// printed) gets a quiet "too late" that also greys that button out. A DJ's own
// new card is the room's for its first minute: they can't grab it before then,
// except their rookie card. `st` is createCards' state: {room, deps, log, up}.
function give(st, id, name, wanted) {
  var room = st.room, up = st.up;
  if (!up.id || (wanted && wanted != up.id)) {
    if (wanted) room.notify(id, "Too late, that card's gone. Watch the chat for the next one!", { card: wanted, kind: "grab-missed", name: name });
    return;
  }
  var wait = up.card.djid === id && !up.card.rookie ? GRAB_WAIT - (Date.now() - up.at) : 0;
  if (wait > 0) {
    room.notify(id, "That's your own card: give the room a minute. You can grab it in " + Math.ceil(wait / 1000) + " seconds if nobody else does.",
      { card: up.id, kind: "grab-wait", name: name });
    return;
  }
  var cardid = up.id, card = up.card;
  st.up = { id: null, at: 0, card: {} };
  return st.deps.db().ref("cards/" + cardid + "/owner").set(id).then(function() {
    room.talk(name + " grabbed the card!", cardid);
    if (card.djid && card.djid !== id) {
      room.notify(card.djid, name + " grabbed your card of " + cardName(card) + "!", { card: cardid, kind: "card-grabbed", name: card.djname || "" });
    }
    if (st.deps.gotCard) st.deps.gotCard(cardid, id);
  }, function(err) {
    st.log("couldn't give a card:", err.message);
  });
}

/** Print it: a number (in a transaction, so two printed at once never share one), then the card, then the room hears. */
function printNow(st, entry, opts, rookie) {
  var deps = st.deps, room = st.room;
  var now = Date.now();
  return deps.db().ref("cardCount").transaction(function(count) {
    return (count || 0) + 1;
  }).then(function(result) {
    if (!result.committed) return;
    var card = newCard(entry, { num: result.snapshot.val(), date: now, special: st.special, auto: opts.kind || null, rookie: rookie, stamp: opts.stamp },
      (room.users || {})[entry.djid], deps);
    var ref = deps.db().ref("cards").push(card, function(err) {
      if (err) return st.log("couldn't print a card:", err.message);
      st.up = { id: ref.key, at: Date.now(), card: card };
      if (deps.rules) deps.rules.printed(card);
      var said = opts.say || (rookie ? "A new trading card has been printed: " + (entry.dj || "the DJ") + "'s rookie card!" : "A new trading card has been printed!");
      if (card.foil) said += " It's a foil!";
      room.talk(said, null, { grab: ref.key, plain: said + " Type !grab to grab it for yourself!" });
      if (deps.printed) deps.printed(card, opts.kind || "", ref.key);
    });
  }).catch(function(err) {
    st.log("couldn't print a card:", err && err.message);
  });
}

/**
 * @param {Object} room - app.js's room (lib/commands.js): song, theDJ, theme,
 *   users, talk, notify
 * @param {Object} deps
 * @param {function(): Object} deps.db - the database
 * @param {function(): {color: string, txt: string}} deps.colors - the playing song's colours
 * @param {function(): {room: string, forced: (string|null)}} deps.avatarStyle - the room's avatar
 *   style today, and the season's when it's forced
 * @param {function(): number} [deps.random]
 * @param {function(...*): void} [deps.log]
 * @param {function(Object, string, string): void} [deps.printed] - a card was printed: (card, kind, id)
 * @param {function(string, string): void} [deps.gotCard] - someone got a card: (card id, uid)
 * @param {Object} [deps.rules] - lib/card-rules.js: check(entry, auto), isRookie(djid), printed(card)
 */
function createCards(room, deps) {
  // up: the card the next !grab gets, when it went up, and the card itself
  var st = { room: room, deps: deps, log: deps.log || console.log, special: false, up: { id: null, at: 0, card: {} } };

  /**
   * Print a card: for this entry (a play, as startSong saves it), or the song playing now.
   * @param {Object} [entry]
   * @param {{kind?: string, say?: string, stamp?: Object}} [opts] - kind: why it printed by itself
   *   ("fresh", "surprise", "hot", "milestone", "anniversary"; stamped on the card as `auto`), none for
   *   !printcard; say: what the room hears instead of "A new trading card has been printed!"; stamp: what
   *   the kind adds to the card (fires, milestone, anniv)
   */
  function print(entry, opts) {
    opts = opts || {};
    if (!entry) {
      if (!room.song || !room.song.cid) return room.talk("Nothing's playing, so there's no card to print.");
      entry = entryForSong(room, deps.colors());
    }
    var rules = deps.rules;
    var allowed = rules ? rules.check(entry, !!opts.kind) : Promise.resolve("");
    return allowed.then(function(why) {
      if (!why) return (rules ? rules.isRookie(entry.djid) : Promise.resolve(false)).then(function(rookie) { return printNow(st, entry, opts, rookie); });
      if (opts.kind) return st.log("cards: no " + opts.kind + " card (" + why + ")");
      return room.talk("I can't print that card: " + why + ".");
    });
  }

  /** Follow cardSpecial (a supermod's mark for the cards printed now). */
  function start() {
    deps.db().ref("cardSpecial").on("value", function(snap) {
      st.special = snap.val() || false;
    });
  }

  /** Show an unclaimed card again (lib/lost-cards.js): it's up for the next !grab. */
  function offer(id, card) {
    st.up = { id: id, at: Date.now(), card: card || {} };
    var said = "A lost trading card turned up!";
    return room.talk(said, id, { grab: id, plain: said + " Type !grab to grab it for yourself!" });
  }

  return {
    print: print,
    give: function(id, name, wanted) { return give(st, id, name, wanted); },
    start: start,
    offer: offer,
    /** The card the next !grab gets (null: none). */
    forGrabs: function() { return st.up.id; },
    /** When the card up for grabs went up (0: none yet). */
    upAt: function() { return st.up.id ? st.up.at : 0; }
  };
}

module.exports = { createCards: createCards, cardStats: cardStats, cardAvatar: cardAvatar, GRAB_WAIT: GRAB_WAIT };
