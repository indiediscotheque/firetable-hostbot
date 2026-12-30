// The stage's disco balls, drawn by the site (firetable-user js/stage-fx.js) from
// one small public node, countdown/fx:
//
//   disco      when someone last said !discoball (the database's clock, ms): the
//              balls hang until the song playing then ends, which the site sees
//              for itself
//   newYear    the room's next midnight of New Year's Eve (in the countdown's
//              time zone). Every page brings them down by itself at that moment,
//              so nothing has to be written, or arrive, on the stroke of midnight
//
// It's under countdown/ because the published rules already let everyone read
// that and only the bot write it. Each write is one number, only when it
// changes; the hourly look at the year is from memory. newYear moves on to the
// next year an hour after midnight, so a page opened during the party joins it.
"use strict";

var plan = require("./countdown-plan");

var HOUR = 3600000;

/** The New Year's midnight pages should know at `t`: the one under an hour ago, else the next. */
function newYearFor(t, tz) {
  var y = plan.zoned(t, tz).y;
  var last = plan.midnightAfter(y - 1, tz);
  return t < last + HOUR ? last : plan.midnightAfter(y, tz);
}

/**
 * @param {Object} room - app.js's room: talk, song
 * @param {Object} deps
 * @param {function(): *} deps.db
 * @param {function(): number} deps.now - the database's clock
 * @param {string} deps.tz
 * @param {function(string): void} [deps.log]
 */
function createStageFx(room, deps) {
  var log = deps.log || console.log;
  var state = {}, timer = null;

  function write(name, value) {
    var before = state[name];
    state[name] = value;
    return deps.db().ref("countdown/fx/" + name).set(value).then(function() { return true; }, function(e) {
      if (state[name] === value) state[name] = before; // (the next try writes it again)
      log("stage effects: couldn't save " + name + " (" + (e && e.message) + ")");
      return false;
    });
  }

  function syncYear() {
    var at = newYearFor(deps.now(), deps.tz);
    return state.newYear === at ? Promise.resolve(true) : write("newYear", at);
  }

  return {
    /** Read what's there (once), and keep the year's midnight published. */
    start: function() {
      if (timer) return;
      timer = setInterval(syncYear, HOUR);
      if (timer.unref) timer.unref();
      deps.db().ref("countdown/fx").once("value").then(function(snap) {
        state = Object.assign({}, snap.val(), state);
      }, function(e) { log("stage effects: couldn't read countdown/fx (" + (e && e.message) + ")"); }).then(syncYear);
    },
    stop: function() { clearInterval(timer); timer = null; },
    /** !discoball */
    discoball: function(namebo) {
      var song = room.song, t = deps.now();
      if (!song || !song.cid || !song.started) return room.talk("The disco balls need a song playing, " + namebo + ".");
      if ((state.disco || 0) >= song.started) return room.talk("The disco balls are already down, " + namebo + ". They go back up when this song ends.");
      return write("disco", t).then(function(ok) { room.talk(ok ? "🪩 Disco balls coming down until this song ends." : "That didn't work. Try again in a moment."); });
    }
  };
}

module.exports = { createStageFx: createStageFx, newYearFor: newYearFor };
