// The @mention inbox (indiediscotheque/firetable-user#96): every @name in a
// chat message is filed under mentions/<their uid>, so they see it even if
// they were away, and pushed to their devices (lib/push.js). A reply
// (chatData/<id>/replyTo, the message it answers) is filed the same way for
// whoever wrote that message, marked `reply`. Not for bot commands,
// @everyone, yourself, the bot, or between people who have blocked each
// other. Mentions are kept for 30 days.
"use strict";

var MENTION_RE = /@([A-Za-z0-9_]{1,22})(?![A-Za-z0-9_])/g;
var KEEP_MS = 30 * 24 * 60 * 60 * 1000;
var SAFE_KEY = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * @param {object} deps
 * @param {function(): any} deps.db - firebase.database()
 * @param {function(): Object} deps.users - the members as the bot holds them
 * @param {function(): string} deps.botid
 * @param {function(): {mention: Function}} deps.push - lib/push.js
 * @param {function(string): Promise<string[]>} deps.shallowKeys - a node's keys
 * @param {function(...*): void} [deps.log]
 */
function createMentions(deps) {
  var log = deps.log || console.log;

  /** A member's uid from their name (any case), or null. */
  function uidFor(name) {
    var users = deps.users(), found = null;
    for (var uid in users) {
      if (Object.prototype.hasOwnProperty.call(users, uid) && users[uid].username && users[uid].username.toLowerCase() == name) found = uid;
    }
    return found;
  }

  /** Everyone a message @names, by uid (each once, in order). */
  function named(txt) {
    var out = [], m;
    MENTION_RE.lastIndex = 0;
    while ((m = MENTION_RE.exec(String(txt || "")))) {
      var name = m[1].toLowerCase();
      if (name == "everyone") continue;
      var uid = uidFor(name);
      if (uid && out.indexOf(uid) === -1) out.push(uid);
    }
    return out;
  }

  /** Who wrote the message a reply answers (null: none, gone, or not a reply). */
  function repliedTo(chatData) {
    var id = chatData.replyTo;
    if (typeof id !== "string" || !SAFE_KEY.test(id)) return Promise.resolve(null);
    return deps.db().ref("chatData/" + id + "/id").once("value")
      .then(function(snap) { return typeof snap.val() === "string" ? snap.val() : null; })
      .catch(function() { return null; });
  }

  /** File one mention (unless either has blocked the other), then push it. */
  function fileFor(target, chatID, chatData, fromName, reply) {
    var users = deps.users(), db = deps.db();
    if (!target || target == chatData.id || !users[target] || users[target].hostbot) return Promise.resolve();
    return Promise.all([
      db.ref("blocks/" + target + "/" + chatData.id).once("value"),
      db.ref("blocks/" + chatData.id + "/" + target).once("value")
    ]).then(function(blocked) {
      if (blocked[0].val() || blocked[1].val()) return;
      var entry = { from: fromName, fromId: chatData.id, txt: chatData.txt, time: chatData.time || Date.now(), read: false };
      if (reply) entry.reply = true;
      return db.ref("mentions/" + target + "/" + chatID).set(entry).then(function() {
        deps.push().mention(target, chatID, chatData, fromName, reply);
      });
    }).catch(function(err) {
      log("mention error:", err && err.message);
    });
  }

  /**
   * A chat message: its @names, and the writer of the message it replies to.
   * @returns {Promise} settles once each is filed (never rejects)
   */
  function file(chatID, chatData, fromName) {
    if (chatData.botCmd || !chatData.id || chatData.id == deps.botid()) return Promise.resolve();
    var targets = named(chatData.txt);
    var done = targets.map(function(uid) { return fileFor(uid, chatID, chatData, fromName, false); });
    done.push(repliedTo(chatData).then(function(uid) {
      // an @name already filed it; a reply to yourself or the bot files nothing
      if (uid && targets.indexOf(uid) === -1) return fileFor(uid, chatID, chatData, fromName, true);
    }));
    return Promise.all(done);
  }

  /**
   * Drop mentions older than 30 days (only the old ones are read: who has
   * mentions, then each person's mentions older than that through the time index).
   */
  function prune() {
    var cutoff = Date.now() - KEEP_MS;
    var ref = deps.db().ref("mentions");
    return deps.shallowKeys("mentions").then(function(people) {
      return Promise.all(people.map(function(uid) {
        return ref.child(uid).orderByChild("time").endAt(cutoff).once("value").then(function(snap) {
          var updates = {};
          snap.forEach(function(item) {
            updates[uid + "/" + item.key] = null;
          });
          return updates;
        });
      }));
    }).then(function(perPerson) {
      var updates = Object.assign.apply(null, [{}].concat(perPerson));
      if (Object.keys(updates).length) return ref.update(updates);
    }).catch(function(err) {
      log("mention prune error:", err && err.message);
    });
  }

  return { file: file, prune: prune, named: named };
}

module.exports = { createMentions: createMentions };
