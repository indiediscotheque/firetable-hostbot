// Unit tests of what the bot must never get wrong (CLAUDE.md, "Tests"): where
// it posts to, what it reads from the database and how often, what it says of
// members in public, and input it must refuse. No emulators needed:
//   cd test && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

// ─── Web Push (lib/webpush.js) ───────────────────────────────────────────────
const webpush = require("../lib/webpush.js");

test("only real push services are posted to", () => {
  for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://web.push.apple.com/QO", "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://wns2-by3p.notify.windows.com/w/?token=x"]) assert.ok(webpush.isPushEndpoint(ok), ok);
  for (const bad of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://evil.example/fcm.googleapis.com",
    "https://fcm.googleapis.com:8443/x", "https://user@fcm.googleapis.com/x", "https://127.0.0.1/x", "file:///etc/passwd", "", null]) assert.ok(!webpush.isPushEndpoint(bad), String(bad));
});

// ─── Swap suggestions (lib/swaps.js): what a run reads from the database ─────
const ytmusic = require("../lib/ytmusic.js");
const swaps = require("../lib/swaps.js");
const ytm = require("./fixtures/ytmusic.js");

const fakeDb = (data) => {
  const at = (path) => path.split("/").filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), data);
  const setAt = (path, v) => {
    const parts = path.split("/").filter(Boolean);
    const last = parts.pop();
    const parent = parts.reduce((o, k) => (o[k] = o[k] || {}), data);
    if (v === null || v === undefined) delete parent[last]; else parent[last] = v;
  };
  const snap = (key, v) => ({ key, val: () => (v === undefined ? null : JSON.parse(JSON.stringify(v))),
    forEach: (fn) => Object.keys(v || {}).forEach((k) => fn(snap(k, v[k]))) });
  const ref = (path) => ({
    child: (k) => ref(path + "/" + k),
    once: async () => snap(path.split("/").pop(), at(path)),
    set: async (v) => setAt(path, v),
    update: async (v) => Object.keys(v).forEach((k) => setAt(path + "/" + k, v[k])),
    orderByChild: () => ({ startAt: () => ({ once: async () => {
      const v = at(path) || {};
      const out = {};
      Object.keys(v).forEach((k) => { if (v[k] && v[k].flagged) out[k] = v[k]; });
      return snap(path, out);
    } }) }),
    transaction: async (fn) => {
      if (fn(null) === undefined) return { committed: false };
      const r = fn(at(path) === undefined ? null : JSON.parse(JSON.stringify(at(path))));
      if (r === undefined) return { committed: false };
      setAt(path, r);
      return { committed: true };
    }
  });
  return { db: { ref }, at };
};
const songRow = { cid: "studio00001", title: "Karma Police", artists: ["Radiohead"], album: "OK Computer", dur: 262 };
const realSearch = (rows) => {
  // the shape lib/ytmusic.js searchSongs answers in, `catalog` included
  const all = ytmusic.parseSearch(ytm.answer(rows));
  return { songs: ytmusic.songsOnly(all), any: all.length || 3, catalog: rows.length };
};

const vfy = (map) => async (ids) => Object.fromEntries(ids.filter((i) => map[i]).map((i) => [i, map[i]]));

test("swap runner: trackKinds is followed (downloaded once, then what's added), not read again every run", async () => {
  const yt = (cid, name) => ({ type: 1, cid, name });
  const data = {
    playlists: { u1: { ytm: { name: "YTM", list: { v: yt("kpvideo0001", "Radiohead - Karma Police"), a: yt("studio00001", "Radiohead - Karma Police") } } } },
    playlistPrefs: { u1: { format: { ytm: "ytm" } } },
    trackKinds: { kpvideo0001: "v3" } // known already
  };
  const base = fakeDb(data);
  const kindReads = [];
  const listeners = [];
  // trackKinds with listeners, like the real database: child_added for what's there, then for what's added
  const db = { ref: (path) => {
    const r = base.db.ref(path);
    if (path !== "trackKinds") return r;
    return Object.assign({}, r, {
      once: async () => { kindReads.push("once"); return r.once(); },
      on: (ev, cb) => {
        if (ev === "child_added") {
          kindReads.push("listen");
          Object.keys(data.trackKinds || {}).forEach((k) => cb({ key: k, val: () => data.trackKinds[k] }));
          listeners.push(cb);
        }
        return cb;
      },
      update: async (v) => { await r.update(v); Object.keys(v).forEach((k) => listeners.forEach((cb) => cb({ key: k, val: () => v[k] }))); }
    });
  } };
  const verified = [];
  const sw = swaps.createSwapper({
    db, shallowKeys: async (p) => Object.keys(base.at(p) || {}), users: () => ({ u1: { username: "u1" } }), botid: () => "bot", delayMs: 0, twinDelayMs: 0,
    search: async () => realSearch([songRow]),
    verify: async (ids) => {
      verified.push(...ids);
      return vfy({ studio00001: { problem: 0, audio: true, dur: 262, channel: "Radiohead - Topic", title: "Karma Police" } })(ids);
    },
    notify: () => {}
  });
  await sw.run({ full: true });
  assert.deepEqual(verified, ["studio00001"], "only the upload trackKinds doesn't know is asked of YouTube");
  assert.equal(data.trackKinds.studio00001, "a", "and remembered");
  assert.equal(data.playlists.u1.ytm.list.v.swap.cid, "studio00001", "the video in a YouTube Music list still gets its audio track");
  // someone else (another copy of the bot) learns a kind: it arrives through the listener
  data.trackKinds.other000001 = "a";
  listeners.forEach((cb) => cb({ key: "other000001", val: () => "a" }));
  verified.length = 0;
  await sw.run({ full: true });
  await sw.run({ full: true });
  assert.deepEqual(verified, [], "later runs ask YouTube nothing");
  assert.deepEqual(kindReads, ["listen", "once"], "one listener, one first read (answered from it); never read again");
});

test("swap runner: an arrival reads just that person's mark, never everyone's", async () => {
  const t = Date.UTC(2026, 10, 13, 4);
  const data = { swapScans: { u3: t - 60 * 60 * 1000, u4: t - 2 * 86400000, u5: 0 } };
  const { db } = fakeDb(data);
  const reads = [];
  const timers = [];
  const sw = swaps.createSwapper({
    db: { ref: (p) => Object.assign({}, db.ref(p), { once: (...a) => { reads.push(p); return db.ref(p).once(...a); } }) },
    shallowKeys: async () => [], users: () => ({}), botid: () => "bot", delayMs: 0, now: () => t, notify: () => {},
    search: async () => realSearch([]), verify: async () => ({}), catchUp: true,
    setTimer: (fn, ms) => { const tm = { fn, ms }; timers.push(tm); return tm; }, clearTimer: (tm) => { tm.cancelled = true; }
  });
  assert.equal(await sw.online("u3"), false, "looked through an hour ago: nothing to do");
  assert.equal(await sw.online("u4"), true, "two days ago: a pass soon");
  assert.equal(await sw.online("u5"), true, "marked not done");
  assert.equal(await sw.online("new1"), true, "never looked at");
  assert.deepEqual(reads, ["swapScans/u3", "swapScans/u4", "swapScans/u5", "swapScans/new1"]);
  assert.equal(timers.length, 1);
});

test("swap runner: saved answers kept in memory are capped; older ones are read again from the database", async () => {
  const data = {};
  const { db } = fakeDb(data);
  const reads = [];
  const searches = [];
  const rows = { "Radiohead Airbag": "studio00001", "Radiohead Lucky": "studio00002", "Radiohead Let Down": "studio00003" };
  const sw = swaps.createSwapper({
    db: { ref: (p) => Object.assign({}, db.ref(p), { once: (...a) => { reads.push(p); return db.ref(p).once(...a); } }) },
    shallowKeys: async () => [], delayMs: 0, log: () => {}, memCacheMax: 2,
    search: async (q) => { searches.push(q); return realSearch([{ cid: rows[q], title: q.replace("Radiohead ", ""), artists: ["Radiohead"], dur: 200 }]); },
    verify: async (ids) => Object.fromEntries(ids.map((i) => [i, { problem: 0, dur: 200, audio: true }]))
  });
  const items = Object.keys(rows).map((q) => ({ name: q.replace("Radiohead ", "Radiohead - "), dur: 200 }));
  const first = await sw.lookup(items);
  assert.deepEqual(first.picks.map((p) => p[0] && p[0].cid), Object.values(rows));
  assert.equal(searches.length, 3);
  assert.equal(Object.keys(data.swapCache).length, 3, "all three saved in the database");
  // the database loses them: only the two newest are still in memory
  delete data.swapCache;
  reads.length = 0;
  const again = await sw.lookup(items);
  assert.deepEqual(again.picks.map((p) => p[0] && p[0].cid), Object.values(rows), "the same answers");
  assert.equal(reads.filter((p) => /^swapCache\//.test(p)).length, 1, "only the oldest is read again");
  assert.equal(searches.length, 4, "and, gone from the database, searched again");
});

// --------------------------------------------------------- the stage summary

test("the stage summary: who's in the room and at the table, the song's looks, nothing else about members", async () => {
  const { stageOf, createStage } = require("../lib/stage.js");
  const users = {
    bot: { username: "jarvis", status: true, hostbot: true },
    dj1: { username: "ana", status: true, avatarStyle: "dicebear:pixel-art", foundVia: "a friend", featured: { 0: "c1" } },
    dj2: { username: "ben", status: true },
    gone: { username: "cy", status: false }
  };
  const v = stageOf({ users, botid: "bot", table: [{ id: "dj1", name: "old" }, { id: "dj2" }, null], colors: { color: "#123", txt: "#fff", junk: 1 },
    theme: "Italo", bpm: { started: 5, bpm: 120, src: "deezer" }, tag: { cid: 9, adamData: { artist: "A" }, other: 1 }, fires: { started: 5, count: 2 } });
  assert.deepEqual(v, { online: 2, deck: [{ id: "dj1", n: "ana", av: "dicebear:pixel-art" }, { id: "dj2", n: "ben" }], colors: { color: "#123", txt: "#fff" },
    theme: "Italo", bpm: { started: 5, bpm: 120 }, tag: { cid: "9", adamData: { artist: "A" } }, fires: { started: 5, count: 2 }, style: null });
  assert.deepEqual(stageOf({ users: {} }), { online: 0, deck: [], colors: null, theme: null, bpm: null, tag: null, fires: null, style: null });

  const { fakeDb } = await import("./fake-db.mjs");
  const db = fakeDb({ table: [{ id: "dj1" }], theme: "Italo" });
  const pub = createStage({ db, users: () => users, botid: () => "bot", delay: 1000 });
  pub.start();
  assert.equal(await pub.flush(), true);
  assert.equal(db.get("stage/theme"), "Italo");
  assert.equal(db.get("stage/deck/0/n"), "ana");
  const stageWrites = () => db.sent.filter((w) => w.paths.some((p) => p === "stage" || p.startsWith("stage/")));
  const n = stageWrites().length;
  users.dj2.idle = { isIdle: true }; // a change the stage doesn't show
  pub.changed();
  assert.equal(await pub.flush(), false, "nothing it shows changed: nothing sent");
  users.dj2.status = false;
  assert.equal(await pub.flush(), true);
  assert.equal(db.get("stage/online"), 1);
  assert.equal(stageWrites().length, n + 1);
  assert.deepEqual(stageWrites()[n].paths, ["stage/online"], "only what changed is sent");
  assert.equal(db.get("stage/deck/0/n"), "ana", "the rest is as it was");
});

// -------------------------------------------------------------- lean tracks

// -------------------------------------------------------------- grab counts

test("grab counts: each DJ's grabs summed for the site, written only when they change", async () => {
  const { summaryOf, createGrabCounts } = require("../lib/grabs.js");
  assert.deepEqual(summaryOf({ "1_aaa": { u1: 5, u2: 9 }, "1_bbb": { u3: 7 } }), { n: 3, t: 2, last: "1_aaa", lastAt: 9 });
  assert.equal(summaryOf({}), null);
  assert.equal(summaryOf(null), null);
  const { fakeDb } = await import("./fake-db.mjs");
  const db = fakeDb({ grabs: { dj1: { "1_aaa": { u1: 5 } }, dj2: { "2_123": { u1: 6, u2: 8 } } } });
  const g = createGrabCounts({ db, delay: 1000 });
  g.start();
  assert.equal(await g.flush(), 2, "every DJ's summary, once at start");
  assert.deepEqual(db.get("grabCount/dj1"), { n: 1, t: 1, last: "1_aaa", lastAt: 5 });
  assert.deepEqual(db.get("grabCount/dj2"), { n: 2, t: 1, last: "2_123", lastAt: 8 });
  await db.ref("grabs/dj1/1_bbb/u3").set(12);
  assert.equal(await g.flush(), 1, "a new grab: that DJ's summary only");
  assert.deepEqual(db.get("grabCount/dj1"), { n: 2, t: 2, last: "1_bbb", lastAt: 12 });
  assert.equal(await g.flush(), 0, "nothing new: nothing written");
  const reads = db.reads.filter((p) => p.startsWith("grabs")).length;
  assert.equal(reads, 3, "three listeners on grabs/, no reads");
});

// ─── Spreading a mod's tag fix (lib/retag.js) ───────────────────────────────
const retag = require("../lib/retag.js");
const library = () => ({
  tracks: {
    "1fix": { artist: "POOLSIDE", title: "Harvest Moon" },
    "1copy": { artist: "POOLSIDE", title: "Harvest Moon (Official Video)" },
    "1low": { artist: "poolside", title: "harvest moon" },
    "1other": { artist: "POOLSIDE", title: "Do It Again" },
    "1duo": { artist: "POOLSIDE & Friend", title: "Thing" },
    "1guest": { artist: "Someone", title: "Song feat. POOLSIDE (POOLSIDE Remix)" },
    "1near": { artist: "Poolsider", title: "Harvest Moon" },
    "1linked": { song: "t1" },
    "1kites": { artist: "Foals", title: "Kites" },
    "1daft": { artist: "Daft Punk", title: "One More Time" }
  },
  songs: { t1: { artist: "POOLSIDE", title: "Do It Again" }, t2: { artist: "Foals", title: "Kites" } },
  works: { s1: { artist: "POOLSIDE", title: "Do It Again" } },
  history: { h1: { artist: "POOLSIDE", title: "Harvest Moon", cid: "fix" } }
});

test("retag: spreads() says up front which fixes can spread, as plan() finds (so app.js reads the library only for them)", () => {
  const ph = { isPlaceholder: (a) => a === "Placeholder" };
  const none = [
    { k: "1kites", a: "Foals", t: "Kites (Limousines Remix)", fa: "Foals", ft: "Kites" }, // another version
    { k: "1daft", a: "Daft Punk", t: "Digital Love", fa: "Daft Punk", ft: "One More Time" }, // another song
    { k: "1daft", a: "Justice", t: "One More Time", fa: "Daft Punk", ft: "One More Time" }, // another artist
    { k: "x", a: "Unknown", t: "Intro (Live)", fa: "Unknown", ft: "Intro" },
    { k: "x", a: "UNKNOWN ARTIST", t: "Song", fa: "Unknown Artist", ft: "Song" },
    { k: "1fix", a: "POOLSIDE", t: "Harvest Moon", fa: "POOLSIDE", ft: "Harvest Moon" }, // unchanged
    { k: "1fix", a: "Poolside", t: "Harvest Moon" }, // an older site: no old tags
    { k: "x", a: "Song", t: "B", fa: "Placeholder", ft: "B" }
  ];
  for (const e of none) {
    assert.equal(retag.spreads(e, ph), false, JSON.stringify(e));
    assert.equal(retag.plan(e, library(), ph), null, "and plan() finds nothing for it: " + JSON.stringify(e));
  }
  const some = [
    { k: "1fix", a: "Poolside", t: "Harvest Moon", fa: "POOLSIDE", ft: "Harvest Moon" }, // the artist respelled
    { k: "x", a: "Poolside", t: "Harvest Moon", fa: "Poolsdie", ft: "Harvest Moon" }, // a spelling fix: its copies
    { k: "x", a: "Daft Punk", t: "One More Time", fa: "Daft Punk", ft: "One More Tme" }
  ];
  for (const e of some) assert.equal(retag.spreads(e, ph), true, JSON.stringify(e));
  // it may spread and still find nothing to change in this library
  assert.equal(retag.spreads({ k: "x", a: "Nobody", t: "Here", fa: "NOBODY", ft: "Here" }), true);
  assert.equal(retag.plan({ k: "x", a: "Nobody", t: "Here", fa: "NOBODY", ft: "Here" }, library()), null);
});

// ─── The room's colours from artwork (lib/colors.js) ────────────────────────
// A real 4x4 PNG of one colour, so the colours are worked out for real
function png(r, g, b) {
  const zlib = require("zlib");
  const crc = (buf) => { let c, n = 0xffffffff; for (const byte of buf) { c = (n ^ byte) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; n = (n >>> 8) ^ c; } return (n ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(4, 0); ihdr.writeUInt32BE(4, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: 4 }, () => Buffer.from([0, r, g, b, r, g, b, r, g, b, r, g, b])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("artwork colours: only formats jimp decodes get to it; a malformed ASF file labelled a JPEG is refused, not looped on", async () => {
  const { artworkColors, readableImage } = require("../lib/colors.js");
  // ASF's header GUID, then a sub-header of size 0: file-type 16 loops on this forever (GHSA-5v7r-6r5c-r473)
  const asf = Buffer.alloc(118);
  Buffer.from([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c]).copy(asf);
  assert.equal(readableImage(asf), false);
  assert.equal(readableImage(png(1, 2, 3)), true);
  for (const head of [[0xff, 0xd8, 0xff, 0xe0], [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], [0x42, 0x4d, 0, 0], [0x49, 0x49, 0x2a, 0, 8], [0x4d, 0x4d, 0, 0x2a, 0]])
    assert.equal(readableImage(Buffer.from(head)), true, Buffer.from(head).toString("hex"));
  assert.equal(readableImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), false, "WebP: jimp 0.22 can't decode it");
  assert.equal(readableImage(Buffer.from([0xff, 0xd8, 0xff])), false, "just a signature, no image");
  assert.equal(readableImage(Buffer.alloc(0)), false);
  const realFetch = global.fetch;
  global.fetch = async () => new Response(asf, { status: 200, headers: { "content-type": "image/jpeg" } });
  try {
    await assert.rejects(artworkColors("https://img.test/asf-as-jpeg.jpg"), /not a JPEG, PNG, GIF, BMP or TIFF \(image\/jpeg\)/);
  } finally {
    global.fetch = realFetch;
  }
});

// ─── Seasons from the site (lib/seasons.js) ─────────────────────────────────
const seasons = require("../lib/seasons.js");

test("seasons: the site's settings are read as plain data, never run", () => {
  const src = `var AVATAR_SEASONS = [{ months: [10], style: "set2" }];
    var ftconfigs = { avatarset: "", lightsMonths: [11, 12], roomName: \`Basement\` };
    ftconfigs.snowMonths = [1, 2];
    window.LIGHTS_MONTHS = [12];
    var ran = (function () { globalThis.__ranSiteCode = true; return 1; })();
    var __proto__ = { polluted: true };
    ftconfigs.__proto__ = { polluted: true };
    var neg = -3, re = /x/;`;
  const out = seasons.readPlainData(src, "config.js");
  assert.deepEqual(out.AVATAR_SEASONS, [{ months: [10], style: "set2" }]);
  assert.deepEqual(out.ftconfigs, { avatarset: "", lightsMonths: [11, 12], roomName: "Basement", snowMonths: [1, 2] });
  assert.deepEqual(out.LIGHTS_MONTHS, [12]);
  assert.equal(out.neg, -3);
  assert.ok(!("ran" in out) && !("re" in out), "code and regexes aren't data");
  assert.equal(globalThis.__ranSiteCode, undefined, "nothing in the file runs");
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(out.ftconfigs), Object.prototype);
  assert.throws(() => seasons.readPlainData("var x = {", "broken.js"));
});

// ─── Chat commands (lib/commands.js and its groups) ─────────────────────────
const { createCommands } = require("../lib/commands.js");
const commandGroups = ["lineup", "room", "cards", "tracks", "services"].map((g) => require("../lib/commands/" + g + ".js"));

/** A room as app.js hands it over, with the deck, the line and what was said. */
function fakeRoom(table, extra) {
  const said = [], calls = [];
  const room = Object.assign({
    said, calls, table, queue: [], playDex: 3, botid: "bot", started: true, CHAT_MAX_AGE: 120000,
    users: { u1: { username: "Ann" }, mod: { username: "Mo", mod: true }, u2: { username: "Bea", status: true } },
    serverNow: () => Date.now(), chatCounts: () => true, fileMentions() {}, push: { chat() {} },
    talk: (t) => said.push(t), addCheck: () => 0, uidLookup: (n) => ({ bea: "u2", bot: "bot" })[String(n).toLowerCase()] || false,
    updateWaitlist: () => calls.push("waitlist"), updateLimit: () => calls.push("limit"), startSong: () => calls.push("start"),
    seatDJ: (s) => { room.table.push(s); calls.push("seat"); }, updateThings: () => calls.push("things"),
    autoDJ: { botName: () => "jarvis", botSeat: () => null, override: (how) => calls.push("override " + how) },
    reactionForOtherSong: () => false, themevote: { active: false }, firelevel: { hot: () => calls.push("hot"), storm: () => calls.push("storm") },
    moderation: { filter: () => false, mayRun: () => true, log: (e) => calls.push("log " + e.act) }, decks: { canJoin: () => true }
  }, extra);
  return room;
}
const say = (room, from, txt) => {
  room.lookupChatData = (id, cb) => cb({ id: from, txt, time: Date.now() });
  createCommands(room).handleChat("c" + Math.random(), "f");
};

test("commands: every one belongs to one group and is a function", () => {
  const names = commandGroups.flatMap((g) => Object.keys(g));
  assert.equal(new Set(names).size, names.length, "no command in two groups");
  assert.equal(names.length, 72);
  for (const g of commandGroups) for (const [name, fn] of Object.entries(g)) assert.equal(typeof fn, "function", "!" + name);
  for (const n of ["addme", "removeme", "skip", "theme", "suggest", "flag", "bpm", "fixtags", "grab", "dance", "ytsync", "swaps", "links", "countdown"]) assert.ok(names.includes(n), "!" + n);
});

test("commands: while the year-end countdown holds the decks, what it turns down doesn't run; !countdown goes to it", () => {
  const asked = [];
  const countdown = { refuses: (command) => command === "addme", command: (m) => asked.push(m.args) };
  const room = fakeRoom([], { countdown });
  say(room, "u1", "!addme");
  assert.deepEqual(room.calls, [], "nobody seated");
  say(room, "u1", "!countdown rehearse 4");
  assert.deepEqual(asked, ["rehearse 4"]);
});

test("commands: unknown words and the bot's own messages do nothing", () => {
  for (const txt of ["!nope", "!constructor", "!__proto__", "!toString", "hello"]) {
    const r = fakeRoom([]);
    assert.doesNotThrow(() => say(r, "u1", txt), txt);
    assert.deepEqual([r.said, r.calls], [[], []], txt);
  }
  const fire = fakeRoom([]);
  say(fire, "u1", "🔥");
  assert.deepEqual(fire.calls, ["hot"], "a 🔥 still counts");
  const fromBot = fakeRoom([]);
  say(fromBot, "bot", "!addme");
  assert.deepEqual(fromBot.table, []);
});
