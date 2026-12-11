// Each artist's country: the flag beside every song of theirs (lib/release.js),
// one per artist, never one per song.
//
//   artistInfo/<artist>   public: {a, cc, at} (the artist's name as first
//                         credited, the country found, when) and a mod's
//                         correction (fix: {cc, by, at}), which wins and goes
//                         for every song of theirs. <artist> is artistKey(name).
//
// The country is found with a song's release (MusicBrainz says where the
// artist is from: lib/release-sources.js) and kept for the artist the first
// time; later songs of theirs show that one. Mods correct it with
// !release country AU, or on the site (a song's sheet: Edit release).
//
// Before artists had one, each song kept its own (releaseInfo/<track>/cc, and
// mods' corrections at releaseInfo/<track>/fix/cc): migrate() moves them over
// once (the most found country for each artist, a mod's latest correction
// over it), noted at releaseCache/migrated/artistCountry.
"use strict";

var CC = /^[A-Z]{2}$/;

/** The credited artist without the guests they feature ("Cut Copy feat. X" -> "Cut Copy"). */
function mainArtist(name) {
  return String(name || "").replace(/\s*[([]?\s*\b(?:feat\.?|ft\.?|featuring)\s.*$/i, "").trim();
}

/**
 * An artist's key: lower case, no accents, "&" as "and", letters and digits
 * joined by "-", as the site's artist pages are keyed (js/discover.js
 * artistSlug; js/np-release.js has the same); a name in another script keeps
 * its letters. "Röyksopp & Robyn" -> "royksopp-and-robyn". "" for none.
 */
function artistKey(name) {
  var main = mainArtist(name);
  var slug = main.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/ß/g, "ss").replace(/æ/g, "ae").replace(/ø/g, "o").replace(/đ/g, "d").replace(/ł/g, "l")
    .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  if (slug) return slug;
  return main.toLowerCase().replace(/[.#$[\]/\s\u0000-\u001f\u007f]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

/** The artist's country as shown: a mod's correction, else what was found; null when neither. */
function countryOf(info) {
  if (!info) return null;
  var fix = info.fix && CC.test(String(info.fix.cc || "")) ? info.fix.cc : null;
  return fix || (CC.test(String(info.cc || "")) ? info.cc : null);
}

// ─── The one-time move from songs to artists ─────────────────────────────────

/** A record's artist: its own (a lookup's), else the play history's song or the upload's. */
function nameOf(db, id, rec) {
  if (rec && rec.a) return Promise.resolve(rec.a);
  var path = /^u/.test(id) ? "globalTracks/" + id.slice(1) + "/artist" : "globalSongs/" + id + "/artist";
  return db.ref(path).once("value").then(function(s) { return s.val() || null; }, function() { return null; });
}

/** Each artist's countries from every song's record: those found (counted) and mods' corrections (the latest). */
function tally(db, all) {
  var by = {}, fixed = [];
  var ids = Object.keys(all || {}).filter(function(id) {
    var rec = all[id] || {};
    return CC.test(String(rec.cc || "")) || (rec.fix && CC.test(String(rec.fix.cc || "")));
  });
  return ids.reduce(function(p, id) {
    return p.then(function() {
      var rec = all[id];
      return nameOf(db, id, rec).then(function(name) {
        var key = artistKey(name);
        if (!key) return;
        var t = by[key] = by[key] || { a: name, found: {}, fix: null };
        if (CC.test(String(rec.cc || ""))) t.found[rec.cc] = (t.found[rec.cc] || 0) + 1;
        if (rec.fix && CC.test(String(rec.fix.cc || ""))) {
          fixed.push({ id: id, fix: rec.fix });
          if (!t.fix || (rec.fix.at || 0) >= (t.fix.at || 0)) t.fix = { cc: rec.fix.cc, by: rec.fix.by || "", at: rec.fix.at || 0 };
        }
      });
    });
  }, Promise.resolve()).then(function() { return { by: by, fixed: fixed }; });
}

/** The writes: each artist without a country yet gets the most found one (and a correction); songs lose theirs. */
function migrationWrites(t, have, now) {
  var up = {};
  Object.keys(t.by).forEach(function(key) {
    var a = t.by[key], had = have[key] || {};
    var found = Object.keys(a.found).sort(function(x, y) { return a.found[y] - a.found[x] || (x < y ? -1 : 1); })[0];
    if (found && !CC.test(String(had.cc || ""))) {
      up["artistInfo/" + key + "/a"] = had.a || a.a;
      up["artistInfo/" + key + "/cc"] = found;
      up["artistInfo/" + key + "/at"] = now;
    }
    if (a.fix && !(had.fix && CC.test(String(had.fix.cc || "")))) {
      up["artistInfo/" + key + "/fix"] = { cc: a.fix.cc, by: String(a.fix.by || "").slice(0, 128), at: a.fix.at || now };
      if (!had.a && !up["artistInfo/" + key + "/a"]) up["artistInfo/" + key + "/a"] = a.a;
    }
  });
  // the song's correction goes; a correction with nothing else left in it goes whole
  t.fixed.forEach(function(f) {
    var rest = Object.keys(f.fix).filter(function(k) { return k !== "cc" && k !== "by" && k !== "at"; });
    up["releaseInfo/" + f.id + "/fix" + (rest.length ? "/cc" : "")] = null;
  });
  return up;
}

/** Move every song's country to its artist, once. */
function migrate(deps) {
  var db = deps.db(), log = deps.log || console.log;
  var flag = db.ref("releaseCache/migrated/artistCountry");
  return flag.once("value").then(function(s) {
    if (s.val()) return false;
    return Promise.all([db.ref("releaseInfo").once("value"), db.ref("artistInfo").once("value")]).then(function(got) {
      return tally(db, got[0].val()).then(function(t) {
        var up = migrationWrites(t, got[1].val() || {}, deps.now());
        var n = Object.keys(up).length;
        return (n ? db.ref().update(up) : Promise.resolve()).then(function() {
          log("release: each artist's country kept with the artist (" + Object.keys(t.by).length + " artists, " + t.fixed.length + " mods' corrections moved)");
          return flag.set(deps.now()).then(function() { return true; });
        });
      });
    });
  }).catch(function(e) {
    log("release: moving countries to artists stopped (" + (e && e.message) + "); tried again at the next start");
    return false;
  });
}

/**
 * @param {Object} deps
 * @param {function(): *} deps.db
 * @param {function(): number} deps.now - the database's clock
 * @param {function(string): void} [deps.log]
 */
function createArtistCountry(deps) {
  function ref(name) {
    var key = artistKey(name);
    return key ? deps.db().ref("artistInfo/" + key) : null;
  }
  return {
    /** The artist's record ({a, cc, at, fix}), or null. */
    read: function(name) {
      var r = ref(name);
      return r ? r.once("value").then(function(s) { return s.val(); }, function() { return null; }) : Promise.resolve(null);
    },
    /** A country found for the artist, kept when they don't have one yet. */
    remember: function(name, cc, had) {
      var r = ref(name);
      if (!r || !CC.test(String(cc || "")) || (had && CC.test(String(had.cc || "")))) return Promise.resolve(false);
      return r.transaction(function(cur) {
        if (cur && CC.test(String(cur.cc || ""))) return undefined; // found meanwhile: that one stays
        return Object.assign({}, cur || {}, { a: (cur && cur.a) || mainArtist(name), cc: cc, at: deps.now() });
      }).then(function(t) { return !!(t && t.committed); }, function() { return false; });
    },
    /** A mod's correction for every song of the artist's (null: back to what was found). */
    correct: function(name, cc, by) {
      var r = ref(name);
      if (!r) return Promise.reject(new Error("no artist"));
      if (cc === null) return r.child("fix").remove();
      return r.child("fix").set({ cc: cc, by: String(by || "").slice(0, 128), at: deps.now() });
    },
    /** The artist's correction's place, to follow while their song plays. */
    fixRef: function(name) { var r = ref(name); return r ? r.child("fix") : null; },
    migrate: function() { return migrate(deps); }
  };
}

module.exports = { createArtistCountry: createArtistCountry, artistKey: artistKey, mainArtist: mainArtist, countryOf: countryOf, migrationWrites: migrationWrites };
