/**
 * CIVIL AI Premium plan catalogue and monthly usage foundation.
 * Prices are proposals; payment activation remains controlled by verified server-side events.
 */

export const PLAN_CATALOG = {
  individual: {
    id: "individual",
    name: "Individual",
    price: { INR: 599, USD: 12.99 },
    interval: "month",
    seats: 1,
    quotas: {
      boq_generations: 1,
      report_generations: 1,
      mix_designs: 2,
      takeoff_pages: 10,
      cost_estimates: 1,
      structural_runs: 1,
      active_projects: 1
    }
  },
  professional: {
    id: "professional",
    name: "Professional",
    price: { INR: 1299, USD: 24.99 },
    interval: "month",
    seats: 1,
    quotas: {
      boq_generations: 3,
      report_generations: 2,
      mix_designs: 5,
      takeoff_pages: 50,
      cost_estimates: 3,
      structural_runs: 3,
      active_projects: 3
    }
  },
  team: {
    id: "team",
    name: "Engineering Team",
    price: { INR: 2999, USD: 59.99 },
    interval: "month",
    seats: 5,
    quotas: {
      boq_generations: 10,
      report_generations: 6,
      mix_designs: 15,
      takeoff_pages: 150,
      cost_estimates: 10,
      structural_runs: 10,
      active_projects: 10
    }
  }
};

const METERED_FEATURES = new Set([
  "boq_generations",
  "report_generations",
  "mix_designs",
  "takeoff_pages",
  "cost_estimates",
  "structural_runs",
  "report_generations",
  "cost_estimates"
]);

function monthKey(nowSeconds) {
  return new Date(nowSeconds * 1000).toISOString().slice(0, 7);
}

export async function readPremiumUsage(db, userId, nowSeconds = Math.floor(Date.now() / 1000)) {
  const entitlement = await db.prepare(
    "SELECT plan_id FROM premium_entitlements WHERE user_id = ? AND status = 'active' AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY starts_at DESC LIMIT 1"
  ).bind(userId, nowSeconds, nowSeconds).first();

  const plan = entitlement?.plan_id ? PLAN_CATALOG[entitlement.plan_id] : null;
  if (!plan) return { error: "plan_not_configured" };

  const period = monthKey(nowSeconds);
  const result = await db.prepare(
    "SELECT feature_key, used_count FROM premium_usage WHERE user_id = ? AND period_key = ?"
  ).bind(userId, period).all();
  const used = new Map((result?.results || []).map(row => [row.feature_key, Number(row.used_count) || 0]));

  const usage = {};
  for (const [feature, limit] of Object.entries(plan.quotas)) {
    const isMetered = METERED_FEATURES.has(feature);
    const count = isMetered ? (used.get(feature) || 0) : null;
    usage[feature] = {
      limit,
      used: count,
      remaining: isMetered ? Math.max(0, limit - count) : null,
      tracking: isMetered ? "monthly" : "active-project counter not connected yet"
    };
  }

  return {
    plan: { id: plan.id, name: plan.name, seats: plan.seats, price: plan.price, interval: plan.interval },
    period,
    usage
  };
}

/**
 * Atomic monthly quota increment for future Premium tool handlers.
 * This is intentionally an internal helper, not a public API route.
 */
export async function consumePremiumQuota(db, userId, planId, feature, amount = 1, nowSeconds = Math.floor(Date.now() / 1000)) {
  const plan = PLAN_CATALOG[planId];
  if (!plan || !METERED_FEATURES.has(feature)) return { allowed: false, reason: "invalid_feature" };
  if (!Number.isInteger(amount) || amount < 1 || amount > (feature === "takeoff_pages" ? 30 : 1)) {
    return { allowed: false, reason: "invalid_amount" };
  }

  const entitlement = await db.prepare(
    "SELECT plan_id FROM premium_entitlements WHERE user_id = ? AND status = 'active' AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY starts_at DESC LIMIT 1"
  ).bind(userId, nowSeconds, nowSeconds).first();
  if (!entitlement || entitlement.plan_id !== planId) {
    return { allowed: false, reason: "active_entitlement_required" };
  }

  const limit = plan.quotas[feature];
  const period = monthKey(nowSeconds);
  const row = await db.prepare(
    "INSERT INTO premium_usage (user_id, feature_key, period_key, used_count, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, feature_key, period_key) DO UPDATE SET used_count = premium_usage.used_count + excluded.used_count, updated_at = excluded.updated_at WHERE premium_usage.used_count + excluded.used_count <= ? RETURNING used_count"
  ).bind(userId, feature, period, amount, nowSeconds, limit).first();

  if (!row) {
    const current = await db.prepare(
      "SELECT used_count FROM premium_usage WHERE user_id = ? AND feature_key = ? AND period_key = ?"
    ).bind(userId, feature, period).first();
    return { allowed: false, reason: "quota_exceeded", limit, used: Number(current?.used_count || 0), period };
  }
  return { allowed: true, limit, used: Number(row.used_count), remaining: Math.max(0, limit - Number(row.used_count)), period };
}
