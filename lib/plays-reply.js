// !plays: what the room's history knows about the song on the decks (its
// play count, every version included, and its first and last play).
"use strict";

/**
 * @param {Object} deps
 * @param {function(): Object} deps.song - the song playing (app.js)
 * @param {function(string): void} deps.talk
 * @returns {function(): void}
 */
function createPlaysReply(deps) {
  return function playsReply() {
    var song = deps.song();
    var talk = deps.talk;
    if (!song || !song.cid) return talk("Nothing's playing.");
    var t = song.track;
    if (!t) {
      return talk(song.playcount ? "Played " + song.playcount + " times before (Last.fm's count for these exact tags)." : "I don't have a history for this one yet.");
    }
    var when = function(ms) { return new Date(ms).toISOString().slice(0, 10); };
    var msg = t.plays ? "Played " + t.plays + (t.plays == 1 ? " time" : " times") + " before" : t.work_plays ? "First play of this version" : "First time in the room";
    if (t.work_plays > t.plays) msg += " (" + t.work_plays + " counting every version)";
    if (t.plays && t.first_play_date) msg += ". First played " + when(t.first_play_date) + (t.first_play_dj ? " by " + t.first_play_dj : "");
    if (t.plays && t.prev_play_date) msg += ", last " + when(t.prev_play_date) + (t.prev_play_dj ? " by " + t.prev_play_dj : "");
    talk(msg + ".");
  };
}

module.exports = { createPlaysReply: createPlaysReply };
