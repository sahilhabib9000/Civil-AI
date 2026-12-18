import test from "node:test";
import assert from "node:assert/strict";
import { handlePremiumToolRequest } from "../worker/premium-tools.js";
import { consumePremiumQuota } from "../worker/premium.js";

test("Structural beam API completes, reserves quota once, persists output and replays idempotently", async () => {
  const planId = "individual";
  const userId = "structural-beam-owner";
  const outputs = new Map();
  const usage = new Map();
  const db = {
    prepare(sql) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          if (sql.includes("SELECT plan_id FROM premium_entitlements")) return { plan_id: planId };
          if (sql.includes("SELECT status, payload_json, feature_key, plan_id FROM premium_outputs")) {
            const row = [...outputs.values()].find(item =>
              item.user_id === this.values[0] && item.request_key === this.values[1]);
            return row ? {
              status: row.status, payload_json: row.payload_json,
              feature_key: row.feature_key, plan_id: row.plan_id
            } : null;
          }
          if (sql.includes("INSERT INTO premium_usage")) {
            const [owner, feature, period, amount, updatedAt, limit] = this.values;
            const key = owner + ":" + feature + ":" + period;
            const next = (usage.get(key) || 0) + amount;
            if (next > limit) return null;
            usage.set(key, next);
            return { used_count: next };
          }
          if (sql.includes("SELECT used_count FROM premium_usage")) {
            const [owner, feature, period] = this.values;
            return { used_count: usage.get(owner + ":" + feature + ":" + period) || 0 };
          }
          throw new Error("Unexpected first() query: " + sql);
        },
        async run() {
          if (sql.includes("INSERT OR IGNORE INTO premium_outputs")) {
            const [id, owner, requestKey, feature, plan, createdAt] = this.values;
            if ([...outputs.values()].some(row => row.user_id === owner && row.request_key === requestKey)) {
              return { meta: { changes: 0 } };
            }
            outputs.set(id, {
              id, user_id: owner, request_key: requestKey, feature_key: feature,
              plan_id: plan, status: "processing", payload_json: "{}", created_at: createdAt
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE premium_outputs SET status = 'completed'")) {
            const [payload, id, owner] = this.values;
            const row = outputs.get(id);
            if (row && row.user_id === owner) {
              row.status = "completed";
              row.payload_json = payload;
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 0 } };
          }
          throw new Error("Unexpected run() query: " + sql);
        }
      };
    }
  };
  const requestBody = {
    request_key: "structural-beam-api-request-0001",
    span_m: 6,
    udl_kn_per_m: 10,
    point_loads: [{ position_m: 3, load_kn: 20 }]
  };
  const makeRequest = () => new Request("https://worker.test/api/premium/structural/beam-analysis", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody)
  });
  const helpers = {
    origin: "https://civil-ai.pages.dev",
    jsonResponse: (payload, status) => new Response(JSON.stringify(payload), {
      status, headers: { "Content-Type": "application/json" }
    }),
    consumePremiumQuota
  };
  const firstResponse = await handlePremiumToolRequest(makeRequest(), { DB: db }, { id: userId }, helpers);
  assert.equal(firstResponse.status, 200);
  const firstPayload = await firstResponse.json();
  assert.equal(firstPayload.feature, "structural_runs");
  assert.equal(firstPayload.plan, planId);
  assert.equal(firstPayload.reactions_kn.left, 40);
  assert.equal(firstPayload.reactions_kn.right, 40);
  assert.equal(firstPayload.quota.used, 1);
  assert.equal(firstPayload.quota.remaining, 0);

  const saved = outputs.get(firstPayload.output_id);
  assert.ok(saved);
  assert.equal(saved.status, "completed");
  assert.deepEqual(JSON.parse(saved.payload_json), firstPayload);
  assert.equal(usage.get(userId + ":structural_runs:" + firstPayload.quota.period), 1);

  const retryResponse = await handlePremiumToolRequest(makeRequest(), { DB: db }, { id: userId }, helpers);
  assert.equal(retryResponse.status, 200);
  const retryPayload = await retryResponse.json();
  assert.deepEqual(retryPayload, firstPayload);
  assert.equal(outputs.size, 1);
  assert.equal(usage.get(userId + ":structural_runs:" + firstPayload.quota.period), 1,
    "an idempotent retry must not reserve a second Structural Analysis quota unit");
});
