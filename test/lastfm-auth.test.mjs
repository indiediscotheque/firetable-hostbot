// tools/lastfm-auth.js: the room's Last.fm session key, from a token the
// room's account allows. Last.fm is stubbed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "module";
import { createHash } from "crypto";

const require = createRequire(import.meta.url);
const auth = require("../tools/lastfm-auth.js");
const md5 = (s) => createHash("md5").update(s, "utf8").digest("hex");

test("calls are signed as Last.fm asks: sorted name+value, then the secret; format left out", async () => {
  assert.equal(auth.sign({ method: "auth.getToken", api_key: "K" }, "S"), md5("api_keyKmethodauth.getTokenS"));
  let seen;
  await auth.signedCall({ method: "auth.getToken" }, "K", "S", async (url) => { seen = new URL(url); return new Response(JSON.stringify({ token: "T" })); });
  assert.equal(seen.searchParams.get("api_sig"), md5("api_keyKmethodauth.getTokenS"));
  assert.equal(seen.searchParams.get("format"), "json");
});

test("connect: waits while the token isn't allowed yet (14), then gives the session key", async () => {
  const asked = [];
  let tries = 0;
  const fetcher = async (url) => {
    const m = new URL(url).searchParams.get("method");
    asked.push(m);
    if (m === "auth.getToken") return new Response(JSON.stringify({ token: "T" }));
    if (++tries < 3) return new Response(JSON.stringify({ error: 14, message: "Unauthorized Token" }));
    return new Response(JSON.stringify({ session: { name: "tt_discotheque", key: "SK", subscriber: 0 } }));
  };
  let shown;
  const got = await auth.connect("K", "S", { fetcher, show: (u) => { shown = u; }, waitMs: 0 });
  assert.deepEqual(got, { name: "tt_discotheque", key: "SK" });
  assert.equal(shown, "https://www.last.fm/api/auth/?api_key=K&token=T");
  assert.deepEqual(asked, ["auth.getToken", "auth.getSession", "auth.getSession", "auth.getSession"]);
});

test("connect: any other refusal (a wrong secret) stops at once", async () => {
  const fetcher = async () => new Response(JSON.stringify({ error: 13, message: "Invalid method signature supplied" }));
  await assert.rejects(auth.connect("K", "bad", { fetcher, waitMs: 0 }), (e) => e.code === 13);
});
