// Away DJs (lib/away.js): who's asked "are you there?", when they catch the
// bus, and coming back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createAway, CHECK_MS } = require("../lib/away.js");

const MIN = 60000;

// A room with Ana on deck (playing), Ben on deck and Cy in the waitlist; a
// clock that starts at 0 and moves when told.
function setup(o = {}) {
  let t = 0;
  const said = [], notes = [], logs = [], timers = [], calls = [];
  const ana = { id: "ana", name: "Ana" }, ben = { id: "ben", name: "Ben" };
  const room = {
    table: [ana, ben, { id: "bot", name: "bot" }],
    queue: [{ id: "cy", name: "Cy" }],
    theDJ: { id: "ana", name: "Ana" },
    users: { ana: { username: "Ana", status: true }, ben: { username: "Ben", status: true }, cy: { username: "Cy", status: true }, bot: {} },
    botid: "bot",
    lastBlipped: {},
    serverNow: () => t + (o.skew || 0),
    talk: (m) => said.push(m),
    notify: (uid, m, opts) => notes.push({ uid, m, opts }),
    removeMe: (id) => { calls.push("removeMe " + id); room.queue = room.queue.filter((q) => q.id !== id); return true; },
    updateTable: () => calls.push("updateTable")
  };
  const away = createAway(room, {
    now: () => t, log: (...a) => logs.push(a.join(" ")),
    setTimeout: (fn, ms) => timers.push({ fn, ms }), ...o.deps
  });
  return { away, room, said, notes, logs, timers, calls, ana, ben, at: (ms) => { t = ms; } };
}

test("away: closed the browser: asked after 5 minutes, on the bus after 5 more", () => {
  const s = setup();
  s.room.users.ben = { username: "Ben", closed: 1 };
  s.at(4 * MIN);
  s.away.check();
  assert.equal(s.notes.length, 0, "not yet");
  s.at(5 * MIN);
  s.away.check();
  assert.equal(s.notes[0].uid, "ben");
  assert.match(s.notes[0].m, /^Are you there\? .*catch the bus in 5 minutes/);
  assert.deepEqual(s.notes[0].opts, { kind: "away", ttl: 360, tag: "away", topic: "away", name: "Ben" });
  assert.match(s.logs[0], /ben is away \(closed the browser\): asked/);

  s.at(9 * MIN);
  s.away.check();
  assert.equal(s.said.length, 0, "still time to answer");
  s.at(10 * MIN);
  s.away.check();
  assert.equal(s.ben.removeAfter, true);
  assert.deepEqual(s.calls, ["updateTable"]);
  assert.equal(s.said[0], ":bus: Ben left, so they're catching the bus after their next song.");
  s.away.check();
  assert.equal(s.said.length, 1, "bused once");
});

test("away: the DJ playing catches the bus after this song", () => {
  const s = setup({ deps: { closedMs: 0, answerMs: 0 } });
  s.room.users.ana = { username: "Ana", closed: 1 };
  s.at(1);
  s.away.check();
  s.away.check();
  assert.equal(s.ana.removeAfter, true);
  assert.equal(s.room.theDJ.removeAfter, true);
  assert.match(s.said[0], /after this song\.$/);
  assert.equal(s.notes[0].m.includes("1 minute "), true, "never less than a minute said");
});

test("away: only the connection dropped: hours, counted from when the database saw it go", () => {
  const s = setup();
  s.room.users.ben = { username: "Ben", offlineAt: 0 };
  s.at(3 * 3600000 - 1);
  s.away.check();
  assert.equal(s.notes.length, 0);
  s.at(3 * 3600000);
  s.away.check();
  assert.match(s.logs[0], /ben is away \(offline\): asked/);
});

test("away: with no offlineAt, from the last time the bot saw them online (or started)", () => {
  const s = setup({ deps: { closedMs: 10 * MIN } });
  s.room.users.ben = { username: "Ben", closed: 1 };
  s.room.lastBlipped.ben = 8 * MIN;
  s.at(17 * MIN);
  s.away.check();
  assert.equal(s.notes.length, 0, "seen 9 minutes ago");
  s.at(18 * MIN);
  s.away.check();
  assert.equal(s.notes.length, 1);
});

test("away: back online takes them off the bus this put them on, not one they caught themselves", () => {
  const s = setup({ deps: { closedMs: 0, answerMs: 0 } });
  s.room.users.ben = { username: "Ben", closed: 1 };
  s.at(1);
  s.away.check();
  s.away.check();
  assert.equal(s.ben.removeAfter, true);
  s.room.users.ben = { username: "Ben", status: true };
  s.away.check();
  assert.equal(s.ben.removeAfter, false);
  assert.equal(s.said.pop(), "Welcome back, Ben! You're staying on the decks.");
  assert.deepEqual(s.away.djs(), {});

  s.room.users.ben = { username: "Ben", closed: 1 };
  s.ben.removeAfter = true; // !bus of their own
  s.away.check();
  s.away.check();
  assert.equal(s.said.length, 1, "already leaving: nothing said");
  assert.deepEqual(s.away.djs(), {}, "not bused by this: forgotten");
  s.room.users.ben = { username: "Ben", status: true };
  s.away.check();
  assert.equal(s.ben.removeAfter, true, "their own bus stays");
});

test("away: in the waitlist, they just step out of line; stepping down forgets them", () => {
  const s = setup({ deps: { closedMs: 0, answerMs: 0 } });
  s.room.users.cy = { username: "Cy", closed: 1 };
  s.room.users.ben = { username: "Ben", closed: 1 };
  s.at(1);
  s.away.check();
  assert.deepEqual(Object.keys(s.away.djs()).sort(), ["ben", "cy"]);
  s.room.table = s.room.table.filter((p) => p.id !== "ben");
  s.away.check();
  assert.deepEqual(s.calls, ["removeMe cy"]);
  assert.equal(s.said[0], ":bus: Cy left, so they're off the waitlist.");
  assert.deepEqual(s.away.djs(), {});
});

test("away: checks every 30 seconds, and a check that throws is logged and the loop goes on", () => {
  const s = setup();
  s.away.start();
  assert.equal(s.timers[0].ms, CHECK_MS);
  s.room.table = null;
  s.timers[0].fn();
  assert.match(s.logs[0], /^away check failed:/);
  assert.equal(s.timers.length, 2, "scheduled again");
});
