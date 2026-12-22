// Site health's last part (tools/site-health.js): what was behind the visits
// that answered an input slowly, or whose page moved about, as their browsers
// told it (clientSlow, the site's js/telemetry.js). Grouped by the element,
// most visits first, so the one to fix is the top row.
"use strict";

var ROWS = 12; // of each kind

function middle(values) {
  var s = values.filter(function(x) { return typeof x === "number"; }).sort(function(a, b) { return a - b; });
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
}
function most(counts) {
  return Object.keys(counts).sort(function(a, b) { return counts[b] - counts[a]; })[0] || "";
}
function cell(s) { return String(s == null ? "" : s).replace(/\|/g, "\\|").replace(/\s+/g, " ").trim(); }

/**
 * The reports of one kind, by element and by what was done to it.
 * @param {Object} reports - clientSlow
 * @param {"inp"|"cls"} kind
 */
function group(reports, kind) {
  var groups = {};
  Object.values(reports || {}).forEach(function(r) {
    if (!r || r.k !== kind) return;
    var key = [r.e, r.t].join("|");
    var g = groups[key] || (groups[key] = { e: r.e || "?", t: r.t || "", all: [], views: {}, worst: null });
    g.all.push(r);
    var where = (r.mob ? "phone" : "computer") + ", " + (r.view === "discover" ? "Discover" : "Live");
    g.views[where] = (g.views[where] || 0) + 1;
    // the script to look at: from the visit where one took longest
    if (r.f && (!g.worst || (r.ms || 0) > (g.worst.ms || 0))) g.worst = r;
  });
  return Object.values(groups).sort(function(a, b) { return b.all.length - a.all.length; });
}

/** "7 of 9": how many of a group's visits were still loading the page. */
function loading(g) { return g.all.filter(function(r) { return r.load; }).length + " of " + g.all.length; }

/**
 * The report's lines.
 * @param {Object|null} reports - clientSlow; null when it couldn't be read
 * @param {function(string, number): Promise<string>} place - a script and a character in it, as a line of the source
 * @returns {Promise<string[]>}
 */
async function slowRows(reports, place) {
  if (!reports) return ["", "What was behind the slow visits couldn't be read: publish the latest `firebase-rules.json` (`clientSlow`)."];
  var lines = [], inp = group(reports, "inp"), cls = group(reports, "cls");
  if (inp.length) {
    lines.push("", "### What answered slowly (over 200 ms)", "", "| visits | what | half over | slowest | waiting / working / drawing | page still loading | mostly on | longest script |", "|---:|---|---:|---:|---|---|---|---|");
    for (var g of inp.slice(0, ROWS)) {
      var n = g.all.map(function(r) { return r.n; }), w = middle(g.all.map(function(r) { return r.w; })), r = middle(g.all.map(function(x) { return x.r; }));
      var draw = middle(g.all.map(function(x) { return Math.max(0, x.n - (x.w || 0) - (x.r || 0)); }));
      var script = g.worst ? (typeof g.worst.c === "number" ? await place(g.worst.f, g.worst.c) : g.worst.f) + " (" + g.worst.ms + " ms)" : "";
      lines.push("| " + [g.all.length, cell(g.e + (g.t ? ", " + g.t : "")), middle(n) + " ms", Math.max.apply(null, n) + " ms", w + " / " + r + " / " + draw + " ms", loading(g), most(g.views), cell(script)].join(" | ") + " |");
    }
  }
  if (cls.length) {
    lines.push("", "### What moved (layout shift over 0.1)", "", "| visits | the largest thing that moved | half over | worst | seconds in | page still loading | mostly on |", "|---:|---|---:|---:|---:|---|---|");
    cls.slice(0, ROWS).forEach(function(g) {
      var n = g.all.map(function(r) { return r.n; });
      lines.push("| " + [g.all.length, cell(g.e), middle(n).toFixed(2), Math.max.apply(null, n).toFixed(2), middle(g.all.map(function(r) { return r.s; })), loading(g), most(g.views)].join(" | ") + " |");
    });
  }
  return lines;
}

module.exports = { slowRows: slowRows, group: group };
