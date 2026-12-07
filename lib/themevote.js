// The theme vote: someone suggests a theme (!theme, lib/commands/room.js),
// the room has a minute to say 1, and 4 votes set it. One vote at a time,
// and one suggestion per person every 15 minutes (lastBy, checked by the
// command).
"use strict";

var REQUIRED = 4;
var VOTE_MS = 60 * 1000;

/**
 * @param {Object} room - app.js's room (lib/commands.js): talk, theme, setTheme
 * @param {Object} [deps]
 * @param {function(Function, number): any} [deps.setTimeout]
 * @returns {{active: boolean, params: Object, lastBy: Object<string, number>, go: function(string, string): void,
 *   size: function(Object): number, end: function(): void}}
 *   params while a vote is on: {votes: uid -> 1, guy, required, votingfor}
 */
function createThemeVote(room, deps) {
  var later = (deps && deps.setTimeout) || setTimeout;
  var vote = {
    active: false,
    params: null,
    lastBy: {}, // uid -> when they last started a vote
    go: function(txt, name) {
      vote.active = true;
      room.talk("@everyone " + name + " wants to change the theme to '" + txt + "'. Needs " + REQUIRED + " vote(s) to change. Say 1 to vote yes.");
      vote.params = { votes: {}, guy: name, required: REQUIRED, votingfor: txt };
      later(function() { vote.end(); }, VOTE_MS);
    },
    size: function(obj) {
      return Object.keys(obj || {}).length;
    },
    end: function() {
      var votes = vote.size(vote.params.votes);
      if (votes >= vote.params.required) {
        room.setTheme(vote.params.votingfor);
        room.talk(votes + " vote(s). The theme is now " + room.theme + "!");
      } else if (room.theme) {
        room.talk("Sorry. We're staying with " + room.theme + ".");
      } else {
        room.talk("Sorry. Not enough votes to set theme.");
      }
      vote.params = null;
      vote.active = false;
    }
  };
  return vote;
}

module.exports = { createThemeVote: createThemeVote, REQUIRED: REQUIRED, VOTE_MS: VOTE_MS };
