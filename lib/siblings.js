// The room's other uploads of a song: globalTracks links every upload to its
// song (once the play history is published) and keeps each one's tags, so
// an upload leads to every copy of the same song the room has played. The
// swap search uses the YouTube ones; Discover's playable links use them all.
"use strict";

var PER_SONG = 25;

/**
 * @param {{db: Object}} deps - db: firebase.database()
 */
function createSiblings(deps) {
  var songOf = function(u) {
    return deps.db.ref("globalTracks/" + u.type + u.cid + "/song").once("value").then(function(s) { return s.val(); }, function() { return null; });
  };
  // every upload of one song: [{key, type, cid, artist, title}], up to PER_SONG
  var uploadsOfSong = function(id) {
    return deps.db.ref("globalTracks").orderByChild("song").equalTo(id).limitToFirst(PER_SONG).once("value").then(function(snap) {
      var out = [];
      snap.forEach(function(c) {
        var v = c.val() || {};
        var type = Number(c.key.charAt(0));
        if (type !== 1 && type !== 2) return;
        out.push({ key: c.key, type: type, cid: c.key.slice(1), artist: String(v.artist || ""), title: String(v.title || "") });
      });
      return out;
    }, function() { return []; });
  };
  // the songs these uploads belong to, each once
  var songsOf = function(uploads) {
    return Promise.all((uploads || []).map(songOf)).then(function(songs) {
      var seen = new Set();
      return songs.filter(function(id) {
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    });
  };

  /**
   * Other uploads of the same songs the room has played, YouTube ones only
   * (the swap search's `siblings`): [{cid, artist, title}].
   * @param {Array<{type, cid}>} uploads
   */
  var youtube = function(uploads) {
    var seen = {};
    return songsOf(uploads).then(function(songs) {
      return Promise.all(songs.map(uploadsOfSong));
    }).then(function(lists) {
      var out = [];
      lists.forEach(function(list) {
        list.forEach(function(u) {
          if (u.type !== 1 || seen[u.key]) return;
          seen[u.key] = true;
          out.push({ cid: u.cid, artist: u.artist, title: u.title });
        });
      });
      return out;
    });
  };

  /**
   * Every other upload of an upload's song, YouTube and SoundCloud alike:
   * [{type, cid, artist, title}]. None when the upload isn't linked to a song.
   * @param {{type: number|string, cid: string}} upload
   */
  var all = function(upload) {
    var self = Number(upload.type) + String(upload.cid);
    return songsOf([upload]).then(function(songs) {
      return songs.length ? uploadsOfSong(songs[0]) : [];
    }).then(function(list) {
      return list.filter(function(u) { return u.key !== self; }).map(function(u) {
        return { type: u.type, cid: u.cid, artist: u.artist, title: u.title };
      });
    });
  };

  return { youtube: youtube, all: all };
}

module.exports = { createSiblings: createSiblings };
