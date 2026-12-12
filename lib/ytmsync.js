// The bot's "YOUTUBE MUSIC" playlist, kept in step with the official Indie
// Discotheque year playlists on YouTube Music. Each sync:
//   1. checks every YouTube track in the list can still play here (the same
//      rules the bot uses before every song, lib/checks.js)
//   2. replaces each broken track, in its place, with the same recording from
//      YouTube Music (audio tracks only; never a DJ-mixed compilation track),
//      looked up with every source the swap suggestions use (lib/swaps.js:
//      the room's history, the year playlists, YouTube Music, YouTube
//      playlists and searches, then a capped paid search). With no match it
//      stays in the list (flagged), for a later sync to try. A track flagged
//      automatically (codes 1-7) that YouTube says plays again is unflagged
//   3. adds every song from the year playlists that isn't in the list yet
//      (playable ones only, and no DJ-mixed compilation tracks)
//   4. swaps YouTube videos (music videos, "Official Audio" and fan uploads:
//      anything not from an "Artist - Topic" channel) for the same song's
//      YouTube Music audio track, in the list and coming in. With no audio
//      track yet the video stays, for a later sync to try again
//   5. removes duplicates: the same song (title, artists and version) within a
//      few seconds of the same length, or the same upload twice. The copy kept
//      is a YouTube Music track if there is one, the earliest that can play
//   6. shuffles the list
// Tracks someone flagged for a reason of their own (off-theme, low quality)
// are never changed or unflagged. Nothing outside this one playlist is changed.
// All the changes are saved together in one transaction, so a track the bot
// moves or flags meanwhile is never lost or duplicated.
//
// Cost: YouTube Music (the playlists and the searches) uses no API quota
// (lib/ytmusic.js). The YouTube Data API is used to check tracks can play:
// 1 unit per 50 tracks (about 600 units a sync for 30,000 tracks, of 10,000 a day).
"use strict";

var swaps = require("./swaps");

// The official Indie Discotheque year playlists (lib/year-playlists.js).
var SOURCES = require("./year-playlists");

// Flag codes that mean the file can't play (gone, private, blocked, not
// embeddable, age restricted, broken): those tracks get replaced. Any other
// flag (low quality 9, off-theme 10) is someone's call and is left alone.
var BROKEN_CODES = [1, 2, 3, 4, 5, 6, 7, 8];
// Flags set by a check (the bot's before a song, the site's playlist checker):
// cleared when YouTube says the track plays again, as the site does. 8 is a
// mod's "broken" and stays until the track is replaced.
var AUTO_CODES = [1, 2, 3, 4, 5, 6, 7];
var DAY = 24 * 60 * 60 * 1000;
var CACHE_DAYS = 30; // a song's YouTube Music search is reused this long (shared with swap suggestions)
var MEDIA_FIELDS = /^(?:flagged|swap|swappedFrom|img|url|duration|length|dur|time|seconds|msecs|ms|type|cid)$/;
var YT_ID = /^[A-Za-z0-9_-]{11}$/;

// ------------------------------------------------------------- helpers
// which songs, and what counts as the same one: lib/ytm-songs.js
var songs = require("./ytm-songs");
var playlistIdOf = songs.playlistIdOf;
var parseSources = songs.parseSources;
var isMixed = songs.isMixed;
var pushTime = songs.pushTime;
var nameOf = songs.nameOf;
var isTopic = songs.isTopic;
var channelArtist = songs.channelArtist;
var videoSlack = songs.videoSlack;
var identity = songs.identity;
var sameSong = songs.sameSong;
var bySong = songs.bySong;
var firstCopy = songs.firstCopy;
var shuffle = songs.shuffle;
var duplicates = songs.duplicates;
// the run in words: lib/ytm-summary.js
var words = require("./ytm-summary");
var summary = words.summary;
var brief = words.brief;

// ---------------------------------------------------------------- runner

/**
 * @param {Object} deps
 *   db: firebase.database(); botid() -> the bot's uid
 *   shallowKeys(path) -> Promise<string[]>
 *   videos(ids) -> Promise<{id: {problem, dur, title, channel}}>   (≤50 ids, 1 unit; rejects when YouTube can't answer)
 *   playlist(id) -> Promise<{title, tracks: [{cid, title, artist, album, dur}]}>   (ytmusic.playlistTracks)
 *   playlistItems(id) -> Promise<string[]>   (optional: the Data API's list of a playlist, when YouTube Music can't answer)
 *   search(query) -> Promise<{songs, any}>   (ytmusic.searchSongs)
 *   lookup(items, opts) -> Promise<{picks, looked, stats}>   (optional: swapper.lookup, every
 *                 source the swap suggestions use; without it only `search` is used)
 *   log, now, wait, random
 *   listName ("YOUTUBE MUSIC"), sources ([{year, id}]), dupeSeconds (3),
 *   maxSearches (per sync), maxDeep (songs per sync looked up on artist / album pages and
 *   in Apple's catalog), delayMs (between searches), shuffle (true)
 */
function createSync(deps) {
  var db = deps.db;
  var log = deps.log || function() {};
  var now = deps.now || Date.now;
  var wait = deps.wait || function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); };
  var listName = String(deps.listName || "YOUTUBE MUSIC").trim();
  var sources = (deps.sources || SOURCES).slice().sort(function(a, b) { return (a.year || 9999) - (b.year || 9999); });
  var tol = deps.dupeSeconds == null ? 3 : Number(deps.dupeSeconds);
  var state = { running: false, last: null, startedAt: 0, listId: null, step: "" };
  var cacheWritable = true;
  var stateWritable = true;

  var norm = function(s) { return String(s || "").replace(/\s+/g, " ").trim().toLowerCase(); };

  // The bot's playlist with that name (made if it doesn't exist).
  var findList = function() {
    var uid = deps.botid();
    if (!uid) return Promise.reject(new Error("not signed in yet"));
    var named = function(id) {
      return db.ref("playlists/" + uid + "/" + id + "/name").once("value").then(function(s) { return norm(s.val()) === norm(listName); });
    };
    var known = state.listId ? named(state.listId).then(function(ok) { return ok ? state.listId : null; }) : Promise.resolve(null);
    return known.then(function(id) {
      if (id) return { id: id };
      return deps.shallowKeys("playlists/" + uid).then(function(ids) {
        return ids.reduce(function(p, lid) {
          return p.then(function(found) { return found || named(lid).then(function(ok) { return ok ? lid : null; }); });
        }, Promise.resolve(null));
      }).then(function(found) {
        if (found) return { id: found };
        var ref = db.ref("playlists/" + uid).push();
        log("youtube music: the bot has no playlist called \"" + listName + "\", so it's made now");
        return ref.set({ name: listName }).then(function() { return { id: ref.key, created: true }; });
      });
    }).then(function(l) {
      state.listId = l.id;
      l.ref = db.ref("playlists/" + uid + "/" + l.id + "/list");
      return l;
    });
  };

  // The bot's list is read whole every day, and only the bot changes it. A
  // listener kept on it holds it in the database client between syncs (the
  // bot's own changes cost no download), so each day's read is answered from
  // memory instead of downloading the whole list again: the database bills
  // what it sends. It's put on by the first sync after a start, not when the
  // bot finds the list at start: a restart (one on every merge) that comes
  // before the day's sync would otherwise download the list for nothing.
  // YTMUSIC_KEEP_LIST=false (deps.keepList) reads it each day.
  var kept = null; // {ref, fn}
  var keepList = function(ref) {
    if (deps.keepList === false || typeof ref.on !== "function") return;
    var path = ref.toString();
    if (kept && kept.path === path) return;
    if (kept) kept.ref.off("value", kept.fn);
    var fn = function() {};
    kept = { ref: ref, fn: fn, path: path };
    ref.on("value", fn, function(err) {
      log("youtube music: couldn't keep the playlist in memory (" + (err && err.message) + "); reading it each day");
      kept = null;
    });
  };

  // YouTube's answer for many videos, 50 a call. Rejects when it can't answer.
  var videosAll = function(ids, stats) {
    var out = {};
    var seen = new Set();
    var todo = ids.filter(function(id) {
      if (!YT_ID.test(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    var batches = [];
    for (var i = 0; i < todo.length; i += 50) batches.push(todo.slice(i, i + 50));
    return batches.reduce(function(p, b) {
      return p.then(function() {
        stats.units++;
        return deps.videos(b).then(function(res) { Object.assign(out, res); });
      });
    }, Promise.resolve()).then(function() { return out; });
  };

  // A song's YouTube Music matches (the swap suggestions' search, shared with
  // them through swapCache): the same recording, best first, no DJ mixes.
  var readCache = function(id) {
    return db.ref("swapCache/" + id).once("value").then(function(s) { return s.val(); }, function() { return null; });
  };
  var writeCache = function(id, val) {
    if (!cacheWritable) return Promise.resolve();
    return db.ref("swapCache/" + id).set(val).catch(function(err) {
      cacheWritable = false;
      log("youtube music: couldn't save searches in swapCache (" + err.message + "); publish firebase-rules.json");
    });
  };
  // Videos (job.loose) are ranked without their length, which often includes
  // an intro, and cached apart from the swap suggestions' strict matches.
  var matchesFor = function(job, t, stats, ctl) {
    var id = (job.loose ? "v" : "") + swaps.cacheId(job.name);
    return readCache(id).then(function(c) {
      if (c && t - (Number(c.date) || 0) < CACHE_DAYS * DAY && Array.isArray(c.picks) && swaps.usableCache(c, t)) {
        stats.remembered++;
        // only YouTube Music audio tracks: the swap search also saves matches
        // whose kind it learned was a video (and, before v3, every saved
        // match was an audio track)
        return c.picks.filter(function(pk) { return pk.audio === true || (pk.audio == null && !(c.v >= 3)); });
      }
      if (ctl.stopped || stats.searched >= (deps.maxSearches || 200)) { ctl.waiting++; return null; }
      if (!ctl.gate) ctl.gate = swaps.catalogGate(deps.search, deps.canary);
      return (stats.searched ? wait(deps.delayMs == null ? 2500 : deps.delayMs) : Promise.resolve()).then(function() {
        stats.searched++;
        return deps.search(job.query);
      }).then(function(res) {
        ctl.errors = 0;
        if (!res.songs.length && !res.any) return null; // nothing at all: don't remember that as "no match"
        // no songs before the catalog has shown it answers: nothing is saved (see swaps.catalogGate)
        return ctl.gate.check(res).then(function(trusted) {
          if (ctl.gate.down && !ctl.stopped) ctl.stopped = ctl.gate.down;
          if (!trusted) return null;
          var picks = swaps.rankMatches(job.name, res.songs, job.loose ? {} : { dur: job.dur })
            .filter(function(s) { return !isMixed(s); }).slice(0, job.loose ? 5 : 3).map(swaps.pickOf);
          return writeCache(id, { q: job.query.slice(0, 500), date: t, picks: picks, v: swaps.CACHE_VERSION }).then(function() { return picks; });
        });
      }, function(err) {
        ctl.errors++;
        log("youtube music: search failed:", err.message);
        if (ctl.errors >= 3 || err.status === 429) ctl.stopped = "YouTube Music isn't answering searches (" + err.message + ")";
        return null;
      });
    });
  };

  // The tracks of one source playlist: from YouTube Music, or (when it can't
  // answer) the Data API's list of the playlist's videos.
  var readSource = function(src) {
    return deps.playlist(src.id).then(function(r) {
      if (!r.tracks.length && deps.playlistItems) throw new Error("no tracks");
      return r.tracks;
    }).catch(function(err) {
      if (!deps.playlistItems) throw err;
      log("youtube music: couldn't read playlist " + src.id + " from YouTube Music (" + err.message + "); asking the YouTube API");
      return deps.playlistItems(src.id).then(function(ids) {
        return ids.map(function(cid) { return { cid: cid, title: "", artist: "", album: "", dur: 0 }; });
      });
    });
  };

  // Every job looked up at once with the swap search's sources
  // (deps.lookup): the matches it found play here (`known`), and a job it
  // couldn't get to (search limits) waits for the next sync.
  var lookupAll = function(jobs, t, stats, ctl, known, tidy) {
    var todo = jobs.filter(function(job) { return job.query; });
    if (!todo.length) return Promise.resolve();
    var items = todo.map(function(job) {
      var e = job.entry;
      // a video that plays (job.loose): its audio track is a Song / Video toggle away
      var it = { name: job.name, dur: job.dur || 0, uploads: [{ type: e.isNew ? 1 : e.track.type, cid: e.isNew ? e.cid : e.origCid, live: !!job.loose }] };
      if (job.loose) it.slack = videoSlack(job.dur);
      return it;
    });
    state.step = "looking up " + items.length + " songs";
    return Promise.resolve(deps.lookup(items, {
      paid: true,
      maxSearches: deps.maxSearches,
      maxDeep: deps.maxDeep,
      progress: function(done, total) { state.step = "looking up songs (" + done + " of " + total + ")"; }
    })).then(function(res) {
      if (!res) { ctl.stopped = ctl.stopped || "the song lookup didn't run"; return; }
      var ls = res.stats || {};
      stats.searched += (ls.searched || 0) + (ls.listSearched || 0) + (ls.webSearched || 0) + (ls.apiSearched || 0);
      stats.remembered += ls.cached || 0;
      stats.units += (ls.units || 0) + (ls.apiUnits || 0);
      stats.from = ls.from || {};
      var off = [ls.stopped, ls.verifyFailed ? "YouTube couldn't check the matches" : ""].filter(Boolean);
      if (off.length && !ctl.stopped) ctl.stopped = off.join("; ");
      stats.lookupNotes = [ls.ytmOff, ls.listsOff, ls.webOff, ls.twinOff, ls.artistOff, ls.appleOff, ls.apiOff].filter(Boolean);
      todo.forEach(function(job, i) {
        if (!res.looked[i]) ctl.waiting++;
        var picks = (res.picks[i] || []).filter(function(pk) { return pk.audio === true; });
        picks.forEach(function(pk) { known[pk.cid] = 0; });
        job.picks = tidy(job, picks);
      });
    });
  };

  // The replacement for one broken track: its saved swap suggestion or the
  // best match YouTube Music has, checked to play here. Null when there's none.
  var pickFor = function(entry, picks, problems) {
    var sw = entry.track.swap;
    var choices = [];
    if (sw && sw.cid && !sw.dismissed && !isMixed(sw)) choices.push(sw);
    (picks || []).forEach(function(pk) { if (!sw || pk.cid !== sw.dismissed) choices.push(pk); });
    return choices.filter(function(pk) {
      return YT_ID.test(pk.cid) && !(entry.type == 1 && pk.cid === String(entry.cid)) && problems[pk.cid] === 0;
    })[0] || null;
  };

  // The track, now that it plays `pick`: same place, same tags; where it
  // came from is kept in swappedFrom (the site's Undo uses that).
  var replaced = function(entry, pick, t, rename) {
    var cur = entry.track;
    var next = {};
    Object.keys(cur).forEach(function(k) { if (!MEDIA_FIELDS.test(k)) next[k] = cur[k]; });
    next.type = 1;
    next.cid = pick.cid; // (its watch page follows from the id)
    if (pick.dur) next.duration = Number(pick.dur);
    if (!entry.ident || rename) next.name = (nameOf(pick.artist, pick.title) || cur.name).slice(0, 1000);
    next.swappedFrom = { type: cur.type, cid: cur.cid, date: t };
    next.added = entry.added || t;
    return next;
  };

  /**
   * One sync. Resolves with what it did (see summary()), or null when one is
   * already running.
   * @param {{reason?: string, shuffle?: boolean}} [opts]
   */
  var run = function(opts) {
    opts = opts || {};
    if (state.running) return Promise.resolve(null);
    state.running = true;
    state.startedAt = now();
    var t = now();
    var stats = { reason: opts.reason || "", tracks: 0, checked: 0, broken: 0, flagged: 0, unflagged: 0, replaced: 0, noMatch: 0, upgraded: 0, videosLeft: 0,
      sources: 0, sourceErrors: 0, sourceTracks: 0, added: 0, mixed: 0, unplayable: 0, already: 0,
      duplicates: 0, named: 0, searched: 0, remembered: 0, units: 0, shuffled: 0, total: 0, stopped: "", created: false };
    var ctl = { stopped: "", errors: 0, waiting: 0 };
    var list;
    var entries = [];
    var info = {};
    var imports = [];
    var ops = {};
    var step = function(s) { state.step = s; };

    step("finding the playlist");
    return findList().then(function(l) {
      list = l;
      stats.created = !!l.created;
      step("reading the playlist");
      keepList(l.ref); // the same location: the read below is answered from what it downloads
      return l.ref.once("value");
    }).then(function(snap) {
      snap.forEach(function(c) {
        var tr = c.val();
        if (!tr || typeof tr !== "object") return;
        entries.push({ id: c.key, key: c.key, track: tr, type: tr.type, cid: tr.cid, origCid: String(tr.cid), order: entries.length,
          added: Number(tr.added) || pushTime(c.key) || 0 });
      });
      stats.tracks = entries.length;
      step("checking " + entries.length + " tracks on YouTube");
      var ids = entries.filter(function(e) { return e.type == 1; }).map(function(e) { return String(e.cid); });
      return videosAll(ids, stats);
    }).then(function(res) {
      info = res;
      entries.forEach(function(e) {
        var tr = e.track;
        var code = tr.flagged ? Number(tr.flagged.code) || 0 : 0;
        e.deliberate = !!tr.flagged && BROKEN_CODES.indexOf(code) === -1;
        var meta = e.type == 1 ? info[String(e.cid)] : null;
        if (e.type == 1) {
          stats.checked++;
          e.problem = meta ? meta.problem : 2;
        } else {
          e.problem = 0;
        }
        e.dur = (meta && meta.dur) || swaps.trackSeconds(tr);
        e.name = String(tr.name || "");
        // a track saved by its title alone ("Lose Control"): the artist from
        // its " - Topic" channel, as the room already shows it when it plays
        if (meta && meta.problem === 0 && !/ - /.test(e.name) && / - Topic$/.test(meta.channel || "") && !swaps.isStandIn(meta.channel)) {
          var fuller = nameOf(meta.channel, e.name);
          if (fuller !== e.name) { e.name = fuller; e.rename = true; }
        }
        e.ident = identity(e.name);
        // flagged by a check, but YouTube says it plays now: the flag goes
        e.unflag = !!tr.flagged && AUTO_CODES.indexOf(code) !== -1 && e.type == 1 && !!meta && meta.problem === 0;
        e.broken = !e.deliberate && !e.unflag && (BROKEN_CODES.indexOf(code) !== -1 || e.problem > 0);
        e.available = (!tr.flagged || e.unflag) && !e.broken;
        e.meta = meta;
        e.audio = !!meta && isTopic(meta.channel);
        e.video = e.available && e.type == 1 && !!meta && !e.audio;
        if (e.broken) stats.broken++;
      });

      // ---- the year playlists
      step("reading the year playlists");
      var have = {};
      entries.forEach(function(e) { if (e.type == 1) have[String(e.cid)] = true; });
      var rows = [];
      return sources.reduce(function(p, src) {
        return p.then(function() {
          return readSource(src).then(function(tracks) {
            stats.sources++;
            stats.sourceTracks += tracks.length;
            tracks.forEach(function(r) {
              if (!YT_ID.test(r.cid)) return;
              if (have[r.cid]) { stats.already++; return; }
              have[r.cid] = true;
              if (isMixed(r)) { stats.mixed++; return; }
              rows.push(r);
            });
          }, function(err) {
            stats.sourceErrors++;
            log("youtube music: couldn't read the " + (src.year || "") + " playlist " + src.id + ":", err.message);
          });
        });
      }, Promise.resolve()).then(function() {
        step("checking " + rows.length + " new tracks on YouTube");
        return videosAll(rows.map(function(r) { return r.cid; }), stats);
      }).then(function(res) {
        rows.forEach(function(r, i) {
          var meta = res[r.cid];
          if (!meta || meta.problem) { stats.unplayable++; return; }
          var name = r.artist && r.title ? nameOf(r.artist, r.title) : nameOf(meta.channel, meta.title);
          if (!name) { stats.unplayable++; return; }
          if (isMixed({ title: r.title || meta.title, album: r.album })) { stats.mixed++; return; }
          var dur = meta.dur || r.dur || 0;
          var track = { type: 1, cid: r.cid, name: name.slice(0, 1000), added: t }; // its watch page follows from the id
          if (dur) track.duration = dur;
          imports.push({ id: "+" + r.cid, type: 1, cid: r.cid, track: track, name: name, ident: identity(name), dur: dur,
            added: t, order: entries.length + i, available: true, deliberate: false, isNew: true,
            meta: meta, audio: isTopic(meta.channel), video: !isTopic(meta.channel) });
        });
      });
    }).then(function() {
      // ---- broken tracks: a working copy already in the list (or coming
      // in) stands in for them; the rest are searched for on YouTube Music
      step("finding YouTube Music tracks for broken tracks and videos");
      var working = entries.filter(function(e) { return e.available; }).concat(imports);
      var workingBySong = bySong(working);
      var jobs = [];
      entries.forEach(function(e) {
        if (!e.broken) return;
        var copy = firstCopy(workingBySong, e, tol);
        if (copy) { e.coveredBy = copy; return; }
        var query = swaps.queryFor(e.name);
        if (!query && !(e.track.swap && e.track.swap.cid)) { e.noQuery = true; return; }
        jobs.push({ entry: e, name: e.name, query: query, dur: e.dur });
      });
      // ---- videos (in the list, then coming in): the same song's YouTube
      // Music audio track, if the list has it already or YouTube Music does
      var audioBySong = bySong(working.filter(function(w) { return w.audio; }));
      entries.concat(imports).forEach(function(e) {
        if (!e.video) return;
        var copy = firstCopy(audioBySong, e, videoSlack(e.dur), e);
        if (copy) { e.coveredBy = copy; return; }
        // its name, or the video's own title ("Artist - Song (Official Video)"),
        // or the channel's name and the title
        var vt = String((e.meta && e.meta.title) || "");
        var name = e.ident ? e.name : identity(vt) ? vt : nameOf(channelArtist(e.meta && e.meta.channel), vt || e.name);
        var query = swaps.queryFor(name);
        if (!query && !(e.track.swap && e.track.swap.cid)) return;
        jobs.push({ entry: e, name: name, query: query, dur: e.dur, loose: true });
      });
      var known = {}; // cid -> 0: matches the lookup already found play here
      var tidy = function(job, picks) {
        if (!picks) return picks;
        picks = picks.filter(function(pk) { return !isMixed(pk); });
        if (job.loose && job.dur) {
          // within a video's slack of its length, the closest first
          picks = picks.filter(function(pk) { return !pk.dur || Math.abs(pk.dur - job.dur) <= videoSlack(job.dur); });
          picks = picks.filter(function(pk) { return Math.abs((pk.dur || 0) - job.dur) <= 5; })
            .concat(picks.filter(function(pk) { return Math.abs((pk.dur || 0) - job.dur) > 5; }));
        }
        return picks;
      };
      var looked = deps.lookup ? lookupAll(jobs, t, stats, ctl, known, tidy) : jobs.reduce(function(p, job) {
        return p.then(function() {
          if (!job.query) return;
          return matchesFor(job, t, stats, ctl).then(function(picks) { job.picks = tidy(job, picks); });
        });
      }, Promise.resolve());
      return looked.then(function() {
        var cids = [];
        jobs.forEach(function(job) {
          var sw = job.entry.track.swap;
          if (sw && sw.cid && !sw.dismissed) cids.push(sw.cid);
          (job.picks || []).forEach(function(pk) { if (!(pk.cid in known)) cids.push(pk.cid); });
        });
        return videosAll(cids, stats).then(function(res) {
          var problems = Object.assign({}, known);
          cids.forEach(function(c) { problems[c] = res[c] ? res[c].problem : 2; });
          var taken = {};
          entries.forEach(function(e) { if (e.type == 1) taken[String(e.cid)] = e; });
          imports.forEach(function(e) { taken[e.cid] = e; });
          jobs.forEach(function(job) {
            var e = job.entry;
            var pick = pickFor(e, job.picks, problems);
            if (!pick) return;
            var there = taken[pick.cid];
            if (there && there !== e && (there.replacement || !there.broken)) { e.coveredBy = there; return; } // already in the list: this copy goes
            if (e.isNew) {
              // coming in as a video: the audio track comes in instead
              e.replacement = { type: 1, cid: pick.cid, name: (nameOf(pick.artist, pick.title) || e.name).slice(0, 1000),
                added: t };
              if (pick.dur) e.replacement.duration = Number(pick.dur);
            } else {
              e.replacement = replaced(e, pick, t, job.loose);
            }
            taken[pick.cid] = e;
          });
        });
      });
    }).then(function() {
      // ---- what happens to each track
      entries.concat(imports).forEach(function(e) {
        if (!e.replacement) return;
        if (e.video) stats.upgraded++; else stats.replaced++;
        e.track = e.replacement;
        e.type = 1;
        e.cid = e.track.cid;
        e.dur = Number(e.track.duration) || e.dur;
        e.ident = identity(e.track.name) || e.ident;
        e.broken = false;
        e.available = true;
        e.audio = true;
        e.video = false;
        e.upgraded = true;
      });
      // duplicates go, and so do broken tracks and videos a working
      // YouTube Music copy stands in for
      var drop = {};
      duplicates(entries.concat(imports), tol).forEach(function(id) { drop[id] = true; });
      entries.concat(imports).forEach(function(e) {
        if ((e.broken || e.video) && e.coveredBy) drop[e.id] = true;
      });
      entries.concat(imports).forEach(function(e) { if (e.video && !drop[e.id]) stats.videosLeft++; });
      entries.forEach(function(e) {
        if (drop[e.id]) {
          if (e.video) stats.upgraded++; else stats.duplicates++;
          ops[e.key] = { cid: e.origCid, remove: true };
        } else if (e.replacement) {
          ops[e.key] = { cid: e.origCid, track: e.track };
        } else if (e.broken) {
          // can't play and nothing to replace it with yet: kept for a later
          // sync to try again, flagged so the bot skips it
          stats.noMatch++;
          if (!e.track.flagged) {
            stats.flagged++;
            ops[e.key] = { cid: e.origCid, track: Object.assign({}, e.track, { flagged: { date: t, code: e.problem || 2 } }) };
          }
        } else if (e.unflag || e.rename) {
          var fixed = Object.assign({}, e.track);
          if (e.unflag) {
            stats.unflagged++;
            delete fixed.flagged;
            delete fixed.swap;
          }
          if (e.rename) {
            stats.named++;
            fixed.name = e.name.slice(0, 1000);
          }
          ops[e.key] = { cid: e.origCid, track: fixed };
        }
      });
      var adds = imports.filter(function(e) { return !drop[e.id]; });
      adds.forEach(function(e) { if (e.replacement) e.track = e.replacement; });
      stats.added = adds.length;

      // ---- one transaction: the changes, the new tracks, and the shuffle
      step("saving (" + adds.length + " new tracks)");
      var newKeys = adds.map(function() { return list.ref.push().key; });
      var doShuffle = opts.shuffle == null ? deps.shuffle !== false : !!opts.shuffle;
      var expectEmpty = entries.length === 0;
      var counts = null;
      // lengths YouTube gave just now, saved with tracks that have none, so
      // a track that later breaks can still be matched by its length
      var durs = {};
      Object.keys(info).forEach(function(cid) { if (info[cid].problem === 0 && info[cid].dur) durs[cid] = info[cid].dur; });
      return list.ref.transaction(function(cur) {
        if (cur === null && !expectEmpty) return null; // not loaded yet: Firebase asks again with the list
        cur = cur || {};
        var out = {};
        var present = {};
        var c = { replaced: 0, removed: 0, added: 0 };
        Object.keys(cur).forEach(function(k) {
          var tr = cur[k];
          if (!tr || typeof tr !== "object") return;
          var op = ops[k];
          // only if the slot still holds the track this sync looked at
          if (op && String(tr.cid) === op.cid) {
            if (op.remove) { c.removed++; return; }
            tr = op.track;
            c.replaced++;
          }
          // when it joined the list, so "the earliest copy" survives shuffles
          if (tr.added == null) tr = Object.assign({}, tr, { added: pushTime(k) || t });
          if (tr.type == 1 && !tr.flagged && !tr.duration && durs[String(tr.cid)]) tr = Object.assign({}, tr, { duration: durs[String(tr.cid)] });
          out[k] = tr;
          present[String(tr.type) + ":" + String(tr.cid)] = true;
        });
        adds.forEach(function(a, i) {
          var u = "1:" + a.cid;
          if (present[u]) return;
          present[u] = true;
          out[newKeys[i]] = a.track;
          c.added++;
        });
        counts = c;
        if (!doShuffle) return out;
        var slots = Object.keys(out);
        var moved = shuffle(slots.map(function(k) { return out[k]; }), deps.random);
        var res = {};
        slots.forEach(function(k, i) { res[k] = moved[i]; });
        return res;
      }, null, false).then(function(r) {
        if (!r.committed) throw new Error("the playlist couldn't be saved");
        var after = r.snapshot.val() || {};
        stats.total = Object.keys(after).length;
        if (doShuffle) stats.shuffled = stats.total;
        if (counts) stats.added = counts.added;
      });
    }).then(function() {
      stats.waiting = ctl.waiting;
      if (ctl.stopped) stats.stopped = ctl.stopped;
      if (!ctl.stopped && ctl.waiting) stats.stopped = ctl.waiting + (ctl.waiting === 1 ? " track waits" : " tracks wait") + " for the next sync (search limits, or no source answered)";
      return finish(stats);
    }, function(err) {
      stats.stopped = (err && err.message) || String(err);
      stats.failed = true;
      log("youtube music: sync stopped, nothing changed:", stats.stopped);
      return finish(stats);
    });
  };

  var finish = function(stats) {
    stats.ms = now() - state.startedAt;
    stats.at = now();
    state.last = stats;
    state.running = false;
    state.step = "";
    log("youtube music: " + summary(stats));
    var saved = stateWritable ? db.ref("ytmSync").set({ at: stats.at, ok: !stats.failed, summary: summary(stats).slice(0, 1000) }).catch(function(err) {
      stateWritable = false;
      log("youtube music: couldn't save ytmSync (" + err.message + "); publish firebase-rules.json");
    }) : Promise.resolve();
    return saved.then(function() { return stats; });
  };

  /**
   * One track the bot just flagged while playing from this playlist: put the
   * same recording from YouTube Music in its place now, if there is one.
   */
  var track = function(ref, key) {
    if (state.running) return Promise.resolve(false);
    var t = now();
    var stats = { searched: 0, remembered: 0, units: 0 };
    var ctl = { stopped: "", errors: 0, waiting: 0 };
    return ref.child(key).once("value").then(function(s) {
      var tr = s.val();
      if (!tr || !tr.flagged || BROKEN_CODES.indexOf(Number(tr.flagged.code)) === -1) return false;
      var e = { key: key, track: tr, type: tr.type, cid: tr.cid, name: String(tr.name || ""), dur: swaps.trackSeconds(tr),
        added: Number(tr.added) || pushTime(key) || t };
      e.ident = identity(e.name);
      var job = { name: e.name, query: swaps.queryFor(e.name), dur: e.dur };
      var find = !job.query ? Promise.resolve(null) : !deps.lookup ? matchesFor(job, t, stats, ctl) :
        Promise.resolve(deps.lookup([{ name: e.name, dur: e.dur, uploads: [{ type: tr.type, cid: String(tr.cid) }] }], { maxSearches: 3 })).then(function(res) {
          return res ? (res.picks[0] || []).filter(function(pk) { return pk.audio === true && !isMixed(pk); }) : null;
        });
      return find.then(function(picks) {
        var cids = (picks || []).map(function(p) { return p.cid; });
        if (tr.swap && tr.swap.cid && !tr.swap.dismissed) cids.unshift(tr.swap.cid);
        if (!cids.length) return false;
        return videosAll(cids, stats).then(function(res) {
          var problems = {};
          cids.forEach(function(c) { problems[c] = res[c] ? res[c].problem : 2; });
          var pick = pickFor(e, picks, problems);
          if (!pick) return false;
          var next = replaced(e, pick, t);
          return ref.child(key).transaction(function(cur) {
            if (cur === null) return null;
            if (String(cur.cid) !== String(tr.cid) || !cur.flagged) return; // changed meanwhile
            return next;
          }, null, false).then(function(r) {
            if (r.committed && r.snapshot.val()) log("youtube music: replaced " + tr.name + " with " + pick.cid);
            return r.committed;
          });
        });
      });
    }).catch(function(err) {
      log("youtube music: couldn't replace a flagged track:", err && err.message);
      return false;
    });
  };

  /** When the last sync ran (ms), from the database: 0 if never. */
  var lastRunAt = function() {
    return db.ref("ytmSync/at").once("value").then(function(s) { return Number(s.val()) || 0; }, function() { return 0; });
  };

  /** Is this list ref the synced playlist? */
  var isList = function(ref) {
    var uid = deps.botid && deps.botid();
    return !!(ref && uid && state.listId && ref.toString() === db.ref("playlists/" + uid + "/" + state.listId + "/list").toString());
  };

  return { run: run, track: track, state: state, lastRunAt: lastRunAt, isList: isList, findList: findList };
}

module.exports = {
  createSync: createSync,
  summary: summary,
  brief: brief,
  isMixed: isMixed,
  isTopic: isTopic,
  channelArtist: channelArtist,
  identity: identity,
  sameSong: sameSong,
  duplicates: duplicates,
  parseSources: parseSources,
  playlistIdOf: playlistIdOf,
  pushTime: pushTime,
  nameOf: nameOf,
  SOURCES: SOURCES,
  BROKEN_CODES: BROKEN_CODES
};
