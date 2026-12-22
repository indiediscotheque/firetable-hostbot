// Each countdown song's own page in the room's Last.fm profile
// (www.last.fm/user/<room>/library/music/<artist>/_/<title>: the times the room
// played it), for the bot's chat line. Last.fm answers every address with a page,
// there or not, so a link is only made for a name the profile really has: the
// one most of the track's scrobbles carry, spelled as Last.fm has it.
"use strict";
var tags = require("../../lib/tags");

/**
 * A name as Last.fm writes it in an address: "+" for a space, a real "+" or "%"
 * encoded twice. Punctuation is encoded too: chat leaves a "!" or "." at the
 * end of an address out of the link.
 */
function enc(s) {
  return encodeURIComponent(String(s).trim()).replace(/%(25|2B)/g, "%25$1").replace(/%20/g, "+")
    .replace(/[!'()*]|\.$/g, function(ch) { return "%" + ch.charCodeAt(0).toString(16).toUpperCase(); });
}

/** @returns {string} the song's page in `user`'s library */
function songPage(user, artist, title) {
  return "https://www.last.fm/user/" + encodeURIComponent(user) + "/library/music/" + enc(artist) + "/_/" + enc(title);
}

/**
 * @param {*} db - the history (store.open), reconciled
 * @param {string|undefined} user - the room's Last.fm user (LASTFM_USERNAME; none: no links)
 * @param {Array<string>} tracks - the track ids wanted
 * @returns {Map<string, string>} track id -> its page; a track the profile doesn't have is left out
 */
function songPages(db, user, tracks) {
  var out = new Map();
  if (!user) return out;
  var spelled = db.prepare("SELECT artist, title FROM variants WHERE track_id = ? AND scrobbles > 0");
  var trackOf = new Map(); // "artist\ntitle", as reconcile cleans them -> track
  tracks.forEach(function(id) {
    spelled.all(id).forEach(function(v) { trackOf.set(v.artist + "\n" + v.title, id); });
  });
  var most = new Map(); // track -> scrobbles of the name chosen so far
  db.prepare("SELECT artist, title, count(*) n FROM obs WHERE source = ? AND role = 'play' GROUP BY artist, title").all("lastfm:" + user.toLowerCase()).forEach(function(r) {
    var id = trackOf.get(tags.clean(r.artist) + "\n" + tags.clean(r.title));
    if (!id || !(r.n > (most.get(id) || 0))) return;
    most.set(id, r.n);
    out.set(id, songPage(user, r.artist, r.title));
  });
  return out;
}

module.exports = { songPages: songPages, songPage: songPage };
