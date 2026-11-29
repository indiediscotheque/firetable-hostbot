// !weather: the weather now, tomorrow, the next hours or the week, for a US
// ZIP code or a city (lib/places.js reads the place and what's asked).
// Forecasts come from Open-Meteo (no key, worldwide), US alerts from the
// National Weather Service. °F in the US, °C elsewhere, unless asked.
// Places and forecasts are cached, so a room asking about the same town
// costs one lookup every few minutes, and each person's last place is
// remembered: "!weather tomorrow" after "!weather 48909" means Lansing.
"use strict";

var places = require("./places");
var CHAT_MAX_LENGTH = require("./text").CHAT_MAX_LENGTH;

var FORECAST = "https://api.open-meteo.com/v1/forecast";
var ALERTS = "https://api.weather.gov/alerts/active";
var FORECAST_TTL = 10 * 60 * 1000;
var CACHE_MAX = 300;
// Where people read °F and mph
var FAHRENHEIT = { US: 1, PR: 1, GU: 1, VI: 1, AS: 1, MP: 1, BS: 1, KY: 1, LR: 1, PW: 1, FM: 1, MH: 1, BZ: 1 };

var USAGE = "Weather: !weather 48909 or !weather phoenix az (or a city and country). Add tomorrow, hourly or week " +
  "(!weather week 48909), and c or f for the units. On its own, !weather is your last place.";

// WMO weather codes (Open-Meteo): words, the day's emoji, the night's
var CODES = {
  0: ["clear", "☀️", "🌙"], 1: ["mostly clear", "🌤️", "🌙"], 2: ["partly cloudy", "⛅", "☁️"], 3: ["cloudy", "☁️", "☁️"],
  45: ["fog", "🌫️"], 48: ["freezing fog", "🌫️"],
  51: ["light drizzle", "🌦️"], 53: ["drizzle", "🌦️"], 55: ["heavy drizzle", "🌧️"],
  56: ["freezing drizzle", "🧊"], 57: ["freezing drizzle", "🧊"],
  61: ["light rain", "🌦️"], 63: ["rain", "🌧️"], 65: ["heavy rain", "🌧️"],
  66: ["freezing rain", "🧊"], 67: ["heavy freezing rain", "🧊"],
  71: ["light snow", "🌨️"], 73: ["snow", "🌨️"], 75: ["heavy snow", "❄️"], 77: ["snow grains", "🌨️"],
  80: ["showers", "🌦️"], 81: ["showers", "🌧️"], 82: ["heavy showers", "🌧️"],
  85: ["snow showers", "🌨️"], 86: ["heavy snow showers", "❄️"],
  95: ["thunderstorms", "⛈️"], 96: ["thunderstorms with hail", "⛈️"], 99: ["thunderstorms with hail", "⛈️"]
};
var DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

function sky(code, night) {
  var c = CODES[code] || ["unknown", "🌡️"];
  return { words: c[0], emoji: night && c[2] ? c[2] : c[1] };
}
function isSnow(code) {
  return (code >= 71 && code <= 77) || code === 85 || code === 86;
}
function deg(n) {
  return Math.round(n) + "°";
}
// "2026-11-29T15:00" → "3pm"; "…T07:48" → "7:48am"
function clock(iso, withMinutes) {
  var h = Number(iso.slice(11, 13)), min = iso.slice(14, 16);
  var hour = (h % 12 || 12) + (withMinutes && min !== "00" ? ":" + min : "");
  return hour + (h < 12 ? "am" : "pm");
}
// "2026-11-30" → Mon (and "Mon Nov 30")
function weekday(date, long) {
  var d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)));
  return DAYS[d.getUTCDay()] + (long ? " " + MONTHS[d.getUTCMonth()] + " " + d.getUTCDate() : "");
}
function compass(degrees) {
  return COMPASS[Math.round(((degrees % 360) + 360) % 360 / 45) % 8];
}
function chance(pct, code) {
  return pct >= 20 ? ", " + pct + "% chance of " + (isSnow(code) ? "snow" : "rain") : "";
}

// The head, then as many parts as fit in a chat message, with " · " between
function fit(head, parts) {
  var out = head, sep = "";
  parts = parts.filter(Boolean);
  for (var i = 0; i < parts.length; i++) {
    var next = out + sep + parts[i];
    if (next.length > CHAT_MAX_LENGTH) break;
    out = next;
    sep = " · ";
  }
  return out.replace(/(?: · |: )$/, "");
}

function alertText(alerts) {
  if (!alerts.length) return "";
  return "⚠️ " + alerts.slice(0, 2).join(", ") + (alerts.length > 2 ? " +" + (alerts.length - 2) + " more" : "");
}

// The next sunrise or sunset after now
function sunNext(f) {
  var now = f.current.time, d = f.daily;
  if (now < d.sunrise[0]) return "sunrise " + clock(d.sunrise[0], true);
  if (now < d.sunset[0]) return "sunset " + clock(d.sunset[0], true);
  return d.sunrise[1] ? "sunrise " + clock(d.sunrise[1], true) : "";
}

function formatNow(place, f, alerts, u) {
  var c = f.current, d = f.daily, s = sky(c.weather_code, !c.is_day);
  var head = s.emoji + " " + place.label + ": " + deg(c.temperature_2m) + u.letter + " " + s.words +
    (Math.abs(c.apparent_temperature - c.temperature_2m) >= 3 ? ", feels like " + deg(c.apparent_temperature) : "");
  var wind = Math.round(c.wind_speed_10m) < 1 ? "calm" : "wind " + compass(c.wind_direction_10m) + " " + Math.round(c.wind_speed_10m) + " " + u.wind +
    (c.wind_gusts_10m - c.wind_speed_10m >= 8 ? ", gusts " + Math.round(c.wind_gusts_10m) : "");
  return fit(head + " · ", [alertText(alerts), wind, "humidity " + Math.round(c.relative_humidity_2m) + "%",
    "today " + deg(d.temperature_2m_max[0]) + "/" + deg(d.temperature_2m_min[0]) + chance(d.precipitation_probability_max[0], d.weather_code[0]),
    sunNext(f)]);
}

function formatTomorrow(place, f, alerts, u) {
  var d = f.daily, s = sky(d.weather_code[1]);
  var head = s.emoji + " " + place.label + " tomorrow (" + weekday(d.time[1], true) + "): " + s.words + ", high " +
    deg(d.temperature_2m_max[1]) + u.letter + ", low " + deg(d.temperature_2m_min[1]) + chance(d.precipitation_probability_max[1], d.weather_code[1]);
  return fit(head + " · ", [alertText(alerts), "wind up to " + Math.round(d.wind_speed_10m_max[1]) + " " + u.wind,
    "sunrise " + clock(d.sunrise[1], true) + ", sunset " + clock(d.sunset[1], true)]);
}

function formatHourly(place, f, alerts, u) {
  var h = f.hourly, start = h.time.indexOf(f.current.time.slice(0, 13) + ":00");
  if (start < 0) start = 0;
  var hours = [];
  for (var i = start; i < Math.min(h.time.length, start + 24); i++) {
    var p = h.precipitation_probability[i];
    hours.push((i === start ? "now" : clock(h.time[i])) + " " + sky(h.weather_code[i], !h.is_day[i]).emoji + deg(h.temperature_2m[i]) + (p >= 20 ? " " + p + "%" : ""));
  }
  return fit(place.label + " by the hour (" + u.temp + (alerts.length ? ", " + alertText(alerts) : "") + "): ", hours);
}

function formatWeek(place, f, alerts, u) {
  var d = f.daily, days = [];
  for (var i = 0; i < Math.min(7, d.time.length); i++) {
    var p = d.precipitation_probability_max[i];
    days.push((i ? weekday(d.time[i]) : "Today") + " " + sky(d.weather_code[i]).emoji + Math.round(d.temperature_2m_max[i]) + "/" + Math.round(d.temperature_2m_min[i]) + (p >= 20 ? " " + p + "%" : ""));
  }
  return fit(place.label + ", the week (" + u.temp + (alerts.length ? ", " + alertText(alerts) : "") + "): ", days);
}

var FORMATS = { now: formatNow, tomorrow: formatTomorrow, hourly: formatHourly, week: formatWeek };

// A Map that forgets its oldest entries past CACHE_MAX
function remember(map, key, value) {
  map.delete(key);
  map.set(key, value);
  if (map.size > CACHE_MAX) map.delete(map.keys().next().value);
  return value;
}

/**
 * @param {{http?: Function, now?: function(): number}} [deps]
 * @returns {{answer: function(string, string, Object=): Promise<string>, USAGE: string}}
 */
function createWeather(deps) {
  deps = deps || {};
  var http = deps.http || require("./http").http;
  var now = deps.now || Date.now;
  var finder = places.createPlaces({ http: http });
  var placeCache = new Map(), forecastCache = new Map(), lastPlace = new Map();

  function findPlace(query) {
    var key = query.toLowerCase();
    if (placeCache.has(key)) return Promise.resolve(placeCache.get(key));
    return finder.find(query).then(function(place) {
      return place ? remember(placeCache, key, place) : null;
    });
  }

  // Open-Meteo's forecast and (in the US) the weather service's alerts, cached together
  function forecast(place, units) {
    var key = place.lat.toFixed(3) + "," + place.lon.toFixed(3) + "," + units;
    var hit = forecastCache.get(key);
    if (hit && now() - hit.at < FORECAST_TTL) return hit.promise;
    var f = units === "f" ? "&temperature_unit=fahrenheit&wind_speed_unit=mph" : "&wind_speed_unit=kmh";
    var url = FORECAST + "?latitude=" + place.lat + "&longitude=" + place.lon + "&timezone=auto&forecast_days=8" + f +
      "&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,is_day" +
      "&hourly=temperature_2m,weather_code,precipitation_probability,is_day" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset,wind_speed_10m_max";
    var promise = Promise.all([
      http(url, { timeout: 10000 }).then(function(res) {
        if (!res.json || res.json.error || !res.json.current) throw new Error((res.json && res.json.reason) || "no forecast (" + res.status + ")");
        return res.json;
      }),
      /^(US|PR|GU|VI|AS|MP)$/.test(place.country) ? alertsFor(place) : Promise.resolve([])
    ]).then(function(both) { return { forecast: both[0], alerts: both[1] }; });
    remember(forecastCache, key, { at: now(), promise: promise });
    promise.catch(function() { forecastCache.delete(key); });
    return promise;
  }

  // Active warnings and advisories at the place (never stops the forecast)
  function alertsFor(place) {
    return http(ALERTS + "?point=" + place.lat.toFixed(4) + "," + place.lon.toFixed(4), {
      timeout: 6000, headers: { "User-Agent": "weather-chat-bot/1.0", Accept: "application/geo+json" }
    }).then(function(res) {
      var names = ((res.json && res.json.features) || []).map(function(a) { return a.properties && a.properties.event; }).filter(Boolean);
      return names.filter(function(n, i) { return names.indexOf(n) === i; });
    }, function() { return []; });
  }

  /**
   * The chat answer to "!weather <args>" from a person.
   * @param {string} userId - whose last place to use or remember
   * @param {string} args
   * @param {{mode?: string}} [opts] - the mode when args don't name one (!forecast: the week)
   */
  function answer(userId, args, opts) {
    var req = places.parseRequest(args);
    if (/^(help|\?)$/i.test(req.place)) return Promise.resolve(USAGE);
    var query = req.place || lastPlace.get(userId);
    if (!query) return Promise.resolve(USAGE);
    if (query.length > 80) return Promise.resolve("That's a long place name. " + USAGE);
    var mode = req.mode || (opts && opts.mode) || "now";
    return findPlace(query).then(function(place) {
      if (!place) return "I couldn't find \"" + query + "\". Try a ZIP code, or a city and state like !weather phoenix az.";
      remember(lastPlace, userId, query);
      var units = req.units || (FAHRENHEIT[place.country] ? "f" : "c");
      var u = units === "f" ? { temp: "°F", letter: "F", wind: "mph" } : { temp: "°C", letter: "C", wind: "km/h" };
      return forecast(place, units).then(function(r) {
        return FORMATS[mode](place, r.forecast, r.alerts, u);
      });
    });
  }

  return { answer: answer, USAGE: USAGE };
}

module.exports = { createWeather: createWeather };
