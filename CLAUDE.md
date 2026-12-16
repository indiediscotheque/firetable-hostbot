# Notes for Claude

## Branches and repos to leave alone
- Only `master` matters. Don't report other branches as outstanding work, and don't offer to merge, review, integrate or delete them, unless they have an open pull request or the user asks about them.
- `dev` is the original bot's 2017–2020 history from Matt's repo (`mxew/firetable-hostbot`). It shares no history with `master`, and everything useful in it is already in `master`. Ignore it.
- Old `claude/*` and `ccr-*` branches are already merged. Ignore them.
- Don't change Matt's original repos (`mxew/firetable`, `mxew/firetable-hostbot`) and don't suggest changes to them. Only change the indiediscotheque repos.

## Pull requests: open them and merge them
- When work is finished and its tests pass locally, open a pull request to `master` without waiting to be asked, and merge it yourself once it's ready: CI is green on its latest commit and it has no merge conflict.
- Don't merge with CI red or a conflict: fix the cause (never skip or disable a test), push, and merge when it's green.
- After merging, say what's needed to put it live (a bot restart, a workflow run, a deploy).

## Tests
Only what the room can't do without is tested, and only that gets a new test (December 16, 2026: the owner had the tests cut to this). A test earns its place when its failure, live, would be one of:
- **The room stops:** the bot doesn't start, restart or update; the song flow stalls on an outage, a broken track or a lookup that never answers (`test/bot.test.mjs`, `test/auto-update.test.sh`).
- **The bill:** something downloads more from the database, or reads it again (`test/restarts.test.mjs`, `test/db-usage.test.mjs`, `test/diff-paths.test.mjs`, `test/name-refs.test.mjs`, `test/flagged.test.mjs`, and the reads checked in `discover`, `discover-play`, `tag-fixes`, `ytmsync`, `unit` and `history`).
- **A hole:** someone can write or read what they mustn't (`test/rules.test.mjs`), a rank is passed over, or the bot is made to post somewhere, run something or answer itself (`test/unit.test.mjs`).
- **It can't be put back:** a mod's fix written over, a publish that can't be undone, a play missing from the log, a name published for a member who hid it (`test/history.test.mjs`, `test/discover.test.mjs`, `test/room-stats.test.mjs`).
- **One night only:** the year-end countdown (`test/countdown.test.mjs`), which can't be run again.

And so:
- A feature's details don't get a test: what a command says, how a card is drawn, which copy a lookup prefers. Lint, the type check and the bot's run in the emulators catch what breaks it; try the change by running it. When in doubt, no test.
- Never change one of these tests to make it pass: no loosened assertion, longer wait, re-recorded figure, or case skipped or deleted. A failure there means the change is wrong: fix the change. A test changes only when what it protects changed on purpose, and the pull request says so.
- A test that no longer protects one of the five is deleted, not kept running.

## Database downloads
Firebase gives the room's database 10 GB of downloads a month and 1 GB stored free, and counts every byte it sends: to the bot, to every workflow run, to every open page. Past them the free plan switches the database off until the month ends (and refuses the 101st connection at once); pay as you go bills $1 a GB downloaded, which is what Google reports the room's project as (December 2026). The **Database usage** workflow (`tools/db-usage.js`) reads the real figures daily, says which plan, and fails when the month is heading over or a day is several times the usual (README, "staying inside Firebase's free plan": its heaviest hours, and one hour minute by minute, find what did it).
- A restart downloads nothing it had: the bot restarts on every merge, so what a start needs and rarely changes is kept on disk with a stamp (`lib/disk-copy.js`; `test/restarts.test.mjs` checks what a start reads).
- Never read a whole collection (`users`, `globalTracks`, `globalSongs`, `cards`, `queues`, `playlists`, `swapCache`, `releaseInfo`…) for one answer. Ask by an index (and add its `.indexOn` to `firebase-rules.json`), read only the keys (`shallow`), read what changed since the last run, or keep the sum as it changes.
- Follow with a listener, or read once: never read the same thing again on a timer.
- What the bot writes where pages follow is sent to every open page. Write the field that changed (`update`, `lib/diff-paths.js`), only when it changed, and nothing on a timer.
- Anything that grows gets pruned (`lib/prune.js`): storage has a limit too.
- A workflow or tool reads only what's new since its last run, and keeps the rest between runs. A write over HTTPS asks for no answer (`print=silent`): the database otherwise sends back everything it was sent.
- A fallback that reads a collection whole (an index that's missing or old) runs once, not once for every caller: keep what it read or built, and say in the log why it was needed (`lib/name-refs.js`).

## File size and where code goes
`app.js` is the room itself: its state, the song flow, and the wiring between the parts. Everything else lives in `lib/`, one job a module, each exporting a `create…(deps)` that's handed what it needs from `app.js` as getters (`lib/push.js`, `lib/gts.js`, `lib/commands.js` and the rest show the pattern), so it can be tried without starting the bot. Only what "Tests" (above) names gets a test.
- A new feature goes in a `lib/` module of its own, never as a new section of `app.js`. A function that would pass 80 lines is split into named helpers.
- A new chat command is a function in its group in `lib/commands/` (`lineup`, `room`, `cards`, `tracks`, `services`), listed in that file's `module.exports` by name; `lib/commands.js` only works out who said it and runs it.
- The limit is ESLint's `max-lines`: 500 lines of code a file and 80 a function (comments and blank lines don't count, so keep writing them). The files already over (`app.js`, `lib/swaps.js`, `tools/history/reconcile.js` and others) keep today's size as their cap, and so does their count of long functions (`test/line-limits.json`; lint shows those functions as warnings). When you're changing one substantially anyway, move a self-contained part out instead of adding to it, with the tests passing. Never in a sweeping rewrite.
- `npm run size` (in `test/`, run by CI) fails when a file or its long-function count grows, and when one shrinks without the record being lowered (`npm run size -- --write`, committed in the same pull request).
- When moving code into a module, rename references with a parser, not text replacement (a plain search and replace also rewrites the same word inside strings and database paths, which lint and the type check can't see).
