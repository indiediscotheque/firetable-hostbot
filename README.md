# firetable-hostbot
node.js "chatbot" back end for firetable, a virtual music listening room powered by firebase.

pairs with a client side front end ([firetable-user](https://github.com/mxew/firetable-user)).

## install
Needs Node.js 22 or newer (`node -v`); on an older one the bot stops at startup and says so.
- `git clone https://github.com/indiediscotheque/firetable-hostbot.git`
- `cd firetable-hostbot` and `npm ci` (installs the exact versions in `package-lock.json`)
- copy `.env.example` to `.env` and fill it in (see below)
- deploy `firebase-rules.json` (see [database rules](#database-rules))
- `npm start` to run (or use pm2, below, to keep it running)

### .env settings
| setting | what it's for |
|---|---|
| `FIRETABLE_USER` / `FIRETABLE_PASS` | the bot's firetable login |
| `FIREBASE_KEY` / `FIREBASE_AUTH` / `FIREBASE_DB` | Firebase console → ⚙️ Project settings → General → Your apps |
| `YOUTUBE_KEY` | Google Cloud API key with YouTube Data API v3 enabled |
| `SOUNDCLOUD_KEY` | SoundCloud web client id, for checking SoundCloud tracks (see [soundcloud](#soundcloud); keep it as is) |
| `SOUNDCLOUD_CLIENT_ID` / `SOUNDCLOUD_CLIENT_SECRET` | optional, leave unset: a registered SoundCloud app, to use SoundCloud's official API instead (see [soundcloud](#soundcloud)) |
| `AI_LABEL_CHECK` | skip and flag YouTube videos that YouTube labels as made with AI, on unless set to `false` (see [tracks that can't play here](#tracks-that-cant-play-here)) |
| `AUTODJ` | autopilot DJ, on unless set to `false` |
| `CARD_DROPS` | automatic cards (surprise, hot-streak, milestone and anniversary cards), lost cards turning up and the Card of the Week, on unless set to `false` (see [trading cards](#trading-cards)) |
| `TRACKBROKEN_MESSAGES` | `true` to tell a DJ in chat when their song is broken or blocked (off by default) |
| `LASTFM_APIKEY` / `LASTFM_SECRET` / `LASTFM_SESSIONKEY` / `LASTFM_USERNAME` | optional: scrobble plays to last.fm (`LASTFM_SECRET` is the API key's "Shared secret" at last.fm/api/accounts; `tools/lastfm-auth.js` prints `LASTFM_SESSIONKEY`, see [last.fm](#lastfm)) |
| `SITE_URL` | the firetable-user site's address; the bot follows its seasons from there (see [seasons](#seasons)) |
| `TZ` | time zone for the seasonal months, e.g. `America/Detroit` (default: the server's, usually UTC) |
| `AVATARSET` / `LIGHTS_MONTHS` | optional: force the cards' avatar style (`set1`, `set2`, `set4`, `dicebear:notionists`, `dicebear:pixel-art` or `bouletmaton`) / lights months (e.g. `11,12`) instead of following the site; leave unset |
| `SWAP_SUGGESTIONS` | nightly YouTube Music swap suggestions for broken tracks, on unless set to `false` (see [swap suggestions](#swap-suggestions)) |
| `SWAP_HOUR` / `SWAP_MAX_SEARCHES` / `SWAP_MAX_DEEP` | optional: the hour the swap search runs (in `TZ`, default `4`), its limit per run for each kind of free search (default `600`), and how many songs a run looks up on artist and album pages and in Apple's catalog (default `300`) |
| `SWAP_CATCHUP` / `SWAP_CATCHUP_MINUTES` / `SWAP_DAILY_SEARCHES` / `SWAP_MAX_PASSES` / `SWAP_RESCAN_HOURS` | optional: catch-up passes (see [swap suggestions](#swap-suggestions)): `false` keeps the nightly run only; minutes between passes (`30`); free searches a day, all runs together (`6000`); passes a day (`24`); how long before someone coming online gets their lists looked through again (`20` hours) |
| `YTMUSIC_CATCHUP` / `YTMUSIC_CATCHUP_MINUTES` / `YTMUSIC_MAX_CATCHUPS` | optional: the YOUTUBE MUSIC sync's catch-up syncs while tracks still wait for a lookup: `false` turns them off; minutes apart (`60`); a day (`8`). They don't reshuffle the list |
| `APPLE_LOOKUP` / `YTMUSIC_ALT_CLIENT` | optional: `false` stops asking Apple's catalog which album a song is on; `off` stops asking as YouTube Music's Android app when the web app's song catalog says "No results" |
| `SWAP_API_UNITS` | optional: the most YouTube Data API units a day the swap search may spend on paid searches (`search.list`, 100 each) for songs whose free search didn't answer (default `1000`; `0` turns them off) |
| `YTMUSIC_SYNC` | the daily sync of the bot's YOUTUBE MUSIC playlist with the Indie Discotheque year playlists, on unless set to `false` (see [the YOUTUBE MUSIC playlist](#the-youtube-music-playlist)) |
| `YTMUSIC_SYNC_HOUR` / `YTMUSIC_PLAYLIST` / `YTMUSIC_SOURCES` / `YTMUSIC_DUPE_SECONDS` / `YTMUSIC_MAX_SEARCHES` / `YTMUSIC_MAX_DEEP` | optional: the hour it runs (in `TZ`, default `5`), the playlist's name (default `YOUTUBE MUSIC`), other year playlists (`year=link`, comma separated; default the official 2001–2027 ones), how close two lengths are for a duplicate (default `3` seconds) and its search limit per sync, per search source (default `1000`), and the songs per sync looked up on artist and album pages and in Apple's catalog (`YTMUSIC_MAX_DEEP`, default `500`) |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` / `YOUTUBE_REFRESH_TOKEN` | optional: the room's YouTube account, for the [genre playlists on YouTube Music](#genre-playlists-on-youtube-music) (`tools/youtube-auth.js` prints them). Off until all three are set |
| `YTM_PLAYLIST_HOUR` / `YTM_PLAYLIST_UNITS` / `YTM_GENRE_SONGS` / `YTM_GENRE_PLAYLISTS` | optional: the hour the genre playlists update (in `TZ`, default `6`), the quota units a run may spend (default `4000`), songs per playlist (default `50`), and `false` to turn them off |
| `DISCOVER` | the public data for the site's Discover side (charts, new releases, theme nights, fires), on unless set to `false` (see [discover](#discover)) |
| `DISCOVER_PLAY` / `DISCOVER_PLAY_MINUTES` / `DISCOVER_PLAY_CHECKS` / `DISCOVER_PLAY_SONGS` / `DISCOVER_PLAY_SEARCHES` | optional: [Discover's playable links](#discovers-playable-links): `false` turns them off; minutes between passes (`60`); uploads checked a pass (`2500`: 50 YouTube units); songs looked up a pass (`150`) and free searches a pass, per search source (`150`) |
| `PUSH_NOTIFICATIONS` | push @mentions to phones and computers, on unless set to `false` (see [push notifications](#push-notifications)) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | optional, leave unset: the bot makes its own push keys. Set them only to bring keys from elsewhere |
| `SOCIAL_GITHUB_TOKEN` | optional: starts the site's social posting every hour (see [social posting](#social-posting)). `SOCIAL_MINUTE` the minute past each hour (default `17`); `SOCIAL_POSTING=false` turns it off |
| `AWAY_CLOSED_MIN` / `AWAY_ANSWER_MIN` / `AWAY_LOST_HOURS` | optional: when DJs who left are asked and put on the bus (default `5` / `5` / `3`, see [away DJs](#away-djs)) |
| `CACHE_DIR` | optional: where the bot keeps copies of the play log it reads (default `cache/` beside `app.js`), so restarts and the day's jobs download only what's new |
| `REPEAT_HOURS` / `REPEAT_MESSAGES` | optional: how long a song played in the room is skipped in everyone's lists (default `4` hours; `0` turns it off), and `false` to stop telling a DJ when one of theirs was skipped (see [no repeats](#no-repeats)) |
| `COUNTDOWN` / `COUNTDOWN_NAME` / `COUNTDOWN_SIZE` / `COUNTDOWN_TZ` / `COUNTDOWN_HOLD_MIN` | optional: [the year-end countdown](#the-year-end-countdown), on unless `false`; its name (default `The Indie Discotheque 100`), how many songs (`100`), the time zone its midnight is in (default `TZ`, else `America/Detroit`: Eastern) and how many minutes before the start the bot holds the decks (`15`) |
| `RELEASE_LOOKUPS` / `RELEASE_PAGE` / `RELEASE_PASS_MIN` / `DISCOGS_TOKEN` | optional: [every song's release](#every-songs-release) (album, label, catalog number, year, country), on unless `false`; how many library songs a pass looks up (`40`) and minutes between passes (`10`); a Discogs token makes Discogs a source too (the history job's) |

## hosting (free, always on)
The bot is a long-running process with no web server, so it needs a host that never sleeps. Oracle Cloud's Always Free tier works and costs nothing.

### set up the server
1. Sign up at oracle.com/cloud/free (the home region can't be changed later). Then Billing → Upgrade to **Pay As You Go** so Oracle never stops the server for being idle. Always Free items stay free; add a $1 budget alert for peace of mind.
2. Compute → Instances → Create instance:
   - image **Canonical Ubuntu 24.04**, shape **VM.Standard.A1.Flex** (1 OCPU, 6 GB). If it's out of capacity, try another availability domain or **VM.Standard.E2.1.Micro** (under "Specialty and previous generation", with the non-aarch64 Ubuntu image).
   - networking: **Create new virtual cloud network** + **Create new public subnet**.
   - SSH keys: **Generate a key pair for me** → **Save private key**. Back this file up; it's the only way in.
3. If the instance has no public IP: instance → Networking → the VNIC → IP administration → ⋮ on the private IP → Edit → **Ephemeral public IP**.
4. On Windows, lock the key down or ssh refuses it (PowerShell):
   ```
   mkdir $HOME\.ssh -Force
   Move-Item .\ssh-key-*.key $HOME\.ssh\hostbot.key
   icacls $HOME\.ssh\hostbot.key /inheritance:r
   icacls $HOME\.ssh\hostbot.key /grant:r "${env:USERNAME}:(R)"
   ```
   On a Mac: `chmod 400 path/to/key`.

### install the bot
Connect with `ssh -i $HOME\.ssh\hostbot.key ubuntu@<server-ip>`. Commands from here run on the server (prompt starts with `ubuntu@`), not your PC.
```
sudo NEEDRESTART_MODE=a apt update && sudo NEEDRESTART_MODE=a apt upgrade -y
sudo reboot
```
Reconnect after a minute, then:
```
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash -
sudo apt install -y nodejs git
git clone https://github.com/indiediscotheque/firetable-hostbot.git
cd firetable-hostbot && npm ci
cp .env.example .env && nano .env
sudo npm install -g pm2
pm2 install pm2-logrotate
pm2 start app.js --name hostbot
sudo pm2 startup systemd -u ubuntu --hp /home/ubuntu
pm2 save
bash scripts/auto-update.sh --install
```
In nano: Ctrl+O, Enter, Ctrl+X saves and exits. To send a `.env` you already have from your PC instead (`exit` back to PowerShell first):
`scp -i $HOME\.ssh\hostbot.key .env ubuntu@<server-ip>:~/firetable-hostbot/.env`

A healthy start logs the bot's user id, the DJ/waitlist state, then `Listening now.`

### updates (automatic)
`bash scripts/auto-update.sh --install` (once) makes the server check GitHub every 5 minutes. When `master` has new commits it pulls them, runs `npm ci` if `package.json` or `package-lock.json` changed (the exact versions the code was tested with), checks `app.js` and every dependency load, restarts the bot, and watches it for a minute. If a check or the install fails, or the restarted bot keeps crashing, it puts the old code back (restarting the bot on it if needed) and skips that version until a newer commit lands. Nothing runs when nothing changed.
- what it did: `cat ~/firetable-hostbot/auto-update.log`
- update right now: `bash ~/firetable-hostbot/scripts/auto-update.sh`
- **the year-end countdown:** an update that would restart the bot waits on December 31, the day of the countdown, until 2 that night (the countdown's time zone), then goes in by itself. A fix that can't wait: `bash ~/firetable-hostbot/scripts/auto-update.sh --now`
- turn it off: `bash ~/firetable-hostbot/scripts/auto-update.sh --uninstall`
- it pauses (and says so in the log) while you're on another branch or a rolled-back version, or if files in the folder were edited by hand. `.env` edits are fine.
- whatever lands on `master` runs on the server within 5 minutes, so protect the branch on GitHub: Settings → Branches → add a rule for `master` that requires a pull request.

Two things it can't do for you: if `firebase-rules.json` changed, deploy the rules; if a new `.env` setting was added, add it (`.env.example` lists them).

Without auto-update: `cd ~/firetable-hostbot && git pull && npm ci && pm2 restart hostbot`

## if the bot goes down
**Finding out:** the running bot writes the server's time to `botSeen` every minute (public, a number only). Broadcast Pal's `api/watch.php`, a cron job on the web server, reads it every 5 minutes and emails you when it's more than 10 minutes old: a crashed, hung or disconnected bot. It watches the radio stream and Broadcast Pal too (set it up once: [id-broadcast-pal](https://github.com/indiediscotheque/id-broadcast-pal) README, "Knowing when something's down"). The **Bot uptime** workflow (`.github/workflows/uptime.yml`) is the backstop: GitHub is asked to run it every 20 minutes, but it comes hours late (every 8 or so in December 2026). It fails, and GitHub emails, on the same 10 minutes (it uses the `FIREBASE_DB` repository secret the Play history workflow already has; publish `firebase-rules.json` first). Check by hand: Actions → Bot uptime → Run workflow.

Work down the list; stop when it's back.

**1. Connect.** `ssh -i $HOME\.ssh\hostbot.key ubuntu@<server-ip>`. If it times out or is refused, the server is off: go to step 4.

**2. Check the bot.** `pm2 status`
| you see | type |
|---|---|
| `hostbot` **online** but not in the room | `pm2 restart hostbot` |
| **errored** / **stopped** | `pm2 restart hostbot`; if it fails again, step 3 |
| `hostbot` not listed | `cd ~/firetable-hostbot && pm2 start app.js --name hostbot && pm2 save` |
| `pm2: command not found` | `sudo npm install -g pm2`, the line above, then `sudo pm2 startup systemd -u ubuntu --hp /home/ubuntu` |

**3. Read the error.** `pm2 logs hostbot --lines 50` (Ctrl+C to exit)
| error mentions | fix |
|---|---|
| `couldn't sign in`, `wrong-password`, `user-not-found` | `nano ~/firetable-hostbot/.env`, fix `FIRETABLE_USER` / `FIRETABLE_PASS`, `pm2 restart hostbot` (until then the bot keeps retrying, up to every 5 minutes) |
| `PERMISSION_DENIED` | redeploy `firebase-rules.json` |
| `Cannot find module` | `cd ~/firetable-hostbot && npm ci && pm2 restart hostbot` |
| `needs Node.js 22 or newer` | upgrade Node: `curl -fsSL https://deb.nodesource.com/setup_22.x \| sudo bash -`, `sudo apt install -y nodejs`, then `cd ~/firetable-hostbot && npm ci && pm2 restart hostbot` |
| `quotaExceeded` (YouTube), `couldn't check the track` | wait; the YouTube quota resets at midnight Pacific. Until then the bot retries, then passes the decks along (SoundCloud tracks still play). It never flags tracks it couldn't check |
| `ENOSPC` / no space left | `pm2 flush && pm2 restart hostbot` |
| bot is on old code | `cat ~/firetable-hostbot/auto-update.log` says why (paused, failed check, GitHub unreachable) |

Broke right after an update? `cat ~/firetable-hostbot/auto-update.log` shows what changed and when. Go back one version (this also pauses auto-update):
`cd ~/firetable-hostbot && git checkout HEAD~1 && npm ci && pm2 restart hostbot`
Return to the latest (and resume auto-update) with `git checkout master && git pull && npm ci && pm2 restart hostbot`.

**4. Server off or frozen** (works from a phone). cloud.oracle.com → Compute → Instances → the instance. **Stopped** → Start; **Running** → Reboot → Force reboot. pm2 starts the bot on boot, so check the room after ~2 minutes.

**5. Fresh reinstall** (keeps `.env`):
```
cd ~
pm2 delete hostbot
mv firetable-hostbot firetable-hostbot-old
git clone https://github.com/indiediscotheque/firetable-hostbot.git
cp firetable-hostbot-old/.env firetable-hostbot/
cd firetable-hostbot && npm ci
pm2 start app.js --name hostbot && pm2 save
```

## dependencies
- Node.js 22+ (its own `fetch` for every web request, and its own `.env` reader; values already set in the environment win over `.env`)
- `@firebase/app-compat`, `@firebase/auth-compat`, `@firebase/database-compat` (Firebase 13's auth and Realtime Database, pinned with `@firebase/app` so there's one copy)
- `@vibrant/*` (the room's colours from the artwork; node-vibrant 4's parts, set up in `lib/colors.js`)
- `acorn` (reads the site's season settings without running them)

Push notifications (`lib/webpush.js`) use Node's own crypto and `fetch`: Web Push encryption and VAPID signing, no extra packages.

YouTube is checked with one direct call to the YouTube Data API (`videos.list`, 1 unit of quota per song). Swap suggestions look songs up with no API key or quota (`lib/ytmusic.js`), check their matches 50 at a time (1 unit per call), and use `search.list` (100 units) only when the free searches don't answer, within `SWAP_API_UNITS` a day.

## commands added recently
- `!remove name` (mods): takes someone off the decks or the waitlist; a mod can't remove a supermod.
- `!removeafter` / `!dontremoveme`: step down after your next song (or the one you're playing), or cancel any bus (`!stay` works too). Add a number to step down after that many songs, the one you're playing now included (`!removeafter 3`), or a time to step down then (`!removeafter 45m`, `1h30`). No number is 1, as it always was. `!removemeafter`, `!gottacatchmybus`, `!lastsong`, `!leaveafter` and `!stepdownafter` are the same command. Mods can add a name (`!removeafter name`, `!removeafter 3 name`, `!dontremove name`) to do it for someone of lower rank.
- A count is saved as `busSongs` on your seat in `table/` or `waitlist/`. On your last song it becomes the plain bus (`removeAfter`), so the site's 🚏 shows it. The limit is 50 songs, and `!removeafter off` cancels.
- `!leavein 45` (a plain number is minutes here; also `45m`, `1h30`, `1:30`, `2 hours`, up to 12 hours): step down then. If you're playing when the time comes you finish the song; otherwise you're taken off the decks or out of the line right away. The time is `busAt` on your seat (server time), checked every 15 seconds and as soon as the bot starts, so it holds through a restart.
- **The end of a set**: on the site, a DJ can mark a track in their DJ playlist with "Step down after this song" (its ⋮ menu). That saves `busStop: true` on the track (the rules already allow it). When the bot starts that track, the DJ is put on the bus (`removeAfter`, replacing any other bus) and the room hears ":bus: Last song of name's set…". The mark is dropped as the track moves to the bottom, so next time round it's an ordinary track. If the marked track turns out to be broken, the track played in its place ends the set instead (`lib/bus.js` `endOfSet`).
- `!bus`: who's catching the bus and when (`!bus me`: just yours). Mods' names go before or after the amount (`!leavein name 30`). The person hears it privately. A new bus replaces the old one. The site's bus buttons open a menu that sends these same commands. (`lib/bus.js`)
- `!fixtags artist - title` (mods): correct the playing song's tags (only the first " - " splits artist from title).
- a mod's tag fix (`!fixtags` or the site's tag editor) goes on every other copy of the old tags, unless it named another version or another song; when it respells an artist (`POOLSIDE` → `Poolside`), every song naming them follows, featured artists and remixers too (`lib/retag.js`). The mod is told what else changed.
- `!suggest <theme>`: start a theme vote (pings @everyone). One vote at a time, up to 80 characters, and one suggestion per person every 15 minutes (mods are exempt).
- `!flagplay <play id> <reason>` (mods): flag a play from Recent in the DJ's queue and all of their playlists. Reasons: `broken`, `quality`, `offtheme`, `ai`.
- `!bpm`: say the playing song's tempo. The DJ or a mod can set it with `!bpm 128`.
- `!autodj`: say what the autopilot DJ is doing; mods can add `auto` to end an `!upbot` / `!downbot` override (see below).
- `!plays` / `!firstplay`: how many times the playing song has been played, every version included, and when and by whom it was first and last played (see [play history](#play-history)).
- `!review`, `!same <n>`, `!different <n>` (mods): answer the play history's tag questions, a few at a time.
- `!pushtest`: send a test push notification to your own devices (the site's Settings has a button for it).
- `!links`: how [Discover's playable links](#discovers-playable-links) are doing: songs checked, how many play another copy, and the last pass. `!links now` (mods) runs a pass now.
- `!swaps`: how the last swap search went (see [swap suggestions](#swap-suggestions)). `!swapscan` (mods) runs it now for people seen since their last scan; `!swapscan all` for everyone.
- `!ytmtest Artist - Title` (mods): what YouTube Music answers the bot's server for that song (songs, artist videos, fan uploads, the best match), to tell a missing song from a catalog that isn't answering.
- `!genrelists`: how the last update of the [genre playlists on YouTube Music](#genre-playlists-on-youtube-music) went. `!genrelists run` (mods) runs one now.
- `!social`: when the bot last started the site's social posting, or why it couldn't. `!social now` (mods) starts it now (see [social posting](#social-posting)).
- `!weather 48909` or `!weather phoenix az` (the state spelled out works too, and so do cities abroad: `!weather london`, `!weather toronto, ontario`): the weather now, with any National Weather Service alerts there. Add `tomorrow`, `hourly` (the next half day) or `week` at either end (`!weather week 48909`, `!weather phoenix arizona tomorrow`), and `c` or `f` to change the units (°F in the US, °C elsewhere). On its own, `!weather` uses the last place you asked about. `!forecast` is the week, `!wx` the same as `!weather`. Forecasts come from Open-Meteo, places from its geocoding (ZIP codes it doesn't list from Zippopotam.us): no keys. Places and forecasts are cached for 10 minutes (`lib/weather.js`, `lib/places.js`).
- `!countdown`: when [the year-end countdown](#the-year-end-countdown) is on, or how far along it is. Supermods: `!countdown rehearse [songs] [time]`, `build`, `check`, `stop`, `resume`.
- `!discoball`: disco balls come down over the site's stage, lit in the song's colours, until the song playing ends. They come down by themselves at midnight every New Year's Eve (the countdown's time zone, with or without a countdown): the bot publishes that midnight in `countdown/fx` ahead of time (`lib/stage-fx.js`), so nothing has to happen on the stroke of it. Nothing new to publish in `firebase-rules.json`.
- `!release`: the playing song's original release: album, label, catalog number, year and the artist's country, and where it came from. Mods correct a field (`!release label Modular Recordings`, `!release year 2008`, `!release cat MODCD050`, `!release album In Ghost Colours`, `!release country AU` (the artist's, for every song of theirs), `none` to clear one) and `!release again` looks it up again; a correction is never looked up over.
- `!ytmusic`: how the last sync of the bot's YOUTUBE MUSIC playlist went, or what it's doing now (see [the YOUTUBE MUSIC playlist](#the-youtube-music-playlist)). `!ytsync` (mods) runs one now.

## moderation and the decks
Mods keep the room safe from the site's Mod tab and user cards, the bot's commands, and the database rules, which refuse what isn't allowed whatever sends it. Mods, supermods and the bot are never held back by any of it. Needs the latest `firebase-rules.json` published; until then the log says once what it couldn't read and nothing changes.

**Enforced by the database rules** (the site says why before sending, so these refusals are only a backstop):
- **Mute** (`muted/<uid>`: `{until, by, at}`, up to a week; set by mods on the site, never on a mod): no chat, reactions or typing until `until`. Unmuting sets `until` to now. A muted member can still hop on and off the decks (the site's buttons send `!addme` / `!removeme`, which are hidden bot commands). The bot tells the person privately when they're muted and unmuted, and clears expired mutes.
- **Slow mode** (`roomSettings/slowSeconds`, 0 to 600): a member's message must arrive with `lastChat/<uid>` set to now in the same write, at least that many seconds after their last one.
- **New accounts wait** (`roomSettings/newAccountMinutes`, up to a week): an account can't chat, or hop on the decks, until it's that old (`users/<uid>/joined`, which the site saves once; an account without it counts as new).
- **Links from mods only** (`roomSettings/linksModsOnly`): a member's message with a link is refused, except a GIF from the site's picker sent on its own (a single `static.klipy.com` or Giphy media link).
- **Edits** (the site's ✎): only the sender can change a message's words, and only with `edited` set to now on the message and on its feed entry in the same write, so everyone sees it was edited. A hidden message, a bot command, or text turned into a bot command (starting `!`) can't be edited; a mute holds edits back too, and links from mods only applies to them. Slow mode doesn't.

**Run by the bot** (`lib/moderation.js`, `lib/decks.js`):
- **Word filter** (`modSettings/words`, mods only: one a line, `word*` for any word starting so, `#` for notes): a member's message with one is hidden at once (its feed entry's `hidden`), and its sender is told privately, an edited message too (the bot reads it again when its feed entry's `edited` changes). Look-alike spellings (`b4dw0rd`), accents and stretched letters are caught too. A filtered command does nothing.
- `!lock` / `!unlock` (mods; `roomSettings/decksLocked`): while locked, only mods and resident DJs (`users/<uid>/resident`, set by mods on the site) can hop on. Mods can still `!add` anyone.
- `!move name 2` (mods): put someone at that place in the waitlist (1 is next; `top` and `last` work too).
- `!maxlength 10` / `!maxlength off` (mods; anyone can ask with `!maxlength`; `roomSettings/maxSongMinutes`, up to 180): a longer track is passed over. It goes to the bottom of the DJ's list, unflagged, the DJ is told once a turn, and their next track plays. After five long ones in a row the decks move on.
- Someone muted, or newer than the wait, can only run the commands that take them off the decks (and, if muted, `!addme`): nothing that makes the bot talk.

**The mod log** (`modLog/`, readable by mods): every mod action, with who did it and when. The site writes its own in the same write as the action (mutes, slow mode and the other settings, the word list, resident DJs, hidden messages, suspensions, mods made); the rules check who wrote it and when, and nobody can change or delete an entry. The bot adds `!lock`, `!unlock`, `!move`, `!maxlength`, a mod's `!skip` of someone else's track, `!remove`, `!add` and the word filter's hits. Entries older than 90 days are deleted.

## shared playlists
A member can share one of their playlists by link from the site: `sharedLists/<uid>/<list id>` (the Default list is `0`) holds when they shared it. While it's there, anyone, signed in or not, can read that one list (`playlists/<uid>/<id>` or `queues/<uid>`), but nothing else of theirs; deleting it stops sharing. The bot doesn't read it.

## play history
`tools/history` joins ADAM's every play (its export, the ADAM DATA sheet), the room's database and Last.fm into one history of every play since the room began. Every spelling and upload of a song counts as one track, and the room gets true first plays (back past 2023, to its first play) and its own play counts. It runs as a GitHub Action (Actions → **Play history**: weekly, or by hand with a preview first) or from the command line; see [tools/history/README.md](tools/history/README.md). Publishing refuses to replace a better history (fewer tracks or plays than last time, mass tag changes).

Once published (deploy `firebase-rules.json` first), for every song the bot:
- links each upload to its track by its tags (`globalTracks/<upload>/song` → `globalSongs`), so a new copy of an old song shows its real first play
- counts the play on the track and on the song, all versions together (`globalWorks`), and shows the room that count instead of Last.fm's per-spelling one
- logs the play in `playLog` (who, what, when, how long, skipped) and every tag fix in `tagLog`; only the bot can read these
- adds the song's first genre to its Recent plays row (`songHistory/<id>/g`), once the track is linked: the site's sound map rings the genres played tonight

Before a publish, or after `publish --off`, the bot works as it did: per-upload first plays and Last.fm counts. Last.fm scrobbling is unchanged either way.

`!plays` (or `!firstplay`) says what the history knows about the song on the decks. `!review` (mods) asks the next tag question the history couldn't settle; answer with `!same <n>` or `!different <n>`.

## away DJs
Being idle never costs anyone their seat: you can DJ for as long as the room is open in your browser, whether or not you're at the keyboard or the tab is in the background. While you're on deck or in line, the site keeps Chrome from freezing its tab.
- **You closed the browser** (or the tab, signed out, or left the site): after `AWAY_CLOSED_MIN` minutes (default 5) you get one "are you there?" (a notice, and a push if you turned them on). `AWAY_ANSWER_MIN` minutes later (default 5) you catch the bus: you step down after your next song (or the one playing), or leave the waitlist. The room sees ":bus: name left, so they're catching the bus…".
- **Only the connection dropped** (the computer slept, a phone put the browser away, the network went down): you keep your seat. After `AWAY_LOST_HOURS` offline (default 3) you get the same question and bus.
- Coming back online at any point cancels it and takes you off a bus this put you on (not one you caught yourself).
- Needs the latest `firebase-rules.json` published (`users/<uid>/closed` and `offlineAt`). Until then the site can't say a browser was closed, so everyone who goes offline keeps their seat for `AWAY_LOST_HOURS`.

## autopilot DJ
The bot keeps the music going. When no one is DJing it takes the decks and plays its own DJ playlist; once 3 people are DJing it catches the bus, stepping down after its next song (or after the one it's playing), never mid-song. If the count drops below 3 before it leaves, it stays.
- `!upbot` (mods): the bot DJs and stays on, even with a crowd. `!downbot` (mods): it leaves and stays off, even when the decks are empty. A mod's `!add` / `!remove` / `!removeafter` / `!dontremove` aimed at the bot work the same way.
- An override lasts until the next trigger (the decks emptying, or the DJ count reaching 3); then the autopilot takes over again.
- `!autodj` says what the bot is doing; `!autodj auto` (mods) ends an override now.
- The override is saved under `autodj` in the database, so it survives a restart (deploy `firebase-rules.json` for this).
- Stock the bot's DJ playlist by logging in to the site as the bot. If it's empty, the bot says so and tries again 15 minutes later.
- On by default. Set `AUTODJ=false` to turn it off.
- `lib/autodj.js`.

## seasons
The site decides the seasonal trading-card avatars and the months the string lights stay on: `js/seasons.js` in firetable-user holds the defaults and its `config.js` (`avatarset`, `avatarSeasons`, `lightsMonths`) overrides them. With `SITE_URL` set, the bot reads both files from the live site at startup and every 10 minutes, so changing them on the site is all it takes; nothing changes on the bot. The bot parses the settings out of those files and never runs them, so the site can't run code on the bot; values that aren't plain data (an expression or a function call) are skipped. The log shows `site seasons: …` at startup and whenever they change. If the site can't be reached, or a file has a syntax error, the bot keeps the last values it read (or the site's defaults: monsters in October, lights in December).

A supermod can also set **everyone's avatar style** for the whole room in the site's Mod tools (`roomSettings/avatarStyle`): Bouletmaton (the default), Robohash robot busts, monster busts or cats, or DiceBear Notionists or Pixel Art (`lib/avatars.js` lists them; a style the room no longer offers counts as unset), or cleared for the room's default (the site's `config.js` `avatarset`, else Bouletmaton). With Bouletmaton, members who built one in the site's builder and switched it on (`users/<uid>/boulet`, `users/<uid>/bouletOn`) show it and everyone else is a robot bust (the site reminds them to build theirs); any other pick, robot busts included, is everyone's avatar, Bouletmatons too. In October (the site's seasons, while `config.js` has no `avatarset`) everyone is a monster bust, Bouletmatons too. New trading cards always print the DJ as the room draws them then (`lib/avatars.js` `avatarFor`): each card stamps the style (`avs`), and with a Bouletmaton the DJ's own (`bm`), so a card keeps the face it was printed with; `set` is still stamped (robots for a non-Robohash style) for older copies of the site. `AVATARSET` forces a style on cards all year. The room's choice and each DJ's switched-on Bouletmaton are also published in the stage summary (`stage/style`, `stage/deck/<n>/bm`) for the embedded stage. It needs the latest `firebase-rules.json` published; until then the stage summary is saved without them and the log says so once.

The site's **Turntable theme** (an easter egg in Live) keeps each member's Turntable avatar at `users/<uid>/ttAvatar` (an avatar's id: digits or hex, up to 24 characters; 26 and 35 are the supermods' own, so only a supermod can save them), their cat at `users/<uid>/ttCat` (`head.body.visor`, each 1-32, worn while `ttAvatar` is `3000`) and their laptop's lid and stickers at `users/<uid>/ttLaptop` (`lid;sticker,x,y,turn,size;…`, up to ten stickers). Only the member writes their own; the bot doesn't read either. Until the rules with them are published, the site keeps both on that device only.

## soundcloud
**How SoundCloud works in the room today (no paid service):**
- Playback on the site uses SoundCloud's embeddable player, which needs no key.
- Before a SoundCloud track plays, the bot checks it still exists and gets its length, title and artwork from SoundCloud's own web API (`api-v2`, the one soundcloud.com uses) with the client id in `SOUNDCLOUD_KEY`. That needs no registered app.
- On the site, pasted SoundCloud links and playlist imports go through the older link resolver; keyword search asks for a link instead (it needs the official API, below).

**Keep it as it is.** SoundCloud's official API only answers requests signed with a registered app's client id *and* client secret, and this room doesn't have one (the site's `api/soundcloud.php` answers `501 not configured`). Switching the bot to the official API without them would make every SoundCloud check fail, so SoundCloud tracks would never play. Leave `SOUNDCLOUD_KEY` set and `SOUNDCLOUD_CLIENT_ID` / `SOUNDCLOUD_CLIENT_SECRET` unset; the log says `soundcloud: web API with SOUNDCLOUD_KEY` at startup.

**The risk, and what to do.** `api-v2` isn't SoundCloud's public API, so they can change it or stop accepting that client id without notice. If that happens, the log shows `couldn't check the track on SoundCloud (not flagging it): HTTP 401` (or 403), and the room is told once that SoundCloud can't be reached. No tracks are flagged; the bot passes the decks so YouTube tracks keep playing. To fix it, put a working client id in `SOUNDCLOUD_KEY` in `.env`, then `pm2 restart hostbot`.

**Adding an official SoundCloud key later** (if the room gets a registered SoundCloud app; SoundCloud reviews app requests, and depending on their current terms that may mean a paid plan):
1. Register the app at https://soundcloud.com/you/apps and note its **client ID** and **client secret**.
2. The site: on the server, copy `api/soundcloud-config.php.example` to `api/soundcloud-config.php` and fill in both values (details in the firetable-user README). Check `https://<your site>/api/soundcloud.php?action=tracks&ids=13158665` answers with JSON, not `501`. Keyword search on the site starts working.
3. The bot: add both values to `.env`, then `pm2 restart hostbot`:
   ```
   SOUNDCLOUD_CLIENT_ID="your client id"
   SOUNDCLOUD_CLIENT_SECRET="your client secret"
   ```
   The log says `soundcloud: official API` at startup. The bot gets an OAuth token and reuses it until it expires (SoundCloud limits how often new ones can be made). Tracks the official API marks as blocked are flagged as unavailable.
4. Keep `SOUNDCLOUD_KEY` in `.env`: removing the two new lines and restarting goes straight back to today's setup.

## no repeats
A song the room played in the last 4 hours (`REPEAT_HOURS`) doesn't play again yet: when a DJ's turn comes, the bot plays the first track in their list that's neither flagged nor played lately, and leaves the skipped ones where they are, so they come up again once their hours are over. Another upload of the same song counts too (the same Artist - Title once "(Official Video)"-style junk, "feat." credits, punctuation, accents and case are set aside), but a remix is a different track. If every song in a list was played lately, the first plays anyway, so the decks never go quiet.
- The DJ gets a quiet notice the first time a song of theirs is skipped ("Skipped … the room heard it 1 hr 12 min ago … Playing … instead"), not every turn. `REPEAT_MESSAGES=false` turns it off.
- The plays are kept in `playedRecently/<type><cid>` (`w` when, `u` until, `n` the song's key, `dj`), a few dozen at a time. The site reads it to mark those rows in your playlist ("Played 1h ago") and to move its Next tag to the song that will really play. After a restart the bot reads it back, with the latest Recent plays.
- Needs the latest `firebase-rules.json` published (`playedRecently`). Until then songs are still skipped, but the site can't show which.

## tracks that can't play here
Before a track plays, the bot checks it with the same rules (and flag codes) as the site's playlist checker (`lib/checks.js`). It flags the track, moves it to the bottom of the DJ's list and plays their next one when it is:
- YouTube: gone or private (2), blocked in the US (3), not allowed to be embedded on other sites (6), age restricted (7), or a premiere that hasn't started (5)
- YouTube's own AI label, "Made with AI" under "How this content was made" (11, `lib/ai-label.js`), set by the uploader or by YouTube. The YouTube Data API doesn't report it, so the bot asks what the watch page asks (no key or quota, half a kilobyte a song). If YouTube doesn't answer within 5 seconds, the song plays and the log says so (`ai label: …`). It gets no swap suggestion, the site's playlist checker leaves the flag alone, and it covers the bot's own sets and the year-end countdown too. `AI_LABEL_CHECK=false` turns it off. YouTube may leave the label out for some servers: `node tools/ai-label.js <video>` on the bot's server, with a video that shows the label, says what it's told.
- SoundCloud: gone (4), blocked, private or not streamable (5), or only a 30-second preview (SoundCloud Go+ snippets; 5). Previews never play.

When YouTube or SoundCloud can't be reached it flags nothing (see the README's soundcloud and troubleshooting notes).

Flagged tracks can stay anywhere in a list (many DJs keep them at the top). The bot finds a DJ's first playable track with one indexed read (`flagged/date`), however many flagged tracks come before it. If a DJ's list has nothing playable (empty, or every track flagged), the bot says so in chat, tells them privately, and takes them off the decks.

## swap suggestions
Every night at 4 a.m. (`SWAP_HOUR`, in `TZ`) the bot looks for a working copy of each broken track in people's playlists and saves it with the track; the site shows a ⇄ button on it, and a **Swap all** bar over the list. Nothing in a playlist changes until its owner swaps (and Undo puts it back).
- **Which tracks:** flagged as gone, private, blocked, not embeddable, age restricted, broken or low audio quality (codes 1–9; not off-theme or AI). YouTube and SoundCloud tracks alike.
- **What counts as a match:** the title, the artists (featured artists may sit in either field) and the version must match: a remix never stands in for the original, live never for studio. A known length must be within 15% (30% for videos, which have intros). Each match is checked with the same rules the bot uses before every song (`lib/checks.js`), so a swapped track plays, and checked to be the right kind (below).
- **Playlist formats** (set on the site, saved in `playlistPrefs/<uid>/format/<listID>`, `0` being the built-in list):
  - **YouTube Music, or not set:** YouTube Music's audio tracks only ("Art Tracks": uploaded by an "Artist - Topic" channel, or described "Provided to YouTube by …" / "Auto-generated by YouTube", for artists whose Topic channel was merged into their own). Music videos, "Official Audio" uploads and fan uploads are never suggested.
  - **YouTube videos:** the artist's **official music video** first: from the artist's channel or VEVO (or the video YouTube Music pairs with the song), titled "Official Video" / "Official Music Video" / "Music Video"; then the artist's other videos. Never an audio track, a fan upload, a lyric video, a visualizer or an "Official Audio" upload. Every candidate for a song is checked (channel and title, from YouTube) and ranked before one is suggested, and the search for a song goes on until it finds the official music video. YouTube Music's Song / Video toggle works the other way too: the song's audio track (from the year playlists or the room) leads to its official video, with no search.
  - **SoundCloud:** a SoundCloud upload of the same recording (title, artists, version, length) that plays in full here, the artist's own upload first. Found with SoundCloud's own search through the same web client id the bot already checks SoundCloud tracks with (`SOUNDCLOUD_KEY`; no registered app or API key). `SOUNDCLOUD_SWAPS=false` turns it off; if SoundCloud stops answering, the summary says so and everything else carries on.
- **Tracks that play but don't fit their playlist's format** get a suggestion too, in playlists with a format set (these are read whole once a week, and on the nights between only what's flagged or new, `lib/whole-lists.js`; playlists with none take anything): a music video or SoundCloud track in a YouTube Music playlist gets the audio track; an audio track or SoundCloud track in a video playlist gets the artist's video; a YouTube track in a SoundCloud playlist gets the SoundCloud upload. In a video playlist, a video that isn't the artist's official music video (a promoter's or fan's upload, or the artist's own plain upload) gets the official music video when there is one; when there isn't (an independent remix, a song with no video) it stays as it is. Nothing is flagged; the suggestion carries `why: "format"`. Whether each YouTube upload is an audio track or a video, and how a video ranks for its song, is asked of YouTube once (1 unit per 50) and remembered in `trackKinds/`, which the bot follows with one listener (downloaded once at start, then only what's added) rather than reading it again for every run.
  - **Only suggestions that fit stay.** Each suggestion says what it is (`swap.kind`: `audio`, `video` or `soundcloud`). Every night a suggestion that doesn't fit its playlist's format is cleared: anything but a SoundCloud upload in a SoundCloud playlist, an audio track or SoundCloud upload in a playlist kept to videos, a video or SoundCloud upload in any other, and one on a track since flagged for a reason of its own (off-theme). The track is looked up again for one that fits, in the same run. Suggestions saved before they said what they are are checked with YouTube and kept only if they fit (a video, for a list kept to videos, only if it's the artist's own). The site hides a suggestion that doesn't fit straight away, and clears them when a playlist's format changes. Needs the latest `firebase-rules.json` published (`swap.kind`, `swap.why`, `swap.url`, `swap.img`, SoundCloud ids in `swap.cid`, and `trackKinds`).
- **Where matches come from, free first.** Each song stops at the first source that has one:
  1. **room history:** other uploads of the same song the room has played (`globalTracks`, linked by the play history).
  2. **year playlists:** the official Indie Discotheque year playlists on YouTube Music (about 27,000 tracks, read with no quota and shared with the [YOUTUBE MUSIC sync](#the-youtube-music-playlist) for 3 hours).
  3. **Song / Video toggle** (audio playlists, no search): YouTube Music pairs a music video with its audio track (the toggle above its player). The bot asks it for the track's own video when it still plays, and the room's other videos of the song.
  4. **YouTube Music search** (no quota). When its Songs search says "No results", the bot first starts a fresh session the way a browser does (the web app's current version and a new visitor id, read from music.youtube.com), then asks as YouTube Music's Android app (`YTMUSIC_ALT_CLIENT=off` turns that off; it rests 6 hours after three empty answers).
  5. **YouTube playlists** (audio playlists, no quota): YouTube's playlist search, then the first page of the top three playlists. YouTube's own searches (free and paid alike) never list YouTube Music's audio tracks, but people's playlists of a song or its album usually hold them.
  6. **YouTube search** (no quota): the artist's videos for video playlists, or an audio track if one shows.
  7. **Deeper looks** (audio playlists, songs every search above missed, `SWAP_MAX_DEEP` a run, default 300): the Song / Video toggle of the artist's official video YouTube's search found; **Apple's catalog** (iTunes Search, free, no key, one lookup every 3.2 seconds; `APPLE_LOOKUP=false` turns it off) for the album the song is on; the **artist's YouTube Music page** (its top songs, the single named after the song, and Apple's album); and the album's own **YouTube Music playlist** ("OLAK5uy_…", every track an audio track) from YouTube's playlist search. Apple never supplies a track itself, only the album to look in.
  8. **Paid search** (YouTube Data API `search.list`, 100 units): nightly runs and `!swapscan` only, and only for songs whose free search (5 for audio playlists, 6 for video playlists) didn't answer at all. It finds the same as the free one, so it's a stand-in for when YouTube stops answering the bot's free searches. The songs in the most lists go first, within `SWAP_API_UNITS` a day (default 1,000: 10 searches; `0` turns it off). A song it misses isn't paid for again for 30 days.
- **A track the bot flags while playing** is looked up straight away (free sources only).
- **Getting through everyone, free.** The free sources are paced, not metered, so the work is spread over the day instead of crammed into one night:
  - **Catch-up passes.** When a run ends with tracks over its search limits, another pass follows in 30 minutes (`SWAP_CATCHUP_MINUTES`), and another, until nothing waits. A source that was rate-limited gets two hours' rest first. All passes together stay within `SWAP_DAILY_SEARCHES` (6,000) free searches and `SWAP_MAX_PASSES` (24) a day; the rest waits for the night.
  - **Nobody is skipped.** Someone whose lists weren't finished is marked so (`swapScans/<uid>` = 0) and picked up by the next pass whether or not they come back. Someone finished waits until they're next seen.
  - **People who come online go first.** When someone comes online and their lists haven't been looked through for 20 hours (`SWAP_RESCAN_HOURS`), a pass starts within five minutes, with them at the front.
  - **One pace per service.** Nightly runs, catch-up passes, the YOUTUBE MUSIC sync's lookups and a track flagged mid-play share one pace for each service (searches 2.5 s apart, the Song / Video toggle 1 s, Apple 3.2 s), so running side by side never asks faster than one run alone.
  - **One lookup per song, everywhere.** A song in fifty people's lists is looked up once, and every answer is remembered for 30 days.
  - `!swaps` starts with the next pass, what's waiting, and the day's searches.
- **When YouTube Music's song catalog doesn't answer:** from some servers its Songs search says "No results" for everything. Until a search in a run has come back with songs, an answer without songs isn't trusted. After three, the bot searches a song YouTube Music certainly has (`YTMUSIC_CANARY`, default "Daft Punk One More Time"). If that has no songs either, YouTube Music isn't asked again that run (the other sources carry on), and nothing it couldn't answer is remembered as "no match". Answers saved before the newest sources existed (no `v: 4`) that found nothing are searched again.
- **`!ytmtest Artist - Title`** (mods) shows what YouTube answers the bot's server for a song: YouTube Music's Songs search, its full search's songs, artist videos and fan uploads, the best match, and YouTube's search (videos, and audio tracks among them).
- **The owner** gets one private notice (toast, and a push when away) when new swaps are ready. "Not this one" on the site keeps that match from being suggested again for 90 days.

**What it costs each night:**
| | |
|---|---|
| Free sources | no key or quota (`lib/ytmusic.js`). One lookup per song (and kind), shared by every copy and spelling in every list, remembered for 30 days in `swapCache/` (a video answer apart from an audio one); searches paced (one every 2.5 seconds) and each kind capped (`SWAP_MAX_SEARCHES`); the rest wait a night |
| YouTube Data API checks | 1 unit per 50 matches checked. Matches confirmed in the last 7 days aren't checked again, and a next-choice match only when the one before fails. Usually a few units a night |
| Paid search | 0 units while the free searches answer; at most `SWAP_API_UNITS` (1,000) a day when they don't |
| Database | only people seen since their last scan (`swapScans/`), only the flagged tracks of their lists (an indexed query on `flagged/date`), never whole playlists; two small reads a song in `globalTracks` |

The log and `!swaps` say what each run did: how many songs each source matched, the searches, and the YouTube units used (search units apart).

**Needs the latest `firebase-rules.json` published** (the `flagged/date` index, `swapCache`, `swapScans`, and the bot reading `playlistPrefs/<uid>/format`; until that last one is published every playlist counts as YouTube Music). Until then the run stops before reading any playlist and the log says so. YouTube Music's search isn't a public API: if YouTube changes it, searches find nothing (the log says `YouTube Music returned nothing` or `isn't answering`), no suggestions are made and nothing else is affected. If the server's region gets no songs from YouTube Music, the same happens. `SWAP_SUGGESTIONS=false` turns it all off.

## the year-end countdown
Every New Year's Eve the bot counts down **The Indie Discotheque 100**: the songs the room has loved most since it began, from number 100 up, with number one starting on the stroke of midnight (in `COUNTDOWN_TZ`, else `TZ`, else `America/Detroit`: Eastern). It runs itself every year; nobody needs to do anything.

**How the songs are ranked** (`tools/history/countdown-score.js`, from the [play history](#play-history)): every DJ who has ever played a song is one vote for it. Playing it again in later years adds a little, always less than one more DJ would, so one DJ who plays a song over and over can't carry it. A DJ's vote fades the longer since they last played the song, to half after 8 years: songs the room keeps playing hold their place, and songs it moved on from drift down, so the list moves every year. Years in the room count, plays count on a log scale (at most 3 a DJ a year), and DJs playing it this year give it momentum. Then the world has its say: the song's listeners on Last.fm, ranked against the other candidates, move its score up or down by up to 20%, so between two songs the room loves about the same, the one everyone knows comes first. Last.fm never decides which songs are in: a song needs 4 DJs or 4 years of plays. Holiday songs are left out, and an artist has 3 songs at most (the repository variable `COUNTDOWN_PER_ARTIST` changes that; `countdown.csv` lists what the cap left out), and an artist's songs are at least 5 places apart (`COUNTDOWN_ARTIST_GAP`): never 3, 2 and 1 by one artist. When two land closer, the lower one moves down just far enough and the rest keep their order (the CSV notes it). The bot keeps them apart again when a song drops out. Every song carries why it's there ("Played by 41 DJs over 11 years · 1.8 million listeners on Last.fm"), which the room, the stage and the radio show.

The weekly Play history run works the ranking out again and saves it where only the bot can read it (`countdownRank`), so the order is a surprise until it plays. Its `countdown.csv` (in the run's reports) has every candidate's numbers, to check that the list makes sense. Without a ranking the all-time chart stands in.

**December** (`lib/countdown.js`, `lib/countdown-build.js`): each day the bot puts the night together from the latest ranking. Each song plays from Discover's working copy (a YouTube Music audio track when there is one: no video intro to talk over), else the room's own uploads, each checked that it plays and isn't over 12 minutes; a song with nothing that plays is left out and the next moves up. Last year's list gives each song its movement (up 4, down 2, new, back). The start time is worked back from midnight. 36 hours before the start the plan is fixed, and every upload is checked again every 6 hours and 45 minutes before the start: a song whose every upload stopped playing drops out and the songs below move up.

**The night:**
- Reminders in chat a day, 6 hours, 2 hours, an hour and 30 minutes before.
- `COUNTDOWN_HOLD_MIN` (15) minutes before the start the bot **holds the decks**: the waitlist is cleared, everyone seated steps down (whoever is playing finishes their song) and nobody can `!addme`, `!add`, `!skip` the bot, `!upbot`/`!downbot`, `!lock`/`!unlock` or `!move`, mods included, until number one starts. The bot keeps the music going and cuts its last song to end when the countdown starts.
- A song that would still be playing at the start (a rehearsal called while one plays, or a very long one) ends **at the start, on the second**. Broadcast Pal and the site know that time from `countdown/info`, so they fade the song out to it, and Eve opens the show over it.
- **The clock** (`lib/countdown-plan.js`): each time a song starts, the time left until midnight is set against the songs still to play before number one, in full. When that's too long (the start is rounded up to 5 minutes, and every lookup between songs costs a second or two, measured as it goes), each song gives up a fair share from its end: its outro first (the last fifth, at most a minute), and only if that's not enough, more. When it's too short (a song couldn't be played), a song that just missed the list plays as a bonus, cut to fit. The last song before number one ends exactly as the time runs out. Number one is never cut. The shortened length is the song's `duration`, so the site's progress bar and the radio's announcer follow it.
- The bot plays the list from its plan, not its playlist, which is never touched (and the no-repeats rule doesn't apply). A song whose upload breaks on the night plays from its next upload, or is passed over (its place says so).
- Each song is announced in chat (`#37 · Cut Copy - Hearts On Fire · ▲4 from #41 · Played by 23 DJs over 9 years`), published once it starts (`countdown/years/<year>/<rank>`), and carried in `songToPlay.cd` for the site's stage and Broadcast Pal's announcer. "The top 10 starts now" at number 10.
- Number one: the decks open again. When it ends, the bot's next turn plays its own playlist as always.
- Social posts are started at the start, after every ten songs, at the top 10 and at number one (`lib/social.js`, kind `countdown`); the site's hourly posting covers the weeks before and the days after.
- A restart picks up where it was: the plan and how far it got are saved after every song. A bot that was down at the start catches up by cutting the songs left.

**Rehearse it:** `!countdown rehearse` (supermods) holds the decks for 2 minutes, then counts down 5 songs from below the list (no spoilers) to a number one as soon as it can; `!countdown rehearse 8 9:30pm` counts down 8 to 9:30. Rehearsals are never posted, and once one ends the site and the social posts go back to the real countdown. `!countdown stop` ends one (or the real thing), `!countdown resume` undoes that, `!countdown build` puts this year's plan together now and `!countdown check` checks every song again; both say only totals.

**Earlier years:** the list is also worked out for every year before the first one counted down live, from 2016 (the first year the logs name who played each song), each as the history stood on that year's December 31: only the plays before then, votes fading from then (`tools/history/countdown-backfill.js`). They're on the list's page, marked as worked out afterwards, and give the first live countdown last year's list to move against. The weekly Play history run does it once by itself; tick **countdown_backfill** on the workflow to do it again. No first DJ is named. A year counted down live is never written over.

**A link in each song's chat line** goes to that song's own page in the room's Last.fm profile (every time the room played it; the site shows it as "our plays on Last.fm"). The ranking looks it up in the room's scrobbles (`tools/history/lfm-links.js`), spelled as the profile has it, and the bot carries it through the night (`url` in `countdownRank` and the plan). A song the profile doesn't have gets no link, never Last.fm's front page; in a line too long for chat, the listeners give way to it.

**Last.fm as it stood at each year's end**, never today's, so a song that took off later doesn't rank or show in an earlier year's list as if it had then. Kept for good in `countdownLfm/<year>/<song>` (the bot's alone: `{n, how, at, a, t}`):
- **From 2026 on, on the night** (`lib/countdown-lfm.js`): on New Year's Eve (in the countdown's zone; up to January 3 if the bot was down) the bot asks Last.fm once for every song in the night's plan and its reserves, keeps the numbers (`how: "dec31"`), and puts them on each song's "why" ("· 1.8 million listeners on Last.fm"), on rows already revealed too. The order, fixed 36 hours before, stays as ranked.
- **The years worked out afterwards** (`tools/history/lfm-past.js`): each song's Last.fm page as the Wayback Machine saved it around that December 31 (the copies either side, in proportion, or one within 120 days: `"archived"`); else today's number scaled back by how much of the song's life (from its first year in the room) had passed then, corrected by how far that was off for that year's archived songs (`"estimated"`: it ranks, but no number is shown). Only each year's best 200 by the room's own score are looked up, 4 seconds apart (archive.org's limit), at most 3,000 requests and 90 minutes a run, stopping when 5 requests in a row go unanswered; each year is published as it's done, and a song not reached isn't kept, so the next run asks for it. Kept numbers are never asked for again. Tick **countdown_backfill** once to work the earlier years out this way.
- **When archive.org refuses GitHub** (it did on December 11, 2026: every number was estimated), gather them from a computer it answers: in the bot's folder, with its `.env`, run `npm run history -- wayback-lfm --write` (Node 22.5 or later; a few hours at archive.org's pace; stop it any time and run it again to carry on). It looks up each backfilled year's published songs and saves only the numbers it finds (`"archived"`). Then run Play history with **countdown_backfill** and **publish** ticked: the lists are ranked by those numbers and show them.

**Where it lives:** `countdownRank`, `countdownPlan/<year>` and `countdownLfm/<year>` (the bot's alone), `countdown/info` (the name, size, start and status) and `countdown/years/<year>` (each song once it has played), public. Needs the latest `firebase-rules.json` published.

## every song's release
Like Intergalactic FM's now playing, every song carries its **original release**: the album (or EP or single) it came out on, that release's **label** and **catalog number**, the **year**, and the **artist's country** (as a flag). `lib/release.js`, `lib/release-sources.js`, `lib/release-parse.js`, `lib/release-pass.js`.

- **Original releases only.** The year is the recording's first release. The album, label and catalog number come from one release, so they belong together: the album the song is on (or the EP) if it came out within two years of the song, else its first release (an early single). Only that first year's editions count, physical ones (vinyl, CD) first, the one with the label's own catalog number first; never a reissue, remaster, deluxe or anniversary edition, a repress or a compilation. What's on sale today (Apple's catalog, the song's YouTube Music upload) only counts when its ℗ year is the original year.
- **Sources**, in order of trust: MusicBrainz (free; one request a second, as it asks, with the bot's name and the site's address), Discogs (with `DISCOGS_TOKEN`), the song's YouTube Music upload ("℗ 2008 Modular Recordings", "Released on:", the album), and Apple's catalog. A label is the label as people say it ("Atlantic Records", not "Atlantic Recording Corporation for the United States…"); a distributor (The Orchard, DistroKid, ADA…) or a publisher is never one; an artist on their own label, or none, is "self-released". A barcode isn't a catalog number. The year is never after the room first played the song. The country is the artist's (where MusicBrainz says they're primarily from), never the label's or the release's; each artist's is looked up once.
- **The flag is the artist's, never a song's** (`lib/artist-country.js`): one country an artist, kept at `artistInfo/<artist>` (public: `{a, cc, at}` and a mod's correction, `fix: {cc, by, at}`), and every song of theirs shows it. `<artist>` is the credited artist without the guests they feature, keyed the way the site keys artist pages ("Cut Copy feat. X" is `cut-copy`). The first country a song's lookup finds is kept for its artist; a later song's lookup never changes it. A mod's correction (`!release country AU`, or the site's song sheet) goes for all the artist's songs at once, on the stage the moment it's saved; `!release country none` goes back to what was found. Songs kept a country of their own before this: once, a minute after the bot starts, each artist gets the one most of their songs had, and mods' corrections on songs move to their artist (the latest wins), noted at `releaseCache/migrated/artistCountry`.
- **As each song starts**, what's known goes out with its facts (`tagUpdate/adamData/release`: `{y, alb, l, cat, cc}`, `cc` its artist's) for the stage and the radio's announcer; a song not looked up yet is looked up then (its YouTube Music text included) and published when it's found, usually within seconds.
- **Ahead of time**: as each song starts, the next two songs of each DJ on the decks (their chosen playlist, else their queue) are looked up if they haven't been, so theirs is on the stage the moment they start (`lib/release-ahead.js`). Everything found is kept (`releaseInfo`) and used from then on, without asking anyone again for a year (a month when nothing was found).
- **The library**, most played first, a page of songs every 10 minutes (about 200 an hour, MusicBrainz's pace), carrying on after a restart (`releaseCache/cursor`); at the end it goes round again a day later for songs nothing was found for (after a month) and new ones.
- **Mods correct it**, field by field, on the site (a song's sheet: **Edit release**) or with `!release` (above), for any song, played yet or not. A correction (`releaseInfo/<track>/fix`, with who and when; the country at the artist's `artistInfo/<artist>/fix`) wins and is never looked up over; the rest of a song a mod got to first is still looked up, under the correction. The stage has it the moment it's saved.
- `releaseInfo/<track>` is public (the history's track, or `u` and the upload for a song it hasn't linked yet), so the site can show it anywhere. A new upload plays before the history links it, so its release is saved under `u` and the upload; once it's linked, the record moves to its track (`lib/release-adopt.js`): the next time the bot reads that song, and on every look through the library (one query for the `u` records). The track's own lookup and corrections win over the upload's. Needs the latest `firebase-rules.json` published (`releaseInfo`, its `fix` for mods, `artistInfo` and its `fix` for mods, `releaseCache`).

## the YOUTUBE MUSIC playlist
The bot keeps its playlist called **YOUTUBE MUSIC** in step with the official Indie Discotheque year playlists on YouTube Music (2001 to 2027, about 27,000 tracks). Every day at 5 a.m. (`YTMUSIC_SYNC_HOUR`, in `TZ`), and a few minutes after a start when the last sync is more than a day old, it:
1. **checks every track** in the list with the same rules the bot uses before every song (`lib/checks.js`).
2. **replaces broken tracks** (gone, private, blocked, not embeddable, age restricted, flagged broken; YouTube and SoundCloud alike) in their place with the same recording from YouTube Music, found and matched exactly the way [swap suggestions](#swap-suggestions) are (the same sources: the room's history, the year playlists, YouTube Music's Song / Video toggle and search, people's YouTube playlists, YouTube's search, artist and album pages guided by Apple's catalog, then the capped paid search; title, artists, version and length) and checked to play here. **Only YouTube Music audio tracks are ever used**: YouTube confirms each match is an Art Track (an "Artist - Topic" upload or "Provided to YouTube by …"); videos, "Official Audio" and fan uploads are never put in. A track flagged automatically (gone, blocked, not embeddable, age restricted: codes 1–7) that YouTube says plays again is **unflagged**, as the site's playlist checker does. The track keeps its tags and remembers where it came from (`swappedFrom`). A track with no match **stays in the list**, flagged so the bot skips it, and later syncs keep looking. A track the bot flags while playing from this list is replaced straight away.
3. **adds new songs** from the year playlists, oldest year first: only tracks that can play here, and **never DJ-mixed compilation tracks** ("(Mixed)" in the title, or an album "Mixed by …", "(Mixed)", "Continuous Mix", "DJ Mix", "Mix Cut"). Remixes, "Unmixed DJ" editions and songs called "Mixed Emotions" are fine.
4. **swaps YouTube videos for YouTube Music tracks**, first through YouTube Music's own Song / Video toggle for the video: every playable track that isn't a YouTube Music audio track (anything not uploaded by an "Artist - Topic" channel: music videos, "Official Audio" uploads, fan uploads), in the list or coming in from the year playlists, is replaced by the same song's audio track: same artists, title and version, a length within 45 seconds or 30% of the video's (intros and outros), never DJ-mixed. It takes the video's place and gets YouTube Music's name for the song ("Radiohead - Karma Police", not "… (Official Video)"). When the list already has that audio track, the video is removed. A video with no audio track yet **stays**, and later syncs keep looking.
5. **removes duplicates**: the same upload twice, or the same song (title, artists and version) within 3 seconds (`YTMUSIC_DUPE_SECONDS`) of the same length. The copy kept is a **YouTube Music track** if there is one, **the earliest in the list that can play**. Each track saves when it joined (`added`) and its length (`duration`), so "earliest" holds through shuffles and a track that breaks later can still be matched.
6. **shuffles** the whole list.

**Flags stay.** A track someone flagged for a reason of their own (off-theme, low quality), video or not, is never replaced, renamed or unflagged, and no copy of it from the year playlists is added. Tracks flagged as broken stay flagged until a working copy replaces them. When duplicates include such a copy, that copy is the one kept, with its flag.

**Only this playlist changes.** The bot's other lists and everyone else's are never touched. Tracks saved by their title alone ("Lose Control") get their artist from their " - Topic" channel ("Young Franco - Lose Control"), the name the room already shows when they play. Everything is saved in one transaction at the end, so a track the bot plays, moves or flags meanwhile is never lost or doubled, and a sync that stops (YouTube's quota, an outage) changes nothing. If the bot has no playlist by that name, the first sync makes it.

**Catch-up syncs:** while tracks still wait for a lookup (the search limits), another sync follows an hour later (`YTMUSIC_CATCHUP_MINUTES`), up to 8 a day (`YTMUSIC_MAX_CATCHUPS`), without reshuffling the list. Its lookups share the swap search's pace and saved answers.

**What it costs:** the year playlists and the searches come from YouTube Music with no key or quota (`lib/ytmusic.js`); when YouTube Music can't answer for a playlist, the bot reads it with the YouTube Data API instead. Checking tracks is 1 YouTube Data API unit per 50: about 550 units a sync for 27,000 tracks, of the 10,000 a day. Lookups are remembered for 30 days in `swapCache/`, shared with swap suggestions (so the nightly swap search's finds for this list are reused, and the other way round); searches are paced one every 2.5 seconds and capped at 1,000 per source a sync (`YTMUSIC_MAX_SEARCHES`), and the paid search shares swap suggestions' daily `SWAP_API_UNITS`. Matches in the room's history and the year playlists need no search at all. Broken tracks go first, and anything over the cap waits for the next day's sync, so thousands of broken tracks or videos are worked through over a few days. While it runs, `!ytmusic` says how far the lookup is (`looking up songs (500 of 6949)`).

**What it downloads:** the list once a sync (about 5 MB), and nothing for saving it. The database sends a write back to whoever is listening there, its writer too, so the bot follows the list only while a sync works on it, lets go, then saves the shuffled list in one write (`lib/held-list.js`; saving it in a transaction sent the whole list back twice, 9 MB a day). A catch-up sync that changes a few tracks keeps following it, and the next one reads nothing. On a server with very little memory, `YTMUSIC_KEEP_LIST=false` lets go after every sync. Tracks it adds or replaces are saved without their watch page, which follows from the video id.

**A new year:** add its playlist at the top of `lib/year-playlists.js`, or set `YTMUSIC_SOURCES` in `.env` (`2028=link, 2027=link, …`; it replaces the built-in list).

`!ytmusic` says what the last sync did in one chat line (replaced, still broken, unflagged, videos swapped, new, duplicates, and why it stopped early, if it did); the log (`youtube music: …`) and `ytmSync/summary` have the full summary, with where the replacements were found. Needs the latest `firebase-rules.json` published (`ytmSync`, where the last sync is remembered); until then the log says so and the bot syncs after every restart. `YTMUSIC_SYNC=false` turns it off.

## genre playlists on YouTube Music
A public playlist for each genre on the room's YouTube account, **"Indie Discotheque · Nu-Disco"** and so on: the genre's 50 room favorites (its most played YouTube songs here, from the weekly [play history](#play-history)), with the genre's line and a link to its page on the site in the description (`SITE_URL`). The site's genre pages link to them. Genres with fewer than 20 YouTube songs get none. Every day at 6 a.m. (`YTM_PLAYLIST_HOUR`) the bot brings each playlist in step with that week's favorites: songs that dropped out are taken out, new ones added, and a song YouTube won't take (gone, private) is skipped for 30 days with the next one in its place (`lib/ytplaylists.js`).

**What it costs:** adding or taking out a song is 50 of YouTube's 10,000 daily quota units, so a run spends at most 4,000 (`YTM_PLAYLIST_UNITS`), biggest genres first, and stops there: the first fill takes a couple of weeks, after which a day's changes are a few hundred units. `!genrelists` says how the last run went.

**Connect the account (once):**
1. In the [Google Cloud console](https://console.cloud.google.com/), in the project that has the bot's `YOUTUBE_KEY`: **APIs & Services → OAuth consent screen**: set it up (External), add yourself as a test user, then **Publish app** (a test-mode sign-in stops working after 7 days).
2. **Credentials → Create credentials → OAuth client ID → Desktop app.** Copy its client ID and secret.
3. On your computer, in this repository: `node tools/youtube-auth.js <client id> <client secret>`. Sign in as the YouTube account that should own the playlists (Google warns the app isn't verified: **Advanced → Go to …**), and allow it.
4. Put the three lines it prints in the bot's `.env` and restart the bot. `!genrelists run` (mods) starts the first run straight away.

If the sign-in is ever refused (the account's password changed, access removed), `!genrelists` and the log say so: run step 3 again. A playlist deleted on YouTube is made again the next day.

## social posting
The site posts the room's new releases, weekly chart and more to Instagram, Facebook, Threads, Bluesky and Discord from a GitHub Actions workflow ([firetable-user](https://github.com/indiediscotheque/firetable-user), `.github/workflows/social.yml`; its README, "social posting", says what and when). GitHub's own schedules run late or get skipped, so the bot starts that workflow itself once an hour, at 17 minutes past (`lib/social.js`). The workflow decides what's due; a start with nothing due finishes in a minute or two.

To turn it on, make a token the bot can start the workflow with:
1. GitHub → your picture → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Name it (e.g. `hostbot social posting`), pick the **expiration** (the longest allowed, or no expiration if it's offered), and set **Resource owner** to `indiediscotheque`.
3. **Repository access → Only select repositories → `firetable-user`**.
4. **Permissions → Repository permissions → Actions: Read and write** (Metadata: Read-only is added by itself). Nothing else.
5. **Generate token**, and copy it.
6. On the server: `nano ~/firetable-hostbot/.env`, add `SOCIAL_GITHUB_TOKEN="github_pat_…"`, save, and `pm2 restart hostbot`.

The bot's log then says `social posting: starting social.yml in indiediscotheque/firetable-user every hour at :17`, and `!social` in chat says when it last started it, or why GitHub refused (a wrong or expired token, or one without Actions access). If the organization requires approval for fine-grained tokens, an owner approves it under the organization's Settings → Personal access tokens. When the token expires, make a new one the same way.

## discover
The site's Discover side shows the library to everyone, signed in or not. Most of it reads data that's already public (Recent, Fresh, the play history's songs and genres, tempos). The bot publishes the rest under `discover/`, which anyone can read and only the bot writes (`lib/discover.js`; the charts themselves are worked out in `lib/charts.js`):
- **Room charts** (`discover/charts/<period>/<id>`): this week's (`2026-W45`), month's (`2026-11`) and year's (`2026`) most played songs, from the play log, and the all-time chart from the play history's counts. A play counts when the song ran out or played for 30 seconds; fires never change a chart. Weekly charts show places up or down, new entries, re-entries and weeks in a row. Weeks run Monday to Monday in `TZ`. The week's chart is rebuilt a minute after each play; the others once a day. Each period is finished off once it's over, so old charts stay as they ended, and `discover/chartIds/<period>` lists them.
- **New releases** (`discover/new`): songs in the current year's playlist (and last year's, January to March) released in the last 90 days, newest first, whether or not the room has played them yet. Songs join the year playlists whenever, so each one's release date is looked up once on YouTube ("Released on" for "Artist - Topic" uploads, otherwise the upload date; 1 quota unit per 50 songs) and kept in `discoverCache/`. Each comes with its room plays, who played it first, and its artwork colour. Once a day.
- **Theme nights** (`discover/themes/index`, `discover/themes/night/<id>`): plays under one room theme, no more than 2 hours apart, with their songs in order, DJs and fires. The bot saves the theme and the `!hot` fires with each play (`playLog` `th` and `f`) since November 2026, so the archive starts there and grows. The latest night is updated a minute after each play, and the whole archive once a day. Nights under 3 songs are left out. Chart rows show their fires too, but fires never change a chart.
- **Genre playlists** (`discover/ytm/<slug>`): each genre's YouTube Music playlist id, once the bot has made it (see [genre playlists on YouTube Music](#genre-playlists-on-youtube-music)).
- **Fires earned** (`discover/fires`): each DJ's `!hot` fires since November 2026, how many of their plays got any, and their 10 most-fired songs, plus `index`, every DJ by fires. Rebuilt once a day. DJs who turned off "Show my name on public pages" aren't listed.
- **The week in numbers** (`discover/stats/<week id>`, the weeks listed in `discover/statsIds`; `lib/room-stats.js`): what the site's Charts shows above a week's songs. Plays, songs, artists, DJs, hours of music, fires, songs played to the end and first plays here; each day (Monday to Sunday, the chart week's) and each hour (UTC, so the site can show each visitor their own clock); the week before and the average of up to 8 weeks before; the 10 most played artists and DJs; and the room's genres over this week and the 5 before (each song's first genre from the play history). It never lists the week's songs: those are the chart's. Rebuilt a minute after each play from the play log in memory (the genres are a few bytes a song, read once a week), and the week before once more each day, so its numbers are final. First plays come from `pc` on each play log entry (the room's plays of the song before it, saved since December 2026); a week with older plays shows none.
- **Your listening** isn't the bot's: each member's browser keeps what they heard (`listens/<uid>/<day>`, `listenWeeks/<uid>/<week>`), readable and writable by that member alone. The bot never reads it.
- **The chat peek is retired.** It published the last 20 chat messages at `discover/chat`, readable by anyone; the site never showed it (the chat is for members only), and building it downloaded every message a second time. The bot clears what's left of it once a day.

**What it costs.** The database bills every byte it sends, so Discover is built to send little. The bot keeps the last 70 days of the play log in memory (one listener, downloaded once at start, then just each new play), so the chart after each song reads nothing; the year's chart, theme nights and fires read the longer span once a day, in one read they share. A chart or theme night is written only when it changed, and a finished chart is remembered instead of read again. The site follows Discover's live data only while Discover is open.

Every song is named the room's way: the tags the room has for its upload (`globalTracks`: a mod's fix, or what its plays saved) replace the ones a row was built from (the play's, or YouTube Music's for a new release). A mod's fix (the site's tag editor or `!fixtags`) goes on the charts, new releases, theme nights and fires already published the moment it's made, field by field. And it shows everywhere at once, on pages built before it too (`lib/tag-fixes.js`): the fix is noted in `discover/fixes` (by upload, by track, and an artist respelled by their old spelling), which the site reads once a visit and puts on every row it draws: the library's pages, every chart, the countdown, search. Once a day, on a day with new fixes, they go on everything published for good: every chart, finished weeks, months and years and the all-time chart included, and every year's countdown. A fix leaves `discover/fixes` once the library has been rebuilt with it (the play history keeps it: a mod's fix is final there, `tools/history/mod-fixes.js`), or after 30 days, so the list stays a few KB. The fix goes on the copy of the song that Discover plays and sends to the room too (`discover/play`), so it shows live when that copy is played (`lib/tag-copies.js`): at once, when the copy's saved tags name the same recording, and in the daily pass for the copies found since.

Members choose whether their name shows on these public pages: `users/<uid>/publicName = false` (a setting on the site) shows them as nobody in charts, new releases, theme nights and fires. The site also saves which Discover page each new member first came from (`users/<uid>/foundVia`, set once), so you can tell which pages bring people in.

**Deleting an account** (`lib/goodbye.js`): the site writes `deleteRequests/<uid>` and deletes the sign-in itself. Two minutes later the bot removes what's theirs: profile, playlists, listens, grabs, notices, chat, wishlist and trades. Their cards become lost cards, and songs they played stay, by "A former DJ". It looks once more after an hour, then drops the request. `users/<uid>` keeps only `{publicName: false, deleted: <when>}` so nothing public names them, their name can't be taken again (`nameClaim` "-gone") and `goneNames/<name>` keeps it out of the next publish. The play log keeps its rows, so counts stay right, and a ban stays. **Publish `firebase-rules.json` for this to work.**

Needs the latest `firebase-rules.json` published (`discover`, `discoverCache`, the user settings, including `users/<uid>/featured`, the up to 6 cards a member picks for their DJ page, and indexes on `globalSongs/plays` and `globalTracks/song`); until then the log says once what it couldn't save and the bot carries on. The all-time chart needs the [play history](#play-history) published. `DISCOVER=false` turns it all off.

### Discover's playable links
Every song Discover shows (the library's genre, artist, DJ and year pages, the song search, the charts, new releases and every year's [countdown](#the-year-end-countdown) list) links to one upload, the one the room played last. Uploads break: videos are taken down, made private, blocked or no longer embeddable, SoundCloud tracks become previews. So the bot works out what Discover should play for each song (`lib/discover-play.js`) and the site plays that: the best working copy of the song there is, in this order, everywhere in Discover:
1. **its YouTube Music audio track** (art track), whether the lookup finds it or the room has played an upload of the song that is one;
2. **a SoundCloud upload that plays in full** (never a Go+ preview), the song's own or one the room has played;
3. **a YouTube video**: the song's own when it plays; when it's broken, the **artist's video** (the official music video first), then **another upload** of the song the room has played that still plays.

So a working music video gives way to a SoundCloud copy that plays in full, and a working SoundCloud upload only to an audio track. With no working copy anywhere **the link stays as it is**, and the song is looked up again a week later, until a copy turns up.

What to play is published at `discover/play/<type><cid>` (`{t, c, k}`: the type, the upload, and `a` an audio track, `v` a video or `s` SoundCloud, plus a SoundCloud copy's page and artwork); no entry means the upload itself. The site asks for the songs on the page as it draws them (a small read each, once a visit), plays and saves (to a playlist, the crate or the room) the copy that plays, and shows its artwork in place of a broken video's grey thumbnail.

- **How songs are looked up:** with the swap search's free sources (room history, the year playlists, the Song / Video toggle, YouTube Music's and YouTube's searches, artist and album pages), sharing its saved answers (`swapCache/`, 30 days) and its pace, so a song already looked up for someone's playlist costs nothing. Every match is checked to play here with the same rules as every song the bot plays (`lib/checks.js`). No paid searches.
- **When:** a pass every hour (`DISCOVER_PLAY_MINUTES`), waiting while the nightly swap run goes. Each pass checks the songs not checked for a week, the countdown's lists' first (newest year first, by rank, bonus songs too: each year is a page of Discover all year round), then the charts' and new releases', then the library's most played (`DISCOVER_PLAY_CHECKS`, 2,500 a pass: 50 YouTube units), and looks up `DISCOVER_PLAY_SONGS` (150) of those that aren't a working audio track. A song whose link broke or came back since is looked up again at once; a link whose copy stops playing is cleared.
- **What it reads:** the song index (`discover/lib/songs/`) only when the library is republished (weekly), the countdown's lists (`countdown/years`), the current charts and new releases every 6 hours, and its own progress (`discoverCache/play/`) once at start. Two writes a pass. When the library is republished, links for songs it no longer shows are cleared.
- The log and `!links` say what each pass did. `DISCOVER_PLAY=false` (or `DISCOVER=false`) turns it off. Needs nothing new in `firebase-rules.json` (`discover/` and `discoverCache/` already allow it).

## one copy at a time
Only one copy of the bot runs the room. The running copy holds `botLock` in the database; another copy (say, one started on a laptop with the live `.env`) logs `another copy of the bot is running` and waits, taking over only if the first stops. A copy that loses the lock to another stops itself (pm2 then restarts it, and it waits). Needs the latest `firebase-rules.json` published; before that the log says so and the bot runs as before.

## push notifications
People who install the site as an app (Add to Home Screen on iPhone/iPad, Install app on Android) and turn on **Settings → Push @mentions to this device** get a notification on their phone when someone @mentions them, even with the app closed. It works in desktop browsers too.
- **What's sent:** every mention that lands in the site's @ inbox, replies included (a reply to your chat message is filed and pushed like an @mention, titled "<name> replied"; `lib/mentions.js`, needs the latest `firebase-rules.json` published for `chatData/<id>/replyTo`); the bot's private notices (see below); and `@everyone` from mods and the bot, to devices that turned that on (at most one every 10 minutes). Tapping a notification opens the room's @ inbox; the app icon shows the unread count where the phone supports it.
- **Not sent:** while you're looking at the room (online and not idle), to people blocked either way, or for messages more than 10 minutes old. At most 6 a minute per person, to their 10 most recently used devices.
- **Setup: none.** On first start the bot makes a key pair (VAPID), keeps it under `pushVapid` in the database (only bot accounts can read it) and publishes the public half as `pushKey`; the log says `push: on (new keys saved in the database, …)`, then `push: on (keys from the database, …)` on later starts. It needs the latest `firebase-rules.json` published; until then the log says so and push stays off.
- Each device is saved under `pushSubs/<uid>/` (the site writes it; only that person and the bot can read it). The bot posts only to Apple's, Google's, Mozilla's and Microsoft's push services, removes devices those services say are gone, and drops devices not opened in 60 days.
- The notification's contact address (VAPID subject) is `SITE_URL`'s address, or `VAPID_SUBJECT` (a `mailto:` or `https:` address) if set.
- Changing the keys (setting `VAPID_*`, or deleting `pushVapid`) means every device has to sign up again; the site does it on its own the next time each one opens the room.
- `PUSH_NOTIFICATIONS=false` turns it off. Sent pushes are logged as `push: mention for <name> to N device(s)`.

## private notices
The bot doesn't @ping people in chat. What's meant for one person (someone gave you a card, your GRAB was too late, a mod put you on the bus, "are you there?" when you're on deck and closed the browser, the track you queued can't play) goes to `notices/<uid>/`: the site shows it as a toast and removes it, and the person also gets a push notification when they're away from the room. Notices left over after a day are cleared. Needs the latest `firebase-rules.json` published; until then the log says so once and the bot pings in chat as before.

## trading cards
Now and then (or with a supermod's `!printcard`) the bot prints a card of the song playing. Its chat message carries the card's id (`grab`), and the site shows a big GRAB button under it. The button sends `!grab <card id>` as a hidden bot command; typing `!grab` still works and takes whichever card is up. The first one gets the card and the room sees "<name> grabbed the card!" with the card; the DJ on it gets a notice ("<name> grabbed your card of …!", kind `card-grabbed`). A DJ can grab a card of their own only once it's been up a minute with nobody taking it (a notice, kind `grab-wait`, says how long is left); rookie cards are theirs at once. 1 card in 50 is a foil (`foil: true`), said in the printing message. Anyone too late, or grabbing a card that a newer one replaced, gets a private notice and their button greys out. Needs the latest `firebase-rules.json` published (the `grab` field on chat messages); until then the log says so once and the bot asks for `!grab` in chat as before.

**Surprise cards** (`lib/card-drops.js`): a DJ back on the decks after 3 days or more, or DJing here for the first time, may get a card of their song, printed at a random moment in the middle of it, with a greeting ("Welcome back, Ana!…"). The chance is highest on their first songs back and halves every 45 minutes; 4 hours in, it's over until they're away again. On average a visit after 3+ days brings about 0.6 cards and a first visit or one after a month or more about 1.2, before the conditions and caps below. A card prints only while the DJ is green (on the site, tab open, not idle) and at least two members are green, so someone's there to grab it; a new DJ or one back after a month gets theirs alone too. **The crowd** scales the odds: with 4 members green they're as above, halved with 2 or fewer and up to doubled from 8 (`crowd` in `lib/card-drops.js`); the same goes for fresh-track cards and lost cards' wait. Caps per DJ: 2 automatic cards in any 24 hours and 6 in any 30 days, fresh-track cards (1 in 15 songs new to the room at 4 green, stamped `auto: "fresh"`, drawn as First Play cards) and the special cards below counted in both. Neither cap ever stops a fresh-track card or a supermod's `!printcard` (which counts toward neither). Room-wide, automatic cards are at least 10 minutes apart. Each DJ's record is `cardDrops/djs/<uid>` (only the bot reads it); the first start reads the play log's last month once (`cardDrops/seeded`) so nobody counts as new on day one.

**Rookie cards**: a DJ's first card ever is their rookie card (`rookie: true`, found through the `cards/djid` index; `lib/card-rules.js`), and the site draws it with a gold foil frame, an "RC" shield and a "ROOKIE CARD" banner (firetable-user `js/card-rookie.js`). On a DJ's first song in the room, if they've never had a card, one is certain rather than a draw: it prints mid-song with "Welcome to the decks, <name>! Here's your rookie card.", as long as they're green, and it isn't held back by the room's 10-minute gap. If their first card comes some other way (a fresh-track card, `!printcard`), that one is the rookie card, announced as one.

**Special cards** (`lib/card-moments.js`), stamped `auto` with their kind and drawn with their own designs on the site (firetable-user `js/card-specials.js`):
- **Hot streak**: a song that gets 3 or more fires and more than any other tonight (the night runs 4am to 4am, `TZ`), at most 2 a night (`cardDrops/hot`); stamped `fires`.
- **Milestone**: a DJ's 100th, 250th, 500th, 1000th song in the room, then every 1000th, printed mid-song while they're green, or on their next song if they aren't; stamped `milestone`. Counts start from Discover's DJ pages, read once (`cardDrops/seededPlays`).
- **Anniversary**: a DJ's first song in the week from the anniversary of their first set (else of joining), once a year; stamped `anniv` (years).

**Trades** (`lib/card-trades.js`): a member offers one of their cards for someone's (`cardTrades/<id>`, `state: "open"`); the other accepts or declines in their card case, and whoever offered can cancel. The rules check that both still own the cards; the bot swaps the owners in one write when accepted (`done`, or `failed` with `why` if a card changed hands first), tells both, and lets unanswered offers expire after a week. **Wish lists**: a member marks cards they want (`cardWants/<card>/<uid>`, `wishlist/<uid>/<card>`, public); getting the card clears both. **Sets** (`lib/card-sets.js`): `cardSets/<djid>` counts every card printed of each DJ, so the site can show how much of a DJ's set someone has. **Card of the Week**: Monday from 7pm (`TZ`), the bot picks among members' featured cards the most wanted (ties at random), posts it in chat, notifies its owner (`card-week`) and saves it at `cardOfWeek`.

**Rookie cards on social media** (`lib/rookie-share.js`): a member who turns on sharing in their settings (`users/<uid>/shareRookie`, off by default) and doesn't hide their name has their rookie card put in `rookieShare/<card>` for the room's social posts (firetable-user `tools/social`); turning it on within 14 days of the card shares it then, and turning it off (or hiding their name) takes it back.

**Lost cards** (`lib/lost-cards.js`): while 3 or more members are green, a card nobody grabbed turns up again now and then, shown in chat with its GRAB button: a random wait averaging 75 minutes (never under 30), at most 4 in any 24 hours, never within 10 minutes of another automatic card or a card just put up. It picks among the newest 50 unclaimed cards, never one printed in the last 15 minutes.

**Every new card** (`lib/card-rules.js`), whatever printed it: never the same card twice (the same song by the same DJ; looked up through the `cards/cid` index), never a third card of the same DJ in a row, and the bot's own songs (when it DJs) at most 2 cards in any 30 days. Automatic cards (fresh-track and surprise) also skip a DJ who's on a quarter or more of the last 40 cards while other DJs have played this week, so the cards stay varied. A supermod's `!printcard` that breaks one of the first three gets "I can't print that card: <why>." instead; an automatic card that breaks any is skipped, and the log says why.

All of it needs the latest `firebase-rules.json` published (`cardDrops`, `cardTrades`, `cardWants`, `wishlist`, `cardSets`, `cardOfWeek`, `rookieShare`, `users/<uid>/shareRookie`, and the `cid` and `djid` indexes on `cards`); until then the log says so and those parts stay off. `CARD_DROPS=false` turns off surprise, special and lost cards and the Card of the Week; fresh-track cards, `!printcard`, trades and wish lists are unaffected.

## last.fm
With the `LASTFM_*` settings, each song is sent to last.fm as "now playing" and scrobbled when it ends, or when it's skipped after playing long enough by last.fm's rule (longer than 30 seconds, and played for half its length or 4 minutes).

**Setting it up, or a new API key.** The key can belong to any Last.fm account (make it at last.fm/api/account/create; the callback URL doesn't matter, `https://www.indiediscotheque.com/` will do). Since December 2026 every read (the play history's scrobbles, tags and listener counts, `!plays`, Eve's charts) needs that account to have **Pro**; scrobbling doesn't. `LASTFM_USERNAME` is the room's account, the one scrobbled to and read from, whoever owns the key. A session key belongs to one API key, so a new key needs a new one:
```bash
node tools/lastfm-auth.js <api key> <shared secret>
```
It opens Last.fm's "allow access" page (or prints the link): sign in as the room's account, allow it, and it prints `LASTFM_SESSIONKEY` (and the key and secret) for `.env`. Then restart the bot. With the key and secret already in `.env`, `node tools/lastfm-auth.js` alone does the same. The play history's `LASTFM_APIKEY` secret on GitHub changes with it.

## timing
Song start times (`songToPlay/started`, and the "when" of each play) use the database's clock (`.info/serverTimeOffset`), the same clock firetable-user uses. Every listener's position, the progress bar and the DJ's bop line up even if this server's clock drifts.

## tempo lookups
When a song starts, the bot looks up its BPM on Deezer's public API (no key needed): it searches for the artist and title, and tries up to four matching versions of the song, since Deezer has no tempo for many tracks. Results, including "not found", are cached per track in `bpm/`, and the playing song's tempo is published as `songBpm`. A tempo set with `!bpm` is never overwritten by a lookup. `bpm/` is indexed by `bpm`, so the site's tempo pages (a song's BPM tag opens `#discover/bpm/128`) ask for just the songs near one tempo. "Not found" results from an older version of the lookup are tried again.

## fires for the live stage
The playing song's 🔥 count (one per person; 🌧 takes theirs back; a reaction sent for the song before doesn't count) is published as `songFires` `{started, count}`, readable by anyone, and cleared when the next song starts. The site's live stage for other sites (firetable-user `embed/stage/`, shown on QueUp) can't read the chat, which is for members only, so it burns its fire from this. It needs the latest `firebase-rules.json` published.

## grab stats
When someone adds a track to their playlist from the stage, Recent, Fresh or Discover, the site records it under the DJ who played it (`grabs/<dj>/<track>/<listener>`, private to that DJ). The bot follows `grabs/` with one listener and keeps each DJ's sum at `grabCount/<uid>` (`n` grabs over `t` tracks, and the latest grab's track and time, for the site's "someone added your track" toast), written only when it changes (`lib/grabs.js`). The site reads that one small node instead of downloading every grab a DJ has ever had at every sign-in. Needs the latest `firebase-rules.json` published (`grabCount`, and the bot reading `grabs/`); until then the log says so once and the site counts grabs itself, as before.

## lean playlist tracks
Every member's site downloads their whole open playlist on every visit, and the database bills every byte it sends, so a track keeps nothing that follows from it: a YouTube track's thumbnail (`https://i.ytimg.com/vi/<id>/…`) and watch page (`https://www.youtube.com/watch?v=<id>`) are built from its id wherever they're shown (`lib/tracks.js`). The site saves new tracks that way, and the bot drops them when it moves a played track to the bottom of its list, so active playlists get lighter as they're played. SoundCloud artwork and pages, other images, and links with a start time are kept.

## importing a list of songs
On the site, **Import → A list of songs** takes pasted "Artist - Title" lines or a CSV (as exported by other services) and asks the bot to find each song: `importJobs/<uid>/<job>` (`items` [{a, t, d?}], the playlist's `format`). The bot (`lib/imports.js`) answers in `results/<i>`, ten songs at a time so the site fills in as it goes: the room's own upload of the song first (any spelling the play history knows, through `globalSongKeys`, checked that it still plays: 1 YouTube unit per 50), then the swap search's free lookups (the year playlists, YouTube Music, people's playlists, YouTube's search; no quota). The playlist's format decides what fits: YouTube Music lists get audio tracks first (the room's video stays a choice), video lists the artist's own videos and never audio tracks, SoundCloud lists the room's SoundCloud uploads or SoundCloud's search. A song the day's searches couldn't reach is marked for later, not as not found. One job at a time; the site deletes a job when it's done with it and the bot clears any left after a day. Needs the latest `firebase-rules.json` published (`importJobs`); until then the site says the bot can't look songs up yet.

**Spotify playlists:** nothing to set up. The bot publishes `discover/caps/spotify` while it can read Spotify playlists (checked at start and hourly) and the site's Import offers **Spotify**: someone pastes a playlist's link, the job carries `spotify: <playlist id>`, and the bot reads the playlist from its public embed page (`lib/spotify.js`: `open.spotify.com/embed/playlist/<id>`, no keys; its first 100 songs, podcast episodes and local files left out), writes its songs, name and owner into the job, and finds them as above. A job with `spotifyKind: "album"` or `"track"` carries an album's or one song's id instead (a Spotify link dropped on the site's playlist: a song goes straight in, an album opens in Import), read the same way from `open.spotify.com/embed/album/<id>` or `embed/track/<id>`. Any public playlist reads, Spotify's own included; a private one fails with a note suggesting a CSV export, and for one past 100 songs the site suggests the CSV for the rest. Spotify's Web API can't do this any more: since February 2026 (March 9 for existing apps) a development-mode app only gets the songs of playlists its signed-in user owns, so the old `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` are no longer used and can come out of `.env`. If Spotify's page stops reading, `discover/caps/spotify` goes away and the log says so.

## the live stage's summary
The live stage for other sites (firetable-user `embed/stage/`, on QueUp's screen) reads one small public node the bot keeps, `stage` (`lib/stage.js`): how many people are in the room (`online`), who's at the table in order with their name and avatar style (`deck`), and the playing song's `colors`, `theme`, tempo (`bpm`), the room's facts on it (`tag`) and `fires`. It's written only when something it shows changes (an idle toggle or a new chat message isn't), and holds nothing else about members. Before it, every browser showing the stage followed all of `users/` (every member there has ever been, and every change to any of them) and read four nodes every minute; the database bills every byte it sends, so that was the room's biggest cost. Needs the latest `firebase-rules.json` published (`stage`); until then the log says so once, and the stage keeps reading the room the old way.

## site health
Visitors' browsers report two things to the database (firetable-user `js/telemetry.js`): errors in the site's own scripts (`clientErrors`: the message, file, line and column, a short stack, the page, the browser family and version, and whether they're signed in) and how fast the visit felt (`clientVitals`: the Web Vitals largest paint, response to input, layout shift, first paint and server response, Live or Discover, phone or computer). When a visit's slowest answer to a tap or key took over 200 ms, or its page's layout shift passed 0.1, they also report what was behind it (`clientSlow`: the element, how far into the visit, whether the page was still loading, where the time went and the script that took longest). No user id, name or IP address is kept. Anyone can add a report (visitors too) and no one can change one; only the bot and supermods can read them. The bot deletes reports older than two weeks (soon after it starts, then every 6 hours).

The **Site health** workflow (`.github/workflows/site-health.yml`, `tools/site-health.js`) reads the last week every Monday, or on demand (Actions → Site health → Run workflow). It writes a report on the run's summary page: errors grouped by what and where, with their line in the source (from the site's source maps, while that version of the file is still live), and the day each was last seen, and each vital's 75th percentile on phones and computers, rated as Google rates them, with the paint timings visit by visit under it (slow for everyone, or a few visits far out?), then what was behind the slow answers and the layout shifts, most often first (`tools/site-slow.js`; the script's line in the source while that version is live). The run fails, so GitHub emails you, when there's an error in a script that's still live, or a vital is poor (largest paint over 4 s, response to input over 500 ms, layout shift over 0.25) over 20 or more visits.

What it leaves out of that verdict, and why:
- **Browsers older than the site supports** (Safari 15.4, Chrome 93, Firefox 92: firetable-user `tools/minify.mjs`) can't read its scripts. The site marks their reports and tells the visitor; the report lists them in a table of their own. Reports from before the site marked them are told by the browser's version.
- **Tabs opened in the background** paint when someone first looks at them, minutes later. The site times a paint only on a page that's been in view since it opened (as Google's Web Vitals do); reports from before it did (December 17, 2026) have their paint timings left out when the first paint took over 10 s.
- **A script that didn't load** is the visitor's connection, until it's 20 visits.

Whether an error's script is still live is checked against the site itself, and its host's firewall refuses a GitHub machine now and then (one request in a few, or all of them for minutes). Each read is tried four times; a script that still couldn't be read is **"couldn't check", never "replaced"**, and a run with any of those and nothing else to report is no verdict: it starts itself again on another machine and ends with a warning, and the third machine in a row that can't fails the run. (Before, a run that reached nothing passed.)

And one thing it adds: an error whose script has since been replaced is done with, **unless it keeps arriving** (10 or more reports made well after the live copy went up, and not yet quiet for ten times as long as they were apart: 6 hours at least, two days at most; once it has stopped the row says how many came and until when). That means pages older than the script are still being served. In December 2026 three deploys couldn't rebuild the library's pages and uploaded new scripts under the old ones: every library page's script failed for 30 hours, 80 reports, each naming the old version its page asked for, and the report called them replaced. It reads as the bot, with the secrets the Play history workflow already has. Needs the latest `firebase-rules.json` published.

## staying inside Firebase's free plan
The room's database gets **10 GB of downloads a month and 1 GB stored** free. Every byte the database sends counts: to every browser with the site open, to the bot, to every workflow run, with the encryption and connection overhead on top (about 3.5 KB each time a connection opens). What happens past them depends on the project's plan:
- **the free plan (Spark)**: Firebase switches the database off until the month ends, and the 101st connection at once is refused
- **pay as you go (Blaze)**: nothing is switched off, and what's over is billed, $1 a GB downloaded and $5 a GB stored a month. A project is on it once a billing account is attached in Google Cloud, for anything. Google reports such a database with no limit, which is how the watch below tells; the room's has been reported that way since the watch began (December 2026). Firebase console → Usage and billing has the plan and the bill.

Nothing else the room uses from Firebase is metered (sign-in is free; there's no Hosting, Storage, Functions or Firestore).

**The watch.** The **Database usage** workflow (`.github/workflows/db-usage.yml`, `tools/db-usage.js`) reads Google's own counters every day (Cloud Monitoring, the figures the Firebase console's Usage tab draws) and writes a report on the run's summary page: this month's downloads against the free amount and where the month is heading at the last week's pace, on pay as you go what that costs, what's stored, the most connections at once, each of the last 14 days (how much was data and how much was connections opening), the heaviest hours of the last 3 days with the kinds of request made in each, and the week's kinds of request. The run fails, so GitHub emails you, when
- the month is heading past 85% of the free downloads (the repository variable `USAGE_WARN_PERCENT` moves it), or on the free plan is past it already. On pay as you go, once the month is past the free amount it's the pace that counts: the run fails while the last week's days would still overrun a month, not for what's already spent, and `USAGE_BUDGET_USD` (dollars a month you accept paying) moves that line. On that plan the run also passes once yesterday was itself inside a day's share (274 MB of a 31-day month), so a heavy day that's been dealt with doesn't fail the next week's runs
- a day downloaded three times what days usually do (and more than an even day's share, 333 MB): something started downloading more, days before the month's total shows it. The failure names that day's heaviest hours
- storage or connections are past 80% of their limit
- the database is switched off.

**Setting it up (once).** It needs a key that can read those counters and nothing else:
1. [console.cloud.google.com](https://console.cloud.google.com), the room's Firebase project → IAM & Admin → Service Accounts → Create service account (say `usage-reader`) → role **Monitoring Viewer** → Done.
2. Open it → Keys → Add key → Create new key → JSON. A file downloads.
3. GitHub → this repository → Settings → Secrets and variables → Actions → New repository secret, named `GCP_MONITOR_KEY`, with the whole file as its value. Delete the file.
4. Actions → Database usage → Run workflow.

The key can't read or write the database. Until it's set the run passes with a warning. If the first run says the Cloud Monitoring API hasn't been used in the project or is disabled, open the address in its message, press Enable, and run it again. By hand: `node tools/db-usage.js` with `GCP_MONITOR_KEY` (the file's contents on one line) and `FIREBASE_DB` in the environment or `.env`.

**When it says to look.** The day-by-day table says when it started and the heaviest hours when in the day; a deploy, a merge or a workflow run at that hour is the first suspect. Run the workflow by hand with that hour typed in (`2026-12-15T00`, UTC) to see it minute by minute: one big read, the same read again and again, or many small ones (ticking "Every hour" lists all 72 hours). The kinds of request in an hour say who: kinds starting `rest_` are workflows, tools and the site's plain reads, kinds starting `realtime_` the bot and open pages. A high share for connections means many short visits or requests (robots, a workflow in a loop); a high share of data means something downloads more than it shows. The bot's log says when it reads the library whole and why (`pm2 logs hostbot | grep "whole library"`). For which part of the database, the Firebase CLI's profiler lists downloads by path while it runs (`npx firebase-tools database:profile --duration 120`, signed in as the project's owner; its figures leave the overhead out).

What December 2026's heavy days were, found this way: each heavy hour was the same read of about 70 MB made again and again a minute apart (seven times one afternoon, ten one evening), with a few requests each. Only one thing reads that much: a mod's tag fix that spreads to other songs, reading the library whole because the name index didn't count (it was older than the play history's last publish), and the index it then built, over 10 MB as one write, wasn't there for the next fix either. The index is now saved a part at a time and a run never reads the library whole twice (`lib/name-refs.js`). The same look showed every write the play history made being sent back by the database and billed as a download, over 100 MB a publish; its writes now ask for no answer (`tools/history/firebase.js`).

**What keeps it down.** The site downloads only what a page shows, and its `downloads` test suite measures every kind of visit against a recorded budget (firetable-user `tests/downloads.mjs`); robots and pages nobody is looking at don't connect at all (firetable-user `js/ft-connection.js`). The bot keeps on disk what a restart would download again (`lib/disk-copy.js`), follows instead of re-reading, and the rules let only the bot download a whole collection ([database rules](#database-rules), "What reading costs"). CLAUDE.md, "Database downloads", has the rules new code keeps to.

## database rules
`firebase-rules.json` is applied separately: Firebase console → Realtime Database → Rules, paste the file, Publish (or `npx firebase deploy --only database` with the Firebase CLI; `firebase.json` points at the file). Updating or restarting the bot doesn't change the rules, so deploy them whenever this file changes.

Playlists and queues have no limit on how many tracks they hold (the bot's own crate is over 10,000). The rules only check each track's fields: `type` and `cid` are short text or numbers (older imports saved them as text), `name` is text up to 1,000 characters, `img` / `url` links up to 2,048, `flagged` is `{date, code}`, `swap` is the bot's suggestion (a YouTube id, artist, title, album, length, date, or `dismissed`), `swappedFrom` is `{type, cid, date}`, and any other field can't be text over 2,048 characters. Playlist names, and the artist / title mods fix in Recent and the global tags, are text up to 500 characters. The tests reorder a 12,000-track list to make sure big lists keep working.

Usernames are unique whatever their case ("Boss" and "boss" are one name): names are claimed in lowercase under `nameClaim/`. The bot gives every existing name its lowercase claim when it starts (and every 6 hours); if two older accounts differ only in case, the earlier member keeps the claim and the log says so.

**What reading costs.** The database bills every byte it sends, and the library's collections are big (globalTracks about 20 MB, globalSongs about 31 MB, Discover's library about 20 MB). Anyone can read any one record of them, and the queries the site makes (who's here, a name's owner, someone's cards, the latest cards, songs near a tempo, the most played songs), but only the bot can download a whole collection: `globalTracks`, `globalSongs`, `globalWorks`, `globalTrackRaws`, `globalArtists`, `releaseInfo`, `artistInfo`, `globalSongKeys`, `globalWorkKeys`, `nameClaim`, `bpm`, `cards`, `users`, `discover`, Discover's big library pages (`discover/lib/artist`, `genre`, `genreYear`, `dj`, `onThisDay`, `songs`) and `discover/play`. (`songHistory` and `newMusic` stay open: other pages in the room's folder follow them whole, and the bot keeps each to its latest few hundred.) `test/rules.test.mjs` lists each read allowed and refused; the site's own reads are checked against these rules by its rules test (firetable-user `tests/rules.mjs`). The bot keeps its database connection offline until it has signed in, so none of its listeners is sent without its credentials. Other ways the bot keeps reads down: the play log's last 70 days stay in memory (`lib/playlog-window.js`) and on disk (`CACHE_DIR`), so a restart downloads only the plays since; the older plays the day's jobs need (the year's chart, theme nights, fires) are kept on disk too (`lib/play-reads.js`), so each day downloads only the day that left the window; a mod's tag fix that respells an artist reads only that artist's records, from a name index the bot keeps (`globalNameRefs`, `lib/name-refs.js`; kept current by everything that names a record, the play history's publish included (`tools/history/name-index.js`, which files only what it hasn't sent before), so it's built again from one whole read only when it's missing, of another build or 4 weeks old, saved a part at a time, and kept in memory if it can't be saved, so no later fix reads the library whole again); the play history's writes ask for no answer, since the database otherwise sends back everything it was sent (`print=silent`, `tools/history/firebase.js`); a room theme left up for more than a day isn't published as a theme night; unchanged Discover data isn't written again, and what's published after every song (the week's chart, the night's theme, the stage summary) is written as the parts that changed (`lib/diff-paths.js`), so browsers following it receive those, not the whole value; an update that changes nothing the bot loads is pulled without a restart (`scripts/auto-update.sh`); and what a restart would otherwise download again is kept on disk too (`lib/disk-copy.js`, in `CACHE_DIR`): Discover's song index while its `songsHash` is the same, Discover's links and their progress while the stamp the bot writes with each save (`discoverCache/playStamp`) is the same, which songs' release records the library pass knows are good (`lib/release-pass.js`), which daily Discover jobs are done today (run again after a restart only when their code changed), and when push devices were last pruned (once a day). The bot's YOUTUBE MUSIC list is followed from its first sync after a start, not at the start; songs coming up are looked up once until they play, not before every song (`lib/release-ahead.js`); the name claims and the countdown's ranking time are followed with listeners instead of read every 6 hours and every 30 seconds.

Chat messages are saved together with their chat feed entry in one write. Older copies of the site that save them in three steps keep working. The bot acts on each message once, and ignores commands more than 2 minutes old (sent before a long disconnect, or a copy of an old message added to the feed again).

## code layout
`app.js` is the room: its state (the deck, the line, the song), the song flow, and the wiring. The rest is in `lib/`, one job a module, each made by a `create…(deps)` that gets what it needs from `app.js`:

| module | what it does |
|---|---|
| `lib/commands.js` | the chat commands: who said what and what may run, then each command by name from its group in `lib/commands/`: `lineup.js` (the decks and the waitlist), `room.js` (theme, lights, screen, fires, dance), `cards.js`, `tracks.js` (flags, tempo, tags, plays) and `services.js` (the background jobs by hand) |
| `lib/moderation.js` | the word filter, mute notices, what someone muted or new may run, and the mod log |
| `lib/decks.js` | locked decks, `!move`, and the track length limit |
| `lib/cards.js` | trading cards: printing one (now and then for a new song, or `!printcard`), the first `!grab`, and `cardSpecial` |
| `lib/card-rules.js` | what every new card must pass: no repeats, no third of one DJ in a row, the bot's 2 a month, room for other DJs |
| `lib/card-drops.js` | surprise cards for DJs back after a while, and every DJ's caps on automatic cards |
| `lib/lost-cards.js` | unclaimed cards turning up again while the room is lively |
| `lib/card-room.js` | puts the card parts together for `app.js` |
| `lib/card-moments.js` | hot-streak, milestone, anniversary and first-play cards |
| `lib/card-trades.js` | card-for-card trades and wish lists |
| `lib/card-sets.js` | each DJ's set count and the Card of the Week |
| `lib/rookie-share.js` | rookie cards shared to social media, for those who opt in |
| `lib/play-log.js` | what each play saves to the play log, and whether it goes in Fresh |
| `lib/room-stats.js` | the week in numbers for Discover's Charts (see "discover") |
| `lib/trimmed-list.js` | Recent plays and Fresh, kept to their length |
| `lib/themevote.js` | `!theme`'s vote: a minute to say 1, and 4 votes set it |
| `lib/away.js` | away DJs: the "are you there?" for DJs who left, the bus a while later, and "welcome back" |
| `lib/say.js` | what the bot says: `talk` (chat, in one write) and `notify` (a notice and a push for one person), each falling back while the rules don't allow it yet |
| `lib/prune.js` | housekeeping: notices over a day old, visitors' reports over two weeks, and the chat down to its latest 20 messages |
| `lib/ai-label.js` | whether YouTube labels a video as made with AI |
| `lib/flagged.js` | a list's flagged tracks for the swap search, through the `flagged/date` index (refusing without it) |
| `lib/playlist-memo.js` | YouTube Music playlists read at most once in 3 hours, for the swap search, the YOUTUBE MUSIC sync and Discover |
| `lib/disk-copy.js` | copies on disk (`CACHE_DIR`) of what a restart would otherwise download again |
| `lib/whole-lists.js` | the playlists with a format set, for the nightly swap search: read whole once a week, only what's flagged or new on the nights between |
| `lib/goodbye.js` | deleting an account: what the bot removes when a member deletes theirs |
| `lib/name-claims.js` | every username's lowercase name claim, from one listener on `nameClaim` |
| `lib/ytm-songs.js`, `lib/ytm-summary.js` | the YOUTUBE MUSIC playlist's songs (the same song, duplicates, DJ-mixed tracks, the shuffle) and what a sync did, in words |
| `lib/fires.js` | 🔥/🌧 on the playing song, and `songFires` for the live stage |
| `lib/countdown.js` | the year-end countdown: building the night in December, holding the decks, each song's length so number one starts at midnight, `!countdown` (`lib/countdown-build.js`, `-plan.js`, `-words.js`, `-command.js`) |
| `lib/release.js` | every song's original release: album, label, catalog number, year, country, as it plays and through the library (`lib/release-sources.js`, `-parse.js`, `-pass.js`), and `!release` |
| `lib/plays-reply.js` | `!plays`: the song's play count and first and last play |
| `lib/tag-review.js` | the play history's tag questions, answered in chat (`!review`, `!same`, `!different`) |
| `lib/autodj.js` | the autopilot DJ: on the decks when they're empty, off once 3 people are DJing, and `!upbot` / `!downbot` overrides |
| `lib/bus.js` | catching the bus: after the next song, after a number of songs (`!removeafter 3`), or at a time (`!leavein 45`, `!removeafter 45m`), and who may set it for whom |
| `lib/gts.js` | the global tag system: each upload linked to its track, and mods' tag fixes spread |
| `lib/diff-paths.js` | a value published again and again written as the parts that changed (the week's chart, theme nights, the stage summary) |
| `lib/play-reads.js` | Discover's reads of the play log: from memory, from disk, or the database |
| `lib/spread-tags.js` | a mod's tag fix spread to every copy, and an artist's respelling to all their songs (`lib/retag.js` plans the writes) |
| `lib/name-refs.js` | the name index (`globalNameRefs`): each artist's tracks, songs and works, so a fix reads only those |
| `lib/push.js` | push notifications (Web Push, `lib/webpush.js`) |
| `lib/media.js` | YouTube Data API and SoundCloud lookups |
| `lib/bpm.js` | song tempos (Deezer, cached in `bpm/`) |
| `lib/lock.js` | one copy at a time (`botLock`) and the heartbeat (`botSeen`) |
| `lib/seasons.js` | the seasons read from the live site's `config.js` (never run) |
| `lib/lastfm.js` | scrobbling and play counts |
| `lib/siblings.js` | the room's other uploads of a song (`globalTracks`), for the swap search and Discover's playable links |
| `lib/swap-match.js` | what counts as the same recording for a swap: a list's format, audio tracks and videos, the artist's own uploads, ranking search results |
| `lib/swap-deep.js` | the swap search's last free looks, for songs every search missed: the Song / Video toggle, Apple's albums, artist and album pages |
| `lib/swaps.js`, `lib/ytmsync.js`, `lib/ytplaylists.js`, `lib/discover.js`, `lib/discover-play.js`, `lib/imports.js`, `lib/stage.js`, … | swap suggestions, the YOUTUBE MUSIC playlist, genre playlists, Discover and its playable links, imports, the live stage's summary (their sections above) |

New features go in a module of their own. Files are held to 500 lines of code and functions to 80 (ESLint `max-lines`; comments don't count); the ones already over keep today's size as their cap, which only goes down (`test/line-limits.json`, `cd test && npm run size`; CLAUDE.md, "File size").

## tests
`.github/workflows/test.yml` runs on every pull request and every push to `master`. It tests only what the room can't do without (CLAUDE.md, "Tests"); a feature's details don't get a test.
- **Checks of the code as written:** ESLint on `app.js`, `lib/` and `tools/` (it catches undeclared variables), file and function size (`npm run size`, see [code layout](#code-layout)), and types (`npm run typecheck`: TypeScript checks the code against its JSDoc comments, `jsconfig.json`; no build step, the bot runs as written, so a comment saying what a function takes or returns has to stay true).
- **The database rules** against the Firebase emulator (`rules.test.mjs`): what users mustn't write, and everything the site and bot do write.
- **The bot itself** in the emulators, with fake YouTube and SoundCloud answers (`bot.test.mjs`, as two jobs side by side, `BOT_SHARD`): the room plays on through outages, broken tracks and lookups that never answer, a restart re-runs nothing, every play reaches the play log, names and ranks hold, the mods' tools work, and it reads long lists a page at a time and keeps what grows trimmed.
- **The auto-update script** with a fake pm2 (`auto-update.test.sh`): updates, rollbacks, dependency installs.
- **What's read from the database, and how often** (`restarts.test.mjs`, `db-usage.test.mjs`, `diff-paths.test.mjs`, `name-refs.test.mjs`, `flagged.test.mjs`, and the reads of Discover, the swap search, the playlist sync and the play history toolkit): a restart downloads nothing it had, nothing is read twice, and only what changed is written.
- **What can't be taken back:** a mod's tag fix is never written over and a publish can be undone (`history.test.mjs`), names hidden on request stay out of what's published, the bot posts only to real push services, reads the site's settings as data and answers neither unknown words nor itself (`unit.test.mjs`).
- **The year-end countdown** (`countdown.test.mjs`, and its ranking in `history.test.mjs`): whole New Year's Eves on a made-up clock. It happens once a year and can't be run again.

Run them on your computer (Java 21 needed for the emulators):
```
npm ci && cd test && npm ci && npm test
```
Nothing in `test/` is installed on the bot server.
