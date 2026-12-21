# play history

Joins every play the room has ever had into one history: the room's database (including ADAM's 2016–2022 history, which was moved into it, and every DJ's playlists) and Last.fm scrobbles (back to the room's first). Every spelling, re-upload and platform of a recording becomes one **track**; every version of a song (remix, live, acoustic) is grouped into one **song**. The result is true first plays, the room's own play counts, DJ history, tag fixes, and accents restored. Publishing it switches the bot over, and from then on the bot keeps it up to date live.

Runs on Node 22 with nothing to install (SQLite is built in). Run it on the bot server or any computer with the bot's `.env`. A million plays take about a minute and ~2 GB of memory, so on a 1 GB server, run it on your own computer instead.

```bash
npm run history -- help
```

## as a GitHub Action (no server needed)
`.github/workflows/history.yml` runs it all on GitHub: every Monday, or by hand from Actions → **Play history** → Run workflow.
1. Add the bot's `.env` values as repository secrets (Settings → Secrets and variables → Actions): `FIREBASE_KEY`, `FIREBASE_DB`, `FIRETABLE_USER`, `FIRETABLE_PASS`, `LASTFM_APIKEY`, `LASTFM_USERNAME`, `YOUTUBE_KEY`, `SOUNDCLOUD_KEY`.
2. Deploy `firebase-rules.json`.
3. Run the workflow with **publish** unticked. ADAM's history was moved into the room's database in 2023: each upload's first and last play and DJ in `globalTracks` (keyed by type + upload id, so early SoundCloud ids as short as `217819` are read as uploads too). It comes in with everything else. The run's log describes how each path is laid out (fields and kinds of values, no data); if something there isn't read yet, that log line is what to send. ADAM's own ids, raw tags, artists and DJs (`globalTrackRaws`, `globalArtists`, `globalDjs`) are read too if they ever turn up there. Those are only each upload's first and last play: to give every 2016–2022 play its DJ, paste the **ADAM DATA** Google Sheet's link into **adam_csv** once (see below).
4. Read the run's summary page and its reports (downloadable in a private repository). When it looks right, run it again with **publish** ticked.
5. From then on the Monday runs refresh everything and show a preview. To have them publish too, add the repository variable `HISTORY_AUTO_PUBLISH` = `true` (Settings → Secrets and variables → Actions → Variables).

Each run starts from the last run's data, so a refresh takes minutes. It also reads only what's new from the room's database, which bills every byte it sends: the play log from where the last run stopped, the room's tags (`globalTracks`) of the uploads played or fixed since the last run (`tracks-since.js`; about 20 MB when read whole, which it is until `firebase-rules.json` with its `last_play_date` index is published), and the playlists and queues of DJs who've been in the room since the last run (and the bot's). The room's tags and everyone's lists are read again in full every 28 days, on a rebuild, with `--full`, or with the Action's **full_read** ticked. The first one downloads every Last.fm scrobble, about an hour for a million. Nothing depends on that saved data: mods' answers and imports are kept in the room's database, so if GitHub clears it, the next run rebuilds everything (or tick **rebuild**). YouTube checks stop at 3,000 quota units a run, so the bot always has enough left for the day.

**Safety checks.** A publish is refused, and the run fails, when:
- the history has 10% fewer tracks or 5% fewer plays than the last one published (usually a source that didn't download)
- it would change the tags of more than 10% of uploads
- many tracks pulled in lots of different artists (a matching problem)

Tick **force** to send it anyway. A preview never writes anything.

**A mod's fix is final** (`mod-fixes.js`). Once a song's or an artist's tags are corrected (the site's tag editor, `!fixtags`, and the copies and artist respellings a fix spreads to), the history never names them the old way again:
- a track with a fix is named by its latest fix, letter for letter, however many plays the old spelling had, whatever YouTube Music writes, and never tidied; an artist's name on all their songs is their latest fix's spelling. Fixes made before November 2026 keep the old rule (capitals and punctuation stick, accents follow YouTube Music), since many of those took accents out for the old Last.fm bug
- the tags a fix replaced (a `tagLog` entry's `fa`/`ft`) are never taken for a fix
- a publish never puts old tags back: an upload whose tags changed since the run read the room's database, or one fixed while the run went (one query of `tagLog` since then), keeps its tags, and its track keeps its name

**Undo.** Every publish first saves the old tags of each upload it changes (`historyArchive/tagBackups` in the room's database). To undo the last publish, run the Action with **undo** ticked (or `publish --off` then `undo-tags --write`): the bot goes back on its old counts and the upload tags come back, except on uploads someone has retagged since. `undo-tags --run <id>` undoes an earlier one.

## first run (on a computer or the bot server)
1. **ADAM**: the room's database has each upload's first and last play from ADAM (`globalTracks`), which comes in with step 2. ADAM's own export, the **ADAM DATA** Google Sheet, has every play: `npm run history -- import-adam --archive <the sheet's link>` (or paste the link into the Action's **adam_csv** once). A link to the whole sheet imports every tab: `TRAX` (each track's tags and first and last play), `ARTISTS` and `djs` (names by id), `TRAX RAW` (each track's upload: `source_id` 1 is YouTube, 0 SoundCloud) and `PLAYZ` (all 642,696 plays from May 2016 to Nov 2022, each with its DJ). `--archive` keeps a copy in the room's database, so every later run has it. Google Sheets turns some titles into times and numbers (`2:00` becomes `2:00 AM`); those are repaired where any other source has the real title, and listed in `spreadsheet_damage.csv`.
1b. **The Discord play log** (`#last-played`): the bot posted every play there from January 2018, with its DJ (`<name> is DJing`), title, artist and link. Export the channel with DiscordChatExporter as JSON, then `npm run history -- import-discord --archive <the export, or a Google Drive link to it shared as "anyone with the link">`, or paste the link into the Action's **discord_json** once. The export (2.4 GB) is read a message at a time and kept as a small CSV of its plays from November 2022 on (`--all` keeps every one); `--archive` keeps that in the room's database. Its plays are used only where no other log has every play and its DJ, between ADAM's last play (November 2022) and the bot's play log (October 2026), so nothing counts twice. Like ADAM, they count for plays, dates and DJs, never for how a song is written. The January 2018 test messages (`... started playing ...`) and people's messages are skipped.
2. **The room's database**, read as the bot: global tags and ADAM's moved history, Recent, Fresh, every DJ's playlists and queues, the play and tag logs, mods' review answers. `npm run history -- probe` shows how each path is laid out first, without its data.
   ```bash
   npm run history -- fetch-firebase
   ```
3. **Last.fm**, every scrobble of `LASTFM_USERNAME`. That's about 5,000 pages per million plays, roughly 25 minutes. It can be stopped and re-run; it carries on where it stopped:
   ```bash
   npm run history -- fetch-lastfm
   ```
   If the room used other accounts over the years, add them: `--user account1,account2`. A CSV of scrobbles from an export site works too: `import-lastfm file.csv --user name`.
   Since December 2026 Last.fm gives scrobbles (`user.getrecenttracks`) only to keys of Pro accounts. Without one, the weekly `refresh` notes it as a warning and goes on with everything else (the scrobbles already read stay in the history), and a CSV export keeps them coming. A refusal that trying again won't change (Pro only, a bad or suspended key) is asked once a run, and nothing is saved for it, so the lookups fill in once Last.fm answers again.
4. **Uploads**: asks YouTube and SoundCloud what each upload is and whether it still exists (about 2,000 YouTube quota units per 100,000 uploads; if the quota runs out, run it again the next day):
   ```bash
   npm run history -- verify-uploads
   ```
5. **Artist spellings** from Last.fm (optional, about 15 minutes for 3,000 artists): `npm run history -- enrich`
6. **Reconcile and read the reports:**
   ```bash
   npm run history -- reconcile
   npm run history -- report
   ```
   Everything lands in `history-data/`. Start with `summary.md`. `npm run history -- lookup "Foals - My Number"` shows one song: every spelling, upload, play count and first play.
7. **Publish** (preview first; nothing is sent without `--write`):
   ```bash
   npm run history -- publish --restore-accents
   ```
   ```bash
   npm run history -- publish --write --restore-accents
   ```
   Deploy `firebase-rules.json` first. The bot switches over on its own: true first plays, its own counts, and `!plays`. `publish --off` switches it back.

## restoring accents
For years accents and other non-English letters were stripped from tags so Last.fm would take the scrobbles. The history puts them back wherever enough logs still have them:
- An accented name, title or word is restored when **at least 2 logs** write it that way (`--accent-min` changes this). One log from a trusted source is enough: a mod's logged fix, SoundCloud's own artist/title, a YouTube Topic channel, or Last.fm's spelling of the artist. It doesn't need to outnumber the stripped spelling, which years of stripping made the common one. If logs disagree on the accents (`Beyoncé` / `Beyoncè`), the most-logged version wins.
- **One artist, one name.** Every track shows its artist's one name, and a publish writes it to the room's tags where only capitals or accents differ. **YouTube Music** is the main reference: when at least 3 of the room's uploads came from the artist's Topic channel, its spelling is the name, capitals and accents included (`Lemaitre`, `Röyksopp`, `Tyler Touché`; `Blow`, `Louis La Roche` stay plain however many logs say `Bülow` or `Roché`). Seen on fewer uploads, YouTube Music can add accents but not take them off (its auto channels write `Cesaria Evora`; the room's `Cesária Évora` stays). Otherwise the name is the room's most used spelling (`Bjrk` and `TameImpalaVEVO` become `Bjork` and `Tame Impala`), and each tag keeps its own accents until YouTube Music confirms them. A mod's spelling sets capitals and punctuation (`SebastiAn`). Artists whose accents the logs disagree on and no upload settles are looked up by searching for their most played song (`check-artists`, which `refresh` and the Action run: 100 YouTube quota units each, most played first, within the run's quota). `artist_accents.csv` lists them and what was done. New plays match whatever their accents: `Bjork` finds `Björk`.
- On a single track, its own logs still restore its artist and title (an upload's SoundCloud tags, a Topic upload), unless YouTube Music writes that artist differently.
- Only accented Latin letters count: `♫ Artist`, `█▬█ █ ▀█▀ Artist`, emoji and other scripts (`GRYFF グリフ`) are never put back. **Words** in titles are restored across the same artist's songs: if `Jóga` is well logged, `Joga (Live)` becomes `Jóga (Live)`. It's never across different artists, so "resume" never turns into "résumé".
- Dropped letters and `?` count too: `Bjrk` and `Bj?rk` become `Björk`.
- `restore_accents.csv` lists every change and why (how many logs). `publish --restore-accents` applies them to the room's tags; the Action does it by default.
- From then on the bot restores them live: when a stripped upload of a known song plays, it shows and saves the accented tags, and the DJ's queue entry follows.

## tidying tags
Matching ignores upload junk, but by default the room's tags are only changed to put accents back (`--restore-accents`). To clean them too, publish with `--tidy` (or pick **tidy** when running the Action). Check `tidy_preview.csv` first; it shows both levels for every track:
- `--tidy junk` takes out only what describes the upload or its uploader: `(Official Video)`, `[Official Audio]`, `HD`, `(Visualizer)`, `[Monstercat Release]`, `[OUT NOW ON BEATPORT]`, `[EDM.com Premiere]`, `| Columbia Records`, `[Watergate Records]`, `PREMIERE: Artist`, hashtags at the end, `- Topic`, `VEVO`. Anything about the song stays exactly as typed: `ft.`, `[brackets]`, years `(1983)`, credits `(Prod. Kaytranada)`, `(Bonus Track)`, `(Soundtrack Version)`, and text after `|` or `//` that isn't upload junk (`Disclosure | You & Me (Flume Remix)`).
- `--tidy rsn` also lays tags out in Rohn Standard Notation, moving things and nothing else: the featured artists go after the title with `feat.` (`Steve Angello - Remember (feat. The Presets)` becomes `Steve Angello - Remember feat. The Presets`; `Kris Menace feat. Black Hills - Waiting For You (Oliver Remix)` becomes `Kris Menace - Waiting For You feat. Black Hills (Oliver Remix)`), names exactly as typed (`Tegan and Sara` stays), and versions go in parentheses (`[Worship Remix]`, `- Guys In Venice Remix`). Notes for the same recording go, because one track holds all of them: `(Radio Edit)`, `(Extended Mix)`, `(Original Mix)`, `(2011 Remaster)` (exactly the notes matching treats as the same track); remixes, live and acoustic versions keep theirs. `(With Your Love)` is a title, not a featuring, and `37,000 ft` is feet. English titles also get AP title case, fixing slips only: `The Less I Know The Better` becomes `The Less I Know the Better`, `walking on a dream` becomes `Walking on a Dream`. Titles in other languages (French takes a capital on the first word only), all-caps titles, styled words (`iPhone`, `DJ`) and names in parentheses stay as typed. The `title_case` column of `tidy_preview.csv` lists each change.

Artists are written with their one name (see restoring accents).

Tidy never touches:
- tags a mod fixed: logged in `tagLog`, which covers every fix from now on (`!fixtags` or the site's editor)
- anything in `tag-exceptions.csv` (in `tools/history/`, or `history-data/`): one artist (`!!!`) or song (`Artist - Title`) per line, for deliberate exceptions to RSN

Fixes made before the tag log existed can't be told apart from the bot's own guesses. Add the ones that break RSN on purpose to the exceptions file. The Action tidies in RSN by default (`Steve Angello - Remember (feat. The Presets)` is published as `Steve Angello - Remember feat. The Presets`); pick another level when running it by hand, or set the repository variable `HISTORY_TIDY` to `junk` or `none` to change the weekly default.

## how songs are matched
Rohn Standard Notation is the guide for *recognising* a song, never a rule for rewriting one. Tags people chose stay exactly as they are.
- **Same upload** (YouTube/SoundCloud id) = same track. If its tags disagree completely, it goes to review.
- **Same artist(s) and title after cleanup**: case, accents, `&`/`and`/`x`, artist order, `feat.`, `(Official Video)`, `[HD]`, `- Topic`, `VEVO`, label tags, `| uploader text`, `Radio Edit`, `Extended Mix`, `Remastered`.
- **Different versions stay apart** but are grouped as one song: `(X Remix)`, `Edit`, `Bootleg`, `VIP`, live, acoustic, instrumental, demo, slowed/sped up, covers.
- **"The X" and "X" are different artists**, except on a song they share: `The X - Song Title` and `X - Song Title` are one track, shown under whichever artist name the logs use more. Vague titles (`Intro`, `Track 1`) never join them. Otherwise they're joined only on evidence: the same upload tagged both ways, Last.fm or ADAM saying they're one artist, or `artist-aliases.csv`. `X, The` is read as `The X`.
- **Artist aliases**: ADAM's artist ids, Last.fm's artist ids and corrections, `artist-aliases.csv`.
- **The old Last.fm accent bug**: `Bjrk`, `Bj?rk` and `Bjork` all match `Björk`.
- **ISRC** (SoundCloud's recording id) links uploads of the same recording.
- **Typos**: swapped letters and very close titles are merged; anything less certain goes to review. Numbers never count as typos (`Part 1` ≠ `Part 2`).
- **Vague tags** (`Unknown - Intro`, `Track 3`) are never matched across uploads. One that is only ever logged for uploads of one track (the bot once saved `Remember (feat. The Presets)` as the artist, with no title) is that track's.

**ADAM never outvotes the room's tags.** ADAM's logs count for plays, first and last plays, DJs and uploads, but in how a track or artist is written all of them together weigh less than one of the room's own tags, so the names the room has cleaned up stay as they are, and no upload is retagged to ADAM's spelling. ADAM names only the tracks the room never tagged, with each artist written the room's way. `adam_names.csv` lists every track where ADAM's spelling differs from the one shown, and every track only ADAM has.

**The best spelling** for each track is chosen in this order: a mod's fix (`tagLog`, then the room's saved tags), then the most-used spelling, then cleanliness, with accents restored. YouTube and SoundCloud's own data is just one source: their trusted fields (Topic channels, SoundCloud's artist/title) count about as much as an ADAM tag, plain video titles hardly at all, and channel names never decide how an artist is written.

**Plays** from different sources within 10 minutes of each other count once (`--window`). Where a log with every play and its DJ was running (ADAM's from May 2016 to November 2022, the Discord play log to October 2026, the bot's play log since), the plays are that log's: a first or last play (`globalTracks`, TRAX) or a scrobble that lines up with none of its plays is a clock mismatch or a double, and is left out, so DJ and song play counts come straight from the logs. The Discord bot counts as running only with a play of its own within the hour; before ADAM and during a Discord outage, first/last plays and scrobbles still count. The run's log says how many were left out. ADAM's clock had no time zone, so it's lined up against Last.fm automatically (or set it: `--adam-tz America/Chicago`). A track's first play is its earliest play in any source. When only Last.fm has that play, the date is known but the DJ isn't; `first_known_dj` gives the earliest play with a DJ.

## genres
Every played track gets up to 3 genres from the room's own list, strongest first, for browsing the library:
- **Last.fm**: the top tags of each track's artists and of the track itself. A remix leans on its remixer's tags, since a house remix of an indie song is house.
- **Discogs**: the styles of the releases a track is on, which are the best names for electronic music. Needs the `DISCOGS_TOKEN` secret.
- **SoundCloud**: the genre the uploader chose, for uploads the room played.

`tools/history/genre-map.csv` turns raw tags into the room's genres (`nu disco,Nu-Disco`). An empty genre ignores a tag (places, decades, "seen live", and the metal tags Last.fm gives artists who share a name with a metal band). `~Electronic` and `~Indie` are fallbacks, used only for a track with nothing more specific. Edit the file to rename, merge or drop genres; `history-data/genre_tags.csv` lists every raw tag weighted by the room's plays, with what it maps to, so new ones are easy to add. `tools/history/genre-overrides.csv` sets genres by hand: `Artist,Genre|Genre` or `Artist - Title,Genre`. An artist's line covers their tracks and their remixes of others; a remix of their track by someone else follows the remixer. It starts with the French house canon (Daft Punk, Justice, Cassius, Stardust, Breakbot...), which Last.fm files under "electro" and "house".

Each answer is kept, so each artist and track is looked up once. Each run looks up the most played first: Last.fm within 30 minutes (about 4 a second), Discogs 1,200 tracks (60 a minute). The first few weekly runs fill the library in; after that, only new music is looked up. A publish writes `genres` on each track (`globalSongs`) and song (`globalWorks`), and a genre index for browsing: `globalSongsMeta/genres/<genre>` (name, tracks, plays) and `globalSongsMeta/byGenre/<genre>/<track>` = plays. `npm run history -- genres` runs the lookups and assignment on their own; `lookup` shows a track's genres and where they came from.

## placeholder tags (Unavailable, Advert)
Before the bot could tell a broken upload, the room retagged uploads it wanted skipped as `Unavailable - Unavailable` or `Advert - Advert;`, and ADAM as `unavailable` with no title. Each was a different song, so their plays piled into fake "songs" at the top of every list. The history doesn't count a placeholder as a song (`placeholders.js`). Each upload carrying one is named through its own link, from the strongest of:
- **an answer in `placeholder-fixes.csv`** (always wins)
- **the room's own logs:** the name it had before the retag (`tagLog`), DJs' playlists and queues, Recent, the play log, the room's tags, ADAM
- **YouTube Music or SoundCloud's own song data** (a Topic channel upload, SoundCloud's artist and title)
- **the upload's own page:** its YouTube title (`Artist - Title`, upload junk like `(Official Video)` taken off) or its SoundCloud title (a bare title is the uploader's: `Sunglasses` by TWIN XL is `TWIN XL - Sunglasses`; a vinyl side like `B1 -` isn't an artist). For a YouTube video that's gone, its page as the **Wayback Machine** kept it, earliest first (looked up once per video, kept with the history).
- **Last.fm:** at least 2 scrobbles sent within 90 seconds of its plays. ADAM's plays count too: TRAX RAW links them to the upload, on ADAM's clock as the last run measured it.

A YouTube title with no artist in it (the channel's name never stands in for one) or a single scrobble is only a suggestion. Uploads named this way keep their plays under the real song, and a publish writes the name into the room's tags, putting back under its real name any upload an earlier publish took out (with its old dates and DJs). The rest are left out: their plays go, and a publish removes them from the room's tags and deletes the fake songs. Every change is backed up first, so `undo-tags` puts it all back.

**Auditing:** `placeholder_uploads.csv` in the reports lists every upload: its link, what it was tagged, whether it was named or left out, the name, where the name came from, any suggestion, and its plays, dates and DJs. Open the links to check them. To correct or confirm one, add a line to `placeholder-fixes.csv` (here or in `history-data/`): the upload's id or link, then the artist and title, or `remove`. Then run the Play history workflow again.

More placeholders can go in `placeholder-tags.csv`. The bot reads the same list, so a placeholder-tagged upload played again stays its own track and never piles up again.

## review
Some pairs only a person can call ("are `Star Rain` and `Star Ruin` the same?"). Two ways to answer:
- **In chat, by any mod:** `publish` sends up to 300 questions. `!review` shows the next one; answer with `!same 12` or `!different 12`. The next `refresh` uses the answers.
- **In a spreadsheet** (when running it yourself): fill the `decision` column of `history-data/review.csv` with `merge` or `separate`, then `npm run history -- review apply history-data/review.csv` and `reconcile`.

Answers are kept for good, in the room's database too (`historyDecisions`), and never asked again.

Three files cover what the history can't know on its own. Keep them in `tools/history/` and commit them, so the GitHub Action uses them too; one in `history-data/` is read as well:
- `artist-aliases.csv` (`alias,canonical` per line), e.g. `Shiina Ringo,椎名林檎`
- `dj-aliases.csv`, for a DJ who played under more than one name (`CJ-,CJ`), or one person's several accounts.
- `house-djs.csv`, the room's own bots (`jarvis` now; `eve` and `gerty` before it), one name per line. Their plays count for the songs, but they aren't DJs: no DJ page, and never in DJ rankings, "who plays it", similar DJs or the summary's first plays (`djs.csv` marks them `room_bot`). The bot leaves itself out of the live charts, theme nights and fires the same way.

**Who is who.** A DJ is an account: its username, every name it ever claimed (the room's `nameClaim` keeps old names after a rename) and its id, so a renamed DJ's plays stay together and a name that mimics someone else's (`citizensips`) goes to the account that took it. `dj-aliases.csv` only needs names from before claims existed, and accounts that are one person. Each DJ is shown as the name they played under most (case never matters); to show another, pin it with `=`: `Noumenon,=Andrew`. `djs.csv` lists every name each DJ played under.

## keeping it current
The bot does the day-to-day work:
- It links each new upload to its track by its tags, counts the play, and logs it in `playLog`.
- Mods' fixes (`!fixtags` and the site's tag editor) are logged in `tagLog` and teach the bot the new spelling.

Run `refresh` now and then (weekly is plenty). It catches what the bot can't: typos, `feat.` variations, accents, upload checks and review answers.
```bash
npm run history -- refresh --publish --restore-accents
```
To run it every Monday at 4:10 on the server (`crontab -e`):
```
10 4 * * 1 cd ~/firetable-hostbot && npm run history -- refresh --publish --restore-accents >> history-data/refresh.log 2>&1
```

## what's in history-data/
| file | what it is |
|---|---|
| `history.db` | everything, in SQLite (open with DB Browser for SQLite or Datasette) |
| `summary.md` | totals, sources, top tracks, DJs with the most first plays |
| `tracks.csv` / `songs.csv` | every track / song: plays, first and last play and DJ, uploads, spellings |
| `spellings.csv` | every spelling ever seen and the track it belongs to |
| `lastfm_split.csv` | how Last.fm's count was split across spellings |
| `tag_fixes.csv` | uploads whose room tags differ from the track's best spelling (`publish --retag` applies them) |
| `genres.csv` / `genre_tags.csv` | each played track's genres and where they came from / every raw tag by weight, with its genre |
| `restore_accents.csv` | accents that will be put back (`publish --restore-accents`) |
| `artist_accents.csv` | artists the logs would put accents on, what YouTube Music writes, and what was done |
| `dead_uploads.csv` | uploads that are gone, with a working upload of the same track |
| `djs.csv` | every DJ: plays, first plays, years active |
| `adam_names.csv` | tracks the room named where ADAM spelled them differently, and tracks only ADAM has |
| `merges.csv` | why each pair of spellings was joined |
| `review.csv` | questions waiting for an answer |
| `tidy_preview.csv` | what `--tidy junk` and `--tidy rsn` would show for each track, and which are left alone |
| `rsn_suggestions.csv` | RSN versions, by RSN's strictest reading (drops notes like "Radio Edit"); for a look only |

`history-data/` is ignored by git; back up `history.db` if you've saved review answers in it.

## Discover's library
Each publish (and every Monday run, preview or not) also writes the pages for the site's Discover side under `discover/lib/` (`tools/history/library.js`; `npm run history -- library --write` on its own):
- **genres**: each of the room's genres with its songs, plays, usual tempo (from the bot's tempo lookups), first year, DJs, sound map position and the genres next door (those sharing the most songs), and per genre its room favorites, newest here, deep cuts (played once or twice), plays by year and who plays it most. Each genre's page also carries a few sentences about it (`story`, from `genre-stories.md`: where it came from and what to listen for; edit that file, or put a copy in `history-data/`), and each year with at least 8 of the genre's songs released that year and played here gets a list of its own (`discover/lib/genreYear/<slug>_<year>`, most played first; the genre's `ys` lists those years). The year comes from the year playlists, so it's the year a song came out, not the year it was first played here. `genre-axis.csv` places each genre across the sound map (0 band-made, 1 machine-made), and `genre-about.csv` gives each one a line about how it sounds (on its page and its search page); a copy of either in `history-data/` wins. Plays by decade drive the sound map's decade filter.
- **DJs** with 25 or more plays: their taste (plays by genre), most played, songs they brought here first, the DJs with the most similar plays, when they usually play (in `TZ`; set the repository variable `TZ` to the bot's), their recent sets and cards.
- **songs**: every song played here, for the site's search (`discover/lib/songs/<n>`, 5,000 rows each: artist, title, upload, plays; `songindex.js`). No visitor reads it from the database: the site's deploy reads it only when `discover/lib/meta`'s `songsHash` changes and serves it from the web host split by word, so a search downloads one small file and costs the database nothing.
- **artists**: the 5,000 most played (an artist needs 5 plays; `ARTIST_MIN_PLAYS` and `ARTIST_MAX` in `library.js`), with their songs here, first play and who plays them most, their genres (`g`: the first, and any other with a fifth of their plays) and who they sound like (`sim`, up to 8: artists the same DJs play, in the same genres, or on a song together; a DJ counts for less the more artists they play). The site gives every artist in this list a page of their own for search engines on its next deploy, so a new artist's page appears the week they make the list.
- **years**: each year playlist (read from YouTube Music, no quota) with the room's most played from it and finds not played here yet.
- **Rising** (most up in plays, the last 4 weeks against the 4 before) and **On this day** (songs first played here on this date in earlier years).

It also ranks **the year-end countdown** (`countdown.js`, scored by `countdown-score.js`): every song with at least 4 DJs or 4 years of plays, each DJ one vote (more years add a little, never as much as another DJ; a vote fades to half over 8 years since that DJ last played it), years in the room, plays on a log scale (3 a DJ a year at most) and this year's DJs, then nudged up to 20% by the song's Last.fm listeners against the other candidates (`track.getInfo`, kept 30 days as `lfm-pop` lookups). The room's own bots don't count, holiday songs are left out and an artist has 3 songs at most (repository variable `COUNTDOWN_PER_ARTIST`; the songs that cap left out are listed at the end of `countdown.csv`), at least 5 places apart (`COUNTDOWN_ARTIST_GAP`; a song moved down to keep that is noted). `countdown.csv` lists the top 160 with every number and the line that explains each; with `--write` they're saved for the bot alone (`countdownRank`). `countdown-backfill` (`countdown-backfill.js`) works out the same list for each year before the first live one, from 2016, as the history stood on its December 31, and publishes them beside the live years; the weekly run does it once by itself. Last.fm's listeners for those years are as they stood on that December 31 (`lfm-past.js`): read from each song's Last.fm page as the Wayback Machine saved it then, else estimated from today's (ranked by, never shown), and kept in `countdownLfm/<year>` with the numbers the bot saves on each New Year's Eve (`lib/countdown-lfm.js`). archive.org refuses GitHub's runners, so `wayback-lfm --write` (`wayback-lfm.js`) does the page lookups from any other computer with the bot's `.env`, saving only the numbers it finds for the next backfill to use. The bot's README ("the year-end countdown") has the rest.

It also counts **how new members found the room**: the Discover page each one first landed on (the site saves it with their account when they join, including pages reached from a search engine), by the month they joined, against everyone who joined that month. It's in `found_via.csv` and a table near the top of `summary.md`. Totals only: DJ pages are counted together, so no one's name shows.

People who turned off "Show my name on public pages" on the site (`users/<uid>/publicName = false`) have no DJ page and show as nobody on every song, and so do people who deleted their account (`goneNames`, read by `gone-names.js`). The library never changes the bot's counts or any tags. Repository variable `HISTORY_LIBRARY` = `false` stops the Monday runs from publishing it.
