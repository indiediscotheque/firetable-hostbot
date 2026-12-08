// Rookie cards on Indie Discotheque's social media, for those who ask: a DJ
// who turned on "Share my rookie card" (users/<uid>/shareRookie, the site's
// settings) and whose name is public (publicName isn't false) has their rookie
// card put in rookieShare/<card id> (public), where the social posting
// (firetable-user tools/social, the "rookie" kind) picks it up. Turning it on
// after the card printed shares it then, if it's from the last 14 days;
// turning it off (or hiding their name) takes back what isn't posted yet.
// Nobody's card is shared without their say-so.
"use strict";

var RECENT = 14 * 86400000;

function wants(u) {
  return !!(u && u.shareRookie === true && u.publicName !== false);
}

/**
 * @param {Object} room - app.js's room: users
 * @param {Object} deps
 * @param {function(): Object} deps.db
 * @param {function(): number} deps.now
 * @param {function(...*): void} [deps.log]
 */
function createRookieShare(room, deps) {
  var log = deps.log || console.log;

  function share(id, card) {
    var entry = JSON.parse(JSON.stringify({
      card: id, djid: card.djid, name: ((room.users || {})[card.djid] || {}).username || card.djname || "",
      title: card.title || "", artist: card.artist || "", image: card.image || null, cardnum: card.cardnum || 0,
      date: card.date || deps.now(), colors: card.colors || null
    }));
    return deps.db().ref("rookieShare/" + id).set(entry).then(function() {
      log("rookie share: " + id + " for " + card.djid);
    }, function(err) {
      log("rookie share: couldn't share " + id + " (" + (err && err.message) + ")");
    });
  }

  /** Take back a DJ's shared rookie card. */
  function unshare(uid) {
    return deps.db().ref("rookieShare").once("value").then(function(snap) {
      var updates = {};
      snap.forEach(function(c) { if ((c.val() || {}).djid === uid) updates[c.key] = null; });
      if (Object.keys(updates).length) return deps.db().ref("rookieShare").update(updates);
    }).catch(function(err) {
      log("rookie share: couldn't take back " + uid + "'s (" + (err && err.message) + ")");
    });
  }

  /** Their rookie card, if it's recent: share it. */
  function shareLatest(uid) {
    return deps.db().ref("cards").orderByChild("djid").equalTo(uid).once("value").then(function(snap) {
      /** @type {{id: string, card: Object}|null} */
      var found = null;
      snap.forEach(function(c) { if ((c.val() || {}).rookie) found = { id: c.key, card: c.val() }; });
      if (found && deps.now() - (found.card.date || 0) <= RECENT) return share(found.id, found.card);
    }).catch(function(err) {
      log("rookie share: couldn't look for " + uid + "'s rookie card (" + (err && err.message) + ")");
    });
  }

  return {
    /** A card was printed: share it if it's a rookie card whose DJ asked. */
    printed: function(card, id) {
      if (card && card.rookie && id && wants((room.users || {})[card.djid])) return share(id, card);
      return null;
    },
    /** A member's profile changed: they turned sharing on or off. */
    userChanged: function(uid, before, after) {
      var was = wants(before), now = wants(after);
      if (was === now) return null;
      return now ? shareLatest(uid) : unshare(uid);
    }
  };
}

module.exports = { createRookieShare: createRookieShare };
