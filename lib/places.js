// Where "!weather …" means, and what it asks for: a US ZIP code or a city
// (with its state, spelled out or abbreviated, or a province or country), and
// now, tomorrow, the next hours or the week. "!weather tomorrow phoenix az",
// "!weather 48909 hourly", "!weather the week ahead in new york, ny".
// Places are found with Open-Meteo's geocoding (no key), ZIP codes with
// Zippopotam.us when Open-Meteo doesn't list them.
"use strict";

var GEOCODE = "https://geocoding-api.open-meteo.com/v1/search";
var ZIPPO = "https://api.zippopotam.us/us/";

var STATES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado",
  CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia",
  HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky",
  LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota",
  OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island",
  SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont",
  VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  PR: "Puerto Rico", GU: "Guam", VI: "U.S. Virgin Islands", AS: "American Samoa", MP: "Northern Mariana Islands"
};
// Territories are countries of their own to the geocoder
var TERRITORIES = { PR: 1, GU: 1, VI: 1, AS: 1, MP: 1 };
// "arizona", "ariz.", "az" → "AZ"
var STATE_CODES = {};
Object.keys(STATES).forEach(function(code) {
  STATE_CODES[code.toLowerCase()] = code;
  STATE_CODES[STATES[code].toLowerCase()] = code;
});
Object.assign(STATE_CODES, { "washington dc": "DC", "d.c.": "DC", "calif": "CA", "mass": "MA", "penn": "PA", "wash": "WA", "virgin islands": "VI", usvi: "VI" });

// Country words people type that aren't the country's own name or code
var COUNTRY_ALIASES = { uk: "gb", "united kingdom": "gb", britain: "gb", "great britain": "gb", usa: "us", "united states": "us", america: "us" };

// The words that pick what's asked for (the rest is the place)
var MODES = {
  now: "now", current: "now", currently: "now", today: "now", tonight: "now",
  tomorrow: "tomorrow", tmrw: "tomorrow", tmw: "tomorrow", tomorrows: "tomorrow",
  hourly: "hourly", hours: "hourly", hour: "hourly",
  week: "week", weekly: "week", "7day": "week", "7-day": "week", "7days": "week", forecast: "week", days: "week", extended: "week"
};
var UNITS = { c: "c", "°c": "c", celsius: "c", metric: "c", f: "f", "°f": "f", fahrenheit: "f", imperial: "f" };
// Little words around them ("the week ahead", "for tomorrow", "next 12 hours")
var FILLER = { the: 1, ahead: 1, "for": 1, "in": 1, next: 1, coming: 1, this: 1, at: 1, by: 1, of: 1 };

function clean(word) {
  return word.toLowerCase().replace(/[’']s$/, "");
}

/**
 * Splits "!weather" arguments into what's asked (mode, units) and the place.
 * Keywords are taken from either end, with the little words around them, so
 * a place like "The Dalles" keeps its "The".
 * @param {string} args
 * @returns {{mode: (string|null), units: (string|null), place: string}}
 */
function parseRequest(args) {
  var words = String(args || "").replace(/[!?;]+/g, " ")
    .replace(/\b\d{1,2}[- ]?days?\b/gi, "week") // "7 day", "10-day"
    .replace(/\b\d{1,2}[- ]?(?:hours?|hrs?)\b/gi, "hourly") // "next 12 hours"
    .trim().split(/\s+/).filter(Boolean);
  var mode = null, units = null, lastTaken = "";
  function keyword(w) {
    var k = clean(w).replace(/[.,]+$/, "");
    if (MODES[k]) { mode = mode || MODES[k]; return true; }
    if (UNITS[k]) { units = units || UNITS[k]; return true; }
    return false;
  }
  function strip(take) {
    // a run of keywords and little words at one end, if it has a keyword
    var run = [];
    while (words.length) {
      var w = take(), k = clean(w).replace(/[.,]+$/, "");
      if (MODES[k] || UNITS[k] || FILLER[k]) { run.push(w); lastTaken = w; continue; }
      put(w);
      break;
    }
    var found = run.filter(keyword).length;
    if (!found) while (run.length) put(run.pop());
    return found;
  }
  var put;
  put = function(w) { words.unshift(w); };
  // "week the dalles": a "the" just before the place is the place's own
  if (strip(function() { return words.shift(); }) && /^the$/i.test(lastTaken) && words.length) put(lastTaken);
  put = function(w) { words.push(w); };
  strip(function() { return words.pop(); });
  return { mode: mode, units: units, place: words.join(" ").replace(/^[,\s]+|[,\s]+$/g, "") };
}

/**
 * The ways a place could be read, most likely first: a ZIP code; a city and
 * a US state; the whole name; a name and a province or country.
 * @param {string} place
 * @returns {Array<{zip?: string, name?: string, state?: string, qualifier?: string}>}
 */
function readings(place) {
  var zip = place.match(/^(\d{5})(?:-\d{4})?$/);
  if (zip) return [{ zip: zip[1] }];
  var out = [];
  var comma = place.split(",").map(function(s) { return s.trim(); }).filter(Boolean);
  if (comma.length > 1) {
    var tail = comma.slice(1).join(" ");
    var stateAfterComma = STATE_CODES[tail.toLowerCase().replace(/\.$/, "")];
    out.push(stateAfterComma ? { name: comma[0], state: stateAfterComma } : { name: comma[0], qualifier: tail.toLowerCase() });
  }
  var words = place.replace(/,/g, " ").split(/\s+/).filter(Boolean);
  // longest state name first: "new york", "district of columbia"
  for (var n = Math.min(3, words.length - 1); n >= 1; n--) {
    var state = STATE_CODES[words.slice(-n).join(" ").toLowerCase().replace(/\.$/, "")];
    if (state) { out.push({ name: words.slice(0, -n).join(" "), state: state }); break; }
  }
  out.push({ name: words.join(" ") });
  for (var q = 1; q <= Math.min(3, words.length - 1); q++) {
    out.push({ name: words.slice(0, -q).join(" "), qualifier: words.slice(-q).join(" ").toLowerCase() });
  }
  // the same reading twice (a comma and its spaces) is looked up once
  var seen = {};
  return out.filter(function(r) {
    var key = JSON.stringify(r);
    return r.name !== "" && !seen[key] && (seen[key] = true);
  });
}

// Does a geocoding result match "ontario", "uk", "france", "fr"?
function matchesQualifier(res, qualifier) {
  var q = COUNTRY_ALIASES[qualifier] || qualifier;
  return [res.country_code, res.country, res.admin1, res.admin2].some(function(v) {
    return v && String(v).toLowerCase() === q;
  });
}

// Is a geocoding result in that US state? (Washington, D.C. is spelled a few ways)
function inState(res, code) {
  if (TERRITORIES[code]) return res.country_code === code;
  if (res.country_code !== "US") return false;
  if (res.admin1 === STATES[code]) return true;
  return code === "DC" && /columbia|d\.?c\.?$/i.test(res.admin1 || "");
}

// A geocoding result as the weather wants it
function toPlace(res, zip) {
  var state = Object.keys(STATES).find(function(code) { return inState(res, code); });
  var name = state === "DC" ? "Washington" : res.name;
  var label = name + (state ? ", " + state : res.country ? ", " + res.country : "");
  return {
    name: name, label: label + (zip ? " " + zip : ""), lat: res.latitude, lon: res.longitude,
    country: res.country_code || "", timezone: res.timezone || "auto"
  };
}

/**
 * @param {{http: Function}} deps
 * @returns {{find: function(string): Promise<Object|null>}}
 */
function createPlaces(deps) {
  var http = deps.http;

  function geocode(name, countryCode) {
    var url = GEOCODE + "?count=20&language=en&format=json&name=" + encodeURIComponent(name) + (countryCode ? "&countryCode=" + countryCode : "");
    return http(url, { timeout: 8000 }).then(function(res) {
      if (res.json && res.json.error) throw new Error(res.json.reason || "geocoding failed");
      return (res.json && res.json.results) || [];
    });
  }

  function byZip(zip) {
    return geocode(zip, "US").then(function(results) {
      var hit = results.find(function(r) { return (r.postcodes || []).indexOf(zip) >= 0; }) || results[0];
      if (hit) return toPlace(hit, zip);
      return http(ZIPPO + zip, { timeout: 8000 }).then(function(res) {
        var p = res.status === 200 && res.json && res.json.places && res.json.places[0];
        if (!p) return null;
        return {
          name: p["place name"], label: p["place name"] + ", " + p["state abbreviation"] + " " + zip,
          lat: Number(p.latitude), lon: Number(p.longitude), country: "US", timezone: "auto"
        };
      });
    });
  }

  function tryReading(r) {
    if (r.zip) return byZip(r.zip);
    if (r.state) {
      return geocode(r.name, TERRITORIES[r.state] ? r.state : "US").then(function(results) {
        var hit = results.find(function(x) { return inState(x, r.state); });
        return hit ? toPlace(hit) : null;
      });
    }
    return geocode(r.name).then(function(results) {
      var hit = r.qualifier ? results.find(function(x) { return matchesQualifier(x, r.qualifier); }) : results[0];
      return hit ? toPlace(hit) : null;
    });
  }

  /** The first reading of the place that names somewhere, or null. */
  function find(place) {
    var list = readings(place).slice(0, 5);
    var i = 0;
    function next() {
      if (i >= list.length) return Promise.resolve(null);
      return tryReading(list[i++]).then(function(hit) { return hit || next(); });
    }
    return next();
  }

  return { find: find };
}

module.exports = { createPlaces: createPlaces, parseRequest: parseRequest, readings: readings, STATES: STATES };
