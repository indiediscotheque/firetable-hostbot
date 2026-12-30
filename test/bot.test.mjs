// End-to-end tests: the real app.js against the database and auth emulators,
// with fake YouTube / SoundCloud answers (fake-services.js). Only what the
// room can't do without (CLAUDE.md, "Tests"): it plays on through outages,
// broken tracks and lookups that never answer, a restart re-runs nothing,
// every play reaches the play log, names and ranks hold, the mods' tools
// work, and long lists are read a page at a time. Run inside the emulators
// (see README):
//   cd test && npx firebase emulators:exec --only database,auth --project demo-ft "node bot.test.mjs"
// Pass a scenario name to run just that one.
import { spawn } from "child_process";
import { readFileSync, mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { fileURLToPath } from "url";
import { createRequire } from "module";
const tags = createRequire(import.meta.url)("../lib/tags.js");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FAKES = fileURLToPath(new URL("./fake-services.js", import.meta.url));
const DB = "http://127.0.0.1:9000", NS = "?ns=demo-ft", OWNER = { Authorization: "Bearer owner" };
const get = async (p) => (await fetch(DB + p + ".json" + NS, { headers: OWNER })).json();
const put = (p, v) => fetch(DB + p + ".json" + NS, { method: "PUT", headers: OWNER, body: JSON.stringify(v) });
const post = async (p, v) => (await (await fetch(DB + p + ".json" + NS, { method: "POST", headers: OWNER, body: JSON.stringify(v) })).json()).name;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the bot's account in the auth emulator, and the real rules on the test database
const AUTH = "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:";
const account = async (method) => (await (await fetch(AUTH + method + "?key=fake", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "bot@test.dev", password: "botpass123", returnSecureToken: true }) })).json()).localId;
const BOT = (await account("signUp")) || (await account("signInWithPassword"));
await fetch(DB + "/.settings/rules.json" + NS, { method: "PUT", headers: OWNER, body: readFileSync(new URL("../firebase-rules.json", import.meta.url)) });

// someone says something in chat (written as the owner, like the site would)
const say = async (uid, txt) => {
  const id = await post("/chatData", { id: uid, name: uid, txt, time: { ".sv": "timestamp" } });
  await post("/chatFeed", { chatID: id });
};
const ended = () => ({ type: 1, cid: "old", title: "Old", artist: "Old", started: Date.now() - 300000, duration: 100, djid: "dj2", djname: "dj2",
  url: "https://www.youtube.com/watch?v=old", image: "https://img.example/o.jpg", postedDate: 1577836800000 });
const base = (extra) => Object.assign({
  users: {
    [BOT]: { username: "hostbot", hostbot: true, status: true },
    dj1: { username: "dj1", status: true }, dj2: { username: "dj2", status: true },
    boss: { username: "boss", status: true, mod: true, supermod: true }
  },
  nameClaim: { hostbot: BOT, dj1: "dj1", dj2: "dj2", boss: "boss" },
  table: [{ name: "dj1", id: "dj1", plays: 0 }, { name: "dj2", id: "dj2", plays: 0 }],
  playdex: 1,
  songToPlay: ended()
}, extra);
const nowPlaying = (djid, cid) => ({
  table: [{ name: "dj1", id: "dj1", plays: 1 }, { name: "dj2", id: "dj2", plays: 0 }], playdex: 0,
  songToPlay: { type: 1, cid, title: "Now", artist: "Now", started: Date.now(), duration: 600, djid, djname: djid,
    url: "https://www.youtube.com/watch?v=" + cid, image: "https://img.example/n.jpg", postedDate: 1577836800000, key: "kx" }
});
const yt = (cid, name) => ({ type: 1, cid, name: name || "Art - " + cid });
const sc = (cid, name) => ({ type: 2, cid, name: name || "SC - " + cid });

function startBot(scenario, env = {}) {
  const p = spawn(process.execPath, ["-r", FAKES, "app.js"], {
    cwd: ROOT,
    env: Object.assign({
      PATH: process.env.PATH, HOME: process.env.HOME, SCENARIO: scenario, AUTODJ: "false", TRACKBROKEN_MESSAGES: "true",
      FIRETABLE_USER: "bot@test.dev", FIRETABLE_PASS: "botpass123", FIREBASE_KEY: "fake", FIREBASE_AUTH: "demo-ft.firebaseapp.com",
      FIREBASE_DB: "http://127.0.0.1:9000?ns=demo-ft", SOUNDCLOUD_KEY: "web-client-id",
      YTMUSIC_SYNC: "false",
      CACHE_DIR: mkdtempSync(join(tmpdir(), "ft-bot-cache-")) // each run's database is new: no copies from the last
    }, env)
  });
  p.out = "";
  p.stdout.on("data", (d) => (p.out += d));
  p.stderr.on("data", (d) => (p.out += d));
  return p;
}
const waitFor = async (p, text, ms = 10000) => {
  const t = Date.now();
  while (Date.now() - t < ms) { if (p.out.includes(text)) return true; await sleep(100); }
  return false;
};
let failures = 0;
const check = (ok, msg) => { console.log((ok ? "  PASS " : "  FAIL ") + msg); if (!ok) failures++; };
const said = (st) => Object.values(st.chatData || {}).filter((c) => c.id === BOT).map((c) => c.txt);
const flags = (list) => Object.values(list || {}).filter((t) => t.flagged).map((t) => t.cid + ":" + t.flagged.code);
const healthy = async (p) => {
  const st = await get("/");
  const botMsgs = Object.values(st.chatData || {}).filter((c) => c.id === BOT);
  check(p.exitCode === null && !/TypeError|ReferenceError|unhandled error|PERMISSION_DENIED|permission_denied/i.test(p.out), "bot still running, no errors or refused writes in its log");
  check(botMsgs.every((c) => c.feedID && st.chatFeed && st.chatFeed[c.feedID] && st.chatFeed[c.feedID].chatID), "the bot's chat messages are linked to their feed entries");
};

const scenarios = {
  async yt_outage() {
    await put("/", base({ queues: { dj1: { k1: yt("yt1"), k2: yt("yt2") }, dj2: { s1: sc("sc1") } } }));
    const p = startBot("yt_outage");
    await sleep(8000);
    const st = await get("/");
    check(flags(st.queues.dj1).length === 0 && JSON.stringify(Object.keys(st.queues.dj1)) === '["k1","k2"]', "YouTube outage: nothing flagged, list untouched");
    check(st.songToPlay.cid === "sc1" && st.songToPlay.djid === "dj2", "decks passed to the DJ with a SoundCloud track");
    check(said(st).filter((t) => /can't reach YouTube/.test(t)).length === 1, "room told once");
    check(typeof st.botSeen === "number" && Math.abs(Date.now() - st.botSeen) < 60000, "heartbeat: botSeen holds the server's time (" + st.botSeen + ")");
    await healthy(p);
    return p;
  },
  async yt_deleted_and_bad_art() {
    await put("/", base({ queues: { dj1: { k1: yt("dead1"), k2: yt("badart") }, dj2: { s1: yt("yt2") } } }));
    const p = startBot("yt_deleted");
    await sleep(3500);
    const st = await get("/");
    check(JSON.stringify(flags(st.queues.dj1)) === '["dead1:2"]' && st.songToPlay.cid === "badart" && st.table[0].plays === 1,
      "deleted video flagged (code 2), next track plays, one play counted");
    check(st.colors && st.colors.color === "#fff" && /couldn't read the artwork's colours/.test(p.out), "unreadable artwork: plain colours, logged, no crash");
    await healthy(p);
    return p;
  },
  async soundcloud_web_api() {
    await put("/", base({ queues: { dj1: { k1: sc("sc404"), k2: sc("sc503") }, dj2: { s1: yt("yt1") } } }));
    const p = startBot("sc");
    await sleep(7000);
    const st = await get("/");
    check(/soundcloud: web API with SOUNDCLOUD_KEY/.test(p.out), "default: SoundCloud's web API with SOUNDCLOUD_KEY");
    check(JSON.stringify(flags(st.queues.dj1)) === '["sc404:4"]', "404 flagged (code 4), 503 not");
    check(st.songToPlay.cid === "yt1", "SoundCloud down: decks passed on");
    await healthy(p);
    return p;
  },
  async replay_and_skips() {
    // the playing song is linked in the library, with a genre: its Recent row gets it (g)
    await put("/", base(Object.assign(nowPlaying("dj1", "yt1"), { queues: { dj1: { k1: yt("yt3") }, dj2: { s1: yt("yt2") } },
      globalTracks: { "1yt1": { song: "sg1" } }, globalSongs: { sg1: { genres: ["Nu-Disco"] } } })));
    await say("boss", "!skip"); // sent before the restart
    const before = await get("/songToPlay");
    const p = startBot("skips", { YT_DELAY: "800" });
    check(await waitFor(p, "Listening now."), "bot says Listening now.");
    await sleep(1500);
    check((await get("/songToPlay")).started === before.started, "an old !skip isn't re-run after a restart");
    await Promise.all([say("boss", "!skip"), say("boss", "!skip"), say("boss", "!skip")]);
    await sleep(3000);
    const st = await get("/");
    check(Object.keys(st.songHistory || {}).length === 1 && st.songToPlay.djid === "dj2", "three quick skips skip one song");
    check(Object.values(st.songHistory || {})[0]?.g === "Nu-Disco", "a play's Recent row gets its song's genre (" + JSON.stringify(Object.values(st.songHistory || {})[0]?.g) + ")");
    check(said(st).filter((t) => /Hang on, boss, the next song is already loading/.test(t)).length === 1, "skips while it loads get one \"hang on\"");
    await healthy(p);
    return p;
  },
  async broken_tracks_at_the_top() {
    // DJs park broken tracks at the top of big lists. The bot must find the
    // first playable one quickly (one indexed read, not hundreds of pages),
    // skip an old flag that has no date, and say why when there's nothing.
    const list = {};
    for (let i = 0; i < 8635; i++) { // the size of a real DJ's list, with its 1,371 flagged tracks on top
      const key = "-Ok" + String(i).padStart(5, "0");
      list[key] = Object.assign(yt("yc" + i, "Art - Song " + i), i < 1370 ? { flagged: { date: 1, code: 2 } } : i === 1370 ? { flagged: { code: 8 } } : {});
    }
    const dead = { a: Object.assign(yt("dd1"), { flagged: { date: 1, code: 2 } }), b: Object.assign(yt("dd2"), { flagged: { code: 8 } }) };
    await put("/", base({
      users: {
        [BOT]: { username: "hostbot", hostbot: true, status: true },
        dj1: { username: "dj1", status: true, selectedList: "big" }, dj2: { username: "dj2", status: true },
        boss: { username: "boss", status: true, mod: true, supermod: true }
      },
      playlists: { dj1: { big: { name: "Big", list } } },
      queues: { dj2: dead }
    }));
    const p = startBot("broken_top");
    await waitFor(p, "Listening now.");
    let st;
    for (let i = 0; i < 40; i++) { await sleep(250); st = await get("/songToPlay"); if (st && st.djid === "dj1") break; }
    check(st && st.djid === "dj1" && st.cid === "yc1371", "1,371 flagged tracks on top, and an old flag with no date: plays the first good one (" + (st && st.cid) + ")");
    check(!/no answer in|couldn't check the track on that DJ's playlist/.test(p.out), "found well within the time limit");
    await say("boss", "!skip");
    await waitFor(p, "nothing playable", 8000);
    await sleep(1000);
    st = await get("/");
    check(!(st.table || []).some((x) => x && x.id === "dj2"), "every track flagged: off the decks");
    check(said(st).some((t) => /dj2's DJ playlist has nothing I can play, so they're off the decks/.test(t)) &&
      Object.values((st.notices || {}).dj2 || {}).some((n) => /Your DJ playlist has nothing I can play/.test(n.txt)), "and told why, in chat and privately");
    await healthy(p);
    return p;
  },
  async play_history() {
    // the history was published: "Foals - My Number" is track t1, first played
    // in 2016, 41 plays (60 counting its remix); a DJ brings a new upload of it
    const key = tags.hash(tags.trackKey("Foals", "My Number"));
    const workKey = tags.hash(tags.songKey("Foals", "My Number"));
    const first = Date.UTC(2016, 7, 23, 21, 52);
    await put("/", base({
      queues: { dj1: { k1: yt("yt9", "Foals - My Number (Official Video)") }, dj2: { s1: yt("yt2") } },
      globalSongsMeta: { ready: true },
      globalSongs: { t1: { artist: "Foals", title: "My Number", work: "s1", plays: 41, first_play_date: first, first_play_dj: "understater", last_play_date: first + 1000, last_play_dj: "eve" } },
      globalWorks: { s1: { artist: "Foals", title: "My Number", plays: 60, versions: 2, first_play_date: first } },
      globalSongKeys: { [key]: "t1" },
      globalWorkKeys: { [workKey]: "s1" },
      globalTracks: { "1yt8": { artist: "Foals", title: "My Number", song: "t1", type: 1 } },
      tagReview: { q1: { n: 1, a: "Foals - My Number", b: "Foals - My Numbr", a_key: "foals|mynumber|", b_key: "foals|mynumbr|", why: "similar title" } }
    }));
    const p = startBot("history");
    await waitFor(p, "Listening now.");
    await sleep(2500);
    let st = await get("/");
    check(st.globalTracks && st.globalTracks["1yt9"] && st.globalTracks["1yt9"].song === "t1", "a new upload of a known song is linked to its track by its tags");
    check(st.globalTracks["1yt9"].artist === "Foals" && st.globalTracks["1yt9"].title === "My Number", "and is written the track's way, not the upload's (" + JSON.stringify(st.globalTracks["1yt9"]) + ")");
    check(st.tagUpdate && st.tagUpdate.adamData.artist === "Foals" && st.tagUpdate.adamData.track_name === "My Number", "the room sees the track's tags");
    check(Object.values(st.queues.dj1).some((t) => t.cid === "yt9" && t.name === "Foals - My Number"), "and so does the DJ's queue");
    check(st.globalSongs.t1.plays === 42 && st.globalWorks.s1.plays === 61 && st.globalSongs.t1.last_play_dj === "dj1", "the play is counted on the track and on the song (all versions)");
    const ad = st.tagUpdate && st.tagUpdate.adamData || {};
    check(st.tagUpdate && st.tagUpdate.cid === "yt9" && ad.playcount === 41 && ad.all_versions_playcount === 60 && /^2016-08-23/.test(ad.first_play || "") && ad.first_play_dj === "understater" && ad.last_play_dj === "eve",
      "the room sees the true first play (2016), its own count and the all-versions count");
    check(Object.values(st.playLog || {}).some((e) => e.k === "1old" && e.dj === "dj2" && e.w), "the song that ended is in the permanent play log");
    await say("dj2", "!plays");
    await say("dj2", "!review");
    await say("boss", "!review");
    await say("boss", "!same 1");
    await say("boss", "!fixtags Foals - My Number");
    await sleep(2500);
    st = await get("/");
    const s = said(st);
    check(s.some((t) => /Played 41 times before \(60 counting every version\)\. First played 2016-08-23 by understater/.test(t)), "!plays tells the room the track's history");
    check(s.some((t) => /Only mods can sort out tags, dj2/.test(t)) && s.some((t) => /#1 \(1 waiting\): same track\?/.test(t)), "!review: mods only, shows the next question");
    check(st.tagReview.q1.decision === "merge" && st.tagReview.q1.by === "boss", "!same records a mod's answer for the next history refresh");
    const log = Object.values(st.tagLog || {});
    check(log.some((e) => e.k === "1yt9" && e.a === "Foals" && e.t === "My Number" && e.by === "boss" && e.ft === "My Number"), "!fixtags is logged with what it replaced");
    check(st.globalSongKeys[key] === "t1" && st.globalSongs.t1.title === "My Number", "the fixed spelling points at the same track");
    // the upload is really the remix: it moves to the remix's track, and the
    // original keeps its name and its other upload
    await say("boss", "!fixtags Foals - My Number (Lemaitre Remix)");
    await sleep(2500);
    st = await get("/");
    const remixId = st.globalTracks["1yt9"].song;
    check(remixId && remixId !== "t1" && st.globalTracks["1yt8"].song === "t1", "a fix to another version moves the upload to that version's track");
    check(st.globalSongs.t1.title === "My Number" && st.globalSongs[remixId] && st.globalSongs[remixId].title === "My Number (Lemaitre Remix)" && st.globalSongs[remixId].work === "s1",
      "the original keeps its name; the remix is its own track of the same song");
    check(st.globalSongKeys[tags.hash(tags.trackKey("Foals", "My Number (Lemaitre Remix)"))] === remixId, "the remix's spelling finds the remix next time");
    await healthy(p);
    return p;
  },
  async remove_respects_rank() {
    await put("/", base({
      users: Object.assign(base().users, { mod1: { username: "mod1", status: true, mod: true } }),
      nameClaim: Object.assign(base().nameClaim, { mod1: "mod1" }),
      table: [{ name: "dj1", id: "dj1", plays: 0 }, { name: "dj2", id: "dj2", plays: 0 }, { name: "boss", id: "boss", plays: 0 }],
      queues: { dj1: { k1: yt("yt1") }, dj2: { s1: yt("yt2") }, boss: { b1: yt("yt3") } }
    }));
    const p = startBot("ranks");
    await waitFor(p, "Listening now.");
    await sleep(1500);
    await say("mod1", "!remove boss");
    await say("mod1", "!remove dj2");
    await sleep(1500);
    const st = await get("/");
    const ids = (st.table || []).map((d) => d.id);
    check(ids.includes("boss") && said(st).some((t) => /You can't remove boss, mod1/.test(t)), "a mod can't remove a supermod");
    check(!ids.includes("dj2"), "a mod can still remove a member");
    await healthy(p);
    return p;
  },
  async tracks_that_cant_play_here() {
    await put("/", base({ queues: {
      dj1: { k1: yt("noembed"), k2: yt("premiere"), k3: yt("private1"), k4: sc("scpreview"), k5: sc("scsnip"), k6: sc("scshort"), k7: yt("good1") },
      dj2: { s1: yt("yt2") }
    } }));
    const p = startBot("cant_play");
    await sleep(5000);
    const st = await get("/");
    check(JSON.stringify(flags(st.queues.dj1).sort()) === '["noembed:6","premiere:5","private1:2","scpreview:5","scshort:5","scsnip:5"]',
      "not embeddable (6), premiere (5), private (2) and SoundCloud previews (5) flagged: " + JSON.stringify(flags(st.queues.dj1).sort()));
    check(st.songToPlay.cid === "good1", "the first track that can play, plays");
    const keys = Object.keys(st.queues.dj1).sort();
    check(keys.length === 7 && !keys.some((k) => k.startsWith("k")), "every checked track moved to the bottom, none lost (" + keys.join(",") + ")");
    const told = Object.values((st.notices || {}).dj1 || {}).map((n) => n.txt);
    check(told.some((t) => /only a preview/.test(t)) && !said(st).some((t) => /only a preview|@dj1/.test(t)),
      "the DJ is told why, privately (a notice, not an @ping in chat)");
    await healthy(p);
    return p;
  },
  async members_kept_current_and_chat_pruned() {
    const chatData = {}, chatFeed = {};
    for (let i = 0; i < 30; i++) {
      const n = String(i).padStart(3, "0");
      chatData["-c" + n] = { id: "dj1", name: "dj1", txt: "old " + i, time: 1, feedID: "-f" + n };
      chatFeed["-f" + n] = { chatID: "-c" + n };
    }
    await put("/", base({ chatData, chatFeed, queues: { dj1: { k1: yt("yt1") }, dj2: { s1: yt("yt2") }, newbie: { n1: yt("yt3") } } }));
    const p = startBot("members");
    await waitFor(p, "Listening now.");
    await sleep(1500);
    let st = await get("/");
    const left = Object.keys(st.chatFeed || {}).sort();
    check(left.length === 20 && left[0] === "-f010" && !st.chatData["-c009"] && st.chatData["-c010"], "chat trimmed to the latest 20, messages and feed entries together (" + left.length + ")");
    // someone signs up after the bot started, then renames
    await put("/users/newbie", { username: "newbie", status: true });
    await sleep(500);
    await say("boss", "!add newbie");
    await sleep(1000);
    check(((await get("/table")) || []).some((d) => d && d.id === "newbie"), "!add finds a member who joined after the bot started");
    await put("/users/newbie/username", "renamed1");
    await put("/users/dj1/status", false);
    await sleep(500);
    await say("boss", "!remove renamed1");
    await say("boss", "!lastblipped dj1");
    await sleep(1500);
    st = await get("/");
    const s = said(st);
    check(!s.some((t) => /who is that/.test(t)) && !(st.table || []).some((d) => d && d.id === "newbie"), "!remove finds them by their new name");
    check(s.some((t) => /this person last blipped 0 minutes ago/.test(t)), "presence changes are noticed (!lastblipped)");
    await healthy(p);
    return p;
  },
  async names() {
    await put("/", base({
      users: Object.assign(base().users, {
        mx: { username: "MiXed", joined: 5 }, t1: { username: "Twin", joined: 1 }, t2: { username: "twin", joined: 2 }
      }),
      nameClaim: Object.assign(base().nameClaim, { MiXed: "mx" }),
      queues: { dj1: { k1: yt("yt1") }, dj2: { s1: yt("yt2") } }
    }));
    const p = startBot("names");
    await waitFor(p, "Listening now.");
    await sleep(1500);
    await say("boss", "!remove DJ2");
    await sleep(1500);
    const st = await get("/");
    check(st.nameClaim.mixed === "mx" && st.nameClaim.MiXed === "mx", "existing names get a lowercase claim (the old one stays)");
    check(st.nameClaim.twin === "t1" && /Twin and twin differ only in case/.test(p.out), "two names differing only in case: the earlier member gets it, logged");
    check(!(st.table || []).some((d) => d.id === "dj2"), "!remove DJ2 finds dj2 (any case)");
    await healthy(p);
    return p;
  },
  async trimming_and_shallow_reads() {
    const history = {};
    for (let i = 0; i < 505; i++) history["-0" + String(i).padStart(4, "0")] = { artist: "A", title: "T" + i, cid: "c" + i, type: 1, djid: "dj1", dj: "dj1" };
    history["-0h1"] = { artist: "Flag", title: "Me", cid: "yt9", type: 1, djid: "dj1", dj: "dj1" };
    const old = Date.now() - 40 * 24 * 3600 * 1000;
    await put("/", base({
      songHistory: history,
      queues: { dj1: { k1: yt("yt1") }, dj2: { s1: yt("yt2") } },
      playlists: { dj1: { pl1: { name: "one", list: { t1: yt("yt9") } }, pl2: { name: "two", list: { t2: yt("other") } } } },
      mentions: { dj1: { m1: { time: old, txt: "old" }, m2: { time: Date.now(), txt: "new" } }, dj2: { m3: { time: old, txt: "old" } } }
    }));
    const p = startBot("trim");
    await waitFor(p, "Listening now.");
    await sleep(1500);
    await say("boss", "!flagplay -0h1 broken");
    await sleep(2000);
    const st = await get("/");
    const keys = Object.keys(st.songHistory).sort();
    check(keys.length === 500 && keys[0] === "-00007", "Recent kept to 500, oldest removed first (" + keys.length + ")");
    check(st.playlists.dj1.pl1.list.t1.flagged && st.playlists.dj1.pl1.list.t1.flagged.code === 8 && !st.playlists.dj1.pl2.list.t2.flagged,
      "!flagplay flags the track in the DJ's playlists");
    check(!/shallow read .* failed/.test(p.out), "playlists and mentions listed without downloading them");
    check(st.mentions.dj1 && st.mentions.dj1.m2 && !st.mentions.dj1.m1 && !(st.mentions.dj2 && st.mentions.dj2.m3), "mentions older than 30 days pruned, newer kept");
    await healthy(p);
    return p;
  },
  async long_list_reads_a_page_at_a_time() {
    // 45 flagged tracks ahead of the first playable one: the bot pages past them
    const list = {};
    for (let i = 0; i < 45; i++) list["k" + String(i).padStart(3, "0")] = Object.assign(yt("f" + i), { flagged: { date: 1, code: 2 } });
    list.k100 = yt("good1");
    list.k101 = yt("good2");
    await put("/", base({ queues: { dj1: list, dj2: { s1: yt("yt2") } } }));
    const p = startBot("paging");
    await sleep(3500);
    const st = await get("/");
    const keys = Object.keys(st.queues.dj1).sort();
    check(st.songToPlay.cid === "good1" && st.songToPlay.djid === "dj1", "plays the first unflagged track past several pages of flagged ones");
    check(keys.length === 47 && st.queues.dj1.k101 && !st.queues.dj1.k100 && flags(st.queues.dj1).length === 45,
      "played track moves to the bottom, flagged ones untouched");
    check(st.colors && !st.colors.altColors && Object.values(st.songHistory || {}).every((h) => !h.colors || !h.colors.altColors),
      "room colours and Recent entries carry only the accent");
    await healthy(p);
    return p;
  },
  async ai_label() {
    // the label skips a song, and a label lookup that never answers doesn't stop the room
    await put("/", base({ queues: { dj1: { k1: yt("ailabel1"), k2: yt("aihang1") }, dj2: { s1: yt("aidubbed1") } } }));
    const p = startBot("ai_label");
    await waitFor(p, "ai label: couldn't ask YouTube");
    await sleep(1500);
    const st = await get("/");
    check(JSON.stringify(flags(st.queues.dj1)) === '["ailabel1:11"]', "made with AI: flagged (code 11), nothing else is: " + JSON.stringify(flags(st.queues.dj1)));
    check(st.songToPlay.cid === "aihang1", "no answer about the label: the song plays (" + st.songToPlay.cid + ")");
    await healthy(p);
    return p;
  },
  async lookup_never_answers() {
    await put("/", base({ queues: { dj1: { k1: yt("hang1") }, dj2: { s1: sc("sc1") } } }));
    const p = startBot("hang");
    await sleep(12000);
    const st = await get("/");
    check(st.songToPlay.cid === "sc1" && flags(st.queues.dj1).length === 0 && /no answer in 30 seconds/.test(p.out),
      "no answer: gives up after 30 s, nothing flagged, decks passed on");
    await healthy(p);
    return p;
  },
  async no_dj() {
    await put("/", base({ table: null, playdex: 0, songToPlay: { type: 1, cid: 0, title: "Nothing Is Playing", started: Date.now(), duration: 0, image: "img/idlogo.png", artist: "x" } }));
    const p = startBot("no_dj");
    await waitFor(p, "Listening now.");
    await say("dj1", "!skip");
    await say("boss", "!printcard");
    await say("boss", "!flag broken");
    await sleep(1500);
    await say("dj2", "!theme");
    await sleep(1500);
    const s = said(await get("/"));
    check(s.some((t) => /no theme/.test(t)) && s.some((t) => /no card to print/.test(t)), "commands with nobody DJing don't crash the bot");
    await healthy(p);
    return p;
  },
  async moderation() {
    // a song playing (dj1's), long tracks capped at 5 minutes, new accounts wait 10, a filtered word
    const old = Date.now() - 86400000;
    await put("/", base(Object.assign(nowPlaying("dj1", "yt0"), {
      users: {
        [BOT]: { username: "hostbot", hostbot: true, status: true }, boss: { username: "boss", status: true, mod: true, supermod: true },
        dj1: { username: "dj1", status: true }, dj2: { username: "dj2", status: true }, dj3: { username: "dj3", status: true, joined: old },
        res: { username: "res", status: true, resident: true, joined: old }, newbie: { username: "newbie", status: true, joined: Date.now() },
        w1: { username: "w1", status: true }, w2: { username: "w2", status: true }, w3: { username: "w3", status: true }
      },
      nameClaim: { hostbot: BOT, boss: "boss", dj1: "dj1", dj2: "dj2", dj3: "dj3", res: "res", newbie: "newbie", w1: "w1", w2: "w2", w3: "w3" },
      waitlist: [{ name: "w1", id: "w1", plays: 0 }, { name: "w2", id: "w2", plays: 0 }, { name: "w3", id: "w3", plays: 0 }],
      roomSettings: { maxSongMinutes: 5, newAccountMinutes: 10 }, modSettings: { words: "badword" },
      queues: { dj1: { k1: yt("yt1") }, dj2: { "-A1": yt("yt2"), "-A2": yt("short1") }, dj3: { t1: yt("yt3") }, res: { r1: yt("yt4") } }
    })));
    const p = startBot("moderation");
    check(await waitFor(p, "Listening now."), "bot says Listening now.");
    await sleep(1500);
    await say("boss", "!skip");
    await sleep(2500);
    let st = await get("/");
    check(st.songToPlay.cid === "short1" && st.songToPlay.djid === "dj2", "a track over the limit is passed over: the DJ's next one plays (" + st.songToPlay.cid + ")");
    const dj2list = Object.values(st.queues.dj2);
    check(dj2list.at(-1).cid === "yt2" && !dj2list.at(-1).flagged, "the long track went to the bottom of the list, not flagged");
    check(Object.values((st.notices || {}).dj2 || {}).some((n) => /10:00 long and the room's limit is 5 minutes/.test(n.txt)), "the DJ is told privately");
    await say("boss", "!move w3 1");
    await say("boss", "!lock");
    await sleep(1500);
    await say("dj3", "!addme");
    await say("res", "!addme");
    await say("newbie", "!addme");
    await say("dj3", "what a b4dword");
    await sleep(2500);
    st = await get("/");
    check(JSON.stringify(st.waitlist.map((w) => w.id).slice(0, 3)) === '["w3","w1","w2"]', "!move: w3 is next in line");
    check(st.roomSettings.decksLocked === true && said(st).some((t) => /decks are locked: only mods and resident DJs/.test(t)), "!lock: the decks are locked, and the room is told");
    const inLine = st.table.concat(st.waitlist).map((s) => s.id);
    check(!inLine.includes("dj3") && said(st).some((t) => /dj3, the decks are locked right now/.test(t)), "locked: a member can't hop on");
    check(inLine.includes("res"), "locked: a resident DJ can");
    check(!inLine.includes("newbie") && Object.values((st.notices || {}).newbie || {}).some((n) => /New accounts can hop on the decks/.test(n.txt)), "a new account can't hop on yet, and is told privately");
    const filtered = Object.entries(st.chatFeed).find(([, f]) => st.chatData[f.chatID] && /b4dword/.test(st.chatData[f.chatID].txt));
    check(filtered && filtered[1].hidden === true && Object.values((st.notices || {}).dj3 || {}).some((n) => /word this room doesn't allow/.test(n.txt)), "the word filter hides the message and tells its sender");
    const acts = Object.values(st.modLog || {}).map((e) => e.act + ":" + e.by).sort();
    check(JSON.stringify(acts) === '["filter:' + BOT + '","lock:boss","move:boss","skip:boss"]', "the mod log: " + acts.join(", "));
    await say("boss", "!unlock");
    await say("boss", "!maxlength off");
    await sleep(1500);
    st = await get("/");
    check(st.roomSettings.decksLocked === false && st.roomSettings.maxSongMinutes === 0, "!unlock and !maxlength off");
    await healthy(p);
    return p;
  },
  async wrong_password() {
    await put("/", base({}));
    const p = startBot("login", { FIRETABLE_PASS: "wrong" });
    await sleep(5000);
    check(p.exitCode === null && (p.out.match(/couldn't sign in/g) || []).length >= 2, "wrong password: keeps retrying and says so");
    return p;
  }
};

// BOT_SHARD=2/2 runs every second scenario starting with the second, so CI can
// split them across jobs side by side (each job has its own emulators)
const only = process.argv[2];
const [shard, shards] = (process.env.BOT_SHARD || "1/1").split("/").map(Number);
if (!(shards >= 1 && shard >= 1 && shard <= shards)) throw new Error("BOT_SHARD must look like 1/2, not " + process.env.BOT_SHARD);
const names = Object.keys(scenarios).filter((name, i) => only ? name === only : i % shards === shard - 1);
if (!names.length) throw new Error("no scenario " + (only ? "named " + only : "in shard " + shard + "/" + shards));
for (const name of names) {
  console.log("\n== " + name);
  const started = Date.now();
  let p;
  try { p = await scenarios[name](); } catch (e) { check(false, "scenario threw: " + e.stack); }
  if (p) {
    if (process.env.SHOW_LOG) console.log(p.out);
    p.kill();
    await sleep(400);
  }
  console.log("  (" + ((Date.now() - started) / 1000).toFixed(1) + " s)");
}
console.log(failures ? "\n" + failures + " BOT TEST(S) FAILED" : "\nbot: all passed");
process.exit(failures ? 1 : 0);
