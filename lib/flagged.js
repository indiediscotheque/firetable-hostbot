// The flagged tracks of one list, and nothing else, for the swap search
// (lib/swaps.js): an indexed query on flagged/date (the database's REST API,
// signed in as the bot). Without the index (firebase-rules.json not
// published) the database would send whole playlists, so this refuses
// (err.noIndex) and the run stops instead. Other REST trouble falls back to
// the same query through Firebase.
"use strict";

/** The query through Firebase: [{key, track}], oldest flag first. */
function throughSdk(ref) {
  return ref.orderByChild("flagged/date").startAt(1).once("value").then(function(snap) {
    var out = [];
    snap.forEach(function(c) { out.push({ key: c.key, track: c.val() }); });
    return out;
  });
}

/** A list's path inside the database ("queues/<uid>/<list>"). */
function pathOf(ref) {
  return decodeURIComponent(ref.toString().slice(ref.root.toString().length).replace(/^\/+/, ""));
}

/**
 * @param {Object} deps
 * @param {function(): (Object|null)} deps.user - the signed-in bot (firebase.auth().currentUser)
 * @param {string} [deps.dbUrl] - the database's address (FIREBASE_DB); without it, Firebase only
 * @param {function(URL, Object): Promise<{status: number, body: *, json: *}>} deps.http - lib/http.js
 * @returns {function(Object): Promise<Array<{key: string, track: Object}>>} a list's ref -> its flagged tracks
 */
function createFlagged(deps) {
  return function flagged(ref) {
    var user = deps.user();
    if (!user || !deps.dbUrl) return throughSdk(ref);
    return user.getIdToken().then(function(token) {
      var url = new URL(deps.dbUrl);
      url.pathname = url.pathname.replace(/\/?$/, "/") + pathOf(ref) + ".json";
      url.searchParams.set("orderBy", JSON.stringify("flagged/date"));
      url.searchParams.set("startAt", "1");
      url.searchParams.set("auth", token);
      return deps.http(url, { timeout: 30000 });
    }).then(function(res) {
      if (res.status === 400 && /index not defined/i.test(String(res.body))) {
        throw Object.assign(new Error("no index on flagged/date"), { noIndex: true });
      }
      if (res.status !== 200) return throughSdk(ref);
      var data = res.json && typeof res.json === "object" ? res.json : {};
      return Object.keys(data).sort().map(function(k) { return { key: k, track: data[k] }; });
    }, function() { return throughSdk(ref); });
  };
}

module.exports = { createFlagged: createFlagged };
