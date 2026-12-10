// Discover: the public data the site's Discover side needs and can't read for
// itself. Everything visitors read is written here, under discover/ (readable
// by anyone, written only by the bot); the bot's own working data sits under
// discoverCache/ (bot only).
//
//   discover/charts/<period>/<id>  room charts: week (2026-W45), month
//                                  (2026-11), year (2026) and all (all time)
//   discover/chartIds/<period>/<id> = true   the charts that exist, newest last
//   discover/new                   new releases: library songs released in
//                                  the last 90 days, played here or not
//   discover/themes/...            theme nights (index, and each night)
//   discover/fires                 each DJ's fires earned and most-fired songs
//   discover/stats/<week id>       the week in numbers (lib/room-stats.js)
//   discoverCache/release/<cid>    each library track's release date
//   discoverCache/colors/<cid>     its artwork colours (false: none)
//
// Every row names a song the room's way: the tags the room has for its upload
// (globalTracks: a mod's fix, or what its plays saved) replace the ones it was
// built from (a play's, or YouTube Music's for a new release), and a mod's fix
// goes on what's already published at once (retag).
//
// Charts count plays from playLog (only the bot can read it). A play counts
// when the song ran out or played for 30 seconds or more. Charts count plays
// only: fires never change a chart. People who turned off "Show my name on
// public pages" (users/<uid>/publicName = false) appear as nobody here.
//
// What it costs: the database bills every byte it sends. The recent play log
// is kept in memory (playLogWindow: one listener, downloaded once at start,
// then only new plays), so the chart after each song reads nothing. Longer
// spans (the year, theme nights, fires) are read once a day, in one read the
// daily jobs share. Nothing is rewritten unless it changed: every browser
// with Discover open is sent each write.
"use strict";
// the charts themselves: lib/charts.js
var charts = require("./charts");
var DAY = charts.DAY;
var CHART_ROWS = charts.CHART_ROWS;
var NEW_DAYS = charts.NEW_DAYS;
var weekId = charts.weekId;
var monthId = charts.monthId;
var yearId = charts.yearId;
var rangeOf = charts.rangeOf;
var previousId = charts.previousId;
var counts = charts.counts;
var pickUpload = charts.pickUpload;
var buildChart = charts.buildChart;
var themeRuns = charts.themeRuns;
var themeNights = charts.themeNights;
var djFires = charts.djFires;
var withMovement = charts.withMovement;
var seenKeys = charts.seenKeys;
var releaseDate = charts.releaseDate;
var newReleases = charts.newReleases;
var idOf = charts.idOf;
var THEME_GAP = charts.THEME_GAP;
var ALL_TIME = "discover/charts/all/all"; // named the history's way, not by upload

// ------------------------------------------------------ the play log window

var playLogWindow = require("./playlog-window").playLogWindow; // the recent play log, kept in memory
var createPlayReads = require("./play-reads").createPlayReads; // a span of plays from memory, disk or the database


/**
 * The room's tags for an upload (a globalTracks entry) as a row writes them,
 * by the rule the room uses: none without a title, or with an "Unknown" artist.
 * @param {{artist?, title?}|null} up
 * @returns {{a: string, t: string}|null}
 */
function roomTags(up) {
  if (!up || typeof up.artist !== "string" || typeof up.title !== "string") return null;
  var a = up.artist.trim(), t = up.title.trim();
  if (!a || !t || a === "Unknown") return null;
  return { a: a, t: t };
}

/** A row's upload key ("1<cid>"), or null when it names none. */
function rowKey(row) {
  if (!row || row.cid == null || row.cid === "") return null;
  var k = (Number(row.type) || 1) + "" + row.cid;
  return /^[12][A-Za-z0-9_-]{1,64}$/.test(k) ? k : null;
}

/**
 * Each song row in a published value (an object with a cid and its tags, a
 * and t), with its path inside the value ("/rows/3").
 * @param {*} value
 * @param {function(object, string): void} fn
 */
function eachRow(value, fn, path) {
  path = path || "";
  if (!value || typeof value !== "object") return;
  if (rowKey(value) && (typeof value.a === "string" || typeof value.t === "string")) return fn(value, path);
  Object.keys(value).forEach(function(k) { eachRow(value[k], fn, path + "/" + k); });
}

/** A value's content for "did it change?": everything but its `at` (when it was made). */
function contentOf(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return JSON.stringify(value === undefined ? null : value);
  var copy = Object.assign({}, value);
  delete copy.at;
  return JSON.stringify(copy);
}

var FIRES_START = Date.UTC(2026, 10, 1); // the play log has no fires before this

// -------------------------------------------------------------- service

/**
 * The bot's Discover publisher.
 * @param {object} deps
 * @param {object} deps.db - firebase.database()
 * @param {function(): number} deps.now - the database clock
 * @param {function(string): boolean} deps.hidden - uid -> opted out of public pages?
 * @param {function(string): boolean} [deps.house] - uid -> one of the room's own bots (not a DJ)?
 * @param {function(string): string|false} deps.uidOf - DJ name -> uid
 * @param {function(string): string} deps.nameOf - uid -> current name
 * @param {function(string): Promise<{tracks}>} deps.playlist - YouTube Music playlist
 * @param {function(string[]): Promise<Object>} deps.snippets - YouTube ids -> {description, publishedAt}
 * @param {function(string): Promise<{color, txt}|null>} [deps.colors] - artwork url -> colours
 * @param {Array<{year, id}>} deps.sources - the year playlists
 * @param {object} [deps.playLog] - a playLogWindow: recent plays from memory, and
 *   older spans read once for all the day's jobs. Without it every span is read.
 * @param {function} [deps.log]
 */
function createDiscover(deps) {
  var db = deps.db;
  var log = deps.log || function() {};
  var said = {};
  var warnOnce = function(key, msg) {
    if (said[key]) return;
    said[key] = true;
    log(msg);
  };
  // what each path last held (its content without `at`), so an unchanged
  // value isn't sent again to every browser following it
  var written = new Map();
  var unchanged = function(path, value) { return written.get(path) === contentOf(value); };
  var diffs = require("./diff-paths").createDiffWriter(); // only the parts of a value that changed
  var wrote = function(updates) {
    Object.keys(updates).forEach(function(path) { written.set(path, contentOf(updates[path])); });
  };
  var forget = function(updates) { Object.keys(updates).forEach(function(path) { written.delete(path); }); };
  var write = function(path, value) {
    return (path === ALL_TIME ? Promise.resolve(value) : tagged(value)).then(function() {
      if (unchanged(path, value)) return false;
      var updates = {};
      updates[path] = value;
      wrote(updates);
      return db.ref(path).set(value).then(function() { return true; }, function(err) {
        forget(updates);
        warnOnce("w:" + path.split("/")[1], "discover: couldn't save " + path + " (deploy firebase-rules.json): " + (err && err.message));
        throw err;
      });
    });
  };

  // ---------------------------------------------------- the room's tags
  // each upload's tags as the room has them, read once a day (a fix is put
  // in by retag the moment it's made)
  var tagCache = new Map(); // "<type><cid>" -> {tags: {a, t}|null, at}
  var fixes = require("./tag-fixes").createTagFixes({ db: function() { return db; }, now: deps.now, eachRow: eachRow, log: log });
  var tagsFor = function(keys) {
    var now = deps.now();
    var seen = new Set();
    var want = keys.filter(function(k) {
      var hit = tagCache.get(k);
      if (seen.has(k) || (hit && now - hit.at < DAY)) return false;
      seen.add(k);
      return true;
    });
    return Promise.all(want.map(function(k) {
      return db.ref("globalTracks/" + k).once("value").then(function(s) {
        tagCache.set(k, { tags: roomTags(s.val()), at: now });
      }, function() { /* unreadable: the row keeps its tags */ });
    }));
  };
  // put the room's tags on every row in a value about to be published
  var tagged = function(value) {
    var rows = [];
    eachRow(value, function(row) { rows.push(row); });
    if (!rows.length) return Promise.resolve(value);
    return tagsFor(rows.map(rowKey)).then(function() {
      rows.forEach(function(row) {
        var hit = tagCache.get(rowKey(row));
        if (hit && hit.tags) { row.a = hit.tags.a; row.t = hit.tags.t; }
      });
      return value;
    });
  };
  /**
   * Uploads' tags were fixed: put the new tags on every row already
   * published that names one (each changed field only), and on what's
   * built from now on.
   * @param {Object<string, {artist, title}>} changes - by upload key ("1<cid>")
   * @returns {Promise<number>} the rows changed
   */
  var retag = function(changes) {
    fixes.record(changes); // and every page built before the fix (lib/tag-fixes.js)
    var now = deps.now();
    var cids = [];
    Object.keys(changes || {}).forEach(function(k) {
      if (!/^[12][A-Za-z0-9_-]{1,64}$/.test(k)) return;
      tagCache.set(k, { tags: roomTags(changes[k]), at: now });
      cids.push(JSON.stringify(k.slice(1)));
    });
    if (!cids.length) return Promise.resolve(0);
    var updates = {};
    var contents = {};
    var n = 0;
    written.forEach(function(content, path) {
      // (the all-time chart names each track the history's way: globalSongs)
      if (path.indexOf("discover/") !== 0 || path === ALL_TIME || !cids.some(function(c) { return content.indexOf(c) !== -1; })) return;
      var value = JSON.parse(content);
      var changed = false;
      eachRow(value, function(row, at) {
        var hit = changes[rowKey(row)] && tagCache.get(rowKey(row));
        if (!hit || !hit.tags || (row.a === hit.tags.a && row.t === hit.tags.t)) return;
        if (row.a !== hit.tags.a) updates[path + at + "/a"] = row.a = hit.tags.a;
        if (row.t !== hit.tags.t) updates[path + at + "/t"] = row.t = hit.tags.t;
        changed = true;
        n++;
      });
      if (changed) contents[path] = JSON.stringify(value);
    });
    if (!Object.keys(updates).length) return Promise.resolve(0);
    Object.keys(contents).forEach(function(path) { written.set(path, contents[path]); });
    return db.ref().update(updates).then(function() { return n; }, function(err) {
      Object.keys(contents).forEach(function(path) { written.delete(path); }); // rebuilt whole next time
      throw err;
    });
  };

  // playLog entries in [from, to), oldest first (lib/play-reads.js)
  var playsBetween = createPlayReads({ db: db, now: deps.now, playLog: deps.playLog, log: log }).between;

  // A finished chart never changes, and the chart after each song needs last
  // week's (is it finished? where was each song?): kept once read or written.
  var finished = new Map(); // path -> chart (final ones only)
  var seenOf = new Map(); // week id -> its discoverCache/seen
  var chartOf = function(period, id) {
    var path = "discover/charts/" + period + "/" + id;
    if (finished.has(path)) return Promise.resolve(finished.get(path));
    return db.ref(path).once("value").then(function(s) {
      var c = s.val();
      if (c && c.final) finished.set(path, c);
      return c;
    });
  };
  var seenFor = function(id) {
    if (seenOf.has(id)) return Promise.resolve(seenOf.get(id));
    return db.ref("discoverCache/seen/" + id).once("value").then(function(s) {
      var v = s.val();
      seenOf.set(id, v);
      return v;
    }, function() { return null; });
  };

  // each song's main genre, from the play history (globalSongs/<id>/genres),
  // remembered for a day; songs the history doesn't know yet have none
  var genreCache = new Map();
  var withGenres = function(rows) {
    var now = deps.now();
    return Promise.all(rows.map(function(r) {
      if (!r.key || r.key.charAt(0) === "u") return Promise.resolve(r);
      var hit = genreCache.get(r.key);
      if (hit && now - hit.at < DAY) return Promise.resolve(hit.g ? Object.assign({}, r, { g: hit.g }) : r);
      return db.ref("globalSongs/" + r.key + "/genres/0").once("value").then(function(s) {
        var g = typeof s.val() === "string" ? s.val() : null;
        genreCache.set(r.key, { g: g, at: now });
        return g ? Object.assign({}, r, { g: g }) : r;
      }, function() { return r; });
    }));
  };

  // build and save one period's chart
  var saveChart = function(period, id, opts) {
    opts = opts || {};
    var range = rangeOf(period, id);
    var prevId = previousId(period, id);
    var week = period === "week";
    return Promise.all([
      playsBetween(range.from, range.to),
      week ? chartOf(period, prevId) : Promise.resolve(null),
      week ? seenFor(prevId) : Promise.resolve(null)
    ]).then(function(got) {
      var built = buildChart(got[0], { hidden: deps.hidden, house: deps.house });
      var prev = got[1] ? { rows: got[1].rows, seen: got[2] } : null;
      return withGenres(week ? withMovement(built.rows, prev) : built.rows).then(tagged).then(function(rows) { return { rows: rows, built: built, prev: prev }; });
    }).then(function(got) {
      var built = got.built, prev = got.prev, rows = got.rows;
      var chart = { at: deps.now(), from: range.from, to: range.to, plays: built.plays, djs: built.djs, rows: rows, final: !!opts.final };
      var chartPath = "discover/charts/" + period + "/" + id;
      if (unchanged(chartPath, chart)) return chart; // and so is everything below, which follows from it
      var updates = {};
      updates["discover/charts/" + period + "/" + id] = chart;
      updates["discover/chartIds/" + period + "/" + id] = true;
      if (week) {
        // songs ever on the weekly chart (for "re-entry"), kept two weeks back
        updates["discoverCache/seen/" + id] = seenKeys(prev, rows);
        var old = previousId("week", previousId("week", prevId));
        if (old) updates["discoverCache/seen/" + old] = null;
      }
      wrote(updates);
      // the chart as the parts that changed since the last song (lib/diff-paths.js)
      return diffs.update(db, updates, function(p) { return p === chartPath; }).then(function() {
        if (chart.final) finished.set(chartPath, chart);
        if (week) {
          seenOf.set(id, updates["discoverCache/seen/" + id]);
          if (old) seenOf.delete(old);
        }
        return chart;
      }, function(err) {
        forget(updates);
        warnOnce("charts", "discover: couldn't save the charts (deploy firebase-rules.json): " + (err && err.message));
        throw err;
      });
    });
  };

  // this period's chart, finishing the last one first if it never was
  var refreshPeriod = function(period) {
    var id = idOf[period](deps.now());
    var prevId = previousId(period, id);
    return chartOf(period, prevId).then(function(prev) {
      var finish = !prev || !prev.final ? saveChart(period, prevId, { final: true }) : Promise.resolve();
      return finish.then(function() { return saveChart(period, id); });
    });
  };

  // all time: the history's song counts (globalSongs), most played first
  var refreshAllTime = function() {
    return db.ref("globalSongs").orderByChild("plays").limitToLast(CHART_ROWS).once("value").then(function(snap) {
      var songs = [];
      snap.forEach(function(c) { var v = c.val() || {}; songs.push({ id: c.key, v: v }); });
      songs.sort(function(x, y) { return (y.v.plays || 0) - (x.v.plays || 0); });
      return Promise.all(songs.map(function(s) {
        // a playable upload of the song: the latest played of those the room
        // tags as this version (the chart names the song, so "Kites" must not
        // play an upload tagged "Kites (Limousines Remix)")
        return db.ref("globalTracks").orderByChild("song").equalTo(s.id).once("value").then(function(up) {
          return pickUpload(s.v, up.val());
        }, function() { return null; });
      })).then(function(uploads) {
        var rows = [];
        songs.forEach(function(s, i) {
          if (!uploads[i]) return;
          var djid = s.v.first_play_dj ? deps.uidOf(s.v.first_play_dj) : false;
          var show = djid && !deps.hidden(djid);
          rows.push({
            key: s.id, type: Number(uploads[i].charAt(0)) || 1, cid: uploads[i].slice(1), a: s.v.artist || "", t: s.v.title || "",
            plays: s.v.plays || 0, first: s.v.first_play_date || null, dj: show ? s.v.first_play_dj : null, djid: show ? djid : null,
            g: Array.isArray(s.v.genres) && typeof s.v.genres[0] === "string" ? s.v.genres[0] : null
          });
        });
        return write(ALL_TIME, { at: deps.now(), rows: rows, role: "first" });
      });
    }).catch(function(err) {
      warnOnce("all", "discover: no all-time chart yet (" + (err && err.message) + "); it needs the play history published and firebase-rules.json deployed");
    });
  };

  // ---------------------------------------------------------- theme nights
  // the last `hours` of plays as theme nights, each with its songs in order;
  // a night that began before the window may be cut short, so it's left to
  // the daily run, which reads the whole archive
  var refreshThemes = function(hours) {
    var now = deps.now();
    var since = now - hours * 3600 * 1000;
    var inWindow = function(n) { return n.from - since > THEME_GAP; };
    var long = [];
    return playsBetween(since, now + 1).then(function(plays) {
      var runs = themeRuns(plays, { hidden: deps.hidden, house: deps.house });
      long = runs.long.filter(inWindow);
      return tagged(runs.nights.filter(inWindow));
    }).then(function(nights) {
      var updates = {};
      // a run that grew past a day: no longer a night, so its copy goes
      long.forEach(function(n) {
        ["discover/themes/night/", "discover/themes/index/"].forEach(function(at) {
          if (!unchanged(at + n.id, null)) updates[at + n.id] = null;
        });
      });
      nights = nights || [];
      nights.forEach(function(n) {
        var night = { theme: n.theme, from: n.from, to: n.to, n: n.n, djs: n.djs, rows: n.rows };
        var entry = { theme: n.theme, from: n.from, to: n.to, n: n.n, djs: n.djs };
        if (!unchanged("discover/themes/night/" + n.id, night)) updates["discover/themes/night/" + n.id] = night;
        if (!unchanged("discover/themes/index/" + n.id, entry)) updates["discover/themes/index/" + n.id] = entry;
      });
      wrote(updates);
      // each night as the parts that changed since the last song (lib/diff-paths.js; nothing to write: nothing sent)
      return diffs.update(db, updates, function(p) { return p.indexOf("discover/themes/night/") === 0; }).catch(function(err) {
        forget(updates);
        warnOnce("themes", "discover: couldn't save theme nights (deploy firebase-rules.json): " + (err && err.message));
        throw err;
      });
    });
  };

  // ---------------------------------------------------------- fires earned
  // every DJ's fires, from the log since it began keeping them
  var refreshFires = function() {
    var now = deps.now();
    return playsBetween(FIRES_START, now + 1).then(function(plays) {
      var got = djFires(plays, { hidden: deps.hidden, house: deps.house });
      return write("discover/fires", { at: now, since: got.since, djs: got.djs, index: got.index });
    });
  };

  // ------------------------------------------------- the week in numbers
  // Charts' stats (lib/room-stats.js): from the window in memory only
  var roomStats = require("./room-stats").createRoomStats({
    db: db, now: deps.now, write: write, hidden: deps.hidden, house: deps.house, nameOf: deps.nameOf,
    playsBetween: function(from, to) { return playsBetween(from, to); },
    reaches: function() { return deps.playLog && deps.playLog.reaches ? deps.playLog.reaches() : Promise.resolve(null); }
  });

  // ---------------------------------------------------------- new music
  var cacheRead = function(path) {
    return db.ref("discoverCache/" + path).once("value").then(function(s) { return s.val() || {}; }, function(err) {
      warnOnce("cache", "discover: couldn't read discoverCache (deploy firebase-rules.json): " + (err && err.message));
      return {};
    });
  };

  var refreshNew = function() {
    var now = deps.now();
    var month = new Date(now).getMonth();
    var thisYear = new Date(now).getFullYear();
    // the current year's playlist, and last year's for the first months
    var sources = (deps.sources || []).filter(function(s) {
      return s.year === thisYear || (month < 3 && s.year === thisYear - 1);
    });
    if (!sources.length) { warnOnce("nosrc", "discover: no year playlist for " + thisYear + " (YTMUSIC_SOURCES)"); return Promise.resolve(); }
    var tracks = [];
    return sources.reduce(function(p, s) {
      return p.then(function() {
        return deps.playlist(s.id).then(function(res) { tracks = tracks.concat((res && res.tracks) || []); }, function(err) {
          log("discover: couldn't read the " + s.year + " playlist: " + (err && err.message));
        });
      });
    }, Promise.resolve()).then(function() {
      // nothing read: fail, so the bot tries again later the same day
      if (!tracks.length) throw new Error("couldn't read this year's playlist");
      return cacheRead("release");
    }).then(function(releases) {
      if (!releases) return null;
      var seen = new Set();
      var missing = tracks.map(function(t) { return t.cid; }).filter(function(cid) {
        if (!cid || releases[cid] || seen.has(cid)) return false;
        seen.add(cid);
        return true;
      });
      var batches = [];
      for (var i = 0; i < missing.length; i += 50) batches.push(missing.slice(i, i + 50));
      var found = {};
      return batches.reduce(function(p, ids) {
        return p.then(function() {
          return deps.snippets(ids).then(function(snips) {
            ids.forEach(function(id) {
              var r = releaseDate(snips && snips[id]);
              // unknown to YouTube (gone): remember that, don't ask again
              found[id] = r || { d: null, src: "none" };
            });
          });
        });
      }, Promise.resolve()).catch(function(err) {
        log("discover: couldn't look up release dates (" + (err && err.message) + "); the rest wait for the next run");
      }).then(function() {
        var updates = {};
        Object.keys(found).forEach(function(cid) { updates["discoverCache/release/" + cid] = found[cid]; releases[cid] = found[cid]; });
        var saved = Object.keys(updates).length ? db.ref().update(updates).catch(function() {}) : Promise.resolve();
        return saved.then(function() { return newReleases(tracks, releases, now); });
      });
    }).then(function(list) {
      if (!list) return null;
      return enrich(list).then(function(enriched) {
        return write("discover/new", { at: now, days: NEW_DAYS, tracks: enriched });
      }).then(function() {
        log("discover: " + list.length + " new releases");
      });
    });
  };

  // room plays and first play for each new release, and its artwork colours
  var enrich = function(list) {
    return cacheRead("colors").then(function(colorCache) {
      var newColors = {};
      var colorBudget = 50;
      return Promise.all(list.map(function(t) {
        var history = db.ref("globalTracks/1" + t.cid).once("value").then(function(s) {
          var up = s.val();
          if (!up) return null;
          var song = up.song ? db.ref("globalSongs/" + up.song).once("value").then(function(x) { return x.val(); }) : Promise.resolve(null);
          return song.then(function(sg) {
            var first = (sg && sg.first_play_date) || up.first_play_date || null;
            var firstDj = (sg && sg.first_play_dj) || up.first_play_dj || null;
            return { plays: (sg && sg.plays) || (first ? 1 : 0), first: first, dj: firstDj, song: up.song || null };
          });
        }).catch(function() { return null; });
        var color = colorCache[t.cid];
        if (color === undefined && deps.colors && colorBudget > 0) {
          colorBudget--;
          color = deps.colors("https://i.ytimg.com/vi/" + t.cid + "/mqdefault.jpg").then(function(c) { newColors[t.cid] = c || false; return c; }, function() { return null; });
        }
        return Promise.all([history, Promise.resolve(color)]).then(function(got) {
          var h = got[0];
          var out = Object.assign({}, t);
          if (h && h.first) {
            var djid = h.dj ? deps.uidOf(h.dj) : false;
            var show = djid && !deps.hidden(djid);
            out.plays = h.plays;
            out.first = h.first;
            out.dj = show ? h.dj : null;
            out.djid = show ? djid : null;
            if (h.song) out.song = h.song;
          } else {
            out.plays = 0;
          }
          if (got[1] && got[1].color) out.c = got[1].color;
          return out;
        });
      })).then(function(rows) {
        var updates = {};
        Object.keys(newColors).forEach(function(cid) { updates["discoverCache/colors/" + cid] = newColors[cid]; });
        return (Object.keys(updates).length ? db.ref().update(updates).catch(function() {}) : Promise.resolve()).then(function() { return rows; });
      });
    });
  };

  // The chat peek (discover/chat) is retired: nothing reads it (the chat is
  // for members only), it put members' messages where anyone could read them,
  // and building it downloaded each message a second time. Clear what's left.
  var retire = function() {
    return db.ref("discover/chat").set(null).catch(function() {});
  };

  return {
    // a chart period now, e.g. after a play (the week) or daily (the rest)
    refreshPeriod: refreshPeriod,
    refreshAllTime: refreshAllTime,
    refreshNew: refreshNew,
    // a mod fixed uploads' tags: published rows follow
    retag: retag,
    refreshThemes: refreshThemes,
    refreshFires: refreshFires,
    // the week in numbers: this week's after a play, and the week before once it's over
    refreshStats: function() { return roomStats.refresh(); },
    finishStats: function() { return roomStats.finish(); },
    // clear what's left of retired data (the old chat peek)
    retire: retire,
    // daily: tag fixes go on everything published (lib/tag-fixes.js)
    sweepFixes: function() { return fixes.sweep(); }
  };
}

module.exports = {
  weekId: weekId,
  monthId: monthId,
  yearId: yearId,
  rangeOf: rangeOf,
  previousId: previousId,
  counts: counts,
  buildChart: buildChart,
  pickUpload: pickUpload,
  withMovement: withMovement,
  seenKeys: seenKeys,
  releaseDate: releaseDate,
  newReleases: newReleases,
  roomTags: roomTags,
  eachRow: eachRow,
  themeNights: themeNights,
  themeRuns: themeRuns,
  djFires: djFires,
  createDiscover: createDiscover,
  playLogWindow: playLogWindow,
  contentOf: contentOf,
  NEW_DAYS: NEW_DAYS
};
