// The tracks themselves: flagging broken ones, tempo (BPM), mods' tag fixes and
// review, and the song's play history.
// Each command is function(room, m): room is app.js's room (lib/commands.js),
// m the message: {chatData, command, args, sender, senderIsMod, senderIsSupermod, namebo}.
"use strict";

// !flag
function flag(room, m) {
  var args = m.args, senderIsMod = m.senderIsMod;
  if (senderIsMod) {
    // do the flag thing
    var code = 0;
    if (args == "broken" || args == "8") {
      code = 8;
    } else if (args == "bitrate" || args == "quality" || args == "incomplete" || args == "9") {
      code = 9;
    } else if (args == "offtheme" || args == "10") {
      code = 10;
    }

    if (room.song && room.song.cid && room.currentListRef()) {
      if (code) {
        var flag = {
          date: Date.now(),
          code: code
        };
        room.queueRef.orderByChild('cid').equalTo(room.song.cid).once("value")
          .then(function(snapshot) {
            var data = snapshot.val();
            if (data) {
              for (var key in data) {
                if (data[key].type == room.song.type) {
                  room.queueRef.child(key + "/flagged").set(flag);
                }
              }
            }
            room.talk(":triangular_flag_on_post: FLAGGED (CODE " + code + ")");
          });
      } else {
        room.talk("Please specify a valid flag reason (ex: !flag broken, !flag offtheme, !flag quality)");
      }
    } else {
      room.talk("I just reloaded... I don't remember where in the DJ's lists I got this from.");
    }
  }
}

// !flagplay
function flagplay(room, m) {
  var args = m.args, senderIsMod = m.senderIsMod;
  // Flag a track from Recent: !flagplay <songHistory id> <reason>.
  // Marks it in every list of the DJ who played it.
  if (senderIsMod) {
    var fp = (args || "").trim().split(/\s+/);
    var fpCode = room.flagCodeFor(fp[1]);
    if (!fp[0] || !fpCode) {
      room.talk("Use !flagplay <play> <broken|quality|offtheme>");
    } else {
      room.firebase.database().ref("songHistory/" + fp[0]).once("value").then(function(snap) {
        var play = snap.val();
        if (!play || !play.djid || !play.cid) return room.talk("I can't find that play anymore.");
        return room.flagTrackForDJ(play.djid, play.cid, play.type, { date: Date.now(), code: fpCode }).then(function(n) {
          room.talk(n ? ":triangular_flag_on_post: FLAGGED " + play.artist + " - " + play.title + " (CODE " + fpCode + ")"
                 : "That track isn't in " + play.dj + "'s playlists anymore.");
        });
      }).catch(function(err) {
        console.log("flagplay error:", err);
      });
    }
  }
}

// !bpm
function bpm(room, m) {
  var chatData = m.chatData, args = m.args;
  if (!room.song || !room.song.cid) {
    room.talk("Nothing's playing.");
  } else if (!args) {
    room.talk(room.song.bpm ? "This track is about " + room.song.bpm + " BPM" + (room.song.bpmSrc === "manual" ? " (set by hand)." : ".") : "I don't know this one's tempo. The DJ or a mod can set it with `!bpm 128`.");
  } else {
    var u = room.users[chatData.id] || {};
    var newBpm = Math.round(Number(String(args).trim()) * 10) / 10;
    if (!(chatData.id === room.song.djid || u.mod || u.supermod)) {
      room.talk("Only the DJ or a mod can set the tempo.");
    } else if (!(newBpm >= room.BPM_MIN && newBpm <= room.BPM_MAX)) {
      room.talk("Give me a number between " + room.BPM_MIN + " and " + room.BPM_MAX + ", like `!bpm 128`.");
    } else {
      room.firebase.database().ref("bpm/" + room.bpmKey(room.song.type, room.song.cid)).set({ bpm: newBpm, src: "manual", by: chatData.id, at: Date.now() });
      room.setSongBpm(room.song.started, newBpm, "manual");
      room.talk("Got it: " + newBpm + " BPM.");
    }
  }
}

// !fixtags
function fixtags(room, m) {
  var args = m.args, senderIsMod = m.senderIsMod, namebo = m.namebo;
  if (!senderIsMod) {
    room.talk("Only mods can fix tags, " + namebo + ". Ask a mod to fix this one.");
  } else if (!room.song || !room.song.cid) {
    room.talk("Nothing's playing.");
  } else if (args) {
    // split on the FIRST " - " only, so "Song - Live" titles stay whole
    var sep = args.indexOf(' - ');
    if (sep < 1 || !args.slice(sep + 3).trim()) {
      //bad format
      room.talk("what");
    } else {
      var newartist = args.slice(0, sep).trim().replace(/&amp;/g, '&');
      var newtitle = args.slice(sep + 3).trim().replace(/&amp;/g, '&');
      room.gts.fixTags(room.song, room.currentListRef(), newartist, newtitle, namebo);
      room.talk("ok. updating tags to artist: `" + newartist + "` and title: `" + newtitle + "`. thank you.")
    }

  } else {
    room.talk("update current tags with `!fixtags artist - title` and refer to Rohn Standard Notation if unsure. thanks!");
  }
}

// !plays, !firstplay
function plays(room, m) {
  room.playsReply();
}

// !review
function review(room, m) {
  var senderIsMod = m.senderIsMod, namebo = m.namebo;
  if (!senderIsMod) room.talk("Only mods can sort out tags, " + namebo + ".");
  else room.tagReview.next();
}

// !same, !different
function sameOrDifferent(room, m) {
  var command = m.command, args = m.args, senderIsMod = m.senderIsMod, namebo = m.namebo;
  if (!senderIsMod) room.talk("Only mods can sort out tags, " + namebo + ".");
  else room.tagReview.answer(args, command == "same" ? "merge" : "separate", namebo);
}

// ─── !release: the playing song's original release (lib/release.js) ──────────
var releaseParse = require("../release-parse");
var releaseInfo = require("../release");
var RELEASE_FIELDS = { year: "y", album: "alb", label: "l", cat: "cat", catalog: "cat", country: "cc" };
var SOURCE_NAMES = { mb: "MusicBrainz", discogs: "Discogs", apple: "Apple Music", yt: "YouTube Music", ytby: "YouTube Music", mod: "a mod" };

/** What !release says: the release line (its artist's flag first), and where it came from. */
function releaseWords(info, artist) {
  var shown = releaseInfo.shown(info, artist);
  if (!shown || !(shown.y || shown.l || shown.alb)) return info && info.none ? "I couldn't find this one's original release anywhere. Mods can add it: !release year 2008, !release label Modular." : "I haven't looked this one up yet.";
  var from = [info.ys, info.ls].filter(Boolean).map(function(x) { return SOURCE_NAMES[x] || x; });
  if (info.fix && FIX_FIELDS.some(function(f) { return f in info.fix; })) from.push("a mod");
  else if (artist && artist.fix && artist.fix.cc) from.push("a mod");
  return releaseParse.line(shown) + (from.length ? " (from " + Array.from(new Set(from)).join(" and ") + ")" : "") + ".";
}
var FIX_FIELDS = ["y", "alb", "l", "cat"];

/** "!release year 2008", "!release 2008", "!release label Modular", "!release country au": the field and its value, or an error. */
function releaseFix(args) {
  var m = /^(year|album|label|cat|catalog|country)\s+(.+)$/i.exec(args) || (/^(\d{4})$/.test(args) ? [args, "year", args] : null);
  if (!m) return { error: "Like this: !release year 2008, !release album In Ghost Colours, !release label Modular Recordings, !release cat MODCD050, !release country AU (for every song by the artist), or !release again." };
  var field = RELEASE_FIELDS[m[1].toLowerCase()], value = m[2].trim();
  if (/^(none|clear|-)$/i.test(value)) return { field: field, value: null };
  if (field === "y" && !(/^\d{4}$/.test(value) && Number(value) >= 1900 && Number(value) <= new Date().getFullYear())) return { error: "A year like 2008." };
  if (field === "cc" && !/^[a-z]{2}$/i.test(value)) return { error: "A country's two letters, like AU or GB." };
  return { field: field, value: field === "y" ? Number(value) : field === "cc" ? value.toUpperCase() : value.slice(0, field === "cat" ? 24 : 120) };
}

/** A mod's correction: the artist's country for all their songs (lib/artist-country.js), anything else for this song. */
function saveReleaseFix(room, rel, song, id, fix, by) {
  if (fix.field === "cc") return rel.correctCountry(song.artist, fix.value, by);
  return room.firebase.database().ref("releaseInfo/" + id).child("fix/" + fix.field).set(fix.value);
}

// !release: the original release of the song playing (album, label, catalog
// number, year, its artist's country) and where it came from. Mods correct a
// field (!release label Modular Recordings; !release country AU goes for
// every song by the artist), and !release again looks it up again; a mod's
// correction is never looked up over.
function release(room, m) {
  var song = room.song, rel = room.release;
  if (!song || !song.cid || !rel) return room.talk("Nothing's playing.");
  var args = String(m.args || "").trim();
  var words = function(id) {
    return Promise.all([rel.read(id), rel.artist(song.artist)]).then(function(got) { return { info: got[0], text: releaseWords(got[0], got[1]) }; });
  };
  rel.trackOf(song.type + "" + song.cid).then(function(id) {
    if (!args || !m.senderIsMod) return words(id).then(function(w) { room.talk(w.text); });
    if (/^again$/i.test(args)) return rel.lookupAgain(song).then(function(info) { rel.publish(song, info); return words(id); }).then(function(w) { room.talk("Looked again: " + w.text); });
    var fix = releaseFix(args);
    if (fix.error) return room.talk(fix.error);
    return saveReleaseFix(room, rel, song, id, fix, (m.chatData && m.chatData.id) || m.namebo).then(function() { return words(id); }).then(function(w) {
      rel.publish(song, w.info);
      var every = fix.field === "cc" ? " The flag goes for every song by " + (song.artist || "the artist") + "." : "";
      room.talk("Saved: " + w.text + every);
    });
  }).catch(function(err) { room.talk("That didn't save (" + (err && err.message) + ")."); });
}

module.exports = {
  release: release,
  flag: flag,
  flagplay: flagplay,
  bpm: bpm,
  fixtags: fixtags,
  plays: plays,
  firstplay: plays,
  review: review,
  same: sameOrDifferent,
  different: sameOrDifferent
};
