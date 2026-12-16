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

test("the index is saved a part at a time, its date last, never as one write over the database's size", async () => {
  // 45,000 uploads by as many artists: more entries than one write takes
  const tracks = {};
  for (let i = 0; i < 45000; i++) tracks["1up" + i] = { artist: "Artist " + i, title: "Song" };
  const db = fakeDb({});
  const said = [];
  const nameRefs = refs.createNameRefs({ db: () => db, now: () => 5000, log: (...a) => said.push(a.join(" ")) });
  assert.equal(await nameRefs.fresh(), false);
  assert.equal(nameRefs.why(), "there is none yet");
  assert.equal(await nameRefs.rebuild({ tracks, songs: {}, works: {} }), true);
  assert.equal(db.sent.length, 4, "three parts and the date");
  assert.ok(db.sent.slice(0, 3).every((w) => w.paths.every((x) => x.startsWith("globalNameRefs/")) && w.bytes < 2 * 1024 * 1024), "each part well under the 16 MB a write may be");
  assert.deepEqual(db.sent[3].paths, ["globalNameRefsMeta"], "the date goes last: a part-saved index never counts as built");
  assert.equal(Object.keys(db.get("globalNameRefs")).length, 45000);
  assert.ok(db.get("globalNameRefs/artist44999/t1up44999"));
  assert.deepEqual(db.get("globalNameRefsMeta"), { v: refs.VERSION, at: 5000 });
  assert.equal(nameRefs.inMemory(), false, "saved: nothing is kept in memory");
  assert.equal(await nameRefs.fresh(), true);
  assert.match(said.join("\n"), /name index built \(45000 artists\)/);
});

test("why the saved index can't be used, in words for the log", async () => {
  const now = Date.UTC(2026, 11, 15), D = 86400000;
  const why = async (data) => { const r = refs.createNameRefs({ db: () => fakeDb(data), now: () => now, log: () => {} }); await r.fresh(); return r.why(); };
  assert.equal(await why({ globalNameRefsMeta: { v: refs.VERSION, at: now - D } }), "");
  assert.equal(await why({ globalNameRefsMeta: { v: refs.VERSION + 1, at: now - D } }), "it's of another build");
  assert.equal(await why({ globalNameRefsMeta: { v: refs.VERSION, at: now - 30 * D } }), "it's over 4 weeks old");
  assert.equal(await why({ globalNameRefsMeta: { v: refs.VERSION, at: now - 4 * D }, globalSongsMeta: { published_at: now - 3 * D } }), "the play history was published since, and didn't file its names");
});

test("an index that can't be saved is kept in memory: the fixes that follow don't read the whole library again", async () => {
  const lib = library();
  const db = fakeDb({ globalTracks: lib.tracks, globalSongs: lib.songs, globalWorks: lib.works, songHistory: {} });
  // the database refuses the index (the rules not published), and takes everything else
  let refuse = true;
  const guarded = (p) => {
    const r = db.ref(p);
    const update = r.update;
    r.update = async (u) => {
      if (refuse && Object.keys(u).some((k) => k.startsWith("globalNameRefs"))) throw new Error("PERMISSION_DENIED");
      return update(u);
    };
    return r;
  };
  const said = [];
  const nameRefs = refs.createNameRefs({ db: () => ({ ref: guarded }), log: (...a) => said.push(a.join(" ")) });
  const st = createSpreadTags({
    db: () => ({ ref: guarded }), nameRefs, gts: { learnSpelling: () => {}, reportNp: () => {}, lastTrack: () => null },
    serverNow: Date.now, botid: () => "bot", song: () => null, currentListRef: () => null,
    discoverDo: (name, fn) => fn({ retag: () => {} }), notify: () => {}, talk: () => {}, log: (...a) => said.push(a.join(" "))
  });
  const whole = () => db.reads.filter((x) => x === "globalTracks" || x === "globalSongs" || x === "globalWorks").length;
  await db.ref("globalTracks/1fix").update({ artist: "Poolside" });
  await st.run("a", { k: "1fix", a: "Poolside", t: "Harvest Moon", fa: "POOLSIDE", ft: "Harvest Moon", by: "bot" });
  assert.equal(whole(), 3, "the whole library, once");
  assert.equal(db.get("globalNameRefsMeta"), null, "the index wasn't saved");
  assert.equal(nameRefs.inMemory(), true);
  assert.equal(db.get("globalTracks/1copy").artist, "Poolside", "the fix spread all the same");
  assert.match(said.join("\n"), /reading the whole library for this fix \(about 70 MB\), because of the name index: there is none yet/);
  assert.match(said.join("\n"), /couldn't save the name index \(deploy firebase-rules\.json\), so it's kept in memory until the bot stops: PERMISSION_DENIED/);

  // the fixes that follow: from memory, with what the first one renamed filed under its new spelling
  for (const [to, from] of [["POOLSIDE", "Poolside"], ["Poolside", "POOLSIDE"], ["PoolSide", "Poolside"]]) {
    await db.ref("globalTracks/1fix").update({ artist: to });
    await st.run("k" + to, { k: "1fix", a: to, t: "Harvest Moon", fa: from, ft: "Harvest Moon", by: "bot" });
    assert.equal(db.get("globalTracks/1guest").title, "Song (" + to + " Remix)", "reaches the remix: " + to);
    assert.equal(db.get("globalSongs/t9").artist, to);
  }
  assert.equal(whole(), 3, "three more fixes, and no whole collection read again");
  assert.equal(said.filter((l) => /reading the whole library/.test(l)).length, 1);
  assert.match(said.join("\n"), /from the name index \(in memory\), \d+ records/);

  // a publish since the copy was built renames songs it doesn't know: read again, and now it saves
  refuse = false;
  await db.ref("globalSongsMeta").update({ published_at: Date.now() + 1000 });
  await db.ref("globalTracks/1fix").update({ artist: "Poolside" });
  await st.run("z", { k: "1fix", a: "Poolside", t: "Harvest Moon", fa: "PoolSide", ft: "Harvest Moon", by: "bot" });
  assert.equal(whole(), 6, "once more, for the publish");
  assert.equal(db.get("globalNameRefsMeta").v, refs.VERSION);
  assert.equal(nameRefs.inMemory(), false, "saved: the copy in memory is let go");
});
