// The year-end countdown (lib/countdown*.js): the clock's arithmetic, then
// whole New Year's Eves run on a made-up clock in a small copy of the room's
// song flow (app.js startSong / beginSong / nextSong): the decks held, every
// song in order from the bottom, broken uploads, a restart part way, a bot
// that was down at the start, and number one on the stroke of midnight.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { fakeDb } from "./fake-db.mjs";

const require = createRequire(import.meta.url);
const plan = require("../lib/countdown-plan.js");
const { createCountdown, settings } = require("../lib/countdown.js");
const words = require("../lib/countdown-words.js");

const MIN = 60000, HOUR = 3600000;
const TZ = "America/Chicago";
const MIDNIGHT = Date.UTC(2027, 0, 1, 6); // midnight in Chicago

test("countdown clock: midnight in the room's zone, a start rounded up, cuts shared fairly from the gentlest tier", () => {
  assert.equal(plan.midnightAfter(2026, TZ), MIDNIGHT);
  assert.equal(plan.midnightAfter(2026, "Europe/Berlin"), Date.UTC(2026, 11, 31, 23));
  const list = [{ dur: 300 }].concat(Array.from({ length: 10 }, () => ({ dur: 200 })));
  const start = plan.startTime(list, MIDNIGHT, 2);
  assert.equal(start % (5 * MIN), 0, "on a 5-minute mark");
  assert.ok(start >= MIDNIGHT - (10 * 202) * 1000 && start < MIDNIGHT - (10 * 202) * 1000 + 5 * MIN, "rounded up, never down");
  // a few seconds over: only outros, shared by what each can give
  assert.ok(Math.abs(plan.cutFor([200, 200, 100], 50) - 50 * 40 / 100) < 1e-9);
  // more than the outros: down toward a minute of each
  const durs = [300, 240, 180];
  const over = plan.TIERS[0](300) + plan.TIERS[0](240) + plan.TIERS[0](180) + 100;
  const first = plan.cutFor(durs, over);
  assert.ok(first > plan.TIERS[0](300) && first <= plan.TIERS[1](300));
  // played out song by song, the cuts add up to exactly the overrun
  let left = over, total = 0;
  for (let i = 0; i < durs.length; i++) { const cut = plan.cutFor(durs.slice(i), left); total += cut; left -= cut; }
  assert.ok(Math.abs(total - over) < 1e-9);
  // the last song before number one takes all that's left
  assert.equal(plan.cutFor([200], 37), 37);
  // too few songs for the time: a bonus first; then that bonus never runs under 45 seconds
  const short = plan.lengthNow({ now: MIDNIGHT - 1000 * 1000, midnight: MIDNIGHT, durs: [300, 300], gap: 2 });
  assert.ok(short.short > 390 && short.seconds === null);
  assert.equal(plan.bonusLength(240, 10), 45);
  assert.equal(plan.bonusLength(240, 400), 240);
  assert.equal(plan.beforeStart(300, MIDNIGHT - 100 * 1000, MIDNIGHT, 2), 98);
  assert.equal(plan.beforeStart(300, MIDNIGHT - 30 * 1000, MIDNIGHT, 2), null);
  assert.deepEqual(plan.parseClock("11:45 pm"), { h: 23, m: 45 });
  // number one at midnight Eastern: COUNTDOWN_TZ, else TZ, else America/Detroit (a name the clock doesn't know is passed over)
  assert.equal(settings({}).tz, "America/Detroit");
  assert.equal(settings({ TZ: "America/Detroit" }).tz, "America/Detroit");
  assert.equal(settings({ COUNTDOWN_TZ: "America/New_York", TZ: "America/Chicago" }).tz, "America/New_York");
  assert.equal(settings({ COUNTDOWN_TZ: "Not/AZone" }).tz, "America/Detroit");
  assert.equal(new Date(plan.midnightAfter(2026, settings({}).tz)).toISOString(), "2027-01-01T05:00:00.000Z", "midnight Eastern");
  assert.equal(words.zoneName("America/Detroit"), "Eastern time");
  assert.equal(words.zoneName("America/Chicago"), "Central time");
  assert.equal(words.zoneName("Europe/Berlin"), "Berlin time");
  assert.equal(settings({ TZ: "Europe/Berlin", COUNTDOWN_SIZE: "40" }).size, 40);
});

test("countdown: Last.fm's listeners on New Year's Eve are kept for good, and go on the night's songs (and any already revealed)", async () => {
  const lfm = require("../lib/countdown-lfm.js");
  const tz = "America/Detroit";
  const eve = Date.UTC(2026, 11, 31, 17); // noon on New Year's Eve in Detroit
  const p = { key: "2026", year: 2026, tz, size: 3, pos: 1, status: "live",
    list: [{ rank: 1, s: "s1", a: "Band One", t: "Song (Official Video)", why: "Played by 30 DJs over 9 years · 1.1 million listeners on Last.fm" },
      { rank: 2, s: "s2", a: "Band Two", t: "Two", why: "Played by 20 DJs over 5 years" },
      { rank: 3, s: "s3", a: "Band Three", t: "Three", why: "Played by 10 DJs over 4 years · 9,500 listeners on Last.fm" }],
    reserves: [{ s: "r1", a: "Spare", t: "Song", why: "x" }] };
  assert.equal(lfm.dueOn(p, eve), true);
  assert.equal(lfm.dueOn(p, Date.UTC(2026, 11, 30, 17)), false, "not the day before");
  assert.equal(lfm.dueOn(p, Date.UTC(2027, 0, 2, 17)), true, "the bot was down: up to January 3");
  assert.equal(lfm.dueOn({ ...p, rehearsal: true }, eve), false, "never a rehearsal");
  assert.equal(lfm.withListeners("Played by 3 DJs · 9,500 listeners on Last.fm", 1234567), "Played by 3 DJs · 1.2 million listeners on Last.fm");
  const db = fakeDb({});
  const asked = [];
  const http = async (url) => {
    const u = new URL(url);
    asked.push(u.searchParams.get("artist") + " - " + u.searchParams.get("track"));
    const n = { "Band One": 1234567, "Band Three": 10200, Spare: 50 }[u.searchParams.get("artist")];
    return { status: 200, json: n ? { track: { listeners: String(n) } } : { error: 6 } };
  };
  const y = lfm.createYearEndListeners({ db: () => db, now: () => eve, apiKey: "k", http, log: () => {} });
  assert.equal(await y.maybe(p), true);
  assert.ok(asked.includes("Band One - Song"), "the lead artist and the title without its dressing: " + asked.join(", "));
  assert.deepEqual(db.get("countdownLfm/2026/s1"), { n: 1234567, how: "dec31", at: eve, a: "Band One", t: "Song (Official Video)" });
  assert.equal(db.get("countdownLfm/2026/s2"), null, "no answer: nothing kept, the ranking's number stays");
  assert.equal(db.get("countdownLfm/2026/r1").n, 50, "the reserves too");
  assert.equal(p.list[0].lfm, 1234567);
  assert.equal(p.list[0].why, "Played by 30 DJs over 9 years · 1.2 million listeners on Last.fm");
  assert.equal(p.list[1].why, "Played by 20 DJs over 5 years");
  assert.equal(db.get("countdown/years/2026/3/lfm"), 10200, "number 3 had played already: its public row too");
  assert.equal(db.get("countdown/years/2026/3/why"), "Played by 10 DJs over 4 years · 10,200 listeners on Last.fm");
  assert.equal(db.get("countdown/years/2026/1"), null, "not one still to come");
  assert.ok(p.lfmAt);
  assert.equal(await y.maybe(p), false, "once a year");
});

test("countdown plan: an artist's songs stay 5 places apart, also when a song drops out", () => {
  const items = ["A", "B", "A", "C", "D", "E", "F", "A", "G", "H", "I"].map((a, i) => ({ s: "s" + i, a: a === "A" ? (i ? "The Band feat. Y" : "The Band") : a }));
  const out = plan.spaceArtists(items).map((x) => x.s);
  const pos = (id) => out.indexOf(id);
  assert.equal(pos("s0"), 0);
  assert.ok(pos("s2") - pos("s0") >= 5 && pos("s7") - pos("s2") >= 5, out.join(" "));
  assert.equal(plan.artistOf({ a: "The Band feat. Y" }), plan.artistOf({ a: "the band" }));
});

test("countdown words: movement, the top 10, number one", () => {
  const p = { name: "The Indie Discotheque 100", year: 2026, size: 100, first: false, tz: TZ, midnight: MIDNIGHT, list: [{ y0: 2012 }] };
  assert.equal(words.song(p, { rank: 37, a: "Cut Copy", t: "Hearts On Fire", move: 4, last: 41, why: "Played by 23 DJs over 9 years" }),
    "#37 · Cut Copy - Hearts On Fire · ▲4 from #41 · Played by 23 DJs over 9 years");
  assert.match(words.song(p, { rank: 50, a: "A", t: "B", move: "new" }), /🆕 new entry/);
  assert.match(words.song(p, { rank: 10, a: "A", t: "B", move: 0, last: 10 }), /^:star2: The top 10 starts now!\n#10 · A - B · same place as last year/);
  assert.match(words.song(p, { rank: 1, a: "A", t: "B" }), /^:trophy: Number one in The Indie Discotheque 100 for 2026: A - B! Happy New Year!/);
  assert.doesNotMatch(words.song({ ...p, first: true }, { rank: 50, a: "A", t: "B", move: "new" }), /new entry/, "the first year has no movement");
});

// ------------------------------------------------------------------ a night

/** The ranking: 140 songs, best first; a few uploads broken. */
function ranking(o) {
  const rows = [];
  for (let i = 1; i <= 140; i++) {
    rows.push({ s: "s" + i, a: "Artist " + i, t: "Song " + i, type: 1, cid: "v" + i, alts: [[1, "w" + i]], djs: 200 - i, years: 8, y0: 2012 + (i % 10), y1: 2026, plays: 500 - i, yd: 3, fd: i === 2 ? "hiddenDJ" : "dj" + i, lfm: 1000 * i, why: "Played by " + (200 - i) + " DJs over 8 years" });
  }
  return { at: 1, year: 2026, tz: TZ, rows: o.rows ? o.rows(rows) : rows };
}

const durOf = (cid) => 150 + ((Number(String(cid).replace(/\D/g, "")) * 37) % 200); // 2.5 to 5.8 minutes

function night(o = {}) {
  let now = o.from || Date.UTC(2026, 11, 31, 18); // noon in Chicago
  const broken = new Set(o.broken || ["v7", "w7", "v5"]); // song 7 never plays; song 5 only from its other upload
  const failsLater = new Set(o.failsLater || []); // fine when checked, broken when played
  const db = fakeDb({
    countdownRank: ranking(o),
    countdown: { years: { 2025: { 3: { s: "s1", rank: 3 }, 1: { s: "s2", rank: 1 }, 60: { s: "s50", rank: 60 } }, 2024: { 9: { s: "s9", rank: 9 } } } },
    users: {}
  });
  const media = {
    youtubeVideos: async (ids) => Object.fromEntries(ids.map((id) => [id, { problem: broken.has(id) ? 4 : 0, dur: durOf(id) }])),
    soundcloudStatus: async () => null
  };
  const said = [], played = [], kicks = [];
  const timers = [];
  const at = (t, fn) => timers.push({ t, fn });
  const human = (id) => ({ id, name: id, plays: 0 });
  const room = {
    table: [human("ana"), human("ben")], queue: [human("cy")], playDex: 0, theDJ: null, song: null, botid: "bot", users: { bot: { username: "jarvis" } },
    started: true, songLoading: false, talk: (t) => said.push({ t: now, text: t }),
    socialTrigger: { dispatch: async (kind) => { kicks.push(kind); return true; } },
    addCheck: (id) => room.queue.some((q) => q.id === id) ? 1 : room.table.some((s) => s.id === id) ? 2 : false,
    seatDJ: (seat) => { room.table.splice(room.playDex, 0, seat); room.playDex++; },
    updateThings: () => {}, updateWaitlist: () => {},
    removeMe: (id) => {
      const i = room.table.findIndex((s) => s.id === id);
      if (i === -1) return false;
      if (room.theDJ && room.theDJ.id === id) { room.theDJ.removeAfter = true; room.nextSong(); return true; }
      room.table.splice(i, 1);
      if (i < room.playDex) room.playDex--;
      return true;
    },
    startSong: () => startSong(),
    nextSong: () => nextSong()
  };
  let seq = 0, cd;
  const deps = { db: () => db, media, checks: { soundcloudProblem: () => 0 }, now: () => now, env: { TZ, COUNTDOWN_HOLD_MIN: "15" }, publicName: (n) => n === "hiddenDJ" ? null : n, log: () => {} };
  const make = () => { cd = createCountdown(room, deps); room.countdown = cd; return cd.load(); };
  function startSong() {
    const my = ++seq;
    if (!room.table.length) return;
    if (room.playDex >= room.table.length) room.playDex = 0;
    room.theDJ = room.table[room.playDex];
    const dj = room.theDJ;
    const ref = cd.listRef(dj.id);
    room.songLoading = true;
    (ref ? cd.pick() : Promise.resolve({ key: "own", track: { type: 1, cid: dj.id + "-" + my, name: dj.name + " - tune " + my } })).then((found) => {
      if (my !== seq || !found) { room.songLoading = false; return; }
      at(now + 1500, () => { // the lookup takes a moment
        if (my !== seq) return;
        if (failsLater.has(found.track.cid)) { cd.failed(found.key); at(now + 3000, startSong); return; } // flagAndRetry
        const [artist, title] = found.track.name.split(" - ");
        const songInfo = { type: 1, cid: found.track.cid, artist, title, started: now, duration: durOf(found.track.cid) + (dj.id === "bot" ? 0 : 400), djid: dj.id, image: null };
        cd.begin(songInfo);
        room.songLoading = false;
        room.song = songInfo;
        played.push(songInfo);
        at(songInfo.started + songInfo.duration * 1000, () => { if (my === seq) nextSong(); });
      });
    });
  }
  function nextSong() {
    const dj = room.theDJ;
    room.playDex++;
    if (dj && dj.removeAfter) {
      const i = room.table.indexOf(dj);
      if (i !== -1) { room.table.splice(i, 1); if (i < room.playDex) room.playDex--; }
    }
    startSong();
  }
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  /** Run the room until `until`: songs end, the countdown ticks every 30 seconds (not while the bot is down). */
  async function run(until, down) {
    let nextTick = now;
    while (now < until) {
      timers.sort((a, b) => a.t - b.t);
      const due = timers.length && timers[0].t <= nextTick ? timers.shift() : null;
      now = due ? Math.max(now, due.t) : nextTick;
      if (due) due.fn();
      else {
        nextTick += 30000;
        if (!(down && now >= down[0] && now < down[1])) await cd.tick();
      }
      await settle();
    }
  }
  return { db, room, said, played, kicks, make, run, startSong, get cd() { return cd; }, get now() { return now; }, set now(v) { now = v; }, timers };
}

const countdownSongs = (n) => n.played.filter((s) => s.cd && !s.cd.bonus);

test("countdown night: the decks held, every song in order from the bottom, number one on the stroke of midnight", async () => {
  const n = night();
  await n.make();
  n.startSong();
  await n.run(MIDNIGHT + 10 * MIN);
  const p = n.cd.plans["2026"];
  assert.ok(p, "the plan was put together");
  assert.equal(p.size, 100);
  assert.ok(!p.list.some((i) => i.s === "s7"), "a song with no upload that plays is left out");
  assert.equal(p.list.find((i) => i.s === "s5").cid, "w5", "a broken upload: the song's other one");
  // the decks: held 15 minutes before, nobody waiting, ana finishes her song
  const hold = n.said.find((s) => /^:lock:/.test(s.text));
  assert.ok(hold && hold.t >= p.start - 15 * MIN && hold.t < p.start - 14 * MIN, "held 15 minutes before the start");
  assert.match(hold.text, /finishes this song/);
  // every song, once, from the bottom
  const ranks = countdownSongs(n).map((s) => s.cd.rank);
  assert.deepEqual(ranks, Array.from({ length: 100 }, (_, i) => 100 - i));
  const first = countdownSongs(n)[0], one = countdownSongs(n).at(-1);
  assert.ok(first.started >= p.start - 60000 && first.started <= p.start + 5000, "the countdown starts on time");
  assert.ok(Math.abs(one.started - MIDNIGHT) <= 1500, "number one starts at midnight (" + (one.started - MIDNIGHT) + " ms)");
  assert.equal(one.duration, durOf(one.cid), "number one is never cut");
  // songs lose only their outros
  for (const s of countdownSongs(n).slice(0, -1)) assert.ok(s.cd.cut == null || s.cd.cut <= Math.min(60, 0.2 * durOf(s.cid)) + 1, "#" + s.cd.rank + " cut by " + s.cd.cut);
  // nothing but the countdown's songs played after the start, and no human was seated during it
  assert.ok(n.played.filter((s) => s.started >= p.start && s.started < MIDNIGHT).every((s) => s.cd), "only countdown songs after the start");
  // movement and names
  const s1 = countdownSongs(n).find((s) => s.cd.s === "s1");
  assert.equal(s1.cd.rank, 1);
  assert.equal(s1.cd.move, 2);
  assert.ok(n.said.some((s) => /^:trophy: Number one in The Indie Discotheque 100 for 2026: Artist 1 - Song 1!/.test(s.text)));
  assert.equal(countdownSongs(n).find((s) => s.cd.s === "s2").cd.fd ?? null, null, "a DJ who keeps their name off public pages isn't named");
  assert.equal(countdownSongs(n).find((s) => s.cd.s === "s9").cd.move, "re", "back on the list after a year out");
  // public: each song once it played, and it's over
  assert.equal(n.db.get("countdown/years/2026/37").rank, 37);
  assert.equal(n.db.get("countdown/info").status, "done");
  assert.equal(n.cd.holds(), false);
  // the reminders, and social posts at the moments that matter
  assert.ok(n.said.some((s) => /starts in 2 hours/.test(s.text)));
  assert.ok(n.said.some((s) => /starts in 30 minutes/.test(s.text)));
  assert.deepEqual([...new Set(n.kicks)], ["countdown"]);
  assert.ok(n.kicks.length >= 11, "the start, each ten, the top 10, number one");
  // after number one, the bot plays its own list again
  const after = n.played.filter((s) => s.started > MIDNIGHT + 1000);
  assert.ok(after.length && after.every((s) => !s.cd && s.djid === "bot"));
});

test("countdown night: commands are turned down while the decks are held", async () => {
  const n = night();
  await n.make();
  n.startSong();
  const p0 = await (async () => { await n.run(Date.UTC(2026, 11, 31, 19)); return n.cd.plans["2026"]; })();
  await n.run(p0.start - 10 * MIN);
  const m = { namebo: "dee", senderIsMod: true, chatData: { id: "dee" } };
  assert.equal(n.cd.refuses("addme", m), true);
  assert.equal(n.cd.refuses("add", m), true);
  assert.equal(n.cd.refuses("theme", m), false, "everything else works as always");
  assert.match(n.said.at(-1).text, /^The decks are held for The Indie Discotheque 100 until number one plays at midnight, dee/);
  assert.equal(n.room.queue.length, 0);
});

test("countdown night: a song that breaks on the night, a restart part way, and the bot down at the start", async () => {
  // song 42 breaks after the last check (both uploads); song 43's first upload breaks
  const n = night({ failsLater: ["v42", "w42", "v43"] });
  await n.make();
  n.startSong();
  await n.run(Date.UTC(2026, 11, 31, 22) - 20 * MIN);
  const p = n.cd.plans["2026"];
  // the bot is down from 20 minutes before the start to 25 minutes after: nothing ticks, songs keep their timers
  const down = [p.start - 20 * MIN, p.start + 25 * MIN];
  await n.run(down[1], down);
  // a restart: a new countdown reads the saved plan and carries on
  n.cd.stop();
  await n.make();
  await n.run(MIDNIGHT + 5 * MIN);
  const songs = countdownSongs(n);
  const ranks = songs.map((s) => s.cd.rank);
  assert.equal(new Set(ranks).size, ranks.length, "no song twice");
  assert.ok(ranks.every((r, i) => i === 0 || r < ranks[i - 1]), "always counting down");
  const r42 = p.list.find((i) => i.s === "s42").rank;
  assert.ok(!ranks.includes(r42), "a song with nothing left that plays is passed over");
  assert.equal(n.db.get("countdown/years/2026/" + r42).skipped, true, "and its place says so");
  assert.equal(songs.find((s) => s.cd.s === "s43").cid, "w43", "a broken upload on the night: the song's other one");
  const one = songs.at(-1);
  assert.equal(one.cd.rank, 1);
  assert.ok(Math.abs(one.started - MIDNIGHT) <= 1500, "number one still starts at midnight (" + (one.started - MIDNIGHT) + " ms)");
});

test("countdown rehearsal: a short countdown from below the list, on its own time, with no social posts", async () => {
  const from = Date.UTC(2026, 11, 10, 2); // Dec 9, 8 PM in Chicago
  const n = night({ from });
  await n.make();
  n.startSong();
  await n.run(from + MIN);
  const say = (args, sup = true) => n.cd.command({ args, namebo: "boss", senderIsSupermod: sup, senderIsMod: sup, chatData: { id: "boss" } });
  say("rehearse 4 9:00pm", false);
  assert.match(n.said.at(-1).text, /^The Indie Discotheque 100: the 100 songs this room has loved most since 2012, counted down on New Year's Eve from/, "anyone else just hears when");
  say("rehearse 4 9:00pm");
  await n.run(from + 2 * MIN);
  const r = n.cd.plans.rehearsal;
  assert.equal(r.size, 4);
  assert.ok(r.list.every((i) => Number(i.s.slice(1)) > 100), "songs from below the list: no spoilers");
  const nine = Date.UTC(2026, 11, 10, 3);
  assert.equal(r.midnight, nine);
  await n.run(nine + 10 * MIN);
  const songs = countdownSongs(n);
  assert.deepEqual(songs.map((s) => s.cd.rank), [4, 3, 2, 1]);
  assert.ok(songs.every((s) => s.cd.rehearsal));
  assert.ok(Math.abs(songs.at(-1).started - nine) <= 1500, "its number one on time (" + (songs.at(-1).started - nine) + " ms)");
  assert.deepEqual(n.kicks, [], "a rehearsal is never posted");
  assert.ok(n.said.some((s) => /^:trophy: Number one \(rehearsal\)/.test(s.text)));
  assert.equal(n.cd.plans.rehearsal.status, "done");
  assert.equal(n.cd.holds(), false);
  assert.equal(n.db.get("countdown/info").key, "2026", "once it's over, the site and the social posts are given the real countdown again");
});

test("countdown: never announced short; before the first ranking the room's most played songs stand in, a full list of them", async () => {
  // a ranking with only 30 songs: nothing is published, and a short plan from before is taken back
  const short = night({ rows: (rows) => rows.slice(0, 30) });
  short.db.ref("countdownPlan/2026").set({ key: "2026", year: 2026, status: "planned", list: Array.from({ length: 40 }, (_, i) => ({ rank: i + 1, s: "x" + i })), reserves: [], start: MIDNIGHT - 7 * HOUR, midnight: MIDNIGHT, built: 0 });
  short.db.ref("countdown/info").set({ key: "2026", size: 40, status: "planned" });
  await short.make();
  await short.cd.tick();
  assert.equal(short.db.get("countdown/info"), null, "the 40-song announcement is taken back");
  assert.equal(short.db.get("countdownPlan/2026"), null);
  // no ranking at all: the room's most played songs, with the uploads they were last played from
  const songs = {}, tracks = {};
  for (let i = 1; i <= 150; i++) {
    songs["g" + i] = { artist: "Artist " + i, title: "Song " + i, plays: 1000 - i, first_play_date: Date.UTC(2013, 0, 1) };
    tracks["1v" + i] = { song: "g" + i, last_play_date: 5 };
  }
  const n = night({ rows: () => [] });
  n.db.ref("countdownRank").set(null);
  n.db.ref("globalSongs").set(songs);
  n.db.ref("globalTracks").set(tracks);
  await n.make();
  await n.cd.tick();
  const p = n.cd.plans["2026"];
  assert.equal(p && p.size, 100, "a full hundred");
  assert.equal(p.from, "room's most played songs");
  assert.equal(n.db.get("countdown/info").size, 100);
  assert.equal(n.db.get("countdown/info").full, true, "and says it's the full list");
  assert.equal(p.list[0].s, "g1");
});
