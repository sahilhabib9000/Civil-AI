import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { consumePremiumQuota } from "../worker/premium.js";
import { claimOutput, finishOutput, denyOutput } from "../worker/premium-tools.js";
import { deriveWaterBinderRatioFromTrials } from "../worker/mix-design-material-trials.js";

const file = process.env.D1_SQLITE_PATH;
assert.ok(file, "D1_SQLITE_PATH must point to the isolated Wrangler local D1 SQLite database");
const sqlite = new DatabaseSync(file);
sqlite.exec("PRAGMA foreign_keys = ON");
const db = {
  prepare(sql) {
    return {
      bind(...values) {
        const statement = sqlite.prepare(sql);
        return {
          async first() { return statement.get(...values) ?? null; },
          async all() { return { results: statement.all(...values) }; },
          async run() {
            const result = statement.run(...values);
            return { meta: { changes: Number(result.changes || 0), last_row_id: Number(result.lastInsertRowid || 0) } };
          }
        };
      }
    };
  }
};
const now = Math.floor(Date.UTC(2026, 11, 25) / 1000);
function seedUser(id, withPlan = true) {
  sqlite.prepare("INSERT INTO users (id,email,password_salt,password_hash,created_at) VALUES (?,?,?,?,?)")
    .run(id, id + "@example.test", "salt", "hash", now);
  if (withPlan) sqlite.prepare(
    "INSERT INTO premium_entitlements (id,user_id,status,starts_at,expires_at,provider,provider_reference,created_at,plan_id) VALUES (?,?, 'active', ?, NULL, 'test', ?, ?, 'individual')"
  ).run("ent-" + id, id, now - 100, "ref-" + id, now);
}
const jsonResponse = (payload, status) => ({ payload, status });

test("D1 enforces real monthly quota, entitlement and takeoff page amount constraints", async () => {
  seedUser("quota-user");
  assert.equal((await consumePremiumQuota(db, "quota-user", "individual", "cost_estimates", 1, now)).allowed, true);
  const over = await consumePremiumQuota(db, "quota-user", "individual", "cost_estimates", 1, now);
  assert.equal(over.reason, "quota_exceeded");
  assert.equal(over.used, 1);
  assert.equal((await consumePremiumQuota(db, "no-plan-user", "individual", "cost_estimates", 1, now)).reason, "active_entitlement_required");
  assert.equal((await consumePremiumQuota(db, "quota-user", "individual", "takeoff_pages", 31, now)).reason, "invalid_amount");
  const stored = sqlite.prepare("SELECT used_count FROM premium_usage WHERE user_id = ? AND feature_key = ?").get("quota-user", "cost_estimates");
  assert.equal(stored.used_count, 1);
});

test("D1 persists output lifecycle and returns the exact completed output on retry", async () => {
  seedUser("retry-user");
  const key = "retry_request_123456";
  const first = await claimOutput(db, "retry-user", "individual", "cost_estimates", key, now, jsonResponse, "");
  assert.ok(first.outputId);
  assert.equal((await claimOutput(db, "retry-user", "individual", "cost_estimates", key, now, jsonResponse, "")).response.status, 409);
  await finishOutput(db, first.outputId, "retry-user", { estimate_total: 9876, currency: "INR" });
  const replay = await claimOutput(db, "retry-user", "individual", "cost_estimates", key, now, jsonResponse, "");
  assert.deepEqual(replay.response, { payload: { estimate_total: 9876, currency: "INR" }, status: 200 });
  const denied = await claimOutput(db, "retry-user", "individual", "mix_designs", "denied_request_123456", now, jsonResponse, "");
  await denyOutput(db, denied.outputId, "retry-user", { error: "quota_exceeded" });
  assert.equal((await claimOutput(db, "retry-user", "individual", "mix_designs", "denied_request_123456", now, jsonResponse, "")).response.status, 429);
});

test("measured Mix Design trial assessment can be saved and replayed from D1", async () => {
  seedUser("mix-user");
  const trials = [
    { water_binder_ratio: 0.4, mean_strength_mpa: 45, age_days: 28, material_signature: "cement-A-aggregate-B" },
    { water_binder_ratio: 0.5, mean_strength_mpa: 35, age_days: 28, material_signature: "cement-A-aggregate-B" },
    { water_binder_ratio: 0.6, mean_strength_mpa: 25, age_days: 28, material_signature: "cement-A-aggregate-B" }
  ];
  const result = deriveWaterBinderRatioFromTrials({ target_mean_strength_mpa: 40, trials });
  assert.equal(result.water_binder_ratio, 0.45);
  const claim = await claimOutput(db, "mix-user", "individual", "mix_designs", "mix_trial_request_12345", now, jsonResponse, "");
  await finishOutput(db, claim.outputId, "mix-user", { material_trial_ratio_assessment: result });
  const replay = await claimOutput(db, "mix-user", "individual", "mix_designs", "mix_trial_request_12345", now, jsonResponse, "");
  assert.equal(replay.response.payload.material_trial_ratio_assessment.water_binder_ratio, 0.45);
  assert.equal(replay.response.payload.material_trial_ratio_assessment.trial_count, 3);
});

test.after(() => sqlite.close());
