// Unit tests for !weather (lib/weather.js, lib/places.js, lib/commands/room.js),
// with fake geocoding, forecasts and alerts. No network, no emulators:
//   cd test && node --test weather.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { parseRequest, readings } = require("../lib/places.js");
const { createWeather } = require("../lib/weather.js");
const { CHAT_MAX_LENGTH } = require("../lib/text.js");
const roomCommands = require("../lib/commands/room.js");

// ─── A small world for the geocoder ─────────────────────────────────────────
const PLACES = {
  lansing: [{ name: "Lansing", latitude: 42.73, longitude: -84.55, country_code: "US", country: "United States", admin1: "Michigan", postcodes: ["48909"] }],
  "48909": [{ name: "Lansing", latitude: 42.73, longitude: -84.55, country_code: "US", country: "United States", admin1: "Michigan", postcodes: ["48909"] }],
  phoenix: [
    { name: "Phoenix", latitude: 33.45, longitude: -112.07, country_code: "US", country: "United States", admin1: "Arizona" },
    { name: "Phoenix", latitude: 42.27, longitude: -76.6, country_code: "US", country: "United States", admin1: "New York" }
  ],
  "new york": [{ name: "New York", latitude: 40.71, longitude: -74.01, country_code: "US", country: "United States", admin1: "New York" }],
  london: [
    { name: "London", latitude: 51.51, longitude: -0.13, country_code: "GB", country: "United Kingdom", admin1: "England" },
    { name: "London", latitude: 42.98, longitude: -81.23, country_code: "CA", country: "Canada", admin1: "Ontario" }
  ],
  "san juan": [{ name: "San Juan", latitude: 18.47, longitude: -66.11, country_code: "PR", country: "Puerto Rico", admin1: "San Juan" }],
  "the dalles": [{ name: "The Dalles", latitude: 45.59, longitude: -121.18, country_code: "US", country: "United States", admin1: "Oregon" }]
};

const HOURS = Array.from({ length: 48 }, (_, i) => new Date(Date.UTC(2026, 10, 29, i)).toISOString().slice(0, 13) + ":00");
const DAYS = Array.from({ length: 8 }, (_, i) => new Date(Date.UTC(2026, 10, 29 + i)).toISOString().slice(0, 10));
const FORECAST = {
  current: { time: "2026-11-29T15:15", temperature_2m: 41.2, apparent_temperature: 35.4, relative_humidity_2m: 70, weather_code: 2,
    wind_speed_10m: 12.4, wind_gusts_10m: 22, wind_direction_10m: 310, is_day: 1 },
  hourly: { time: HOURS, temperature_2m: HOURS.map((_, i) => 50 - i), weather_code: HOURS.map(() => 61),
    precipitation_probability: HOURS.map((_, i) => (i % 2 ? 40 : 0)), is_day: HOURS.map((_, i) => (i % 24 > 7 && i % 24 < 17 ? 1 : 0)) },
  daily: { time: DAYS, weather_code: [2, 73, 61, 0, 1, 3, 95, 0], temperature_2m_max: [45, 33, 48, 30, 38, 41, 55, 50],
    temperature_2m_min: [31, 22, 35, 18, 25, 30, 40, 33], precipitation_probability_max: [10, 80, 60, 0, 5, 10, 90, 0],
    sunrise: DAYS.map((d) => d + "T07:48"), sunset: DAYS.map((d) => d + "T17:05"), wind_speed_10m_max: [15, 18, 22, 9, 7, 10, 25, 5] }
};

/** A fake http with a log of what was asked. */
function fakeHttp(opts) {
  opts = opts || {};
  const calls = [];
  const http = (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.hostname === "geocoding-api.open-meteo.com") {
      let results = PLACES[u.searchParams.get("name").toLowerCase()] || [];
      const cc = u.searchParams.get("countryCode");
      if (cc) results = results.filter((r) => r.country_code === cc);
      return Promise.resolve({ status: 200, json: results.length ? { results } : {} });
    }
    if (u.hostname === "api.zippopotam.us") {
      return Promise.resolve(u.pathname === "/us/59001"
        ? { status: 200, json: { places: [{ "place name": "Absarokee", "state abbreviation": "MT", latitude: "45.5", longitude: "-109.4" }] } }
        : { status: 404, json: {} });
    }
    if (u.hostname === "api.open-meteo.com") {
      if (opts.down) return Promise.resolve({ status: 429, json: { error: true, reason: "Daily API request limit exceeded." } });
      return Promise.resolve({ status: 200, json: FORECAST });
    }
    if (u.hostname === "api.weather.gov") {
      if (opts.alertsDown) return Promise.reject(new Error("timeout"));
      return Promise.resolve({ status: 200, json: { features: (opts.alerts || []).map((event) => ({ properties: { event } })) } });
    }
    return Promise.reject(new Error("unexpected " + url));
  };
  return { http, calls };
}

// ─── Reading the request ────────────────────────────────────────────────────
test("parseRequest: the mode and units from either end, the rest is the place", () => {
  assert.deepEqual(parseRequest("48909"), { mode: null, units: null, place: "48909" });
  assert.deepEqual(parseRequest("phoenix az"), { mode: null, units: null, place: "phoenix az" });
  assert.deepEqual(parseRequest("tomorrow phoenix az"), { mode: "tomorrow", units: null, place: "phoenix az" });
  assert.deepEqual(parseRequest("48909 hourly"), { mode: "hourly", units: null, place: "48909" });
  assert.deepEqual(parseRequest("the week ahead in New York, NY"), { mode: "week", units: null, place: "New York, NY" });
  assert.deepEqual(parseRequest("phoenix arizona for the week ahead"), { mode: "week", units: null, place: "phoenix arizona" });
  assert.deepEqual(parseRequest("london 7-day c"), { mode: "week", units: "c", place: "london" });
  assert.deepEqual(parseRequest("next 12 hours 85004"), { mode: "hourly", units: null, place: "85004" });
  assert.deepEqual(parseRequest("Phoenix AZ by the hour"), { mode: "hourly", units: null, place: "Phoenix AZ" });
  assert.deepEqual(parseRequest("tomorrow's"), { mode: "tomorrow", units: null, place: "" });
  assert.deepEqual(parseRequest(""), { mode: null, units: null, place: "" });
  // a place's own little words stay
  assert.deepEqual(parseRequest("the dalles or"), { mode: null, units: null, place: "the dalles or" });
  assert.deepEqual(parseRequest("week the dalles"), { mode: "week", units: null, place: "the dalles" });
});

test("readings: ZIP codes, a city and a state (abbreviated or spelled out), then the whole name", () => {
  assert.deepEqual(readings("48909"), [{ zip: "48909" }]);
  assert.deepEqual(readings("48909-1234"), [{ zip: "48909" }]);
  assert.deepEqual(readings("phoenix az")[0], { name: "phoenix", state: "AZ" });
  assert.deepEqual(readings("phoenix arizona")[0], { name: "phoenix", state: "AZ" });
  assert.deepEqual(readings("raleigh north carolina")[0], { name: "raleigh", state: "NC" });
  assert.deepEqual(readings("New York, NY")[0], { name: "New York", state: "NY" });
  assert.deepEqual(readings("london, ontario")[0], { name: "london", qualifier: "ontario" });
  assert.deepEqual(readings("new york")[0], { name: "new york" }, "York isn't a state");
  assert.deepEqual(readings("london"), [{ name: "london" }]);
});

// ─── Finding the place ──────────────────────────────────────────────────────
test("!weather finds ZIP codes, cities with states, and cities abroad", async () => {
  const w = createWeather({ http: fakeHttp().http });
  assert.match(await w.answer("u", "48909"), /^⛅ Lansing, MI 48909: 41°F partly cloudy/);
  assert.match(await w.answer("u", "phoenix az"), /Phoenix, AZ:/);
  assert.match(await w.answer("u", "Phoenix, New York"), /Phoenix, NY:/, "the state picks the right Phoenix");
  assert.match(await w.answer("u", "new york ny"), /New York, NY:/);
  assert.match(await w.answer("u", "london"), /London, United Kingdom: 41°C/, "°C abroad");
  assert.match(await w.answer("u", "london ontario"), /London, Canada:/);
  assert.match(await w.answer("u", "london uk f"), /London, United Kingdom: 41°F/, "units when asked");
  assert.match(await w.answer("u", "san juan pr"), /San Juan, PR: 41°F/, "a territory");
  assert.match(await w.answer("u", "the dalles or"), /The Dalles, OR/);
  assert.match(await w.answer("u", "59001"), /Absarokee, MT 59001/, "a ZIP code Open-Meteo doesn't list");
  assert.match(await w.answer("u", "nowhere special"), /^I couldn't find "nowhere special"/);
});

test("!weather remembers your last place and caches places and forecasts", async () => {
  const { http, calls } = fakeHttp();
  let clock = 1e12;
  const w = createWeather({ http, now: () => clock });
  assert.match(await w.answer("ann", ""), /^Weather: !weather 48909/, "no place yet: how to use it");
  assert.match(await w.answer("ann", "help"), /^Weather:/);
  await w.answer("ann", "48909");
  assert.match(await w.answer("ann", "tomorrow"), /^🌨️ Lansing, MI 48909 tomorrow \(Mon Nov 30\)/);
  assert.match(await w.answer("bea", "tomorrow"), /^Weather:/, "everyone has their own");
  const forecasts = () => calls.filter((u) => u.startsWith("https://api.open-meteo.com")).length;
  const geocodes = () => calls.filter((u) => u.includes("geocoding")).length;
  assert.equal(forecasts(), 1);
  await w.answer("bea", "48909 week");
  assert.equal(geocodes(), 1, "a place is looked up once");
  assert.equal(forecasts(), 1, "and its forecast is kept a few minutes");
  clock += 11 * 60 * 1000;
  await w.answer("bea", "48909");
  assert.equal(forecasts(), 2);
});

// ─── What it says ───────────────────────────────────────────────────────────
test("!weather now: temperature, sky, feels like, wind, humidity, today and the sun", async () => {
  const w = createWeather({ http: fakeHttp({ alerts: ["Winter Storm Warning", "Wind Advisory", "Winter Storm Warning"] }).http });
  const line = await w.answer("u", "48909");
  assert.equal(line, "⛅ Lansing, MI 48909: 41°F partly cloudy, feels like 35° · ⚠️ Winter Storm Warning, Wind Advisory · " +
    "wind NW 12 mph, gusts 22 · humidity 70% · today 45°/31° · sunset 5:05pm");
  // alerts are for US places only, and never stop the forecast
  assert.doesNotMatch(await w.answer("u", "london"), /⚠️/);
  const quiet = createWeather({ http: fakeHttp({ alertsDown: true }).http });
  assert.match(await quiet.answer("u", "48909"), /^⛅ Lansing/);
});

test("!weather tomorrow, hourly and week stay inside one chat message", async () => {
  const w = createWeather({ http: fakeHttp().http });
  const tomorrow = await w.answer("u", "tomorrow 48909");
  assert.equal(tomorrow, "🌨️ Lansing, MI 48909 tomorrow (Mon Nov 30): snow, high 33°F, low 22°, 80% chance of snow · wind up to 18 mph · sunrise 7:48am, sunset 5:05pm");
  const hourly = await w.answer("u", "hourly 48909");
  assert.ok(hourly.startsWith("Lansing, MI 48909 by the hour (°F): now 🌦️35° 40% · 4pm 🌦️34° · 5pm 🌦️33° 40% · 6pm"), hourly);
  assert.ok(hourly.length <= CHAT_MAX_LENGTH);
  assert.ok(hourly.split(" · ").length >= 10, "about half a day");
  const week = await w.answer("u", "week 48909");
  assert.equal(week, "Lansing, MI 48909, the week (°F): Today ⛅45/31 · Mon 🌨️33/22 80% · Tue 🌦️48/35 60% · Wed ☀️30/18 · Thu 🌤️38/25 · Fri ☁️41/30 · Sat ⛈️55/40 90%");
  // !forecast is the week unless you ask for something else
  assert.equal(await w.answer("u", "48909", { mode: "week" }), week);
  assert.equal(await w.answer("u", "48909 tomorrow", { mode: "week" }), tomorrow);
});

test("!weather says when the forecast doesn't answer", async () => {
  const w = createWeather({ http: fakeHttp({ down: true }).http });
  await assert.rejects(w.answer("u", "48909"), /Daily API request limit/);
});

// ─── The chat command ───────────────────────────────────────────────────────
test("!weather, !forecast and !wx answer in chat", async () => {
  const said = [];
  const room = { talk: (t) => said.push(t), fitChat: (t) => t, weather: createWeather({ http: fakeHttp().http }) };
  const m = (command, args) => ({ chatData: { id: "u1" }, command, args, namebo: "Ann" });
  const tick = () => new Promise((r) => setTimeout(r, 20));
  roomCommands.weather(room, m("weather", "phoenix az"));
  await tick();
  roomCommands.forecast(room, m("forecast", "48909"));
  await tick();
  roomCommands.wx(room, m("wx", "tomorrow")); // your last place
  await tick();
  assert.equal(said.length, 3);
  assert.match(said.find((t) => t.startsWith("⛅ Phoenix")), /Phoenix, AZ: 41°F/);
  assert.ok(said.some((t) => t.startsWith("Lansing, MI 48909, the week")));
  assert.ok(said.some((t) => /tomorrow \(Mon Nov 30\)/.test(t)));

  const down = { talk: (t) => said.push(t), fitChat: (t) => t, weather: createWeather({ http: fakeHttp({ down: true }).http }) };
  const log = console.log;
  console.log = () => {};
  roomCommands.weather(down, m("weather", "48909"));
  await tick();
  console.log = log;
  assert.equal(said.at(-1), "The weather service isn't answering right now, Ann. Try again in a few minutes.");
});
