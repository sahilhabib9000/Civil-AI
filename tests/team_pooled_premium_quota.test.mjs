import test from "node:test";
import assert from "node:assert/strict";
import { handlePremiumToolRequest } from "../worker/premium-tools.js";
import { consumePremiumQuota } from "../worker/premium.js";

test("Team member Premium tool uses owner's pooled quota while saving private output to member account", async () => {
  const ownerId = "team-owner-0001";
  const memberId = "team-member-0001";
  const planId = "team";
  const outputs = new Map();
  const usage = new Map();
  const db = {
    prepare(sql) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          if (sql.includes("SELECT plan_id FROM premium_entitlements")) {
            assert.equal(this.values[0], ownerId, "active Team entitlement must be resolved from Team owner");
            return { plan_id: planId };
          }
          if (sql.includes("SELECT status, payload_json, feature_key, plan_id FROM premium_outputs")) {
            const [userId, requestKey] = this.values;
            const row = [...outputs.values()].find(x => x.user_id === userId && x.request_key === requestKey);
            return row ? { status: row.status, payload_json: row.payload_json, feature_key: row.feature_key, plan_id: row.plan_id } : null;
          }
          if (sql.includes("INSERT INTO premium_usage")) {
            const [userId, feature, period, amount, updatedAt, limit] = this.values;
            const key = userId + ":" + feature + ":" + period;
            const next = (usage.get(key) || 0) + amount;
            if (next > limit) return null;
            usage.set(key, next);
            return { used_count: next };
          }
          if (sql.includes("SELECT used_count FROM premium_usage")) {
            const [userId, feature, period] = this.values;
            return { used_count: usage.get(userId + ":" + feature + ":" + period) || 0 };
          }
          throw new Error("Unexpected first() query: " + sql);
        },
        async run() {
          if (sql.includes("INSERT OR IGNORE INTO premium_outputs")) {
            const [id, userId, requestKey, feature, plan, createdAt] = this.values;
            if ([...outputs.values()].some(x => x.user_id === userId && x.request_key === requestKey)) return { meta: { changes: 0 } };
            outputs.set(id, { id, user_id: userId, request_key: requestKey, feature_key: feature, plan_id: plan, status: "processing", payload_json: "{}", created_at: createdAt });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE premium_outputs SET status = 'completed'")) {
            const [payload, id, userId] = this.values;
            const row = outputs.get(id);
            if (row && row.user_id === userId) {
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
    request_key: "team-pooled-quota-req-0001",
    span_m: 6,
    udl_kn_per_m: 10,
    point_loads: [{ position_m: 3, load_kn: 20 }]
  };
  const request = () => new Request("https://worker.test/api/premium/structural/beam-analysis", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody)
  });
  const helpers = {
    origin: "https://civil-ai.pages.dev",
    jsonResponse: (payload, status) => new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } }),
    consumePremiumQuota
  };
  const member = { id: memberId, team_role: "member", team_owner_id: ownerId, quota_owner_id: ownerId };
  const response = await handlePremiumToolRequest(request(), { DB: db }, member, helpers);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.plan, "team");
  assert.equal(payload.quota.limit, 10);
  assert.equal(payload.quota.used, 1);
  assert.equal(usage.get(ownerId + ":structural_runs:" + payload.quota.period), 1);
  assert.equal(usage.has(memberId + ":structural_runs:" + payload.quota.period), false);
  const saved = outputs.get(payload.output_id);
  assert.equal(saved.user_id, memberId, "member's generated output must remain owned by that member");
  assert.equal(saved.status, "completed");
  assert.deepEqual(JSON.parse(saved.payload_json), payload);
});

test("Team member cannot consume Team quota when owner entitlement is absent", async () => {
  let outputWrites = 0;
  const db = {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() {
          if (sql.includes("SELECT plan_id FROM premium_entitlements")) return null;
          if (sql.includes("SELECT status, payload_json, feature_key, plan_id FROM premium_outputs")) return null;
          return null;
        },
        async run() { outputWrites++; return { meta: { changes: 1 } }; }
      };
    }
  };
  const response = await handlePremiumToolRequest(new Request("https://worker.test/api/premium/structural/beam-analysis", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ request_key: "team-no-owner-plan-0001", span_m: 5, udl_kn_per_m: 2 })
  }), { DB: db }, { id: "team-member-0002", quota_owner_id: "inactive-team-owner" }, {
    origin: "", jsonResponse: (payload, status) => new Response(JSON.stringify(payload), { status }),
    consumePremiumQuota
  });
  assert.equal(response.status, 409);
  assert.equal(outputWrites, 0, "no output/quota write may occur without active owner entitlement");
});
