// The theme vote (lib/themevote.js): a minute to say 1, and 4 votes set it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createThemeVote, REQUIRED, VOTE_MS } = require("../lib/themevote.js");

function setup(theme) {
  const said = [], timers = [];
  const room = { theme, talk: (t) => said.push(t), setTheme: (t) => { room.theme = t; } };
  const vote = createThemeVote(room, { setTimeout: (fn, ms) => timers.push({ fn, ms }) });
  return { vote, room, said, timers };
}

test("themevote: four votes in the minute set the theme", () => {
  const s = setup("Indie");
  s.vote.go("Disco", "Ana");
  assert.equal(s.vote.active, true);
  assert.match(s.said[0], /Ana wants to change the theme to 'Disco'\. Needs 4 vote\(s\)/);
  assert.equal(s.timers[0].ms, VOTE_MS);
  for (let i = 0; i < REQUIRED; i++) s.vote.params.votes["u" + i] = 1;
  s.timers[0].fn();
  assert.equal(s.room.theme, "Disco");
  assert.equal(s.said[1], "4 vote(s). The theme is now Disco!");
  assert.deepEqual([s.vote.active, s.vote.params], [false, null]);
});

test("themevote: too few votes keep the theme there is, or none", () => {
  const s = setup("Indie");
  s.vote.go("Disco", "Ana");
  s.vote.params.votes.u1 = 1;
  s.vote.params.votes.u1 = 1; // one person, once
  s.vote.end();
  assert.equal(s.room.theme, "Indie");
  assert.equal(s.said[1], "Sorry. We're staying with Indie.");

  const n = setup(null);
  n.vote.go("Disco", "Ana");
  n.vote.end();
  assert.equal(n.said[1], "Sorry. Not enough votes to set theme.");
  assert.equal(n.room.theme, null);
});
