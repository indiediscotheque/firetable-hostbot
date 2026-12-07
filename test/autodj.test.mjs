// The autopilot DJ (lib/autodj.js): when the bot sits down, catches the bus,
// stays on, and how an override ends.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createAutoDJ, enabledBy, CROWD, EMPTY_CRATE_WAIT } = require("../lib/autodj.js");

const tick = () => new Promise((resolve) => setImmediate(resolve));

// A room with the bot signed in, an empty table and waitlist, and a database
// that keeps what's written to autodj/.
function setup(o = {}) {
  const said = [];
  const calls = [];
  const timers = [];
  const saved = { autodj: o.saved === undefined ? null : o.saved };
  const room = {
    table: o.table || [],
    queue: o.queue || [],
    theDJ: o.theDJ || null,
    users: { bot: { username: "jarvis" } },
    botid: "bot",
    started: true,
    playDex: 5,
    talk: (t) => said.push(t),
    addCheck: (id) => room.queue.some((q) => q.id === id),
    startSong: (noPrev) => calls.push("startSong " + noPrev),
    updateTable: () => calls.push("updateTable"),
    updateWaitlist: () => calls.push("updateWaitlist"),
    updateLimit: () => calls.push("updateLimit")
  };
  const db = () => ({
    ref: (path) => ({
      set: (v) => { saved[path] = v; return o.saveFails ? Promise.reject(new Error("denied")) : Promise.resolve(); },
      once: () => o.loadFails ? Promise.reject(new Error("offline")) : Promise.resolve({ val: () => saved[path] })
    })
  });
  const logs = [];
  const a = createAutoDJ(room, { db, enabled: o.enabled, log: (m) => logs.push(m), setTimeout: (fn, ms) => timers.push({ fn, ms }) });
  return { a, room, said, calls, saved, logs, timers };
}

const dj = (id) => ({ id, name: id });

test("autodj: AUTODJ turns it off only with false, 0, off or no", () => {
  for (const v of ["false", "0", "off", "NO", " false "]) assert.equal(enabledBy(v), false, v);
  for (const v of [undefined, "", "true", "1", "yes"]) assert.equal(enabledBy(v), true, String(v));
});

test("autodj: does nothing until its saved mode has loaded", async () => {
  const s = setup();
  s.a.run();
  assert.equal(s.room.table.length, 0);
  await s.a.load();
  await tick();
  assert.deepEqual(s.room.table.map((t) => t.id), ["bot"], "loaded: the empty decks get the bot");
  assert.equal(s.room.playDex, 0);
  assert.deepEqual(s.calls, ["startSong true"]);
  assert.match(s.said[0], /No one's on the decks/);
});

test("autodj: a saved override comes back after a restart, and a load that fails still starts it", async () => {
  const s = setup({ saved: { mode: "down", autoBus: true } });
  await s.a.load();
  assert.equal(s.a.mode, "down");
  assert.equal(s.a.autoBus, true);
  await tick();
  assert.equal(s.room.table.length, 0, "staying off: the bot doesn't sit down");
  assert.equal(s.a.autoBus, false, "not seated, so its bus is forgotten");

  const f = setup({ loadFails: true });
  await f.a.load();
  assert.equal(f.a.loaded, true);
  assert.match(f.logs[0], /autodj load failed: offline/);
});

test("autodj: off, it never sits down and says so", async () => {
  const s = setup({ enabled: false });
  await s.a.load();
  await tick();
  assert.equal(s.room.table.length, 0);
  assert.equal(s.a.fillEmptyTable(), false);
  assert.equal(s.a.status(), "Autopilot is off.");
});

test("autodj: three people on deck send it home after its song, and it stays if one leaves first", async () => {
  const bot = dj("bot");
  const s = setup({ table: [bot, dj("a"), dj("b"), dj("c")], theDJ: bot });
  s.a.loaded = true;
  s.a.run();
  assert.equal(bot.removeAfter, true);
  assert.equal(s.room.theDJ.removeAfter, true, "it's playing: it leaves after this song");
  assert.equal(s.a.autoBus, true);
  assert.deepEqual(s.saved.autodj, { mode: "auto", autoBus: true });
  assert.equal(s.said.pop(), CROWD + " DJs on deck! I'll catch the bus after this song.");

  s.a.run();
  assert.equal(s.said.length, 0, "already leaving: said once");

  s.room.table.pop();
  s.a.run();
  assert.equal(bot.removeAfter, false);
  assert.equal(s.a.autoBus, false);
  assert.equal(s.said.pop(), "Down to 2 DJs, so I'll stay on after all.");
});

test("autodj: in the waitlist when the crowd arrives, it just steps out of line", async () => {
  const s = setup({ table: [dj("a"), dj("b"), dj("c")], queue: [dj("x"), dj("bot")] });
  s.a.loaded = true;
  s.a.run();
  assert.deepEqual(s.room.queue.map((q) => q.id), ["x"]);
  assert.deepEqual(s.calls, ["updateWaitlist", "updateLimit"]);
});

test("autodj: an override lasts until the decks empty or the crowd arrives", async () => {
  const s = setup({ table: [dj("a")] });
  s.a.loaded = true;
  s.a.override("up");
  assert.equal(s.a.mode, "up");
  assert.match(s.a.status(), /staying on the decks/);
  s.a.run();
  assert.equal(s.a.mode, "up", "one DJ, as when it was set: still overridden");

  s.room.table.push(dj("b"), dj("c"));
  s.a.run();
  assert.equal(s.a.mode, "auto", "the count reached 3: the autopilot takes over");

  s.a.override("down");
  assert.match(s.a.status(), /staying off the decks/);
  s.room.table.length = 0;
  assert.equal(s.a.fillEmptyTable(), true, "the decks emptied: back on auto, and the bot sits down");
  assert.equal(s.a.mode, "auto");
  assert.deepEqual(s.room.table.map((t) => t.id), ["bot"]);
});

test("autodj: an empty crate keeps it off the decks for a while, then it checks again", async () => {
  const s = setup();
  s.a.loaded = true;
  s.a.crateEmpty();
  assert.match(s.said.pop(), /My DJ playlist is empty/);
  assert.equal(s.timers[0].ms, EMPTY_CRATE_WAIT + 1000);
  assert.equal(s.a.fillEmptyTable(), false, "waiting: it doesn't sit down");
  s.a.emptyUntil = 0;
  s.timers[0].fn();
  await tick();
  assert.deepEqual(s.room.table.map((t) => t.id), ["bot"]);
});

test("autodj: checks after a change run once a tick, and a failed save is logged", async () => {
  const s = setup({ saveFails: true });
  s.a.loaded = true;
  s.a.check();
  s.a.check();
  await tick();
  assert.deepEqual(s.calls, ["startSong true"], "two checks in one tick: one run");
  s.a.override("up");
  await tick();
  assert.ok(s.logs.includes("autodj save failed: denied"));
});

test("autodj: the bot's name and seat, and people counted without it", () => {
  const s = setup({ table: [dj("a"), null, dj("bot")] });
  assert.equal(s.a.botName(), "jarvis");
  assert.equal(s.a.botSeat().id, "bot");
  assert.equal(s.a.humans(), 1);
  s.room.users = {};
  assert.equal(s.a.botName(), "bot");
});
