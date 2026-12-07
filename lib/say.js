// What the bot says: to the room in chat (talk), and to one person without
// pinging them (notify, #231): a notice they see as a toast on the site
// (notices/<uid>), and a push notification when they're away from the room.
// Each falls back to the older way while the database rules don't allow the
// new one yet (publish firebase-rules.json), and says so in the log once.
"use strict";

var NOTICE_MAX = 300;
var QUIET_NOTICES = { track: true, swap: true }; // playlist upkeep: no sound on the phone

var refused = function(err) { return /permission/i.test((err && (err.code || err.message)) || ""); };

/**
 * @param {Object} deps
 * @param {function(): Object} deps.db - the database
 * @param {*} deps.timestamp - the database's server timestamp placeholder
 * @param {function(): Object} deps.users - users/, as the bot knows it
 * @param {function(): (string|null)} deps.botid
 * @param {function(): number} deps.serverNow
 * @param {function(): Object} deps.push - lib/push.js (made later than this)
 * @param {function(string): string} deps.fitChat - a chat message cut to fit
 * @param {function(...*): void} [deps.log]
 */
function createSay(deps) {
  var log = deps.log || console.log;
  var warnedOnce = {}; // what the log has said once already
  var once = function(key, msg) {
    if (warnedOnce[key]) return;
    warnedOnce[key] = true;
    log(msg);
  };
  var botName = function(fallback) {
    var me = deps.users()[deps.botid()];
    return (me && me.username) || fallback;
  };

  // The three steps the room used before the rules allowed the one write.
  function talkOld(msg) {
    var db = deps.db();
    var chatItem = db.ref("chatData").push(msg, function() {
      var feedItem = db.ref("chatFeed").push({ chatID: chatItem.key }, function() {
        chatItem.child("feedID").set(feedItem.key);
      });
    });
  }

  /**
   * Say something in chat.
   * @param {string} txt
   * @param {string} [card] - a card id to show with it
   * @param {Object} [opts] - grab: a card id, so the site shows a GRAB button
   *   for it (#247); until the database rules allow that, opts.plain is said instead
   */
  function talk(txt, card, opts) {
    txt = deps.fitChat(txt);
    var db = deps.db();
    var msg = { time: deps.timestamp, id: deps.botid(), txt: txt, name: botName(deps.botid()) };
    if (card) msg.card = card;
    if (opts && opts.grab) msg.grab = opts.grab;
    // the message and its feed entry in one write
    var chatID = db.ref("chatData").push().key;
    var feedID = db.ref("chatFeed").push().key;
    var updates = {};
    updates["chatData/" + chatID] = Object.assign({}, msg, { feedID: feedID });
    updates["chatFeed/" + feedID] = { chatID: chatID };
    return db.ref().update(updates).catch(function(err) {
      if (!refused(err)) throw err;
      if (msg.grab) {
        once("grab", "cards: the database rules don't allow GRAB buttons yet (publish firebase-rules.json); asking for !grab in chat until then.");
        return talk(opts.plain || txt, card);
      }
      talkOld(msg);
    }).catch(function(err) {
      log("couldn't say \"" + txt + "\":", err.message);
    });
  }

  /**
   * Tell one person something. Until the database rules have notices/, it
   * falls back to the old "@name ..." line in chat.
   * @param {string} uid
   * @param {string} txt
   * @param {Object} [opts] - card (a card id to show), ttl (seconds it stays
   *   worth seeing), tag / topic (replace an earlier push of the same kind),
   *   kind (what it's about), name (fallback)
   */
  function notify(uid, txt, opts) {
    opts = opts || {};
    var botid = deps.botid();
    if (!uid || uid == botid) return Promise.resolve();
    txt = String(txt || "").replace(/\s+/g, " ").trim().slice(0, NOTICE_MAX);
    var from = botName("hostbot");
    var ref = deps.db().ref("notices/" + uid).push();
    var notice = { txt: txt, time: deps.timestamp, kind: opts.kind || "bot" };
    if (opts.card) notice.card = opts.card;
    if (opts.ttl) notice.expires = deps.serverNow() + opts.ttl * 1000;
    return ref.set(notice).then(function() {
      var push = deps.push();
      push.toUser(uid, {
        kind: "bot", id: ref.key, title: from, body: push.text(txt), from: from, fromId: botid,
        time: Date.now(), tag: opts.tag || "bot-" + ref.key, url: opts.card ? "./#cards" : "./",
        silent: QUIET_NOTICES[notice.kind] === true
      }, { ttl: opts.ttl || 60 * 60, topic: opts.topic });
    }, function(err) {
      if (!refused(err)) return log("couldn't send a notice:", err.message);
      once("notices", "notices: the database rules don't allow them yet (publish firebase-rules.json); pinging in chat until then.");
      var user = deps.users()[uid];
      var name = (user && user.username) || opts.name;
      talk(name ? "@" + name + " " + txt : txt, opts.card);
    });
  }

  return { talk: talk, notify: notify };
}

module.exports = { createSay: createSay, NOTICE_MAX: NOTICE_MAX };
