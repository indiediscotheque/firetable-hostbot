#!/usr/bin/env node
// Database usage: how much of Firebase's free amounts the room has used, from
// Google's own counters (Cloud Monitoring, the figures the Firebase console's
// Usage tab draws). 10 GB of downloads a month and 1 GB stored are free. On
// the free plan (Spark) the database is switched off past either until the
// month ends, and the 101st connection at once is refused. On pay as you go
// (Blaze) nothing is switched off and what's over is billed: $1 a GB
// downloaded, $5 a GB stored. Which plan it is comes from the limit Google
// reports (none on pay as you go).
//   - this month's downloads against the free amount, where the month is
//     heading at the last week's pace, and on pay as you go what that costs
//   - what's stored against its free amount
//   - the most connections at once, day by day
//   - downloads day by day (how much was data, how much was connections
//     opening), the heaviest hours of the last 3 days with the kinds of
//     request made in each, and the week's kinds of request
// Prints Markdown (and writes it to the GitHub job summary). Exits 1 when it
// needs a look: the month is heading past WARN_PERCENT of the free amount
// (default 85), a day downloaded several times what days usually do (it says
// at which hours), storage or connections are near their limit, or the
// database is switched off. On pay as you go, once the month is past the free
// amount it's the pace that counts: the run fails while the last week's days
// would overrun a month and yesterday was itself over a day's share, not for
// what's already spent or for a heavy day a week ago. BUDGET_USD (dollars a
// month you accept paying) moves that line.
// Run by .github/workflows/db-usage.yml; by hand:
//   node tools/db-usage.js      (needs GCP_MONITOR_KEY, and FIREBASE_DB from
//                                the bot's .env to name the database)
//   node tools/db-usage.js --hours   every hour of the last 3 days, not only
//                                the heaviest (HOURS=all in the workflow)
//   node tools/db-usage.js --zoom 2026-12-15T00   that hour (UTC) minute by
//                                minute as well (ZOOM in the workflow)
// GCP_MONITOR_KEY is the JSON key of a Google service account that has the
// "Monitoring Viewer" role and nothing else: it can read these counters and
// can't read or write the database (README "staying inside Firebase's free plan").
"use strict";
var crypto = require("crypto");
var fs = require("fs");

var GB = 1024 * 1024 * 1024;
var HOUR = 60 * 60 * 1000;
var DAY = 24 * HOUR;
var FREE = { sent: 10 * GB, stored: 1 * GB, connections: 100 };
// Pay as you go (Blaze): the same amounts are free, and past them it's
// dollars a GB. Google reports such a database's limits as the largest number
// it can hold (2^63), which is how the plan is told.
var PAID = { sent: 1, stored: 5, connections: 200000 };
var NO_LIMIT = 1e15;
var HOURS = 72;        // hour by hour this far back…
var HEAVY = 12;        // …of which the heaviest are shown
var MINUTES = 20;      // of an hour looked at minute by minute, its heaviest
var NEAR = 0.8;        // of storage or connections: time to look
var SPIKE = 3;         // a day this many times the usual day…
var SPIKE_MIN = FREE.sent / 30; // …and over an even day's share of the month
var METRIC = "firebasedatabase.googleapis.com/";
var SCOPE = "https://www.googleapis.com/auth/monitoring.read";

// ─── Signing in as the service account ──────────────────────────────────────
function b64url(v) { return Buffer.from(v).toString("base64url"); }

/** The signed request for a token (RFC 7523), good for ten minutes. */
function assertion(key, now) {
  var head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  var at = Math.floor(now / 1000);
  var claims = b64url(JSON.stringify({
    iss: key.client_email, scope: SCOPE, aud: key.token_uri || "https://oauth2.googleapis.com/token", iat: at, exp: at + 600
  }));
  var sig = crypto.createSign("RSA-SHA256").update(head + "." + claims).sign(key.private_key);
  return head + "." + claims + "." + b64url(sig);
}

async function accessToken(key, fetchFn, now) {
  var res = await fetchFn(key.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + assertion(key, now),
    signal: AbortSignal.timeout(30000)
  });
  var j = await res.json().catch(function() { return {}; });
  if (!res.ok || !j.access_token) throw new Error("Google didn't accept the service account's key: " + (j.error_description || j.error || res.status));
  return j.access_token;
}

// ─── Reading the counters ───────────────────────────────────────────────────
/** "https://room-default-rtdb.europe-west1.firebasedatabase.app/" → "room-default-rtdb" */
function namespace(dbUrl) {
  var m = /^(?:https?:\/\/)?([^./]+)\./.exec(String(dbUrl || "").trim());
  return m ? m[1] : "";
}

/** A series' points, oldest first: [{ at: ms the point's period ended, v }] */
function points(ts) {
  return ((ts && ts.points) || []).map(function(p) {
    var val = p.value || {};
    var v = val.int64Value !== undefined ? Number(val.int64Value)
      : val.doubleValue !== undefined ? Number(val.doubleValue)
        : val.boolValue !== undefined ? !!val.boolValue : null;
    return { at: Date.parse(p.interval && p.interval.endTime), v: v };
  }).filter(function(p) { return p.v !== null && isFinite(p.at); }).sort(function(a, b) { return a.at - b.at; });
}

/**
 * One metric's series for the room's database.
 * @param {{project: string, token: string, ns: string, fetchFn: Function}} c
 * @param {string} name - after firebasedatabase.googleapis.com/
 * @param {{from: number, to: number, align?: string, period?: number, by?: string}} q
 *   align: ALIGN_SUM / ALIGN_MAX over each period (seconds); by: a label to
 *   keep apart (summed across everything else)
 */
async function series(c, name, q) {
  var out = [];
  var page = "";
  do {
    var url = new URL("https://monitoring.googleapis.com/v3/projects/" + encodeURIComponent(c.project) + "/timeSeries");
    var filter = 'metric.type="' + METRIC + name + '"';
    if (c.ns) filter += ' AND resource.labels.table_name="' + c.ns + '"';
    url.searchParams.set("filter", filter);
    url.searchParams.set("interval.startTime", new Date(q.from).toISOString());
    url.searchParams.set("interval.endTime", new Date(q.to).toISOString());
    if (q.align) {
      url.searchParams.set("aggregation.alignmentPeriod", (q.period || 86400) + "s");
      url.searchParams.set("aggregation.perSeriesAligner", q.align);
    }
    if (q.by) {
      url.searchParams.set("aggregation.crossSeriesReducer", "REDUCE_SUM");
      url.searchParams.append("aggregation.groupByFields", q.by);
    }
    if (page) url.searchParams.set("pageToken", page);
    var res = await c.fetchFn(url, { headers: { Authorization: "Bearer " + c.token }, signal: AbortSignal.timeout(60000) });
    var j = await res.json().catch(function() { return {}; });
    if (!res.ok) throw new Error("Cloud Monitoring answered " + res.status + " for " + name + ": " + ((j.error && j.error.message) || "no reason given"));
    out = out.concat(j.timeSeries || []);
    page = j.nextPageToken || "";
  } while (page);
  return out;
}

/** The newest value of a gauge, or null. */
function newest(list) {
  /** @type {{at: number, v: (number|boolean)}|null} */
  var best = null;
  (list || []).forEach(function(ts) {
    var p = points(ts).pop();
    if (p && (!best || p.at > best.at)) best = p;
  });
  return best ? best.v : null;
}

/** { "2026-12-13": value } from day-aligned points (a period that ended at a midnight is the day before it). */
function byDay(list, pickMax) {
  var days = {};
  (list || []).forEach(function(ts) {
    points(ts).forEach(function(p) {
      var day = new Date(p.at - 1).toISOString().slice(0, 10);
      days[day] = pickMax ? Math.max(days[day] || 0, p.v) : (days[day] || 0) + p.v;
    });
  });
  return days;
}

/** The hour ("2026-12-13T14", 13 letters) or minute (16) a point's period fell in: one that ended at 15:00 is 14. */
function slot(at, len) { return new Date(at - 1).toISOString().slice(0, len); }

/** { "2026-12-13T14": value } from hour-aligned points (len 16: minute-aligned ones). */
function byTime(list, len, pickMax) {
  var out = {};
  (list || []).forEach(function(ts) {
    points(ts).forEach(function(p) {
      var k = slot(p.at, len);
      out[k] = pickMax ? Math.max(out[k] || 0, p.v) : (out[k] || 0) + p.v;
    });
  });
  return out;
}

function kindOf(ts) { return (ts.metric && ts.metric.labels && ts.metric.labels.operation_type) || "other"; }

/** { "2026-12-13T14": { rest_get: 120, … } } from series kept apart by kind of request. */
function opsByTime(list, len) {
  var out = {};
  (list || []).forEach(function(ts) {
    var kind = kindOf(ts);
    points(ts).forEach(function(p) {
      var k = slot(p.at, len);
      out[k] = out[k] || {};
      out[k][kind] = (out[k][kind] || 0) + p.v;
    });
  });
  return out;
}

/**
 * Downloads, connections and kinds of request over a stretch, in periods of
 * `period` seconds keyed by `len` letters of their time.
 * @returns {Promise<{sent: Object, data: Object, peak: Object, ops: Object}>}
 */
function stretch(c, q, len, notes, what) {
  var sum = Object.assign({ align: "ALIGN_SUM" }, q);
  return Promise.all([
    soft(series(c, "network/sent_bytes_count", sum), notes, "Downloads " + what),
    soft(series(c, "network/sent_payload_bytes_count", sum), notes, "Data " + what),
    soft(series(c, "network/active_connections", Object.assign({}, q, { align: "ALIGN_MAX" })), notes, "Connections " + what),
    soft(series(c, "network/api_hits_count", Object.assign({ by: "metric.labels.operation_type" }, sum)), notes, "Kinds of request " + what)
  ]).then(function(got) {
    return { sent: byTime(got[0], len), data: byTime(got[1], len), peak: byTime(got[2], len, true), ops: opsByTime(got[3], len) };
  });
}

/** A metric that may not be there (a new project has no points yet): [] instead of failing. */
function soft(p, notes, what) {
  return p.catch(function(e) { notes.push(what + " couldn't be read (" + e.message + ")"); return []; });
}

/**
 * Everything the report needs.
 * @param {{key: Object, dbUrl?: string, fetchFn?: Function, now?: number, days?: number, zoom?: string}} o
 *   zoom: an hour to read minute by minute as well ("2026-12-15T00", UTC)
 */
async function gather(o) {
  var now = o.now || Date.now();
  var fetchFn = o.fetchFn || fetch;
  var c = { project: o.key.project_id, token: await accessToken(o.key, fetchFn, now), ns: namespace(o.dbUrl), fetchFn: fetchFn };
  var midnight = Math.floor(now / DAY) * DAY; // UTC: whole days line up however Google anchors its periods
  var span = { from: midnight - (o.days || 30) * DAY, to: midnight };
  var week = { from: midnight - 7 * DAY, to: midnight };
  var hourEnd = Math.floor(now / HOUR) * HOUR;
  var byKind = { by: "metric.labels.operation_type" };
  var notes = [];
  var daily = function(name, align, q) { return series(c, name, Object.assign({ align: align }, q || span)); };
  // the one figure the rest hangs on: read first, and it fails loudly. A
  // database Google files under another name than its address's (the free
  // plan has one database a project) is asked for without the name.
  var recent = { from: now - 6 * HOUR, to: now };
  var month = await series(c, "network/monthly_sent", recent);
  if (!month.length && c.ns) {
    c.ns = "";
    month = await series(c, "network/monthly_sent", recent);
  }
  var got = await Promise.all([
    month,
    soft(series(c, "network/monthly_sent_limit", recent), notes, "The download limit"),
    soft(series(c, "storage/total_bytes", { from: now - 4 * DAY, to: now }), notes, "What's stored"),
    soft(series(c, "storage/limit", recent), notes, "The storage limit"),
    soft(series(c, "network/disabled_for_overages", recent), notes, "Whether downloads are switched off"),
    soft(series(c, "storage/disabled_for_overages", { from: now - 4 * DAY, to: now }), notes, "Whether storage is switched off"),
    soft(daily("network/sent_bytes_count", "ALIGN_SUM"), notes, "Downloads day by day"),
    soft(daily("network/sent_payload_bytes_count", "ALIGN_SUM"), notes, "Data day by day"),
    soft(daily("network/active_connections", "ALIGN_MAX"), notes, "Connections day by day"),
    soft(daily("network/active_connections", "ALIGN_MAX", { from: now - DAY, to: now, period: 3600 }), notes, "Today's connections"),
    soft(daily("network/api_hits_count", "ALIGN_SUM", Object.assign({ period: 7 * 86400 }, byKind, week)), notes, "Kinds of request"),
    stretch(c, { from: hourEnd - HOURS * HOUR, to: hourEnd, period: 3600 }, 13, notes, "hour by hour"),
    zoomOf(c, o.zoom, notes)
  ]);
  var ops = {};
  got[10].forEach(function(ts) {
    ops[kindOf(ts)] = (ops[kindOf(ts)] || 0) + points(ts).reduce(function(n, p) { return n + p.v; }, 0);
  });
  var sentMonth = newest(got[0]);
  var off = newest(got[4]) === true || newest(got[5]) === true;
  return Object.assign(plan(newest(got[1]), newest(got[3]), sentMonth, off), {
    now: now, database: c.ns || c.project,
    sentMonth: sentMonth, stored: newest(got[2]), off: off,
    sentByDay: byDay(got[6]), dataByDay: byDay(got[7]), peakByDay: byDay(got[8], true),
    peakToday: Math.max.apply(null, [0].concat(points(got[9][0]).map(function(p) { return p.v; }))),
    sentByHour: got[11].sent, dataByHour: got[11].data, peakByHour: got[11].peak, opsByHour: got[11].ops,
    zoom: got[12], ops: ops, notes: notes
  });
}

/** One hour ("2026-12-15T00", UTC) minute by minute, for a closer look at a heavy one; null when none is asked for. */
function zoomOf(c, hour, notes) {
  if (!hour) return Promise.resolve(null);
  var from = Date.parse(hour + ":00:00Z");
  if (!/^\d{4}-\d\d-\d\dT\d\d$/.test(hour) || !isFinite(from)) {
    notes.push("The hour to look at minute by minute should read like 2026-12-15T00 (UTC), not “" + hour + "”");
    return Promise.resolve(null);
  }
  return stretch(c, { from: from, to: from + HOUR, period: 60 }, 16, notes, "minute by minute").then(function(z) { return Object.assign({ hour: hour }, z); });
}

/**
 * Which plan, from the limits Google reports: none (2^63) is pay as you go,
 * and so is a database still on past the free amount. The limits the report
 * measures against are the free amounts either way.
 */
function plan(sentLimit, storedLimit, sentMonth, off) {
  var paid = sentLimit >= NO_LIMIT || storedLimit >= NO_LIMIT || (!sentLimit && !off && sentMonth > FREE.sent);
  return {
    paid: paid,
    sentLimit: !paid && sentLimit || FREE.sent,
    storedLimit: !paid && storedLimit || FREE.stored,
    connLimit: paid ? PAID.connections : FREE.connections
  };
}

// ─── Where the month is heading ─────────────────────────────────────────────
function median(a) {
  var s = a.slice().sort(function(x, y) { return x - y; });
  if (!s.length) return 0;
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/** The month's days and how far through it is, in the time zone Google bills in (Pacific). */
function monthOf(now) {
  var p = {};
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" })
    .formatToParts(new Date(now)).forEach(function(x) { p[x.type] = Number(x.value); });
  var days = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
  var gone = p.day - 1 + (p.hour * 60 + p.minute) / 1440;
  return { days: days, gone: gone, left: days - gone, name: new Date(Date.UTC(p.year, p.month - 1, 1)).toLocaleString("en-US", { month: "long", timeZone: "UTC" }) };
}

/**
 * The pace: the last full days' average, what that makes of the month, and
 * what a day may use from here to stay inside the limit.
 * @param {{now: number, sentMonth: number|null, sentLimit: number, sentByDay: Object<string, number>}} d
 */
function pace(d) {
  var m = monthOf(d.now);
  var days = Object.keys(d.sentByDay).sort();
  var last7 = days.slice(-7).map(function(k) { return d.sentByDay[k]; });
  var sent = d.sentMonth || 0;
  var perDay = last7.length ? last7.reduce(function(a, b) { return a + b; }, 0) / last7.length : (m.gone > 0.5 ? sent / m.gone : 0);
  var yesterday = days.length ? d.sentByDay[days[days.length - 1]] : 0;
  var usual = median(days.slice(-15, -1).map(function(k) { return d.sentByDay[k]; }));
  return {
    month: m, perDay: perDay, heading: sent + perDay * m.left,
    mayUse: m.left > 0 ? Math.max(0, d.sentLimit - sent) / m.left : 0,
    yesterday: yesterday, yesterdayKey: days[days.length - 1] || "", usual: usual,
    spike: usual > 0 && yesterday > SPIKE * usual && yesterday > SPIKE_MIN
  };
}

// ─── The report ─────────────────────────────────────────────────────────────
function size(n) {
  if (n === null || n === undefined || !isFinite(n)) return "?";
  if (n >= GB) return (n / GB).toFixed(2) + " GB";
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(n >= 100 * 1024 * 1024 ? 0 : 1) + " MB";
  return Math.round(n / 1024) + " KB";
}
function pct(n, of) { return of > 0 && n !== null && isFinite(n) ? Math.round(n / of * 100) + "%" : "?"; }
function money(n) { return "$" + n.toFixed(2); }
function count(n) { return Math.round(n).toLocaleString("en-US"); }
/** What a month's downloads cost on pay as you go: past the free amount, a dollar a GB. */
function bill(bytes) { return Math.max(0, (bytes || 0) - FREE.sent) / GB * PAID.sent; }

function dayRows(d) {
  var lines = ["## Day by day (UTC)", "", "| day | downloaded | of it data | connections and encryption | most connected at once |", "|---|---:|---:|---:|---:|"];
  var days = Object.keys(d.sentByDay).sort().slice(-14).reverse();
  if (!days.length) return ["## Day by day", "", "No days to show yet.", ""];
  days.forEach(function(k) {
    var sent = d.sentByDay[k];
    var data = d.dataByDay[k];
    lines.push("| " + k + " | " + size(sent) + " | " + (data === undefined ? "?" : size(data)) + " | " +
      (data === undefined ? "?" : size(Math.max(0, sent - data)) + " (" + pct(Math.max(0, sent - data), sent) + ")") + " | " + (d.peakByDay[k] === undefined ? "?" : d.peakByDay[k]) + " |");
  });
  lines.push("", "A high share for connections and encryption means many short visits or requests, each opening its own connection (about 3.5 KB each); a high share of data means something is downloading more than it shows.", "");
  return lines;
}

/** A period's kinds of request, the most frequent first: "rest_get 1,204 · realtime_listen 388". */
function kinds(ops) {
  return Object.keys(ops || {}).filter(function(k) { return ops[k] > 0; }).sort(function(a, b) { return ops[b] - ops[a]; })
    .map(function(k) { return k + " " + count(ops[k]); }).join(" · ");
}

/** The hours (of one day, when given) or minutes that downloaded anything, the heaviest first. */
function heaviest(sent, day) {
  return Object.keys(sent || {}).filter(function(h) { return sent[h] > 0 && (!day || h.slice(0, 10) === day); })
    .sort(function(a, b) { return sent[b] - sent[a]; });
}

/** A table of periods, the newest first. t: {sent, data, peak, ops}, each keyed by the period. */
function timeRows(t, keys, head) {
  var lines = ["| " + head + " | downloaded | of it data | connected | requests |", "|---|---:|---:|---:|---|"];
  keys.slice().sort().reverse().forEach(function(k) {
    lines.push("| " + k.replace("T", " ") + (k.length === 13 ? ":00" : "") + " | " + size(t.sent[k]) + " | " + (t.data[k] === undefined ? "?" : size(t.data[k])) + " | " +
      (t.peak[k] === undefined ? "?" : t.peak[k]) + " | " + (kinds(t.ops[k]) || "?") + " |");
  });
  return lines;
}

function hourRows(d, all) {
  var top = heaviest(d.sentByHour).slice(0, all ? HOURS : HEAVY);
  if (!top.length) return [];
  return ["## " + (all ? "Hour by hour" : "The heaviest hours") + ", last " + HOURS / 24 + " days (UTC)", ""]
    .concat(timeRows({ sent: d.sentByHour, data: d.dataByHour, peak: d.peakByHour, ops: d.opsByHour }, top, "hour"),
      ["", "The hour says what to look at: a workflow run, a merge (the bot restarts) or a deploy at that time. Kinds starting `rest_` come from workflows, tools and the site's plain reads; kinds starting `realtime_` from the bot and open pages. For one hour minute by minute, run the workflow with that hour.", ""]);
}

/** The hour asked for, minute by minute: its heaviest minutes, which say whether it was one big read or many. */
function zoomRows(d) {
  var z = d.zoom;
  if (!z) return [];
  var top = heaviest(z.sent).slice(0, MINUTES);
  var total = Object.keys(z.sent).reduce(function(n, k) { return n + z.sent[k]; }, 0);
  var head = "## " + z.hour.replace("T", " ") + ":00 UTC, minute by minute";
  if (!top.length) return [head, "", "Google has nothing for that hour (it keeps minutes for 6 weeks).", ""];
  return [head, "", size(total) + " in the hour; its " + top.length + " heaviest minutes:", ""].concat(timeRows(z, top, "minute"), [""]);
}

function opRows(d) {
  var names = Object.keys(d.ops).sort(function(a, b) { return d.ops[b] - d.ops[a]; });
  if (!names.length) return [];
  var lines = ["## Kinds of request, the last 7 days", "", "| kind | times |", "|---|---:|"];
  names.slice(0, 15).forEach(function(k) { lines.push("| " + k + " | " + count(d.ops[k]) + " |"); });
  lines.push("");
  return lines;
}

/**
 * Whether the month's downloads need a look. On the free plan the limit is
 * where the database is switched off. On pay as you go nothing is switched
 * off: before the free amount is used up it's where the month is heading, and
 * after it (what's spent is spent) whether the last week's days would overrun
 * a month; either way only while the newest day is itself too heavy.
 * @param {Object} d - gather()'s answer
 * @param {Object} p - pace()'s answer
 * @param {{warn: number, budget: number}} o - budget: dollars a month accepted on pay as you go
 */
function downloadProblems(d, p, o) {
  if (d.sentMonth === null) return ["Google returned no figure for this month's downloads"];
  if (!d.paid) {
    if (d.sentMonth >= o.warn * d.sentLimit) return [size(d.sentMonth) + " of " + size(d.sentLimit) + " downloaded already"];
    if (p.heading >= o.warn * d.sentLimit) return ["heading for " + size(p.heading) + " of " + size(d.sentLimit) + " this month at " + size(p.perDay) + " a day"];
    return [];
  }
  var allow = FREE.sent + o.budget / PAID.sent * GB;
  // is it still happening? The week's average takes a week to forget a heavy
  // day, so the newest day must itself be over a day's share of the month
  // (days all under it can't add up to more)
  var still = p.yesterday >= o.warn * allow / p.month.days;
  if (d.sentMonth < allow) {
    return still && p.heading >= o.warn * allow
      ? ["heading for " + size(p.heading) + " this month at " + size(p.perDay) + " a day: past the free " + size(FREE.sent) + " it's billed, about " + money(bill(p.heading))] : [];
  }
  return still && p.perDay * p.month.days >= o.warn * allow
    ? [size(d.sentMonth - FREE.sent) + " past the free " + size(FREE.sent) + " already (about " + money(bill(d.sentMonth)) + "), and still downloading " + size(p.perDay) + " a day: heading for " + size(p.heading) + ", about " + money(bill(p.heading))] : [];
}

/** Everything that needs a look, in words. */
function problemsOf(d, p, peak, o) {
  var problems = [];
  if (d.off) problems.push("the database is switched off for going over the free plan");
  problems = problems.concat(downloadProblems(d, p, o));
  if (p.spike) {
    var at = heaviest(d.sentByHour, p.yesterdayKey).slice(0, 3).sort().map(function(h) { return h.slice(11) + ":00 (" + size(d.sentByHour[h]) + ")"; });
    problems.push("yesterday downloaded " + size(p.yesterday) + ", " + (p.yesterday / p.usual).toFixed(1) + " times a usual day (" + size(p.usual) + ")" +
      (at.length ? ", most of it in the hours from " + at.join(", ") + " UTC" : ""));
  }
  if (d.stored !== null && d.stored >= NEAR * d.storedLimit) {
    problems.push(size(d.stored) + " of " + (d.paid ? "the free " : "") + size(d.storedLimit) + " stored" + (d.paid ? " (past it, " + money(PAID.stored) + " a GB a month)" : ""));
  }
  if (peak >= NEAR * d.connLimit) problems.push(peak + " connections at once (the " + count(d.connLimit + 1) + "st is refused)");
  return problems;
}

/** The lines under the table: the plan, the pace, and what a day may use. */
function paceLines(d, p) {
  var left = p.month.left.toFixed(1) + " days of " + p.month.name + " left";
  var even = size(FREE.sent / p.month.days);
  if (!d.paid) {
    return ["The last week averaged " + size(p.perDay) + " a day. With " + left + ", a day may use " + size(p.mayUse) + " and stay inside the limit.", ""];
  }
  var storedBill = Math.max(0, (d.stored || 0) - FREE.stored) / GB * PAID.stored;
  return ["**Pay as you go.** Google reports no limit for this database, so the project is on Firebase's pay-as-you-go plan (Blaze): nothing is switched off past the free amounts, and what's over is billed, " +
    money(PAID.sent) + " a GB downloaded and " + money(PAID.stored) + " a GB stored a month. Billed so far this month: about " + money(bill(d.sentMonth) + storedBill) +
    "; at the last week's pace the month ends near " + money(bill(p.heading) + storedBill) + ". The Firebase console's Usage and billing page has the plan and the bill itself.", "",
  "The last week averaged " + size(p.perDay) + " a day; " + even + " a day keeps a month inside the free amount. With " + left + ", " +
    (d.sentMonth < FREE.sent ? "a day may use " + size(p.mayUse) + " and stay inside it." : "the free amount is used up: each GB from here is about " + money(PAID.sent) + "."), ""];
}

/**
 * The report and whether the database needs a look.
 * @param {Object} d - gather()'s answer
 * @param {{warn?: number, budget?: number, hours?: boolean}} [o] - warn: the
 *   share of the free amount the month may head for (0.85); budget: on pay as
 *   you go, dollars a month accepted before the pace counts as a problem (0);
 *   hours: every hour of the last 3 days, not only the heaviest
 */
function report(d, o) {
  var opts = { warn: (o && o.warn) || 0.85, budget: (o && o.budget) || 0 };
  var allHours = !!(o && o.hours);
  var p = pace(d);
  var peak = Math.max.apply(null, [d.peakToday || 0].concat(Object.keys(d.peakByDay).sort().slice(-7).map(function(k) { return d.peakByDay[k]; })));
  var problems = problemsOf(d, p, peak, opts);
  var free = d.paid ? "free each month" : "free plan's limit";
  var lines = ["# Database usage: " + p.month.name + " so far (" + d.database + ")", "",
    "| | now | " + free + " | |", "|---|---:|---:|---:|",
    "| Downloaded this month | " + size(d.sentMonth) + " | " + size(d.sentLimit) + " | " + pct(d.sentMonth, d.sentLimit) + " |",
    "| Heading for, at the last week's pace | " + size(p.heading) + " | " + size(d.sentLimit) + " | " + pct(p.heading, d.sentLimit) + " |",
    "| Stored | " + size(d.stored) + " | " + size(d.storedLimit) + " | " + pct(d.stored, d.storedLimit) + " |",
    "| Most connected at once, last 7 days | " + peak + " | " + count(d.connLimit) + (d.paid ? " (the plan's limit)" : "") + " | " + pct(peak, d.connLimit) + " |", ""];
  lines = lines.concat(paceLines(d, p), dayRows(d), zoomRows(d), hourRows(d, allHours), opRows(d));
  if (d.notes.length) lines.push("Not read: " + d.notes.join("; ") + ".", "");
  if (problems.length) lines.push("**Needs a look:** " + problems.join("; ") + ". README “staying inside Firebase's free plan” says where to look.", "");
  return { markdown: lines.join("\n") + "\n", problems: problems, pace: p };
}

// ─── Run ────────────────────────────────────────────────────────────────────
function readKey(env) {
  var raw = String(env.GCP_MONITOR_KEY || "").trim();
  if (!raw) return null;
  var key;
  try { key = JSON.parse(raw); } catch (e) { throw new Error("GCP_MONITOR_KEY isn't the service account's JSON key (paste the whole downloaded file)"); }
  if (!key.client_email || !key.private_key || !key.project_id) throw new Error("GCP_MONITOR_KEY is missing client_email, private_key or project_id (paste the whole downloaded file)");
  return key;
}

async function main() {
  try { process.loadEnvFile(); } catch (e) { /* no .env: the environment's own */ }
  var key = readKey(process.env);
  if (!key) {
    console.log("::warning::No GCP_MONITOR_KEY secret, so the database's usage can't be read. README “staying inside Firebase's free plan” has the two-minute setup.");
    return;
  }
  var zoom = process.argv.indexOf("--zoom");
  var d = await gather({ key: key, dbUrl: process.env.FIREBASE_DB, zoom: String(zoom > 0 ? process.argv[zoom + 1] || "" : process.env.ZOOM || "").trim() });
  var out = report(d, {
    warn: Number(process.env.WARN_PERCENT) > 0 ? Number(process.env.WARN_PERCENT) / 100 : undefined,
    budget: Number(process.env.BUDGET_USD) > 0 ? Number(process.env.BUDGET_USD) : 0,
    hours: process.argv.includes("--hours") || process.env.HOURS === "all"
  });
  process.stdout.write(out.markdown);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out.markdown);
  if (out.problems.length) {
    console.log("::error::The database's usage needs a look: " + out.problems.join("; "));
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch(function(err) {
    console.log("::error::Database usage couldn't be read: " + err.message);
    process.exitCode = 1;
  });
}

module.exports = { main: main, plan: plan, byTime: byTime, opsByTime: opsByTime, assertion: assertion, namespace: namespace, points: points, byDay: byDay, newest: newest, monthOf: monthOf, pace: pace, report: report, gather: gather, readKey: readKey, size: size };
