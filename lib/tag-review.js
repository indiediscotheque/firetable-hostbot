// Tag questions the history toolkit couldn't settle on its own (publish puts
// them in tagReview). Mods answer them in chat a few at a time (!review, then
// !same 12 or !different 12; lib/commands/tracks.js); the next history refresh
// uses the answers and never asks again.
"use strict";

/**
 * @param {Object} deps
 * @param {function(): *} deps.db
 * @param {function(string): void} deps.talk
 * @returns {{next: function(): void, answer: function(string, string, string): void}}
 */
function createTagReview(deps) {
  var talk = function(txt) { return deps.talk(txt); };
  return {
    next: function() {
      deps.db().ref("tagReview").orderByChild("n").limitToFirst(200).once("value").then(function(snap) {
        var open = [];
        snap.forEach(function(c) { var v = c.val(); if (v && !v.decision) open.push(v); });
        if (!open.length) return talk("No tag questions waiting. 🎉");
        var q = open[0];
        talk("#" + q.n + " (" + open.length + " waiting): same track? `" + q.a + "` vs `" + q.b + "`" + (q.why ? " (" + q.why + ")" : "") + ". Answer `!same " + q.n + "` or `!different " + q.n + "`.");
      }).catch(function(err) {
        console.log("tag review error:", err && err.message);
        talk("I couldn't read the tag questions.");
      });
    },
    answer: function(args, decision, by) {
      var n = parseInt(String(args || "").replace(/^#/, ""), 10);
      if (!(n > 0)) return talk("Which one? Like `!" + (decision == "merge" ? "same" : "different") + " 12`.");
      var ref = deps.db().ref("tagReview");
      ref.orderByChild("n").equalTo(n).once("value").then(function(snap) {
        var key = null;
        snap.forEach(function(c) { key = c.key; });
        if (!key) return talk("I can't find question #" + n + ".");
        return ref.child(key).update({ decision: decision, by: by, at: Date.now() }).then(function() {
          talk("Got it: #" + n + (decision == "merge" ? " is the same track." : " stays separate.") + " `!review` for the next one.");
        });
      }).catch(function(err) {
        console.log("tag review error:", err && err.message);
      });
    }
  };
}

module.exports = { createTagReview: createTagReview };
