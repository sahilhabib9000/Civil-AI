import test from "node:test";
import assert from "node:assert/strict";
import { PLAN_CATALOG, readPremiumUsage, consumePremiumQuota } from "../worker/premium.js";

test("CIVIL AI subscription catalogue has approved monthly prices and seats", () => {
  assert.equal(PLAN_CATALOG.individual.price.INR, 599);
  assert.equal(PLAN_CATALOG.professional.price.INR, 1299);
  assert.equal(PLAN_CATALOG.team.price.INR, 2999);
  assert.equal(PLAN_CATALOG.individual.seats, 1);
  assert.equal(PLAN_CATALOG.professional.seats, 1);
  assert.equal(PLAN_CATALOG.team.seats, 5);
});

test("plan quotas match the approved monthly allowance", () => {
  assert.deepEqual(
    [PLAN_CATALOG.individual.quotas.boq_generations, PLAN_CATALOG.professional.quotas.boq_generations, PLAN_CATALOG.team.quotas.boq_generations],
    [1, 3, 10]
  );
  assert.deepEqual(
    [PLAN_CATALOG.individual.quotas.takeoff_pages, PLAN_CATALOG.professional.quotas.takeoff_pages, PLAN_CATALOG.team.quotas.takeoff_pages],
    [10, 50, 150]
  );
});

test("usage read requires a plan assigned to the active entitlement", async () => {
  const db = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() { return { plan_id: null }; },
            async all() { return { results: [] }; }
          };
        }
      };
    }
  };
  assert.deepEqual(await readPremiumUsage(db, "user-1", 1795996800), { error: "plan_not_configured" });
});

test("quota consumer rejects unknown features and invalid amounts", async () => {
  const db = { prepare() { throw new Error("DB must not be called for invalid input"); } };
  assert.deepEqual(await consumePremiumQuota(db, "user-1", "individual", "unknown"), {
    allowed: false, reason: "invalid_feature"
  });
  assert.deepEqual(await consumePremiumQuota(db, "user-1", "individual", "takeoff_pages", 31), {
    allowed: false, reason: "invalid_amount"
  });
});

test("quota consumption requires a live entitlement matching the requested plan", async () => {
  let quotaWriteCount = 0;
  const db = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() {
              if (sql.includes("SELECT plan_id FROM premium_entitlements")) {
                return { plan_id: "professional" };
              }
              if (sql.includes("INSERT INTO premium_usage")) {
                quotaWriteCount++;
                return { used_count: values[3] };
              }
              throw new Error("Unexpected first query");
            }
          };
        }
      };
    }
  };
  const denied = await consumePremiumQuota(db, "user-1", "individual", "boq_generations", 1, 1795996800);
  assert.deepEqual(denied, { allowed: false, reason: "active_entitlement_required" });
  assert.equal(quotaWriteCount, 0);
});


test("Team member quota consumption uses the shared owner account and Team monthly cap", async () => {
  const calls = [];
  const db = {
    prepare(sql) {
      return {
        bind(...values) {
          calls.push({ sql, values });
          return {
            async first() {
              if (sql.includes("SELECT plan_id FROM premium_entitlements")) {
                assert.equal(values[0], "team-owner-1");
                return { plan_id: "team" };
              }
              if (sql.includes("INSERT INTO premium_usage")) {
                assert.equal(values[0], "team-owner-1");
                assert.equal(values[1], "mix_designs");
                assert.equal(values[2], "2026-12");
                assert.equal(values[5], PLAN_CATALOG.team.quotas.mix_designs);
                return { used_count: 15 };
              }
              throw new Error("Unexpected quota query: " + sql);
            }
          };
        }
      };
    }
  };

  // A Team member's verified entitlement context resolves quota_owner_id to the owner.
  // The route passes that owner ID into this helper; no separate member allowance is created.
  const result = await consumePremiumQuota(
    db, "team-owner-1", "team", "mix_designs", 1, 1796428800
  );
  assert.deepEqual(result, {
    allowed: true, limit: 15, used: 15, remaining: 0, period: "2026-12"
  });
  assert.equal(calls.length, 2);
});

test("Team usage dashboard reads pooled monthly usage from the owner account", async () => {
  const calls = [];
  const db = {
    prepare(sql) {
      return {
        bind(...values) {
          calls.push({ sql, values });
          return {
            async first() {
              assert.equal(values[0], "team-owner-1");
              return { plan_id: "team" };
            },
            async all() {
              assert.equal(values[0], "team-owner-1");
              return { results: [{ feature_key: "boq_generations", used_count: 4 }] };
            }
          };
        }
      };
    }
  };
  const usage = await readPremiumUsage(db, "team-owner-1", 1796428800);
  assert.equal(usage.plan.id, "team");
  assert.equal(usage.usage.boq_generations.used, 4);
  assert.equal(usage.usage.boq_generations.remaining, 6);
  assert.equal(calls.length, 2);
});
