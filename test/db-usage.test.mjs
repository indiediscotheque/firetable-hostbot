// Database usage (tools/db-usage.js): the daily check of Firebase's free
// amounts, on the free plan (a limit) and on pay as you go (a bill).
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
const HOUR = 3600000;
/** Hour-aligned points: { "2026-12-13T14": bytes } → the point for the hour that ended at 15:00. */
const hours = (byHour) => Object.entries(byHour).map(([h, v]) => ({ interval: { endTime: new Date(Date.parse(h + ":00:00Z") + HOUR).toISOString() }, value: int(v) })).reverse();
/** A counter with its day-by-day answer and its hour-by-hour one. */
const both = (daily, hourly) => (isHourly) => (isHourly ? hourly : daily);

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
    const period = url.searchParams.get("aggregation.alignmentPeriod");
    if (period === "60s") {
      const zoom = metrics.minutes && metrics.minutes[name];
      return Response.json({ timeSeries: (zoom || []).map((s) => (Array.isArray(s) ? { points: s } : s)) });
    }
    const hourly = period === "3600s";
    // a plain answer is the day-by-day (or newest) one: asked by the hour, it has nothing
    const list = typeof answer === "function" ? answer(hourly) : hourly ? [] : answer;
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
  assert.equal(d.paid, false, "a limit of 10 GB is the free plan's");
  assert.equal(d.connLimit, 100);
  const byHour = asked.filter((a) => a.period === "3600s").map((a) => a.name).sort();
  assert.deepEqual(byHour, ["network/active_connections", "network/active_connections", "network/api_hits_count", "network/sent_bytes_count", "network/sent_payload_bytes_count"],
    "the last 3 days hour by hour, and today's connections");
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

// What Google reports for the room itself (December 2026): no limit at all
const NO_LIMIT = "9223372036854775807";
const PAID = {
  ...QUIET,
  "network/monthly_sent_limit": [[point(NOW - 3600000, { int64Value: NO_LIMIT })]],
  "storage/limit": [[point(NOW - 3600000, { int64Value: NO_LIMIT })]]
};

test("database usage: no limit from Google is pay as you go, measured against the free amounts with the bill", async () => {
  let d = await usage.gather({ key: KEY, fetchFn: google(PAID), now: NOW });
  assert.equal(d.paid, true);
  assert.equal(d.sentLimit, 10 * GB, "the free amount, not Google's 2^63");
  assert.equal(d.storedLimit, GB);
  assert.equal(d.connLimit, 200000);
  let r = usage.report(d);
  assert.deepEqual(r.problems, [], "a quiet month inside the free amount");
  assert.match(r.markdown, /\| \| now \| free each month \| \|/);
  assert.match(r.markdown, /\| Downloaded this month \| 2\.00 GB \| 10\.00 GB \| 20% \|/);
  assert.match(r.markdown, /\| Stored \| 300 MB \| 1\.00 GB \| 29% \|/);
  assert.match(r.markdown, /\| Most connected at once, last 7 days \| 31 \| 200,000 \(the plan's limit\) \| 0% \|/);
  assert.match(r.markdown, /\*\*Pay as you go\.\*\* Google reports no limit for this database/);
  assert.match(r.markdown, /Billed so far this month: about \$0\.00; at the last week's pace the month ends near \$0\.00\./);
  assert.match(r.markdown, /averaged 150 MB a day; 330 MB a day keeps a month inside the free amount\. With 17\.5 days of December left, a day may use 468 MB and stay inside it\./);
  assert.doesNotMatch(r.markdown, /8589934592/);

  // heading over, before the free amount is used up: what it would cost
  const heavy = { ...PAID, "network/sent_bytes_count": [days(Array(20).fill(600 * MB))] };
  r = usage.report(await usage.gather({ key: KEY, fetchFn: google(heavy), now: NOW }));
  assert.deepEqual(r.problems, ["heading for 12.25 GB this month at 600 MB a day: past the free 10.00 GB it's billed, about $2.25"]);
  r = usage.report(await usage.gather({ key: KEY, fetchFn: google(heavy), now: NOW }), { budget: 5 });
  assert.deepEqual(r.problems, [], "BUDGET_USD: five dollars a month accepted is 5 GB more");
  const eased = { ...PAID, "network/sent_bytes_count": [days([...Array(19).fill(600 * MB), 200 * MB])] };
  r = usage.report(await usage.gather({ key: KEY, fetchFn: google(eased), now: NOW }));
  assert.deepEqual(r.problems, [], "heading over on the week's average, but yesterday was inside a day's share");
});

test("database usage: pay as you go past the free amount fails for the pace, not for what's spent", async () => {
  // the room on December 16: 10.24 GB so far, the last week at 1.08 GB a day
  const over = {
    ...PAID,
    "network/monthly_sent": [[point(NOW - 3600000, int(10.24 * GB))]],
    "network/sent_bytes_count": [days(Array(20).fill(1.08 * GB))]
  };
  let r = usage.report(await usage.gather({ key: KEY, fetchFn: google(over), now: NOW }));
  assert.deepEqual(r.problems, ["246 MB past the free 10.00 GB already (about $0.24), and still downloading 1.08 GB a day: heading for 29.14 GB, about $19.14"]);
  assert.match(r.markdown, /\| Downloaded this month \| 10\.24 GB \| 10\.00 GB \| 102% \|/);
  assert.match(r.markdown, /Billed so far this month: about \$0\.24; at the last week's pace the month ends near \$19\.14\./);
  assert.match(r.markdown, /the free amount is used up: each GB from here is about \$1\.00\./);

  // the week still averages far too much, but yesterday was quiet: what did it has stopped, so it passes
  const stopped = { ...over, "network/sent_bytes_count": [days([...Array(19).fill(1.08 * GB), 150 * MB])] };
  r = usage.report(await usage.gather({ key: KEY, fetchFn: google(stopped), now: NOW }));
  assert.deepEqual(r.problems, [], "a heavy week that has ended doesn't fail the next week's runs");
  assert.match(r.markdown, /averaged 969 MB a day/, "the report still says the week");
  // one quiet day short of that: yesterday at 300 MB is over a day's share (274 MB)
  const slower = { ...over, "network/sent_bytes_count": [days([...Array(19).fill(1.08 * GB), 300 * MB])] };
  r = usage.report(await usage.gather({ key: KEY, fetchFn: google(slower), now: NOW }));
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /and still downloading 991 MB a day/);

  // the same month once the days are quiet again: 150 MB a day fits a month, so it passes
  const calm = { ...over, "network/sent_bytes_count": [days(Array(20).fill(150 * MB))] };
  r = usage.report(await usage.gather({ key: KEY, fetchFn: google(calm), now: NOW }));
  assert.deepEqual(r.problems, []);
  assert.match(r.markdown, /Billed so far this month: about \$0\.24/, "still said");

  // storage past its free amount is billed too; a limit that couldn't be read, and still on past 10 GB, is pay as you go
  const stored = { ...over, "network/monthly_sent_limit": new Error("Permission denied"), "storage/limit": [], "storage/total_bytes": [[point(NOW - DAY, int(1.5 * GB))]], "network/sent_bytes_count": [days(Array(20).fill(150 * MB))] };
  const d = await usage.gather({ key: KEY, fetchFn: google(stored), now: NOW });
  assert.equal(d.paid, true);
  r = usage.report(d);
  assert.deepEqual(r.problems, ["1.50 GB of the free 1.00 GB stored (past it, $5.00 a GB a month)"]);
  assert.match(r.markdown, /Billed so far this month: about \$2\.74/);
});

test("database usage: a heavy day says at which hours, and the heaviest hours list their kinds of request", async () => {
  const sent = { "2026-12-12T03": 4 * MB, "2026-12-13T09": 30 * MB, "2026-12-13T14": 410 * MB, "2026-12-13T15": 220 * MB, "2026-12-13T22": 5 * MB, "2026-12-14T02": 9 * MB };
  const spike = {
    ...PAID,
    "network/sent_bytes_count": both([days([...Array(19).fill(150 * MB), 700 * MB])], [hours(sent)]),
    "network/sent_payload_bytes_count": both([days(Array(20).fill(120 * MB))], [hours({ "2026-12-13T14": 400 * MB, "2026-12-13T15": 215 * MB })]),
    "network/active_connections": (hourly) => [hourly ? hours({ "2026-12-13T14": 12, "2026-12-13T15": 14 }) : days(Array(20).fill(24))],
    "network/api_hits_count": both(QUIET["network/api_hits_count"], [
      { metric: { labels: { operation_type: "rest_get" } }, points: hours({ "2026-12-13T14": 1204, "2026-12-13T15": 3 }) },
      { metric: { labels: { operation_type: "realtime_listen" } }, points: hours({ "2026-12-13T14": 388, "2026-12-13T15": 5120 }) }
    ])
  };
  const seen = [];
  const d = await usage.gather({ key: KEY, fetchFn: google(spike, seen), now: NOW });
  assert.equal(d.sentByHour["2026-12-13T14"], 410 * MB, "the hour that ended at 15:00 is 14");
  assert.deepEqual(d.opsByHour["2026-12-13T14"], { rest_get: 1204, realtime_listen: 388 });
  const asked = seen.find((a) => a.name === "network/sent_bytes_count" && a.period === "3600s");
  assert.ok(asked, "asked by the hour");
  let r = usage.report(d);
  assert.deepEqual(r.problems, ["yesterday downloaded 700 MB, 4.7 times a usual day (150 MB), most of it in the hours from 09:00 (30.0 MB), 14:00 (410 MB), 15:00 (220 MB) UTC"]);
  assert.match(r.markdown, /## The heaviest hours, last 3 days \(UTC\)/);
  assert.match(r.markdown, /\| 2026-12-13 14:00 \| 410 MB \| 400 MB \| 12 \| rest_get 1,204 · realtime_listen 388 \|/);
  assert.doesNotMatch(r.markdown, /minute by minute\n/, "no hour was asked for");
  assert.match(r.markdown, /\| 2026-12-13 15:00 \| 220 MB \| 215 MB \| 14 \| realtime_listen 5,120 · rest_get 3 \|/);
  assert.match(r.markdown, /\| 2026-12-12 03:00 \| 4\.0 MB \| \? \| \? \| \? \|/);
  const rows = r.markdown.split("\n").filter((l) => /^\| 2026-12-1\d \d\d:00 /.test(l)).map((l) => l.slice(2, 18));
  assert.deepEqual(rows, ["2026-12-14 02:00", "2026-12-13 22:00", "2026-12-13 15:00", "2026-12-13 14:00", "2026-12-13 09:00", "2026-12-12 03:00"], "the newest first");

  // more hours than the list shows: the heaviest twelve, or every one with --hours
  const many = {};
  for (let h = 0; h < 24; h++) many["2026-12-13T" + String(h).padStart(2, "0")] = (h + 1) * MB;
  const busy = { ...spike, "network/sent_bytes_count": both([days(Array(20).fill(150 * MB))], [hours(many)]) };
  const dd = await usage.gather({ key: KEY, fetchFn: google(busy), now: NOW });
  const count = (md) => md.split("\n").filter((l) => /^\| 2026-12-13 \d\d:00 /.test(l)).length;
  r = usage.report(dd);
  assert.equal(count(r.markdown), 12);
  assert.doesNotMatch(r.markdown, /\| 2026-12-13 11:00 /, "the lighter half is left out");
  r = usage.report(dd, { hours: true });
  assert.equal(count(r.markdown), 24);
  assert.match(r.markdown, /## Hour by hour, last 3 days \(UTC\)/);

  // no hours from Google: the day's own line, and no table
  r = usage.report(await usage.gather({ key: KEY, fetchFn: google({ ...QUIET, "network/sent_bytes_count": [days([...Array(19).fill(150 * MB), 700 * MB])] }), now: NOW }));
  assert.deepEqual(r.problems, ["yesterday downloaded 700 MB, 4.7 times a usual day (150 MB)"]);
  assert.doesNotMatch(r.markdown, /heaviest hours/);
});

test("database usage: one hour minute by minute, to tell one big read from many", async () => {
  /** Minute-aligned points: { "00:07": bytes } of 2026-12-13T14. */
  const minutes = (by) => Object.entries(by).map(([m, v]) => ({ interval: { endTime: new Date(Date.parse("2026-12-13T14:" + m.slice(3) + ":00Z") + 60000).toISOString() }, value: int(v) }));
  const zoomed = {
    ...PAID,
    minutes: {
      "network/sent_bytes_count": [minutes({ "14:07": 380 * MB, "14:08": 25 * MB, "14:40": 2 * MB, "14:41": 0 })],
      "network/sent_payload_bytes_count": [minutes({ "14:07": 379 * MB, "14:08": 24 * MB })],
      "network/active_connections": [minutes({ "14:07": 9 })],
      "network/api_hits_count": [
        { metric: { labels: { operation_type: "rest_get" } }, points: minutes({ "14:07": 1 }) },
        { metric: { labels: { operation_type: "realtime_listen" } }, points: minutes({ "14:07": 212, "14:08": 40 }) }
      ]
    }
  };
  const seen = [];
  const d = await usage.gather({ key: KEY, fetchFn: google(zoomed, seen), now: NOW, zoom: "2026-12-13T14" });
  assert.equal(seen.filter((a) => a.period === "60s").length, 4, "the hour's four counters by the minute");
  assert.equal(d.zoom.sent["2026-12-13T14:07"], 380 * MB);
  const r = usage.report(d);
  assert.match(r.markdown, /## 2026-12-13 14:00 UTC, minute by minute\n\n407 MB in the hour; its 3 heaviest minutes:/);
  assert.match(r.markdown, /\| 2026-12-13 14:07 \| 380 MB \| 379 MB \| 9 \| realtime_listen 212 · rest_get 1 \|/);
  assert.match(r.markdown, /\| 2026-12-13 14:40 \| 2\.0 MB \| \? \| \? \| \? \|/);
  assert.doesNotMatch(r.markdown, /2026-12-13 14:41/, "a minute with nothing isn't a row");

  // an hour Google has nothing for, and one that isn't an hour
  let none = usage.report(await usage.gather({ key: KEY, fetchFn: google(PAID), now: NOW, zoom: "2026-10-01T05" }));
  assert.match(none.markdown, /## 2026-10-01 05:00 UTC, minute by minute\n\nGoogle has nothing for that hour/);
  none = usage.report(await usage.gather({ key: KEY, fetchFn: google(PAID, seen.splice(0) && seen), now: NOW, zoom: "yesterday 3pm" }));
  assert.match(none.markdown, /Not read: The hour to look at minute by minute should read like 2026-12-15T00 \(UTC\), not “yesterday 3pm”\./);
  assert.equal(seen.filter((a) => a.period === "60s").length, 0);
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
