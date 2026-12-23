// The YOUTUBE MUSIC playlist sync (lib/ytmsync.js): a YouTube that can't
// answer changes nothing in the bot's list, and the list is held between
// syncs, never downloaded again. Against an in-memory database and fake
// YouTube answers. No emulators needed:
//   cd test && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const ytmsync = require("../lib/ytmsync.js");
const ytmusic = require("../lib/ytmusic.js");
const fixture = require("./fixtures/ytmusic.js");

// ------------------------------------------------------------ helpers

// ------------------------------------------------------- playlist pages

// ------------------------------------------------------------- the sync

// Firebase push keys (the time, then random characters), so tests can say
// when a track joined a list.
const PUSH_CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
let pushCount = 0;
function pushKey(ms) {
  let out = "";
  for (let i = 7; i >= 0; i--) { out = PUSH_CHARS.charAt(ms % 64) + out; ms = Math.floor(ms / 64); }
  let n = pushCount++;
  let tail = "";
  for (let i = 0; i < 12; i++) { tail = PUSH_CHARS.charAt(n % 64) + tail; n = Math.floor(n / 64); }
  return out + tail;
}

// An in-memory Realtime Database: refs with once/set/push/child/transaction.
function fakeDb(data, hooks = {}) {
  const root = { v: data };
  const parts = (p) => String(p || "").split("/").filter(Boolean);
  const get = (p) => parts(p).reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), root.v) ?? null;
  const put = (p, val) => {
    const ks = parts(p);
    let o = root;
    let k = "v";
    for (const part of ks) {
      if (!o[k] || typeof o[k] !== "object") o[k] = {};
      o = o[k];
      k = part;
    }
    if (val === null || val === undefined) delete o[k]; else o[k] = JSON.parse(JSON.stringify(val));
  };
  const snap = (p, val) => ({
    key: parts(p).pop() || null,
    val: () => (val == null ? null : JSON.parse(JSON.stringify(val))),
    forEach(cb) { Object.keys(val || {}).sort().some((k) => cb(snap(p + "/" + k, val[k]))); }
  });
  const ref = (p) => ({
    key: parts(p).pop() || null,
    toString: () => "https://db.test/" + parts(p).join("/"),
    child: (c) => ref(p + "/" + c),
    once: async () => snap(p, get(p)),
    set: async (v) => { if (hooks.refuse && hooks.refuse.test(p)) throw new Error("PERMISSION_DENIED"); put(p, v); },
    push() { return ref(p + "/" + pushKey(Date.now())); },
    async transaction(fn) {
      if (hooks.beforeTransaction) hooks.beforeTransaction(p);
      // Firebase may first call with no cached value, then the real one
      let out = fn(null);
      const cur = get(p);
      if (cur !== null) out = fn(JSON.parse(JSON.stringify(cur)));
      if (out === undefined) return { committed: false, snapshot: snap(p, cur) };
      put(p, out);
      return { committed: true, snapshot: snap(p, get(p)) };
    }
  });
  return { ref, data: () => root.v, get };
}

const BOT = "bot1";
const T0 = Date.UTC(2026, 10, 8, 5);
const VIDEO = (dur, channel, title, problem = 0) => ({ problem, dur, title, channel });

function setup(extra = {}) {
  const k = (n) => pushKey(Date.UTC(2023, 0, n));
  const keys = { a: k(1), b: k(2), c: k(3), d: k(4), e: k(5), f: k(6), g: k(7), sc: k(8) };
  const list = {
    [keys.a]: { type: 1, cid: "kpdead00001", name: "Radiohead - Karma Police" }, // gone: replaced
    [keys.b]: { type: 1, cid: "offtheme001", name: "Some Band - Off Theme", flagged: { date: 1, code: 10 } }, // someone's call: left alone
    [keys.c]: { type: 1, cid: "omt00000001", name: "Daft Punk - One More Time" },
    [keys.d]: { type: 1, cid: "omt00000002", name: "Daft Punk - One More Time" }, // later copy, 1 s longer: goes
    [keys.e]: { type: 1, cid: "lose0000001", name: "Lose Control" }, // saved by its title only
    [keys.f]: { type: 1, cid: "nomatch0001", name: "Nobody - Unfindable Song" }, // gone, no copy anywhere: flagged, kept
    [keys.g]: { type: 1, cid: "omt00000001", name: "Daft Punk - One More Time (copy)" }, // the same upload again: goes
    [keys.sc]: { type: 2, cid: "123456", name: "SC Artist - Old Song", flagged: { date: 1, code: 4 }, duration: 200 } // gone from SoundCloud: replaced
  };
  const videos = {
    offtheme001: VIDEO(0, "", "", 2),
    omt00000001: VIDEO(320, "Daft Punk - Topic", "One More Time"),
    omt00000002: VIDEO(321, "Daft Punk", "One More Time"),
    omt00000003: VIDEO(321, "Daft Punk - Topic", "One More Time"),
    lose0000001: VIDEO(157, "Young Franco - Topic", "Lose Control"),
    kpstudio001: VIDEO(262, "Radiohead - Topic", "Karma Police"),
    kpmixed0001: VIDEO(262, "Radiohead - Topic", "Karma Police (Mixed)"),
    oldsong0001: VIDEO(200, "SC Artist - Topic", "Old Song"),
    chromeo0001: VIDEO(281, "Chromeo - Topic", "100%"),
    bells000001: VIDEO(249, "Confidence Man - Topic", "Let Them Bells Ring"),
    blocked0001: VIDEO(200, "X - Topic", "Blocked", 3),
    ...(extra.videos || {})
  };
  const catalog = [
    { cid: "kpmixed0001", title: "Karma Police (Mixed)", artists: ["Radiohead"], album: "Some DJ Session (Mixed)", dur: 262 },
    { cid: "kpstudio001", title: "Karma Police", artists: ["Radiohead"], album: "OK Computer", dur: 262 },
    { cid: "oldsong0001", title: "Old Song", artists: ["SC Artist"], album: "Old", dur: 200 }
  ];
  const playlists = {
    PL2001aaaaaa: { title: "2001 | Indie Discotheque", tracks: [
      { cid: "omt00000001", title: "One More Time", artist: "Daft Punk", album: "Discovery", dur: 320 }, // already there
      { cid: "chromeo0001", title: "100%", artist: "Chromeo", album: "Fancy Footwork", dur: 281 }, // new
      { cid: "bells000001", title: "Let Them Bells Ring", artist: "Confidence Man", album: "fabric presents Confidence Man (Mixed)", dur: 249 }, // DJ-mixed
      { cid: "omt00000003", title: "One More Time", artist: "Daft Punk", album: "Discovery", dur: 321 } // another upload of a song it has
    ] },
    PL2002bbbbbb: { title: "2002 | Indie Discotheque", tracks: [
      { cid: "blocked0001", title: "Blocked", artist: "X", album: "Y", dur: 200 }, // can't play here
      { cid: "chromeo0001", title: "100%", artist: "Chromeo", album: "Fancy Footwork", dur: 281 },
      { cid: "gone0000001", title: "Gone", artist: "X", album: "Y", dur: 200 } // YouTube doesn't know it
    ] }
  };
  const db = fakeDb({ playlists: { [BOT]: { other: { name: "Other list", list: { x: { type: 1, cid: "zzz", name: "untouched" } } },
    ytm1: { name: "YOUTUBE MUSIC", list } } } }, extra.hooks);
  const searches = [];
  const calls = { videos: 0, asked: [] };
  const sync = ytmsync.createSync({
    db,
    botid: () => BOT,
    shallowKeys: async (p) => Object.keys(db.get(p) || {}),
    videos: async (ids) => {
      calls.videos++;
      calls.asked.push(ids);
      assert.ok(ids.length <= 50);
      if (extra.youtubeDown) throw new Error("quota exceeded");
      const out = {};
      ids.forEach((id) => { if (videos[id]) out[id] = videos[id]; });
      return out;
    },
    playlist: async (id) => {
      if (!playlists[id]) throw new Error("YouTube Music has no playlist " + id);
      return playlists[id];
    },
    search: async (q) => {
      searches.push(q);
      const words = q.toLowerCase();
      const all = ytmusic.parseSearch(fixture.answer(catalog.filter((r) => words.includes(r.title.toLowerCase().replace(/ \(.*$/, "")))));
      return { songs: ytmusic.songsOnly(all), any: all.length };
    },
    sources: extra.sources || [{ year: 2002, id: "PL2002bbbbbb" }, { year: 2001, id: "PL2001aaaaaa" }],
    now: () => T0,
    delayMs: 0,
    random: extra.random,
    log: () => {}
  });
  const tracks = () => db.get("playlists/" + BOT + "/ytm1/list") || {};
  return { db, sync, keys, tracks, searches, calls };
}

test("when YouTube can't answer, nothing changes", async () => {
  const { sync, tracks } = setup({ youtubeDown: true });
  const before = JSON.stringify(tracks());
  const s = await sync.run();
  assert.equal(s.failed, true);
  assert.match(ytmsync.summary(s), /stopped before changing anything: quota exceeded/);
  assert.equal(JSON.stringify(tracks()), before);
});

// ------------------------------------- the swap search's sources (lookup)

// ------------------------------- more free ways to find audio tracks

test("saving the shuffled list isn't sent back: one read a sync, then one write with nobody listening; what changes meanwhile is kept", async () => {
  for (const keepList of [true, false]) {
    const { db, keys } = setup();
    const LIST = "playlists/" + BOT + "/ytm1/list";
    const listening = new Set();
    let downloads = 0; // times the whole list is sent
    const writes = [];
    const realRef = db.ref;
    const tell = () => listening.forEach((fn) => realRef(LIST).once("value").then(fn));
    db.ref = (p) => Object.assign(realRef(p), p !== LIST ? {} : {
      on: (ev, fn) => { listening.add(fn); downloads++; tell(); return fn; },
      off: (ev, fn) => { listening.delete(fn); },
      once: async () => { if (!listening.size) downloads++; return realRef(p).once("value"); },
      transaction: () => assert.fail("a transaction sends the whole list back twice"),
      update: async (v) => {
        writes.push({ n: Object.keys(v).length, sentBack: listening.size > 0 });
        for (const k of Object.keys(v)) await realRef(p + "/" + k).set(v[k]);
        tell();
      }
    });
    let meanwhile = null;
    const made = ytmsync.createSync({ db, botid: () => BOT, shallowKeys: async (p) => Object.keys(db.get(p) || {}), keepList,
      videos: async (ids) => { if (meanwhile) await meanwhile(); return Object.fromEntries(ids.map((id) => [id, VIDEO(200, "X - Topic", id)])); },
      playlist: async () => ({ tracks: [] }), search: async () => ({ songs: [], any: 0 }), sources: [], delayMs: 0, now: () => T0, random: () => 0.3 });
    // finding the list at start (app.js's first look) downloads nothing
    await made.findList();
    assert.equal(downloads, 0, "finding the list doesn't read it");
    // while it works, the bot plays a track (it moves to the end) and flags another
    const played = pushKey(T0);
    meanwhile = async () => {
      meanwhile = null;
      const tr = db.get(LIST + "/" + keys.e);
      await realRef(LIST + "/" + keys.e).set(null);
      await realRef(LIST + "/" + played).set(tr);
      await realRef(LIST + "/" + keys.b).set({ ...db.get(LIST + "/" + keys.b), flagged: { date: 2, code: 11 } });
      tell();
    };
    const before = Object.values(db.get(LIST)).map((x) => x.cid).sort();
    const s = await made.run();
    assert.equal(s.failed, undefined, s.stopped);
    assert.equal(downloads, 1, "read once, and not again to save it");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].sentBack, false, "the shuffled list is written with nobody listening");
    const after = Object.values(db.get(LIST));
    assert.ok(after.every((x) => before.includes(x.cid)) && after.filter((x) => x.cid === "lose0000001").length === 1, "the track played meanwhile is there once");
    assert.equal(after.find((x) => x.cid === "offtheme001").flagged.code, 11, "the flag set meanwhile stays");
    // a catch-up that changes nothing keeps following the list: the next one reads nothing
    await made.run({ shuffle: false });
    const then = downloads;
    await made.run({ shuffle: false });
    assert.equal(downloads - then, keepList ? 0 : 1, keepList ? "followed since the last one" : "let go of after each sync");
  }
});
