// A push held for someone shown as looking (lib/push-later.js): the site
// reports a hidden tab as away a minute late, so the mention isn't dropped.
//   cd test && node --test push-later.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createPushLater, GRACE_MS, LAG_MS } = require("../lib/push-later.js");

function setup(idleAfter) {
  let now = 1_000_000;
  const users = { u1: { status: true, idle: { isIdle: false, since: now - 500000 } } };
  const sent = [];
  const timers = [];
  const later = createPushLater({
    users: () => users,
    send: (uid, msg, opts) => { sent.push({ uid, msg, opts }); return Promise.resolve(1); },
    now: () => now,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return null; }
  });
  return { later, users, sent, timers, at: () => now, tick: (ms) => { now += ms; }, idleAfter };
}

test("held, then sent: they'd stopped looking before the mention (away arrived a minute late)", async () => {
  const s = setup();
  assert.equal(await s.later.hold("u1", { title: "hi" }, { tag: "x" }), 0, "nothing sent at once");
  assert.equal(s.timers[0].ms, GRACE_MS);
  // hid the tab 20 s before the mention: the site reports away 60 s after hiding
  s.users.u1.idle = { isIdle: true, since: s.at() - 20000 + 60000 };
  s.tick(GRACE_MS);
  s.timers[0].fn();
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].opts.later, false, "sent as a later push: never held twice");
  assert.equal(s.sent[0].opts.tag, "x");
});

test("not sent: still looking, or they left well after the mention, or already sent once", async () => {
  const s = setup();
  await s.later.hold("u1", {}, {});
  s.tick(GRACE_MS);
  s.timers[0].fn();
  assert.equal(s.sent.length, 0, "still looking");
  const at = s.at();
  await s.later.hold("u1", {}, {});
  s.users.u1.idle = { isIdle: true, since: at + LAG_MS + 10000 }; // hid 10 s after the mention: they saw it
  s.timers[1].fn();
  assert.equal(s.sent.length, 0, "left after seeing it");
  assert.equal(await s.later.hold("u1", {}, { later: false }), 0);
  assert.equal(s.timers.length, 2, "a later push isn't held again");
});
