// End-to-end tests: the real app.js against the database and auth emulators,
// with fake YouTube / SoundCloud answers (fake-services.js). Run inside the
// emulators (see README):
//   cd test && npx firebase emulators:exec --only database,auth --project demo-ft "node bot.test.mjs"
// Pass a scenario name to run just that one.
import { spawn } from "child_process";
import { readFileSync, mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import crypto from "crypto";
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
      YTMUSIC_SYNC: "false", // on in the youtube_music_sync scenario only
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
  async soundcloud_official_api() {
    await put("/", base({ queues: { dj1: { k1: sc("scblocked"), k2: sc("sc404"), k3: sc("sc1") } } }));
    const p = startBot("sc_official", { SOUNDCLOUD_CLIENT_ID: "id", SOUNDCLOUD_CLIENT_SECRET: "secret" });
    await sleep(4000);
    const st = await get("/");
    check(/soundcloud: official API/.test(p.out), "with client id + secret: the official API");
    check(JSON.stringify(flags(st.queues.dj1).sort()) === '["sc404:4","scblocked:5"]' && st.songToPlay.cid === "sc1", "blocked and missing tracks flagged, a playable one plays");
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
  async commands() {
    await put("/", base(Object.assign(nowPlaying("dj1", "yt1"), { queues: { dj1: { k1: yt("yt3") }, dj2: { s1: yt("yt2") } } })));
    const p = startBot("commands");
    await waitFor(p, "Listening now.");
    await say("dj1", "!fixtags Someone - Else");
    await say("boss", "!fixtags Art - Fixed Title");
    await say("ghost", "!skip"); // no profile
    await say("dj2", "!suggest");
    await say("dj2", "!suggest " + "x".repeat(81));
    await say("dj2", "!suggest 90s one-hit wonders");
    await sleep(4000); // the vote ends (60 s, sped up)
    await say("dj2", "!suggest another one");
    await sleep(1500);
    const st = await get("/");
    const s = said(st);
    check(s.some((t) => /Only mods can fix tags, dj1/.test(t)) && st.globalTracks && st.globalTracks["1yt1"] && st.globalTracks["1yt1"].title === "Fixed Title",
      "!fixtags: refused for a member, works for a mod");
    check(s.some((t) => /Suggest a theme like/.test(t)) && s.some((t) => /under 80 characters/.test(t)), "!suggest: needs a theme, 80 characters at most");
    check(s.filter((t) => /@everyone/.test(t)).length === 1 && s.some((t) => /suggest another theme in 15 minute/.test(t)), "!suggest: one vote, then a 15-minute wait");
    await healthy(p);
    return p;
  },
  async card_grabs() {
    await put("/", base(nowPlaying("dj1", "yt1")));
    const p = startBot("card_grabs");
    await waitFor(p, "Listening now.");
    const grabFor = async (uid, txt) => {
      const id = await post("/chatData", { id: uid, name: uid, txt, botCmd: true, time: { ".sv": "timestamp" } });
      await post("/chatFeed", { chatID: id });
    };
    await say("dj2", "!grab"); // nothing printed yet
    await say("boss", "!printcard");
    await sleep(1500);
    let st = await get("/");
    const printed = Object.values(st.chatData).find((c) => c.id === BOT && c.grab);
    check(printed && /^A new trading card has been printed: .+'s rookie card!$/.test(printed.txt) && st.cards[printed.grab] && st.cards[printed.grab].owner === false,
      "a printed card comes with a GRAB button, not \"type !grab\"");
    check(printed && st.cards[printed.grab].rookie === true, "the DJ's first card is their rookie card, and the room hears so");
    await grabFor("dj2", "!grab " + printed.grab);
    await sleep(800);
    await grabFor("boss", "!grab " + printed.grab); // a moment too slow
    await grabFor("dj1", "!grab nope");
    await sleep(1500);
    st = await get("/");
    const announced = Object.values(st.chatData).find((c) => c.id === BOT && c.card === printed.grab);
    check(st.cards[printed.grab].owner === "dj2" && announced && announced.txt === "dj2 grabbed the card!" && !/@/.test(announced.txt),
      "the GRAB button gets the card and the room sees who grabbed it, with the card");
    const missed = (uid) => Object.values((st.notices || {})[uid] || {}).filter((n) => n.kind === "grab-missed");
    check(missed("boss").length === 1 && missed("boss")[0].card === printed.grab && missed("dj1").length === 1 && !(st.notices || {}).dj2,
      "a GRAB that's too late (or for another card) gets a quiet notice; the winner gets none");
    await healthy(p);
    return p;
  },
  async titles_long_replies_and_replays() {
    await put("/", base({ queues: { dj1: { k1: yt("yt1", "Art - Song - Live Version") }, dj2: { s1: yt("yt2") } } }));
    const p = startBot("guards");
    await waitFor(p, "Listening now.");
    await sleep(1500);
    // a command from 10 minutes ago (e.g. delivered after a long disconnect)
    const oldID = await post("/chatData", { id: "boss", name: "boss", txt: "!remove dj2", time: Date.now() - 600000 });
    await post("/chatFeed", { chatID: oldID });
    // the same message added to the feed twice: it counts once
    const twice = await post("/chatData", { id: "dj1", name: "dj1", txt: "!theme", time: { ".sv": "timestamp" } });
    await post("/chatFeed", { chatID: twice });
    await post("/chatFeed", { chatID: twice });
    // a reply longer than chat allows is shortened, not lost
    await say("boss", "!fixtags Art - " + "t".repeat(200));
    await sleep(2000);
    const st = await get("/");
    const s = said(st);
    check(st.songToPlay.cid === "yt1" && st.songToPlay.artist === "Art" && st.songToPlay.title === "Song - Live Version",
      "a title with a second ' - ' keeps all of it (" + st.songToPlay.title + ")");
    check((st.table || []).some((d) => d.id === "dj2") && /ignored a chat message from \d+ seconds ago/.test(p.out), "a 10-minute-old !remove is ignored");
    check(s.filter((t) => /no theme/.test(t)).length === 1, "a message in the feed twice is handled once");
    check(s.some((t) => /^ok\. updating tags/.test(t) && t.length === 240 && t.endsWith("…")), "a reply over 240 characters is shortened to fit");
    await healthy(p);
    return p;
  },
  async lastfm_and_artwork() {
    await put("/", base({ queues: { dj1: { k1: yt("yt1", "Björk - Jóga") }, dj2: { s1: yt("yt2") } } }));
    const p = startBot("lastfm", { LASTFM_APIKEY: "key", LASTFM_SECRET: "secret", LASTFM_SESSIONKEY: "sk", LASTFM_USERNAME: "room" });
    await sleep(3000);
    const st = await get("/");
    check(/fake last.fm: track.updateNowPlaying signature ok \(Björk - Jóga\)/.test(p.out), "now playing sent to last.fm, signed correctly for a non-English artist");
    check(st.tagUpdate && st.tagUpdate.cid === "yt1" && st.tagUpdate.adamData.playcount === 7, "the room's last.fm play count reaches the site");
    check(st.colors && /^#[0-9a-f]{6}$/i.test(st.colors.color) && st.colors.color.toLowerCase() !== "#ffffff", "room colours read from the artwork (" + (st.colors && st.colors.color) + ")");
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
  async away_djs() {
    // idle with the room open: stays. Connection dropped (asleep, frozen tab):
    // stays. Closed the browser: asked, then the bus. Back online: off the bus.
    const now = Date.now();
    const seat = (id) => ({ name: id, id, plays: 0 });
    await put("/", base(Object.assign(nowPlaying("dj1", "cur1"), {
      users: {
        [BOT]: { username: "hostbot", hostbot: true, status: true },
        dj1: { username: "dj1", status: true },
        idler: { username: "idler", status: true, idle: { isIdle: true, audio: 1, since: now - 3600000 } },
        sleeper: { username: "sleeper", status: false, offlineAt: now - 60000 },
        closer: { username: "closer", status: false, offlineAt: now - 60000, closed: now - 60000 },
        waiter: { username: "waiter", status: false, offlineAt: now - 60000, closed: now - 60000 }
      },
      table: [seat("dj1"), seat("idler"), seat("sleeper"), seat("closer")],
      waitlist: [seat("waiter")]
    })));
    const p = startBot("away", { AWAY_CLOSED_MIN: "0.02", AWAY_ANSWER_MIN: "0.05", AWAY_LOST_HOURS: "1" });
    await waitFor(p, "Listening now.");
    await waitFor(p, "closer didn't come back", 15000);
    await sleep(1500);
    let st = await get("/");
    const notices = (id) => Object.values((st.notices || {})[id] || {}).map((n) => n.txt);
    const at = (id) => (st.table || []).find((x) => x && x.id === id);
    check(notices("closer").some((t) => /^Are you there\?/.test(t)), "closed the browser: asked first");
    check(at("closer") && at("closer").removeAfter === true && said(st).some((t) => /:bus: closer left, so they're catching the bus after their next song/.test(t)),
      "then catches the bus: steps down after their next song");
    check(!(st.waitlist || []).some((x) => x && x.id === "waiter") && said(st).some((t) => /waiter left, so they're off the waitlist/.test(t)), "closed and in the waitlist: out of line");
    check(at("idler") && !at("idler").removeAfter && !notices("idler").length, "idle with the room open: stays, nothing asked");
    check(at("sleeper") && !at("sleeper").removeAfter && !notices("sleeper").length, "connection dropped, browser not closed: stays");
    check(at("dj1") && !at("dj1").removeAfter, "the DJ playing now is left alone");
    // closer comes back before their turn
    await put("/users/closer/status", true);
    await put("/users/closer/closed", null);
    await waitFor(p, "Welcome back, closer", 8000);
    st = await get("/");
    check(at("closer") && at("closer").removeAfter === false && said(st).some((t) => /Welcome back, closer! You're staying on the decks/.test(t)), "back online: off the bus, staying on");
    await healthy(p);
    return p;
  },
  async bus_after_songs_and_in_a_while() {
    // !removeafter 2: this song and one more, then off; !bus lists it; a bus
    // that came while the bot was down leaves as soon as it's back
    const seat = (id, extra) => Object.assign({ name: id, id, plays: 0 }, extra);
    await put("/", base(Object.assign(nowPlaying("dj1", "cur1"), {
      users: Object.assign(base().users, { dj3: { username: "dj3", status: true } }),
      nameClaim: Object.assign(base().nameClaim, { dj3: "dj3" }),
      table: [seat("dj1", { plays: 1 }), seat("dj2"), seat("dj3", { busAt: Date.now() - 1000 })],
      queues: { dj1: { k1: yt("yt1"), k2: yt("yt2") }, dj2: { s1: yt("yt3"), s2: yt("yt4") }, dj3: { t1: yt("yt5") } }
    })));
    const p = startBot("bus");
    await waitFor(p, "Listening now.");
    await sleep(1500);
    let st = await get("/");
    const at = (id) => (st.table || []).find((x) => x && x.id === id);
    check(!at("dj3") && said(st).some((t) => /dj3's bus is here\. Thanks for playing!/.test(t)), "a bus due while the bot was down: off the decks at once");
    await say("dj1", "!removeafter 2"); // the original command, with a count
    await say("dj2", "!leavein 1h30");
    await sleep(1500);
    await say("dj2", "!bus");
    await sleep(1500);
    st = await get("/");
    check(at("dj1") && at("dj1").busSongs === 2 && said(st).some((t) => /dj1, I'll remove you after this song and 1 more/.test(t)), "!removeafter 2: saved on the seat, said in chat");
    check(at("dj2") && at("dj2").busAt > Date.now() + 80 * 60000, "!leavein 1h30: the time is saved on the seat");
    check(said(st).some((t) => /Catching the bus: dj1 \(after this song and 1 more\), dj2 \(in 1 hour 3\d minutes\)/.test(t)), "!bus lists who's leaving and when");
    await say("boss", "!skip"); // dj1's first song ends: one to go
    await sleep(2500);
    st = await get("/");
    check(st.songToPlay.djid === "dj2" && at("dj1") && at("dj1").removeAfter === true && !at("dj1").busSongs, "one song down: the last one is a plain bus");
    await say("boss", "!skip");
    await sleep(2500);
    check((await get("/songToPlay")).djid === "dj1", "dj1 plays their last song");
    await say("boss", "!skip");
    await sleep(2500);
    st = await get("/");
    check(!at("dj1") && at("dj2"), "after it, dj1 is off the decks");
    await healthy(p);
    return p;
  },
  async set_ends_on_a_marked_track() {
    // dj1 marked a track in their DJ playlist as their set's last: when it
    // starts they're on the bus (and the mark is gone); after it they're off.
    // dj2's marked track is broken: the one played in its place ends the set.
    await put("/", base(Object.assign(nowPlaying("dj1", "cur1"), {
      queues: { dj1: { k1: Object.assign(yt("yt1"), { busStop: true }), k2: yt("yt2") }, dj2: { s1: Object.assign(yt("dead1"), { busStop: true }), s2: yt("yt3"), s3: yt("yt4") } }
    })));
    const p = startBot("set_end");
    await waitFor(p, "Listening now.");
    await sleep(1500);
    await say("boss", "!skip"); // dj2: dead1 is broken, yt3 plays and ends their set
    await sleep(4500);
    let st = await get("/");
    const at = (id) => (st.table || []).find((x) => x && x.id === id);
    const marked = (list) => Object.values(list || {}).filter((t) => t.busStop).map((t) => t.cid);
    check(st.songToPlay.cid === "yt3" && at("dj2") && at("dj2").removeAfter === true && marked(st.queues.dj2).length === 0 &&
      said(st).some((t) => /dj2's last song can't play, so the next one ends their set/.test(t)), "a broken last track: the next one ends the set, the mark is gone");
    await say("boss", "!skip"); // dj2 steps down; dj1 plays yt1, their set's last
    await sleep(2500);
    st = await get("/");
    check(!at("dj2") && st.songToPlay.cid === "yt1" && at("dj1").removeAfter === true && marked(st.queues.dj1).length === 0 &&
      said(st).some((t) => /Last song of dj1's set: they'll step down after it/.test(t)), "dj2 is off; dj1's marked track starts: on the bus, mark gone");
    await say("boss", "!skip");
    await sleep(2500);
    st = await get("/");
    check(!at("dj1"), "after it, dj1 is off the decks");
    await healthy(p);
    return p;
  },
  async song_tempo() {
    // an old lookup found nothing; the new one searches plainly, skips the
    // karaoke cover and the version with no tempo, and finds the radio edit's
    await put("/", base({
      queues: { dj1: { k1: yt("ytbpm1", "Bpm Artist - Bpm Song (Official Video)") }, dj2: { s1: yt("ytbpm2", "Nobody - Unknown Tune") } },
      bpm: { "1_ytbpm1": { none: true, at: Date.now() - 1000 } }
    }));
    const p = startBot("bpm");
    await waitFor(p, "Listening now.");
    await sleep(2500);
    let st = await get("/");
    check(/fake deezer: search "bpm artist bpm song"/.test(p.out), "the old \"not found\" is looked up again, with a plain search");
    check(st.songBpm && st.songBpm.bpm === 122.7 && st.songBpm.src === "deezer" && st.songBpm.started === st.songToPlay.started, "the playing song's tempo is published (" + JSON.stringify(st.songBpm) + ")");
    check(st.bpm["1_ytbpm1"].bpm === 122.7, "and cached for the track");
    await say("dj1", "!skip");
    await sleep(2500);
    st = await get("/");
    check(st.songToPlay.cid === "ytbpm2" && st.bpm["1_ytbpm2"] && st.bpm["1_ytbpm2"].none === true && st.bpm["1_ytbpm2"].v === 2, "no tempo found: remembered with the lookup's version");
    check(!st.songBpm || st.songBpm.started !== st.songToPlay.started, "and nothing published for it");
    await say("dj2", "!bpm 111");
    await sleep(1500);
    st = await get("/");
    check(st.songBpm && st.songBpm.bpm === 111 && st.songBpm.src === "manual" && st.bpm["1_ytbpm2"].bpm === 111, "the DJ sets it with !bpm 111");
    await healthy(p);
    return p;
  },
  async song_fires() {
    // 🔥 on the playing song, published for the site's live stage: one per
    // person, 🌧 takes theirs back, a fire for the song before doesn't count,
    // and the next song starts with none
    await put("/", base({ queues: { dj1: { k1: Object.assign(yt("ytfire1", "Fire Artist - Hot Song"), { img: "https://i.ytimg.com/vi/ytfire1/mqdefault.jpg", url: "https://www.youtube.com/watch?v=ytfire1" }) },
      dj2: { s1: yt("ytfire2", "Other Artist - Next Song") } },
      grabs: { dj1: { "1_ytold": { dj2: 1700000000000 } } } }));
    const p = startBot("fires");
    await waitFor(p, "Listening now.");
    await sleep(1500);
    let st = await get("/");
    const started = st.songToPlay.started;
    check(!st.songFires, "no fires before anyone sends one");
    await say("dj1", "🔥");
    await say("dj2", ":fire:");
    await say("dj2", "🔥");
    await post("/chatData", { id: "boss", name: "boss", txt: "🔥", time: { ".sv": "timestamp" }, forSong: started - 1 }).then((id) => post("/chatFeed", { chatID: id }));
    await sleep(1500);
    st = await get("/");
    check(st.songFires && st.songFires.count === 2 && st.songFires.started === started, "two people's fires are published for the playing song (" + JSON.stringify(st.songFires) + ")");
    // the live stage's one small public node: who's in the room and at the
    // table, and the song's looks and fires (embed/stage reads only this and
    // songToPlay, never users/)
    const sg = st.stage || {};
    check(sg.fires && sg.fires.count === 2 && sg.fires.started === started, "the stage summary carries the fires (" + JSON.stringify(sg.fires) + ")");
    check(typeof sg.online === "number" && sg.online >= 1, "the stage summary counts who's in the room (" + sg.online + ")");
    check(Array.isArray(sg.deck) && sg.deck.some((d) => d.id === "dj1" && d.n), "the stage summary names who's at the table (" + JSON.stringify(sg.deck) + ")");
    check(!JSON.stringify(sg).includes("foundVia") && !("users" in sg), "and nothing else about members");
    // a played YouTube track goes back without what follows from its id (every member downloads their list)
    const played = Object.values(st.queues.dj1 || {}).find((t) => t.cid === "ytfire1") || {};
    check(played.name && !played.img && !played.url, "the played track keeps its name, not its derivable thumbnail and link (" + JSON.stringify(played) + ")");
    // each DJ's grab stats, summed by the bot for the site
    check(st.grabCount && st.grabCount.dj1 && st.grabCount.dj1.n === 1 && st.grabCount.dj1.last === "1_ytold", "the bot sums each DJ's grabs (" + JSON.stringify(st.grabCount) + ")");
    await put("/grabs/dj1/1_ytfire1/dj2", Date.now());
    await sleep(2000);
    const gc = (await get("/grabCount/dj1")) || {};
    check(gc.n === 2 && gc.t === 2 && gc.last === "1_ytfire1", "a new grab updates the sum (" + JSON.stringify(gc) + ")");
    await say("dj2", "🌧");
    await sleep(1200);
    st = await get("/");
    check(st.songFires && st.songFires.count === 1, "🌧 takes one back (" + JSON.stringify(st.songFires) + ")");
    await say("dj1", "!skip");
    await sleep(2500);
    st = await get("/");
    check(st.songToPlay.cid === "ytfire2" && !st.songFires, "the next song starts with none (" + JSON.stringify(st.songFires) + ")");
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
  async first_play_of_a_new_version() {
    // "Neon Indian - Polish Girl" is in the history as its only version; a DJ
    // plays a remix nobody has played: a new track of the same song
    const workKey = tags.hash(tags.songKey("Neon Indian", "Polish Girl"));
    const first = Date.UTC(2010, 4, 1);
    await put("/", base({
      queues: { dj1: { k1: yt("ytopt", "Neon Indian - Polish Girl (Optimo Mix)") }, dj2: { s1: yt("yt2") } },
      globalSongsMeta: { ready: true },
      globalSongs: { t1: { artist: "Neon Indian", title: "Polish Girl", work: "s1", plays: 463, first_play_date: first, first_play_dj: "matt" } },
      globalWorks: { s1: { artist: "Neon Indian", title: "Polish Girl", plays: 463, versions: 1, first_play_date: first } },
      globalSongKeys: { [tags.hash(tags.trackKey("Neon Indian", "Polish Girl"))]: "t1" },
      globalWorkKeys: { [workKey]: "s1" }
    }));
    const p = startBot("new version");
    await waitFor(p, "Listening now.");
    await sleep(2500);
    let st = await get("/");
    const id = st.globalTracks && st.globalTracks["1ytopt"] && st.globalTracks["1ytopt"].song;
    check(id && id !== "t1" && st.globalSongs[id] && st.globalSongs[id].work === "s1", "the remix is its own track of the same song (" + id + ")");
    check(st.globalWorks.s1.plays === 464 && st.globalWorks.s1.versions === 2, "the song counts the play and its new version (" + JSON.stringify(st.globalWorks.s1) + ")");
    const ad = st.tagUpdate && st.tagUpdate.adamData || {};
    check(st.tagUpdate && st.tagUpdate.cid === "ytopt" && !ad.playcount && ad.all_versions_playcount === 463,
      "the room hears it's the version's first play, with every version's count (" + JSON.stringify(ad) + ")");
    await say("dj2", "!plays");
    await sleep(1500);
    st = await get("/");
    check(said(st).some((t) => /First play of this version \(463 counting every version\)\./.test(t)), "!plays says so too");
    await healthy(p);
    return p;
  },
  async tag_fix_spreads() {
    // a mod fixes "POOLSIDE - Harvest Moon" on the site: its other copies (one
    // of them on the decks) and the artist's other songs follow
    await put("/", base(Object.assign(nowPlaying("dj1", "ytcopy"), {
      queues: { dj1: { k1: yt("ytcopy", "POOLSIDE - Harvest Moon (Official Video)") }, dj2: { s1: yt("yt2") } },
      globalTracks: {
        "1ytfix": { artist: "Poolside", title: "Harvest Moon", type: 1 },
        "1ytcopy": { artist: "POOLSIDE", title: "Harvest Moon (Official Video)", type: 1 },
        "1ytother": { artist: "POOLSIDE", title: "Do It Again", type: 1, song: "t9" },
        "1ytguest": { artist: "Someone", title: "Song (POOLSIDE Remix)", type: 1 },
        "1ytkeep": { artist: "Poolsider", title: "Harvest Moon", type: 1 },
        "1ytsolo": { artist: "Solo Act", title: "Tune", type: 1, song: "t5" }
      },
      globalSongs: { t9: { artist: "POOLSIDE", title: "Do It Again" }, t5: { artist: "Solo Act", title: "Tune" } },
      songHistory: { h1: { artist: "POOLSIDE", title: "Harvest Moon", cid: "ytfix", type: 1 } }
    })));
    const p = startBot("tag_spread");
    await waitFor(p, "Listening now.");
    await sleep(1500);
    // a fix naming another song spreads nothing (and needs no library read),
    // but the upload's track in the play history still takes the new name
    await put("/globalSongsMeta/ready", true);
    await sleep(300);
    await post("/tagLog", { k: "1ytsolo", a: "Solo Act", t: "Another Tune", fa: "Solo Act", ft: "Tune", by: "boss", at: { ".sv": "timestamp" } });
    await sleep(2500);
    let st = await get("/");
    check(st.globalSongs.t5.title === "Another Tune" && st.globalSongs.t5.artist === "Solo Act", "a fix that names another song renames the upload's track (" + JSON.stringify(st.globalSongs.t5) + ")");
    check(st.globalTracks["1ytcopy"].artist === "POOLSIDE" && st.songHistory.h1.artist === "POOLSIDE", "and changes nothing else");
    await post("/tagLog", { k: "1ytfix", a: "Poolside", t: "Harvest Moon", fa: "POOLSIDE", ft: "Harvest Moon", by: "boss", at: { ".sv": "timestamp" } });
    await sleep(2500);
    st = await get("/");
    const gt = st.globalTracks;
    check(gt["1ytcopy"].artist === "Poolside" && gt["1ytcopy"].title === "Harvest Moon", "the site's fix goes on the other copies of those tags (" + JSON.stringify(gt["1ytcopy"]) + ")");
    check(gt["1ytother"].artist === "Poolside" && gt["1ytguest"].title === "Song (Poolside Remix)" && st.globalSongs.t9.artist === "Poolside" && st.songHistory.h1.artist === "Poolside",
      "the respelled artist goes on all their songs: uploads, remixes, the play history and Recent");
    check(gt["1ytkeep"].artist === "Poolsider", "another artist with a similar name is left alone");
    check(st.tagUpdate && st.tagUpdate.cid === "ytcopy" && st.tagUpdate.adamData.artist === "Poolside" && st.tagUpdate.adamData.track_name === "Harvest Moon",
      "the copy on the decks shows its new tags (" + JSON.stringify(st.tagUpdate) + ")");
    const notes = Object.values((st.notices || {}).boss || {}).map((n) => n.txt);
    check(notes.some((t) => /fixed 1 other copy of "POOLSIDE - Harvest Moon", and wrote POOLSIDE as Poolside on 2 more songs/.test(t)), "the mod hears what else was fixed (" + JSON.stringify(notes) + ")");
    // !fixtags spreads too, from the name index the last fix built
    await say("boss", "!fixtags POOLSIDE - Harvest Moon");
    await sleep(2500);
    st = await get("/");
    check(["1ytfix", "1ytother"].every((k) => st.globalTracks[k].artist === "POOLSIDE") && st.globalTracks["1ytguest"].title === "Song (POOLSIDE Remix)",
      "!fixtags respells the artist everywhere too");
    check(said(st).some((t) => /Tags: also .*wrote Poolside as POOLSIDE/.test(t)), "and says so in chat");
    check(/name index built/.test(p.out) && /from the whole library\)/.test(p.out) && /from the name index, \d+ records\)/.test(p.out) && st.globalNameRefs && st.globalNameRefs.poolside,
      "the first fix reads the whole library and builds the name index; the next reads only the artist's records");
    await healthy(p);
    return p;
  },
  async accents_restored_live() {
    // the history writes this track "Björk - Jóga"; a DJ's copy lost its
    // accents to the old Last.fm bug
    await put("/", base({
      queues: { dj1: { k1: yt("ytj", "Bjork - Joga") }, dj2: { s1: yt("yt2") } },
      globalSongsMeta: { ready: true },
      globalSongs: { t1: { artist: "Björk", title: "Jóga", plays: 5, first_play_date: Date.UTC(2016, 0, 1) } },
      globalSongKeys: { [tags.hash(tags.trackKey("Bjork", "Joga"))]: "t1" }
    }));
    const p = startBot("accents");
    await waitFor(p, "Listening now.");
    await sleep(2500);
    const st = await get("/");
    check(st.globalTracks["1ytj"].artist === "Björk" && st.globalTracks["1ytj"].title === "Jóga" && st.globalTracks["1ytj"].song === "t1", "the upload's tags get their accents back");
    check(st.tagUpdate && st.tagUpdate.adamData.artist === "Björk" && st.tagUpdate.adamData.track_name === "Jóga", "the room sees them");
    check(Object.values(st.queues.dj1).some((t) => t.name === "Björk - Jóga"), "and so does the DJ's queue");
    await healthy(p);
    return p;
  },
  async tagged_before_first_play() {
    // a mod fixed a new release's tags in Discover before anyone played it:
    // its upload has those tags and nothing else
    await put("/", base({
      queues: { dj1: { k1: yt("ytpre", "WRONG band - wrong song") }, dj2: { s1: yt("yt2") } },
      globalTracks: { "1ytpre": { artist: "Right Band", title: "Right Song" } }
    }));
    const p = startBot("pretagged");
    await waitFor(p, "Listening now.");
    await sleep(2500);
    const st = await get("/");
    const np = (st.tagUpdate && st.tagUpdate.adamData) || {};
    check(st.songToPlay.cid === "ytpre" && np.artist === "Right Band" && np.track_name === "Right Song",
      "its first play is under the mod's tags (" + np.artist + " - " + np.track_name + ")");
    const up = st.globalTracks["1ytpre"];
    check(up.artist === "Right Band" && up.title === "Right Song" && typeof up.first_play_date === "number" && up.first_play_dj === "dj1",
      "and it's saved as its first play (" + JSON.stringify(up) + ")");
    check(!np.last_play && !np.playcount, "the room hears it's a first play, not a repeat");
    await healthy(p);
    return p;
  },
  async release_topic_artist() {
    // queued as "Release - Fresh Song" (named from YouTube's stand-in
    // "Release - Topic" channel); release2 was first played that way before
    await put("/", base({
      queues: { dj1: { k1: yt("release1", "Release - Fresh Song") }, dj2: { s1: yt("release2", "Fresh Song") } },
      globalTracks: { "1release2": { artist: "Release", title: "Fresh Song", type: 1, first_play_date: 1, last_play_date: 1 } }
    }));
    const p = startBot("release");
    await waitFor(p, "Listening now.");
    await sleep(2500);
    let st = await get("/");
    check(st.songToPlay.cid === "release1" && st.songToPlay.artist === "New Band" && st.songToPlay.title === "Fresh Song",
      "the artist comes from the description, not the stand-in channel (" + st.songToPlay.artist + ")");
    check(st.globalTracks["1release1"].artist === "New Band", "and is what its first play saves");
    check(Object.values(st.queues.dj1).some((t) => t.name === "New Band - Fresh Song"), "and the DJ's queue gets the name");
    await say("boss", "!skip");
    await sleep(2500);
    st = await get("/");
    check(st.songToPlay.cid === "release2" && st.songToPlay.artist === "New Band" && st.globalTracks["1release2"].artist === "New Band",
      "an upload first played as \"Release\" gets its artist on its next play");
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
  async scrobbles_and_one_copy() {
    await put("/", base({ queues: { dj1: { k1: yt("short1", "Art - Short"), k2: yt("yt3", "Art - Skipped") }, dj2: { s1: yt("yt2", "Art - Two") } } }));
    const lfm = { LASTFM_APIKEY: "key", LASTFM_SECRET: "secret", LASTFM_SESSIONKEY: "sk", LASTFM_USERNAME: "room" };
    const p = startBot("one_copy", lfm);
    check(await waitFor(p, "Listening now."), "first copy starts");
    const p2 = startBot("one_copy", lfm);
    check(await waitFor(p2, "another copy of the bot is running"), "a second copy waits");
    await sleep(3500); // the 40-second track runs out (sped up), the next one starts
    await say("boss", "!skip"); // ...and is skipped right away
    await say("dj1", "!theme");
    await sleep(1500);
    let st = await get("/");
    check(/track.scrobble signature ok \(Art - Short\)/.test(p.out), "a song that ran to its end is scrobbled");
    check(!/track.scrobble signature ok \(Art - Two\)/.test(p.out), "a song skipped right away isn't");
    check(said(st).filter((t) => /no theme/.test(t)).length === 1 && !p2.out.includes("Listening now."), "only one copy answers");
    p.kill();
    check(await waitFor(p2, "Listening now.", 15000), "when the first copy stops, the second takes over");
    await say("dj1", "!theme");
    await sleep(1500);
    st = await get("/");
    check(said(st).filter((t) => /no theme/.test(t)).length === 2, "and answers commands");
    await healthy(p2);
    return p2;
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
  async push_notifications() {
    // a browser's push keys, as the site saves them
    const ua = crypto.createECDH("prime256v1");
    ua.generateKeys();
    const auth = crypto.randomBytes(16).toString("base64url");
    const dev = (endpoint, extra) => Object.assign({ endpoint, p256dh: ua.getPublicKey().toString("base64url"), auth, device: "Android", everyone: false, seen: Date.now() }, extra);
    await put("/", base({
      users: {
        [BOT]: { username: "hostbot", hostbot: true, status: true },
        dj1: { username: "dj1", status: true, idle: { isIdle: true, audio: 1, since: Date.now() } }, // phone in a pocket
        dj2: { username: "dj2", status: true, idle: { isIdle: false, audio: 1, since: Date.now() } }, // looking at the room
        boss: { username: "boss", status: true, mod: true, supermod: true },
        far: { username: "far", status: false }
      },
      nameClaim: { hostbot: BOT, dj1: "dj1", dj2: "dj2", boss: "boss", far: "far" },
      pushSubs: {
        dj1: { phone_dj1: dev("https://fcm.googleapis.com/fcm/send/dj1-phone", { everyone: true }), ipad_dj1: dev("https://web.push.apple.com/gone", { device: "iPad" }),
          old_dj1x: dev("https://fcm.googleapis.com/fcm/send/dj1-old", { seen: Date.now() - 90 * 24 * 3600 * 1000 }) },
        dj2: { phone_dj2: dev("https://fcm.googleapis.com/fcm/send/dj2-phone", { everyone: true }) },
        far: { phone_far: dev("https://web.push.apple.com/far-iphone") }
      },
      blocks: { far: { boss: true } }
    }));
    const p = startBot("push", { PUSH_UA_KEY: ua.getPrivateKey().toString("base64url"), PUSH_AUTH: auth, SITE_URL: "https://room.example/" });
    check(await waitFor(p, "push: on (new keys saved in the database, subject https://room.example)"), "first start: makes a key pair and keeps it in the database");
    let st = await get("/");
    check(st.pushKey && st.pushVapid && st.pushKey === st.pushVapid.publicKey, "publishes the public key for the site");
    // the bot drops old devices just after it says push is on: wait for it
    await waitFor(p, "push: dropping 1 device(s) not seen in 60 days");
    for (let i = 0; i < 30 && st.pushSubs.dj1 && st.pushSubs.dj1.old_dj1x; i++) { await sleep(100); st = await get("/"); }
    check(st.pushSubs.dj1 && !st.pushSubs.dj1.old_dj1x && st.pushSubs.dj1.phone_dj1, "devices not opened in 60 days are dropped");
    await say("dj2", "hey @dj1 come back");
    check(await waitFor(p, "fake push /fcm/send/dj1-phone [vapid ok ttl=86400]: dj2 | hey @dj1 come back | badge=1"), "a mention reaches the phone, signed, with the unread count");
    await sleep(500);
    st = await get("/");
    check(!st.pushSubs.dj1.ipad_dj1 && /removed a device of dj1 that unsubscribed \(HTTP 410\)/.test(p.out), "a device the push service says is gone is removed");
    await say("dj1", "@dj2 I'm here");
    await say("dj1", "@far you there?");
    await sleep(1500);
    check(!/fake push \/fcm\/send\/dj2-phone/.test(p.out), "nobody is pushed while they're looking at the room");
    check(/fake push \/far-iphone .*: dj1 \| @far you there\?/.test(p.out), "someone offline gets it");
    await say("boss", "@everyone party time");
    check(await waitFor(p, "fake push /fcm/send/dj1-phone [vapid ok ttl=3600]: boss → everyone | @everyone party time"), "@everyone from a mod reaches devices that opted in");
    await sleep(1000);
    check(!/far-iphone .*everyone/.test(p.out), "@everyone skips devices that didn't opt in and people who blocked the sender");
    await say("dj2", "!pushtest");
    check(await waitFor(p, "fake push /fcm/send/dj2-phone [vapid ok ttl=300]: Push notifications are on"), "!pushtest reaches your devices even while you're in the room");
    await sleep(1000);
    check(said(await get("/")).some((t) => /dj2, sent a test notification to 1 device\./.test(t)), "and the bot says how many");
    check(!/VAPID WRONG/.test(p.out), "every push carries a valid VAPID token for its push service");
    await healthy(p);
    p.kill();
    await sleep(400);
    const again = startBot("push", { PUSH_UA_KEY: ua.getPrivateKey().toString("base64url"), PUSH_AUTH: auth });
    check(await waitFor(again, "push: on (keys from the database"), "a restart keeps the same keys");
    check((await get("/pushKey")) === st.pushKey, "the published key stays the same");
    return again;
  },
  async swap_suggestions() {
    const flagged = (cid, name, code) => ({ type: 1, cid, name, flagged: { date: 1, code } });
    await put("/", base({
      queues: { dj1: { k1: yt("dead1", "Radiohead - Karma Police (HD)"), k2: yt("yt1") }, dj2: { s1: yt("yt2") } },
      playlists: { dj2: { pl1: { name: "Faves", list: {
        a: flagged("gone0000001", "Daft Punk - One More Time [Official Video]", 2),
        b: flagged("offtheme001", "Daft Punk - One More Time", 10),
        c: flagged("nomatch0001", "Nobody - Nothing At All", 2)
      } } } }
    }));
    const p = startBot("swaps");
    // the bot flags dead1 while playing and looks it up straight away
    check(await waitFor(p, 'fake youtube music: search "Radiohead Karma Police" (songs)'), "a track flagged while playing is searched on YouTube Music right away");
    await sleep(1500);
    let st = await get("/");
    const k = Object.values(st.queues.dj1).find((t) => t.cid === "dead1");
    check(k && k.flagged && k.swap && k.swap.cid === "kpstudio001" && k.swap.album === "OK Computer",
      "its swap is the audio track that can play (not the video, not the one that can't be embedded)");
    // a mod starts the nightly run by hand
    // (its own summary: the flagged-track lookup above logged one already;
    // searches share one pace with that lookup, 2.5 s apart)
    const runsBefore = (p.out.match(/swaps: \d+ flagged tracks? in /g) || []).length;
    await say("boss", "!swapscan");
    let scanned = false;
    for (let i = 0; i < 200 && !scanned; i++) { scanned = (p.out.match(/swaps: \d+ flagged tracks? in /g) || []).length > runsBefore; if (!scanned) await sleep(100); }
    check(scanned, "!swapscan runs the search");
    await sleep(800);
    st = await get("/");
    const list = st.playlists.dj2.pl1.list;
    check(list.a.swap && list.a.swap.cid === "omtstudio01", "a broken track in a playlist gets its swap");
    check(!list.b.swap && !list.c.swap, "off-theme tracks and songs with no match get none");
    check(!/search "Radiohead Karma Police"[^\n]*\n[\s\S]*search "Radiohead Karma Police"/.test(p.out), "a track that already has a swap isn't searched again");
    check(Object.keys(st.swapCache || {}).length >= 2, "searches are remembered in swapCache");
    const told = Object.values((st.notices || {}).dj2 || {});
    check(told.length === 1 && told[0].kind === "swap" && /working copy on YouTube Music/.test(told[0].txt), "the playlist's owner gets one notice");
    await say("dj1", "!swaps");
    await sleep(800);
    check(said(await get("/")).some((t) => /^Swaps \(nightly at 4:00, \d+ searches today\): .*new swap/.test(t)), "!swaps says how the last run went (and the day's searches)");
    await healthy(p);
    return p;
  },
  async youtube_music_sync() {
    const k = (n) => "-NA0000000000000000" + n; // push keys from 2023, in order
    await put("/", base({
      playlists: { [BOT]: {
        other: { name: "Crate", list: { x: yt("nogo_other1", "Left - Alone") } },
        ytm: { name: "YOUTUBE MUSIC", list: {
          [k(1)]: yt("nogo0000001", "Daft Punk - One More Time"), // gone: replaced
          [k(2)]: { type: 1, cid: "nogo0000002", name: "Some Band - Off Theme", flagged: { date: 1, code: 10 } }, // someone's flag: left alone
          [k(3)]: yt("chromeo0001", "Chromeo - 100%"),
          [k(4)]: yt("chromeo0002", "Chromeo - 100%"), // the same song again, a second longer: goes
          [k(5)]: yt("lose0000001", "Lose Control"), // saved by title only
          [k(6)]: yt("nogo0000003", "Nobody - Nothing At All"), // gone, no copy: flagged, kept
          [k(7)]: yt("mvideo00001", "Radiohead - Karma Police (Official Video)") // a music video: its audio track instead
        } }
      } }
    }));
    const p = startBot("ytm", { YTMUSIC_SYNC: "true", YTMUSIC_SOURCES: "2001=https://music.youtube.com/playlist?list=PLfakeyear2001&si=x, 2002=PLfakeyear2002, 2003=PLfakemissing1" });
    // the first look after a start: it has never synced, so it syncs now
    check(await waitFor(p, "youtube music: ", 30000), "the first sync starts on its own after a start");
    check(await waitFor(p, "YouTube API unit", 30000), "and finishes");
    await sleep(500);
    let st = await get("/");
    const list = st.playlists[BOT].ytm.list;
    const byCid = Object.fromEntries(Object.values(list).map((t) => [t.cid, t]));
    check(byCid.omtstudio01 && byCid.omtstudio01.name === "Daft Punk - One More Time" && !byCid.omtstudio01.flagged &&
      byCid.omtstudio01.swappedFrom && byCid.omtstudio01.swappedFrom.cid === "nogo0000001", "a broken track is replaced with its YouTube Music copy");
    check(byCid.nogo0000002 && byCid.nogo0000002.flagged.code === 10, "a track someone flagged stays as it was");
    check(byCid.nogo0000003 && byCid.nogo0000003.flagged && byCid.nogo0000003.flagged.code === 2, "a broken track with no match stays, flagged");
    check(byCid.chromeo0001 && !byCid.chromeo0002, "a duplicate goes; the earliest copy stays");
    check(byCid.newsong0001 && byCid.newsong0001.name === "New Band - New Song" && byCid.newsong0001.duration === 210, "a new song from a year playlist is added");
    check(!byCid.mixedsong01, "a DJ-mixed compilation track isn't added");
    check(byCid.lose0000001 && byCid.lose0000001.name === "Young Franco - Lose Control", "a title-only track gets its artist");
    check(!byCid.mvideo00001 && byCid.kpstudio001 && byCid.kpstudio001.name === "Radiohead - Karma Police" &&
      byCid.kpstudio001.swappedFrom.cid === "mvideo00001", "a music video is swapped for its YouTube Music audio track");
    check(Object.keys(list).length === 7 && Object.values(list).every((t) => t.added > 0), "7 tracks, each knows when it joined");
    const other = st.playlists[BOT].other;
    check(other.name === "Crate" && JSON.stringify(other.list) === JSON.stringify({ x: { cid: "nogo_other1", name: "Left - Alone", type: 1 } }), "the bot's other playlists aren't touched");
    check(st.ytmSync && st.ytmSync.ok === true && st.ytmSync.at > 0, "the sync is remembered in the database");
    check(/couldn't read the 2003 playlist PLfakemissing1/.test(p.out), "a playlist that can't be read is skipped and logged");
    // chat: anyone can ask how it went; only mods start one
    await say("dj1", "!ytmusic");
    await say("dj1", "!ytsync");
    await sleep(1200);
    st = await get("/");
    check(said(st).some((t) => /^YOUTUBE MUSIC \(daily at 5:00\): 1 broken track replaced, 1 still broken\b.*\b7 tracks\./.test(t) && t.length <= 240), "!ytmusic says how the last sync went, in one chat line");
    check(said(st).some((t) => /^Only mods can start a sync/.test(t)), "!ytsync is for mods");
    const syncs = () => (p.out.match(/youtube music: \d+ tracks checked[^\n]*/g) || []);
    await say("boss", "!ytsync");
    check(await waitFor(p, "Syncing my YOUTUBE MUSIC playlist"), "a mod's !ytsync starts one");
    for (let i = 0; i < 150 && syncs().length < 2; i++) await sleep(100);
    check(syncs().length === 2 && /0 broken tracks replaced, 1 with no match yet \(kept\); 0 new songs from 2 year playlists \(1 DJ-mixed skipped\); 0 duplicates removed; shuffled 7/.test(syncs()[1]),
      "a second sync adds nothing and shuffles again");
    // a restart soon after doesn't sync again
    p.kill();
    await sleep(400);
    const again = startBot("ytm", { YTMUSIC_SYNC: "true", YTMUSIC_SOURCES: "PLfakeyear2001" });
    await sleep(15000);
    check(!/youtube music: \d/.test(again.out), "a restart within a day doesn't sync again");
    await healthy(again);
    return again;
  },
  async discover() {
    // the song on the decks when the bot starts has ended: its play is logged
    await put("/", base({ queues: { dj1: { k1: yt("yt1") }, dj2: { s1: yt("yt2") } },
      users: Object.assign(base({}).users, { quiet: { username: "quiet", status: true, publicName: false } }),
      discover: { chat: { msgs: [{ txt: "left over from before" }] } },
      // visitors' reports (the site's js/telemetry.js): two weeks are kept
      clientErrors: { old1: { m: "old", at: Date.now() - 15 * 86400000 }, new1: { m: "new", at: Date.now() - 86400000 } },
      clientVitals: { old1: { lcp: 1, at: Date.now() - 15 * 86400000 }, new1: { lcp: 2, at: Date.now() - 86400000 } } }));
    const p = startBot("discover", { YTMUSIC_SOURCES: "2026=PLfakeyear2001" });
    check(await waitFor(p, "Listening now."), "bot says Listening now.");
    await say("dj1", "this one is great");
    await say("quiet", "hello from someone private");
    await say("dj1", "!plays");
    await sleep(12000);
    const st = await get("/");
    const week = Object.values((st.discover && st.discover.charts && st.discover.charts.week) || {}).find((c) => !c.final) || {};
    check((week.rows || []).some((r) => r.cid === "old" && r.plays === 1 && r.dj === "dj2"), "the week's chart counts the play that just ended");
    check(st.discover && st.discover.chartIds && st.discover.chartIds.week && Object.keys(st.discover.chartIds.week).length >= 2, "last week's chart is finished off too");
    check(!(st.discover && st.discover.chat), "the retired chat peek is cleared, and members' messages aren't published");
    check(st.discover && st.discover.new && Array.isArray(st.discover.new.tracks || []), "new releases are published");
    check(JSON.stringify(Object.keys(st.clientErrors || {})) === '["new1"]' && JSON.stringify(Object.keys(st.clientVitals || {})) === '["new1"]',
      "visitors' error and speed reports older than two weeks are pruned soon after a start (" + JSON.stringify([st.clientErrors, st.clientVitals]) + ")");
    // a mod fixes that song's tags on the site: the published chart follows at once
    const row = (week.rows || []).find((r) => r.cid === "old") || {};
    const weekId = Object.keys(st.discover.charts.week).find((id) => !st.discover.charts.week[id].final);
    await put("/globalTracks/1old/artist", "Fixed Artist");
    await put("/globalTracks/1old/title", "Fixed Title");
    await post("/tagLog", { k: "1old", a: "Fixed Artist", t: "Fixed Title", fa: row.a || "", ft: row.t || "", by: "boss", at: { ".sv": "timestamp" } });
    await sleep(2500);
    const fixed = ((await get("/discover/charts/week/" + weekId)) || { rows: [] }).rows.find((r) => r.cid === "old") || {};
    check(fixed.a === "Fixed Artist" && fixed.t === "Fixed Title", "a mod's tag fix goes on the published chart right away (" + JSON.stringify(fixed) + ")");
    await healthy(p);
    return p;
  },
  async repeats() {
    // the song that just ended (old), and another upload of a song played an
    // hour ago, are passed over; they stay at the top of the list for later
    // (keys like push keys, which sort before the one the played track gets)
    await put("/", base({ queues: { dj1: { "-A1": yt("old", "Old - Old"), "-A2": yt("alt1", "Art - Played (Official Video)"), "-A3": yt("yt2", "Art - Fresh") }, dj2: { s1: yt("yt3") } },
      songHistory: { h1: { type: 1, cid: "yt1", artist: "Art", title: "Played", when: Date.now() - 3600000, dj: "dj2" } } }));
    const p = startBot("repeats");
    await sleep(4000);
    const st = await get("/");
    check(st.songToPlay.cid === "yt2" && st.songToPlay.djid === "dj1", "the first song not played in the last 4 hours plays (" + st.songToPlay.cid + ")");
    const order = Object.keys(st.queues.dj1).sort().map((k) => st.queues.dj1[k].cid);
    check(JSON.stringify(order) === '["old","alt1","yt2"]', "the skipped songs keep their place at the top (" + order + ")");
    const recent = st.playedRecently || {};
    check(["1old", "1yt1", "1yt2"].every((id) => recent[id] && recent[id].u - recent[id].w === 4 * 3600000) && recent["1yt1"].n === "art played",
      "playedRecently holds the plays for the site, each for 4 hours (" + Object.keys(recent) + ")");
    const notes = Object.values((st.notices || {}).dj1 || {}).map((n) => n.txt);
    check(notes.length === 1 && /^Skipped 2 songs the room heard in the last 4 hours \("Old - Old" and more\)\. Playing "Art - Fresh" instead\.$/.test(notes[0]),
      "the DJ is told once what was skipped (" + notes + ")");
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

// BOT_SHARD=2/3 runs every third scenario starting with the second, so CI can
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
