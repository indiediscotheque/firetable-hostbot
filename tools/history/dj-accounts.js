// Which account each DJ in the play history is, and who isn't named on public
// pages: members who turned their name off (users/<uid>/publicName = false)
// or deleted their account (gone-names.js).
"use strict";
var goneNames = require("./gone-names");

/**
 * @param {Array<{name: string, aliases: string}>} djs - the history's DJs, each with every name they've had
 * @param {Object<string, {username, publicName}>} users - the room's users (users/)
 * @param {Set<string>} [gone] - names of members who deleted their account
 * @returns {{uidOf: Map<string, string>, hidden: function(string): boolean}}
 */
function djAccounts(djs, users, gone) {
  var uidByName = new Map();
  Object.keys(users).forEach(function(uid) {
    var u = users[uid];
    if (u && typeof u.username === "string" && u.username) uidByName.set(u.username.toLowerCase(), uid);
  });
  var uidOf = new Map();
  var left = new Set();
  // DJ names as the history shows them, and every alias, point at an account
  djs.forEach(function(d) {
    if (goneNames.has(gone, d.name, d.aliases)) left.add(d.name);
    var uid = uidByName.get(String(d.name).toLowerCase());
    if (!uid) String(d.aliases || "").split(" | ").some(function(a) { uid = uidByName.get(String(a).toLowerCase()); return !!uid; });
    if (uid) uidOf.set(d.name, uid);
  });
  return {
    uidOf: uidOf,
    hidden: function(name) {
      var u = users[uidOf.get(name) || ""];
      return left.has(name) || !!(u && u.publicName === false);
    }
  };
}

module.exports = { djAccounts: djAccounts };
