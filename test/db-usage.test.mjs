// Database usage (tools/db-usage.js): the daily check of Firebase's free plan.
// Google's two services (the token and Cloud Monitoring) are stood in for by
// a fetch that answers as they do.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const usage = require("../tools/db-usage.js");

const GB = 1024 ** 3, MB = 1024 ** 2, DAY = 86400000;
const NOW = Date.UTC(2026, 11, 14, 20, 0, 0); // December 14, noon Pacific
const MIDNIGHT = Date.UTC(2026, 11, 14);
const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const KEY = {
  client_email: "usage@room-demo.iam.gserviceaccount.com", project_id: "room-demo",
  private_key: pair.privateKey.export({ type: "pkcs8", format: "pem" })
};

const point = (end, value) => ({ interval: { startTime: new Date(end - DAY).toISOString(), endTime: new Date(end).toISOString() }, value });
const int = (n) => ({ int64Value: String(n) });
/** Day-aligned points as Cloud Monitoring returns them (newest first), one per whole day before today. */
const days = (values) => values.map((v, i) => point(MIDNIGHT - (values.length - 1 - i) * DAY, int(v))).reverse();

/** A fetch that answers as Google does, from a table of metric → series. */
function google(metrics, seen = []) {
  return async (url, opts) => {
    url = new URL(url);
    if (url.hostname === "oauth2.googleapis.com") {
      const jwt = new URLSearchParams(opts.body).get("assertion");
      seen.push({ jwt });
      return Response.json({ access_token: "tok", expires_in: 3600 });
    }
    assert.equal(url.hostname, "monitoring.googleapis.com");
    assert.equal(opts.headers.Authorization, "Bearer tok");
    const filter = url.searchParams.get("filter");
    const name = /metric\.type="firebasedatabase\.googleapis\.com\/([^"]+)"/.exec(filter)[1];
    seen.push({ name, filter, period: url.searchParams.get("aggregation.alignmentPeriod"), path: url.pathname });
    const answer = metrics[name];
    if (answer instanceof Error) return Response.json({ error: { message: answer.message } }, { status: 403 });
    const hourly = url.searchParams.get("aggregation.alignmentPeriod") === "3600s";
    const list = typeof answer === "function" ? answer(hourly) : answer;
    return Response.json({ timeSeries: (list || []).map((s) => (Array.isArray(s) ? { points: s } : s)) });
  };
}

const QUIET = {
  "network/monthly_sent": [[point(NOW - 3600000, int(2 * GB))]],
  "network/monthly_sent_limit": [[point(NOW - 3600000, int(10 * GB))]],
  "storage/total_bytes": [[point(NOW - DAY, int(300 * MB))]],
  "storage/limit": [[point(NOW - 3600000, int(GB))]],
  "network/disabled_for_overages": [[point(NOW - 3600000, { boolValue: false })]],
  "storage/disabled_for_overages": [[point(NOW - DAY, { boolValue: false })]],
  "network/sent_bytes_count": [days(Array(20).fill(150 * MB))],
  "network/sent_payload_bytes_count": [days(Array(20).fill(120 * MB))],
  "network/active_connections": (hourly) => [hourly ? [point(NOW - 3600000, int(31))] : days(Array(20).fill(24))],
  "network/api_hits_count": [
    { metric: { labels: { operation_type: "realtime-listen" } }, points: [point(MIDNIGHT, int(5000))] },
    { metric: { labels: { operation_type: "rest-read" } }, points: [point(MIDNIGHT, int(900))] }
  ]
};

test("database usage: signs in as the service account and asks for the room's own database", async () => {
  const seen = [];
  const d = await usage.gather({ key: KEY, dbUrl: "https://room-demo-default-rtdb.firebaseio.com/", fetchFn: google(QUIET, seen), now: NOW });
  const [head, claims, sig] = seen[0].jwt.split(".");
  assert.ok(crypto.createVerify("RSA-SHA256").update(head + "." + claims).verify(pair.publicKey, sig, "base64url"), "signed with the key");
  const c = JSON.parse(Buffer.from(claims, "base64url"));
  assert.equal(c.iss, KEY.client_email);
  assert.equal(c.scope, "https://www.googleapis.com/auth/monitoring.read", "may only read the counters");
  assert.equal(c.exp - c.iat, 600);
  const asked = seen.slice(1);
  assert.ok(asked.every((a) => a.path === "/v3/projects/room-demo/timeSeries"));
  assert.ok(asked.every((a) => a.filter.includes('resource.labels.table_name="room-demo-default-rtdb"')));
  assert.equal(d.database, "room-demo-default-rtdb");
  assert.equal(d.sentMonth, 2 * GB);
  assert.equal(d.sentLimit, 10 * GB);
  assert.equal(d.stored, 300 * MB);
  assert.equal(d.off, false);
  assert.equal(Object.keys(d.sentByDay).length, 20);
  assert.equal(d.sentByDay["2026-12-13"], 150 * MB, "the day that ended at midnight is the day before");
  assert.equal(d.peakByDay["2026-12-13"], 24);
  assert.equal(d.peakToday, 31);
  assert.deepEqual(d.ops, { "realtime-listen": 5000, "rest-read": 900 });
  assert.deepEqual(d.notes, []);
});

test("database usage: a database Google files under another name is found without the name", async () => {
  const seen = [];
  const named = google(QUIET, seen);
  const fetchFn = async (url, opts) => {
    const u = new URL(url);
    if (u.hostname === "monitoring.googleapis.com" && u.searchParams.get("filter").includes("table_name")) {
      seen.push({ named: true });
      return Response.json({});
    }
    return named(url, opts);
  };
  const d = await usage.gather({ key: KEY, dbUrl: "https://room.firebaseio.com", fetchFn, now: NOW });
  assert.equal(seen.filter((s) => s.named).length, 1, "asked once by name, then without");
  assert.equal(d.sentMonth, 2 * GB);
  assert.equal(d.database, "room-demo");
  assert.equal(Object.keys(d.sentByDay).length, 20);
});

test("database usage: a quiet month passes, with the pace and what a day may still use", async () => {
  const d = await usage.gather({ key: KEY, dbUrl: "room-demo-default-rtdb.firebaseio.com", fetchFn: google(QUIET), now: NOW });
  const r = usage.report(d);
  assert.deepEqual(r.problems, []);
  // December 14, noon Pacific: 13.5 days gone, 17.5 left; 2 GB + 17.5 × 150 MB
  assert.equal(r.pace.month.name, "December");
  assert.equal(r.pace.month.left, 17.5);
  assert.equal(Math.round(r.pace.heading / MB), 2048 + 2625);
  assert.match(r.markdown, /# Database usage: December so far \(room-demo-default-rtdb\)/);
  assert.match(r.markdown, /\| Downloaded this month \| 2\.00 GB \| 10\.00 GB \| 20% \|/);
  assert.match(r.markdown, /\| Heading for, at the last week's pace \| 4\.56 GB \| 10\.00 GB \| 46% \|/);
  assert.match(r.markdown, /\| Stored \| 300 MB \| 1\.00 GB \| 29% \|/);
  assert.match(r.markdown, /\| Most connected at once, last 7 days \| 31 \| 100 \| 31% \|/);
  assert.match(r.markdown, /\| 2026-12-13 \| 150 MB \| 120 MB \| 30\.0 MB \(20%\) \| 24 \|/);
  assert.match(r.markdown, /\| realtime-listen \| 5,000 \|/);
  assert.match(r.markdown, /a day may use 468 MB/);
});

test("database usage: needs a look when the month heads past the limit, a day spikes, or storage and connections near theirs", async () => {
  const heavy = { ...QUIET, "network/sent_bytes_count": [days(Array(20).fill(450 * MB))] };
  let r = usage.report(await usage.gather({ key: KEY, fetchFn: google(heavy), now: NOW }));
  assert.deepEqual(r.problems, ["heading for 9.69 GB of 10.00 GB this month at 450 MB a day"]);
  r = usage.report(await usage.gather({ key: KEY, fetchFn: google(heavy), now: NOW }), { warn: 0.99 });
  assert.deepEqual(r.problems, [], "WARN_PERCENT moves the line");

  const spike = { ...QUIET, "network/sent_bytes_count": [days([...Array(19).fill(150 * MB), 700 * MB])] };
  r = usage.report(await usage.gather({ key: KEY, fetchFn: google(spike), now: NOW }));
  assert.deepEqual(r.problems, ["yesterday downloaded 700 MB, 4.7 times a usual day (150 MB)"]);
  const smallSpike = { ...QUIET, "network/sent_bytes_count": [days([...Array(19).fill(20 * MB), 200 * MB])] };
  r = usage.report(await usage.gather({ key: KEY, fetchFn: google(smallSpike), now: NOW }));
  assert.deepEqual(r.problems, [], "ten times a tiny day is still a small day");

  const full = {
    ...QUIET,
    "network/monthly_sent": [[point(NOW - 3600000, int(9 * GB))]],
    "storage/total_bytes": [[point(NOW - DAY, int(900 * MB))]],
    "network/active_connections": (hourly) => [hourly ? [point(NOW - 3600000, int(12))] : days([...Array(19).fill(24), 86])],
    "network/disabled_for_overages": [[point(NOW - 3600000, { boolValue: true })]]
  };
  r = usage.report(await usage.gather({ key: KEY, fetchFn: google(full), now: NOW }));
  assert.deepEqual(r.problems, [
    "the database is switched off for going over the free plan",
    "9.00 GB of 10.00 GB downloaded already",
    "900 MB of 1.00 GB stored",
    "86 connections at once (the 101st is refused)"
  ]);
  assert.match(r.markdown, /\*\*Needs a look:\*\*/);
});

test("database usage: a counter that can't be read is said, the month's own figure missing fails", async () => {
  const partial = { ...QUIET, "storage/total_bytes": new Error("Permission denied"), "network/api_hits_count": [] };
  const d = await usage.gather({ key: KEY, fetchFn: google(partial), now: NOW });
  assert.equal(d.stored, null);
  const r = usage.report(d);
  assert.deepEqual(r.problems, []);
  assert.match(r.markdown, /\| Stored \| \? \| 1\.00 GB \| \? \|/);
  assert.match(r.markdown, /Not read: What's stored couldn't be read \(Cloud Monitoring answered 403 for storage\/total_bytes: Permission denied\)\./);
  assert.doesNotMatch(r.markdown, /Kinds of request/);

  await assert.rejects(usage.gather({ key: KEY, fetchFn: google({ ...QUIET, "network/monthly_sent": new Error("Cloud Monitoring API has not been used in project 1 before or it is disabled.") }), now: NOW }),
    /Cloud Monitoring answered 403 for network\/monthly_sent: Cloud Monitoring API has not been used/);
  const none = usage.report(await usage.gather({ key: KEY, fetchFn: google({ ...QUIET, "network/monthly_sent": [] }), now: NOW }));
  assert.deepEqual(none.problems, ["Google returned no figure for this month's downloads"]);
});

test("database usage: the database's name from its address, the month in Pacific time, the key's shape", () => {
  assert.equal(usage.namespace("https://room-default-rtdb.europe-west1.firebasedatabase.app/"), "room-default-rtdb");
  assert.equal(usage.namespace("room.firebaseio.com"), "room");
  assert.equal(usage.namespace(""), "");
  // 07:00 UTC on the 1st is still the last evening of November in Pacific time
  const m = usage.monthOf(Date.UTC(2026, 11, 1, 7, 0));
  assert.equal(m.name, "November");
  assert.equal(m.days, 30);
  assert.ok(m.left < 0.05);
  assert.equal(usage.monthOf(Date.UTC(2027, 1, 10, 20, 0)).days, 28);
  assert.equal(usage.readKey({}), null);
  assert.throws(() => usage.readKey({ GCP_MONITOR_KEY: "AIza-not-json" }), /paste the whole downloaded file/);
  assert.throws(() => usage.readKey({ GCP_MONITOR_KEY: '{"client_email":"a@b"}' }), /missing client_email, private_key or project_id/);
  assert.equal(usage.size(1536 * 1024), "1.5 MB");
  assert.equal(usage.size(null), "?");
});
