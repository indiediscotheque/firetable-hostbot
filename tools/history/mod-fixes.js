// A mod's fix is final (the owner, December 10, 2026): once a song's or an
// artist's tags are corrected, the play history never names them the old way
// again, and its publish never puts the old tags back.
//
// Where a fix comes from: tagLog (the site's tag editor, !fixtags), each entry
// the new tags (weight 6) and the tags it replaced (":from", weight 0.25,
// sources.js). Only the new tags are the mod's: the ones replaced are filed
// apart (fb:tagLog:from), so an old spelling is never taken for a fix.
//
// What it decides (reconcile.js):
//   - a track with a fix among its spellings is named by its latest fix,
//     letter for letter: the most played spelling, YouTube Music, the accent
//     repair and tidying don't change it
//   - an artist's name everywhere is their latest fix's spelling
//   - fixes made before FINAL_FROM keep the old rule: a mod's spelling sets
//     capitals and punctuation, and accents follow YouTube Music. Many of
//     those fixes took accents out on purpose, for the old Last.fm bug
// And when it publishes (publish.js): an upload whose tags changed since the
// history read them, or one fixed while the run went, keeps its tags, and so
// does its track's name.
"use strict";

// When fixes became final: the play history went live in November 2026, the
// Last.fm accent bug's fixes years before
var FINAL_FROM = Date.UTC(2026, 10, 1);
var FIX_WEIGHT = 6; // sources.js: a tagLog entry's new tags

/** Is this observation a mod's fix (the new tags of a tagLog entry)? */
function isFix(r) { return r.source === "fb:tagLog" && Number(r.weight) >= FIX_WEIGHT; }

/**
 * An observation, noted on its spelling: a fix's time (the latest), and the
 * source to file it under (the tags a fix replaced aren't a fix).
 * @returns {string} the source
 */
function noteFix(sp, r) {
  if (isFix(r)) {
    var at = Number(r.at) || 1;
    if (!sp.fixedAt || at > sp.fixedAt) sp.fixedAt = at;
    return r.source;
  }
  return r.source === "fb:tagLog" ? "fb:tagLog:from" : r.source;
}

/** Is a spelling's latest fix final (made since FINAL_FROM)? */
function isFinal(sp) { return !!(sp && sp.fixedAt && sp.fixedAt >= FINAL_FROM); }

/**
 * Each artist's latest fixed spelling: canonical artist key -> {name, at,
 * final}. A later fix of the same artist wins.
 * @param {Array<object>} spellings - with parsed.artists and fixedAt
 * @param {function(string): string} canon - artist key -> its canonical key
 * @param {function(string): string} keyOf - artist name -> key (tags.artistKeyOf)
 */
function artistFixes(spellings, canon, keyOf) {
  var out = new Map();
  spellings.forEach(function(sp) {
    if (!sp.fixedAt) return;
    sp.parsed.artists.forEach(function(a) {
      var k = canon(keyOf(a));
      var cur = out.get(k);
      if (!cur || sp.fixedAt >= cur.at) out.set(k, { name: a, at: sp.fixedAt, final: isFinal(sp) });
    });
  });
  return out;
}

/** The member spelling of a track with the latest final fix (its index), or -1. */
function latestFinal(members, spellings) {
  var best = -1;
  members.forEach(function(si) {
    var sp = spellings[si];
    if (isFinal(sp) && (best === -1 || sp.fixedAt > spellings[best].fixedAt)) best = si;
  });
  return best;
}

/**
 * A finally fixed track's artist: as its fix wrote it, unless the artist (a
 * single one) was respelled by a later final fix, on any of their songs.
 */
function fixedArtist(sp, fixes, canon, keyOf) {
  if (sp.parsed.artists.length !== 1 || sp.parsed.featured.length) return sp.artist;
  var mine = fixes.get(canon(keyOf(sp.artist)));
  return mine && mine.final && mine.at > sp.fixedAt ? mine.name : sp.artist;
}

/**
 * A publish's guard: of the uploads it would retag, those whose tags in the
 * room's database aren't what the history read (someone changed them since)
 * or that a mod fixed while the run went. Their tags stay, and so does their
 * track's name. One read of the run's new fixes (tagLog is indexed by "at"),
 * and one small read per upload it would change.
 * @param {{get: function(string, object=): Promise<any>}} c - the database client
 * @param {Array<{key: string, artist: string, title: string, track: string}>} candidates
 * @param {number} since - when the history read the room's database
 * @returns {Promise<{uploads: Set<string>, tracks: Set<string>, fixedDuringRun: number}>}
 */
async function changedSince(c, candidates, since) {
  var uploads = new Set();
  var tracks = new Set();
  var fixed = since ? (await c.get("tagLog", { orderBy: JSON.stringify("at"), startAt: String(since) })) || {} : {};
  var fixedKeys = new Set(Object.keys(fixed).map(function(k) { return fixed[k] && fixed[k].k; }).filter(Boolean));
  for (var i = 0; i < candidates.length; i += 25) {
    await Promise.all(candidates.slice(i, i + 25).map(async function(u) {
      var live = fixedKeys.has(u.key) ? null : await c.get("globalTracks/" + u.key);
      var same = live && String(live.artist || "") === String(u.artist || "") && String(live.title || "") === String(u.title || "");
      if (same) return;
      uploads.add(u.key);
      if (u.track) tracks.add(u.track);
    }));
  }
  // a fix made while the run went renames its track (lib/gts.js learnSpelling): that name stays
  for (var k of fixedKeys) {
    var song = await c.get("globalTracks/" + k + "/song");
    if (song) tracks.add(String(song));
  }
  return { uploads: uploads, tracks: tracks, fixedDuringRun: fixedKeys.size };
}

module.exports = { FINAL_FROM: FINAL_FROM, isFix: isFix, noteFix: noteFix, isFinal: isFinal, artistFixes: artistFixes,
  latestFinal: latestFinal, fixedArtist: fixedArtist, changedSince: changedSince };
