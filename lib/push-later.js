// A push held a moment for someone who looked present when it came.
//
// On a computer the site reports a hidden tab as away only once it has
// stayed hidden a minute (firetable-user js/state.js: every report reaches
// every browser, and the database bills each), and the idle timer reports
// after a stretch with no mouse or keys. Either way the person stopped
// looking about a minute before "away" arrives. So a mention to someone
// who's still shown present isn't dropped: it's checked again after
// GRACE_MS, and sent if by then they're away and stopped looking before it
// came (their away's "since", less the minute, is no later than the
// mention). Someone who was really there and left afterwards isn't pushed,
// as before.
"use strict";

var GRACE_MS = 75 * 1000; // the site's minute, and time for its report to arrive
var LAG_MS = 65 * 1000;   // how long before "since" they stopped looking (the minute, and slack)

/**
 * @param {Object} deps
 * @param {function(): Object} deps.users - members as the bot has them (users/)
 * @param {function(string, Object, Object): Promise<number>} deps.send - push.toUser
 * @param {function(): number} deps.now - the database's clock
 * @param {function(Function, number): *} [deps.setTimeout]
 */
function createPushLater(deps) {
  var later = deps.setTimeout || setTimeout;
  return {
    /** Check again in a moment; resolves 0 now (nothing sent yet). */
    hold: function(uid, message, opts) {
      if (opts && opts.later === false) return Promise.resolve(0);
      var at = deps.now();
      var t = later(function() {
        var u = deps.users()[uid];
        var idle = u && u.idle;
        if (!idle || idle.isIdle !== true || !(Number(idle.since) - LAG_MS <= at)) return;
        deps.send(uid, message, Object.assign({}, opts, { later: false }));
      }, GRACE_MS);
      if (t && t.unref) t.unref();
      return Promise.resolve(0);
    }
  };
}

module.exports = { createPushLater: createPushLater, GRACE_MS: GRACE_MS, LAG_MS: LAG_MS };
