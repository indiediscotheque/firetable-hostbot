// A tag fix on the copy that plays (December 22, 2026). Discover's rows link
// to one upload, but what it plays, and what a member sends to the room from
// it, is the best copy of the song (discover/play, lib/discover-play.js). A
// fix that only reached the row's upload never showed live: the room played
// the copy, under the tags the copy was saved with.
//
// So a fix goes on that copy too, when the copy's saved tags name the same
// recording (lib/retag.js sameRecording). One saved as another song or
// version is left alone: the fix may say the row's upload was never this
// song. (The site's Discover editor fixes both itself, js/discover-retag.js:
// there the mod is naming what they hear, which is the copy.)
//
// What it costs: two small reads a fix (its link, the copy's tags).
"use strict";
var tags = require("./tags");
var sameRecording = require("./retag").sameRecording;

var UPLOAD = /^[12][A-Za-z0-9_-]{1,64}$/;

/**
 * The copy Discover plays for an upload, when its saved tags still need this fix.
 * @param {function(string): Promise<any>} read - a database path's value
 * @param {string} key - the fixed upload ("1<cid>")
 * @param {string} artist - the fix
 * @param {string} title
 * @param {function(string): boolean} [skip] - a copy to leave alone, by its key
 * @returns {Promise<{k: string, fa: string, ft: string}|null>} the copy and the tags it has now
 */
function staleCopy(read, key, artist, title, skip) {
  if (!UPLOAD.test(key) || !artist || !title) return Promise.resolve(null);
  return read("discover/play/" + key).then(function(link) {
    var k = link && link.c != null ? (Number(link.t) === 2 ? "2" : "1") + String(link.c) : "";
    if (!UPLOAD.test(k) || k === key || (skip && skip(k))) return null;
    return read("globalTracks/" + k).then(function(up) {
      if (!up || typeof up.artist !== "string" || !up.artist) return null; // never played: it goes by the name it's queued with
      var was = String(up.title || "");
      if (up.artist === artist && was === title) return null;
      var from = tags.parse(up.artist, was), to = tags.parse(artist, title);
      return !from.weak && !to.weak && sameRecording(from, to) ? { k: k, fa: up.artist, ft: was } : null;
    });
  });
}

/** The write that puts a fix on an upload. */
function tagsUpdate(key, artist, title) {
  var u = {};
  u["globalTracks/" + key + "/artist"] = artist;
  u["globalTracks/" + key + "/title"] = title;
  return u;
}

module.exports = { staleCopy: staleCopy, tagsUpdate: tagsUpdate };
