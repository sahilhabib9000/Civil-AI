import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { createHash } from "node:crypto";

const origin = "https://civil-ai.pages.dev";

test("Cost Estimate API requires a verified Premium session before database access", async () => {
  const response = await worker.fetch(new Request("https://worker.test/api/premium/cost-estimates/calculate", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      request_key: "cost-estimate-unauth-0001",
      items: [{ description: "Concrete", quantity: 2, unit: "m³", rate: 5000 }]
    })
  }), { DB: { prepare() { throw new Error("Unauthenticated request must not query database"); } } });

  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /Verified sign-in/);
});

test("Cost Estimate API calculates, reserves quota once, persists output and replays idempotently", async () => {
  const planId = "individual";
  const userId = "cost-estimate-test-owner";
  const token = "isolated-cost-estimate-session-token";
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const outputs = new Map();
  const usage = new Map();

  const db = {
    prepare(sql) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          if (sql.includes("SELECT u.id, u.email, u.email_verified, s.expires_at")) {
            assert.equal(this.values[0], tokenHash);
            return {
              id: userId,
              email: "cost-estimate-test@example.invalid",
              email_verified: 1,
              expires_at: Math.floor(Date.now() / 1000) + 3600
            };
          }
          if (sql.includes("SELECT plan_id FROM premium_entitlements")) return { plan_id: planId };
          if (sql.includes("SELECT status,payload_json,feature_key,plan_id FROM premium_outputs")) {
            const row = [...outputs.values()].find(item =>
              item.user_id === this.values[0] && item.request_key === this.values[1]);
            return row ? {
              status: row.status,
              payload_json: row.payload_json,
              feature_key: row.feature_key,
              plan_id: row.plan_id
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
            if ([...outputs.values()].some(row =>
              row.user_id === owner && row.request_key === requestKey)) {
              return { meta: { changes: 0 } };
            }
            outputs.set(id, {
              id, user_id: owner, request_key: requestKey, feature_key: feature,
              plan_id: plan, status: "processing", payload_json: "{}", created_at: createdAt
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE premium_outputs SET status=?")) {
            const [status, payload, id, owner] = this.values;
            const row = outputs.get(id);
            if (row && row.user_id === owner) {
              row.status = status;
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

  const body = {
    request_key: "cost-estimate-api-request-0001",
    currency: "INR",
    tax_percent: 18,
    items: [
      { description: "RCC concrete", quantity: 10, unit: "m³", rate: 5000 },
      { description: "Reinforcement steel", quantity: 100, unit: "kg", rate: 70 }
    ]
  };
  const makeRequest = () => new Request("https://worker.test/api/premium/cost-estimates/calculate", {
    method: "POST",
    headers: {
      Origin: origin,
      Cookie: "__Host-civilai_session=" + token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });

  const env = { DB: db };
  const firstResponse = await worker.fetch(makeRequest(), env);
  assert.equal(firstResponse.status, 200);
  const firstPayload = await firstResponse.json();

  assert.equal(firstPayload.feature, "cost_estimates");
  assert.equal(firstPayload.plan, planId);
  assert.equal(firstPayload.currency, "INR");
  assert.equal(firstPayload.subtotal, 57000);
  assert.equal(firstPayload.tax_percent, 18);
  assert.equal(firstPayload.tax_amount, 10260);
  assert.equal(firstPayload.grand_total, 67260);
  assert.equal(firstPayload.items.length, 2);
  assert.equal(firstPayload.quota.used, 1);
  assert.equal(firstPayload.quota.remaining, 0);
  assert.match(firstPayload.limitation, /does not fetch live market rates/);

  const saved = outputs.get(firstPayload.output_id);
  assert.ok(saved, "calculated estimate should be persisted");
  assert.equal(saved.status, "completed");
  assert.deepEqual(JSON.parse(saved.payload_json), firstPayload);
  assert.equal(usage.get(userId + ":cost_estimates:" + firstPayload.quota.period), 1);

  const retryResponse = await worker.fetch(makeRequest(), env);
  assert.equal(retryResponse.status, 200);
  assert.deepEqual(await retryResponse.json(), firstPayload);
  assert.equal(outputs.size, 1, "retry must not create a duplicate estimate output");
  assert.equal(usage.get(userId + ":cost_estimates:" + firstPayload.quota.period), 1,
    "idempotent retry must not reserve another Cost Estimate quota unit");
});
