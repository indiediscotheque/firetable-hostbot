// The bot's housekeeping: what the room only needs for a while.
//   notices:  the site reads (and removes) each person's notices; any left
//             over after a day go
//   reports:  what visitors' browsers report (the site's js/telemetry.js):
//             errors in its scripts (clientErrors), how fast each visit felt
//             (clientVitals) and what was behind a slow one (clientSlow). The weekly Site health workflow
//             (tools/site-health.js) reads the last week; anything older than
//             two weeks goes, 500 at a time.
//   chat:     the latest 20 messages stay. The feed listener already knows
//             every entry, so nothing is downloaded: the oldest messages and
//             their feed entries go in one write.
"use strict";

var DAY = 24 * 60 * 60 * 1000;
var NOTICE_DAYS = 1;
var REPORT_DAYS = 14;
var REPORT_BATCH = 500;
var CHAT_KEEP = 20;
var REPORTS = ["clientErrors", "clientVitals", "clientSlow"];

var refused = function(err) { return /permission/i.test((err && (err.code || err.message)) || ""); };

/**
 * @param {Object} deps
 * @param {function(): Object} deps.db - the database
 * @param {function(): number} deps.serverNow
 * @param {function(string): Promise<Array<string>>} deps.shallowKeys - a path's child keys
 * @param {function(): Array<{key: string, chatID: string}>} deps.feedEntries - chatFeed, oldest first
 * @param {function(): boolean} deps.standingBy - another copy of the bot is running the room
 * @param {function(...*): void} [deps.log]
 */
function createPrune(deps) {
  var log = deps.log || console.log;

  /** Notices over a day old. */
  function notices() {
    var cutoff = deps.serverNow() - NOTICE_DAYS * DAY;
    var ref = deps.db().ref("notices");
    return deps.shallowKeys("notices").then(function(people) {
      return Promise.all(people.map(function(uid) {
        return ref.child(uid).orderByChild("time").endAt(cutoff).once("value").then(function(snap) {
          var updates = {};
          snap.forEach(function(item) { updates[uid + "/" + item.key] = null; });
          return updates;
        });
      }));
    }).then(function(perPerson) {
      var updates = Object.assign.apply(null, [{}].concat(perPerson));
      if (Object.keys(updates).length) return ref.update(updates);
    }).catch(function(err) {
      if (!refused(err)) log("notice prune error:", err && err.message);
    });
  }

  /** One report list's entries over two weeks old, a batch at a time. */
  function reportsIn(path, cutoff) {
    var ref = deps.db().ref(path);
    var round = function() {
      return ref.orderByChild("at").endAt(cutoff).limitToFirst(REPORT_BATCH).once("value").then(function(snap) {
        var updates = {};
        snap.forEach(function(item) { updates[item.key] = null; });
        var n = Object.keys(updates).length;
        if (!n) return;
        return ref.update(updates).then(function() { if (n === REPORT_BATCH) return round(); });
      });
    };
    return round().catch(function(err) {
      if (!refused(err)) log(path + " prune error:", err && err.message);
    });
  }

  /** Visitors' reports over two weeks old. */
  function reports() {
    var cutoff = deps.serverNow() - REPORT_DAYS * DAY;
    return Promise.all(REPORTS.map(function(path) { return reportsIn(path, cutoff); }));
  }

  /** The chat down to its latest 20 messages. */
  function chat() {
    if (deps.standingBy()) return Promise.resolve(); // the other copy prunes
    var entries = deps.feedEntries();
    var extra = entries.length - CHAT_KEEP;
    if (extra <= 0) return Promise.resolve();
    var updates = {};
    entries.slice(0, extra).forEach(function(entry) {
      updates["chatFeed/" + entry.key] = null;
      if (entry.chatID) updates["chatData/" + entry.chatID] = null;
    });
    return deps.db().ref().update(updates).catch(function(err) {
      log("couldn't prune the chat:", err.message);
    });
  }

  /**
   * Every 6 hours (reports also soon after a start), the chat every 5 minutes.
   * @param {{setInterval: Function, setTimeout: Function}} [timers]
   */
  function start(timers) {
    var every = (timers && timers.setInterval) || setInterval;
    var later = (timers && timers.setTimeout) || setTimeout;
    every(notices, 6 * 60 * 60 * 1000);
    every(reports, 6 * 60 * 60 * 1000);
    later(reports, 10 * 1000);
    every(chat, 5 * 60000);
  }

  return { notices: notices, reports: reports, chat: chat, start: start };
}

module.exports = { createPrune: createPrune, CHAT_KEEP: CHAT_KEEP, REPORT_BATCH: REPORT_BATCH };
