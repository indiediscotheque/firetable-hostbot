// Room moderation the bot looks after. The database rules enforce the rest:
// muted members (muted/<uid>), slow mode (roomSettings/slowSeconds), the wait
// for new accounts (roomSettings/newAccountMinutes) and links from mods only
// (roomSettings/linksModsOnly) are refused there, whatever site sends them.
// Here:
// - the word filter (modSettings/words: one a line, `word*` for every word
//   starting so): a member's message with one is hidden at once, its sender is
//   told privately why, and the mod log says which word it was; an edited
//   message is read again
// - mutes: the person is told when a mod mutes or unmutes them, and expired
//   mutes are cleared
// - commands while restricted: someone muted can still hop on and off the
//   decks (the site's buttons send commands), someone newer than the wait can
//   only step down; nothing that makes the bot talk
// - the mod log (modLog/): what mods did through the bot (!lock, !move, !skip,
//   ...) and the filter's hits; the site adds what mods do there. Kept 90 days.
"use strict";

var LOG_DAYS = 90;
var NOTICE_FRESH_MS = 2 * 60000; // a mute older than this when the bot sees it was already told
// Commands a restricted member may still send (the decks' buttons)
var STEP_DOWN = ["removeme", "removeafter", "removemeafter", "gottacatchmybus", "lastsong", "leaveafter", "stepdownafter",
  "dontremovemeafter", "dontremoveafter", "dontremoveme", "dontremove", "stay", "leavein", "stepdownin", "skip"];
var LEET = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i" };

/**
 * Text as the filter compares it: lower case, accents gone, letters said
 * three times or more said twice, and (leet) look-alike digits and symbols as
 * letters. Both ways are checked, so "sh!t" and "shit!" are each caught.
 * @param {string} txt
 * @param {boolean} [leet]
 * @returns {string}
 */
function normalize(txt, leet) {
  var s = String(txt || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (leet) s = s.replace(/[013457@$!]/g, function(c) { return LEET[c]; });
  return s.replace(/([a-z])\1{2,}/g, "$1$1");
}

/**
 * The filter's words from modSettings/words: one a line (commas work too),
 * `word*` for any word that starts so, `#` lines are notes.
 * @param {*} text
 * @returns {Array<{word: string, prefix: boolean}>}
 */
function parseWords(text) {
  if (typeof text !== "string") return [];
  var seen = {};
  return text.split(/[\n,]+/).map(function(line) { return line.trim(); }).filter(function(line) {
    return line && line.charAt(0) !== "#";
  }).map(function(line) {
    var prefix = /\*$/.test(line);
    return { word: normalize(line.replace(/\*+$/, ""), true).replace(/[^a-z0-9 ]/g, "").trim(), prefix: prefix };
  }).filter(function(w) {
    if (w.word.length < 2 || seen[w.word + w.prefix]) return false;
    seen[w.word + w.prefix] = true;
    return true;
  });
}

/**
 * The first filtered word in a message (whole words, or the start of one for
 * `word*`; a filtered phrase of several words matches them in a row).
 * @param {Array<{word: string, prefix: boolean}>} words
 * @param {string} txt
 * @returns {string|null}
 */
function findWord(words, txt) {
  if (!words.length) return null;
  var forms = [normalize(txt), normalize(txt, true)].map(function(s) { return " " + s.replace(/[^a-z0-9]+/g, " ").trim() + " "; });
  for (var i = 0; i < words.length; i++) {
    var w = words[i];
    var look = " " + w.word + (w.prefix ? "" : " ");
    if (forms[0].indexOf(look) !== -1 || forms[1].indexOf(look) !== -1) return w.word + (w.prefix ? "*" : "");
  }
  return null;
}

/** "15 minutes", "1 hour", "2 days" */
function duration(ms) {
  var min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return min + (min === 1 ? " minute" : " minutes");
  var h = Math.round(min / 60);
  if (h < 48) return h + (h === 1 ? " hour" : " hours");
  var d = Math.round(h / 24);
  return d + " days";
}

// What the functions below share: the bot's deps and what it has read
function isStaff(st, uid) {
  var u = st.deps.users()[uid] || {};
  return uid === st.deps.botid() || !!(u.mod || u.supermod || u.hostbot);
}

// A read or write the database refused: said once (older rules)
function refused(st, what) {
  return function(err) {
    if (st.warned[what]) return;
    st.warned[what] = true;
    st.log("moderation: couldn't use " + what + " (" + (err && (err.code || err.message)) + "); publish firebase-rules.json");
  };
}

/** Write to the mod log. entry: {act, by, who?, name?, detail?} */
function addLog(st, entry) {
  var row = { act: entry.act, by: entry.by || st.deps.botid(), at: { ".sv": "timestamp" } };
  ["who", "name", "detail"].forEach(function(k) { if (entry[k]) row[k] = String(entry[k]).slice(0, k === "detail" ? 300 : k === "name" ? 80 : 40); });
  return st.deps.db().ref("modLog").push(row).catch(refused(st, "the mod log"));
}

// A mute (or an unmute: until no later than when it was set) just made
function muteChanged(st, uid, m) {
  if (!m || typeof m.until !== "number") return delete st.mutes[uid];
  st.mutes[uid] = m;
  var now = st.deps.serverNow();
  if (typeof m.at !== "number" || now - m.at > NOTICE_FRESH_MS) return;
  if (m.until > m.at + 1000) {
    st.deps.notify(uid, "A mod muted you for " + duration(m.until - m.at) + ". You can't chat or react until then; you can still DJ.", { kind: "mod", ttl: Math.ceil((m.until - now) / 1000) });
  } else {
    st.deps.notify(uid, "A mod unmuted you. You can chat again.", { kind: "mod", ttl: 60 * 60 });
  }
}

// Expired mutes, and log entries older than LOG_DAYS
function prune(st) {
  var now = st.deps.serverNow();
  var db = st.deps.db();
  var gone = {};
  Object.keys(st.mutes).forEach(function(uid) { if (st.mutes[uid].until < now - 60000) gone[uid] = null; });
  if (Object.keys(gone).length) db.ref("muted").update(gone).catch(refused(st, "muted"));
  return db.ref("modLog").orderByChild("at").endAt(now - LOG_DAYS * 86400000).limitToFirst(500).once("value").then(function(snap) {
    var old = {};
    snap.forEach(function(item) { old[item.key] = null; });
    if (Object.keys(old).length) return db.ref("modLog").update(old);
  }).catch(refused(st, "the mod log"));
}

function start(st) {
  var db = st.deps.db();
  db.ref("roomSettings").on("value", function(snap) { st.settings = snap.val() || {}; }, refused(st, "roomSettings"));
  db.ref("modSettings/words").on("value", function(snap) { st.words = parseWords(snap.val()); }, refused(st, "the word filter"));
  var muted = db.ref("muted");
  muted.on("child_added", function(snap) { muteChanged(st, snap.key, snap.val()); }, refused(st, "muted"));
  muted.on("child_changed", function(snap) { muteChanged(st, snap.key, snap.val()); }, refused(st, "muted"));
  muted.on("child_removed", function(snap) { delete st.mutes[snap.key]; }, refused(st, "muted"));
  watchEdits(st);
  // (unref: the timers alone never keep a process running)
  setTimeout(function() { prune(st); }, 30000).unref();
  setInterval(function() { prune(st); }, 6 * 60 * 60 * 1000).unref();
}

/**
 * Why someone can't chat now, if they can't: muted, or newer than the wait.
 * @returns {{kind: string, left: number}|null} left: ms until they can
 */
function restriction(st, uid) {
  if (!uid || isStaff(st, uid)) return null;
  var now = st.deps.serverNow();
  var m = st.mutes[uid];
  if (m && m.until > now) return { kind: "muted", left: m.until - now };
  var wait = Number(st.settings.newAccountMinutes) || 0;
  if (wait > 0) {
    var joined = (st.deps.users()[uid] || {}).joined;
    var left = typeof joined === "number" ? joined + wait * 60000 - now : wait * 60000;
    if (left > 0) return { kind: "new", left: left };
  }
  return null;
}

/** May this person run this command (lower case, no !) now? Says why not, privately. */
function mayRun(st, command, chatData) {
  var r = restriction(st, chatData.id);
  if (!r || STEP_DOWN.indexOf(command) !== -1 || (command === "addme" && r.kind === "muted")) return true;
  if (command === "addme") {
    st.deps.notify(chatData.id, "New accounts can hop on the decks once they're a little older. You can in about " + duration(r.left) + ".", { kind: "mod", ttl: Math.ceil(r.left / 1000) });
  }
  return false;
}

/** Hide a member's message with a filtered word. True when it was (nothing more happens with it). */
function filter(st, chatID, feedKey, chatData, namebo) {
  if (!feedKey || !chatData || isStaff(st, chatData.id)) return false;
  var word = findWord(st.words, chatData.txt);
  if (!word) return false;
  st.deps.db().ref("chatFeed/" + feedKey + "/hidden").set(true).catch(refused(st, "chatFeed hidden"));
  st.deps.notify(chatData.id, "Your message was hidden: it has a word this room doesn't allow.", { kind: "mod", ttl: 60 * 60 });
  addLog(st, { act: "filter", who: chatData.id, name: namebo, detail: word });
  st.log("word filter: hid a message from " + namebo + " (" + chatID + ")");
  return true;
}

/**
 * An edited message (chatFeed/<id>/edited, set with the edit by the site's
 * js/chat-edit-compose.js): the word filter reads it again, so a word can't
 * be edited in after it was sent. Only the latest messages are watched (the
 * site's chat shows 200).
 */
function watchEdits(st) {
  var db = st.deps.db();
  db.ref("chatFeed").limitToLast(200).on("child_changed", function(snap) {
    var feed = snap.val() || {};
    if (feed.hidden || typeof feed.edited !== "number" || typeof feed.chatID !== "string") return;
    db.ref("chatData/" + feed.chatID).once("value").then(function(d) {
      var chatData = d.val();
      if (!chatData || typeof chatData.txt !== "string") return;
      var who = st.deps.users()[chatData.id] || {};
      filter(st, feed.chatID, snap.key, chatData, who.username || chatData.id);
    }).catch(refused(st, "chatData"));
  }, refused(st, "chatFeed"));
}

/**
 * @param {Object} deps
 * @param {function(): *} deps.db - firebase.database()
 * @param {function(): Object} deps.users - uid -> user, as the bot knows them
 * @param {function(): string} deps.botid
 * @param {function(): number} deps.serverNow
 * @param {function(string, string, Object=): *} deps.notify - a private notice (app.js)
 * @param {function(...*): void} [deps.log]
 */
function createModeration(deps) {
  var st = { deps: deps, log: deps.log || console.log, settings: {}, words: [], mutes: {}, warned: {} };
  var bind = function(fn) { return function() { return fn.apply(null, [st].concat(Array.prototype.slice.call(arguments))); }; };
  return {
    start: bind(start),
    restriction: bind(restriction),
    mayRun: bind(mayRun),
    filter: bind(filter),
    log: bind(addLog),
    isStaff: bind(isStaff),
    prune: bind(prune),
    settings: function() { return st.settings; }
  };
}

module.exports = { createModeration: createModeration, normalize: normalize, parseWords: parseWords, findWord: findWord, duration: duration, STEP_DOWN: STEP_DOWN };
