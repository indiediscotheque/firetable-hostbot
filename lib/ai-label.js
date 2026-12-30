// YouTube's own AI label: "How this content was made: Made with AI" (once
// "Altered or synthetic content"), set by the uploader or by YouTube itself.
// A video that carries it doesn't play in the room (flag code 11, lib/checks.js).
//
// The YouTube Data API doesn't say it (status.containsSyntheticMedia is
// write-only: videos.list leaves it out), so this asks what the watch page
// asks, with no key or quota, for that one section and the video's title
// (half a kilobyte). It isn't a public API, so YouTube can change it, or leave
// the section out for some servers, without notice. Whatever goes wrong the
// answer is "no label" and the song plays: the room never stops for this.
// `node tools/ai-label.js <video>` says what this server is told.
"use strict";

var NEXT_URL = "https://www.youtube.com/youtubei/v1/next?prettyPrint=false";
var CLIENT_VERSION = process.env.YOUTUBE_WEB_CLIENT_VERSION || "2.20261110.00.00";
var ITEMS = "engagementPanels.engagementPanelSectionListRenderer.content.structuredDescriptionContentRenderer.items.";
var FIELDS = ITEMS + "howThisWasMadeSectionViewModel," + ITEMS + "videoDescriptionHeaderRenderer.title";
var TIMEOUT = 5000;
var KEEP = 24 * 60 * 60 * 1000; // an answer is good for a day (labels come and go)
var KEEP_MAX = 2000;
var LOG_EVERY = 60 * 60 * 1000;

// The section also says "Auto-dubbed" and "Captured with a camera": only these
// words (asked for in English), or the AI label's own help page, are the label.
var AI_WORDS = /made with ai\b|altered or synthetic|\bai[- ]generated\b/i;
var OTHER_WORDS = /auto-?dubbed|captured with a camera/i;
var AI_HELP = /\/youtube\/answer\/15447836\b/;

/**
 * What a watch page's answer says.
 * @param {*} json
 * @returns {boolean|null} labelled or not; null when the answer has no description to tell from
 */
function readLabel(json) {
  var panels = json && Array.isArray(json.engagementPanels) ? json.engagementPanels : [];
  var known = false;
  var labelled = false;
  panels.forEach(function(p) {
    var content = p && p.engagementPanelSectionListRenderer && p.engagementPanelSectionListRenderer.content;
    var items = content && content.structuredDescriptionContentRenderer && content.structuredDescriptionContentRenderer.items;
    (Array.isArray(items) ? items : []).forEach(function(item) {
      if (item && item.videoDescriptionHeaderRenderer) known = true;
      if (!item || !item.howThisWasMadeSectionViewModel) return;
      known = true;
      var text = JSON.stringify(item.howThisWasMadeSectionViewModel);
      if (AI_WORDS.test(text) || (AI_HELP.test(text) && !OTHER_WORDS.test(text))) labelled = true;
    });
  });
  return known ? labelled : null;
}

/** The answer, or a rejection after TIMEOUT whatever the request does: the song waits for this. */
function inTime(answer) {
  var timer;
  var late = new Promise(function(resolve, reject) {
    timer = setTimeout(function() { reject(new Error("no answer in " + TIMEOUT / 1000 + " seconds")); }, TIMEOUT);
  });
  return Promise.race([answer, late]).finally(function() { clearTimeout(timer); });
}

/**
 * @param {Object} deps
 * @param {function((string|URL), Object=): Promise<{status: number, json: *}>} deps.http - lib/http.js
 * @param {boolean} [deps.off] - never ask (AI_LABEL_CHECK=false)
 * @param {function(...*): void} [deps.log]
 * @returns {{ask: function(string): Promise<boolean|null>, labelled: function(string): Promise<boolean>}}
 *   ask: what YouTube says now (null: it didn't say; rejects when it can't be reached);
 *   labelled: the same, remembered, and false whenever it couldn't tell (never rejects)
 */
function createAiLabel(deps) {
  var log = deps.log || console.log;
  var kept = new Map(); // video id -> {at, yes}
  var loggedAt = 0;

  var ask = function(cid) {
    return deps.http(NEXT_URL, {
      method: "POST",
      timeout: TIMEOUT,
      headers: { "Content-Type": "application/json", "X-Goog-FieldMask": FIELDS },
      body: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: CLIENT_VERSION, hl: "en", gl: "US" } }, videoId: cid })
    }).then(function(res) {
      if (res.status !== 200) throw new Error("YouTube answered HTTP " + res.status);
      return readLabel(res.json);
    });
  };

  var unsure = function(why) {
    if (Date.now() - loggedAt > LOG_EVERY) {
      loggedAt = Date.now();
      log("ai label: couldn't ask YouTube (" + why + "); songs play unchecked until it answers");
    }
    return false;
  };

  var labelled = function(cid) {
    var id = String(cid);
    var had = kept.get(id);
    if (deps.off) return Promise.resolve(false);
    if (had && Date.now() - had.at < KEEP) return Promise.resolve(had.yes);
    return inTime(ask(id)).then(function(yes) {
      if (yes === null) return unsure("no description in the answer");
      kept.delete(id);
      kept.set(id, { at: Date.now(), yes: yes });
      if (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value);
      if (yes) log("ai label: YouTube says " + id + " is made with AI");
      return yes;
    }).catch(function(err) { return unsure((err && err.message) || err); });
  };

  return { ask: ask, labelled: labelled };
}

module.exports = { createAiLabel: createAiLabel, readLabel: readLabel };
