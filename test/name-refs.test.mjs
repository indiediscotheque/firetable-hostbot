// The name index (lib/name-refs.js) and the tag fixes that read it
// (lib/spread-tags.js), against an in-memory database. No emulators needed:
//   cd test && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { fakeDb } from "./fake-db.mjs";

const require = createRequire(import.meta.url);
const refs = require("../lib/name-refs.js");
const retag = require("../lib/retag.js");
const { createSpreadTags } = require("../lib/spread-tags.js");

const library = () => ({
  tracks: {
    "1fix": { artist: "POOLSIDE", title: "Harvest Moon" },
    "1copy": { artist: "POOLSIDE", title: "Harvest Moon (Official Video)" },
    "1other": { artist: "POOLSIDE", title: "Do It Again", song: "t9" },
    "1guest": { artist: "Someone", title: "Song (POOLSIDE Remix)" },
    "1feat": { artist: "Other", title: "Tune (feat. POOLSIDE)" },
    "1duo": { artist: "POOLSIDE & Friend", title: "Duet" },
    "1keep": { artist: "Poolsider", title: "Harvest Moon" },
    "1solo": { artist: "Solo Act", title: "Tune" }
  },
  songs: { t9: { artist: "POOLSIDE", title: "Do It Again" }, t5: { artist: "Solo Act", title: "Tune" } },
  works: { w9: { artist: "POOLSIDE", title: "Do It Again" } }
});

test("the index files each record under every artist its tags name: the artist, each of several, featured and remixers", () => {
  const ix = refs.buildIndex(library());
  assert.deepEqual(Object.keys(ix.poolside).sort(), ["st9", "t1copy", "t1duo", "t1feat", "t1fix", "t1guest", "t1other", "ww9"]);
  assert.ok(ix.friend.t1duo && ix.someone.t1guest && ix.other.t1feat);
  assert.ok(!ix.poolside.t1keep, "a similar name is another artist");
  assert.equal(refs.safeKey("a.b"), "~" + require("../lib/tags.js").hash("a.b"), "a key the database refuses goes by its hash");
});

test("a fix planned on the index's records writes exactly what it would on the whole library", async () => {
  const fixes = [
    { k: "1fix", a: "Poolside", t: "Harvest Moon", fa: "POOLSIDE", ft: "Harvest Moon" },          // copies and the artist
    { k: "1duo", a: "Poolside & Friend", t: "Duet", fa: "POOLSIDE & Friend", ft: "Duet" },        // one of several
    { k: "1guest", a: "Someone", t: "Song (Poolside Remix)", fa: "Someone", ft: "Song (POOLSIDE Remix)" },
    { k: "1solo", a: "Solo Act", t: "Tune!", fa: "Solo Act", ft: "Tune" }                          // spelling of a title: its copies
  ];
  for (const e of fixes) {
    const whole = library();
    whole.tracks[e.k] = Object.assign({}, whole.tracks[e.k], { artist: e.a, title: e.t });
    const want = retag.plan(e, Object.assign({ history: {} }, whole));
    const db = fakeDb({ globalTracks: library().tracks, globalSongs: library().songs, globalWorks: library().works, globalNameRefs: refs.buildIndex(library()) });
    const sub = await refs.createNameRefs({ db: () => db, log: () => {} }).records(retag.lookupKeys(e));
    sub.tracks[e.k] = Object.assign({}, library().tracks[e.k], { artist: e.a, title: e.t });
    const got = retag.plan(e, Object.assign({ history: {} }, sub));
    assert.deepEqual(got && got.updates, want && want.updates, e.fa + " - " + e.ft);
    assert.ok(sub.read < Object.keys(library().tracks).length + 3, "and reads fewer records than the library holds");
  }
});

test("the index is fresh only when it's there, of this build, under 4 weeks old and newer than the history's last publish", async () => {
  const now = Date.UTC(2026, 11, 2), D = 86400000;
  const fresh = (data) => refs.createNameRefs({ db: () => fakeDb(data), now: () => now, log: () => {} }).fresh();
  assert.equal(await fresh({}), false, "none yet");
  assert.equal(await fresh({ globalNameRefsMeta: { v: refs.VERSION, at: now - D } }), true);
  assert.equal(await fresh({ globalNameRefsMeta: { v: refs.VERSION, at: now - 8 * D } }), true, "a week old is still fresh: everything that names a record adds it");
  assert.equal(await fresh({ globalNameRefsMeta: { v: refs.VERSION, at: now - 29 * D } }), false, "4 weeks old");
  assert.equal(await fresh({ globalNameRefsMeta: { v: refs.VERSION - 1, at: now - D } }), false, "an older build");
  assert.equal(await fresh({ globalNameRefsMeta: { v: refs.VERSION, at: now - D }, globalSongsMeta: { published_at: now - 1000 } }), false, "the history renamed songs since");
  assert.equal(await fresh({ globalNameRefsMeta: { v: refs.VERSION, at: now - 500 }, globalSongsMeta: { published_at: now - 1000 } }), true, "a publish that filed its names (tools/history/name-index.js)");
});

test("a spreading fix reads the whole library once, builds the index, and the next reads only the artist's records", async () => {
  const lib = library();
  const db = fakeDb({ globalTracks: lib.tracks, globalSongs: lib.songs, globalWorks: lib.works, songHistory: {} });
  const nameRefs = refs.createNameRefs({ db: () => db, log: () => {} });
  const said = [], retags = [];
  const st = createSpreadTags({
    db: () => db, nameRefs, gts: { learnSpelling: () => {}, reportNp: () => {}, lastTrack: () => null },
    serverNow: Date.now, botid: () => "bot", song: () => null, currentListRef: () => null,
    discoverDo: (name, fn) => fn({ retag: (ch) => retags.push(ch) }), notify: () => {}, talk: (t) => said.push(t), log: () => {}
  });
  const whole = () => db.reads.filter((p) => p === "globalTracks" || p === "globalSongs" || p === "globalWorks").length;
  await db.ref("globalTracks/1fix").update({ artist: "Poolside" });
  await st.run("a", { k: "1fix", a: "Poolside", t: "Harvest Moon", fa: "POOLSIDE", ft: "Harvest Moon", by: "bot" });
  assert.equal(whole(), 3, "no index yet: the whole library, once");
  assert.equal(db.get("globalTracks/1copy").artist, "Poolside");
  assert.ok(db.get("globalNameRefs/poolside/t1guest") && db.get("globalNameRefsMeta").v === refs.VERSION, "the index is built");
  assert.deepEqual(retags[0]["a:POOLSIDE"], { artist: "Poolside" }, "Discover hears of the artist respelled everywhere (lib/tag-fixes.js)");
  assert.equal(retags[0]["1copy"].artist, "Poolside", "and of every upload it renamed");
  await db.ref("globalTracks/1fix").update({ artist: "POOLSIDE" });
  await st.run("b", { k: "1fix", a: "POOLSIDE", t: "Harvest Moon", fa: "Poolside", ft: "Harvest Moon", by: "bot" });
  assert.equal(whole(), 3, "the next fix reads no whole collection");
  assert.equal(db.get("globalTracks/1guest").title, "Song (POOLSIDE Remix)", "and still reaches the remix");
  assert.equal(db.get("globalSongs/t9").artist, "POOLSIDE");
  assert.equal(db.get("globalTracks/1keep").artist, "Poolsider");
  assert.equal(said.length, 2);
});
