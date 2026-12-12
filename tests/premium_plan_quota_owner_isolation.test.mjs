import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { requirePremium } from "../worker/auth.js";
import { PLAN_CATALOG, consumePremiumQuota } from "../worker/premium.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const MEMBER = "member-account-1";
const OWNER = "team-owner-account-1";
const SESSION_TOKEN = "isolated-test-session-token-2026";
const NOW = 1797091200; // 2026-12-12T00:00:00Z
const FEATURES = [
  "boq_generations", "report_generations", "mix_designs",
  "takeoff_pages", "cost_estimates", "structural_runs"
];

async function hash(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(v => v.toString(16).padStart(2, "0")).join("");
}

function entitlementDb({ directPlan = null, teamActive = true, memberActive = true } = {}) {
  const sessionHashPromise = hash(SESSION_TOKEN);
  const usage = new Map();
  const calls = [];
  return {
    usage,
    calls,
    async prepare(sql) {
      const query = {
        sql, values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          const values = this.values;
          calls.push({ sql, values });
          if (sql.includes("FROM sessions s JOIN users u")) {
            const expected = await sessionHashPromise;
            if (values[0] !== expected) return null;
            return { id: MEMBER, email: "member@example.test", email_verified: 1, expires_at: NOW + 3600 };
          }
          if (sql.includes("SELECT plan_id FROM premium_entitlements WHERE user_id = ?")) {
            const userId = values[0];
            if (userId === MEMBER && directPlan) return { plan_id: directPlan };
            if (userId === OWNER && teamActive) return { plan_id: "team" };
            return null;
          }
          if (sql.includes("team_members tm JOIN premium_entitlements pe")) {
            if (values[0] === MEMBER && memberActive && teamActive) {
              return { owner_user_id: OWNER, plan_id: "team" };
            }
            return null;
          }
          if (sql.includes("INSERT INTO premium_usage")) {
            const [userId, feature, period, amount, , limit] = values;
            const key = userId + ":" + feature + ":" + period;
            const next = (usage.get(key) || 0) + amount;
            if (next > limit) return null;
            usage.set(key, next);
            return { used_count: next };
          }
          if (sql.includes("SELECT used_count FROM premium_usage")) {
            const [userId, feature, period] = values;
            return { used_count: usage.get(userId + ":" + feature + ":" + period) || 0 };
          }
          throw new Error("Unexpected first query: " + sql);
        }
      };
      return query;
    }
  };
}

function sessionRequest() {
  return new Request("https://backend.example/api/premium/access", {
    headers: { Cookie: "__Host-civilai_session=" + SESSION_TOKEN }
  });
}

test("verified Team member session resolves the Team owner as quota owner", async () => {
  const db = entitlementDb();
  const result = await requirePremium(sessionRequest(), { DB: db });
  assert.equal(result.allowed, true);
  assert.equal(result.user.id, MEMBER);
  assert.equal(result.user.team_role, "member");
  assert.equal(result.user.team_owner_id, OWNER);
  assert.equal(result.user.quota_owner_id, OWNER);
  assert.equal(result.user.plan_id, "team");

  const quota = await consumePremiumQuota(db, result.user.quota_owner_id, result.user.plan_id,
    "boq_generations", 1, NOW);
  assert.equal(quota.allowed, true);
  assert.equal(quota.limit, PLAN_CATALOG.team.quotas.boq_generations);
  assert.equal(db.usage.get(OWNER + ":boq_generations:2026-12"), 1);
  assert.equal(db.usage.has(MEMBER + ":boq_generations:2026-12"), false);
});

test("inactive membership or inactive Team owner entitlement cannot grant pooled Premium access", async () => {
  for (const options of [{ memberActive: false }, { teamActive: false }]) {
    const result = await requirePremium(sessionRequest(), { DB: entitlementDb(options) });
    assert.equal(result.allowed, false);
    assert.equal(result.status, 403);
  }
});

test("a member with a separate direct Individual entitlement uses only their own account and plan", async () => {
  const db = entitlementDb({ directPlan: "individual" });
  const result = await requirePremium(sessionRequest(), { DB: db });
  assert.equal(result.allowed, true);
  assert.equal(result.user.team_role, "owner");
  assert.equal(result.user.quota_owner_id, MEMBER);
  assert.equal(result.user.team_owner_id, undefined);
});

test("a lower or different plan cannot request another plan's quota limits", async () => {
  const plans = Object.keys(PLAN_CATALOG);
  for (const actualPlan of plans) {
    for (const requestedPlan of plans.filter(plan => plan !== actualPlan)) {
      for (const feature of FEATURES) {
        const db = {
          writes: 0,
          prepare(sql) {
            return {
              bind(...values) {
                return {
                  async first() {
                    if (sql.includes("SELECT plan_id FROM premium_entitlements")) {
                      return { plan_id: actualPlan };
                    }
                    if (sql.includes("INSERT INTO premium_usage")) {
                      db.writes++;
                      return { used_count: values[3] };
                    }
                    throw new Error("Unexpected query: " + sql);
                  }
                };
              }
            };
          }
        };
        const denied = await consumePremiumQuota(db, "plan-owner", requestedPlan, feature, 1, NOW);
        assert.deepEqual(denied, { allowed: false, reason: "active_entitlement_required" },
          actualPlan + " entitlement must reject " + requestedPlan + " " + feature);
        assert.equal(db.writes, 0, "a denied plan mismatch must not write quota usage");
      }
    }
  }
});
