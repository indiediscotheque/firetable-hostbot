// discover/lib/hashes: each of Discover's library pages' fingerprint, written
// with the pages (library.js publishLibrary), before them.
//
//   discover/lib/hashes/<page>          "genres", "djs", "years"...: its hash
//   discover/lib/hashes/<coll>/<one>    "artist/<slug>", "genre/<slug>"...
//
// What it saves: the site's deploy keeps a copy of the library's pages
// between runs (firetable-user tools/lib-cache.mjs). When a publish builds a
// new library, the deploy reads these fingerprints (one small read) and then
// only the pages whose fingerprint changed, instead of all 6,000 or so of
// them again (about 15 MB, billed). Not for meta (it changes every build) or
// the song search's songs/ (meta's songsHash covers those). A page written in
// parts gets no fingerprint, so the deploy reads it.
"use strict";
var crypto = require("crypto");

var PREFIX = "discover/lib/";

/**
 * The fingerprints of the pages a library build writes.
 * @param {Object<string, *>} updates - the build's writes ("discover/lib/..." -> page, or null when it goes)
 * @returns {Object<string, string|Object<string, string>>}
 */
function hashes(updates) {
  var out = /** @type {Object<string, any>} */ ({});
  var parts = new Set(); // pages written in parts
  Object.keys(updates).forEach(function(p) {
    if (p.indexOf(PREFIX) !== 0) return;
    var bits = p.slice(PREFIX.length).split("/");
    if (bits[0] === "meta" || bits[0] === "hashes" || bits[0] === "songs") return;
    // genres, djs... are pages; artist/<slug>, genre/<slug>... are pages of a collection
    var page = bits.length === 1 || !isCollection(bits[0]) ? bits.slice(0, 1) : bits.slice(0, 2);
    if (bits.length > page.length) { parts.add(page.join("/")); return; }
    var v = updates[p];
    if (v == null) return;
    var h = crypto.createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 12);
    if (page.length === 1) out[page[0]] = h;
    else (out[page[0]] = out[page[0]] && typeof out[page[0]] === "object" ? out[page[0]] : {})[page[1]] = h;
  });
  parts.forEach(function(pg) {
    var b = pg.split("/");
    if (b.length === 1) delete out[b[0]];
    else if (out[b[0]] && typeof out[b[0]] === "object") delete out[b[0]][b[1]];
  });
  return out;
}

/** The library's collections, a page each one (as firebase-rules.json's discover/lib reads them). */
function isCollection(name) {
  return ["artist", "genre", "genreYear", "dj", "onThisDay", "year"].indexOf(name) !== -1;
}

module.exports = { hashes: hashes };
