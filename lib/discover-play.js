// Discover's playable links: what the site plays for each song Discover shows.
//
// Every song in Discover (the library's pages, the song search, the charts,
// new releases and the year-end countdown's lists) links to one upload.
// Discover plays the best working copy of the song there is, in this order
// (the owner, December 10, 2026):
//   1. its YouTube Music audio track (the lookup's, or another upload of the
//      song the room has played that is one);
//   2. a SoundCloud upload that plays in full, never a Go+ preview (the
//      song's own, or one the room has played);
//   3. a YouTube video: the song's own when it plays; when it's broken, the
//      artist's video, then another upload the room has played.
// A working music video is swapped for a SoundCloud copy that plays in full;
// a working SoundCloud upload is only ever swapped for an audio track. With no
// working copy anywhere the link stays as it is, and the song is looked up
// again a week later, until one turns up.
//
//   discover/play/<type><cid>   public: what Discover plays instead of that
//                               upload: {t: type, c: cid, k: "a" audio track |
//                               "v" video | "s" SoundCloud, at, u?: SoundCloud
//                               page, i?: SoundCloud artwork}. None: the upload
//                               itself (it's the song's audio track, or nothing
//                               better plays)
//   discoverCache/play/<type><cid>  bot only: when it was checked and looked
//                               up ("at|problem|audio|seconds|looked|to")
//
// How songs are looked up: the swap search's lookup (lib/swaps.js), free
// sources only, sharing its saved answers (swapCache, 30 days) and its pace.
// Checks that an upload plays: the same rules the bot uses before every song
// (lib/checks.js); YouTube's at 1 unit per 50, SoundCloud's one at a time.
//
// What it costs: a pass every hour (DISCOVER_PLAY_MINUTES) checks the songs
// not checked for a week, most played first (DISCOVER_PLAY_CHECKS a pass,
// 2,500 by default: 50 units), and looks up DISCOVER_PLAY_SONGS (150) of
// those that aren't a working audio track (a unit more for a song the room has
// played other YouTube uploads of). Passes wait while the nightly swap
// run is going. The song index is read when the library is republished
// (weekly), the charts, new releases and the countdown's lists every 6 hours.
// A restart reads none of it again (it's on disk, lib/disk-copy.js): the song
// index while songsHash is the same, the records and links while the stamp
// the bot writes with each save (discoverCache/playStamp) is the same.
// The countdown's songs come first: every year's list is a page of its own in
// Discover all year round (the site's js/discover-countdown.js), and its
// oldest years' uploads are the likeliest to have broken.
"use strict";
var checks = require("./checks");
var swaps = require("./swaps");

var DAY = 86400000;
var RECHECK_MS = 7 * DAY;
var EXTRAS_MS = 6 * 3600 * 1000;
var STAMP = "discoverCache/playStamp"; // which save the copy on disk is (lib/disk-copy.js)
var KEY = /^[12][A-Za-z0-9_-]{1,64}$/;

/** An upload's key ("1" + YouTube id, "2" + SoundCloud id), or null when it can't be one. */
function keyOf(type, cid) {
  var k = (Number(type) === 2 ? "2" : "1") + String(cid == null ? "" : cid);
  return KEY.test(k) ? k : null;
}

/** A progress record as saved: "at|problem|audio|seconds|looked|to". */
function packRecord(r) {
  return [r.at || 0, r.p == null ? -1 : r.p, r.a ? 1 : 0, r.d || 0, r.lk || 0, r.to || ""].join("|");
}
function unpackRecord(s) {
  var p = String(s || "").split("|");
  if (p.length < 6) return null;
  return { at: Number(p[0]) || 0, p: Number(p[1]), a: p[2] === "1", d: Number(p[3]) || 0, lk: Number(p[4]) || 0, to: p[5] || "" };
}

/** "Artist - Title" (or the title alone). */
function nameOf(a, t) {
  a = String(a || "").trim();
  t = String(t || "").trim();
  return a && t ? a + " - " + t : t;
}

/**
 * The songs in anything Discover publishes (a chart, new releases): every
 * object with a cid and a title, however deep. [{key, type, cid, name}]
 */
function rowsIn(value, out, depth) {
  out = out || [];
  if (!value || typeof value !== "object" || (depth || 0) > 6) return out;
  if (value.cid != null && typeof (value.t || value.title) === "string") {
    var key = keyOf(value.type || 1, value.cid);
    var name = nameOf(value.a || value.artist, value.t || value.title);
    if (key && name) out.push({ key: key, type: Number(key.charAt(0)), cid: key.slice(1), name: name });
    return out;
  }
  Object.keys(value).forEach(function(k) { rowsIn(value[k], out, (depth || 0) + 1); });
  return out;
}

/** The rows of the song index (discover/lib/songs/<n>: [artist, title, type, cid, plays]), as songs. */
function indexSongs(chunks) {
  var out = [];
  chunks.forEach(function(rows) {
    (Array.isArray(rows) ? rows : Object.values(rows || {})).forEach(function(r) {
      if (!Array.isArray(r)) return;
      var key = keyOf(r[2], r[3]);
      var name = nameOf(r[0], r[1]);
      if (key && name) out.push({ key: key, type: Number(key.charAt(0)), cid: key.slice(1), name: name });
    });
  });
  return out;
}

/** What Discover plays for an upload, as published. */
function entryOf(rep, at) {
  var e = { t: rep.t, c: String(rep.c), k: rep.k, at: at };
  if (rep.u) e.u = String(rep.u).slice(0, 500);
  if (rep.i) e.i = String(rep.i).slice(0, 500);
  return e;
}

/** One line on a pass, for the log and !links. */
function summary(s) {
  if (!s) return "no pass yet.";
  var to = s.toAudio + s.toSoundcloud + s.toVideo + s.toRoom;
  var parts = [s.checked + " checked (" + s.broken + " can't play, " + s.notAudio + " not an audio track)",
    s.looked + " looked up", to + " now play another copy (" + s.toAudio + " YouTube Music, " + s.toSoundcloud + " SoundCloud, " +
    s.toVideo + " the artist's video, " + s.toRoom + " another room upload)"];
  if (s.stillBroken) parts.push(s.stillBroken + " still have no working copy");
  if (s.waiting) parts.push(s.waiting + " wait for the next pass");
  if (s.cleared) parts.push(s.cleared + " links cleared");
  var out = parts.join(", ") + "; " + s.units + " YouTube units";
  if (s.stopped) out += "; " + s.stopped;
  return out + ".";
}

// ------------------------------------------------------------------ state
// One job's context: deps, what's saved (progress records, published links),
// the songs Discover shows, and the writes waiting for the end of a pass.

function readPath(ctx, path) {
  return ctx.deps.db.ref(path).once("value").then(function(s) { return s.val(); });
}
function opt(ctx, name, fallback) { return ctx.deps[name] > 0 ? ctx.deps[name] : fallback; }
function nowOf(ctx) { return (ctx.deps.now || Date.now)(); }
function addNote(s, note) { s.stopped = (s.stopped ? s.stopped + "; " : "") + note; }
function each(list, fn) {
  return list.reduce(function(p, x) { return p.then(function() { return fn(x); }); }, Promise.resolve());
}

function setRecord(ctx, key, r) {
  ctx.records.set(key, r);
  ctx.pending.rec[key] = packRecord(r);
}
/** Publish (or clear) what Discover plays for an upload; true when it changed. */
function setPublic(ctx, key, entry) {
  var was = ctx.published.get(key);
  if (!entry && !was) return false;
  if (entry && was && Number(was.t) === entry.t && String(was.c) === entry.c && was.k === entry.k) return false;
  if (entry) ctx.published.set(key, entry); else ctx.published.delete(key);
  ctx.pending.pub[key] = entry || null;
  return true;
}

/** Fill the records and links from what's saved (in the database, or the copy on disk). */
function fillSaved(ctx, records, published) {
  ctx.records = new Map();
  ctx.published = new Map();
  Object.keys(records || {}).forEach(function(k) { var r = unpackRecord(records[k]); if (r) ctx.records.set(k, r); });
  Object.keys(published || {}).forEach(function(k) { if (published[k] && published[k].c != null) ctx.published.set(k, published[k]); });
}

/**
 * What's saved: the progress records and the published links, read once. A
 * restart reads them from the copy on disk when its stamp is the one the
 * database holds (discoverCache/playStamp, a few bytes), else from the database.
 */
function loadSaved(ctx) {
  if (ctx.records) return Promise.resolve();
  var kept = ctx.disk.saved ? ctx.disk.saved.read() : undefined;
  var stamp = kept && kept.stamp ? readPath(ctx, STAMP).catch(function() { return null; }) : Promise.resolve(null);
  return stamp.then(function(st) {
    if (kept && st && kept.stamp === st) {
      ctx.stamp = st;
      fillSaved(ctx, kept.records, kept.published);
      return;
    }
    return Promise.all([readPath(ctx, "discoverCache/play").catch(function() { return null; }), readPath(ctx, "discover/play")]).then(function(got) {
      fillSaved(ctx, got[0], got[1]);
    });
  });
}

// ------------------------------------------------------------------ songs
// The countdown's lists, the charts and new releases first, then the song
// index (every song the library's pages show, most played first).

/** The song index, when the library was republished since it was read. True when it was read. */
function loadIndex(ctx) {
  var uni = ctx.uni;
  return readPath(ctx, "discover/lib/meta").then(function(meta) {
    var hash = meta && meta.songsHash;
    var n = Math.ceil((Number(meta && meta.songs) || 0) / 5000);
    if (!hash || hash === uni.hash) return false;
    // after a restart: the copy on disk, when it's of this index
    var kept = ctx.disk.index ? ctx.disk.index.read() : undefined;
    if (kept && kept.hash === hash && Array.isArray(kept.index)) {
      uni.index = kept.index;
      uni.hash = hash;
      return true;
    }
    var chunks = [];
    for (var i = 0; i < n; i++) chunks.push(i);
    return Promise.all(chunks.map(function(i) { return readPath(ctx, "discover/lib/songs/" + i); })).then(function(rows) {
      uni.index = indexSongs(rows);
      uni.hash = hash;
      if (ctx.disk.index) ctx.disk.index.write({ hash: hash, index: uni.index });
      return true;
    });
  });
}
function latestChart(ctx, period) {
  return readPath(ctx, "discover/chartIds/" + period).then(function(ids) {
    var last = Object.keys(ids || {}).sort().pop();
    return last ? readPath(ctx, "discover/charts/" + period + "/" + last) : null;
  });
}
/** Every year's countdown list (countdown/years/<year>: its ranks and bonus songs), newest year first, each by rank. */
function countdownRows(years) {
  return Object.keys(years || {}).filter(function(y) { return /^\d{4}$/.test(y); }).sort().reverse().map(function(y) {
    var year = years[y] || {};
    var ranks = Object.keys(year).filter(function(k) { return /^\d+$/.test(k); }).sort(function(a, b) { return Number(a) - Number(b); });
    return ranks.map(function(k) { return year[k]; }).concat([year.bonus]);
  });
}
function loadExtras(ctx) {
  var uni = ctx.uni;
  if (uni.extrasAt && nowOf(ctx) - uni.extrasAt < EXTRAS_MS) return Promise.resolve();
  return Promise.all([readPath(ctx, "countdown/years").catch(function() { return null; }), latestChart(ctx, "week"), latestChart(ctx, "month"), latestChart(ctx, "year"),
    readPath(ctx, "discover/charts/all/all"), readPath(ctx, "discover/new")]).then(function(got) {
    uni.extras = rowsIn([countdownRows(got[0])].concat(got.slice(1)));
    uni.extrasAt = nowOf(ctx);
  });
}
function loadSongs(ctx) {
  return Promise.all([loadIndex(ctx), loadExtras(ctx)]).then(function(got) {
    var seen = new Set();
    ctx.uni.list = ctx.uni.extras.concat(ctx.uni.index).filter(function(e) {
      if (seen.has(e.key)) return false;
      seen.add(e.key);
      return true;
    });
    ctx.state.songs = ctx.uni.list.length;
    if (got[0]) prune(ctx, seen);
  });
}
/** A new song index: links and records of uploads Discover no longer shows go. */
function prune(ctx, shown) {
  var gone = 0;
  ctx.published.forEach(function(e, k) { if (!shown.has(k) && setPublic(ctx, k, null)) gone++; });
  ctx.records.forEach(function(r, k) {
    if (shown.has(k)) return;
    ctx.records.delete(k);
    ctx.pending.rec[k] = null;
  });
  if (gone) ctx.log("discover links: " + gone + " links for songs Discover no longer shows cleared");
}

// ------------------------------------------------------------------ checks
// Does each upload play here, and is it a YouTube Music audio track?

function checkYouTube(ctx, list, s) {
  var ids = list.map(function(e) { return e.cid; });
  var chunks = [];
  for (var i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
  var out = {};
  return each(chunks, function(chunk) {
    if (s.ytDown) return;
    s.units++;
    return ctx.deps.verify(chunk).then(function(res) {
      chunk.forEach(function(id) {
        var info = res[id];
        out[id] = { p: info ? info.problem : 2, a: !!(info && info.audio), d: Math.round((info && info.dur) || 0) };
      });
    }, function(err) {
      s.ytDown = true;
      addNote(s, "YouTube didn't answer (" + (err && err.message) + "), so some songs wait");
    });
  }).then(function() { return out; });
}
function scInfo(track) {
  return { p: checks.soundcloudProblem(track), a: false, d: Math.round((Number(track && (track.full_duration || track.duration)) || 0) / 1000) };
}
function checkSoundCloud(ctx, list, s) {
  var out = {};
  var fails = 0;
  return each(list, function(e) {
    if (fails >= 3) return;
    return ctx.deps.scStatus(e.cid).then(function(track) { out[e.cid] = scInfo(track); }, function() {
      if (++fails >= 3) addNote(s, "SoundCloud didn't answer, so some songs wait");
    }).then(function() { return ctx.wait(opt(ctx, "scDelayMs", 250)); });
  }).then(function() { return out; });
}
/** One upload's check, recorded: a change (it broke, or came back) is looked up again now. */
function recordCheck(ctx, e, info, s) {
  var t = nowOf(ctx);
  var was = ctx.records.get(e.key);
  var same = was && was.p === info.p && was.a === info.a;
  var r = { at: t, p: info.p, a: info.a, d: info.d || (was && was.d) || 0, lk: same ? was.lk : 0, to: same ? was.to : "" };
  s.checked++;
  if (info.p) s.broken++;
  else if (!info.a) s.notAudio++;
  if (!info.p && info.a) {
    // the song's own audio track, and it plays: nothing to play instead
    r.lk = t;
    r.to = "";
    if (setPublic(ctx, e.key, null)) s.cleared++;
  }
  setRecord(ctx, e.key, r);
}
/** The songs not checked for a week, most shown first: what each one's upload is now. */
function checkShown(ctx, s) {
  var t = nowOf(ctx);
  var due = ctx.uni.list.filter(function(e) { var r = ctx.records.get(e.key); return !r || t - r.at > RECHECK_MS; }).slice(0, opt(ctx, "maxChecks", 2500));
  var yt = due.filter(function(e) { return e.type === 1; });
  var sc = due.filter(function(e) { return e.type === 2; }).slice(0, 300);
  return Promise.all([checkYouTube(ctx, yt, s), checkSoundCloud(ctx, sc, s)]).then(function(got) {
    yt.concat(sc).forEach(function(e) {
      var info = got[e.type === 1 ? 0 : 1][e.cid];
      if (info) recordCheck(ctx, e, info, s);
    });
  });
}

// ------------------------------------------------------------------ lookups

function lookupItem(e, r, audio) {
  var it = { name: e.name, dur: r.d || 0, uploads: [{ type: e.type, cid: e.cid, live: audio && r.p === 0 && e.type === 1 }], audio: audio };
  // a video's length has its intro and outro: a looser match
  if (r.d && e.type === 1 && !r.a) it.slack = Math.max(45, r.d * 0.3);
  return it;
}
/** Look songs up (free sources only): null when the lookup couldn't run. */
function lookupAll(ctx, todo, audio, s) {
  if (!todo.length) return Promise.resolve(null);
  var items = todo.map(function(x) { return lookupItem(x.e, x.r, audio); });
  return Promise.resolve(ctx.deps.lookup(items, { paid: false, maxSearches: opt(ctx, "maxSearches", 150), maxDeep: opt(ctx, "maxDeep", 40) })).then(function(res) {
    if (!res) { addNote(s, "the song lookup didn't run"); return null; }
    s.units += (res.stats && res.stats.units) || 0;
    return res;
  });
}
/** Item i's first match of the kind wanted (audio: true / false), or null; x.wait when it wasn't looked up yet. */
function pickFrom(res, asks, x, audio) {
  var i = asks.indexOf(x);
  if (i === -1) return null;
  if (!res || !res.looked[i]) x.wait = true;
  if (!res) return null;
  return (res.picks[i] || []).filter(function(v) { return v.audio === audio && v.cid !== x.e.cid; })[0] || null;
}
function linkTo(ctx, x, rep, s, field) {
  x.r.to = keyOf(rep.t, rep.c) || "";
  x.r.lk = nowOf(ctx);
  setRecord(ctx, x.e.key, x.r);
  setPublic(ctx, x.e.key, entryOf(rep, nowOf(ctx)));
  s[field]++;
}
function stillPlays(ctx, entry) {
  var cid = String(entry.c);
  if (Number(entry.t) === 2) return ctx.deps.scStatus(cid).then(function(tr) { return !checks.soundcloudProblem(tr); }, function() { return true; });
  return ctx.deps.verify([cid]).then(function(res) { return !!(res[cid] && !res[cid].problem); }, function() { return true; });
}
// What Discover plays, best first: the song's YouTube Music audio track, a
// SoundCloud upload that plays in full (never a Go+ preview: lib/checks.js),
// then a YouTube video. A song's own upload ranks the same way, and nothing
// below it replaces it.
var RANK = { a: 1, s: 2, v: 3 };
var BROKEN = 9;
/** Where the song's own upload ranks, as it was last checked. */
function ownRank(x) {
  if (x.r.p) return BROKEN;
  if (x.e.type === 2) return RANK.s;
  return x.r.a ? RANK.a : RANK.v;
}
/** Where what's published for it ranks. */
function rankOf(entry) { return (entry && RANK[entry.k]) || BROKEN; }

/**
 * Nothing better: the upload stays (a working video or SoundCloud track, or
 * a broken link until a copy turns up), unless what Discover plays for it now
 * ranks above the upload and still plays.
 */
function settle(ctx, x, s) {
  var keep = ctx.published.get(x.e.key);
  if (keep && rankOf(keep) >= ownRank(x)) keep = null;
  return (keep ? stillPlays(ctx, keep) : Promise.resolve(false)).then(function(ok) {
    if (!ok) {
      if (setPublic(ctx, x.e.key, null)) s.cleared++;
      x.r.to = "";
      if (x.r.p) s.stillBroken++;
    }
    x.r.lk = nowOf(ctx);
    setRecord(ctx, x.e.key, x.r);
  });
}
/** The room's other uploads of the song: a SoundCloud one that plays in full, and the YouTube ones for roomYouTube. */
function roomCopies(ctx, x) {
  return Promise.resolve(ctx.deps.uploadsOf({ type: x.e.type, cid: x.e.cid })).then(function(list) {
    x.room = (list || []).filter(function(u) { return u.type === 1 && String(u.cid) !== x.e.cid; }).map(function(u) { return String(u.cid); }).slice(0, 50);
    var found = null;
    return each((list || []).filter(function(u) { return u.type === 2 && String(u.cid) !== x.e.cid; }).slice(0, 5), function(u) {
      if (found) return;
      return ctx.deps.scStatus(String(u.cid)).then(function(tr) {
        if (tr && !checks.soundcloudProblem(tr)) found = { t: 2, c: String(u.cid), k: "s", u: tr.permalink_url, i: tr.artwork_url };
      }, function() {});
    }).then(function() { return found; });
  }, function() { x.room = []; return null; });
}
/** The room's other YouTube uploads of the song that play here: an audio track first, else a video. */
function roomYouTube(ctx, x, s) {
  if (!x.room || !x.room.length) return Promise.resolve(null);
  s.units++;
  return ctx.deps.verify(x.room).then(function(res) {
    var ok = x.room.filter(function(c) { return res[c] && !res[c].problem; });
    var id = ok.filter(function(c) { return res[c].audio; })[0] || ok[0];
    return id ? { t: 1, c: id, k: res[id].audio ? "a" : "v" } : null;
  }, function() { return null; });
}
/**
 * No audio track turned up in the lookup. A SoundCloud upload that plays
 * stays as it is. A working video, or a broken link, tries the room's other
 * uploads: one that's an audio track, then a SoundCloud one that plays in
 * full; a working video stays when there's neither. A broken link then tries
 * the artist's video, then the room's other videos.
 */
function roomFirst(ctx, x, s, left) {
  if (ownRank(x) <= RANK.s) return settle(ctx, x, s);
  return roomCopies(ctx, x).then(function(sc) {
    return roomYouTube(ctx, x, s).then(function(yt) {
      if (yt && yt.k === "a") return linkTo(ctx, x, yt, s, "toAudio");
      if (sc) return linkTo(ctx, x, sc, s, "toSoundcloud");
      if (!x.r.p) return settle(ctx, x, s);
      x.roomVideo = yt;
      left.push(x);
    });
  });
}
function fallBack(ctx, list, s) {
  var left = [];
  return each(list, function(x) { return roomFirst(ctx, x, s, left); }).then(function() {
    var asks = left.filter(function(x) { return swaps.queryFor(x.e.name); });
    return lookupAll(ctx, asks, false, s).then(function(res) {
      return each(left, function(x) {
        var pk = pickFrom(res, asks, x, false);
        if (pk) return linkTo(ctx, x, { t: 1, c: pk.cid, k: "v" }, s, "toVideo");
        if (x.roomVideo) return linkTo(ctx, x, x.roomVideo, s, "toRoom");
        if (x.wait) { s.waiting++; return; }
        return settle(ctx, x, s);
      });
    });
  });
}
/**
 * The songs that aren't a working audio track and weren't looked up for a
 * week: their YouTube Music audio track, else the best working copy there is.
 */
function lookUp(ctx, s) {
  var t = nowOf(ctx);
  var todo = [];
  ctx.uni.list.some(function(e) {
    var r = ctx.records.get(e.key);
    if (r && r.p >= 0 && !(r.p === 0 && r.a) && (!r.lk || t - r.lk > RECHECK_MS)) todo.push({ e: e, r: r });
    return todo.length >= opt(ctx, "maxSongs", 150);
  });
  s.looked = todo.length;
  var asks = todo.filter(function(x) { return swaps.queryFor(x.e.name); });
  return lookupAll(ctx, asks, true, s).then(function(res) {
    var rest = [];
    todo.forEach(function(x) {
      var pk = pickFrom(res, asks, x, true);
      if (pk) return linkTo(ctx, x, { t: 1, c: pk.cid, k: "a" }, s, "toAudio");
      if (x.wait) { s.waiting++; return; }
      rest.push(x);
    });
    return fallBack(ctx, rest, s);
  });
}

// ------------------------------------------------------------------ saving
// Two writes a pass: the links, then the records.

/** Write one path's changes; resolves true when they're saved (or there were none). */
function flush(ctx, path, updates) {
  if (!Object.keys(updates).length) return Promise.resolve(true);
  if (!ctx.writable[path]) return Promise.resolve(false);
  return ctx.deps.db.ref(path).update(updates).then(function() { return true; }, function(err) {
    if (/permission/i.test((err && (err.code || err.message)) || "")) {
      ctx.writable[path] = false;
      ctx.log("discover links: the database rules don't allow " + path + " (publish firebase-rules.json); keeping it in memory until restart.");
    } else {
      ctx.log("discover links: couldn't save " + path + ":", err && err.message);
    }
    return false;
  });
}

/**
 * Save the pass's changes, then the copy on disk. A new stamp goes to the
 * database first: a restart between the two finds the copy's stamp out of
 * date and reads the database, never a copy older than what's saved there.
 */
function save(ctx) {
  var pub = ctx.pending.pub, rec = ctx.pending.rec;
  ctx.pending = { pub: {}, rec: {} };
  var changed = Object.keys(pub).length || Object.keys(rec).length;
  if (!ctx.disk.saved || !ctx.records || (!changed && ctx.stamp)) {
    return flush(ctx, "discover/play", pub).then(function() { return flush(ctx, "discoverCache/play", rec); });
  }
  var stamp = nowOf(ctx) + "-" + Math.random().toString(36).slice(2, 8);
  var stamped = ctx.writable["discoverCache/play"] ? ctx.deps.db.ref(STAMP).set(stamp).then(function() { return true; }, function() { return false; }) : Promise.resolve(false);
  return stamped.then(function(ok) {
    return flush(ctx, "discover/play", pub).then(function(a) {
      return flush(ctx, "discoverCache/play", rec).then(function(b) { return ok && a && b; });
    });
  }).then(function(ok) {
    if (!ok) return;
    ctx.stamp = stamp;
    var records = {}, published = {};
    ctx.records.forEach(function(r, k) { records[k] = packRecord(r); });
    ctx.published.forEach(function(e, k) { published[k] = e; });
    return ctx.disk.saved.write({ stamp: stamp, records: records, published: published });
  });
}

/** One pass: check what's due, look up what isn't a working audio track, save. */
function runPass(ctx) {
  var state = ctx.state;
  if (state.running) return Promise.resolve(null);
  state.running = true;
  var s = { checked: 0, broken: 0, notAudio: 0, looked: 0, toAudio: 0, toSoundcloud: 0, toVideo: 0, toRoom: 0,
    stillBroken: 0, waiting: 0, cleared: 0, units: 0, stopped: "" };
  var done = function(ok) {
    state.running = false;
    state.lastAt = nowOf(ctx);
    if (ctx.published) state.linked = ctx.published.size;
    if (ok) state.last = s;
  };
  return loadSaved(ctx).then(function() { return loadSongs(ctx); }).then(function() { return checkShown(ctx, s); })
    .then(function() { return lookUp(ctx, s); }).then(function() { return save(ctx); }).then(function() {
      done(true);
      if (s.checked || s.looked) ctx.log("discover links: " + summary(s));
      return s;
    }, function(err) {
      ctx.log("discover links: pass failed:", err && err.message);
      return (ctx.records ? save(ctx) : Promise.resolve()).then(function() { done(false); return null; });
    });
}

/**
 * @param {Object} deps
 *   db: firebase.database()
 *   verify(ids) -> Promise<{id: {problem, audio, dur}}>   (videos.list, ≤50; gone ids left out; rejects when YouTube can't answer)
 *   scStatus(cid) -> Promise<track|null>   (null: gone; rejects when SoundCloud can't answer)
 *   lookup(items, opts) -> Promise<{picks, looked, stats}|null>   (swapper.lookup)
 *   uploadsOf({type, cid}) -> Promise<[{type, cid}]>   (the room's other uploads of the song: siblings.all)
 *   busy() -> boolean   (the nightly swap run is going: wait)
 *   log(...), now() -> ms, wait(ms) -> Promise
 *   minutes, maxChecks, maxSongs, maxSearches, maxDeep, scDelayMs
 *   diskIndex, diskSaved: copies on disk (lib/disk-copy.js) of the song index and of what's saved, so a restart
 *   reads neither from the database while they're current
 */
function createDiscoverPlay(deps) {
  var ctx = {
    deps: deps,
    log: deps.log || function() {},
    wait: deps.wait || function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); },
    state: { running: false, last: null, lastAt: 0, songs: 0, linked: 0 },
    records: null,   // key -> progress record
    published: null, // key -> what Discover plays instead
    uni: { hash: null, index: [], extras: [], extrasAt: 0, list: [] },
    writable: { "discover/play": true, "discoverCache/play": true },
    pending: { pub: {}, rec: {} },
    disk: { index: deps.diskIndex || null, saved: deps.diskSaved || null },
    stamp: null      // the save the database and the copy on disk are of
  };
  return {
    pass: function() { return runPass(ctx); },
    /** Called every few minutes: a pass when one is due and the nightly swap run isn't going. */
    tick: function() {
      if (ctx.state.running || (deps.busy && deps.busy())) return Promise.resolve(null);
      if (ctx.state.lastAt && nowOf(ctx) - ctx.state.lastAt < opt(ctx, "minutes", 60) * 60 * 1000) return Promise.resolve(null);
      return runPass(ctx);
    },
    state: ctx.state
  };
}

module.exports = { createDiscoverPlay: createDiscoverPlay, keyOf: keyOf, packRecord: packRecord, unpackRecord: unpackRecord, rowsIn: rowsIn, indexSongs: indexSongs, countdownRows: countdownRows, summary: summary };
