// Does YouTube tell this server about its AI label? Run it on the bot's server
// with a video that shows "Made with AI" in its description on youtube.com:
//   node tools/ai-label.js <video id or address> [more...]
"use strict";
var label = require("../lib/ai-label").createAiLabel({ http: require("../lib/http").http });

var ids = process.argv.slice(2).map(function(a) {
  var m = /(?:[?&]v=|youtu\.be\/|\/shorts\/|^)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/.exec(a);
  return m ? m[1] : null;
});
if (!ids.length || ids.indexOf(null) !== -1) {
  console.log("Use: node tools/ai-label.js <video id or address> [more...]");
  process.exitCode = 1;
} else {
  ids.reduce(function(p, id) {
    return p.then(function() { return label.ask(id); }).then(function(yes) {
      console.log(id + ": " + (yes ? "made with AI (won't play)" : yes === null ? "YouTube didn't say (it would play)" : "no AI label (plays)"));
    }, function(err) {
      console.log(id + ": couldn't ask (" + err.message + ")");
      process.exitCode = 1;
    });
  }, Promise.resolve());
}
