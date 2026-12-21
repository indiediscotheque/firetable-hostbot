// The names of members who deleted their account (goneNames, written by the
// bot: lib/goodbye.js). The play history knows DJs by name, so what it
// publishes leaves these out; their plays still count.
"use strict";

/**
 * @param {{get: function(string): Promise<Object>}|null} c - the room's database (null: nothing's read)
 * @returns {Promise<Set<string>>} the names, lowercase
 */
function read(c) {
  if (!c) return Promise.resolve(new Set());
  return c.get("goneNames").then(function(names) { return new Set(Object.keys(names || {})); }, function(err) {
    // rules from before deleting accounts: nobody could have. Anything else stops the run, rather than publishing a name
    if (err && err.denied) return new Set();
    throw err;
  });
}

/** Whether a DJ, or any of their aliases ("A | B"), is one of them. */
function has(gone, name, aliases) {
  return !!(gone && gone.size) && [name].concat(String(aliases || "").split(" | ")).some(function(n) { return gone.has(String(n || "").toLowerCase()); });
}

module.exports = { read: read, has: has };
