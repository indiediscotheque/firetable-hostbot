// A copy on disk of something the bot read from the database, so a restart
// (one on every merge, scripts/auto-update.sh) doesn't download it again.
//
// What it costs: nothing from the database. Each copy is one JSON file in
// CACHE_DIR (default cache/ beside app.js), with the database's address in
// it: a copy made from another database (a test one) is never used. Whoever
// uses one decides when it's still good (a hash or a stamp the database
// holds, read instead of the whole thing): lib/discover-play.js,
// lib/release-pass.js and app.js's daily jobs.
"use strict";
var fs = require("fs");
var path = require("path");

/**
 * @param {Object} opts
 * @param {Object<string, string|undefined>} [opts.env] - CACHE_DIR, FIREBASE_DB
 * @param {string} [opts.file] - the file's full path (else <CACHE_DIR>/<name>.json)
 * @param {string} [opts.name]
 * @param {number} [opts.version] - raise when what's kept changes shape
 * @param {function(...*): void} [opts.log]
 * @returns {{read: function(): *, write: function(*): Promise<boolean>, file: string|null}}
 *   read(): what was written last (undefined when there's none, or it's from
 *   another database or version); write(value): keeps it (resolves false
 *   when the disk refused, which only costs a read after the next restart)
 */
function createDiskCopy(opts) {
  opts = opts || {};
  var env = opts.env || {};
  var file = opts.file || (opts.name ? path.join(env.CACHE_DIR || path.join(__dirname, "..", "cache"), opts.name + ".json") : null);
  var source = String(env.FIREBASE_DB || "");
  var version = opts.version || 1;
  var log = opts.log || function() {};
  var warned = false;
  var queue = Promise.resolve(true);
  return {
    file: file,
    read: function() {
      if (!file) return undefined;
      try {
        var kept = JSON.parse(fs.readFileSync(file, "utf8"));
        return kept && kept.v === version && kept.source === source ? kept.value : undefined;
      } catch (e) {
        return undefined;
      }
    },
    write: function(value) {
      if (!file) return Promise.resolve(false);
      var text = JSON.stringify({ v: version, source: source, value: value });
      // one at a time, each to a file of its own first, so a crash never leaves half a copy
      queue = queue.then(function() {
        var tmp = file + "." + process.pid + ".tmp";
        return fs.promises.mkdir(path.dirname(file), { recursive: true })
          .then(function() { return fs.promises.writeFile(tmp, text); })
          .then(function() { return fs.promises.rename(tmp, file); })
          .then(function() { return true; }, function(err) {
            if (!warned) log("disk copy: couldn't keep " + file + " (" + (err && err.message) + "); the next restart reads it from the database");
            warned = true;
            return false;
          });
      });
      return queue;
    }
  };
}

/**
 * The version of some of the bot's own code: a hash of lib/<name>.js for each
 * name, so a copy made by other code can be told apart.
 * @param {string[]} names
 * @returns {string}
 */
function codeVersion(names) {
  var h = require("crypto").createHash("sha1");
  names.forEach(function(n) {
    try { h.update(fs.readFileSync(path.join(__dirname, n + ".js"))); } catch (e) { h.update("-" + n); }
  });
  return h.digest("hex").slice(0, 12);
}

module.exports = { createDiskCopy: createDiskCopy, codeVersion: codeVersion };
