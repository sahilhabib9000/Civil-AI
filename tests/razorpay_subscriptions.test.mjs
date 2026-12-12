import test from "node:test";
import assert from "node:assert/strict";
import { handleSubscriptionWebhookEvent } from "../worker/razorpay-subscriptions.js";

class SubscriptionDb {
  constructor() {
    this.subscription = {
      id: "local-1", user_id: "user-1", plan_id: "individual",
      provider_plan_id: "plan_test_1"
    };
    this.events = new Set();
    this.entitlements = new Map();
    this.updated = null;
    this.lastEventCreatedAt = null;
    this.cancelAtCycleEnd = 0;
  }
  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async first() {
        if (sql.includes("FROM razorpay_subscriptions WHERE provider_subscription_id")) return { ...db.subscription, last_event_created_at: db.lastEventCreatedAt };
        if (sql.includes("FROM webhook_events")) {
          return db.events.has(values[0]) ? { event_id: values[0] } : null;
        }
        throw new Error("Unexpected first query: " + sql);
      },
      async run() {
        if (sql.includes("INSERT OR IGNORE INTO premium_entitlements")) {
          const reference = values[4];
          if (!db.entitlements.has(reference)) db.entitlements.set(reference, {
            user_id: values[1], starts_at: values[2], expires_at: values[3], plan_id: values[6]
          });
          return { meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE razorpay_subscriptions SET status")) {
          const incoming = values[6];
          if (db.lastEventCreatedAt === null || incoming >= db.lastEventCreatedAt) {
            db.cancelAtCycleEnd = values[4] === null ? db.cancelAtCycleEnd : values[4];
            db.updated = {
              status: values[0], current_start: values[2], current_end: values[3],
              cancel_at_cycle_end: db.cancelAtCycleEnd, last_payment_id: values[5]
            };
            db.lastEventCreatedAt = incoming;
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
        if (sql.includes("INSERT OR IGNORE INTO webhook_events")) {
          const id = values[0];
          const existed = db.events.has(id);
          db.events.add(id);
          return { meta: { changes: existed ? 0 : 1 } };
        }
        throw new Error("Unexpected run query: " + sql);
      }
    };
  }
}

function event(type, overrides = {}) {
  return {
    id: overrides.id || "evt_" + type,
    created_at: overrides.created_at ?? 1800000000,
    event: type,
    payload: {
      subscription: { entity: {
        id: "sub_test_1", status: "active", current_start: 1800000000,
        current_end: 1802592000, cancel_at_cycle_end: false, ...overrides.subscription
      } },
      ...(overrides.payment ? { payment: { entity: overrides.payment } } : {})
    }
  };
}

test("subscription.activated updates subscription state but does not grant unpaid Premium access", async () => {
  const db = new SubscriptionDb();
  const result = await handleSubscriptionWebhookEvent(db, event("subscription.activated"));
  assert.equal(result.handled, true);
  assert.equal(result.status, "active");
  assert.equal(db.entitlements.size, 0);
  assert.equal(db.events.size, 1);
  assert.equal(db.updated.status, "active");
});

test("duplicate subscription webhook does not create duplicate entitlement", async () => {
  const db = new SubscriptionDb();
  const message = event("subscription.activated");
  await handleSubscriptionWebhookEvent(db, message);
  const duplicate = await handleSubscriptionWebhookEvent(db, message);
  assert.equal(duplicate.duplicate, true);
  assert.equal(db.entitlements.size, 0);
});

test("subscription.charged requires a captured matching INR plan payment", async () => {
  const db = new SubscriptionDb();
  const message = event("subscription.charged", {
    payment: {
      id: "pay_test_1", status: "captured", subscription_id: "sub_test_1",
      amount: 59900, currency: "INR"
    }
  });
  const result = await handleSubscriptionWebhookEvent(db, message);
  assert.equal(result.status, "active");
  assert.equal(db.entitlements.size, 1);
  assert.equal(db.entitlements.get("pay_test_1").plan_id, "individual");
});

test("subscription.charged rejects amount or currency mismatch", async () => {
  const db = new SubscriptionDb();
  const message = event("subscription.charged", {
    payment: {
      id: "pay_bad", status: "captured", subscription_id: "sub_test_1",
      amount: 1, currency: "USD"
    }
  });
  await assert.rejects(() => handleSubscriptionWebhookEvent(db, message), /subscription_charge_does_not_match_plan/);
  assert.equal(db.entitlements.size, 0);
  assert.equal(db.events.size, 0);
});


test("subscription.charged rejects a missing subscription linkage", async () => {
  const db = new SubscriptionDb();
  const message = event("subscription.charged", {
    payment: { id: "pay_unlinked", status: "captured", amount: 59900, currency: "INR" }
  });
  await assert.rejects(() => handleSubscriptionWebhookEvent(db, message), /subscription_charge_does_not_match_plan/);
  assert.equal(db.entitlements.size, 0);
  assert.equal(db.events.size, 0);
});

test("subscription.charged rejects a payment linked to another subscription", async () => {
  const db = new SubscriptionDb();
  const message = event("subscription.charged", {
    payment: {
      id: "pay_wrong_sub", status: "captured", subscription_id: "sub_other",
      amount: 59900, currency: "INR"
    }
  });
  await assert.rejects(() => handleSubscriptionWebhookEvent(db, message), /subscription_charge_does_not_match_plan/);
  assert.equal(db.entitlements.size, 0);
  assert.equal(db.events.size, 0);
});

test("unknown subscription events are ignored", async () => {
  const db = new SubscriptionDb();
  const result = await handleSubscriptionWebhookEvent(db, event("subscription.unknown"));
  assert.deepEqual(result, { handled: false });
});


test("older delayed webhook cannot regress a newer subscription state", async () => {
  const db = new SubscriptionDb();
  const charged = event("subscription.charged", {
    created_at: 1800000100,
    payment: {
      id: "pay_ordered", status: "captured", subscription_id: "sub_test_1",
      amount: 59900, currency: "INR"
    }
  });
  await handleSubscriptionWebhookEvent(db, charged);
  const delayedHalted = event("subscription.halted", {
    id: "evt_old_halted", created_at: 1800000000,
    subscription: { status: "halted" }
  });
  await handleSubscriptionWebhookEvent(db, delayedHalted);
  assert.equal(db.updated.status, "active");
  assert.equal(db.entitlements.size, 1);
  assert.equal(db.lastEventCreatedAt, 1800000100);
});


test("subscription webhook without cancellation field preserves scheduled cancellation", async () => {
  const db = new SubscriptionDb();
  await handleSubscriptionWebhookEvent(db, event("subscription.updated", {
    id: "evt_cancel_scheduled", created_at: 1800000001,
    subscription: { cancel_at_cycle_end: true }
  }));
  await handleSubscriptionWebhookEvent(db, event("subscription.charged", {
    id: "evt_charge_after_cancel", created_at: 1800000002,
    subscription: { cancel_at_cycle_end: undefined },
    payment: {
      id: "pay_after_cancel", status: "captured", subscription_id: "sub_test_1",
      amount: 59900, currency: "INR"
    }
  }));
  assert.equal(db.updated.cancel_at_cycle_end, 1);
});

test("failed renewal halted event never grants a new Premium entitlement", async () => {
  const db = new SubscriptionDb();
  const result = await handleSubscriptionWebhookEvent(db, event("subscription.halted", {
    id: "evt_failed_renewal", created_at: 1800000200,
    subscription: { status: "halted" }
  }));
  assert.equal(result.status, "halted");
  assert.equal(db.entitlements.size, 0);
  assert.equal(db.updated.status, "halted");
});

test("stale captured-charge webhook after a newer failed renewal is ignored before entitlement grant", async () => {
  const db = new SubscriptionDb();
  await handleSubscriptionWebhookEvent(db, event("subscription.halted", {
    id: "evt_newer_halted", created_at: 1800000300,
    subscription: { status: "halted" }
  }));
  const staleCharge = event("subscription.charged", {
    id: "evt_older_charge", created_at: 1800000200,
    payment: {
      id: "pay_stale_cycle", status: "captured", subscription_id: "sub_test_1",
      amount: 59900, currency: "INR"
    }
  });
  const result = await handleSubscriptionWebhookEvent(db, staleCharge);
  assert.equal(result.ignored, true);
  assert.equal(result.reason, "stale_event");
  assert.equal(db.entitlements.size, 0);
  assert.equal(db.updated.status, "halted");
  assert.equal(db.events.has("evt_older_charge"), true);
});

test("newer successful renewal after a failed renewal can grant its paid period", async () => {
  const db = new SubscriptionDb();
  await handleSubscriptionWebhookEvent(db, event("subscription.halted", {
    id: "evt_failed_first", created_at: 1800000200,
    subscription: { status: "halted" }
  }));
  const recoveredCharge = event("subscription.charged", {
    id: "evt_recovered_charge", created_at: 1800000300,
    payment: {
      id: "pay_recovered", status: "captured", subscription_id: "sub_test_1",
      amount: 59900, currency: "INR"
    }
  });
  const result = await handleSubscriptionWebhookEvent(db, recoveredCharge);
  assert.equal(result.status, "active");
  assert.equal(db.entitlements.size, 1);
  assert.equal(db.entitlements.has("pay_recovered"), true);
});


// Entitlement access is time-bounded independently of the provider subscription
// status. This mirrors the production query used by Premium usage authorization.
import { readPremiumUsage } from "../worker/premium.js";

function entitlementDb(rows) {
  return {
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async first() {
          if (!sql.includes("FROM premium_entitlements")) throw new Error("Unexpected first query: " + sql);
          const [userId, nowStart, nowEnd] = values;
          return rows
            .filter(row => row.user_id === userId && row.status === "active" &&
              row.starts_at <= nowStart && (row.expires_at === null || row.expires_at > nowEnd))
            .sort((a, b) => b.starts_at - a.starts_at)[0] || null;
        },
        async all() {
          if (!sql.includes("FROM premium_usage")) throw new Error("Unexpected all query: " + sql);
          return { results: [] };
        }
      };
    }
  };
}

test("expired subscription entitlement grants no Premium usage or quota", async () => {
  const now = 1800001000;
  const result = await readPremiumUsage(entitlementDb([{
    user_id: "user-1", status: "active", plan_id: "individual",
    starts_at: now - 30 * 86400, expires_at: now
  }]), "user-1", now);
  assert.deepEqual(result, { error: "plan_not_configured" });
});

test("future-dated entitlement cannot grant Premium access before its paid period starts", async () => {
  const now = 1800001000;
  const result = await readPremiumUsage(entitlementDb([{
    user_id: "user-1", status: "active", plan_id: "professional",
    starts_at: now + 60, expires_at: now + 30 * 86400
  }]), "user-1", now);
  assert.deepEqual(result, { error: "plan_not_configured" });
});

test("downgrade to a lower active plan uses only the downgraded plan quotas", async () => {
  const now = 1800001000;
  const result = await readPremiumUsage(entitlementDb([
    { user_id: "user-1", status: "active", plan_id: "team",
      starts_at: now - 60 * 86400, expires_at: now },
    { user_id: "user-1", status: "active", plan_id: "individual",
      starts_at: now - 10, expires_at: now + 30 * 86400 }
  ]), "user-1", now);
  assert.equal(result.plan.id, "individual");
  assert.equal(result.usage.boq_generations.limit, 1);
  assert.equal(result.usage.takeoff_pages.limit, 10);
  assert.equal(result.usage.structural_runs.limit, 1);
});

test("failed renewal does not extend the previous paid entitlement", async () => {
  const now = 1800001000;
  const db = new SubscriptionDb();
  await handleSubscriptionWebhookEvent(db, event("subscription.halted", {
    id: "evt_renewal_failure_no_extension", created_at: now,
    subscription: { status: "halted", current_end: now }
  }));
  const result = await readPremiumUsage(entitlementDb([{
    user_id: "user-1", status: "active", plan_id: "individual",
    starts_at: now - 30 * 86400, expires_at: now
  }]), "user-1", now);
  assert.deepEqual(result, { error: "plan_not_configured" });
  assert.equal(db.entitlements.size, 0);
});
