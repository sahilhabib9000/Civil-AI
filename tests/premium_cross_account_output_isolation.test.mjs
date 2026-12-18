import test from "node:test";
import assert from "node:assert/strict";
import { claimOutput } from "../worker/premium-tools.js";

function outputDb() {
  const rows = new Map();
  return {
    rows,
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async run() {
          if (!sql.startsWith("INSERT OR IGNORE INTO premium_outputs")) throw new Error("Unexpected run: " + sql);
          const [id, user_id, request_key, feature_key, plan_id, created_at] = args;
          const exists = [...rows.values()].some(row => row.user_id === user_id && row.request_key === request_key);
          if (exists) return { meta: { changes: 0 } };
          rows.set(id, { id, user_id, request_key, feature_key, plan_id, status: "processing", payload_json: "{}", created_at });
          return { meta: { changes: 1 } };
        },
        async first() {
          if (!sql.includes("WHERE user_id = ? AND request_key = ?")) throw new Error("Output lookup must be scoped by user_id and request_key");
          const [user_id, request_key] = args;
          return [...rows.values()].find(row => row.user_id === user_id && row.request_key === request_key) || null;
        }
      };
    }
  };
}
const jsonResponse = (payload, status) => new Response(JSON.stringify(payload), { status });

test("two independent customer accounts cannot collide or replay each other's Premium output", async () => {
  const db = outputDb();
  const key = "shared-client-request-key-0001";
  const a = await claimOutput(db, "customer-A", "individual", "mix_designs", key, 100, jsonResponse, "");
  assert.ok(a.outputId);
  const rowA = db.rows.get(a.outputId);
  rowA.status = "completed";
  rowA.payload_json = JSON.stringify({ owner_marker: "A-private-result" });

  const b = await claimOutput(db, "customer-B", "individual", "mix_designs", key, 101, jsonResponse, "");
  assert.ok(b.outputId);
  assert.notEqual(b.outputId, a.outputId);
  assert.equal(db.rows.get(b.outputId).user_id, "customer-B");

  const replayA = await claimOutput(db, "customer-A", "individual", "mix_designs", key, 102, jsonResponse, "");
  assert.equal(replayA.response.status, 200);
  assert.deepEqual(await replayA.response.json(), { owner_marker: "A-private-result" });

  const replayB = await claimOutput(db, "customer-B", "individual", "mix_designs", key, 103, jsonResponse, "");
  assert.equal(replayB.response.status, 409);
  assert.doesNotMatch(await replayB.response.text(), /A-private-result/);
  assert.equal([...db.rows.values()].filter(row => row.request_key === key).length, 2);
});

test("same account cannot reuse one request key across different Premium features or plans", async () => {
  const db = outputDb();
  const first = await claimOutput(db, "customer-A", "individual", "mix_designs", "same-account-key-0001", 100, jsonResponse, "");
  assert.ok(first.outputId);
  const row = db.rows.get(first.outputId);
  row.status = "completed";
  row.payload_json = JSON.stringify({ private_mix: true });
  const mismatch = await claimOutput(db, "customer-A", "professional", "report_generations", "same-account-key-0001", 101, jsonResponse, "");
  assert.equal(mismatch.response.status, 409);
  assert.doesNotMatch(await mismatch.response.text(), /private_mix/);
});
