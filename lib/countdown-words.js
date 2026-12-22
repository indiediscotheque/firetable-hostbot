// What the bot says in chat about the year-end countdown (lib/countdown.js):
// the reminders, holding the decks, each song as it starts, the top 10,
// number one, and !countdown. Pure: plan in, words out.
"use strict";
var CHAT_MAX_LENGTH = require("./text").CHAT_MAX_LENGTH;
var withListeners = require("./countdown-lfm").withListeners;

/** "4:55 PM" in the countdown's time zone. */
function clock(ms, tz) {
  return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz || "UTC" });
}

/** "Eastern time" from "America/Detroit" (or "America/New_York"); a zone with no such name by its city ("Berlin time") */
function zoneName(tz) {
  try {
    var part = new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC", timeZoneName: "longGeneric" }).formatToParts(new Date())
      .filter(function(p) { return p.type === "timeZoneName"; })[0];
    var m = part && /^([A-Z][a-z]+) (?:Standard |Daylight )?Time$/.exec(part.value);
    if (m) return m[1] + " time";
  } catch (e) { /* an older clock: the city */ }
  var city = String(tz || "UTC").split("/").pop().replace(/_/g, " ");
  return city === "UTC" ? "UTC" : city + " time";
}

/** "2 hours", "45 minutes", "1 hour 20 minutes" */
function span(ms) {
  var mins = Math.max(1, Math.round(ms / 60000));
  var h = Math.floor(mins / 60), m = mins % 60;
  var hs = h ? h + (h === 1 ? " hour" : " hours") : "";
  var ms2 = m ? m + (m === 1 ? " minute" : " minutes") : "";
  return [hs, ms2].filter(Boolean).join(" ");
}

/** The earliest year on the list ("since 2012"). */
function since(p) {
  var y = p.list.reduce(function(min, i) { return i.y0 && i.y0 < min ? i.y0 : min; }, 9999);
  return y < 9999 ? y : null;
}

/** "the 100 songs this room has loved most since 2012" */
function what(p) {
  var s = since(p);
  return "the " + p.size + " songs this room has loved most" + (s ? " since " + s : "");
}

/** The time number one plays: "at midnight", or a rehearsal's time. */
function oneAt(p) {
  return p.rehearsal ? "at " + clock(p.midnight, p.tz) : "at midnight";
}

/** A song's movement since last year, in a few characters (nothing in the first year or a rehearsal). */
function moved(p, item) {
  if (p.first || p.rehearsal || item.move == null) return "";
  if (item.move === "new") return "🆕 new entry";
  if (item.move === "re") return "back on the list";
  if (item.move > 0) return "▲" + item.move + " from #" + item.last;
  if (item.move < 0) return "▼" + (-item.move) + " from #" + item.last;
  return "same place as last year";
}

/** A reminder before the countdown, `left` ms before it starts. */
function reminder(p, left, holdMin) {
  var at = clock(p.start, p.tz) + " " + zoneName(p.tz);
  if (p.rehearsal) return ":construction: Rehearsal: a " + p.size + "-song countdown starts in " + span(left) + " (" + clock(p.start, p.tz) + "), number one " + oneAt(p) + ".";
  if (left > 12 * 3600000) return ":calendar: Tomorrow on New Year's Eve: " + p.name + ", " + what(p) + ", counted down live from " + at + ", with number one at midnight.";
  return ":hourglass_flowing_sand: " + p.name + " starts in " + span(left) + " (" + at + "), with number one at midnight. I'll hold the decks for it from " + clock(p.start - holdMin * 60000, p.tz) + ".";
}

/** Holding the decks. */
function holding(p, playing) {
  return ":lock: " + p.name + " starts in a few minutes, so I'm holding the decks until number one plays " + oneAt(p) + "." +
    (playing ? " " + playing + " finishes this song." : "") + " Thanks for keeping the room going!";
}

/** The countdown starts. */
function starting(p) {
  if (p.rehearsal) return ":construction: Rehearsal starting: " + p.size + " songs, number one " + oneAt(p) + ".";
  return ":rotating_light: " + p.name + " starts now: " + what(p) + ", counted down to number one at midnight. " +
    "Every DJ who ever played a song is one vote for it.";
}

/**
 * The first of `lines` that fits in a chat message with the song's page in the
 * room's Last.fm profile after it (the site shows that address as "our plays on
 * Last.fm"); the first line alone when there's no page, or none fits whole.
 */
function linked(item, sep, lines) {
  if (!item.url) return lines[0];
  var fit = lines.map(function(line) { return line + sep + item.url; }).filter(function(all) { return all.length <= CHAT_MAX_LENGTH; });
  return fit[0] || lines[0];
}

/** A song starting. */
function song(p, item) {
  if (item.rank === 1) {
    var one = ":trophy: Number one" + (p.rehearsal ? " (rehearsal)" : " in " + p.name + " for " + p.year) + ": " + item.a + " - " + item.t + "!" +
      (p.rehearsal ? "" : " Happy New Year!") + " The decks are open";
    return linked(item, " ", [one + ": hop on and play after this one.", one + "!",
      ":trophy: Number one: " + item.a + " - " + item.t + "!" + (p.rehearsal ? "" : " Happy New Year!")]);
  }
  var top = item.rank === 10 && p.size > 10 ? ":star2: The top 10 starts now!\n" : "";
  var line = function(move, why) { return top + ["#" + item.rank, item.a + " - " + item.t, move, why].filter(Boolean).join(" · "); };
  var move = moved(p, item);
  // too long with its page: Last.fm's listeners go first, then why it's there, then its movement
  return linked(item, " · ", [line(move, item.why), line(move, withListeners(item.why, 0)), line(move, ""), line("", "")]);
}

/** A bonus song: one that just missed the list, filling a gap. */
function bonus(item) {
  return linked(item, " · ", ["Bonus: one that just missed the list, at #" + item.rank + " · " + item.a + " - " + item.t]);
}

/** Someone tried to hop on (or skip) while the decks are held. */
function held(p, name) {
  return "The decks are held for " + p.name + " until number one plays " + oneAt(p) + (name ? ", " + name : "") + ". Hop on right after!";
}

/** !countdown */
function status(p, now, live) {
  if (!p) return "The year-end countdown is put together in December.";
  if (p.status === "done") return p.name + " is done for " + p.year + ". See you next New Year's Eve!";
  if (p.status === "stopped") return p.name + " was stopped.";
  if (!live) {
    return p.name + ": " + what(p) + ", counted down " + (p.rehearsal ? "today" : "on New Year's Eve") + " from " + clock(p.start, p.tz) + " " + zoneName(p.tz) +
      ", number one " + oneAt(p) + (now < p.start ? " (in " + span(p.start - now) + ")" : "") + ".";
  }
  var next = p.size - p.pos;
  return p.name + " is on: " + (p.pos ? "#" + (next + 1) + " just played" : "starting") + ", number one " + oneAt(p) + ", in " + span(p.midnight - now) + ".";
}

module.exports = {
  clock: clock, zoneName: zoneName, span: span, since: since, moved: moved, reminder: reminder, holding: holding, starting: starting,
  song: song, bonus: bonus, held: held, status: status
};
