// lib/moderation.js (the word filter, restrictions, the mod log) and
// lib/decks.js (locked decks, !move, the track length limit).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { fakeDb } from "./fake-db.mjs";
const require = createRequire(import.meta.url);
const { createModeration, parseWords, findWord, duration } = require("../lib/moderation.js");
const { createDecks, parseMove, clock } = require("../lib/decks.js");

const NOW = 1_800_000_000_000;

test("word filter: whole words, word*, look-alikes, accents and stretched letters", () => {
  const words = parseWords("badword\nworse*\n# a note\n, x ,\nTwo Words\nBADWORD");
  assert.deepEqual(words.map((w) => w.word + (w.prefix ? "*" : "")), ["badword", "worse*", "two words"]);
  assert.equal(findWord(words, "what a BADWORD!"), "badword");
  assert.equal(findWord(words, "b4dw0rd"), "badword");
  assert.equal(findWord(words, "baaaadword"), null, "three a's become two, not one");
  assert.equal(findWord(words, "badwooooord"), null);
  assert.equal(findWord(words, "bádword"), "badword");
  assert.equal(findWord(words, "badwords"), null, "a whole word unless it ends in *");
  assert.equal(findWord(words, "the worsest"), "worse*");
  assert.equal(findWord(words, "it's two  words."), "two words");
  assert.equal(findWord(words, "notbadword"), null);
  assert.equal(findWord(words, "all fine"), null);
  assert.equal(findWord([], "badword"), null);
  assert.deepEqual(parseWords(null), []);
});

test("durations and clocks", () => {
  assert.equal(duration(30000), "1 minute");
  assert.equal(duration(15 * 60000), "15 minutes");
  assert.equal(duration(3600000), "1 hour");
  assert.equal(duration(3 * 86400000), "3 days");
  assert.equal(clock(245), "4:05");
  assert.equal(clock(3729), "1:02:09");
});

function moderation(data, users) {
  const db = fakeDb(data);
  const notices = [];
  const m = createModeration({
    db: () => db, users: () => users, botid: () => "bot", serverNow: () => NOW,
    notify: (uid, txt) => { notices.push([uid, txt]); return Promise.resolve(); }, log: () => {}
  });
  return { db, notices, m };
}

test("restrictions: muted members can hop on and off, new accounts only off", async () => {
  const users = { mute: { joined: NOW - 86400000 }, newbie: { joined: NOW - 60000 }, nodate: {}, mod: { mod: true, joined: NOW }, ok: { joined: NOW - 86400000 }, old: { joined: NOW - 86400000 } };
  const { m, notices } = moderation({
    roomSettings: { newAccountMinutes: 10 },
    muted: { mute: { until: NOW + 600000, by: "mod", at: NOW - 1000 }, old: { until: NOW - 5000, by: "mod", at: NOW - 900000 } }
  }, users);
  m.start();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(m.restriction("mute"), { kind: "muted", left: 600000 });
  assert.equal(m.restriction("newbie").kind, "new");
  assert.equal(m.restriction("nodate").kind, "new", "no join date counts as new");
  assert.equal(m.restriction("mod"), null);
  assert.equal(m.restriction("ok"), null);
  assert.equal(m.restriction("old"), null, "an expired mute");
  assert.deepEqual(notices.map((n) => n[0]), ["mute"], "a fresh mute is told; one set long ago isn't");
  assert.match(notices[0][1], /muted you for 10 minutes/);
  assert.equal(m.mayRun("addme", { id: "mute" }), true);
  assert.equal(m.mayRun("theme", { id: "mute" }), false);
  assert.equal(m.mayRun("removeme", { id: "newbie" }), true);
  assert.equal(m.mayRun("addme", { id: "newbie" }), false);
  assert.match(notices.at(-1)[1], /New accounts can hop on the decks .* about 9 minutes/);
  assert.equal(m.mayRun("theme", { id: "ok" }), true);
});

test("word filter hides a member's message, tells them, logs it; mods aren't filtered", async () => {
  const { m, db, notices } = moderation({ modSettings: { words: "badword" }, chatFeed: { f1: { chatID: "c1" }, f2: { chatID: "c2" } } },
    { eve: {}, mod: { mod: true } });
  m.start();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(m.filter("c1", "f1", { id: "eve", txt: "a badword here" }, "eve"), true);
  assert.equal(m.filter("c2", "f2", { id: "mod", txt: "a badword here" }, "mod"), false);
  assert.equal(m.filter("c3", "f3", { id: "eve", txt: "lovely" }, "eve"), false);
  await new Promise((r) => setTimeout(r, 10));
  const st = db.get("");
  assert.equal(st.chatFeed.f1.hidden, true);
  assert.equal(st.chatFeed.f2.hidden, undefined);
  assert.deepEqual(notices.map((n) => n[0]), ["eve"]);
  const log = Object.values(st.modLog);
  assert.equal(log.length, 1);
  assert.equal(log[0].act, "filter");
  assert.equal(log[0].who, "eve");
  assert.equal(log[0].detail, "badword");
});

test("word filter reads an edited message again", async () => {
  const { m, db, notices } = moderation({
    modSettings: { words: "badword" },
    chatFeed: { f1: { chatID: "c1" }, f2: { chatID: "c2" }, f3: { chatID: "c3" } },
    chatData: { c1: { id: "eve", txt: "fine" }, c2: { id: "eve", txt: "fine too" }, c3: { id: "mod", txt: "ok" } }
  }, { eve: { username: "Eve" }, mod: { mod: true } });
  m.start();
  await new Promise((r) => setTimeout(r, 10));
  await db.ref().update({ "chatData/c1/txt": "now a badword", "chatData/c1/edited": NOW, "chatFeed/f1/edited": NOW });
  await db.ref().update({ "chatData/c2/txt": "still lovely", "chatData/c2/edited": NOW, "chatFeed/f2/edited": NOW });
  await db.ref().update({ "chatData/c3/txt": "a badword from a mod", "chatData/c3/edited": NOW, "chatFeed/f3/edited": NOW });
  await new Promise((r) => setTimeout(r, 10));
  const st = db.get("");
  assert.equal(st.chatFeed.f1.hidden, true, "a word edited in is hidden");
  assert.equal(st.chatFeed.f2.hidden, undefined);
  assert.equal(st.chatFeed.f3.hidden, undefined, "mods aren't filtered");
  assert.deepEqual(notices.map((n) => n[0]), ["eve"]);
  assert.equal(Object.values(st.modLog)[0].name, "Eve");
});

test("prune clears expired mutes and old log entries", async () => {
  const { m, db } = moderation({
    muted: { a: { until: NOW - 120000, by: "m", at: 1 }, b: { until: NOW + 60000, by: "m", at: 1 } },
    modLog: { old: { act: "mute", by: "m", at: NOW - 100 * 86400000 }, recent: { act: "mute", by: "m", at: NOW - 86400000 } }
  }, {});
  m.start();
  await new Promise((r) => setTimeout(r, 10));
  await m.prune();
  const st = db.get("");
  assert.deepEqual(Object.keys(st.muted), ["b"]);
  assert.deepEqual(Object.keys(st.modLog), ["recent"]);
});

test("!move: who and where", () => {
  assert.deepEqual(parseMove("eve 2", 5), { name: "eve", to: 1 });
  assert.deepEqual(parseMove("@Some Name top", 5), { name: "Some Name", to: 0 });
  assert.deepEqual(parseMove("eve last", 5), { name: "eve", to: 4 });
  assert.deepEqual(parseMove("eve 99", 3), { name: "eve", to: 2 });
  assert.equal(parseMove("eve", 3), null);
  assert.equal(parseMove("", 3), null);
});

function decksRoom(settings, extra) {
  const talked = [], notices = [], logged = [], calls = [];
  const room = Object.assign({
    talk: (t) => talked.push(t), notify: (uid, t) => notices.push([uid, t]), users: { eve: {}, res: { resident: true }, mod: { mod: true } },
    queue: [{ id: "a", name: "a" }, { id: "b", name: "b" }, { id: "c", name: "c" }], theDJ: { id: "eve", name: "eve", plays: 1 },
    uidLookup: (n) => n, updateWaitlist: () => calls.push("waitlist")
  }, extra);
  const db = fakeDb({ roomSettings: settings });
  const mod = { settings: () => settings, log: (e) => logged.push(e), isStaff: (uid) => uid === "mod" || uid === "bot" };
  const decks = createDecks(room, {
    db: () => db, moderation: () => mod, moveToBottom: async (ref, key) => calls.push("bottom:" + key),
    retrySameDJ: () => calls.push("retry"), nextSong: () => calls.push("next"), endOfSet: (dj, t) => t
  });
  return { room, decks, talked, notices, logged, calls, db };
}

test("locked decks: only mods and resident DJs hop on", async () => {
  const open = decksRoom({});
  assert.equal(open.decks.canJoin("eve"), true);
  const locked = decksRoom({ decksLocked: true });
  assert.equal(locked.decks.canJoin("eve"), false);
  assert.equal(locked.decks.canJoin("res"), true);
  assert.equal(locked.decks.canJoin("mod"), true);
  const t = decksRoom({});
  t.decks.setLock(true, { chatData: { id: "mod" } });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(t.db.get("").roomSettings.decksLocked, true);
  assert.match(t.talked[0], /decks are locked/);
  assert.deepEqual(t.logged, [{ act: "lock", by: "mod" }]);
});

test("!move puts someone at a place in the waitlist and logs it", () => {
  const t = decksRoom({});
  t.decks.move({ args: "c 1", namebo: "mod", chatData: { id: "mod" } });
  assert.deepEqual(t.room.queue.map((s) => s.id), ["c", "a", "b"]);
  assert.match(t.talked[0], /Moved c to the front of the waitlist/);
  assert.equal(t.logged[0].detail, "place 3 to 1");
  t.decks.move({ args: "zed 1", namebo: "mod", chatData: { id: "mod" } });
  assert.match(t.talked[1], /isn't in the waitlist/);
});

test("track length limit: long tracks are passed over, five in a row pass the decks", async () => {
  const t = decksRoom({ maxSongMinutes: 10 });
  assert.equal(t.decks.overLimit({}, "k0", {}, { duration: 600, artist: "A", title: "B" }), false, "exactly the limit plays");
  assert.equal(decksRoom({}).decks.overLimit({}, "k0", {}, { duration: 6000 }), false, "no limit");
  for (let i = 1; i <= 4; i++) assert.equal(t.decks.overLimit({}, "k" + i, {}, { duration: 900, artist: "A", title: "B" }), true);
  assert.equal(t.notices.length, 1, "told once a turn");
  assert.match(t.notices[0][1], /"A - B" is 15:00 long and the room's limit is 10 minutes/);
  assert.deepEqual(t.calls.filter((c) => c === "retry").length, 4);
  t.decks.overLimit({}, "k5", {}, { duration: 900 });
  assert.equal(t.calls.at(-1), "next");
  assert.equal(t.room.theDJ.plays, 0, "the turn played nothing");
  assert.match(t.notices.at(-1)[1], /all longer than the room's 10-minute limit/);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(t.calls.filter((c) => c.startsWith("bottom:")).length, 5);
});

test("!maxlength sets, clears and says the limit", async () => {
  const t = decksRoom({});
  t.decks.maxLength({ args: "", namebo: "mod", chatData: { id: "mod" } });
  assert.match(t.talked[0], /no limit/);
  t.decks.maxLength({ args: "12 min", namebo: "mod", chatData: { id: "mod" } });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(t.db.get("").roomSettings.maxSongMinutes, 12);
  assert.deepEqual(t.logged[0], { act: "maxlength", by: "mod", detail: "12 minutes" });
  t.decks.maxLength({ args: "500", namebo: "mod", chatData: { id: "mod" } });
  assert.match(t.talked.at(-1), /up to 180/);
});
