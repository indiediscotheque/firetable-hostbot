#!/usr/bin/env node
// Connect the bot to the room's Last.fm account, once per API key, so it can
// scrobble the room's plays (lib/lastfm.js). Run it anywhere with a browser
// at hand (your own computer, or the bot's server and a browser elsewhere):
//
//   node tools/lastfm-auth.js                     (the key and secret in .env)
//   node tools/lastfm-auth.js <api key> <secret>  (a new key, before .env has it)
//
// It opens Last.fm's "allow access" page; sign in as the room's account
// (LASTFM_USERNAME) and allow it. It then prints the lines for the bot's .env.
// A session key never expires; a new API key needs a new one. Nothing is
// sent anywhere but Last.fm.
"use strict";
var path = require("path");
var { execFile } = require("child_process");
var text = require("../lib/text");

var API = "https://ws.audioscrobbler.com/2.0/";
var WAIT_MS = 3000;
var GIVE_UP_MS = 15 * 60000; // Last.fm's token lasts an hour; this is plenty

/** Last.fm's api_sig: params sorted by name, name+value joined, the secret, MD5'd. */
function sign(params, secret) {
  return text.md5(Object.keys(params).sort().map(function(k) { return k + params[k]; }).join("") + secret);
}

/**
 * One signed auth call (auth.getToken, auth.getSession): free without Pro.
 * @returns {Promise<any>} Last.fm's answer; an error answer is thrown, with its code
 */
async function signedCall(params, key, secret, fetcher) {
  var p = Object.assign({}, params, { api_key: key });
  p.api_sig = sign(p, secret);
  p.format = "json"; // never signed
  var res = await (fetcher || fetch)(API + "?" + new URLSearchParams(p).toString(), { headers: { "User-Agent": "firetable-hostbot/lastfm-auth" } });
  var j = await res.json().catch(function() { return null; });
  if (!j) throw new Error("Last.fm answered " + res.status);
  if (j.error) throw Object.assign(new Error(j.message || "Last.fm error " + j.error), { code: j.error });
  return j;
}

/** The page where the room's account allows the key. */
function allowUrl(key, token) {
  return "https://www.last.fm/api/auth/?" + new URLSearchParams({ api_key: key, token: token }).toString();
}

/**
 * Ask for a token, have it allowed, and swap it for a session key: Last.fm
 * says 14 ("not authorised yet") until the page above is answered.
 * @returns {Promise<{name: string, key: string}>}
 */
async function connect(key, secret, opts) {
  var o = opts || {};
  var token = (await signedCall({ method: "auth.getToken" }, key, secret, o.fetcher)).token;
  (o.show || function() {})(allowUrl(key, token));
  var until = Date.now() + (o.giveUpMs || GIVE_UP_MS);
  for (;;) {
    try {
      var j = await signedCall({ method: "auth.getSession", token: token }, key, secret, o.fetcher);
      return { name: j.session.name, key: j.session.key };
    } catch (e) {
      if (e.code !== 14 || Date.now() > until) throw e;
    }
    await new Promise(function(r) { setTimeout(r, o.waitMs != null ? o.waitMs : WAIT_MS); });
  }
}

function settings() {
  try { process.loadEnvFile(path.join(__dirname, "..", ".env")); } catch (e) { /* none: the arguments, then */ }
  return {
    key: process.argv[2] || process.env.LASTFM_APIKEY,
    secret: process.argv[3] || process.env.LASTFM_SECRET,
    user: process.env.LASTFM_USERNAME
  };
}

function open(url) {
  console.log("Opening Last.fm. Sign in as the room's account and press \"Yes, allow access\".\nIf it doesn't open, paste this into your browser:\n\n" + url + "\n\nWaiting for Last.fm...");
  var opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  execFile(opener, [url], function() { /* the link above works too */ });
}

async function main() {
  var s = settings();
  if (!s.key || !s.secret) {
    console.log("usage: node tools/lastfm-auth.js [<api key> <shared secret>]\n(without them, LASTFM_APIKEY and LASTFM_SECRET from .env; see the README, \"last.fm\")");
    process.exitCode = 1;
    return;
  }
  try {
    var got = await connect(s.key, s.secret, { show: open });
    if (s.user && got.name.toLowerCase() !== s.user.toLowerCase()) {
      console.log("\nThat was " + got.name + ", not " + s.user + ": the bot would scrobble to " + got.name + ". Sign out of Last.fm, then run this again signed in as " + s.user + ".");
      process.exitCode = 1;
      return;
    }
    console.log("\nConnected as " + got.name + ". Put these in the bot's .env (replacing the old ones), then restart it:\n");
    if (process.argv[2]) console.log("LASTFM_APIKEY=" + s.key + "\nLASTFM_SECRET=" + s.secret);
    console.log("LASTFM_SESSIONKEY=" + got.key);
    if (!s.user) console.log("LASTFM_USERNAME=" + got.name);
    console.log("");
  } catch (e) {
    console.log("Not connected: " + e.message + (e.code === 14 ? " (access wasn't allowed in time; run this again)" : ""));
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { sign: sign, signedCall: signedCall, allowUrl: allowUrl, connect: connect };
