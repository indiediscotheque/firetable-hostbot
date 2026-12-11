// A song's release kept under its play history's track (lib/release.js).
//
// A new upload plays before the history links it to a track (lib/gts.js
// countPlay), so its release is looked up and saved under the upload's own key
// ("u" + the upload). Once it's linked, the bot and the site read the track's
// record (releaseInfo/<track>), so the upload's has to move there, or the
// site's song sheet finds nothing and a mod's correction goes where nobody
// reads it:
//   - adopt: a song the bot reads (playing, coming up, !release) has its
//     upload's record moved to its track the first time it's linked.
//   - sweep: each look through the library moves every upload's record whose
//     upload has been linked since (one query for the "u" records only).
// What the track has already (its own lookup, a mod's correction made after
// the link) stays over the upload's, field by field.
"use strict";

/** The upload's record moved under its track: the track's own fields win, corrections merged. */
function merged(old, have) {
  var out = Object.assign({}, old, have || {});
  var fix = Object.assign({}, old.fix || {}, (have && have.fix) || {});
  if (Object.keys(fix).length) out.fix = fix;
  else delete out.fix;
  return out;
}

/**
 * Move an upload's record ("u" + key) under its track (id); when the track
 * was looked up itself, only the upload's corrections join it. The upload's
 * record goes either way. Resolves true when there was one.
 * @param {*} db - the database
 * @param {string} key - the upload ("1abc...")
 * @param {string} id - its track, or "u" + key while it has none
 */
function adopt(db, key, id) {
  if (!id || /^u/.test(id)) return Promise.resolve(false);
  var mine = db.ref("releaseInfo/" + id), theirs = db.ref("releaseInfo/u" + key);
  return Promise.all([mine.once("value"), theirs.once("value")]).then(function(got) {
    var have = got[0].val(), old = got[1].val();
    if (!old) return false;
    var up = {};
    // the track looked up itself already: only the upload's corrections join it; else the whole record moves
    if (have && (have.at || have.none)) {
      if (old.fix) up["releaseInfo/" + id + "/fix"] = merged(old, have).fix;
    } else up["releaseInfo/" + id] = merged(old, have);
    up["releaseInfo/u" + key] = null;
    return db.ref().update(up).then(function() { return true; });
  }).catch(function() { return false; });
}

/** Every upload's record whose upload the history has linked since: moved to its track. Resolves how many. */
function sweep(db, log) {
  var q = db.ref("releaseInfo").orderByKey().startAt("u").endAt("u\uf8ff");
  return q.once("value").then(function(s) {
    var keys = [];
    s.forEach(function(c) { if (/^u/.test(c.key)) keys.push(c.key.slice(1)); });
    return keys.reduce(function(p, key) {
      return p.then(function(n) {
        return db.ref("globalTracks/" + key + "/song").once("value").then(function(t) {
          return adopt(db, key, t.val()).then(function(moved) { return n + (moved ? 1 : 0); });
        }, function() { return n; });
      });
    }, Promise.resolve(0));
  }).then(function(n) {
    if (n && log) log("release: moved " + n + " uploads' releases to their tracks in the play history");
    return n;
  }, function() { return 0; });
}

module.exports = { adopt: adopt, sweep: sweep, merged: merged };
