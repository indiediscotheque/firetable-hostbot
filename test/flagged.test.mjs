// The swap search's reads (lib/flagged.js, lib/playlist-memo.js): a list's
// flagged tracks through the index, and the year playlists read once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { createFlagged } = require("../lib/flagged.js");
const { createPlaylistMemo, KEEP_MS } = require("../lib/playlist-memo.js");

// A list's ref whose Firebase query returns these rows.
function listRef(rows, asked) {
  const root = { toString: () => "https://ft.example.com/" };
  return {
    root,
    toString: () => "https://ft.example.com/queues/u1/My%20List",
    orderByChild: (f) => ({
      startAt: (n) => ({
        once: async () => {
          asked.push("sdk " + f + " " + n);
          return { forEach: (fn) => rows.forEach(([key, v]) => fn({ key, val: () => v })) };
        }
      })
    })
  };
}

const user = { getIdToken: async () => "tok" };

test("flagged: the REST query on flagged/date, keys in order", async () => {
  const asked = [];
  let url;
  const flagged = createFlagged({
    user: () => user, dbUrl: "https://ft.example.com",
    http: async (u) => { url = u; return { status: 200, json: { b: { cid: "2" }, a: { cid: "1" } } }; }
  });
  const got = await flagged(listRef([], asked));
  assert.equal(decodeURIComponent(url.pathname), "/queues/u1/My List.json");
  assert.equal(url.searchParams.get("orderBy"), '"flagged/date"');
  assert.equal(url.searchParams.get("startAt"), "1");
  assert.equal(url.searchParams.get("auth"), "tok");
  assert.deepEqual(got, [{ key: "a", track: { cid: "1" } }, { key: "b", track: { cid: "2" } }]);
  assert.deepEqual(asked, []);
});

test("flagged: no index refuses (the run stops); other trouble asks Firebase", async () => {
  const asked = [];
  const ref = listRef([["k1", { cid: "x" }]], asked);
  const noIndex = createFlagged({ user: () => user, dbUrl: "https://ft.example.com", http: async () => ({ status: 400, body: '{"error":"Index not defined"}' }) });
  await assert.rejects(noIndex(ref), (err) => err.noIndex === true);

  for (const http of [async () => ({ status: 503 }), async () => { throw new Error("timeout"); }]) {
    const f = createFlagged({ user: () => user, dbUrl: "https://ft.example.com", http });
    assert.deepEqual(await f(ref), [{ key: "k1", track: { cid: "x" } }]);
  }
  const signedOut = createFlagged({ user: () => null, dbUrl: "https://ft.example.com", http: async () => assert.fail("not asked") });
  await signedOut(ref);
  assert.deepEqual(asked, ["sdk flagged/date 1", "sdk flagged/date 1", "sdk flagged/date 1"]);
});

test("playlist memo: each playlist read once in 3 hours; a failed read is asked again", async () => {
  let t = 0;
  const reads = [];
  let fail = false;
  const memo = createPlaylistMemo({
    now: () => t,
    read: (id) => { reads.push(id); return fail ? Promise.reject(new Error("busy")) : Promise.resolve({ tracks: [id + "1", id + "2"] }); }
  });
  await memo.playlist("A");
  await memo.playlist("A");
  assert.deepEqual(reads, ["A"]);
  t = KEEP_MS;
  await memo.playlist("A");
  assert.deepEqual(reads, ["A", "A"], "3 hours on: read again");

  fail = true;
  await assert.rejects(memo.playlist("B"));
  fail = false;
  await memo.playlist("B");
  assert.deepEqual(reads, ["A", "A", "B", "B"]);
});

test("playlist memo: every track of the year playlists; one that can't be read is left out and logged", async () => {
  const logs = [];
  const memo = createPlaylistMemo({
    read: (id) => id === "bad" ? Promise.reject(new Error("gone")) : Promise.resolve({ tracks: [id + "1", id + "2"] }),
    log: (...a) => logs.push(a.join(" "))
  });
  const all = await memo.tracksOf([{ year: 2026, id: "y26" }, { year: 2025, id: "bad" }, { year: 2024, id: "y24" }]);
  assert.deepEqual(all, ["y261", "y262", "y241", "y242"]);
  assert.deepEqual(logs, ["swaps: couldn't read the 2025 playlist: gone"]);
});
