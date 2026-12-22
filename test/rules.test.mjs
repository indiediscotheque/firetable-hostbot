// Database rules tests: what users must not be able to write, and everything
// the site and the bot do write. Run inside the emulators (see README):
//   cd test && npx firebase emulators:exec --only database,auth --project demo-ft "node rules.test.mjs"
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { readFileSync } from "fs";

const rules = readFileSync(new URL("../firebase-rules.json", import.meta.url), "utf8");
const env = await initializeTestEnvironment({ projectId: "demo-rules", database: { host: "127.0.0.1", port: 9000, rules } });
const TS = { ".sv": "timestamp" };
const big = "A".repeat(200000);

await env.withSecurityRulesDisabled(async (ctx) => {
  await ctx.database().ref().set({
    users: {
      boss: { username: "boss", supermod: true }, mod1: { username: "mod1", mod: true },
      eve: { username: "eve" }, bob: { username: "Bob" }, bot: { username: "bot", hostbot: true },
      left: { username: "renamed" }
    },
    nameClaim: { boss: "boss", eve: "eve", bob: "bob", mod1: "mod1", oldname: "left" },
    cards: { c1: { owner: "eve" }, c2: { owner: "eve" }, c3: { owner: "bob" } },
    chatData: {
      bobmsg: { id: "bob", name: "Bob", txt: "hi", feedID: "f1", time: 1 },
      evemsg: { id: "eve", name: "eve", txt: "yo", time: 1 },
      bobloose: { id: "bob", name: "Bob", txt: "not in the feed yet", time: 1 }
    },
    chatFeed: { f1: { chatID: "bobmsg" } }
  });
});

const db = (uid) => env.authenticatedContext(uid).database();
const eve = db("eve");
const bob = () => db("bob");
let failed = 0;
const expect = async (want, label, promise) => {
  let got;
  try { await promise; got = "ALLOWED"; } catch (e) { got = "DENIED"; }
  if (got !== want) failed++;
  console.log((got === want ? "  ok   " : "  FAIL ") + got.padEnd(8) + label);
};
const atomicChat = (who, chatID, feedID, data) => db(who).ref().update({
  ["chatData/" + chatID]: Object.assign({ id: who, name: who, txt: "hello", time: TS, feedID }, data),
  ["chatFeed/" + feedID]: { chatID }
});

console.log("-- chat: abuse (DENIED)");
await expect("DENIED", "overwrite someone else's message", eve.ref("chatData/bobmsg").set({ id: "eve", name: "eve", txt: "replaced", time: TS }));
await expect("DENIED", "change own message's id to a supermod", eve.ref("chatData/evemsg/id").set("boss"));
await expect("DENIED", "extra field in a message", eve.ref("chatData/junk").set({ id: "eve", name: "eve", txt: "x", time: TS, junk: big }));
await expect("DENIED", "backdated message time", eve.ref("chatData/old").set({ id: "eve", name: "eve", txt: "x", time: 1 }));
await expect("DENIED", "post a message already in the feed again", eve.ref("chatFeed/f9").set({ chatID: "bobmsg" }));
await expect("DENIED", "re-link someone else's message to a new feed entry", atomicChat("eve", "bobmsg", "f10", { id: "bob", name: "Bob" }));
await expect("DENIED", "extra field in a feed entry", eve.ref("chatFeed/f8").set({ chatID: "evemsg", junk: big }));
await expect("DENIED", "feed entry chatID that's an object", eve.ref("chatFeed/f7").set({ chatID: { a: 1 } }));
await expect("DENIED", "message with a card you don't own", eve.ref("chatData/cardx").set({ id: "eve", name: "eve", txt: "x", time: TS, card: "nope" }));
await expect("DENIED", "message with a GRAB button", atomicChat("eve", "g1", "fg1", { grab: "c1" }));
// The site puts chat keys in element ids: only push-style keys are allowed
await expect("DENIED", "message key with selector characters", atomicChat("eve", "x,*", "fk1"));
await expect("DENIED", "message key with markup", atomicChat("eve", "x\"><b>", "fk2"));
await expect("DENIED", "message key with a space", eve.ref("chatData/a b").set({ id: "eve", name: "eve", txt: "x", time: TS }));
await expect("DENIED", "feed key with selector characters", atomicChat("eve", "k3", "f,*"));
await expect("DENIED", "feed entry pointing into a message", eve.ref("chatFeed/fk4").set({ chatID: "evemsg/txt" }));
await expect("DENIED", "message key longer than 40", atomicChat("eve", "k".repeat(41), "fk5"));
await expect("DENIED", "reply to a message that doesn't exist", atomicChat("eve", "r1", "fr1", { replyTo: "nosuchmsg" }));
await expect("DENIED", "reply pointing into a message", atomicChat("eve", "r2", "fr2", { replyTo: "bobmsg/txt" }));
await expect("DENIED", "reply that isn't a message id", atomicChat("eve", "r3", "fr3", { replyTo: 5 }));
await expect("DENIED", "reply to itself", atomicChat("eve", "r4", "fr4", { replyTo: "r4" }));

console.log("-- chat: normal use (ALLOWED)");
await expect("ALLOWED", "message + feed entry in one write", atomicChat("eve", "a1", "fa1"));
await expect("ALLOWED", "older three-step send", eve.ref("chatData/s1").set({ id: "eve", name: "eve", txt: "hi", time: TS, forSong: 123 })
  .then(() => eve.ref("chatFeed/fs1").set({ chatID: "s1" })).then(() => eve.ref("chatData/s1/feedID").set("fs1")));
await expect("ALLOWED", "bot command in one write", atomicChat("eve", "a2", "fa2", { txt: "!addme", botCmd: true }));
await expect("ALLOWED", "message sharing your card", atomicChat("eve", "a3", "fa3", { card: "c1" }));
await expect("ALLOWED", "reply to a message", atomicChat("eve", "r5", "fr5", { replyTo: "bobmsg" }));
await expect("DENIED", "change which message a reply answers", eve.ref("chatData/r5/replyTo").set("evemsg"));
await expect("ALLOWED", "react to a message", eve.ref("chatData/bobmsg/reactions/fire/eve").set(true));
await expect("ALLOWED", "delete own message", eve.ref("chatData/a2").remove());
await expect("ALLOWED", "mod hides a message", db("mod1").ref("chatFeed/f1/hidden").set(true));
await expect("ALLOWED", "bot talks in one write", atomicChat("bot", "b1", "fb1"));
await expect("ALLOWED", "bot prints a card with a GRAB button", atomicChat("bot", "b2", "fb2", { grab: "c1" }));

console.log("-- chat: editing");
// what the site writes (js/chat-edit-compose.js): the text, when, and the feed's mark, in one write
const editChat = (who, chatID, feedID, txt, at = TS) => db(who).ref().update({
  ["chatData/" + chatID + "/txt"]: txt, ["chatData/" + chatID + "/edited"]: at, ["chatFeed/" + feedID + "/edited"]: at
});
await expect("ALLOWED", "edit own message (text, time and feed mark in one write)", editChat("eve", "a1", "fa1", "hello again"));
await expect("ALLOWED", "edit it again", editChat("eve", "a1", "fa1", "hello once more"));
await expect("ALLOWED", "edit a reply (it still answers the same message)", editChat("eve", "r5", "fr5", "fixed reply"));
await expect("DENIED", "edit someone else's message", editChat("eve", "b1", "fb1", "words in the bot's mouth"));
await expect("DENIED", "mark someone else's message edited", eve.ref("chatFeed/fb1/edited").set(TS));
await expect("DENIED", "change own text without marking it edited", eve.ref("chatData/a1/txt").set("sneaky"));
await expect("DENIED", "mark the feed edited without an edit", eve.ref("chatFeed/fa1/edited").set(TS));
await expect("DENIED", "edited time that isn't now", editChat("eve", "a1", "fa1", "backdated", 1));
await expect("DENIED", "edit into a bot command", editChat("eve", "a1", "fa1", "!skip"));
await expect("DENIED", "edit to nothing", editChat("eve", "a1", "fa1", ""));
await expect("DENIED", "edit past 240 characters", editChat("eve", "a1", "fa1", "x".repeat(241)));
await expect("DENIED", "new message that says it was edited", atomicChat("eve", "e1", "fe1", { edited: TS }));
await expect("ALLOWED", "mod hides eve's message", db("mod1").ref("chatFeed/fa3/hidden").set(true));
await expect("DENIED", "edit a message a mod hid", editChat("eve", "a3", "fa3", "it was fine really"));
await expect("DENIED", "edit a message with no feed entry", eve.ref("chatData/evemsg").update({ txt: "changed", edited: TS }));
await expect("ALLOWED", "the bot changes its own line", db("bot").ref("chatData/b1/txt").set("corrected"));

console.log("-- public data: abuse (DENIED)");
await expect("DENIED", "selectedList of 200 KB", eve.ref("users/eve/selectedList").set(big));
await expect("DENIED", "selectedList that's an object", eve.ref("users/eve/selectedList").set({ a: 1 }));
await expect("DENIED", "status that's an object", eve.ref("users/eve/status").set({ big }));
await expect("DENIED", "status that's text", eve.ref("users/eve/status").set("online"));
await expect("DENIED", "idle with an extra field", eve.ref("users/eve/idle").set({ isIdle: false, audio: 1, since: TS, junk: big }));
await expect("DENIED", "idle without since", eve.ref("users/eve/idle").set({ isIdle: false, audio: 1 }));
await expect("DENIED", "typing with an extra field", eve.ref("typing/eve").set({ name: "eve", at: TS, junk: big }));
await expect("DENIED", "block value that isn't true", eve.ref("blocks/eve/Bob").set(big));
await expect("DENIED", "mod sets hidden to text", db("mod1").ref("chatFeed/f1/hidden").set("yes"));
await expect("DENIED", "supermod sets mod to text", db("boss").ref("users/eve/mod").set("x"));

console.log("-- public data: normal use (ALLOWED)");
await expect("ALLOWED", "status true, then false", eve.ref("users/eve/status").set(true).then(() => eve.ref("users/eve/status").set(false)));
await expect("ALLOWED", "idle {isIdle, audio, since}", eve.ref("users/eve/idle").set({ isIdle: true, audio: 1, since: TS }));
await expect("ALLOWED", "selectedList '0' and a playlist id", eve.ref("users/eve/selectedList").set("0").then(() => eve.ref("users/eve/selectedList").set("-OabcDEF123456789xyz")));
await expect("ALLOWED", "joined", eve.ref("users/eve/joined").set(TS));
await expect("ALLOWED", "offlineAt set when the connection drops, closed when the page closes, both cleared on return",
  eve.ref("users/eve/offlineAt").onDisconnect().set(TS).then(() => eve.ref("users/eve/closed").set(TS))
    .then(() => eve.ref("users/eve/closed").remove()).then(() => eve.ref("users/eve/offlineAt").set(TS)));
await expect("DENIED", "someone else's offlineAt", db("bob").ref("users/eve/offlineAt").set(TS));
await expect("DENIED", "closed that isn't now", eve.ref("users/eve/closed").set(1));
await expect("DENIED", "offlineAt in the future", eve.ref("users/eve/offlineAt").set(Date.now() + 86400000));
await expect("ALLOWED", "avatarStyle", eve.ref("users/eve/avatarStyle").set("robohash:set2"));
await expect("ALLOWED", "my Turntable avatar", eve.ref("users/eve/ttAvatar").set("2001"));
await expect("ALLOWED", "a Turntable special avatar", eve.ref("users/eve/ttAvatar").set("4dff8d24a3f75104de04797e"));
await expect("DENIED", "someone else's Turntable avatar", eve.ref("users/bob/ttAvatar").set("8"));
await expect("DENIED", "a Turntable avatar that's a link", eve.ref("users/eve/ttAvatar").set("https://example.com/a.png"));
await expect("DENIED", "a Turntable avatar that's a number", eve.ref("users/eve/ttAvatar").set(8));
await expect("DENIED", "a supermods' Turntable avatar (26)", eve.ref("users/eve/ttAvatar").set("26"));
await expect("DENIED", "a supermods' Turntable avatar (35)", eve.ref("users/eve/ttAvatar").set("35"));
await expect("ALLOWED", "a Turntable avatar that starts like a supermods' one", eve.ref("users/eve/ttAvatar").set("260"));
await expect("ALLOWED", "a supermod wears a supermods' Turntable avatar", db("boss").ref("users/boss/ttAvatar").set("26").then(() => db("boss").ref("users/boss/ttAvatar").set("35")));
await expect("ALLOWED", "my Turntable cat (head.body.visor)", eve.ref("users/eve/ttCat").set("32.1.17"));
await expect("DENIED", "a cat part past 32", eve.ref("users/eve/ttCat").set("33.1.1"));
await expect("DENIED", "a cat part of 0", eve.ref("users/eve/ttCat").set("0.1.1"));
await expect("DENIED", "a cat with a part missing", eve.ref("users/eve/ttCat").set("1.1"));
await expect("DENIED", "someone else's cat", eve.ref("users/bob/ttCat").set("1.1.1"));
await expect("ALLOWED", "wearing my cat (deepcut's id for it)", eve.ref("users/eve/ttAvatar").set("3000"));
await expect("ALLOWED", "my laptop's stickers", eve.ref("users/eve/ttLaptop").set("pink;heart,25,30,-10,100;e1faa9,70,60,12,120"));
await expect("ALLOWED", "a bare lid", eve.ref("users/eve/ttLaptop").set("silver"));
await expect("DENIED", "someone else's laptop", eve.ref("users/bob/ttLaptop").set("black"));
await expect("DENIED", "eleven stickers", eve.ref("users/eve/ttLaptop").set("black" + ";id,1,1,0,100".repeat(11)));
await expect("DENIED", "a sticker that's a link", eve.ref("users/eve/ttLaptop").set("black;https://x,1,1,0,100"));
await expect("DENIED", "avatarStyle the room no longer offers", eve.ref("users/eve/avatarStyle").set("dicebear:bottts"));
await expect("ALLOWED", "save my Bouletmaton", eve.ref("users/eve/boulet").set("2.5.7.12.3.30.4.40.10.1.20.18.21.8.40.9.1.33.20"));
await expect("ALLOWED", "change my Bouletmaton", eve.ref("users/eve/boulet").set("1.1.1.1.1.1.1.1.1.1.1.1.1.1.1.1.1.1.1"));
await expect("DENIED", "save someone else's Bouletmaton", eve.ref("users/bob/boulet").set("2.5.7.12.3.30.4.40.10.1.20.18.21.8.40.9.1.33.20"));
await expect("DENIED", "a Bouletmaton with a fifth skin tone", eve.ref("users/eve/boulet").set("5.5.7.12.3.30.4.40.10.1.20.18.21.8.40.9.1.33.20"));
await expect("DENIED", "a Bouletmaton with hair colour 13", eve.ref("users/eve/boulet").set("2.13.7.12.3.30.4.40.10.1.20.18.21.8.40.9.1.33.20"));
await expect("DENIED", "a Bouletmaton with beard colour 13", eve.ref("users/eve/boulet").set("2.5.13.12.3.30.4.40.10.1.20.18.21.8.40.9.1.33.20"));
await expect("DENIED", "a Bouletmaton missing a part", eve.ref("users/eve/boulet").set("2.5.7.12.3.30.4.40.10.1.20.18.21.8.40.9.1.33"));
await expect("DENIED", "an old 18-number Bouletmaton", eve.ref("users/eve/boulet").set("2.5.12.30.4.9.40.10.50.20.0.8.3.40.0.0.12.0"));
await expect("ALLOWED", "switch my Bouletmaton on", eve.ref("users/eve/bouletOn").set(true));
await expect("ALLOWED", "and off", eve.ref("users/eve/bouletOn").set(false));
await expect("ALLOWED", "save it and switch it on at once", eve.ref("users/eve").update({ boulet: "2.5.7.12.3.30.4.40.10.1.20.18.21.8.40.9.1.33.20", bouletOn: true }));
await expect("DENIED", "switch someone else's on", eve.ref("users/bob/bouletOn").set(true));
await expect("DENIED", "an on/off that isn't true or false", eve.ref("users/eve/bouletOn").set("yes"));
await expect("DENIED", "a Bouletmaton with a picture in it", eve.ref("users/eve/boulet").set("https://example.com/x.png"));
await expect("DENIED", "a Bouletmaton that isn't text", eve.ref("users/eve/boulet").set(123));
await expect("ALLOWED", "feature two of my cards on my DJ page, then none", eve.ref("users/eve/featured").set(["c2", "c1"]).then(() => eve.ref("users/eve/featured").remove()));
await expect("DENIED", "feature someone else's card", eve.ref("users/eve/featured").set(["c3"]));
await expect("DENIED", "feature a card that doesn't exist", eve.ref("users/eve/featured").set(["nope"]));
await expect("DENIED", "feature a 7th card", eve.ref("users/eve/featured").set({ 0: "c1", 6: "c2" }));
await expect("DENIED", "set someone else's featured cards", db("bob").ref("users/eve/featured").set(["c1"]));
await expect("ALLOWED", "typing, then stop typing", eve.ref("typing/eve").set({ name: "eve", at: TS }).then(() => eve.ref("typing/eve").remove()));
await expect("ALLOWED", "block and unblock", eve.ref("blocks/eve/bob").set(true).then(() => eve.ref("blocks/eve/bob").remove()));
await expect("ALLOWED", "supermod mods and unmods", db("boss").ref("users/eve/mod").set(true).then(() => db("boss").ref("users/eve/mod").set(false)));
await expect("ALLOWED", "bot sets its status", db("bot").ref("users/bot/status").set(true));

console.log("-- usernames (unique whatever the case)");
await expect("DENIED", "claim a name in mixed case", eve.ref("nameClaim/Eve2").set("eve"));
await expect("DENIED", "claim 'bob' while Bob uses it", eve.ref("nameClaim/bob").set("eve"));
await expect("DENIED", "take the name BOB (no claim)", eve.ref("users/eve/username").set("BOB"));
await expect("DENIED", "username that isn't text", eve.ref("users/eve/username").set({ a: 1 }));
await expect("ALLOWED", "anyone can read the claims", env.unauthenticatedContext().database().ref("nameClaim/bob").once("value"));
await expect("ALLOWED", "claim and take a free name in any case", eve.ref("nameClaim/newname").set("eve").then(() => eve.ref("users/eve/username").set("NewName")));
await expect("ALLOWED", "change the case of your own name", eve.ref("users/eve/username").set("newNAME"));
await expect("ALLOWED", "claim a name its old holder no longer uses", eve.ref("nameClaim/oldname").set("eve"));
await expect("ALLOWED", "bot writes lowercase claims for others", db("bot").ref("nameClaim/renamed").set("left"));

console.log("-- playlists and queues: abuse (DENIED)");
const track = (cid, extra) => Object.assign({ type: 1, name: "Artist - Title " + cid, cid: String(cid), img: "https://i.ytimg.com/vi/" + cid + "/mqdefault.jpg", url: "https://www.youtube.com/watch?v=" + cid }, extra);
await expect("DENIED", "track name of 200 KB", eve.ref("queues/eve/j1").set(track("a", { name: big })));
await expect("DENIED", "track name that's an object", eve.ref("queues/eve/j2").set(track("a", { name: { big } })));
await expect("DENIED", "track type that's an object", eve.ref("queues/eve/j3").set(track("a", { type: { big } })));
await expect("DENIED", "track cid of 200 KB", eve.ref("queues/eve/j4").set(track("a", { cid: big })));
await expect("DENIED", "track artwork link of 200 KB", eve.ref("queues/eve/j5").set(track("a", { img: big })));
await expect("DENIED", "extra track field of 200 KB", eve.ref("queues/eve/j6").set(track("a", { junk: big })));
await expect("DENIED", "track that's just text", eve.ref("queues/eve/j7").set(big));
await expect("DENIED", "flagged that's text", eve.ref("queues/eve/j8").set(track("a", { flagged: big })));
await expect("DENIED", "playlist track name of 200 KB", eve.ref("playlists/eve/pl1/list/j1").set(track("a", { name: big })));
await expect("DENIED", "playlist name of 200 KB", eve.ref("playlists/eve/pl1/name").set(big));
await expect("DENIED", "write someone else's queue", eve.ref("queues/bob/x").set(track("a")));
await expect("DENIED", "mod sets a global artist of 200 KB", db("mod1").ref("globalTracks/1abc/artist").set(big));
await expect("DENIED", "mod sets a global title that's an object", db("mod1").ref("globalTracks/1abc/title").set({ big }));
await expect("DENIED", "mod sets a Recent title of 200 KB", db("mod1").ref("songHistory/h1/title").set(big));

console.log("-- playlists and queues: normal use (ALLOWED)");
await env.withSecurityRulesDisabled(async (ctx) => {
  // old tracks, as older versions of the site and imports saved them
  const legacy = {
    old1: { type: "1", name: "Old import - Track", cid: "dQw4w9WgXcQ" },
    old2: { type: 2, name: "SoundCloud - Track", cid: 13158665 },
    old3: { type: 1, name: "Extra fields - Track", cid: "abc", duration: 213, added: { by: "someone", at: 1 }, note: "hi" },
    old4: { type: 1, name: "Flagged - Track", cid: "def", flagged: { date: 1577836800000, code: 3 } }
  };
  const many = (n) => { const l = {}; for (let i = 0; i < n; i++) l["k" + String(i).padStart(6, "0")] = track("v" + i, i % 7 ? {} : { flagged: { date: 1, code: 2 } }); return l; };
  await ctx.database().ref().update({
    "queues/eve": Object.assign(many(10000), legacy),
    "playlists/bot/big": { name: "the bot's crate", list: many(12000) },
    "playlists/eve/pl2": { name: "2,500 tracks", list: many(2500) },
    "songHistory/h1": { artist: "A", title: "T", cid: "abc", type: 1 }
  });
});
await expect("ALLOWED", "add a track as the site does", eve.ref("queues/eve").push(track("n1")));
await expect("ALLOWED", "add a SoundCloud track (number id, no artwork)", eve.ref("playlists/eve/pl2/list").push({ type: 2, name: "SC - Song", cid: 13158665, url: "https://soundcloud.com/u/s" }));
await expect("ALLOWED", "create a playlist", eve.ref("playlists/eve/pl3").set({ name: "new list", list: { a: track("x") } }));
await expect("ALLOWED", "rename a playlist", eve.ref("playlists/eve/pl3/name").set("renamed"));
await expect("ALLOWED", "flag and unflag a track", eve.ref("queues/eve/old1/flagged").set({ date: Date.now(), code: 8 }).then(() => eve.ref("queues/eve/old1/flagged").remove()));
// swap suggestions (lib/swaps.js) and the site's swap / "not this one"
const swapPick = { cid: "kpstudio001", artist: "Radiohead", title: "Karma Police", album: "OK Computer", dur: 262, explicit: false, date: 1 };
await expect("ALLOWED", "bot saves a swap suggestion on a track", db("bot").ref("queues/eve/old4/swap").set(swapPick));
await expect("ALLOWED", "bot saves a swap in a playlist", db("bot").ref("playlists/eve/pl3/list/a/swap").set(swapPick));
await expect("DENIED", "swap with a video id that isn't one", db("bot").ref("queues/eve/old4/swap").set(Object.assign({}, swapPick, { cid: "x".repeat(300) })));
await expect("DENIED", "swap with extra fields", db("bot").ref("queues/eve/old4/swap").set(Object.assign({}, swapPick, { junk: big })));
await expect("DENIED", "swap without a date", db("bot").ref("queues/eve/old4/swap").set({ cid: "kpstudio001" }));
await expect("ALLOWED", "bot says what kind a swap is", db("bot").ref("playlists/eve/pl3/list/a/swap").set(Object.assign({}, swapPick, { kind: "video" })));
await expect("DENIED", "a swap kind that isn't audio or video", db("bot").ref("playlists/eve/pl3/list/a/swap").set(Object.assign({}, swapPick, { kind: "podcast" })));
await expect("ALLOWED", "the owner clears a swap that doesn't fit the list's format", eve.ref("playlists/eve/pl3/list/a/swap").set(null));
await expect("DENIED", "someone else's swap", db("bob").ref("queues/eve/old4/swap").set(swapPick));
await expect("ALLOWED", "say \"not this one\" to a swap", eve.ref("queues/eve/old4/swap").set({ dismissed: "kpstudio001", date: Date.now() }));
await expect("ALLOWED", "swap a track in, keeping where it came from", eve.ref("queues/eve/old4").set({ type: 1, cid: "kpstudio001", name: "Flagged - Track", url: "https://www.youtube.com/watch?v=kpstudio001",
  swappedFrom: { type: 1, cid: "def", date: Date.now() } }));
await expect("DENIED", "swappedFrom with extra fields", eve.ref("queues/eve/old4/swappedFrom/junk").set(big));
await expect("ALLOWED", "bot remembers a search", db("bot").ref("swapCache/abcDEF123_-xyz").set({ q: "Radiohead Karma Police", date: 1, picks: [swapPick] }));
await expect("DENIED", "people read the search cache", eve.ref("swapCache").once("value"));
await expect("DENIED", "people write the search cache", eve.ref("swapCache/abc").set({ date: 1 }));
await expect("ALLOWED", "bot marks people as scanned", db("bot").ref("swapScans").update({ eve: Date.now(), bob: Date.now() }));
await expect("DENIED", "scan marks that aren't times", db("bot").ref("swapScans/eve").set("yesterday"));
await expect("DENIED", "people read or change scan marks", eve.ref("swapScans/eve").set(0));
// surprise cards (lib/card-drops.js): each DJ's visits and automatic cards, the bot's alone
await expect("ALLOWED", "bot notes a DJ's visit", db("bot").ref("cardDrops/djs/eve").update({ last: Date.now(), back: Date.now(), gap: -1 }));
await expect("ALLOWED", "bot counts an automatic card", db("bot").ref("cardDrops/djs/eve/cards/" + Date.now()).set("surprise"));
await expect("ALLOWED", "bot notes it read the play log", db("bot").ref().update({ "cardDrops/seeded": Date.now(), "cardDrops/djs/bob/last": 5, "cardDrops/djs/bob/back": 5, "cardDrops/djs/bob/gap": 0 }));
await expect("DENIED", "an automatic card of another kind", db("bot").ref("cardDrops/djs/eve/cards/1").set("mod"));
await expect("DENIED", "an automatic card keyed by anything but a time", db("bot").ref("cardDrops/djs/eve/cards/x1").set("fresh"));
await expect("DENIED", "a visit that isn't a time", db("bot").ref("cardDrops/djs/eve/last").set("today"));
await expect("DENIED", "extra fields in a DJ's record", db("bot").ref("cardDrops/djs/eve/junk").set(1));
await expect("DENIED", "people read card drops", eve.ref("cardDrops/djs/eve").once("value"));
await expect("DENIED", "people clear their own caps", eve.ref("cardDrops/djs/eve/cards").remove());
await expect("ALLOWED", "bot counts a DJ's songs, milestones and anniversaries", db("bot").ref("cardDrops/djs/eve").update({ plays: 100, ms: 0, anniv: 1, since: 5 }));
await expect("ALLOWED", "bot counts a hot-streak card", db("bot").ref("cardDrops/djs/eve/cards/" + (Date.now() + 1)).set("hot"));
await expect("ALLOWED", "bot keeps tonight's hot streaks", db("bot").ref("cardDrops").update({ hot: { night: "2026-12-08", n: 1, max: 4 }, seededPlays: Date.now() }));
await expect("DENIED", "a hot-streak record with extra fields", db("bot").ref("cardDrops/hot/junk").set(1));
await expect("DENIED", "a song count that isn't a number", db("bot").ref("cardDrops/djs/eve/plays").set("lots"));
// trades, wish lists, sets, the Card of the Week and rookie sharing (lib/card-trades.js, lib/card-sets.js, lib/rookie-share.js)
const outsider = env.unauthenticatedContext().database();
const offer = (extra) => Object.assign({ from: "eve", to: "bob", give: "c1", want: "c3", at: TS, state: "open" }, extra);
await expect("ALLOWED", "offer one of your cards for someone's", eve.ref("cardTrades/t1").set(offer()));
await expect("DENIED", "offer a card that isn't yours", eve.ref("cardTrades/t2").set(offer({ give: "c3", want: "c1", to: "bob" })));
await expect("DENIED", "ask for a card they don't have", eve.ref("cardTrades/t2").set(offer({ want: "c2" })));
await expect("DENIED", "offer in someone else's name", bob().ref("cardTrades/t2").set(offer()));
await expect("DENIED", "a trade with yourself", eve.ref("cardTrades/t2").set(offer({ to: "eve", want: "c2" })));
await expect("DENIED", "start a trade already accepted", eve.ref("cardTrades/t2").set(offer({ state: "accepted" })));
await expect("DENIED", "a trade with extra fields", eve.ref("cardTrades/t2").set(offer({ junk: 1 })));
await expect("DENIED", "accept your own offer", eve.ref("cardTrades/t1/state").set("accepted"));
await expect("DENIED", "change the card asked for", bob().ref("cardTrades/t1/want").set("c2"));
await expect("DENIED", "someone else reads the trade", db("mod1").ref("cardTrades/t1").once("value"));
await expect("ALLOWED", "the one it's for reads it", bob().ref("cardTrades/t1").once("value"));
await expect("ALLOWED", "your offers, by who they're for", bob().ref("cardTrades").orderByChild("to").equalTo("bob").once("value"));
await expect("DENIED", "everyone's offers", bob().ref("cardTrades").once("value"));
await expect("ALLOWED", "accept an offer", bob().ref("cardTrades/t1/state").set("accepted"));
await expect("DENIED", "decline after accepting", bob().ref("cardTrades/t1/state").set("declined"));
await expect("ALLOWED", "bot finishes the trade", db("bot").ref().update({ "cardTrades/t1/state": "done", "cardTrades/t1/told": true, "cards/c1/owner": "bob", "cards/c3/owner": "eve" }));
await expect("ALLOWED", "offer again", bob().ref("cardTrades/t3").set(offer({ from: "bob", to: "eve", give: "c1", want: "c3" })));
await expect("ALLOWED", "decline it", eve.ref("cardTrades/t3/state").set("declined"));
await expect("ALLOWED", "and another", bob().ref("cardTrades/t4").set(offer({ from: "bob", to: "eve", give: "c1", want: "c3" })));
await expect("DENIED", "cancel someone else's offer", eve.ref("cardTrades/t4/state").set("cancelled"));
await expect("ALLOWED", "cancel your own offer", bob().ref("cardTrades/t4/state").set("cancelled"));
await expect("DENIED", "delete a trade", bob().ref("cardTrades/t4").remove());
await expect("ALLOWED", "want someone's card", eve.ref("cardWants/c1/eve").set(true));
await expect("ALLOWED", "put it on your wish list", eve.ref("wishlist/eve/c1").set(true));
await expect("DENIED", "want a card that's yours", eve.ref("cardWants/c3/eve").set(true));
await expect("DENIED", "want a card that doesn't exist", eve.ref("cardWants/nope/eve").set(true));
await expect("DENIED", "want in someone else's name", eve.ref("cardWants/c1/mod1").set(true));
await expect("DENIED", "change someone's wish list", eve.ref("wishlist/bob/c3").set(true));
await expect("ALLOWED", "anyone sees who wants a card", outsider.ref("cardWants/c1").once("value"));
await expect("ALLOWED", "and someone's wish list", outsider.ref("wishlist/eve").once("value"));
await expect("DENIED", "everyone's wants at once", eve.ref("cardWants").once("value"));
await expect("ALLOWED", "stop wanting it", eve.ref("wishlist/eve/c1").remove());
await expect("ALLOWED", "bot counts a DJ's set", db("bot").ref("cardSets/eve").set({ name: "eve", printed: 3 }));
await expect("ALLOWED", "bot picks the Card of the Week", db("bot").ref("cardOfWeek").set({ card: "c1", owner: "bob", ownerName: "Bob", wants: 1, at: 1, week: "2026-W50" }));
await expect("ALLOWED", "bot shares a rookie card", db("bot").ref("rookieShare/c1").set({ card: "c1", djid: "eve", name: "eve", date: 1 }));
await expect("ALLOWED", "anyone sees sets, the Card of the Week and shared rookie cards", Promise.all(["cardSets", "cardOfWeek", "rookieShare"].map((p) => outsider.ref(p).once("value"))));
await expect("DENIED", "people change sets", eve.ref("cardSets/eve/printed").set(99));
await expect("DENIED", "people pick the Card of the Week", eve.ref("cardOfWeek/card").set("c2"));
await expect("DENIED", "people share a rookie card themselves", eve.ref("rookieShare/c2").set({ card: "c2" }));
await expect("ALLOWED", "ask for your rookie card to be shared", eve.ref("users/eve/shareRookie").set(true));
await expect("DENIED", "ask in someone else's name", eve.ref("users/bob/shareRookie").set(true));
await expect("DENIED", "a share setting that isn't yes or no", eve.ref("users/eve/shareRookie").set("yes"));
// the bot's YOUTUBE MUSIC playlist sync (lib/ytmsync.js)
await expect("ALLOWED", "bot makes its YOUTUBE MUSIC playlist", db("bot").ref("playlists/bot/ytm").set({ name: "YOUTUBE MUSIC" }));
await expect("ALLOWED", "bot adds a track with its length and when it joined", db("bot").ref("playlists/bot/ytm/list/k1").set({ type: 1, cid: "fa5IWHDbftI",
  name: "Daft Punk - One More Time", url: "https://www.youtube.com/watch?v=fa5IWHDbftI", duration: 321, added: Date.now() }));
await expect("ALLOWED", "bot replaces a broken track in place", db("bot").ref("playlists/bot/ytm/list/k1").set({ type: 1, cid: "kpstudio001",
  name: "Radiohead - Karma Police", url: "https://www.youtube.com/watch?v=kpstudio001", duration: 262, added: 1, swappedFrom: { type: 1, cid: "fa5IWHDbftI", date: Date.now() } }));
await expect("ALLOWED", "bot saves how the sync went", db("bot").ref("ytmSync").set({ at: Date.now(), ok: true, summary: "2 broken tracks replaced." }));
await expect("DENIED", "sync state with extra fields", db("bot").ref("ytmSync/junk").set(1));
await expect("DENIED", "a sync summary that's too long", db("bot").ref("ytmSync/summary").set("x".repeat(1001)));
await expect("DENIED", "people read the sync state", eve.ref("ytmSync").once("value"));
await expect("DENIED", "people change the sync state", eve.ref("ytmSync/at").set(0));
await expect("ALLOWED", "rename a track (bot's tag fix)", db("bot").ref("queues/eve/old2/name").set("Fixed - Name"));
await expect("ALLOWED", "bot moves a played track to the bottom in one write",
  db("bot").ref("playlists/bot/big/list").update({ k000001: null, zzz: track("v1") }));
const reverse = (who, path) => db(who).ref(path).transaction((cur) => {
  if (!cur) return cur;
  const keys = Object.keys(cur).sort(), vals = keys.map((k) => cur[k]).reverse(), out = {};
  keys.forEach((k, i) => { out[k] = vals[i]; });
  return out;
}).then((r) => { if (!r.committed) throw new Error("not committed"); });
let t = Date.now();
await expect("ALLOWED", "reorder a 10,000-track queue with old-style tracks in it", reverse("eve", "queues/eve"));
console.log("         (" + (Date.now() - t) + " ms)");
t = Date.now();
await expect("ALLOWED", "reorder the bot's 12,000-track playlist", reverse("bot", "playlists/bot/big/list"));
console.log("         (" + (Date.now() - t) + " ms)");
await expect("ALLOWED", "reorder a 2,500-track playlist", reverse("eve", "playlists/eve/pl2/list"));
await expect("ALLOWED", "mod fixes a play's tags (Recent + global, one write)", db("mod1").ref().update({
  "songHistory/h1/artist": "Artist", "songHistory/h1/title": "Song - Live", "globalTracks/1abc/artist": "Artist", "globalTracks/1abc/title": "Song - Live"
}));
await expect("ALLOWED", "delete a playlist", eve.ref("playlists/eve/pl3").remove());

console.log("-- play history: abuse (DENIED)");
const logEntry = (by, extra) => Object.assign({ k: "1abc", a: "Artist", t: "Song", fa: "Artsit", ft: "Song", by, at: TS }, extra);
await expect("DENIED", "listener writes the play log", eve.ref("playLog").push({ k: "1abc", w: 1 }));
await expect("DENIED", "listener reads the play log", eve.ref("playLog").once("value"));
await expect("DENIED", "listener sets a play count", eve.ref("globalSongs/t1/plays").set(9999));
await expect("DENIED", "listener points a spelling at another track", eve.ref("globalSongKeys/abc").set("t2"));
await expect("DENIED", "mod sets a play count", db("mod1").ref("globalSongs/t1/plays").set(9999));
await expect("DENIED", "listener logs a tag fix", eve.ref("tagLog").push(logEntry("eve")));
await expect("DENIED", "mod logs a tag fix as someone else", db("mod1").ref("tagLog").push(logEntry("boss")));
await expect("DENIED", "mod backdates a tag fix", db("mod1").ref("tagLog").push(logEntry("mod1", { at: 1 })));
await expect("DENIED", "mod logs a 200 KB tag", db("mod1").ref("tagLog").push(logEntry("mod1", { a: big })));
await expect("DENIED", "mod logs a tag with extra fields", db("mod1").ref("tagLog").push(logEntry("mod1", { junk: 1 })));
await expect("DENIED", "mod reads the tag log", db("mod1").ref("tagLog").once("value"));
await expect("DENIED", "mod answers a tag question directly", db("mod1").ref("tagReview/q1/decision").set("merge"));
await expect("DENIED", "listener switches the history off", eve.ref("globalSongsMeta/ready").set(false));
await expect("DENIED", "mod reads the archived ADAM export", db("mod1").ref("historyArchive").once("value"));
await expect("DENIED", "mod changes a saved review answer", db("mod1").ref("historyDecisions/x").set({ a: "a", b: "b", decision: "merge" }));

console.log("-- play history: normal use (ALLOWED)");
await expect("ALLOWED", "anyone reads a track's history", eve.ref("globalSongs/t1").once("value"));
await expect("ALLOWED", "bot counts a play", db("bot").ref("globalSongs/t1").transaction((t) => Object.assign(t || {}, { plays: ((t && t.plays) || 0) + 1 })));
await expect("ALLOWED", "bot links an upload and a spelling", db("bot").ref().update({ "globalTracks/1abc/song": "t1", "globalSongKeys/abc": "t1", "globalWorkKeys/abc": "s1" }));
await expect("ALLOWED", "bot logs a play", db("bot").ref("playLog").push({ k: "1abc", a: "A", t: "T", w: Date.now(), dj: "eve", sk: false }));
await expect("ALLOWED", "bot logs a !fixtags fix", db("bot").ref("tagLog").push({ k: "1abc", a: "A", t: "T", by: "mod1", at: Date.now() }));
await expect("ALLOWED", "mod fixes tags from the site and logs it, one write", db("mod1").ref().update({
  "globalTracks/1abc/artist": "Artist", "globalTracks/1abc/title": "Song", ["tagLog/" + db("mod1").ref("tagLog").push().key]: logEntry("mod1")
}));
await expect("ALLOWED", "bot records a mod's answer to a tag question", db("bot").ref("tagReview/q1").update({ decision: "merge", by: "mod1", at: Date.now() }));
await expect("ALLOWED", "bot reads the open tag questions", db("bot").ref("tagReview").orderByChild("n").limitToFirst(5).once("value"));
await expect("ALLOWED", "the toolkit archives a file and saves review answers", db("bot").ref().update({
  "historyArchive/chunks/adam_csv/0": "H4sI", "historyArchive/files/adam_csv": { name: "adam.csv", chunks: 1, at: TS }, "historyDecisions/x": { a: "a", b: "b", decision: "merge" }
}));
await expect("ALLOWED", "publish switches the history on", db("bot").ref("globalSongsMeta").update({ ready: true, published_at: TS }));

console.log("-- push notifications");
const P256 = "B" + "A".repeat(86), AUTH = "c2VjcmV0c2VjcmV0c2VjcmV0", ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc:def";
const device = (extra) => Object.assign({ endpoint: ENDPOINT, p256dh: P256, auth: AUTH, key: P256, device: "Android", everyone: false, seen: TS }, extra);
await expect("ALLOWED", "save your phone (as the site does)", eve.ref("pushSubs/eve/dev_eve_1").set(device()));
await expect("ALLOWED", "save an iPhone (Apple's push service)", eve.ref("pushSubs/eve/dev_eve_2").set(device({ endpoint: "https://web.push.apple.com/QOabc", device: "iPhone" })));
await expect("ALLOWED", "turn @everyone on (and see it again)", eve.ref("pushSubs/eve/dev_eve_1").update({ everyone: true, seen: TS }));
await expect("ALLOWED", "read your own devices", eve.ref("pushSubs/eve").once("value"));
await expect("ALLOWED", "anyone signed in reads the public push key", eve.ref("pushKey").once("value"));
await expect("ALLOWED", "bot reads every device", db("bot").ref("pushSubs").once("value"));
await expect("ALLOWED", "bot removes a device that unsubscribed", db("bot").ref("pushSubs/eve/dev_eve_2").remove());
await expect("ALLOWED", "bot saves its keys and publishes the public one", db("bot").ref("pushVapid").set({ publicKey: P256, privateKey: "k".repeat(43) })
  .then(() => db("bot").ref("pushKey").set(P256)));
await expect("ALLOWED", "turn it off (remove your device)", eve.ref("pushSubs/eve/dev_eve_1").remove());
await expect("DENIED", "save a device for someone else", eve.ref("pushSubs/bob/dev_eve_1").set(device()));
await expect("DENIED", "read someone else's devices", eve.ref("pushSubs/bob").once("value"));
await expect("DENIED", "read every device", eve.ref("pushSubs").once("value"));
await expect("DENIED", "read the bot's private key", eve.ref("pushVapid").once("value"));
await expect("DENIED", "change the public push key", eve.ref("pushKey").set(P256));

console.log("-- visitors' reports (clientErrors, clientVitals, clientSlow: the site's js/telemetry.js)");
const anon = env.unauthenticatedContext().database();
const errRep = (x) => Object.assign({ m: "TypeError: x is undefined", f: "js/chat.js?v=0123456789", l: 1, c: 2048, st: "at a (https://example.com/js/chat.js?v=0123456789:1:2048)",
  p: "/#live", b: "Chrome 140 / Android", v: "0123456789", u: false, at: TS }, x);
const vitRep = (x) => Object.assign({ lcp: 1800, fcp: 900, ttfb: 200, inp: 120, cls: 0.02, view: "live", mob: true, b: "Safari 18 / iOS", v: "0123456789", u: true, at: TS }, x);
await expect("ALLOWED", "a visitor's browser reports an error", anon.ref("clientErrors").push(errRep()));
await expect("ALLOWED", "a member's browser reports how fast the visit felt", eve.ref("clientVitals").push(vitRep()));
await expect("ALLOWED", "a report with only what's known", anon.ref("clientVitals").push({ ttfb: 300, at: TS }));
const slowRep = (x) => Object.assign({ k: "inp", n: 824, e: "button.d-play in #dBrowse", t: "click", w: 500, r: 200, load: true, s: 3, f: "js/app-discover.js?v=0123456789", c: 2048, ms: 180,
  view: "discover", mob: false, b: "Chrome 140 / Windows", v: "0123456789", at: TS }, x);
await expect("ALLOWED", "a visitor's browser says what was slow", anon.ref("clientSlow").push(slowRep()));
await expect("DENIED", "a visitor reads what was slow", anon.ref("clientSlow").once("value"));
await expect("DENIED", "what was slow, of 200 KB", anon.ref("clientSlow").push(slowRep({ e: big })));
await expect("DENIED", "with an extra field", anon.ref("clientSlow").push(slowRep({ uid: "eve" })));
await expect("DENIED", "a visitor reads the reports", anon.ref("clientErrors").once("value"));
await expect("DENIED", "a member reads the reports", eve.ref("clientVitals").once("value"));
await expect("ALLOWED", "a supermod reads the reports", db("boss").ref("clientErrors").once("value"));
await expect("ALLOWED", "the bot reads the reports", db("bot").ref("clientVitals").once("value"));
await env.withSecurityRulesDisabled((ctx) => ctx.database().ref("clientErrors/kept").set({ m: "kept", at: 1 }));
await expect("DENIED", "someone changes a report", anon.ref("clientErrors/kept/m").set("changed"));
await expect("DENIED", "someone replaces a report", eve.ref("clientErrors/kept").set(errRep()));
await expect("DENIED", "someone deletes a report", eve.ref("clientErrors/kept").remove());
await expect("DENIED", "someone deletes every report", eve.ref("clientErrors").remove());
await expect("ALLOWED", "the bot prunes a report", db("bot").ref("clientErrors/kept").remove());
await expect("DENIED", "an error report of 200 KB", anon.ref("clientErrors").push(errRep({ m: big })));
await expect("DENIED", "a stack of 200 KB", anon.ref("clientErrors").push(errRep({ st: big })));
await expect("DENIED", "an extra field", anon.ref("clientErrors").push(errRep({ junk: "x" })));
await expect("DENIED", "an error report without its message", anon.ref("clientErrors").push(errRep({ m: null })));
await expect("DENIED", "a backdated report", anon.ref("clientErrors").push(errRep({ at: 1 })));
await expect("DENIED", "a vital that's text", anon.ref("clientVitals").push(vitRep({ lcp: "fast" })));
await expect("DENIED", "a vital out of range", anon.ref("clientVitals").push(vitRep({ cls: 1000 })));
await expect("DENIED", "a negative vital", anon.ref("clientVitals").push(vitRep({ inp: -1 })));
await expect("DENIED", "an extra field in a vitals report", anon.ref("clientVitals").push(vitRep({ uid: "eve" })));

console.log("-- played lately (playedRecently, lib/repeats.js)");
const lately = { w: 1, u: 2, n: "art song", dj: "dj1" };
await expect("ALLOWED", "bot saves a play", db("bot").ref("playedRecently/1abc").set(lately));
await expect("ALLOWED", "anyone, signed in or not, reads them", env.unauthenticatedContext().database().ref("playedRecently").once("value"));
await expect("DENIED", "someone else adds one", eve.ref("playedRecently/1xyz").set(lately));
await expect("DENIED", "someone else clears them", eve.ref("playedRecently").remove());

console.log("-- heartbeat (botSeen)");
await expect("ALLOWED", "bot writes its heartbeat (server time)", db("bot").ref("botSeen").set(TS));
await expect("ALLOWED", "anyone, signed in or not, reads it", env.unauthenticatedContext().database().ref("botSeen").once("value"));
await expect("DENIED", "someone else writes the heartbeat", eve.ref("botSeen").set(TS));
await expect("DENIED", "bot writes a made-up time", db("bot").ref("botSeen").set(Date.now() + 3600000));
await expect("DENIED", "bot writes text", db("bot").ref("botSeen").set("up"));
await expect("DENIED", "device on your own server (not a push service)", eve.ref("pushSubs/eve/dev_eve_3").set(device({ endpoint: "https://evil.example/push" })));
await expect("DENIED", "device on a look-alike host", eve.ref("pushSubs/eve/dev_eve_3").set(device({ endpoint: "https://fcm.googleapis.com.evil.example/x" })));
await expect("DENIED", "device on plain http", eve.ref("pushSubs/eve/dev_eve_3").set(device({ endpoint: "http://fcm.googleapis.com/fcm/send/x" })));
await expect("DENIED", "endpoint of 200 KB", eve.ref("pushSubs/eve/dev_eve_3").set(device({ endpoint: "https://fcm.googleapis.com/" + big })));
await expect("DENIED", "extra field of 200 KB", eve.ref("pushSubs/eve/dev_eve_3").set(device({ junk: big })));
await expect("DENIED", "bad p256dh key", eve.ref("pushSubs/eve/dev_eve_3").set(device({ p256dh: "nope" })));
await expect("DENIED", "backdated seen", eve.ref("pushSubs/eve/dev_eve_3").set(device({ seen: 1 })));
await expect("DENIED", "device id with odd characters", eve.ref("pushSubs/eve/has spaces!").set(device()));
await env.withSecurityRulesDisabled((ctx) => ctx.database().ref("banned/eve").set(true));
await expect("DENIED", "a banned user saves a device", eve.ref("pushSubs/eve/dev_eve_4").set(device()));
await env.withSecurityRulesDisabled((ctx) => ctx.database().ref("banned/eve").remove());

// Private notices from the bot (#231): shown as a toast, then removed by the site
const notice = (extra) => Object.assign({ txt: "You got the card!", time: TS, kind: "card", card: "c1" }, extra);
await expect("ALLOWED", "bot sends someone a notice", db("bot").ref("notices/eve/n1").set(notice()));
await expect("ALLOWED", "bot sends one that expires", db("bot").ref("notices/eve/n2").set(notice({ kind: "away", expires: 1, card: null })));
await expect("ALLOWED", "read your own notices", eve.ref("notices/eve").once("value"));
await expect("ALLOWED", "remove a notice once shown", eve.ref("notices/eve/n1").remove());
await expect("ALLOWED", "bot reads every notice (to prune old ones)", db("bot").ref("notices").once("value"));
await expect("DENIED", "read someone else's notices", eve.ref("notices/bob").once("value"));
await expect("DENIED", "read every notice", eve.ref("notices").once("value"));
await expect("DENIED", "send yourself a notice", eve.ref("notices/eve/n3").set(notice()));
await expect("DENIED", "send someone else a notice", eve.ref("notices/bob/n3").set(notice()));
await expect("DENIED", "change a notice", eve.ref("notices/eve/n2/txt").set("changed"));
await expect("DENIED", "bot notice of 200 KB", db("bot").ref("notices/eve/n4").set(notice({ txt: big })));
await expect("DENIED", "bot notice with an extra field", db("bot").ref("notices/eve/n4").set(notice({ junk: "x" })));

// Discover (#discover): visitors read the bot's public data; only the bot writes it
const visitor = env.unauthenticatedContext().database();
await expect("ALLOWED", "bot saves a chart", db("bot").ref("discover/charts/week/2026-W45").set({ at: 1, rows: [] }));
await expect("ALLOWED", "a visitor reads the charts", visitor.ref("discover/charts/week/2026-W45").once("value"));
await expect("ALLOWED", "a visitor reads the fires earned", visitor.ref("discover/fires").once("value"));
await expect("DENIED", "a member writes a chart", eve.ref("discover/charts/week/2026-W45").set({ rows: [] }));
await expect("DENIED", "a visitor writes the fires earned", visitor.ref("discover/fires").set({ djs: {} }));
await expect("ALLOWED", "bot keeps release dates", db("bot").ref("discoverCache/release/abc").set({ d: "2026-11-01", src: "yt" }));
await expect("DENIED", "a member reads the bot's Discover cache", eve.ref("discoverCache").once("value"));
await expect("DENIED", "a visitor reads the play log", visitor.ref("playLog").once("value"));
// the playing song's 🔥 count, for the site's live stage (it can't read the chat)
// every song's original release: anyone reads it, only the bot writes it (mods correct it: !release, or the site's song sheet)
await expect("ALLOWED", "bot saves a song's release", db("bot").ref("releaseInfo/t1").set({ y: 2007, l: "Modular Recordings", cat: "MODCD050", alb: "In Ghost Colours", cc: "AU" }));
await expect("ALLOWED", "a visitor reads a song's release", visitor.ref("releaseInfo/t1").once("value"));
await expect("DENIED", "a member writes a song's release", eve.ref("releaseInfo/t1/l").set("My Label"));
// mods and supermods correct it from the site (fix), within its fields
await expect("ALLOWED", "a mod corrects a song's release from the site", db("mod1").ref("releaseInfo/t1/fix").set({ y: 2008, l: "Modular", cat: "MODCD050", by: "mod1", at: 1 }));
await expect("ALLOWED", "a supermod corrects a song not looked up yet", db("boss").ref("releaseInfo/t9/fix").update({ alb: "In Ghost Colours", by: "boss", at: 2 }));
await expect("ALLOWED", "a mod clears a correction", db("mod1").ref("releaseInfo/t1/fix/cat").remove());
await expect("DENIED", "a member corrects one", eve.ref("releaseInfo/t1/fix").set({ y: 2008 }));
await expect("DENIED", "a mod writes the lookup's own fields", db("mod1").ref("releaseInfo/t1/l").set("Mine"));
await expect("DENIED", "a song's own country: the flag is its artist's now", db("mod1").ref("releaseInfo/t1/fix/cc").set("AU"));
// each artist's country, for every song of theirs: anyone reads it, the bot keeps it, mods correct it (fix)
await expect("ALLOWED", "bot keeps an artist's country", db("bot").ref("artistInfo/cut-copy").set({ a: "Cut Copy", cc: "AU", at: 1 }));
await expect("ALLOWED", "a visitor reads an artist's country", visitor.ref("artistInfo/cut-copy").once("value"));
await expect("DENIED", "a member writes an artist's country", eve.ref("artistInfo/cut-copy/cc").set("GB"));
await expect("DENIED", "a mod writes what was found", db("mod1").ref("artistInfo/cut-copy/cc").set("GB"));
await expect("ALLOWED", "a mod corrects an artist's country", db("mod1").ref("artistInfo/cut-copy/fix").set({ cc: "GB", by: "mod1", at: 1 }));
await expect("ALLOWED", "a supermod corrects an artist with no country yet", db("boss").ref("artistInfo/robyn/fix").set({ cc: "SE", by: "boss", at: 2 }));
await expect("ALLOWED", "a mod clears a correction", db("mod1").ref("artistInfo/cut-copy/fix").remove());
await expect("DENIED", "a member corrects one", eve.ref("artistInfo/cut-copy/fix").set({ cc: "GB", by: "eve", at: 1 }));
await expect("DENIED", "a country isn't two capital letters", db("mod1").ref("artistInfo/cut-copy/fix").set({ cc: "Australia", by: "mod1", at: 1 }));
await expect("DENIED", "a correction without a country", db("mod1").ref("artistInfo/cut-copy/fix").set({ by: "mod1", at: 1 }));
await expect("DENIED", "a field it doesn't have", db("mod1").ref("artistInfo/cut-copy/fix").set({ cc: "GB", genre: "Disco" }));
await expect("DENIED", "a year that isn't one", db("mod1").ref("releaseInfo/t1/fix/y").set(12));
await expect("DENIED", "a field it doesn't have", db("mod1").ref("releaseInfo/t1/fix/genre").set("Disco"));
await expect("DENIED", "a member reads the release lookups' cache", eve.ref("releaseCache").once("value"));
// the year-end countdown: the plan and the ranking are the bot's secret; what has played is public
await expect("ALLOWED", "bot saves the countdown's ranking", db("bot").ref("countdownRank").set({ at: 1, year: 2026, rows: [{ s: "s1", a: "A", t: "B" }] }));
await expect("DENIED", "a member reads the countdown's ranking", eve.ref("countdownRank").once("value"));
await expect("DENIED", "a visitor reads the countdown's ranking", visitor.ref("countdownRank").once("value"));
await expect("ALLOWED", "bot keeps each year's Last.fm listeners", db("bot").ref("countdownLfm/2026/s1").set({ n: 1200, how: "dec31", at: 1, a: "A", t: "B" }));
await expect("DENIED", "a member reads the year-end Last.fm listeners", eve.ref("countdownLfm").once("value"));
await expect("DENIED", "a member writes a year-end Last.fm listener count", eve.ref("countdownLfm/2026/s1").set({ n: 1 }));
await expect("ALLOWED", "bot saves the countdown's plan", db("bot").ref("countdownPlan/2026").set({ key: "2026", list: [{ rank: 1, s: "s1" }], pos: 0 }));
await expect("DENIED", "a member reads the countdown's plan", eve.ref("countdownPlan/2026").once("value"));
await expect("DENIED", "a member changes the countdown's plan", eve.ref("countdownPlan/2026/pos").set(99));
await expect("ALLOWED", "bot reveals a countdown song", db("bot").ref("countdown/years/2026/37").set({ rank: 37, a: "A", t: "B" }));
await expect("ALLOWED", "a visitor reads the countdown so far", visitor.ref("countdown").once("value"));
await expect("DENIED", "a member writes the countdown", eve.ref("countdown/info").set({ status: "done" }));
await expect("ALLOWED", "bot publishes the song's fires", db("bot").ref("songFires").set({ started: 1700000000000, count: 3 }));
await expect("ALLOWED", "a visitor reads the song's fires", visitor.ref("songFires").once("value"));
await expect("DENIED", "a member sets the song's fires", eve.ref("songFires").set({ started: 1700000000000, count: 99 }));
await expect("DENIED", "a visitor sets the song's fires", visitor.ref("songFires/count").set(99));
await expect("DENIED", "bot fires with an extra field", db("bot").ref("songFires").set({ started: 1, count: 1, junk: "x" }));
await expect("DENIED", "bot fires that aren't a number", db("bot").ref("songFires").set({ started: 1, count: "lots" }));
await expect("ALLOWED", "bot clears the song's fires", db("bot").ref("songFires").set(null));
// grab counts (lib/grabs.js): the bot reads grabs/ and sums each DJ's; only that DJ reads theirs
await expect("ALLOWED", "the bot reads everyone's grabs", db("bot").ref("grabs").once("value"));
await expect("DENIED", "a member reads everyone's grabs", eve.ref("grabs").once("value"));
await expect("ALLOWED", "the bot writes a DJ's grab count", db("bot").ref("grabCount/eve").set({ n: 3, t: 2, last: "1_abc", lastAt: 1700000000000 }));
await expect("ALLOWED", "a DJ reads their own grab count", eve.ref("grabCount/eve").once("value"));
await expect("DENIED", "a member reads someone else's grab count", eve.ref("grabCount/bob").once("value"));
await expect("DENIED", "a member writes their own grab count", eve.ref("grabCount/eve/n").set(999));
await expect("DENIED", "bot grab count with an extra field", db("bot").ref("grabCount/eve/who").set("bob"));
await expect("ALLOWED", "the bot clears a grab count", db("bot").ref("grabCount/eve").set(null));

// Your listening (the site's js/listen-log.js): private to each member
const heard = (extra) => Object.assign({ k: "1abcDEF_123", a: "Cut Copy", t: "Lights & Music", w: 1765000000000, h: 212, d: 240, src: "live", dj: "bob" }, extra);
const weekSum = { n: 3, s: 600, d: { 0: 2, 3: 1 }, h: { 9: 1, 23: 2 } };
await expect("ALLOWED", "a member keeps a song they heard", eve.ref("listens/eve/2026-12-10/p1").set(heard()));
await expect("ALLOWED", "a member keeps a song heard in Discover", eve.ref("listens/eve/2026-12-10/p2").set(heard({ src: "discover", dj: null })));
await expect("ALLOWED", "a member updates how long they heard it", eve.ref("listens/eve/2026-12-10/p1/h").set(240));
await expect("ALLOWED", "a member reads their listening", eve.ref("listens/eve/2026-12-10").once("value"));
await expect("ALLOWED", "a member keeps their week's sums", eve.ref("listenWeeks/eve/2026-W50").set(weekSum));
await expect("ALLOWED", "a member reads their weeks", eve.ref("listenWeeks/eve").once("value"));
await expect("ALLOWED", "a member switches their listening off", eve.ref("listens/eve/off").set(true));
await expect("DENIED", "listening switched off with a word", eve.ref("listens/eve/off").set("yes"));
await expect("ALLOWED", "a member clears their listening but keeps it off", eve.ref("listens/eve").set({ off: true }));
await expect("ALLOWED", "a member clears their listening", eve.ref("listens/eve").set(null));
await expect("ALLOWED", "a member clears their weeks", eve.ref("listenWeeks/eve").set(null));
await expect("DENIED", "a member reads someone else's listening", eve.ref("listens/bob").once("value"));
await expect("DENIED", "a member reads someone else's weeks", eve.ref("listenWeeks/bob").once("value"));
await expect("DENIED", "a member writes someone else's listening", eve.ref("listens/bob/2026-12-10/p1").set(heard()));
await expect("DENIED", "a visitor keeps listening", anon.ref("listens/eve/2026-12-10/p3").set(heard()));
await expect("DENIED", "listening with an extra field", eve.ref("listens/eve/2026-12-10/p4").set(heard({ junk: 1 })));
await expect("DENIED", "listening on a day that isn't one", eve.ref("listens/eve/yesterday/p5").set(heard()));
await expect("DENIED", "listening with a 200 KB title", eve.ref("listens/eve/2026-12-10/p6").set(heard({ t: big })));
await expect("DENIED", "listening that isn't an upload", eve.ref("listens/eve/2026-12-10/p7").set(heard({ k: "9../x" })));
await expect("DENIED", "listening from the future", eve.ref("listens/eve/2026-12-10/p8").set(heard({ w: Date.now() + 86400000 })));
await expect("DENIED", "a day heard twice over", eve.ref("listens/eve/2026-12-10/p9").set(heard({ h: 100000 })));
await expect("DENIED", "a week's sums with an eighth day", eve.ref("listenWeeks/eve/2026-W50").set(Object.assign({}, weekSum, { d: { 7: 1 } })));
await expect("DENIED", "a week's sums with an extra field", eve.ref("listenWeeks/eve/2026-W50").set(Object.assign({}, weekSum, { x: 1 })));
await expect("ALLOWED", "the bot publishes the week in numbers", db("bot").ref("discover/stats/2026-W50").set({ id: "2026-W50", plays: 3 }));
await expect("ALLOWED", "a visitor reads the week in numbers", anon.ref("discover/stats/2026-W50").once("value"));
await expect("ALLOWED", "a visitor reads which weeks have numbers", anon.ref("discover/statsIds").once("value"));
await expect("DENIED", "a member writes the week in numbers", eve.ref("discover/stats/2026-W50").set({ plays: 9999 }));
const stageNow = { online: 3, deck: [{ id: "dj1", n: "dj1", av: "robohash:set2" }, { id: "dj2", n: "dj2", bm: "2.5.7.12.3.30.4.40.10.1.20.18.21.8.40.9.1.33.20" }], colors: { color: "#123456", txt: "#fff" }, style: "bouletmaton",
  theme: "Italo Night", bpm: { started: 1700000000000, bpm: 120 }, tag: { cid: "abc", adamData: { track_name: "Song", artist: "Artist", playcount: 4 } },
  fires: { started: 1700000000000, count: 2 } };
await expect("ALLOWED", "bot publishes the stage summary", db("bot").ref("stage").set(stageNow));
await expect("ALLOWED", "a visitor reads the stage summary", visitor.ref("stage").once("value"));
await expect("DENIED", "a member writes the stage summary", eve.ref("stage/online").set(99));
await expect("DENIED", "a visitor writes the stage summary", visitor.ref("stage/theme").set("hacked"));
await expect("DENIED", "bot stage summary with an extra field", db("bot").ref("stage/junk").set("x"));
await expect("DENIED", "bot stage seat with an extra field", db("bot").ref("stage/deck/0/email").set("a@b.c"));
await expect("DENIED", "bot stage seat with no name", db("bot").ref("stage/deck/0").set({ id: "dj1" }));
await expect("DENIED", "bot stage seat with a Bouletmaton that isn't one", db("bot").ref("stage/deck/0/bm").set("https://example.com/x.png"));
await expect("DENIED", "bot stage with an avatar style the room doesn't offer", db("bot").ref("stage/style").set("dicebear:bottts"));
await expect("ALLOWED", "a visitor reads the history's songs by plays", visitor.ref("globalSongs").orderByChild("plays").limitToLast(5).once("value"));
await expect("ALLOWED", "turn off your name on public pages", eve.ref("users/eve/publicName").set(false));
await expect("ALLOWED", "turn it back on", eve.ref("users/eve/publicName").set(true));
await expect("DENIED", "publicName that isn't true or false", eve.ref("users/eve/publicName").set("no"));
await expect("DENIED", "turn off someone else's name", eve.ref("users/bob/publicName").set(false));
await expect("ALLOWED", "a supermod sets everyone's avatar style", db("boss").ref("roomSettings/avatarStyle").set("robohash:set4"));
await expect("ALLOWED", "a supermod sets a DiceBear style", db("boss").ref("roomSettings/avatarStyle").set("dicebear:pixel-art"));
await expect("ALLOWED", "a supermod sets DiceBear Notionists", db("boss").ref("roomSettings/avatarStyle").set("dicebear:notionists"));
await expect("ALLOWED", "a supermod sets Robohash monsters", db("boss").ref("roomSettings/avatarStyle").set("robohash:set2"));
await expect("ALLOWED", "a supermod sets Robohash robots", db("boss").ref("roomSettings/avatarStyle").set("robohash:set1"));
await expect("ALLOWED", "a supermod sets Bouletmaton", db("boss").ref("roomSettings/avatarStyle").set("bouletmaton"));
await expect("DENIED", "a style the room no longer offers (robot heads)", db("boss").ref("roomSettings/avatarStyle").set("robohash:set3"));
await expect("DENIED", "a style the room no longer offers (DiceBear Bottts)", db("boss").ref("roomSettings/avatarStyle").set("dicebear:bottts"));
await expect("ALLOWED", "a supermod goes back to the room's default", db("boss").ref("roomSettings/avatarStyle").set(null));
await expect("ALLOWED", "a visitor reads the room's settings", visitor.ref("roomSettings").once("value"));
await expect("DENIED", "a mod sets everyone's avatar style", db("mod1").ref("roomSettings/avatarStyle").set("robohash:set2"));
await expect("DENIED", "a member sets everyone's avatar style", eve.ref("roomSettings/avatarStyle").set("robohash:set2"));
await expect("DENIED", "an avatar style that isn't one of the sets", db("boss").ref("roomSettings/avatarStyle").set("https://example.com/x.png"));
await expect("DENIED", "a supermod writes another room setting", db("boss").ref("roomSettings/other").set(true));
await expect("ALLOWED", "save the page you found the room through", eve.ref("users/eve/foundVia").set("genre/nu-disco"));
await expect("DENIED", "change it later", eve.ref("users/eve/foundVia").set("charts/2026-W45"));
await expect("DENIED", "set someone else's", eve.ref("users/bob/foundVia").set("x"));
await expect("DENIED", "a foundVia of 200 KB", bob().ref("users/bob/foundVia").set(big));

console.log("-- playlist formats");
await expect("ALLOWED", "set a playlist to SoundCloud", eve.ref("playlistPrefs/eve/format/-Nabc123").set("sc"));
await expect("ALLOWED", "set the built-in list to YouTube videos", eve.ref("playlistPrefs/eve/format/0").set("video"));
await expect("ALLOWED", "set one to YouTube Music", eve.ref("playlistPrefs/eve/format/-Nabc124").set("ytm"));
await expect("ALLOWED", "clear one", eve.ref("playlistPrefs/eve/format/-Nabc124").remove());
await expect("DENIED", "a format that isn't one of the three", eve.ref("playlistPrefs/eve/format/-Nabc123").set("spotify"));
await expect("DENIED", "a format of 200 KB", eve.ref("playlistPrefs/eve/format/-Nabc123").set(big));
await expect("DENIED", "set someone else's", eve.ref("playlistPrefs/bob/format/0").set("sc"));
await expect("ALLOWED", "the bot reads someone's formats", db("bot").ref("playlistPrefs/eve/format").once("value"));
await expect("DENIED", "the bot reads the rest of their preferences", db("bot").ref("playlistPrefs/eve").once("value"));
await expect("DENIED", "someone else reads them", bob().ref("playlistPrefs/eve/format").once("value"));
await expect("ALLOWED", "you read your own", eve.ref("playlistPrefs/eve").once("value"));

console.log("-- importing a list of songs (importJobs)");
const importJob = (extra) => Object.assign({ items: [{ a: "Khruangbin", t: "Maria Tambien", d: 245 }, { a: "", t: "Just a title" }], format: "ytm", status: "new", at: TS }, extra);
await expect("ALLOWED", "ask the bot to find a list of songs", eve.ref("importJobs/eve/-Nimp001").set(importJob()));
await expect("ALLOWED", "read your own", eve.ref("importJobs/eve/-Nimp001").once("value"));
await expect("DENIED", "someone else reads it", bob().ref("importJobs/eve/-Nimp001").once("value"));
await expect("DENIED", "ask in someone else's name", eve.ref("importJobs/bob/-Nimp002").set(importJob()));
await expect("DENIED", "write the bot's answers yourself", eve.ref("importJobs/eve/-Nimp003").set(importJob({ results: { 0: { s: "room" } } })));
await expect("DENIED", "start one as done", eve.ref("importJobs/eve/-Nimp004").set(importJob({ status: "done" })));
await expect("DENIED", "change one after asking", eve.ref("importJobs/eve/-Nimp001/format").set("sc"));
await expect("DENIED", "a song name of 200 KB", eve.ref("importJobs/eve/-Nimp005").set(importJob({ items: [{ a: big, t: "x" }] })));
await expect("DENIED", "a song with no title", eve.ref("importJobs/eve/-Nimp006").set(importJob({ items: [{ a: "A", t: "" }] })));
await expect("DENIED", "more than a thousand songs", eve.ref("importJobs/eve/-Nimp007").set(importJob({ items: { 1000: { a: "A", t: "B" } } })));
await expect("DENIED", "a format that isn't one of the three", eve.ref("importJobs/eve/-Nimp008").set(importJob({ format: "spotify" })));
await expect("DENIED", "an extra field", eve.ref("importJobs/eve/-Nimp009").set(importJob({ junk: big })));
await expect("ALLOWED", "the bot reads every job", db("bot").ref("importJobs").once("value"));
await expect("ALLOWED", "the bot answers", db("bot").ref("importJobs/eve/-Nimp001").update({ status: "working", n: 1, "results/0": { s: "room", picks: [{ type: 1, cid: "khaudio0001" }] } }));
await expect("ALLOWED", "the bot finishes", db("bot").ref("importJobs/eve/-Nimp001").update({ status: "done", n: 2 }));
await expect("DENIED", "a status the bot doesn't use", db("bot").ref("importJobs/eve/-Nimp001/status").set("whatever"));
await expect("ALLOWED", "you delete yours when you're done with it", eve.ref("importJobs/eve/-Nimp001").remove());
await expect("ALLOWED", "the bot clears an old one", db("bot").ref("importJobs/eve/-Nimp010").set(null));
console.log("-- importing a Spotify playlist (importJobs with spotify)");
const spotifyJob = (extra) => Object.assign({ spotify: "6rqhFgbbKwnb9MLmUQDhG6", format: "ytm", status: "new", at: TS }, extra);
await expect("ALLOWED", "ask the bot to read a Spotify playlist (no songs yet)", eve.ref("importJobs/eve/-Nspo001").set(spotifyJob()));
await expect("DENIED", "a job with neither songs nor a playlist", eve.ref("importJobs/eve/-Nspo002").set(spotifyJob({ spotify: null })));
await expect("DENIED", "a playlist id that isn't one", eve.ref("importJobs/eve/-Nspo003").set(spotifyJob({ spotify: "../../users/bob" })));
await expect("DENIED", "write the playlist's name yourself", eve.ref("importJobs/eve/-Nspo004").set(spotifyJob({ name: "Mine" })));
await expect("ALLOWED", "ask the bot to read a Spotify song or album (a dropped link)", eve.ref("importJobs/eve/-Nspo005").set(spotifyJob({ spotifyKind: "track" })));
await expect("DENIED", "a kind of Spotify link it doesn't read", eve.ref("importJobs/eve/-Nspo006").set(spotifyJob({ spotifyKind: "artist" })));
await expect("DENIED", "a kind with no Spotify id", eve.ref("importJobs/eve/-Nspo007").set(spotifyJob({ spotify: null, spotifyKind: "track", items: [{ a: "A", t: "B" }] })));
await expect("ALLOWED", "the bot writes the playlist's songs, name and owner", db("bot").ref("importJobs/eve/-Nspo001").update({ status: "working", n: 0,
  items: [{ a: "Khruangbin", t: "Maria Tambien", d: 245 }], name: "Night Drive", by: "Chris", skipped: 1 }));
await expect("DENIED", "a playlist name of 200 KB", db("bot").ref("importJobs/eve/-Nspo001/name").set(big));
await expect("ALLOWED", "the bot says why it can't", db("bot").ref("importJobs/eve/-Nspo001").update({ status: "failed", note: "Spotify won't share that playlist." }));
await expect("ALLOWED", "the bot says the site can offer Spotify", db("bot").ref("discover/caps/spotify").set(true));
await expect("DENIED", "someone else says so", eve.ref("discover/caps/spotify").set(true));
await expect("ALLOWED", "a visitor reads it", visitor.ref("discover/caps/spotify").once("value"));

// What it costs: the database bills every byte it sends, and the library's
// big collections (globalTracks, globalSongs, Discover's library: tens of MB)
// were one request away for anyone. Each record, and each query the site
// makes, stays public; a whole collection is the bot's alone.
console.log("-- reading: one record or the site's queries, never a whole collection");
await env.withSecurityRulesDisabled((ctx) => ctx.database().ref().update({
  "globalTracks/1abc": { artist: "A", title: "T", song: "s1" }, "globalSongs/s1": { plays: 3 }, "globalWorks/w1": { versions: 1 },
  "globalTrackRaws/1abc": { a: "A" }, "globalArtists/a1": { name: "A" },
  "releaseInfo/s1": { y: 2007 }, "artistInfo/abba": { cc: "SE" }, "globalSongKeys/k1": "s1", "globalWorkKeys/k1": "w1",
  "bpm/1_abc": { bpm: 120 }, "bpm/1_def": { bpm: 90 },
  "users/dj1": { username: "dj1", status: true },
  "discover/new": { tracks: [] }, "discover/lib/djs": { chris: { name: "Chris" } }, "discover/lib/artist/abba": { name: "ABBA" },
  "discover/lib/songs/0": [["A", "T", 1, "abc", 3]], "discover/lib/onThisDay/12-02": [], "discover/play/1_abc": { cid: "abc" },
  "discover/themes/index": { n1: { theme: "x" } }
}));
const guest = env.unauthenticatedContext().database();
const reads = [
  ["ALLOWED", "a track", (d) => d.ref("globalTracks/1abc").once("value")],
  ["ALLOWED", "a song", (d) => d.ref("globalSongs/s1").once("value")],
  ["ALLOWED", "a song's plays", (d) => d.ref("globalSongs/s1/plays").once("value")],
  ["ALLOWED", "a work", (d) => d.ref("globalWorks/w1").once("value")],
  ["DENIED", "all of globalTracks", (d) => d.ref("globalTracks").once("value")],
  ["DENIED", "all of globalSongs", (d) => d.ref("globalSongs").once("value")],
  ["DENIED", "all of globalWorks", (d) => d.ref("globalWorks").once("value")],
  ["DENIED", "all of globalTrackRaws", (d) => d.ref("globalTrackRaws").once("value")],
  ["DENIED", "all of globalArtists", (d) => d.ref("globalArtists").once("value")],
  ["ALLOWED", "a song's release", (d) => d.ref("releaseInfo/s1").once("value")],
  ["DENIED", "every song's release", (d) => d.ref("releaseInfo").once("value")],
  ["DENIED", "a stretch of them", (d) => d.ref("releaseInfo").orderByKey().startAt("u").endAt("u\uf8ff").once("value")],
  ["ALLOWED", "an artist's country", (d) => d.ref("artistInfo/abba").once("value")],
  ["DENIED", "every artist's country", (d) => d.ref("artistInfo").once("value")],
  ["DENIED", "all of globalSongKeys", (d) => d.ref("globalSongKeys").once("value")],
  ["ALLOWED", "the most played songs", (d) => d.ref("globalSongs").orderByChild("plays").limitToLast(40).once("value")],
  ["DENIED", "every song, by plays", (d) => d.ref("globalSongs").orderByChild("plays").once("value")],
  ["DENIED", "thousands of songs, by plays", (d) => d.ref("globalSongs").orderByChild("plays").limitToLast(5000).once("value")],
  ["ALLOWED", "a name claim", (d) => d.ref("nameClaim/bob").once("value")],
  ["DENIED", "every name claim", (d) => d.ref("nameClaim").once("value")],
  ["ALLOWED", "a song's tempo", (d) => d.ref("bpm/1_abc").once("value")],
  ["ALLOWED", "songs near a tempo (Discover)", (d) => d.ref("bpm").orderByChild("bpm").startAt(117.5).endAt(122.49).once("value")],
  ["DENIED", "every tempo", (d) => d.ref("bpm").once("value")],
  ["DENIED", "every tempo, as one wide range", (d) => d.ref("bpm").orderByChild("bpm").startAt(0).endAt(400).once("value")],
  ["ALLOWED", "a card", (d) => d.ref("cards/c1").once("value")],
  ["ALLOWED", "someone's cards", (d) => d.ref("cards").orderByChild("owner").equalTo("eve").once("value")],
  ["ALLOWED", "someone's latest cards", (d) => d.ref("cards").orderByChild("owner").equalTo("eve").limitToLast(12).once("value")],
  ["ALLOWED", "the latest cards", (d) => d.ref("cards").limitToLast(12).once("value")],
  ["DENIED", "every card", (d) => d.ref("cards").once("value")],
  ["DENIED", "a thousand cards", (d) => d.ref("cards").limitToLast(1000).once("value")],
  ["ALLOWED", "who's here", (d) => d.ref("users").orderByChild("status").equalTo(true).once("value")],
  ["ALLOWED", "a name's owner", (d) => d.ref("users").orderByChild("username").equalTo("Bob").once("value")],
  ["ALLOWED", "a profile", (d) => d.ref("users/bob").once("value")],
  ["ALLOWED", "a profile's name", (d) => d.ref("users/bob/username").once("value")],
  ["DENIED", "every member", (d) => d.ref("users").once("value")],
  ["DENIED", "everyone who left", (d) => d.ref("users").orderByChild("status").equalTo(false).once("value")],
  ["ALLOWED", "new releases", (d) => d.ref("discover/new").once("value")],
  ["ALLOWED", "the DJs' list", (d) => d.ref("discover/lib/djs").once("value")],
  ["ALLOWED", "an artist's page", (d) => d.ref("discover/lib/artist/abba").once("value")],
  ["ALLOWED", "a song index chunk", (d) => d.ref("discover/lib/songs/0").once("value")],
  ["ALLOWED", "on this day", (d) => d.ref("discover/lib/onThisDay/12-02").once("value")],
  ["ALLOWED", "a Discover play", (d) => d.ref("discover/play/1_abc").once("value")],
  ["ALLOWED", "theme nights", (d) => d.ref("discover/themes/index").once("value")],
  ["DENIED", "all of Discover", (d) => d.ref("discover").once("value")],
  ["DENIED", "the whole library", (d) => d.ref("discover/lib").once("value")],
  ["DENIED", "every artist page", (d) => d.ref("discover/lib/artist").once("value")],
  ["DENIED", "the whole song index", (d) => d.ref("discover/lib/songs").once("value")],
  ["DENIED", "every Discover play", (d) => d.ref("discover/play").once("value")]
];
for (const [want, label, read] of reads) {
  await expect(want, "visitor: " + label, read(guest));
  await expect(want, "member: " + label, read(eve));
}
for (const path of ["globalTracks", "globalSongs", "globalWorks", "globalArtists", "releaseInfo", "artistInfo", "nameClaim", "bpm", "cards", "users", "discover", "discover/lib/artist", "discover/play"]) {
  await expect("ALLOWED", "bot: all of " + path, db("bot").ref(path).once("value"));
}

// ── Moderation: mute, slow mode, the new-account wait, links, the mod log ──
const NOW = Date.now();
await env.withSecurityRulesDisabled((ctx) => ctx.database().ref().update({
  "users/nora": { username: "nora", joined: NOW }, "users/olda": { username: "olda", joined: NOW - 86400000 },
  "users/mute1": { username: "mute1", joined: NOW - 86400000 }, "users/res": { username: "res" }
}));
const chatAs = (who, id, data) => atomicChat(who, id, "f" + id, data);
console.log("-- moderation: mute");
await expect("DENIED", "member mutes someone", eve.ref("muted/mute1").set({ until: NOW + 600000, by: "eve", at: TS }));
await expect("DENIED", "mod mutes a supermod", db("mod1").ref("muted/boss").set({ until: NOW + 600000, by: "mod1", at: TS }));
await expect("DENIED", "mod mutes in someone else's name", db("mod1").ref("muted/mute1").set({ until: NOW + 600000, by: "boss", at: TS }));
await expect("DENIED", "mute for more than a week", db("mod1").ref("muted/mute1").set({ until: NOW + 8 * 86400000, by: "mod1", at: TS }));
await expect("DENIED", "mute with an extra field", db("mod1").ref("muted/mute1").set({ until: NOW + 600000, by: "mod1", at: TS, junk: 1 }));
await expect("ALLOWED", "a message before the mute", chatAs("mute1", "m0"));
await expect("ALLOWED", "mod mutes a member for 10 minutes", db("mod1").ref("muted/mute1").set({ until: NOW + 600000, by: "mod1", at: TS }));
await expect("ALLOWED", "the muted member reads their own mute", db("mute1").ref("muted/mute1").once("value"));
await expect("DENIED", "a member reads someone's mute", eve.ref("muted/mute1").once("value"));
await expect("DENIED", "a member reads every mute", eve.ref("muted").once("value"));
await expect("ALLOWED", "a mod reads every mute", db("mod1").ref("muted").once("value"));
await expect("DENIED", "muted: chat", chatAs("mute1", "m1"));
await expect("DENIED", "muted: edit", editChat("mute1", "m0", "fm0", "edited while muted"));
await expect("DENIED", "muted: react", db("mute1").ref("chatData/bobmsg/reactions/fire/mute1").set(true));
await expect("DENIED", "muted: typing", db("mute1").ref("typing/mute1").set({ name: "mute1", at: TS }));
await expect("DENIED", "muted: unmute yourself", db("mute1").ref("muted/mute1").remove());
await expect("ALLOWED", "muted: a bot command (hidden from chat)", chatAs("mute1", "m2", { txt: "!removeme", botCmd: true }));
await expect("DENIED", "a bot command that isn't one", chatAs("mute1", "m3", { txt: "hello everyone", botCmd: true }));
await expect("ALLOWED", "mod unmutes (until now)", db("mod1").ref("muted/mute1").set({ until: TS, by: "mod1", at: TS }));
await expect("ALLOWED", "unmuted: chat again", chatAs("mute1", "m4"));
await expect("ALLOWED", "the bot clears an old mute", db("bot").ref("muted/mute1").remove());

console.log("-- moderation: room settings");
await expect("DENIED", "member turns on slow mode", eve.ref("roomSettings/slowSeconds").set(30));
await expect("DENIED", "slow mode of an hour", db("mod1").ref("roomSettings/slowSeconds").set(3600));
await expect("DENIED", "mod locks the decks without the bot", db("mod1").ref("roomSettings/decksLocked").set(true));
await expect("DENIED", "mod sets the song length cap without the bot", db("mod1").ref("roomSettings/maxSongMinutes").set(10));
await expect("ALLOWED", "bot locks the decks and caps song length", db("bot").ref("roomSettings").update({ decksLocked: true, maxSongMinutes: 10 }));
await expect("ALLOWED", "mod sets slow mode, the new-account wait and links from mods only",
  db("mod1").ref("roomSettings").update({ slowSeconds: 30, newAccountMinutes: 10, linksModsOnly: true }));

console.log("-- moderation: slow mode");
const slowChat = (who, id, data) => db(who).ref().update({
  ["chatData/" + id]: Object.assign({ id: who, name: who, txt: "hello", time: TS, feedID: "f" + id }, data),
  ["chatFeed/f" + id]: { chatID: id }, ["lastChat/" + who]: TS
});
await expect("DENIED", "slow mode: a message without saying when", chatAs("olda", "s1"));
await expect("ALLOWED", "slow mode: first message", slowChat("olda", "s2"));
await expect("DENIED", "slow mode: another one straight away", slowChat("olda", "s3"));
await expect("DENIED", "slow mode: clear your own clock", db("olda").ref("lastChat/olda").remove());
await expect("DENIED", "slow mode: someone else's clock", eve.ref("lastChat/olda").set(TS));
await expect("ALLOWED", "slow mode: a bot command straight away", chatAs("olda", "s4", { txt: "!bus", botCmd: true }));
await expect("ALLOWED", "slow mode: mods aren't slowed", chatAs("mod1", "s5"));
await expect("ALLOWED", "slow mode: the bot isn't slowed", chatAs("bot", "s6"));
await env.withSecurityRulesDisabled((ctx) => ctx.database().ref("lastChat/olda").set(NOW - 31000));
await expect("ALLOWED", "slow mode: after the wait", slowChat("olda", "s7"));
await env.withSecurityRulesDisabled((ctx) => ctx.database().ref("roomSettings/slowSeconds").set(0));

console.log("-- moderation: new accounts and links");
await expect("DENIED", "new account: chat", chatAs("nora", "n1"));
await expect("DENIED", "account with no join date: chat", chatAs("res", "n2"));
await expect("ALLOWED", "new account: a bot command", chatAs("nora", "n3", { txt: "!addme", botCmd: true }));
await expect("DENIED", "new account: backdate the join date", db("nora").ref("users/nora/joined").set(1));
await expect("ALLOWED", "older account: chat", chatAs("olda", "n4"));
for (const [i, txt] of ["see https://example.com", "www.example.com", "go to spam.ru now", "example.com"].entries()) {
  await expect("DENIED", "links from mods only: " + txt, chatAs("olda", "l" + i, { txt }));
}
await expect("ALLOWED", "links from mods only: words with dots", chatAs("olda", "l5", { txt: "ok... node.js and v1.2 are fine" }));
await expect("ALLOWED", "links from mods only: a GIF from the picker", chatAs("olda", "l6", { txt: "https://static.klipy.com/ii/abc/14/af/3c2Tqd1S.gif" }));
await expect("DENIED", "links from mods only: a GIF with words after it", chatAs("olda", "l7", { txt: "https://static.klipy.com/a.gif https://evil.example" }));
await expect("ALLOWED", "links from mods only: a mod's link", chatAs("mod1", "l8", { txt: "https://example.com" }));
await env.withSecurityRulesDisabled((ctx) => ctx.database().ref("roomSettings").update({ newAccountMinutes: 0, linksModsOnly: false }));
await expect("ALLOWED", "settings off: new account chats, with a link", chatAs("nora", "n5", { txt: "https://example.com" }));

console.log("-- moderation: words, residents and the mod log");
await expect("DENIED", "member reads the word filter", eve.ref("modSettings/words").once("value"));
await expect("DENIED", "member sets the word filter", eve.ref("modSettings/words").set("x"));
await expect("ALLOWED", "mod sets the word filter", db("mod1").ref("modSettings/words").set("badword\nworse*"));
await expect("ALLOWED", "bot reads the word filter", db("bot").ref("modSettings/words").once("value"));
await expect("DENIED", "member makes themselves a resident DJ", eve.ref("users/eve/resident").set(true));
await expect("ALLOWED", "mod makes someone a resident DJ", db("mod1").ref("users/res/resident").set(true));
await expect("ALLOWED", "the bot hides a message", db("bot").ref("chatFeed/f1/hidden").set(true));
const modLogEntry = (by, extra) => Object.assign({ act: "mute", by, at: TS, who: "mute1", name: "mute1", detail: "10 minutes" }, extra);
await expect("DENIED", "member writes the mod log", eve.ref("modLog/e1").set(modLogEntry("eve")));
await expect("DENIED", "member reads the mod log", eve.ref("modLog").once("value"));
await expect("DENIED", "mod logs in someone else's name", db("mod1").ref("modLog/e2").set(modLogEntry("boss")));
await expect("DENIED", "mod backdates the log", db("mod1").ref("modLog/e3").set(modLogEntry("mod1", { at: 1 })));
await expect("ALLOWED", "mod logs a mute", db("mod1").ref("modLog/e4").set(modLogEntry("mod1")));
await expect("DENIED", "mod rewrites the log", db("mod1").ref("modLog/e4/detail").set("nothing happened"));
await expect("DENIED", "mod deletes from the log", db("mod1").ref("modLog/e4").remove());
await expect("ALLOWED", "mod reads the log", db("mod1").ref("modLog").orderByChild("at").limitToLast(50).once("value"));
await expect("ALLOWED", "bot logs a mod's command and prunes the log", db("bot").ref("modLog/e5").set(modLogEntry("mod1", { act: "lock", at: NOW - 1000 })).then(() => db("bot").ref("modLog/e5").remove()));

console.log("-- shared playlists");
await env.withSecurityRulesDisabled((ctx) => ctx.database().ref().update({
  "playlists/eve/-Pl1": { name: "Mine", list: { t1: { type: 1, cid: "abc", name: "A - B" } } },
  "playlists/eve/-Pl2": { name: "Private", list: { t1: { type: 1, cid: "abc", name: "A - B" } } },
  "queues/eve/t1": { type: 1, cid: "abc", name: "A - B" }
}));
await expect("DENIED", "visitor: a playlist that isn't shared", guest.ref("playlists/eve/-Pl1").once("value"));
await expect("DENIED", "share someone else's playlist", bob().ref("sharedLists/eve/-Pl1").set(TS));
await expect("DENIED", "a share that isn't a time", eve.ref("sharedLists/eve/-Pl1").set("yes"));
await expect("ALLOWED", "share my playlist and my Default list", eve.ref("sharedLists/eve").update({ "-Pl1": TS, "0": TS }));
await expect("ALLOWED", "visitor: a shared playlist", guest.ref("playlists/eve/-Pl1").once("value"));
await expect("ALLOWED", "member: a shared Default list", bob().ref("queues/eve").once("value"));
await expect("ALLOWED", "visitor: a shared Default list", guest.ref("queues/eve").once("value"));
await expect("DENIED", "visitor: a Default list that isn't shared", guest.ref("queues/bob").once("value"));
await expect("DENIED", "visitor: a playlist of the same person that isn't shared", guest.ref("playlists/eve/-Pl2").once("value"));
await expect("DENIED", "visitor: all of someone's playlists", guest.ref("playlists/eve").once("value"));
await expect("DENIED", "member: change a shared playlist", bob().ref("playlists/eve/-Pl1/name").set("mine now"));
await expect("ALLOWED", "stop sharing", eve.ref("sharedLists/eve/-Pl1").remove());
await expect("DENIED", "visitor: a playlist no longer shared", guest.ref("playlists/eve/-Pl1").once("value"));

await env.withSecurityRulesDisabled((ctx) => ctx.database().ref("banned/bob").set(true));
await expect("DENIED", "someone suspended asks", bob().ref("importJobs/bob/-Nimp011").set(importJob()));

// Deleting an account (lib/goodbye.js): the bot may clear what's only a
// member's to write, but only while that member asks for it.
console.log("-- deleting an account");
const own = ["typing", "playlistPrefs", "listens", "listenWeeks", "sharedLists", "lastChat"];
await env.withSecurityRulesDisabled((ctx) => ctx.database().ref().update(Object.assign({
  "users/goer": { username: "Goer", mod: true }, "users/stayer": { username: "Stayer" }, "nameClaim/goer": "goer", "nameClaim/stayer": "stayer",
  "grabs/goer/1_abc/stayer": 1, "grabs/stayer/1_abc/goer": 1
}, ...own.flatMap((p) => [{ [p + "/goer"]: { x: 1 } }, { [p + "/stayer"]: { x: 1 } }]))));
const marker = { publicName: false, deleted: Date.now() };
const clears = (uid) => [["users", (d) => d.ref("users/" + uid).set(marker)], ["grabs", (d) => d.ref("grabs/" + uid).remove()]]
  .concat(own.map((p) => [p, (d) => d.ref(p + "/" + uid).remove()]));
for (const [what, go] of clears("goer")) await expect("DENIED", "bot clears " + what + " of someone who hasn't asked", go(db("bot")));
await expect("DENIED", "ask for someone else", eve.ref("deleteRequests/goer").set(TS));
await expect("DENIED", "the bot asks for someone", db("bot").ref("deleteRequests/goer").set(TS));
await expect("DENIED", "ask for the bot's own account", db("bot").ref("deleteRequests/bot").set(TS));
await expect("DENIED", "a visitor asks", env.unauthenticatedContext().database().ref("deleteRequests/goer").set(TS));
await expect("DENIED", "a request that isn't the time", db("goer").ref("deleteRequests/goer").set(1));
await expect("ALLOWED", "ask, and take it back", db("goer").ref("deleteRequests/goer").set(TS).then(() => db("goer").ref("deleteRequests/goer").remove()));
await expect("ALLOWED", "ask", db("goer").ref("deleteRequests/goer").set(TS));
await expect("DENIED", "read who asked", eve.ref("deleteRequests").once("value"));
for (const [what, go] of clears("goer")) await expect("DENIED", "a supermod clears " + what, go(db("boss")));
for (const [what, go] of clears("stayer")) await expect("DENIED", "bot clears " + what + " of someone else meanwhile", go(db("bot")));
await expect("DENIED", "the bot makes them a supermod instead", db("bot").ref("users/goer").set({ ...marker, supermod: true }));
await expect("DENIED", "the bot renames them instead", db("bot").ref("users/goer").set({ ...marker, username: "Goer" }));
await expect("DENIED", "the bot writes their listening instead", db("bot").ref("listens/goer").set({ off: true }));
for (const [what, go] of clears("goer").slice(1)) await expect("ALLOWED", "bot clears " + what + " of the one who asked", go(db("bot")));
await expect("ALLOWED", "their profile goes and their name is held, in one write", db("bot").ref().update({
  "users/goer": marker, "nameClaim/goer": "-gone", "goneNames/goer": Date.now() }));
await expect("DENIED", "take the name of someone who left", eve.ref("nameClaim/goer").set("eve"));
await expect("DENIED", "hold a name as gone", eve.ref("nameClaim/freename").set("-gone"));
await expect("DENIED", "read the names of who left", db("boss").ref("goneNames").once("value"));
await expect("ALLOWED", "the bot is done with a request", db("bot").ref("deleteRequests/goer").remove());

await env.cleanup();
console.log(failed ? "\n" + failed + " RULES TEST(S) FAILED" : "\nrules: all as expected");
process.exit(failed ? 1 : 0);
