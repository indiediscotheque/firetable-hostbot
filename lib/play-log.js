// Every play, for good: Recent keeps only the last 500, so this is the room's
// history of who played what when (read by tools/history; only the bot can
// read or write it, so nobody's browser ever downloads it).
"use strict";

/**
 * The play log's entry for a song that's ended, or null when there's nothing to log.
 * @param {Object} s - the song (songToPlay)
 * @param {{ranOut: boolean, fires: number, now: number, theme: *}} o - whether it played to its end,
 *   the room's !hot fires on it, the time, and the room's theme
 */
function entryFor(s, o) {
  if (!s || !s.cid || !s.started) return null;
  return JSON.parse(JSON.stringify({
    k: s.type + "" + s.cid,
    a: s.artist || null,
    t: s.title || null,
    s: s.songId || null,
    dj: s.djname || null,
    djid: s.djid || null,
    w: s.started,
    d: s.duration || null,
    p: Math.max(0, Math.round((o.now - s.started) / 1000)),
    sk: !o.ranOut,
    // the room's theme when it played, for theme nights in Discover
    th: typeof o.theme === "string" && o.theme ? o.theme.slice(0, 80) : null,
    // the room's !hot fires on it (Discover shows them; charts never count them)
    f: o.fires > 0 ? o.fires : null,
    // the room's plays of it before this one, when known (0: a first play here)
    pc: s.playcount == null || s.playcount === "" || !isFinite(Number(s.playcount)) ? null : Math.max(0, Math.floor(Number(s.playcount)))
  }));
}

/**
 * Fresh (newMusic): a song first played here within 30 days of its upload.
 * @param {{playcount?: *, postedDate?: number}} entry - Recent's entry for the play
 * @param {number} now
 */
function isFresh(entry, now) {
  if (!entry) return false;
  var daysAgo = Math.floor((now - entry.postedDate) / 1000 / 60 / 60 / 24);
  return daysAgo <= 30 && !(parseInt(entry.playcount) || 0);
}

/**
 * Save a play; then `o.done()` (Discover's chart after each song).
 * @param {Object} db - firebase.database()
 * @param {Object} s - the song
 * @param {{ranOut: boolean, fires: number, now: number, theme: *, done: function(): void, log?: function(...*): void}} o
 */
function logPlay(db, s, o) {
  var entry = entryFor(s, o);
  if (!entry) return Promise.resolve(false);
  return db.ref("playLog").push(entry).then(function() {
    o.done();
    return true;
  }, function(err) {
    (o.log || console.log)("play log error:", err && err.message);
    return false;
  });
}

module.exports = { logPlay: logPlay, entryFor: entryFor, isFresh: isFresh };
