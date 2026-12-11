import test from "node:test";
import assert from "node:assert/strict";
import { PLAN_CATALOG, consumePremiumQuota } from "../worker/premium.js";

const FEATURES = [
  "boq_generations",
  "report_generations",
  "mix_designs",
  "takeoff_pages",
  "cost_estimates",
  "structural_runs"
];

// A small D1-shaped in-memory adapter exercises the real quota helper and its
// conditional upsert contract without touching a deployed database.
function quotaDb({ planId, initial = {} }) {
  const usage = new Map(Object.entries(initial));
  return {
    usage,
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() {
              if (sql.includes("SELECT plan_id FROM premium_entitlements")) {
                return planId ? { plan_id: planId } : null;
              }
              if (sql.includes("INSERT INTO premium_usage")) {
                const [, feature, period, amount, , limit] = values;
                const key = feature + ":" + period;
                const next = (usage.get(key) || 0) + amount;
                if (next > limit) return null;
                usage.set(key, next);
                return { used_count: next };
              }
              if (sql.includes("SELECT used_count FROM premium_usage")) {
                const [, feature, period] = values;
                return { used_count: usage.get(feature + ":" + period) || 0 };
              }
              throw new Error("Unexpected quota query: " + sql);
            }
          };
        }
      };
    }
  };
}

for (const [planId, plan] of Object.entries(PLAN_CATALOG)) {
  for (const feature of FEATURES) {
    test(planId + " " + feature + " allows exactly its monthly limit and rejects the next request", async () => {
      const now = Date.UTC(2026, 11, 11) / 1000;
      const db = quotaDb({ planId });
      const limit = plan.quotas[feature];

      for (let i = 0; i < limit; i++) {
        const result = await consumePremiumQuota(db, "owner-1", planId, feature, 1, now);
        assert.equal(result.allowed, true, "request " + (i + 1) + " should be allowed");
        assert.equal(result.used, i + 1);
        assert.equal(result.remaining, limit - i - 1);
      }

      const denied = await consumePremiumQuota(db, "owner-1", planId, feature, 1, now);
      assert.deepEqual(denied, {
        allowed: false,
        reason: "quota_exceeded",
        limit,
        used: limit,
        period: "2026-12"
      });
      assert.equal(db.usage.get(feature + ":2026-12"), limit,
        "a denied request must not increase stored usage");
    });
  }
}

test("takeoff page requests cannot exceed the remaining monthly allowance", async () => {
  const now = Date.UTC(2026, 11, 11) / 1000;
  const limit = PLAN_CATALOG.individual.quotas.takeoff_pages;
  const db = quotaDb({ planId: "individual", initial: { "takeoff_pages:2026-12": limit - 2 } });

  const allowed = await consumePremiumQuota(db, "owner-1", "individual", "takeoff_pages", 2, now);
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.used, limit);
  const denied = await consumePremiumQuota(db, "owner-1", "individual", "takeoff_pages", 1, now);
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, "quota_exceeded");
  assert.equal(db.usage.get("takeoff_pages:2026-12"), limit);
});

test("a quota request is denied when the active entitlement does not match the requested plan", async () => {
  const db = quotaDb({ planId: "professional" });
  const denied = await consumePremiumQuota(db, "owner-1", "individual", "boq_generations", 1, Date.UTC(2026, 11, 11) / 1000);
  assert.deepEqual(denied, { allowed: false, reason: "active_entitlement_required" });
  assert.equal(db.usage.size, 0);
});

test("unknown features and invalid quota amounts are rejected without database writes", async () => {
  const db = {
    prepare() { throw new Error("Database must not be queried for invalid input"); }
  };
  assert.deepEqual(await consumePremiumQuota(db, "owner-1", "individual", "active_projects", 1), {
    allowed: false, reason: "invalid_feature"
  });
  assert.deepEqual(await consumePremiumQuota(db, "owner-1", "individual", "takeoff_pages", 31), {
    allowed: false, reason: "invalid_amount"
  });
});
