// Usernames are unique whatever their case, through lowercase name claims
// (nameClaim/<lowercase name> = uid). This gives every existing username its
// lowercase claim; names claimed before, in their original case, keep working.
// If two older accounts differ only in case, the earlier member gets the claim
// and the log says so. Runs once the bot is ready and every 6 hours; it writes
// nothing once everyone has a claim.
//
// What it costs: the claims are followed with one listener, downloaded once
// at start and then only as they change, so the 6-hourly check reads nothing
// (it used to download every claim each time).
"use strict";

var EVERY_MS = 6 * 60 * 60 * 1000;

/**
 * @param {Object} deps
 * @param {function(): *} deps.db - firebase.database()
 * @param {function(): Object} deps.users - the members the bot follows
 * @param {function(...*): void} [deps.log]
 * @param {function(Function, number): *} [deps.setInterval]
 */
function createNameClaims(deps) {
  var log = deps.log || console.log;
  var claims = null; // lowercase name -> uid, as the listener has it
  var clashLogged = {};

  /** The claims each member's username still needs: {lowercase name: uid}. */
  function missing() {
    var users = deps.users() || {};
    var pending = {};
    Object.keys(users).filter(function(uid) {
      return users[uid] && typeof users[uid].username === "string" && /^[0-9A-Za-z_]{1,22}$/.test(users[uid].username);
    }).sort(function(a, b) {
      return (users[a].joined || Infinity) - (users[b].joined || Infinity);
    }).forEach(function(uid) {
      var lower = users[uid].username.toLowerCase();
      var holder = pending[lower] || claims[lower];
      if (holder === uid) return;
      var holderName = holder && users[holder] && users[holder].username;
      if (typeof holderName === "string" && holderName.toLowerCase() === lower) {
        if (!clashLogged[lower]) {
          clashLogged[lower] = true;
          log("names: " + holderName + " and " + users[uid].username + " differ only in case; " + holderName + " holds the claim.");
        }
        return;
      }
      pending[lower] = uid;
    });
    return pending;
  }

  /** Claim what's missing (once the claims are loaded). */
  function check() {
    if (!claims) return Promise.resolve(0);
    var pending = missing();
    var names = Object.keys(pending);
    if (!names.length) return Promise.resolve(0);
    return Promise.all(names.map(function(lower) {
      return deps.db().ref("nameClaim/" + lower).set(pending[lower]).then(function() { return 1; }, function(err) {
        log("names: couldn't claim " + lower + ":", err.message);
        return 0;
      });
    })).then(function(done) {
      var n = done.reduce(function(a, b) { return a + b; }, 0);
      log("names: added " + n + " lowercase name claim(s).");
      return n;
    });
  }

  /** Follow the claims, check now and every 6 hours. Resolves when the first check is done. */
  function start() {
    var ref = deps.db().ref("nameClaim");
    var map = {};
    var put = function(snap) { map[snap.key] = snap.val(); };
    ref.on("child_added", put, function(err) {
      log("names: couldn't read the name claims (are the latest firebase-rules.json published?):", err && err.message);
    });
    ref.on("child_changed", put);
    ref.on("child_removed", function(snap) { delete map[snap.key]; });
    (deps.setInterval || setInterval)(check, EVERY_MS);
    // the same location: answered once the listener has everything
    return ref.once("value").then(function() { claims = map; return check(); }, function() { return 0; });
  }

  /** Every lowercase name a member holds, older ones included (lib/goodbye.js). */
  function heldBy(uid) {
    return Object.keys(claims || {}).filter(function(lower) { return claims[lower] === uid; });
  }

  return { start: start, check: check, heldBy: heldBy };
}

module.exports = { createNameClaims: createNameClaims };
