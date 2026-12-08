// A list the bot keeps to a fixed length: Recent plays (songHistory, 500) and
// Fresh (newMusic, 100). A listener keeps its keys, so the list downloads once
// at startup and then only changes, instead of the whole list after every song.
"use strict";

/**
 * @param {Object} db - firebase.database()
 * @param {string} path
 * @param {number} max - how many entries it keeps
 * @param {function(...*): void} [log]
 * @returns {{add: function(Object): Promise<string|null>}}
 */
function trimmedList(db, path, max, log) {
  log = log || console.log;
  var ref = db.ref(path);
  var keys = [];
  ref.on("child_added", function(snap) {
    keys.push(snap.key);
    if (keys.length > 1 && keys[keys.length - 2] > snap.key) keys.sort();
  });
  ref.on("child_removed", function(snap) {
    var i = keys.indexOf(snap.key);
    if (i !== -1) keys.splice(i, 1);
  });
  return {
    /** Save `entry`; resolves its key (null if it couldn't be saved). */
    add: function(entry) {
      var pushed = ref.push(entry);
      var saved = pushed.then(function() { return pushed.key; }, function(err) {
        log("couldn't save to " + path + ":", err.message);
        return null;
      });
      // oldest first (push keys sort by time)
      keys.slice(0, Math.max(0, keys.length - max)).forEach(function(key) {
        ref.child(key).remove();
      });
      return saved;
    }
  };
}

module.exports = { trimmedList: trimmedList };
