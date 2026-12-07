// What the bot says (lib/say.js) and its housekeeping (lib/prune.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createSay, NOTICE_MAX } = require("../lib/say.js");
const { createPrune, CHAT_KEEP, REPORT_BATCH } = require("../lib/prune.js");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const denied = () => Object.assign(new Error("PERMISSION_DENIED"), { code: "PERMISSION_DENIED" });

// A database that records writes; o.refuse(path, value) can refuse one.
function fakeDb(o = {}) {
  const writes = [];
  let keys = 0;
  const ref = (path = "") => ({
    key: path.split("/").pop(),
    push(val, done) {
      const r = ref(path + "/k" + ++keys);
      if (val !== undefined) { writes.push(["push", path, val]); setImmediate(() => done && done()); }
      r.child = (c) => ({ set: (v) => writes.push(["set", r.key + "/" + c, v]) });
      return r;
    },
    update(v) {
      writes.push(["update", path, v]);
      return o.refuse && o.refuse(path, v) ? Promise.reject(o.refuse(path, v)) : Promise.resolve();
    },
    set(v) {
      writes.push(["set", path, v]);
      return o.refuse && o.refuse(path, v) ? Promise.reject(o.refuse(path, v)) : Promise.resolve();
    }
  });
  return { db: () => ({ ref }), writes };
}

function setup(o = {}) {
  const d = fakeDb(o);
  const pushes = [], logs = [];
  const say = createSay({
    db: d.db, timestamp: "TS",
    users: () => ({ bot: { username: "jarvis" }, ana: { username: "Ana" } }),
    botid: () => "bot", serverNow: () => 1000,
    push: () => ({ toUser: (uid, msg, opts) => pushes.push({ uid, msg, opts }), text: (t) => t }),
    fitChat: (t) => String(t).slice(0, 50),
    log: (...a) => logs.push(a.join(" "))
  });
  return { say, writes: d.writes, pushes, logs };
}

test("say: a chat message and its feed entry in one write, cut to fit, with its card and GRAB button", async () => {
  const s = setup();
  await s.say.talk("A new trading card has been printed!", "card1", { grab: "card1" });
  const [kind, , updates] = s.writes[0];
  assert.equal(kind, "update");
  const [msgPath, feedPath] = Object.keys(updates);
  assert.match(msgPath, /^chatData\//);
  const msg = updates[msgPath];
  assert.deepEqual([msg.txt, msg.name, msg.id, msg.time, msg.card, msg.grab], ["A new trading card has been printed!", "jarvis", "bot", "TS", "card1", "card1"]);
  assert.equal("chatFeed/" + msg.feedID, feedPath);
  assert.deepEqual(updates[feedPath], { chatID: msgPath.split("/")[1] });

  await s.say.talk("x".repeat(80));
  assert.equal(Object.values(s.writes[1][2])[0].txt.length, 50);
});

test("say: rules without GRAB buttons: says the plain line, and logs it once", async () => {
  const s = setup({ refuse: (path, v) => Object.values(v || {}).some((m) => m && m.grab) && denied() });
  await s.say.talk("printed!", null, { grab: "c1", plain: "printed! Type !grab" });
  await s.say.talk("again!", null, { grab: "c2", plain: "again! Type !grab" });
  const said = s.writes.filter((w) => w[0] === "update").map((w) => Object.values(w[2])[0].txt);
  assert.deepEqual(said, ["printed!", "printed! Type !grab", "again!", "again! Type !grab"]);
  assert.equal(s.logs.filter((l) => /GRAB buttons/.test(l)).length, 1);
});

test("say: rules without the one write: the older three steps", async () => {
  const s = setup({ refuse: (path) => path === "" && denied() });
  await s.say.talk("hi");
  await tick(); await tick();
  assert.deepEqual(s.writes.slice(1).map((w) => w[0] + " " + w[1]), ["push chatData", "push chatFeed", "set k3/feedID"], "the message is told its feed entry");
});

test("say: other trouble saying something is logged", async () => {
  const s = setup({ refuse: () => new Error("offline") });
  await s.say.talk("hi");
  assert.deepEqual(s.logs, ["couldn't say \"hi\": offline"]);
});

test("say: a notice for one person, and a push; never to the bot itself", async () => {
  const s = setup();
  await s.say.notify("ana", "  Too late,\n that card's gone. " + "x".repeat(400), { card: "c1", kind: "grab-missed", ttl: 60, topic: "t" });
  const [, path, notice] = s.writes[0];
  assert.match(path, /^notices\/ana\//);
  assert.equal(notice.txt.length, NOTICE_MAX);
  assert.match(notice.txt, /^Too late, that card's gone\. x/);
  assert.deepEqual([notice.kind, notice.card, notice.expires, notice.time], ["grab-missed", "c1", 61000, "TS"]);
  const p = s.pushes[0];
  assert.deepEqual([p.uid, p.msg.title, p.msg.url, p.msg.silent, p.opts.ttl, p.opts.topic], ["ana", "jarvis", "./#cards", false, 60, "t"]);

  await s.say.notify("ana", "Track fixed", { kind: "swap" });
  assert.equal(s.pushes[1].msg.silent, true, "playlist upkeep: no sound");
  assert.equal(s.pushes[1].opts.ttl, 3600);
  await s.say.notify("bot", "hi");
  await s.say.notify(null, "hi");
  assert.equal(s.pushes.length, 2);
});

test("say: rules without notices/: an @name line in chat instead, logged once", async () => {
  const s = setup({ refuse: (path) => /^notices\//.test(path) && denied() });
  await s.say.notify("ana", "Are you there?");
  await s.say.notify("zed", "Are you there?", { name: "Zed" });
  const said = s.writes.filter((w) => w[0] === "update").map((w) => Object.values(w[2])[0].txt);
  assert.deepEqual(said, ["@Ana Are you there?", "@Zed Are you there?"]);
  assert.equal(s.logs.filter((l) => /^notices:/.test(l)).length, 1);
});

// A database for the housekeeping: lists of {key: {time|at}} under a path.
function pruneDb(data, o = {}) {
  const updates = [];
  const query = (path, field, cutoff, limit) => ({
    once: () => {
      if (o.refuse) return Promise.reject(o.refuse);
      const rows = Object.entries(data[path] || {}).filter(([, v]) => v[field] <= cutoff).slice(0, limit || Infinity);
      return Promise.resolve({ forEach: (fn) => rows.forEach(([key]) => fn({ key })) });
    }
  });
  const ref = (path = "") => ({
    child: (c) => ref(path + "/" + c),
    orderByChild: (field) => ({
      endAt: (cutoff) => Object.assign(query(path, field, cutoff), {
        limitToFirst: (n) => query(path, field, cutoff, n)
      })
    }),
    update: (u) => {
      updates.push([path, u]);
      Object.keys(u).forEach((k) => {
        const full = (path ? path + "/" : "") + k;
        const at = full.lastIndexOf("/");
        if (data[full.slice(0, at)]) delete data[full.slice(0, at)][full.slice(at + 1)];
      });
      return Promise.resolve();
    }
  });
  return { db: () => ({ ref }), updates };
}

const DAY = 86400000;

test("prune: notices over a day old go, everyone's in one write", async () => {
  const data = { "notices/ana": { a: { time: 0 }, b: { time: 2 * DAY } }, "notices/ben": { c: { time: DAY } } };
  const d = pruneDb(data);
  const p = createPrune({ db: d.db, serverNow: () => 2 * DAY, shallowKeys: async () => ["ana", "ben"] });
  await p.notices();
  assert.deepEqual(d.updates, [["notices", { "ana/a": null, "ben/c": null }]]);
});

test("prune: visitors' reports over two weeks old go, a batch at a time", async () => {
  const old = {};
  for (let i = 0; i < REPORT_BATCH + 3; i++) old["e" + i] = { at: i };
  const data = { clientErrors: old, clientVitals: { v1: { at: 20 * DAY } } };
  const d = pruneDb(data);
  const p = createPrune({ db: d.db, serverNow: () => 15 * DAY });
  await p.reports();
  assert.deepEqual(d.updates.map(([path, u]) => path + " " + Object.keys(u).length), ["clientErrors 500", "clientErrors 3"]);
  assert.deepEqual(Object.keys(data.clientVitals), ["v1"]);
});

test("prune: a refused read is quiet; other trouble is logged", async () => {
  const logs = [];
  const quiet = createPrune({ db: pruneDb({}, { refuse: denied() }).db, serverNow: () => 0, log: (m) => logs.push(m) });
  await quiet.reports();
  assert.deepEqual(logs, []);
  const loud = createPrune({ db: pruneDb({}, { refuse: new Error("offline") }).db, serverNow: () => 0, log: (m) => logs.push(m) });
  await loud.reports();
  assert.deepEqual(logs, ["clientErrors prune error:", "clientVitals prune error:"]);
});

test("prune: the chat keeps its latest 20 messages; a copy standing by leaves it alone", async () => {
  const entries = Array.from({ length: CHAT_KEEP + 2 }, (_, i) => ({ key: "f" + i, chatID: i ? "m" + i : "" }));
  const d = pruneDb({});
  let standingBy = true;
  const p = createPrune({ db: d.db, feedEntries: () => entries, standingBy: () => standingBy });
  await p.chat();
  assert.deepEqual(d.updates, []);
  standingBy = false;
  await p.chat();
  assert.deepEqual(d.updates, [["", { "chatFeed/f0": null, "chatFeed/f1": null, "chatData/m1": null }]]);
});

test("prune: started on its timers", () => {
  const set = [];
  const p = createPrune({ db: () => ({}) });
  p.start({ setInterval: (fn, ms) => set.push(["every", ms]), setTimeout: (fn, ms) => set.push(["once", ms]) });
  assert.deepEqual(set, [["every", 21600000], ["every", 21600000], ["once", 10000], ["every", 300000]]);
});
