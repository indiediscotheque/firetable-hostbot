// Where each song's label and release year come from (lib/release.js; the
// reading and the reconciling are lib/release-parse.js):
//   - MusicBrainz (free, no key): the recording's first release, and the
//     label of its earliest official release. At most one request a second,
//     as it asks, with a name and address for the bot in each request.
//   - Discogs (with DISCOGS_TOKEN, the history job's): the earliest release's
//     year and label. 60 requests a minute.
//   - Apple's catalog (free, no key, about 20 a minute): the album's release
//     date and its ℗ line.
// The song's YouTube Music upload says it too ("℗ 2008 Label", "Released on:"),
// read from the video's description where the bot has it (lib/release.js).
// A source that doesn't answer is just left out of that song's look.
"use strict";

var parse = require("./release-parse");

var UA = "IndieDiscothequeBot/1.0 (+https://www.indiediscotheque.com/about/)";
var MB = "https://musicbrainz.org/ws/2/";
var GAP = { mb: 1100, apple: 3200, discogs: 1100 };

/** Lucene's special characters, escaped, for a MusicBrainz query. */
function lucene(s) {
  return String(s || "").replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, "\\$1");
}

// Each part below takes the lookups' state (st): o, env, now, sleep, lanes, last, resting, countries.

/** One request at a time on a source's lane, spaced as it asks. */
function paced(st, lane, fn) {
  var run = st.lanes[lane].then(function() {
    var wait = Math.max(0, st.last[lane] + GAP[lane] - st.now(), st.resting[lane] - st.now());
    return st.sleep(wait).then(function() { st.last[lane] = st.now(); return fn(); });
  });
  st.lanes[lane] = run.catch(function() {});
  return run;
}

/** A JSON answer, or null; a busy source rests a minute before its next request. */
function get(st, lane, url, headers) {
  return paced(st, lane, function() {
    return st.o.http(url, { timeout: 20000, maxBytes: 3 * 1024 * 1024, headers: Object.assign({ "User-Agent": UA, Accept: "application/json" }, headers || {}) });
  }).then(function(res) {
    if (res.status === 503 || res.status === 429 || res.status === 403) st.resting[lane] = st.now() + 60000;
    return res.status === 200 ? res.json : null;
  }, function() { return null; });
}

/** An artist's country, looked up once (kept by o.artists when given: {get(id), set(id, cc)}). */
function country(st, id) {
  if (!id) return Promise.resolve(null);
  if (st.countries.has(id)) return Promise.resolve(st.countries.get(id));
  var kept = st.o.artists ? Promise.resolve(st.o.artists.get(id)).catch(function() { return undefined; }) : Promise.resolve(undefined);
  return kept.then(function(cc) {
    if (cc !== undefined && cc !== null) { st.countries.set(id, cc || null); return cc || null; }
    return get(st, "mb", MB + "artist/" + id + "?fmt=json").then(function(a) {
      if (!a) return null; // no answer (busy): asked again next time
      var found = parse.musicBrainzCountry(a);
      st.countries.set(id, found);
      if (st.o.artists) Promise.resolve(st.o.artists.set(id, found || "")).catch(function() {});
      return found;
    });
  });
}

/** The record's label, album and catalog number: of its first-year editions (up to five), the one with a real catalog number, physical first; never a reissue. */
function edition(st, ids, i, best) {
  if (i >= ids.length || (best && parse.catScore(best.cat) >= 3 && best.physical)) return Promise.resolve(best);
  return get(st, "mb", MB + "release/" + ids[i] + "?fmt=json&inc=labels+media").then(function(rel) {
    var r = rel ? parse.musicBrainzRelease(rel) : null;
    if (r && r.reissue) r = null;
    // a real catalog number first, then a physical edition (vinyl, CD) over a digital one
    var score = function(x) { return x && x.label ? parse.catScore(x.cat) * 2 + (x.physical ? 1 : 0) : -1; };
    if (r && score(r) > score(best)) best = r;
    return edition(st, ids, i + 1, best || r);
  });
}

/** MusicBrainz: the first release year; the release it came out on, its label and catalog number; the artist's country. */
function musicbrainz(st, want) {
  // the title without its notes ("(Limousines Remix)"): MusicBrainz names versions its own way, and the match sorts them out
  var title = String(want.title).replace(/\s*[([][^)\]]*[)\]]/g, "").replace(/\s+-\s+.*$/, "").trim() || want.title;
  var q = 'recording:"' + lucene(title) + '" AND artist:"' + lucene(String(want.artist).split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0]) + '"';
  var url = MB + "recording?fmt=json&limit=15&query=" + encodeURIComponent(q);
  return get(st, "mb", url).then(function(json) {
    var hit = parse.pickMusicBrainz(json, want);
    if (!hit) return null;
    return edition(st, hit.releases || [], 0, null).then(function(r) {
      return country(st, hit.artist).then(function(cc) {
        r = r || {};
        return { src: "mb", y: hit.y, label: r.label || null, album: r.album || null, cat: r.cat || null, cc: cc || null };
      });
    });
  });
}

/** Apple: the album's release date and ℗ line, for the matching song. */
function apple(st, want) {
  var url = new URL("https://itunes.apple.com/search");
  url.searchParams.set("term", (String(want.artist) + " " + parse.baseTitle(want.title)).slice(0, 200));
  url.searchParams.set("entity", "song");
  url.searchParams.set("media", "music");
  url.searchParams.set("country", "US");
  url.searchParams.set("limit", "10");
  return get(st, "apple", url).then(function(json) {
    var rows = ((json && json.results) || []).filter(function(r) { return r.kind === "song" && parse.sameArtist(r.artistName, want.artist) && parse.sameTitle(r.trackName, want.title); });
    // the earliest album it's on (a compilation's or a remaster's date comes later)
    rows.sort(function(a, b) { return String(a.releaseDate).localeCompare(String(b.releaseDate)); });
    var r = rows[0];
    if (!r) return null;
    return get(st, "apple", "https://itunes.apple.com/lookup?id=" + encodeURIComponent(r.collectionId)).then(function(album) {
      var c = album && album.results && album.results[0];
      var p = parse.parsePhonogram(c && c.copyright);
      var y = parse.yearOf(r.releaseDate);
      return { src: "apple", y: p && p.y && (!y || p.y < y) ? p.y : y, label: p ? p.holder : null, album: r.collectionName ? String(r.collectionName).replace(/\s+-\s+(Single|EP)$/i, "").slice(0, 120) : null };
    });
  });
}

/** Discogs (only with DISCOGS_TOKEN): the earliest release's year and label. */
function discogs(st, want) {
  if (!st.env.DISCOGS_TOKEN) return Promise.resolve(null);
  var url = new URL("https://api.discogs.com/database/search");
  url.searchParams.set("type", "release");
  url.searchParams.set("artist", String(want.artist).split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0]);
  url.searchParams.set("track", parse.baseTitle(want.title) || want.title);
  url.searchParams.set("per_page", "10");
  return get(st, "discogs", url, { Authorization: "Discogs token=" + st.env.DISCOGS_TOKEN }).then(function(json) {
    var hit = parse.pickDiscogs(json, want);
    return hit ? { src: "discogs", y: hit.y, label: hit.label } : null;
  });
}

/** Every source at once (each on its own pace): what they said, sources that found nothing left out. */
function all(st, want, sources) {
  var use = sources || ["mb", "discogs", "apple"];
  var calls = { mb: musicbrainz, discogs: discogs, apple: apple };
  return Promise.all(use.map(function(s) { return calls[s](st, want).catch(function() { return null; }); })).then(function(got) {
    return got.filter(Boolean);
  });
}

/**
 * @param {Object} o
 * @param {Function} o.http - lib/http.js
 * @param {Object} [o.env] - DISCOGS_TOKEN
 * @param {function(number): Promise} [o.sleep]
 * @param {function(): number} [o.now]
 * @param {{get: function(string): *, set: function(string, string): *}} [o.artists] - artists' countries, kept between runs
 */
function createSources(o) {
  /** @type {Object} */
  var st = {
    o: o, env: o.env || {}, now: o.now || Date.now, countries: new Map(),
    sleep: o.sleep || function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); },
    lanes: { mb: Promise.resolve(), apple: Promise.resolve(), discogs: Promise.resolve() },
    last: { mb: 0, apple: 0, discogs: 0 },
    resting: { mb: 0, apple: 0, discogs: 0 }
  };
  return {
    musicbrainz: function(want) { return musicbrainz(st, want); },
    apple: function(want) { return apple(st, want); },
    discogs: function(want) { return discogs(st, want); },
    country: function(id) { return country(st, id); },
    all: function(want, use) { return all(st, want, use); },
    resting: st.resting
  };
}

module.exports = { createSources: createSources, lucene: lucene, UA: UA };
