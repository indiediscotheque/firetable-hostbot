// Deleting an account. A member asks on the site (their account, Delete
// account): it writes deleteRequests/<uid> and deletes the sign-in itself,
// which only their own browser can. This clears what the database holds:
//
//   goes:    their profile, playlists and queue, chat still showing, mentions,
//            notices, push devices, listening history, blocks, wish list,
//            grabs and trades
//   stays:   the plays, for the room's counts and charts, without a name
//            anywhere the site shows; the cards of their songs that others
//            own, as "A former DJ"'s. Cards they owned go back to the
//            unclaimed ones, to be found again. A ban stays.
//   kept:    their usernames in goneNames, which only the bot reads: so nobody
//            takes one and becomes them, and the play history (which knows DJs
//            by name) keeps it off the public pages (tools/history/gone-names.js)
//
// It runs WAIT after they asked (the site takes the request back when the
// sign-in couldn't be deleted), and again AGAIN later: another device of
// theirs can stay signed in for up to an hour. Then the request goes. What
// failed is tried again an hour later. users/<uid> is left as {publicName:
// false, deleted: when}: the rules let the bot write that, and clear what's
// only a member's to write, while there's a request and never without one.
"use strict";

var MIN = 60000;
var WAIT = 2 * MIN;
var AGAIN = 65 * MIN;
var RETRY = 60 * MIN;
var CHAT_LOOK = 50; // the chat keeps 20 (lib/prune.js)
var FORMER = "A former DJ";
var HELD = "-gone"; // nameClaim's value for a name nobody can take

// what sits under a member's uid, and goes whole
var WHOLE = ["typing", "mentions", "notices", "playlistPrefs", "listens", "listenWeeks", "grabCount", "grabs", "pushSubs",
  "queues", "playlists", "blocks", "sharedLists", "lastChat", "muted", "swapScans"];

/**
 * @param {Object} deps
 * @param {function(): Object} deps.db - firebase.database()
 * @param {function(): number} deps.now - the server's time
 * @param {function(): Object} deps.users - the members the bot follows
 * @param {function(string): string[]} deps.claimed - the lowercase names a uid holds (lib/name-claims.js)
 * @param {function(string): *} deps.leave - off the decks and the waitlist
 * @param {function(string): Promise<string[]>} deps.shallowKeys - a path's child keys
 * @param {function(Function, number): *} [deps.setTimeout]
 * @param {function(...*): void} [deps.log]
 */
function createGoodbye(deps) {
  var s = { deps: deps, log: deps.log || console.log, later: deps.setTimeout || setTimeout, timers: {}, gone: {}, names: {} };
  return {
    start: function() { follow(s); },
    /** Whether a name belonged to someone who deleted their account (any case). */
    isGone: function(name) { return typeof name === "string" && s.gone[name.toLowerCase()] === true; },
    /** Clear one member's data now; resolves how many parts failed. */
    clear: function(uid) { return clear(s, uid); }
  };
}

function follow(s) {
  var db = s.deps.db();
  var refused = function(err) { s.log("goodbye: deleting accounts waits for the latest firebase-rules.json:", err && err.message); };
  db.ref("goneNames").on("child_added", function(snap) { s.gone[snap.key] = true; }, function() { /* said below */ });
  db.ref("goneNames").on("child_removed", function(snap) { delete s.gone[snap.key]; });
  db.ref("deleteRequests").on("child_added", function(snap) { plan(s, snap.key, Number(snap.val()) || s.deps.now()); }, refused);
  db.ref("deleteRequests").on("child_removed", function(snap) {
    clearTimeout(s.timers[snap.key]); // taken back, or done
    delete s.timers[snap.key];
  });
}

/** The next time to clear someone's data. */
function plan(s, uid, at) {
  var since = s.deps.now() - at;
  var first = since < AGAIN;
  s.timers[uid] = s.later(function() { run(s, uid, at, !first); }, first ? Math.max(0, WAIT - since) : 0);
}

function run(s, uid, at, last) {
  if (!(uid in s.timers)) return; // taken back
  return clear(s, uid).then(function(failed) {
    if (!(uid in s.timers)) return;
    if (failed || !last) {
      var due = Math.max(failed ? RETRY : MIN, at + AGAIN - s.deps.now());
      s.timers[uid] = s.later(function() { run(s, uid, at, true); }, due);
      return;
    }
    return s.deps.db().ref("deleteRequests/" + uid).remove();
  }).catch(function(err) { s.log("goodbye: " + uid + ":", err && err.message); });
}

function clear(s, uid) {
  var me = (s.deps.users() || {})[uid] || {};
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid) || me.hostbot) return Promise.resolve(0);
  var names = s.deps.claimed(uid);
  if (typeof me.username === "string" && me.username && names.indexOf(me.username.toLowerCase()) === -1) names.push(me.username.toLowerCase());
  if (typeof me.username === "string" && me.username) s.names[uid] = me.username; // for the second time, when users/ has lost it
  try { s.deps.leave(uid); } catch (err) { s.log("goodbye: couldn't take " + uid + " off the decks:", err && err.message); }
  // the name first: whatever fails after this, it's off the public pages
  return forget(s, uid, names).then(function() {
    var steps = [whole, imports, wishes, trades, cardsOwned, cardsPlayed, recent, firsts, chat];
    return Promise.all(steps.map(function(step) {
      return step(s, uid).then(function() { return 0; }, function(err) {
        s.log("goodbye: " + step.name + " of " + uid + " (tried again in an hour):", err && err.message);
        return 1;
      });
    }));
  }).then(function(results) {
    var failed = results.reduce(function(a, b) { return a + b; }, 0);
    s.log("goodbye: cleared an account's data (" + uid + ")" + (failed ? ", " + failed + " parts left" : ""));
    return failed;
  }, function(err) {
    s.log("goodbye: couldn't clear " + uid + " (tried again in an hour):", err && err.message);
    return 1;
  });
}

/** The profile leaves a marker with no name; the names are held. */
function forget(s, uid, names) {
  var updates = {};
  updates["users/" + uid] = { publicName: false, deleted: s.deps.now() };
  names.forEach(function(name) {
    if (!/^[0-9a-z_]{1,22}$/.test(name)) return;
    s.gone[name] = true;
    updates["goneNames/" + name] = s.deps.now();
    updates["nameClaim/" + name] = HELD;
  });
  return s.deps.db().ref().update(updates);
}

/** Set many paths in one write (none: nothing is written). */
function write(s, updates) {
  return Object.keys(updates).length ? s.deps.db().ref().update(updates) : Promise.resolve();
}

function whole(s, uid) {
  return Promise.all(WHOLE.map(function(path) { return s.deps.db().ref(path + "/" + uid).remove(); }));
}

function imports(s, uid) {
  return s.deps.shallowKeys("importJobs/" + uid).then(function(jobs) {
    var updates = {};
    jobs.forEach(function(job) { updates["importJobs/" + uid + "/" + job] = null; });
    return write(s, updates);
  });
}

function wishes(s, uid) {
  return s.deps.shallowKeys("wishlist/" + uid).then(function(cards) {
    var updates = {};
    cards.forEach(function(card) {
      updates["wishlist/" + uid + "/" + card] = null;
      updates["cardWants/" + card + "/" + uid] = null;
    });
    return write(s, updates);
  });
}

/** Change each entry of `path` whose `field` is `value` (an index: only those are read). */
function each(s, path, field, value, change) {
  return s.deps.db().ref(path).orderByChild(field).equalTo(value).once("value").then(function(snap) {
    var updates = {};
    snap.forEach(function(item) { updates[path + "/" + item.key + change[0]] = change[1]; });
    return write(s, updates);
  });
}

function trades(s, uid) {
  return Promise.all(["from", "to"].map(function(side) { return each(s, "cardTrades", side, uid, ["", null]); }));
}

function cardsOwned(s, uid) { return each(s, "cards", "owner", uid, ["/owner", false]); }

function cardsPlayed(s, uid) { return each(s, "cards", "djid", uid, ["/djname", FORMER]); }

function recent(s, uid) {
  return Promise.all(["songHistory", "newMusic"].map(function(path) { return each(s, path, "djid", uid, ["/dj", FORMER]); }));
}

/** Who played an upload first and last (globalTracks keeps names, not uids). */
function firsts(s, uid) {
  var name = s.names[uid];
  if (!name) return Promise.resolve();
  return Promise.all(["first_play_dj", "last_play_dj"].map(function(field) {
    return each(s, "globalTracks", field, name, ["/" + field, null]);
  }));
}

function chat(s, uid) {
  var db = s.deps.db();
  return db.ref("chatFeed").limitToLast(CHAT_LOOK).once("value").then(function(snap) {
    var entries = [];
    snap.forEach(function(item) { entries.push({ key: item.key, chatID: (item.val() || {}).chatID }); });
    return Promise.all(entries.filter(function(e) { return e.chatID; }).map(function(e) {
      return db.ref("chatData/" + e.chatID + "/id").once("value").then(function(id) { return id.val() === uid ? e : null; });
    }));
  }).then(function(mine) {
    var updates = {};
    mine.filter(Boolean).forEach(function(e) {
      updates["chatFeed/" + e.key] = null;
      updates["chatData/" + e.chatID] = null;
    });
    return write(s, updates);
  });
}

module.exports = { createGoodbye: createGoodbye, FORMER: FORMER, HELD: HELD, WHOLE: WHOLE };
