// Accents, and names after the old Last.fm bug (which dropped a name's
// non-English letters or turned them into "?": "Bjrk", "Bj?rk" = "Björk"):
// how the play history (reconcile.js) tells a name with its accents from the
// same name without, and which one the logs support. Moved out of
// reconcile.js, unchanged (December 2026).
"use strict";
var tags = require("../../lib/tags");

var NON_ASCII_LETTER = /[^\x00-\x7F]/;
function nonAsciiCount(s) { return (String(s).match(/[^\x00-\x7F]/g) || []).length; }
// What a name looks like after the old bug: non-English letters dropped or "?"
function skeleton(s) { return tags.squash(String(s).replace(/[^\x00-\x7F]|\?/g, "")); }
function usableSkeleton(raw, sk) {
  var letters = tags.squash(raw).length;
  return sk.length >= 3 && sk.length >= letters * 0.6;
}

// `name` with the accents `ref` has, letter by letter, in name's own capitals
// ("Etienne De Crecy" + "Etienne de Crécy" -> "Etienne De Crécy"); null when
// the letters aren't the same
function withAccentsOf(name, ref) {
  var LETTER = /[\p{L}\p{N}]/u;
  var b = Array.from(String(ref).normalize("NFC")).filter(function(ch) { return LETTER.test(ch); });
  var j = 0;
  var out = "";
  for (var ch of Array.from(String(name).normalize("NFC"))) {
    if (!LETTER.test(ch)) { out += ch; continue; }
    var r = b[j++];
    if (r == null || tags.fold(r) !== tags.fold(ch)) return null;
    out += ch !== ch.toLowerCase() ? r.toUpperCase() : r.toLowerCase();
  }
  return j === b.length ? out : null;
}
// an accent is a Latin letter with a mark (é, ø, Å, Ü); symbols, emoji and
// other scripts are not ("♫ Artist", "Friends諝", "GRYFF グリフ")
var NOT_AN_ACCENT = /(?![\x00-\x7F])[^\p{Script=Latin}\p{M}]/u;
function accentBook(min) {
  var book = new Map(); // scope|base -> Map(word -> {n, trusted})
  function baseOf(w) { return tags.fold(w).replace(/\s+/g, " ").trim(); }
  return {
    note: function(scope, key, word, n, isTrusted) {
      if (!word || !NON_ASCII_LETTER.test(word)) return;
      if (NOT_AN_ACCENT.test(word)) return;
      [baseOf(word), "~" + skeleton(word)].forEach(function(b, i) {
        if (i === 1 && !usableSkeleton(word, skeleton(word))) return;
        var k = scope + "|" + (key == null ? "" : key + "|") + b;
        var m = book.get(k);
        if (!m) book.set(k, m = new Map());
        var cur = m.get(word) || { n: 0, trusted: false };
        cur.n += n;
        cur.trusted = cur.trusted || !!isTrusted;
        m.set(word, cur);
      });
    },
    // the best-supported accented version of `plain`, or null
    pick: function(scope, key, plain) {
      var prefix = scope + "|" + (key == null ? "" : key + "|");
      var m = book.get(prefix + baseOf(plain)) || book.get(prefix + "~" + tags.squash(plain));
      if (!m) return null;
      /** @type {{word: string, n: number, trusted: boolean, score: number}|null} */
      var best = null;
      m.forEach(function(v, word) {
        if (nonAsciiCount(word) <= nonAsciiCount(plain)) return;
        if (v.n < min && !v.trusted) return;
        var score = v.n + (v.trusted ? min : 0);
        if (!best || score > best.score) best = { word: word, n: v.n, trusted: v.trusted, score: score };
      });
      return best;
    }
  };
}
var WORD_SPLIT = /([^\p{L}\p{N}'’]+)/u;
function wordsOf(title) { return String(title).split(WORD_SPLIT).filter(function(w) { return /\p{L}/u.test(w) && w.length >= 3; }); }
// "JOGA" -> "JÓGA", "joga" -> "jóga", "Joga" -> "Jóga"
function matchCase(word, like) {
  if (like === like.toUpperCase() && like !== like.toLowerCase()) return word.toUpperCase();
  if (like === like.toLowerCase()) return word.toLowerCase();
  if (like[0] === like[0].toUpperCase()) return word[0].toUpperCase() + word.slice(1);
  return word;
}


module.exports = {
  NON_ASCII_LETTER: NON_ASCII_LETTER, nonAsciiCount: nonAsciiCount, skeleton: skeleton, usableSkeleton: usableSkeleton,
  withAccentsOf: withAccentsOf, NOT_AN_ACCENT: NOT_AN_ACCENT, accentBook: accentBook, WORD_SPLIT: WORD_SPLIT, wordsOf: wordsOf, matchCase: matchCase
};
