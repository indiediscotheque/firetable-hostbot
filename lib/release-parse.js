// Each song's release, as a record shop or Intergalactic FM would list it
// (lib/release.js): the year, the album (or EP or single) it came out on, that
// release's label and catalog number, and the artist's country. Reading them
// out of each source, and settling on one when the sources disagree. Pure: text and
// answers in, facts out (test/release.test.mjs).
//
// Year: the year the recording first came out, not a remaster's or a
// compilation's. MusicBrainz's first release of the recording is the best
// witness; otherwise the earliest year the sources give (later ones are
// usually reissues). Never after the room first played it, never before 1900.
//
// Everything is the ORIGINAL release's: never a reissue, remaster, deluxe or
// anniversary edition, a repress or a compilation. Only editions out in the
// song's first year count, physical ones (vinyl, CD) first; Apple's and
// YouTube Music's (what's on sale today) only when their ℗ year is the
// original year.
//
// Release: the album the song is on (or the EP), as long as it came out
// within two years of the song; otherwise (an early single) the first release.
// Its label and catalog number go with it, from the same source, so they
// always belong together.
//
// Country: where the artist is from (MusicBrainz's artist), as a flag.
//
// Label: the label of the original release, as a person would say it
// ("Modular Recordings", "Kitsuné", "DFA"), not the distributor that put it on
// YouTube or a streaming service ("The Orchard", "DistroKid") and not a
// company's legal suffix. MusicBrainz's label for the earliest release, then
// Discogs', then the ℗ line on the song's YouTube Music upload or Apple's
// album (the rights holder; "under exclusive license to X" means X). An artist
// on their own label, or none, is "self-released".
"use strict";

var DISTRIBUTORS = [
  "the orchard", "orchard", "believe", "believe digital", "distrokid", "cd baby", "cdbaby", "tunecore", "amuse", "ingrooves", "fuga",
  "symphonic", "symphonic distribution", "kontor new media", "zebralution", "routenote", "label worx", "repost network", "unitedmasters",
  "stem", "ditto", "ditto music", "landr", "awal", "awal digital", "onerpm", "emubands", "imusician", "spinnup", "recordjet", "horus music",
  "label engine", "proper music distribution", "pias", "[pias]", "redeye", "fontana", "the state51 conspiracy", "absolute label services",
  "ada", "ada france", "ada us", "alternative distribution alliance", "caroline distribution", "rhino",
  "youtube", "google", "independent", "n/a", "unknown"
];
var UMBRELLAS = ["universal music group", "sony music entertainment", "warner music group", "umg recordings", "sony music"];
// a later edition, never the original release
var REISSUE = /\b(re-?issue[ds]?|re-?master(ed)?|deluxe|anniversary|expanded|special edition|collector'?s|legacy edition|re-?press(ing)?|bonus tracks?|\d+(th|st|nd|rd) anniversary)\b/i;
var SUFFIX = /[\s,]+(ltd\.?|limited|llc|l\.l\.c\.|inc\.?|incorporated|gmbh|s\.a\.?|s\.l\.?|b\.v\.?|ab|oy|pty\.? ltd\.?|plc|co\.?|corp\.?|corporation|sarl|s\.a\.r\.l\.?|srl|s\.r\.l\.)$/i;

/** Lower case, no accents, letters and digits only: for comparing names. */
function norm(s) {
  return String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
}

/** A title without its version and feature notes ("Kites (Limousines Remix)" -> "kites"). */
function baseTitle(t) {
  return norm(String(t || "").replace(/\s*[([][^)\]]*[)\]]/g, " ").replace(/\s+-\s+.*$/, "").replace(/\b(feat|ft)\b.*$/i, ""));
}

/** The words that say a title is another version (remix, edit, live...), for matching like with like. */
function versionOf(t) {
  var m = String(t || "").toLowerCase().match(/\b(remix|rmx|edit|dub|live|acoustic|demo|instrumental|extended|radio|club|rework|reprise|version|mix)\b/g);
  return m ? Array.from(new Set(m.map(function(x) { return x === "rmx" ? "remix" : x; }))).sort().join(" ") : "";
}

/** Does a source's artist name this song's lead artist? */
function sameArtist(found, wanted) {
  var a = norm(found), b = norm(String(wanted || "").split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\bvs\.?)\s*/i)[0]);
  if (!a || !b) return false;
  return a === b || a.indexOf(b) === 0 || b.indexOf(a) === 0 || a.replace(/^the /, "") === b.replace(/^the /, "");
}

/** Is a source's title this song (same base title, same kind of version)? */
function sameTitle(found, wanted) {
  return baseTitle(found) === baseTitle(wanted) && versionOf(found).indexOf("remix") === versionOf(wanted).indexOf("remix");
}

/** A label name as people say it: no legal suffix, no "Records Ltd." tail, trimmed. Null for nothing. */
function cleanLabel(name) {
  var s = String(name || "").replace(/\s+\(\d+\)$/, "").replace(/\s+/g, " ").trim(); // Discogs' "Label (2)"
  s = s.replace(/,?\s*a division of .*$/i, "").replace(/\s+for the (united states|world|territory|uk|us)\b.*$/i, "").replace(/\s*\/.*$/, "").replace(/[.,;:]+$/, "");
  s = s.replace(/\bRecording Corporation\b/i, "Records"); // "Atlantic Recording Corporation" is Atlantic Records
  for (var i = 0; i < 3 && SUFFIX.test(s); i++) s = s.replace(SUFFIX, "").trim();
  if (!s || /^\d+$/.test(s)) return null;
  return s.slice(0, 80);
}

/** A distributor or a placeholder, never a label. */
function isDistributor(name) {
  var n = norm(name);
  if (!n || DISTRIBUTORS.indexOf(n) !== -1 || /\b(distribution|distributed)\b$/.test(n)) return true;
  // a publisher holds the song, not the record
  if (/\b(publishing|publisher|music publishing|edition|editions|verlag)\b/.test(n)) return true;
  // "The Orchard Enterprises", "Believe Music": a distributor's name and more
  return DISTRIBUTORS.some(function(d) { return d.length >= 6 && n.indexOf(d + " ") === 0; });
}

/** "no label" in any source's words. */
function isNoLabel(name) {
  return /^\s*(\[no label\]|not on label|no label|self[- ]?released|none)(?=\W|$)/i.test(String(name || ""));
}

/**
 * The rights holder in a ℗ line: "℗ 2008 Modular Recordings" -> {y: 2008, holder: "Modular Recordings"};
 * "℗ 2012 Artist under exclusive license to XL Recordings Ltd" -> the licensee. Compilations' lines are skipped.
 */
function parsePhonogram(text) {
  var lines = String(text || "").split(/\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (/compilation/i.test(line)) continue;
    var m = /(?:℗|\(p\)|\bP\))\s*(\d{4})\s+(.+)$/i.exec(line);
    if (!m) continue;
    var holder = m[2];
    var lic = /\bunder (?:exclusive )?licen[cs]e (?:to|from)\s+(.+)$/i.exec(holder);
    if (lic) holder = lic[1];
    return { y: Number(m[1]), holder: cleanLabel(holder) };
  }
  return null;
}

/**
 * What a YouTube Music ("Artist - Topic") upload's description says:
 * "Provided to YouTube by X", "℗ YYYY Label", "Released on: YYYY-MM-DD".
 * @returns {{y?: number, label?: string, by?: string, album?: string}}
 */
function parseYoutube(description) {
  var d = String(description || "");
  var out = {};
  var rel = /Released on:\s*(\d{4})-\d\d-\d\d/i.exec(d);
  var p = parsePhonogram(d);
  var by = /Provided to YouTube by\s+(.+)/i.exec(d);
  // the paragraph after "Title · Artist" is the album
  var paras = d.split(/\n\s*\n/).map(function(x) { return x.trim(); });
  var at = paras.findIndex(function(x) { return / · /.test(x) && x.split("\n").length === 1; });
  if (at !== -1 && paras[at + 1] && !/^(℗|\(p\)|©|Released on|Auto-generated|Provided to)/i.test(paras[at + 1]) && paras[at + 1].length <= 120) out.album = paras[at + 1];
  if (rel) out.y = Number(rel[1]);
  if (p && p.y && (!out.y || p.y < out.y)) out.y = p.y;
  if (p && p.holder) out.label = p.holder;
  if (by) out.by = cleanLabel(by[1]);
  return out;
}

/** The year in a date ("2008-03-15", "2008"), or null. */
function yearOf(date) {
  var m = /^(\d{4})/.exec(String(date || ""));
  return m ? Number(m[1]) : null;
}

/** How a release ranks for "the record it came out on": an album, then an EP, then a single. */
var KIND = { Album: 0, EP: 1, Single: 2 };

/**
 * MusicBrainz's recordings for a song: the earliest year of those that are
 * this song, the release it came out on (the album or EP within two years of
 * that, else the first official release; never a compilation), and its artist.
 * @param {Object} json - a recording search answer
 * @param {{artist: string, title: string}} want
 * @returns {?{y: number, release: ?string, releases: Array<string>, artist: ?string}} releases: the record's
 *   editions to read (the same kind of release, earliest first, up to five: a digital edition may have no catalog number)
 */
function pickMusicBrainz(json, want) {
  var recs = ((json && json.recordings) || []).filter(function(r) {
    var credit = (r["artist-credit"] || []).map(function(c) { return c.name || (c.artist && c.artist.name) || ""; }).join(" ");
    return (r.score == null || r.score >= 85) && sameTitle(r.title, want.title) && sameArtist(credit, want.artist) &&
      !/\blive\b|\bdemo\b/i.test(r.disambiguation || "") === !/\blive\b|\bdemo\b/i.test(want.title);
  });
  if (!recs.length) return null;
  var y = null, releases = [], artist = null;
  recs.forEach(function(r) {
    var ry = yearOf(r["first-release-date"]);
    if (ry && (!y || ry < y)) y = ry;
    var credit = (r["artist-credit"] || [])[0];
    if (!artist && credit && credit.artist && credit.artist.id) artist = credit.artist.id;
    (r.releases || []).forEach(function(rel) {
      var rg = rel["release-group"] || {};
      var compilation = (rg["secondary-types"] || []).some(function(t) { return /compilation|dj-mix|live|remix/i.test(t); });
      var ry2 = yearOf(rel.date);
      if (!ry2 || compilation || (rel.status && rel.status !== "Official")) return;
      if (REISSUE.test(String(rel.title || "") + " " + String(rel.disambiguation || ""))) return;
      releases.push({ id: rel.id, y: ry2, date: String(rel.date), kind: KIND[rg["primary-type"]] == null ? 3 : KIND[rg["primary-type"]] });
    });
  });
  releases.forEach(function(r) { if (!y || r.y < y) y = r.y; });
  if (!y) return null;
  // the album (or EP) it's on, if that came out within two years; else its first release
  var near = releases.filter(function(r) { return r.y - y <= 2; });
  near.sort(function(a, b) { return (Math.min(a.kind, 2) - Math.min(b.kind, 2)) || a.date.localeCompare(b.date); });
  var first = releases.slice().sort(function(a, b) { return a.date.localeCompare(b.date); })[0];
  var pick = near[0] && near[0].kind <= 1 ? near[0] : first;
  // its editions from the same year only (a later one is a reissue)
  var same = pick ? releases.filter(function(r) { return r.kind === pick.kind && r.y === pick.y; }).sort(function(a, b) { return a.date.localeCompare(b.date); }) : [];
  var editions = pick ? [pick.id].concat(same.map(function(r) { return r.id; }).filter(function(id) { return id !== pick.id; })).slice(0, 5) : [];
  return { y: y, release: pick ? pick.id : null, releases: editions, artist: artist };
}

/** A catalog number worth showing ("MODCD090"), or null for "[none]", a barcode and the like. */
function cleanCat(cat) {
  var c = String(cat || "").replace(/\s+/g, " ").trim();
  if (!c || /^\[?none\]?$|^n\/a$|^-+$/i.test(c) || c.length > 24) return null;
  if (/^\d{11,14}$/.test(c.replace(/[\s-]/g, ""))) return null; // a UPC or EAN barcode
  return c;
}

/** How good a catalog number looks: a label's own code ("MODCD050", "DFA2141") beats a number. */
function catScore(cat) {
  if (!cat) return 0;
  return /[A-Za-z]/.test(cat) && /\d/.test(cat) ? 3 : /[A-Za-z]/.test(cat) ? 2 : 1;
}

/** A MusicBrainz release: its title, and its label and catalog number ("self-released" for [no label]). */
function musicBrainzRelease(json) {
  var media = ((json && json.media) || []).map(function(m) { return String(m.format || ""); }).join(" ");
  var out = { album: json && json.title ? String(json.title).slice(0, 120) : null, label: null, cat: null,
    physical: /vinyl|cd|cassette|12"|7"|10"/i.test(media), reissue: REISSUE.test(String(json && json.title || "") + " " + String(json && json.disambiguation || "")) };
  var infos = (json && json["label-info"]) || [];
  for (var i = 0; i < infos.length; i++) {
    var name = infos[i] && infos[i].label && infos[i].label.name;
    if (!name) continue;
    if (isNoLabel(name)) { out.label = "self-released"; out.cat = cleanCat(infos[i]["catalog-number"]); break; }
    var l = cleanLabel(name);
    if (l && !isDistributor(l)) { out.label = l; out.cat = cleanCat(infos[i]["catalog-number"]); break; }
  }
  return out;
}

/** The label on a MusicBrainz release (its label-info), "self-released" for [no label]. */
function musicBrainzLabel(json) {
  return musicBrainzRelease(json).label;
}

/**
 * The artist's country ("AU"): where MusicBrainz says the artist (never the
 * label or the release) is primarily from, usually where they formed or were
 * born; else the country of their area or where they began ("GB-ENG" is GB).
 */
function musicBrainzCountry(json) {
  if (!json) return null;
  var codes = function(a) { return a ? (a["iso-3166-1-codes"] || []).concat((a["iso-3166-2-codes"] || []).map(function(c) { return String(c).slice(0, 2); })) : []; };
  var cc = json.country || codes(json.area)[0] || codes(json["begin-area"])[0];
  return /^[A-Z]{2}$/.test(String(cc || "")) && cc !== "XW" && cc !== "XE" ? cc : null;
}

/** "AU" -> 🇦🇺 */
function flag(cc) {
  if (!/^[A-Z]{2}$/.test(String(cc || ""))) return "";
  return String.fromCodePoint(0x1F1E6 + cc.charCodeAt(0) - 65, 0x1F1E6 + cc.charCodeAt(1) - 65);
}

/** Discogs' releases of a song: the earliest year, and that release's first label. */
function pickDiscogs(json, want) {
  var rows = ((json && json.results) || []).filter(function(r) {
    var parts = String(r.title || "").split(" - ");
    var formats = (r.format || []).join(" ") + " " + (r.title || "");
    return sameArtist(parts[0], want.artist) && Number(r.year) > 1900 && !REISSUE.test(formats) && !/\b(unofficial|compilation)\b/i.test(formats);
  }).sort(function(a, b) { return Number(a.year) - Number(b.year); });
  if (!rows.length) return null;
  var first = rows[0];
  var labels = (first.label || []).map(function(l) { return isNoLabel(l) ? "self-released" : cleanLabel(l); }).filter(function(l) { return l && !isDistributor(l); });
  var album = String(first.title || "").split(" - ").slice(1).join(" - ").trim() || null;
  return { y: Number(first.year), label: labels[0] || null, album: album, cat: labels[0] ? cleanCat(first.catno) : null };
}

/**
 * Settle on a year and a label from what the sources said.
 * @param {Array<{src: string, y?: number, label?: string, album?: string, cat?: string, cc?: string}>} found - mb, discogs, yt, apple
 * @param {{artist: string, until?: number}} o - until: the year the room first played it
 * @returns {{y: ?number, l: ?string, alb: ?string, cat: ?string, cc: ?string, ys: ?string, ls: ?string, c: number}}
 *   alb and cat come from the same source as the label when it has them (they belong to one release)
 */
function reconcile(found, o) {
  var until = o.until || 9999;
  var ok = found.filter(function(f) { return f && f.y >= 1900 && f.y <= until; });
  var near = function(y) { return ok.filter(function(f) { return Math.abs(f.y - y) <= 1; }).length; };
  var sorted = ok.slice().sort(function(a, b) { return a.y - b.y; });
  var backed = sorted.find(function(f) { return near(f.y) >= 2; }); // the earliest year two sources agree on
  var mb = ok.find(function(f) { return f.src === "mb"; });
  var pick = mb ? (backed && backed.y < mb.y ? backed : mb) : backed || sorted[0] || null;
  var y = pick ? pick.y : null, ys = pick ? pick.src : null;
  var order = ["mb", "discogs", "yt", "apple", "ytby"];
  // what's on sale today (Apple, YouTube Music) speaks for the original only when its year is the original's
  var today = function(f) { return f && (f.src === "apple" || f.src === "yt" || f.src === "ytby"); };
  found = found.filter(function(f) { return f && (!today(f) || !y || !f.y || f.y === y || f.src === "ytby"); }).map(function(f) {
    return today(f) && f.album && REISSUE.test(f.album) ? Object.assign({}, f, { album: null, label: null }) : f;
  });
  if (y && found.some(function(f) { return f.src === "ytby"; }) && !found.some(function(f) { return f.src === "yt" && f.y === y; })) {
    found = found.filter(function(f) { return f.src !== "ytby"; }); // the distributor's line only goes with an original-year upload
  }
  var labels = found.filter(function(f) { return f && f.label; }).map(function(f) {
    var l = norm(f.label) === norm(o.artist) ? "self-released" : f.label;
    return { src: f.src, l: l };
  }).filter(function(f) { return f.l === "self-released" || (!isDistributor(f.l) && UMBRELLAS.indexOf(norm(f.l)) === -1); });
  labels.sort(function(a, b) { return order.indexOf(a.src) - order.indexOf(b.src); });
  var l = labels[0] || null;
  var agree = l ? labels.filter(function(x) { return norm(x.l) === norm(l.l) || norm(x.l).indexOf(norm(l.l)) === 0 || norm(l.l).indexOf(norm(x.l)) === 0; }).length : 0;
  /** @type {function(string): Object} */
  var by = function(src) { return found.find(function(f) { return f && f.src === src; }) || {}; };
  /** @type {Object} */
  var withAlbum = order.map(by).find(function(f) { return f.album; }) || {};
  /** @type {Object} */
  var labelSrc = l ? by(l.src) : {};
  var cc = (by("mb").cc) || null;
  return {
    y: y, l: l ? l.l : null, alb: labelSrc.album || withAlbum.album || null, cat: labelSrc.cat || null, cc: cc,
    ys: ys, ls: l ? l.src : null, c: (y ? near(y) : 0) + agree
  };
}

/** "🇦🇺 In Ghost Colours · Modular Recordings MODCD090 · 2008", as much of it as is known. */
function line(r) {
  if (!r) return "";
  var label = r.l ? r.l + (r.cat ? " " + r.cat : "") : null;
  var text = [r.alb || null, label, r.y || null].filter(Boolean).join(" · ");
  return (r.cc ? flag(r.cc) + " " : "") + text;
}

module.exports = {
  norm: norm, baseTitle: baseTitle, versionOf: versionOf, sameArtist: sameArtist, sameTitle: sameTitle, cleanLabel: cleanLabel, isDistributor: isDistributor,
  isNoLabel: isNoLabel, parsePhonogram: parsePhonogram, parseYoutube: parseYoutube, yearOf: yearOf, pickMusicBrainz: pickMusicBrainz,
  REISSUE: REISSUE, musicBrainzLabel: musicBrainzLabel, musicBrainzRelease: musicBrainzRelease, musicBrainzCountry: musicBrainzCountry, cleanCat: cleanCat, catScore: catScore, flag: flag, pickDiscogs: pickDiscogs, reconcile: reconcile, line: line, DISTRIBUTORS: DISTRIBUTORS
};
