// Surprise cards: the bot prints a trading card, now and then, for a DJ who's
// back on the decks after a while. Rare, unannounced and never promised, so a
// card stays a little surprise rather than a wage (an expected reward
// undermines the fun of the thing; an unexpected one doesn't).
//
// - Who: a DJ whose previous song was at least AWAY ago (3 days), or who has
//   never DJ'd here (none in the last month on record).
// - When: the chance is highest on their first songs back and halves every
//   HALF_LIFE (45 minutes) after; WINDOW (4 hours) in, it's over until the next
//   time they're away. Each of their songs gets one draw, and a card that's
//   drawn prints at a random moment in the middle of the song (when people are
//   listening), not as it starts.
// - A DJ's first song ever, when they've never had a card: their rookie card
//   (lib/card-rules.js), certain rather than a draw, and not held to the
//   room's gap. The site draws it with the rookie marks (js/card-rookie.js).
// - Only while the DJ is green (on the site, tab open, not idle), and only
//   with someone to grab it: two or more members green. A DJ who's new, or
//   back after a month or more, gets theirs with nobody else around too.
// - The livelier the room, the more cards: the odds (and the fresh-track
//   cards' 1 in 15, freshDraw) are scaled by crowd(), the members green now
//   over CROWD (4), from half with 2 or fewer to double with 8 or more.
// - Caps, per DJ: 2 automatic cards in any 24 hours and 6 in any 30 days.
//   Fresh-track cards (1 in 15 songs new to the room, scaled by the crowd),
//   hot-streak, milestone and anniversary cards (lib/card-moments.js) count
//   toward both; a supermod's !printcard counts toward neither, and neither cap ever
//   stops a fresh-track card or !printcard. Room-wide, automatic cards (fresh,
//   surprise, lost: lib/lost-cards.js) are at least ROOM_GAP apart.
//
// Each DJ's record is cardDrops/djs/<uid> (only the bot reads it): their last
// song (last), when they came back (back), how long they'd been away before
// (gap, -1 for never), and their automatic cards of the last 30 days (cards:
// {<time>: "fresh"|"surprise"}). The first start reads the play log's last
// month once to fill in when everyone last DJ'd (cardDrops/seeded).
"use strict";

var MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;

var RULES = {
  away: 3 * DAY, // not DJ'd this long: "not recently"
  long: 30 * DAY, // this long (or never): may get one alone
  session: 3 * HOUR, // a pause between their songs this long starts a new visit
  lead: 15 * MIN, // the clock starts this long before their first song back, so it gets a real chance
  halfLife: 45 * MIN,
  window: 4 * HOUR,
  expect: { away: 0.6, long: 1.2 }, // cards a visit would bring, before caps and conditions
  perDay: 2,
  perMonth: 6,
  roomGap: 10 * MIN,
  minSong: 60, // seconds: shorter songs get no draw
  fresh: 1 / 15, // a song new to the room: a fresh-track card, with a normal crowd
  crowd: 4 // members green for normal odds
};
var KINDS = /^(fresh|surprise|hot|milestone|anniversary)$/; // automatic cards, counted toward the caps

/** On the site, the tab open and not idle (the site's green dot, js/people.js). */
function isGreen(u) {
  return !!(u && u.status === true && !u.hostbot && !(u.idle && u.idle.isIdle));
}

/** How many members are green. */
function greens(users) {
  var n = 0;
  Object.keys(users || {}).forEach(function(id) { if (isGreen(users[id])) n++; });
  return n;
}

/**
 * How lively the room is, as a factor on the odds: the members green over
 * `per`, never under half or over double.
 */
function crowd(users, per) {
  return Math.min(2, Math.max(0.5, greens(users) / (per || RULES.crowd)));
}

/**
 * The chance of a card for a song that covers [from, to] of a visit (ms since
 * the clock started): the share of the visit's expected cards that fall in it,
 * with a rate that halves every halfLife.
 * @param {number} expect - cards the whole visit would bring
 */
function chance(expect, from, to, rules) {
  rules = rules || RULES;
  var k = Math.LN2 / rules.halfLife;
  var share = Math.exp(-k * Math.max(0, from)) - Math.exp(-k * Math.max(0, to));
  return 1 - Math.exp(-expect * share);
}

/** How many automatic cards a DJ has had since `since`. */
function countSince(rec, since) {
  var n = 0;
  Object.keys((rec && rec.cards) || {}).forEach(function(at) { if (+at >= since) n++; });
  return n;
}

/**
 * Why a DJ can't have a surprise card now ("" when they can).
 * @param {Object} rec - their cardDrops record
 * @param {Object<string, Object>} users - users/
 * @param {string} uid
 * @param {number} now
 * @param {number} lastAuto - the room's last automatic card
 */
function blocker(rec, users, uid, now, lastAuto, rules, rookie) {
  rules = rules || RULES;
  if (!rec || !(rec.gap < 0 || rec.gap >= rules.away)) return "not away long enough";
  if (now - rec.back > rules.window) return "back too long ago";
  if (!isGreen(users[uid])) return "the DJ isn't green";
  if (greens(users) < 2 && !(rec.gap < 0 || rec.gap >= rules.long)) return "nobody else is green";
  if (countSince(rec, now - DAY) >= rules.perDay) return "2 today";
  if (countSince(rec, now - 30 * DAY) >= rules.perMonth) return "6 this month";
  if (!rookie && now - lastAuto < rules.roomGap) return "a card was just printed";
  return "";
}

/**
 * @param {Object} room - app.js's room: users, song, botid
 * @param {Object} deps
 * @param {function(): Object} deps.db
 * @param {function(): number} deps.now - the server's time
 * @param {function(Object=, Object=): Promise<any>} deps.print - lib/cards.js print(entry, {kind, say})
 * @param {function(): number} [deps.random]
 * @param {function(Function, number): any} [deps.setTimeout]
 * @param {function(any): void} [deps.clearTimeout]
 * @param {function(...*): void} [deps.log]
 * @param {boolean} [deps.enabled] - false: surprise cards are off (fresh-track cards still count)
 * @param {function(string): Promise<boolean>} [deps.isRookie] - whether a DJ has never had a card (lib/card-rules.js)
 * @param {Object} [deps.rules] - RULES, for tests
 */
function createCardDrops(room, deps) {
  var s = {
    room: room, deps: deps, rules: Object.assign({}, RULES, deps.rules),
    random: deps.random || Math.random, log: deps.log || console.log,
    later: deps.setTimeout || setTimeout, cancel: deps.clearTimeout || clearTimeout,
    djs: {}, loaded: false, seeded: false, lastAuto: 0, timer: null, refused: false
  };
  return {
    load: function() { return load(s); },
    started: function(songInfo) { return started(s, songInfo); },
    printed: function(card, kind) { return printed(s, card, kind); },
    /** The room's last automatic card (lib/lost-cards.js keeps to the same gap). */
    lastAuto: function() { return s.lastAuto; },
    /** An automatic card the room just saw that isn't anyone's (a lost card). */
    noteAuto: function(at) { s.lastAuto = Math.max(s.lastAuto, at); },
    record: function(uid) { return s.djs[uid] || null; },
    /** Change a DJ's record (lib/card-moments.js: plays, ms, anniv), and save it. */
    update: function(uid, part) {
      s.djs[uid] = Object.assign({}, s.djs[uid], part);
      save(s, uid, part);
    },
    /** Whether the records are read (and seeded): nothing's decided before. */
    ready: function() { return s.loaded && s.seeded; },
    /** A song new to the room just ended: whether it gets a fresh-track card (1 in 15, scaled by the crowd). */
    freshDraw: function() { return s.random() < s.rules.fresh * crowd(s.room.users, s.rules.crowd); },
    /** How many DJs other than `uid` (and the bot) have played in the last week (lib/card-rules.js). */
    othersActive: function(uid) {
      var since = s.deps.now() - 7 * DAY;
      return Object.keys(s.djs).filter(function(id) { return id !== uid && id !== s.room.botid && s.djs[id].last >= since; }).length;
    }
  };
}

function save(s, uid, part) {
  s.deps.db().ref("cardDrops/djs/" + uid).update(part).catch(function(err) {
    if (s.refused) return;
    s.refused = true; // once: the rules may not be published yet
    s.log("card drops: couldn't save (" + (err && err.message) + "); publish firebase-rules.json. Kept in memory until then.");
  });
}

/** Read the records, and fill in when everyone last DJ'd from the play log, once. */
function load(s) {
  var db = s.deps.db();
  return Promise.all([db.ref("cardDrops/djs").once("value"), db.ref("cardDrops/seeded").once("value")]).then(function(snaps) {
    var saved = snaps[0].val() || {};
    Object.keys(s.djs).forEach(function(uid) { saved[uid] = Object.assign({}, saved[uid], s.djs[uid]); }); // what changed meanwhile wins
    s.djs = saved;
    s.loaded = true;
    s.seeded = !!snaps[1].val();
    prune(s);
    if (!s.seeded) return seed(s);
  }).catch(function(err) {
    s.log("card drops: couldn't read cardDrops (" + (err && err.message) + "); no surprise cards until it can (publish firebase-rules.json)");
  });
}

/** When each DJ last played, from the last month of the play log (a one-time read). */
function seed(s) {
  var now = s.deps.now();
  var db = s.deps.db();
  return db.ref("playLog").orderByChild("w").startAt(now - 31 * DAY).once("value").then(function(snap) {
    var last = {};
    snap.forEach(function(c) {
      var p = c.val() || {};
      if (p.djid && typeof p.w === "number" && !(last[p.djid] >= p.w)) last[p.djid] = p.w;
    });
    var updates = { "cardDrops/seeded": now };
    Object.keys(last).forEach(function(uid) {
      if (s.djs[uid] && s.djs[uid].last >= last[uid]) return;
      // as if they'd been here all along: nobody counts as "just back" on day one
      s.djs[uid] = Object.assign({ gap: 0 }, s.djs[uid], { last: last[uid], back: last[uid] });
      updates["cardDrops/djs/" + uid + "/last"] = last[uid];
      updates["cardDrops/djs/" + uid + "/back"] = last[uid];
      updates["cardDrops/djs/" + uid + "/gap"] = s.djs[uid].gap;
    });
    s.seeded = true;
    s.log("card drops: read the last month of plays (" + Object.keys(last).length + " DJs)");
    return db.ref().update(updates);
  }).catch(function(err) {
    s.log("card drops: couldn't read the play log (" + (err && err.message) + "); trying at the next start");
  });
}

/** Forget automatic cards older than 30 days. */
function prune(s) {
  var cutoff = s.deps.now() - 31 * DAY;
  Object.keys(s.djs).forEach(function(uid) {
    var cards = s.djs[uid].cards || {};
    Object.keys(cards).forEach(function(at) { if (+at < cutoff) delete cards[at]; });
  });
}

/** A song began: note the DJ's visit, and maybe print them a card during it. */
function started(s, songInfo) {
  if (s.timer) s.cancel(s.timer);
  s.timer = null;
  var uid = songInfo && songInfo.djid;
  if (!uid || uid === s.room.botid || !s.loaded || !s.seeded) return null;
  var at = songInfo.started || s.deps.now();
  var rec = s.djs[uid] = Object.assign({}, s.djs[uid]);
  var prev = rec.last;
  if (!(prev > 0) || at - prev >= s.rules.session) {
    rec.back = at; // a new visit
    rec.gap = prev > 0 ? at - prev : -1;
  }
  rec.last = at;
  if (typeof rec.gap !== "number") rec.gap = 0;
  if (typeof rec.back !== "number") rec.back = at;
  save(s, uid, { last: rec.last, back: rec.back, gap: rec.gap });
  if (s.deps.enabled === false) return null;
  if (rec.gap < 0 && rec.back === at && s.deps.isRookie && songInfo.duration >= s.rules.minSong) {
    // their first song ever: a rookie card if they've never had one, else the usual draw
    return s.deps.isRookie(uid).then(function(rookie) {
      if (s.room.song !== songInfo) return null; // skipped meanwhile
      return rookie ? schedule(s, uid, at, songInfo.duration, true) : draw(s, uid, rec, prev, at, songInfo);
    });
  }
  return draw(s, uid, rec, prev, at, songInfo);
}

/** This song's draw; when it wins, a moment in the middle of the song to print. */
function draw(s, uid, rec, prev, at, songInfo) {
  var r = s.rules;
  if (!(rec.gap < 0 || rec.gap >= r.away) || !(songInfo.duration >= r.minSong)) return null;
  var t0 = rec.back - r.lead;
  var from = rec.back === at ? 0 : Math.max(0, prev - t0);
  var expect = (rec.gap < 0 || rec.gap >= r.long ? r.expect.long : r.expect.away) * crowd(s.room.users, r.crowd);
  var p = chance(expect, from, at - t0, r);
  if (s.random() >= p) return null;
  return schedule(s, uid, at, songInfo.duration, false);
}

/** Print at a random moment in the middle of the song (`secs` long); resolves the wait. */
function schedule(s, uid, at, secs, rookie) {
  var delay = Math.min(Math.max(20, secs * (0.25 + 0.45 * s.random())), secs - 20) * 1000;
  s.timer = s.later(function() { s.timer = null; surprise(s, uid, at, rookie); }, delay);
  return delay;
}

/** The moment came: print it if the song's still on and everything still allows it. */
function surprise(s, uid, at, rookie) {
  var song = s.room.song;
  if (!song || song.djid !== uid || song.started !== at) return;
  var now = s.deps.now();
  var why = blocker(s.djs[uid], s.room.users || {}, uid, now, s.lastAuto, s.rules, rookie);
  if (why) return s.log("card drops: no surprise card for " + uid + " (" + why + ")");
  s.log("card drops: a surprise card for " + uid);
  var name = (s.room.users[uid] || {}).username;
  return s.deps.print(undefined, { kind: "surprise", say: rookie ? "Welcome to the decks, " + (name || "DJ") + "! Here's your rookie card." : greeting(s.djs[uid], name, s.rules) });
}

/** What the room hears with a surprise card. */
function greeting(rec, name, rules) {
  name = name || "DJ";
  if (rec.gap < 0) return "Welcome to the decks, " + name + "! A surprise trading card has been printed.";
  if (rec.gap >= rules.long) return "Welcome back, " + name + "! It's been a while, so a surprise trading card has been printed.";
  return "Good to have you back, " + name + "! A surprise trading card has been printed.";
}

/** A card was printed: automatic ones count toward the DJ's caps. */
function printed(s, card, kind) {
  if (!card || !card.djid || !KINDS.test(kind || "")) return;
  var at = s.deps.now();
  s.lastAuto = Math.max(s.lastAuto, at);
  var rec = s.djs[card.djid] = Object.assign({}, s.djs[card.djid]);
  rec.cards = Object.assign({}, rec.cards);
  while (rec.cards[at]) at++; // two in one millisecond keep both
  rec.cards[at] = kind;
  prune(s);
  var part = {};
  part["cards/" + at] = kind;
  save(s, card.djid, part);
}

module.exports = {
  createCardDrops: createCardDrops,
  isGreen: isGreen,
  greens: greens,
  crowd: crowd,
  greeting: greeting,
  chance: chance,
  blocker: blocker,
  RULES: RULES
};
