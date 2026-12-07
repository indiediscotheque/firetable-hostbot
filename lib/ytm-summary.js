// What a sync of the YOUTUBE MUSIC playlist did (lib/ytmsync.js), in words:
// the log's sentence or two (summary), and one chat line (brief).
"use strict";

function plural(n, one, many) {
  return n + " " + (n === 1 ? one : many || one + "s");
}

/** What a sync did, in a sentence or two. */
function summary(s) {
  if (!s) return "no sync has run yet.";
  if (s.failed) return "stopped before changing anything: " + s.stopped + ".";
  var out = plural(s.tracks, "track") + " checked" + (s.created ? " (new playlist)" : "") +
    "; " + plural(s.replaced, "broken track") + " replaced" + fromText(s.from) +
    (s.noMatch ? ", " + s.noMatch + " with no match yet (kept" + (s.flagged ? ", " + s.flagged + " newly flagged" : "") + ")" : "") +
    (s.unflagged ? "; " + plural(s.unflagged, "track") + " that play again unflagged" : "") +
    "; " + plural(s.added, "new song") + " from " + plural(s.sources, "year playlist") +
    (s.mixed ? " (" + s.mixed + " DJ-mixed skipped)" : "") +
    (s.upgraded || s.videosLeft ? "; " + plural(s.upgraded || 0, "video") + " swapped for YouTube Music tracks" +
      (s.videosLeft ? " (" + s.videosLeft + " with none yet)" : "") : "") +
    "; " + plural(s.duplicates, "duplicate") + " removed" +
    (s.named ? "; " + plural(s.named, "artist") + " filled in" : "") +
    (s.shuffled ? "; shuffled " + s.shuffled : "; " + s.total + " tracks now") +
    "; " + plural(s.units || 0, "YouTube API unit");
  if (s.sourceErrors) out += "; " + plural(s.sourceErrors, "playlist") + " couldn't be read";
  if (s.lookupNotes && s.lookupNotes.length) out += "; " + s.lookupNotes.join("; ");
  if (s.stopped) out += "; " + s.stopped;
  return out + ".";
}

var FROM_NAMES = { room: "room history", library: "year playlists", twin: "Song / Video toggles", ytm: "YouTube Music", lists: "YouTube playlists",
  web: "YouTube", artist: "artist pages", album: "album pages", api: "paid search" };
function fromText(from) {
  var parts = Object.keys(FROM_NAMES).filter(function(k) { return from && from[k]; }).map(function(k) { return from[k] + " " + FROM_NAMES[k]; });
  return parts.length ? " (found in " + parts.join(", ") + ")" : "";
}

/** What a sync did, short enough for one chat line: the numbers that matter first. */
function brief(s) {
  if (!s) return "no sync has run yet.";
  if (s.failed) return "stopped before changing anything: " + s.stopped + ".";
  var out = [plural(s.replaced, "broken track") + " replaced"];
  if (s.noMatch) out.push(s.noMatch + " still broken");
  if (s.unflagged) out.push(s.unflagged + " unflagged (play again)");
  if (s.upgraded) out.push(plural(s.upgraded, "video") + " → YouTube Music");
  if (s.videosLeft) out.push(plural(s.videosLeft, "video") + " waiting");
  out.push(s.added + " new");
  if (s.duplicates) out.push(plural(s.duplicates, "duplicate") + " removed");
  out.push(s.total + " tracks");
  var tail = s.stopped ? " Stopped early: " + s.stopped + "." : "";
  return out.join(", ") + "." + tail;
}

module.exports = { summary: summary, brief: brief, plural: plural };
