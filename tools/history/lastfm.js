// Last.fm for the play history: the room's scrobbles (user.getrecenttracks),
// how Last.fm spells artists (artist.getcorrection), and the one caller every
// other Last.fm lookup goes through (lastfmCall), which waits out busy answers
// and remembers refusals that trying again won't change.
var store = require("./store");
var fb = require("./firebase");
var tags = require("../../lib/tags");

var LASTFM_API = "https://ws.audioscrobbler.com/2.0/";

// Answers that trying again won't change: 10 a bad key, 26 a suspended one,
// 33 a method Last.fm now keeps for Pro subscribers (user.getrecenttracks,
// since December 2026). Kept for the run, so a loop over thousands of songs
// asks once and the rest fail at once, without a request each.
var REFUSED = [10, 26, 33];
var refusedNow = new Map();

/** True when Last.fm refused this for good (no key, or a Pro-only method). */
function lastfmRefused(e) {
  return !!(e && REFUSED.indexOf(e.code) !== -1);
}

async function lastfmCall(params, apiKey) {
  var known = refusedNow.get(params.method) || refusedNow.get("*");
  if (known) throw known;
  var url = new URL(LASTFM_API);
  Object.keys(params).forEach(function(k) { if (params[k] != null) url.searchParams.set(k, params[k]); });
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("format", "json");
  for (var attempt = 0; ; attempt++) {
    try {
      var res = await fetch(url, { headers: { "User-Agent": "firetable-history/1.0" }, signal: AbortSignal.timeout(30000) });
      var j = await res.json().catch(function() { return null; });
      if (j && j.error) {
        // 29 rate limit, 8/16 temporary, 11 offline: wait and try again
        if ([8, 11, 16, 29].indexOf(j.error) !== -1 && attempt < 8) { await fb.sleep(2000 * Math.pow(2, Math.min(attempt, 5))); continue; }
        var err = Object.assign(new Error("Last.fm error " + j.error + ": " + j.message), { code: j.error });
        // a bad or suspended key refuses every method; Pro only the one
        if (lastfmRefused(err)) refusedNow.set(j.error === 33 ? params.method : "*", err);
        throw err;
      }
      if (!res.ok || !j) throw new Error("Last.fm answered " + res.status);
      return j;
    } catch (e) {
      if (e.code || attempt >= 8) throw e;
      await fb.sleep(2000 * Math.pow(2, Math.min(attempt, 5)));
    }
  }
}

/**
 * Download every scrobble of a Last.fm user, 200 at a time. Safe to stop: it
 * carries on from the same page next time, and later runs only fetch what's
 * new. About 5,000 pages per million scrobbles (~25 minutes).
 */
async function fetchLastfm(db, apiKey, user, log) {
  if (!apiKey || !user) throw new Error("needs LASTFM_APIKEY and a Last.fm user (LASTFM_USERNAME or --user)");
  var key = "lastfm:" + user.toLowerCase();
  var st = store.getState(db, key) || {};
  if (!st.running) st = { running: true, to: Math.floor(Date.now() / 1000), from: st.done_to ? st.done_to + 1 : null, page: 1, done_to: st.done_to || null };
  var source = "lastfm:" + user.toLowerCase();
  var started = Date.now();
  var startPage = st.page;
  for (;;) {
    var j = await lastfmCall({ method: "user.getrecenttracks", user: user, limit: 200, page: st.page, to: st.to, from: st.from }, apiKey);
    var rt = j.recenttracks || {};
    var list = [].concat(rt.track || []);
    var attr = rt["@attr"] || {};
    var pages = Number(attr.totalPages) || 0;
    store.tx(db, function() {
      var w = store.obsWriter(db);
      list.forEach(function(t) {
        if (!t.date || (t["@attr"] && t["@attr"].nowplaying)) return;
        var artist = t.artist && (t.artist["#text"] || t.artist.name);
        var uts = Number(t.date.uts);
        var extra = {};
        if (t.artist && t.artist.mbid) extra.amb = t.artist.mbid;
        if (t.mbid) extra.tmb = t.mbid;
        if (t.album && t.album["#text"]) extra.album = t.album["#text"];
        w.add({ source: source, ref: uts + "|" + artist + "|" + t.name, artist: artist, title: t.name, role: "play", at: uts * 1000, weight: 1, extra: extra });
      });
      st.page++;
      st.pages = pages;
      store.setState(db, key, st);
    });
    if (st.page % 25 === 0 || st.page > pages) {
      var rate = (st.page - startPage) / ((Date.now() - started) / 1000);
      var left = Math.max(0, pages - st.page + 1);
      log("  " + user + ": page " + Math.min(st.page - 1, pages) + "/" + pages + (left && rate ? " (about " + Math.ceil(left / rate / 60) + " min left)" : ""));
    }
    if (st.page > pages || !list.length) break;
    await fb.sleep(250); // Last.fm asks for no more than 5 calls a second
  }
  store.setState(db, key, { done_to: st.to });
  return db.prepare("SELECT count(*) n FROM obs WHERE source = ?").get(source).n;
}

/**
 * Ask Last.fm how it spells the room's artists ("beyonce" -> "Beyoncé",
 * "FOALS" -> "Foals"), most-played first. Answers are kept, so this can be
 * stopped and re-run; reconcile uses them to join artist spellings.
 */
async function enrichArtists(db, apiKey, limit, log) {
  if (!apiKey) throw new Error("needs LASTFM_APIKEY");
  var seen = new Set(db.prepare("SELECT query FROM lookups WHERE kind = 'artist'").all().map(function(r) { return r.query; }));
  var names = db.prepare(`SELECT artist, count(*) n FROM obs WHERE artist IS NOT NULL GROUP BY artist ORDER BY n DESC`).all();
  var byKey = new Map();
  names.forEach(function(r) {
    tags.splitArtists(tags.parse(r.artist, "x").artist).forEach(function(a) {
      var k = tags.artistKeyOf(a);
      var cur = byKey.get(k);
      if (!cur) byKey.set(k, { name: a, n: r.n });
      else cur.n += r.n;
    });
  });
  var todo = Array.from(byKey.values()).filter(function(x) { return !seen.has(x.name); }).sort(function(a, b) { return b.n - a.n; }).slice(0, limit);
  var ins = db.prepare("INSERT OR REPLACE INTO lookups (kind, query, result, fetched_at) VALUES ('artist', ?, ?, ?)");
  log("asking Last.fm about " + todo.length + " artists...");
  for (var i = 0; i < todo.length; i++) {
    var result = null;
    try {
      var j = await lastfmCall({ method: "artist.getcorrection", artist: todo[i].name }, apiKey);
      var corr = j.corrections && j.corrections.correction;
      corr = Array.isArray(corr) ? corr[0] : corr;
      if (corr && corr.artist && corr.artist.name) result = { name: corr.artist.name, mbid: corr.artist.mbid || null };
    } catch (e) {
      if (lastfmRefused(e)) { log("  Last.fm refused: " + e.message); return i; }
      if (e.code !== 6) log("  " + todo[i].name + ": " + e.message);
    }
    ins.run(todo[i].name, result ? JSON.stringify(result) : null, Date.now());
    if ((i + 1) % 200 === 0) log("  " + (i + 1) + "/" + todo.length);
    await fb.sleep(220);
  }
  return todo.length;
}

module.exports = { lastfmCall: lastfmCall, lastfmRefused: lastfmRefused, fetchLastfm: fetchLastfm, enrichArtists: enrichArtists };
