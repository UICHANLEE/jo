import assert from "node:assert/strict";
import test from "node:test";
import { createAppServer } from "../server.mjs";
import { createMemoryVoteStore } from "../src/vote-store.js";

async function startTestServer(t, options = {}) {
  const server = createAppServer({
    voteStore: options.voteStore ?? createMemoryVoteStore(),
    voterSecret: options.voterSecret ?? "test-secret-that-is-at-least-thirty-two-characters",
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

async function createVoter(baseUrl) {
  const response = await fetch(`${baseUrl}/2026/api/poll`);
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.match(cookie || "", /^meal_vote_2026=[a-f0-9]{64}$/);
  return { cookie, payload: await response.json() };
}

async function putVote(baseUrl, cookie, menuId, extra = {}) {
  return fetch(`${baseUrl}/2026/api/vote`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      Origin: baseUrl,
      ...extra.headers,
    },
    body: extra.body ?? JSON.stringify({ menuId }),
  });
}

test("2026 vote API creates, restores, and changes one browser vote", async (t) => {
  const baseUrl = await startTestServer(t);
  const voter = await createVoter(baseUrl);
  assert.equal(voter.payload.items.length, 3);
  assert.equal(voter.payload.totalVotes, 0);
  assert.equal(voter.payload.myVote, null);
  assert.equal(voter.payload.storage, "memory");

  let response = await putVote(baseUrl, voter.cookie, "scallop_mallow_soup");
  assert.equal(response.status, 200);
  let payload = await response.json();
  assert.equal(payload.myVote, "scallop_mallow_soup");
  assert.equal(payload.totalVotes, 1);

  response = await putVote(baseUrl, voter.cookie, "scallop_mallow_soup");
  payload = await response.json();
  assert.equal(payload.totalVotes, 1, "retries do not create duplicate votes");

  response = await putVote(baseUrl, voter.cookie, "abalone_seaweed_soup");
  payload = await response.json();
  assert.equal(payload.totalVotes, 1);
  assert.equal(payload.items.find((item) => item.id === "scallop_mallow_soup").voteCount, 0);
  assert.equal(payload.items.find((item) => item.id === "abalone_seaweed_soup").voteCount, 1);

  response = await fetch(`${baseUrl}/2026/api/poll`, {
    headers: { Cookie: voter.cookie },
  });
  payload = await response.json();
  assert.equal(payload.myVote, "abalone_seaweed_soup");
});

test("different browser cookies count as separate voters", async (t) => {
  const baseUrl = await startTestServer(t);
  const first = await createVoter(baseUrl);
  const second = await createVoter(baseUrl);
  assert.notEqual(first.cookie, second.cookie);

  await putVote(baseUrl, first.cookie, "scallop_mallow_soup");
  await putVote(baseUrl, second.cookie, "scallop_mallow_soup");
  const payload = await (await fetch(`${baseUrl}/2026/api/results`)).json();
  assert.equal(payload.totalVotes, 2);
  assert.equal(payload.items.find((item) => item.id === "scallop_mallow_soup").voteCount, 2);
});

test("vote API rejects missing identity, bad origin, invalid menu, and bad content", async (t) => {
  const baseUrl = await startTestServer(t);
  const voter = await createVoter(baseUrl);

  let response = await putVote(baseUrl, "", "scallop_mallow_soup");
  assert.equal(response.status, 428);

  response = await putVote(baseUrl, voter.cookie, "scallop_mallow_soup", {
    headers: { Origin: "https://example.com" },
  });
  assert.equal(response.status, 403);

  response = await putVote(baseUrl, voter.cookie, "not-a-menu");
  assert.equal(response.status, 422);

  response = await fetch(`${baseUrl}/2026/api/vote`, {
    method: "PUT",
    headers: {
      "Content-Type": "text/plain",
      Cookie: voter.cookie,
      Origin: baseUrl,
    },
    body: "scallop_mallow_soup",
  });
  assert.equal(response.status, 415);

  response = await putVote(baseUrl, voter.cookie, "scallop_mallow_soup", {
    body: JSON.stringify({ menuId: "scallop_mallow_soup", padding: "x".repeat(1200) }),
  });
  assert.equal(response.status, 413);
});

test("routes enforce exact paths and HTTP methods", async (t) => {
  const baseUrl = await startTestServer(t);
  let response = await fetch(`${baseUrl}/2026`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /2026 조식 메뉴 투표/);

  response = await fetch(`${baseUrl}/2026/results`);
  assert.equal(response.status, 200);

  response = await fetch(`${baseUrl}/2026`, { method: "POST" });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET, HEAD");

  response = await fetch(`${baseUrl}/2026/api/results`, { method: "POST" });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "GET");

  response = await fetch(`${baseUrl}/2026/api/unknown`);
  assert.equal(response.status, 404);

  response = await fetch(`${baseUrl}/2026/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, storage: "memory" });
});

test("health fails when persistent storage lacks the voter hashing secret", async (t) => {
  const memory = createMemoryVoteStore();
  const neonLikeStore = {
    ...memory,
    kind: "neon",
    health: async () => ({ ok: true, kind: "neon" }),
  };
  const baseUrl = await startTestServer(t, {
    voteStore: neonLikeStore,
    voterSecret: "short",
  });
  const response = await fetch(`${baseUrl}/2026/api/health`);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, storage: "neon" });
});
