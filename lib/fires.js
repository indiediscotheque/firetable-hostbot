// 🔥/🌧 on the playing song (moved out of app.js). The count of 🔥 (one per
// person, 🌧 takes theirs back) is published as songFires {started, count},
// readable by anyone, for the site's live stage for other sites
// (firetable-user embed/stage/), which can't read the members-only chat; it
// ignores a count for another song.
"use strict";

/**
 * @param {Object} deps
 * @param {function(string): void} deps.talk
 * @param {function(): Object} deps.song - the song on the decks
 * @param {function(Object): *} deps.writeRoomState
 */
function createFirelevel(deps) {
  var firelevel = {
    hot: function(id, name) {
      firelevel.fires[id] = true;
      firelevel.storms[id] = false;
      firelevel.publish();
      var fires = firelevel.size(firelevel.fires);
      var storms = firelevel.size(firelevel.storms);
      var level = fires - storms;
      if (level <= 0) {
        deps.talk(name + " thinks this track is h0t... doesn't seem very hot...");
      } else if (level == 1) {
        deps.talk(name + " thinks this track is h0t! A small fire has started.");
      } else if (level <= 7) {
        deps.talk(name + " thinks this track is h0t! Fire is burnin' :chart_with_upwards_trend:");
      } else {
        deps.talk(name + " thinks this track is h0t! FIRE LEVEL IS OFF THE CHARTS. CHARTS ON FIRE!");
      }
    },
    storm: function(id, name) {
      firelevel.fires[id] = false;
      firelevel.storms[id] = true;
      firelevel.publish();
      var fires = firelevel.size(firelevel.fires);
      var storms = firelevel.size(firelevel.storms);
      var level = fires - storms;
      if (level >= 4) {
        deps.talk(name + " is trying to put out the DJ's fire... doesn't seem to matter...");
      } else if (level >= 1) {
        deps.talk(name + " is trying to put out the DJ's fire... maybe this track isn't so hot afterall...");
      } else if (level == 0) {
        deps.talk("fire is out. thanks " + name);
      } else if (level == -1) {
        deps.talk("this track has caused a storm to form around " + name + ". hard to start a fire with all this rain...");
      } else if (level >= -5) {
        deps.talk("the storm has expanded with the help of " + name + ". certainly not a h0t track.");
      } else {
        deps.talk(":rotating_light: :warning: SEVERE WEATHER ALERT. STAY FAR AWAY FROM THIS TRACK.");
      }
    },
    clear: function() {
      firelevel.fires = {};
      firelevel.storms = {};
      deps.writeRoomState({ songFires: null });
    },
    publish: function() {
      var song = deps.song();
      if (!song || !song.started || song.cid == 0) return;
      deps.writeRoomState({ songFires: { started: song.started, count: firelevel.size(firelevel.fires) } });
    },
    fires: {},
    storms: {},
    size: function(obj) {
      var size = 0;
      for (var key in obj) {
        if (obj.hasOwnProperty(key)) {
          if (obj[key]) {
            size++;
          }
        }
      }
      return size;
    }
  };
  return firelevel;
}

module.exports = { createFirelevel: createFirelevel };
