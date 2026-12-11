#!/usr/bin/env node
// The room's play history toolkit. Run from the bot's folder:
//   npm run history -- <command> [options]
// See tools/history/README.md.
"use strict";
var fs = require("fs");
var path = require("path");
var store = require("./store");
var sources = require("./sources");
var reconcile = require("./reconcile");
var report = require("./report");
var publish = require("./publish");
var verify = require("./verify");
var genres = require("./genres");
var archive = require("./archive");
var library = require("./library");
var countdown = require("./countdown");
var countdownBackfill = require("./countdown-backfill");
var waybackLfm = require("./wayback-lfm");
var tags = require("../../lib/tags");

var ROOT = path.join(__dirname, "..", "..");
var HELP = `play history: join ADAM, Last.fm and the room's database into one history

  npm run history -- <command> [options]

getting the data in
  import-discord <export.json|link|discord-plays.csv> [--archive] [--all]   the Discord play log
        (#last-played, DiscordChatExporter's JSON; a Google Drive link shared as "anyone with the link"
        works): every play with its DJ, used where no other log has them (ADAM's end to the play log's start)
  import-adam <file.csv|link> [more]  ADAM's export: CSVs, one per tab (TRAX, ARTISTS, djs, TRAX RAW, PLAYZ),
        or a Google Sheets link shared as "anyone with the link" (the whole sheet imports every tab)
        [--kind tracks|plays|links|raws|artists|djs]   if it can't tell from the columns
        [--archive]   keep a copy in the room's database, so any rebuild (e.g. the GitHub Action) has it
  fetch-firebase [--only globalTracks,songHistory,...] [--full]   read the room's database as the bot, ADAM's
        moved history included (globalTracks, globalTrackRaws, globalArtists, globalDjs). It reads only
        what's new: the play log since the last run, and the lists of DJs in the room since then (all
        of them every 28 days); --full reads everything
  undo-tags [--run <id>] [--write]    put back the upload tags the latest publish (or that run) changed;
        uploads retagged since are left alone. With publish --off, the room is back as it was
  genres [--artists 5000] [--tracks 3000] [--discogs 1200]   each played track's genres: Last.fm tags of
        its artists and itself, Discogs styles (DISCOGS_TOKEN), SoundCloud's genre; most played first,
        each asked once. genre-map.csv turns tags into the room's genres (refresh does this too)
  check-artists [--max-quota 3000]    look up on YouTube Music the artists whose accents the logs
        disagree on (100 quota units each, most played first; refresh does this too). reconcile after
  probe [path ...]                    how each path is laid out (fields and kinds of values, no data)
  import-firebase <export.json>       or a Firebase console export instead
  fetch-lastfm [--user a,b]           every scrobble (default LASTFM_USERNAME); later runs fetch only new ones
  import-lastfm <file.csv> [--user name]   or a CSV export of scrobbles
  enrich [--limit 3000]               ask Last.fm how it spells the most-played artists
  verify-uploads [--limit N] [--recheck-days 90] [--max-quota 3000]
        ask YouTube/SoundCloud what each upload is, and if it still exists (YouTube quota is
        shared with the bot: at most --max-quota units per run, so the room never runs short)

making sense of it
  reconcile [--window 10] [--adam-tz auto|America/Chicago|-6] [--accent-min 2]
        --accent-min: how many logs must write a name or word with its accents
        before it's restored (a trusted source counts on its own)
  report                              summary.md and CSVs in the data folder
  review apply <review.csv>           save your merge/separate answers, then reconcile again
  lookup "Artist - Title"             what the history knows about one song
  status                              what's been imported

using it
  publish [--write] [--restore-accents] [--retag] [--tidy junk|rsn] [--min-confidence 0.9] [--review-limit 300]
        --tidy junk: take out upload junk (Official Video, HD, Visualizer, | text, - Topic...)
        --tidy rsn:  also lay tags out in Rohn Standard Notation (feat., versions in parentheses)
        both write each artist one way everywhere, and skip tags a mod fixed or tag-exceptions.csv lists
        refuses when the history got worse (fewer tracks or plays than last time, mass retags,
        tracks joining many artists); --force sends it anyway
  publish --off                       switch the bot back to the old counts
  library [--write] [--no-years]      Discover's library pages (genres, DJs, artists, years, Rising, On this
        day); publish --write does this too. Reads the year playlists from YouTube Music (no quota).
        Also ranks the year-end countdown (countdown.csv; with --write, countdownRank for the bot)
  countdown-backfill [--from 2016] [--to 2025] [--write]   the year-end countdown's lists for the years
        before it was counted down live, each as the history stood on its December 31 (the weekly run
        does this once by itself); a year counted down live is never written over
  wayback-lfm [--from 2016] [--to 2025] [--minutes 600] [--write]   the backfilled years' Last.fm listeners
        at each year's end, from Last.fm's pages as the Wayback Machine saved them; run it from a computer
        archive.org answers (it refuses GitHub's runners), with the bot's .env. Saves only what it finds
        (countdownLfm); the next countdown backfill ranks by and shows them
  refresh [--publish]                 fetch-firebase + fetch-lastfm + verify-uploads + reconcile + report (+ publish --write)

options
  --dir <folder>   where the database and reports live (default: history-data/ in the bot's folder)
`;

function parseArgs(argv) {
  var out = { _: [] };
  for (var i = 0; i < argv.length; i++) {
    var a = argv[i];
    if (a.slice(0, 2) === "--") {
      var eq = a.indexOf("=");
      var k = (eq === -1 ? a.slice(2) : a.slice(2, eq)).replace(/-([a-z])/g, function(m, c) { return c.toUpperCase(); });
      if (eq !== -1) out[k] = a.slice(eq + 1);
      else if (argv[i + 1] != null && argv[i + 1].slice(0, 2) !== "--") out[k] = argv[++i];
      else out[k] = true;
    } else out._.push(a);
  }
  return out;
}

function loadEnv() {
  var env = Object.assign({}, process.env);
  var file = path.join(ROOT, ".env");
  if (fs.existsSync(file) && typeof process.loadEnvFile === "function") {
    var before = Object.assign({}, process.env);
    process.loadEnvFile(file);
    Object.keys(process.env).forEach(function(k) { if (!(k in before)) env[k] = process.env[k]; });
  }
  return env;
}

function log(s) { console.log(s); }

// Discover's library pages, then the year-end countdown's ranking (bot-only:
// countdownRank, countdown.js). The ranking failing never stops the pages.
async function pages(db, env, opts) {
  await library.publishLibrary(db, env, opts, log);
  try {
    await countdown.publishRank(db, env, { dir: opts.dir, write: opts.write }, log);
    // the earlier years' lists, once (countdown-backfill.js)
    if (opts.write) await countdownBackfill.ensureBackfill(db, env, {}, log);
  } catch (e) {
    log("countdown: couldn't work out the ranking (" + e.message + "); the bot keeps the last one");
  }
}

async function main() {
  var args = parseArgs(process.argv.slice(2));
  var cmd = args._.shift();
  if (!cmd || cmd === "help" || args.help) { console.log(HELP); return; }
  var dir = path.resolve(args.dir || path.join(ROOT, "history-data"));
  var env = loadEnv();
  var db = store.open(dir);
  var t0 = Date.now();

  switch (cmd) {
    case "import-adam": {
      if (!args._.length) throw new Error("which file? import-adam <file.csv or link>");
      var inputs = [];
      for (var f of args._) (await archive.fetchInputs(f, dir)).forEach(function(x) { x.from = f; inputs.push(x); });
      if (inputs.length > 1 && args.kind) throw new Error("--kind only works with one file or tab at a time");
      for (var input of inputs) {
        var r = await sources.importAdam(db, input.file, args.kind, log);
        log((input.tab ? "tab " + input.tab + " (" + input.name + ")" : input.name) + ": " + r.rows + " rows read, " + r.written + " observations" + (r.skipped ? ", " + r.skipped + " empty rows skipped" : ""));
        if (args.archive) {
          var saved = await archive.saveFile(require("./firebase").client(env), input.name, input.file, r.kind);
          // this copy is already imported: don't restore it again
          store.setState(db, saved.stateKey, true);
          log("  kept a copy in the room's database (historyArchive), so the history can be rebuilt anywhere");
        }
        if (input.file !== input.from) require("fs").unlinkSync(input.file);
      }
      break;
    }
    case "import-discord": {
      // the Discord play log (#last-played), as DiscordChatExporter's JSON, a
      // link to it, or the plays CSV a run made from it
      if (!args._[0]) throw new Error("which file? import-discord <export.json, a link to it, or discord-plays.csv>");
      var discord = require("./discord");
      var got = await discord.fetchExport(args._[0], dir);
      var playsCsv = got.file;
      if (!/\.csv$/i.test(got.file)) {
        playsCsv = path.join(dir, "discord-plays.csv");
        log("reading the Discord export...");
        var made = await discord.toCsv(got.file, playsCsv, { since: args.all ? null : discord.KEEP_FROM, log: log });
        log("  " + made.messages + " messages, " + made.plays + " plays by " + made.djs + " DJs (" + new Date(made.from).toISOString().slice(0, 10) + " to " + new Date(made.to).toISOString().slice(0, 10) + "); " + made.kept + " kept" + (args.all ? "" : ", from November 2022 on"));
        if (got.downloaded) require("fs").unlinkSync(got.file);
      }
      var imported = await discord.importCsv(db, playsCsv, log);
      log("discord: " + imported + " plays in the history");
      if (args.archive) {
        var kept = await archive.saveFile(require("./firebase").client(env), "discord-plays.csv", playsCsv, "discord");
        store.setState(db, kept.stateKey, true);
        log("  kept a copy in the room's database (historyArchive), so the history can be rebuilt anywhere");
      }
      break;
    }
    case "import-firebase": {
      if (!args._[0]) throw new Error("which file? import-firebase <export.json>");
      log(JSON.stringify(sources.importFirebaseFile(db, args._[0], log)));
      break;
    }
    case "probe":
      await sources.probeFirebase(env, args._.length ? args._ : ["globalTracks", "globalTrackRaws", "globalArtists", "globalDjs", "songHistory", "playLog", "tagLog"], log);
      break;
    case "fetch-firebase":
      log(JSON.stringify(await sources.fetchFirebase(db, env, { only: args.only, dir: dir, full: !!args.full }, log)));
      break;
    case "fetch-lastfm": {
      var users = String(args.user || env.LASTFM_USERNAME || "").split(",").filter(Boolean);
      if (!users.length) throw new Error("which Last.fm user? set LASTFM_USERNAME or pass --user");
      for (var u of users) log(u + ": " + (await sources.fetchLastfm(db, env.LASTFM_APIKEY, u, log)) + " scrobbles in the history");
      break;
    }
    case "import-lastfm": {
      if (!args._[0]) throw new Error("which file? import-lastfm <file.csv>");
      var res = await sources.importLastfmCsv(db, args._[0], args.user || env.LASTFM_USERNAME, log);
      log(res.rows + " rows, " + res.written + " scrobbles" + (res.skipped ? ", " + res.skipped + " unreadable rows skipped" : ""));
      break;
    }
    case "verify-uploads":
      await verify.verifyUploads(db, env, { limit: args.limit, recheckDays: args.recheckDays, maxQuota: args.maxQuota }, log);
      break;
    case "undo-tags":
      await publish.undoTags(env, { run: args.run, write: !!args.write }, log);
      break;
    case "genres":
      await genres.fetchLastfmTags(db, env.LASTFM_APIKEY, { artists: args.artists, tracks: args.tracks }, log);
      await genres.fetchDiscogs(db, env.DISCOGS_TOKEN, { discogs: args.discogs }, log);
      genres.assignGenres(db, dir, log);
      break;
    case "check-artists":
      await verify.checkArtists(db, env, { maxQuota: args.maxQuota }, log);
      break;
    case "enrich":
      await sources.enrichArtists(db, env.LASTFM_APIKEY, Number(args.limit) || 3000, log);
      break;
    case "reconcile":
      reconcile.reconcile(db, { dir: dir, window: Number(args.window) || 10, adamTz: args.adamTz || "auto", accentMin: args.accentMin, log: log });
      break;
    case "report":
      report.report(db, dir, log);
      break;
    case "review": {
      var sub = args._.shift();
      if (sub === "apply") {
        if (!args._[0]) throw new Error("which file? review apply <review.csv>");
        await report.applyReview(db, args._[0], log);
      } else {
        var n = report.exportReview(db, path.join(dir, "review.csv"));
        log(n + " to look at in " + path.join(dir, "review.csv"));
      }
      break;
    }
    case "publish":
      await publish.publish(db, env, {
        dir: dir, write: !!args.write, off: !!args.off, retag: !!args.retag, restoreAccents: !!args.restoreAccents,
        minConfidence: args.minConfidence, existing: args.existing, reviewLimit: args.reviewLimit, force: !!args.force, tidy: args.tidy
      }, log);
      // Discover's library pages go with every publish
      if (args.write && !args.off) await pages(db, env, { dir: dir, write: true });
      break;
    case "countdown-backfill":
      await countdownBackfill.backfill(db, env, { write: !!args.write, from: args.from, to: args.to }, log);
      break;
    case "wayback-lfm":
      await waybackLfm.gather(db, env, { write: !!args.write, from: args.from, to: args.to, minutes: args.minutes }, log);
      break;
    case "library":
      await pages(db, env, { dir: dir, write: !!args.write, fetchYears: !args.noYears });
      break;
    case "refresh": {
      log("== room database");
      await sources.fetchFirebase(db, env, { dir: dir, full: !!args.full }, log);
      if (env.LASTFM_APIKEY && env.LASTFM_USERNAME) {
        log("== Last.fm");
        // the room's scrobbles add to its history; a refusal (Last.fm keeps
        // them for Pro accounts now) leaves them out, not the whole run
        try {
          await sources.fetchLastfm(db, env.LASTFM_APIKEY, env.LASTFM_USERNAME, log);
        } catch (e) {
          if (!sources.lastfmRefused(e)) throw e;
          log("::warning::Last.fm scrobbles skipped: " + e.message);
        }
      }
      log("== uploads");
      var checked = await verify.verifyUploads(db, env, { maxQuota: args.maxQuota }, log);
      // gone videos that carried "Unavailable" or "Advert": their archived pages
      await verify.archivePages(db, { dir: dir }, log);
      log("== reconcile");
      var rec = { dir: dir, window: Number(args.window) || 10, adamTz: args.adamTz || "auto", accentMin: args.accentMin, log: log };
      reconcile.reconcile(db, rec);
      // artists whose accents the logs disagree on, looked up on YouTube Music
      // with the quota left; when any were, reconcile again with the answers
      var artists = await verify.checkArtists(db, env, { maxQuota: args.maxQuota, quotaUsed: checked && checked.quotaUsed }, log);
      if (artists.checked) { log("== reconcile (with YouTube Music's answers)"); reconcile.reconcile(db, rec); }
      log("== genres");
      await genres.fetchLastfmTags(db, env.LASTFM_APIKEY, {}, log);
      await genres.fetchDiscogs(db, env.DISCOGS_TOKEN, {}, log);
      genres.assignGenres(db, dir, log);
      report.report(db, dir, log);
      if (args.publish) {
        log("== publish");
        await publish.publish(db, env, { dir: dir, write: true, restoreAccents: !!args.restoreAccents, retag: !!args.retag, minConfidence: args.minConfidence, reviewLimit: args.reviewLimit, force: !!args.force, tidy: args.tidy }, log);
        log("== Discover's library");
        await pages(db, env, { dir: dir, write: true });
      }
      break;
    }
    case "lookup": {
      var q = args._.join(" ");
      var p = tags.parse(q, null);
      var k = tags.keysOf(p);
      log("reads as: " + tags.format(p) + "\n  key: " + k.track + (p.weak ? "  (too vague to match on)" : ""));
      var v = db.prepare("SELECT track_id FROM variants WHERE track_key = ? LIMIT 1").get(k.track) ||
        db.prepare("SELECT id track_id FROM tracks WHERE keys LIKE ? LIMIT 1").get('%"' + k.track.replace(/[%_]/g, "") + '"%') ||
        db.prepare("SELECT track_id FROM variants WHERE song_key = ? LIMIT 1").get(k.song);
      if (!v) { log("  not in the history (run reconcile?)"); break; }
      var t = /** @type {any} */ (db.prepare("SELECT * FROM tracks WHERE id = ?").get(v.track_id));
      var iso = function(ms) { return ms ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : "?"; };
      log("track " + t.id + ": " + t.artist + " - " + t.title);
      log("  " + t.plays + " plays (" + t.scrobbles + " on Last.fm), " + t.djs + " DJs, " + t.uploads + " uploads, " + t.spellings + " spellings");
      log("  first: " + iso(t.first_play_at) + " by " + (t.first_play_dj || "unknown") + (t.first_dj && t.first_dj !== t.first_play_dj ? " (first known DJ: " + t.first_dj + ", " + iso(t.first_dj_at) + ")" : ""));
      log("  last:  " + iso(t.last_play_at) + " by " + (t.last_play_dj || "unknown"));
      var gRow = /** @type {any} */ (db.prepare("SELECT name FROM sqlite_master WHERE name = 'track_genres'").get() && db.prepare("SELECT genres, why FROM track_genres WHERE track_id = ?").get(t.id));
      if (gRow && JSON.parse(gRow.genres).length) log("  genres: " + JSON.parse(gRow.genres).join(", ") + "  (" + gRow.why + ")");
      db.prepare("SELECT artist, title, seen, scrobbles, sources FROM variants WHERE track_id = ? ORDER BY seen DESC LIMIT 25").all(t.id).forEach(function(r) {
        log("    " + String(r.seen).padStart(6) + "×  " + r.artist + " - " + r.title + "  [" + r.sources + "]");
      });
      var s = /** @type {any} */ (db.prepare("SELECT * FROM songs WHERE id = ?").get(t.song_id));
      if (s && s.versions > 1) {
        log("  all " + s.versions + " versions: " + s.plays + " plays");
        db.prepare("SELECT artist, title, plays FROM tracks WHERE song_id = ? ORDER BY plays DESC").all(s.id).forEach(function(r) { log("    " + String(r.plays).padStart(6) + "  " + r.artist + " - " + r.title); });
      }
      break;
    }
    case "status": {
      var rows = /** @type {Array<any>} */ (db.prepare("SELECT source, count(*) n, sum(role='play') plays, min(at) f, max(at) l FROM obs GROUP BY source ORDER BY source").all());
      if (!rows.length) log("nothing imported yet in " + dir);
      rows.forEach(function(r) {
        log(r.source.padEnd(22) + String(r.n).padStart(10) + " rows" + String(r.plays || 0).padStart(10) + " plays   " +
          (r.f ? new Date(r.f).toISOString().slice(0, 10) + " → " + new Date(r.l).toISOString().slice(0, 10) : ""));
      });
      var st = store.getState(db, "reconcile");
      if (st) log("last reconcile: " + new Date(st.at).toISOString() + " (" + st.seconds + "s)");
      var d = db.prepare("SELECT count(*) n FROM decisions").get().n;
      if (d) log(d + " review answers saved");
      break;
    }
    default:
      console.log(HELP);
      process.exitCode = 1;
  }
  if (Date.now() - t0 > 5000) log("done in " + Math.round((Date.now() - t0) / 1000) + "s");
  db.close();
}

main().catch(function(e) {
  console.error("error: " + (e && e.message || e));
  // where it happened, so a failed run in CI says which line to look at
  if (e && e.stack) console.error(e.stack.split("\n").slice(1, 6).join("\n"));
  process.exitCode = 1;
});
