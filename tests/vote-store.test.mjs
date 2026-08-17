import assert from "node:assert/strict";
import test from "node:test";
import {
  createMemoryVoteStore,
  createVoteStore,
  VoteStoreError,
} from "../src/vote-store.js";

test("memory vote store keeps one changeable vote per voter", async () => {
  const store = createMemoryVoteStore();
  const voterHash = "voter-a";

  assert.deepEqual(await store.getState("2026", voterHash), {
    open: true,
    selectedId: null,
  });

  await store.saveVote({
    eventSlug: "2026",
    voterHash,
    menuId: "scallop_mallow_soup",
  });
  let results = await store.getResults("2026");
  assert.equal(results.reduce((sum, item) => sum + item.voteCount, 0), 1);
  assert.equal(results.find((item) => item.id === "scallop_mallow_soup").voteCount, 1);

  await store.saveVote({
    eventSlug: "2026",
    voterHash,
    menuId: "abalone_seaweed_soup",
  });
  results = await store.getResults("2026");
  assert.equal(results.reduce((sum, item) => sum + item.voteCount, 0), 1);
  assert.equal(results.find((item) => item.id === "scallop_mallow_soup").voteCount, 0);
  assert.equal(results.find((item) => item.id === "abalone_seaweed_soup").voteCount, 1);
  assert.equal((await store.getState("2026", voterHash)).selectedId, "abalone_seaweed_soup");
});

test("missing DATABASE_URL fails closed unless memory mode is explicit", async () => {
  const store = createVoteStore({
    connectionString: "",
    mode: "",
  });
  assert.equal(store.kind, "unavailable");
  await assert.rejects(
    store.getResults("2026"),
    (error) => error instanceof VoteStoreError && error.code === "DATABASE_NOT_CONFIGURED",
  );

  const memory = createVoteStore({ connectionString: "", mode: "memory" });
  assert.equal(memory.kind, "memory");
});
