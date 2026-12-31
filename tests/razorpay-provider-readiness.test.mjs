import test from "node:test";
import assert from "node:assert/strict";
import { handleSubscriptionRequest } from "../worker/razorpay-subscriptions.js";
import { handleRefundRequest } from "../worker/refunds.js";
import { handlePaymentRequest } from "../worker/payments.js";

const SESSION = "__Host-civilai_session=provider-readiness-session";
const TEST_ENV = {
  RAZORPAY_KEY_ID: "rzp_test_Abc123",
  RAZORPAY_KEY_SECRET: "test_secret_value",
  RAZORPAY_WEBHOOK_SECRET: "test_webhook_secret",
  ADMIN_EMAILS: "owner@example.test"
};

function makeSessionRequest(url, body) {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: SESSION },
    body: JSON.stringify(body)
  });
}

class CancellationDb {
  constructor({ subscription = { status: "active" } } = {}) {
    this.subscription = subscription;
    this.user = { id: "owner-1", email: "owner@example.test", email_verified: 1 };
    this.updated = null;
  }
  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async first() {
        if (sql.includes("FROM sessions s JOIN users u")) return db.user;
        if (sql.includes("FROM razorpay_subscriptions WHERE provider_subscription_id = ? AND user_id = ?")) {
          return db.subscription;
        }
        throw new Error("Unexpected cancellation query: " + sql);
      },
      async run() {
        if (sql.includes("UPDATE razorpay_subscriptions SET status")) {
          db.updated = { values, sql };
          return { meta: { changes: 1 } };
        }
        throw new Error("Unexpected cancellation write: " + sql);
      }
    };
  }
}

class RefundDb {
  constructor() {
    this.user = { id: "owner-1", email: "owner@example.test", email_verified: 1 };
    this.refundRequest = null;
    this.webhookEvents = new Set();
    this.entitlementRefunded = false;
    this.paymentOrder = {
      id: "order-local-1", user_id: "customer-1", amount: 59900,
      currency: "INR", status: "paid"
    };
  }
  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async first() {
        if (sql.includes("FROM sessions s JOIN users u")) return db.user;
        if (sql.includes("FROM payment_refund_requests WHERE provider_payment_id = ? OR request_key = ?")) return null;
        if (sql.includes("FROM subscription_refund_requests WHERE provider_payment_id = ? OR request_key = ?")) return null;
        if (sql.includes("FROM payment_orders WHERE provider_payment_id = ?")) {
          return { ...db.paymentOrder, provider_payment_id: values[0] };
        }
        if (sql.includes("SELECT event_id FROM webhook_events")) {
          return db.webhookEvents.has(values[0]) ? { event_id: values[0] } : null;
        }
        if (sql.includes("SELECT provider_payment_id, amount_minor, currency, status, user_id FROM payment_refund_requests")) {
          return db.refundRequest;
        }
        if (sql.includes("SELECT provider_payment_id, amount_minor, currency, status, user_id, id, provider_subscription_id FROM subscription_refund_requests")) return null;
        throw new Error("Unexpected refund query: " + sql);
      },
      async run() {
        if (sql.includes("INSERT INTO payment_refund_requests")) {
          db.refundRequest = {
            id: values[0], user_id: values[1], provider_payment_id: values[3],
            provider_refund_id: null, request_key: values[4],
            amount_minor: values[5], currency: "INR", status: "requested"
          };
          return { meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE payment_refund_requests SET provider_refund_id")) {
          Object.assign(db.refundRequest, {
            provider_refund_id: values[0], status: values[1]
          });
          return { meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE payment_refund_requests SET status = ?")) {
          db.refundRequest.status = values[0];
          return { meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE premium_entitlements SET status = 'refunded'")) {
          db.entitlementRefunded = true;
          return { meta: { changes: 1 } };
        }
        if (sql.includes("INSERT OR IGNORE INTO webhook_events")) {
          const [eventId] = values;
          const existed = db.webhookEvents.has(eventId);
          db.webhookEvents.add(eventId);
          return { meta: { changes: existed ? 0 : 1 } };
        }
        throw new Error("Unexpected refund write: " + sql);
      }
    };
  }
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
}

test("subscription cancellation requests cycle-end cancellation using Test Mode only", async () => {
  const db = new CancellationDb();
  const originalFetch = globalThis.fetch;
  let call;
  globalThis.fetch = async (url, options) => {
    call = { url: String(url), options };
    return new Response(JSON.stringify({
      id: "sub_test_123", status: "active",
      current_start: 1800000000, current_end: 1802592000
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await handleSubscriptionRequest(
      makeSessionRequest("https://worker.example/api/payments/subscription/cancel", {
        subscription_id: "sub_test_123"
      }),
      { ...TEST_ENV, DB: db }, ""
    );
    assert.equal(response.status, 200);
    assert.equal(call.url, "https://api.razorpay.com/v1/subscriptions/sub_test_123/cancel");
    assert.equal(call.options.method, "POST");
    assert.deepEqual(JSON.parse(call.options.body), { cancel_at_cycle_end: true });
    assert.equal(call.options.headers.Authorization, "Basic " + btoa("rzp_test_Abc123:test_secret_value"));
    const payload = await response.json();
    assert.equal(payload.cancelled, true);
    assert.equal(payload.cancel_at_cycle_end, true);
    assert.equal(db.updated.sql.includes("cancel_at_cycle_end = 1"), true);
    assert.equal(db.updated.values[0], "active");
    assert.ok(Number.isSafeInteger(db.updated.values[1]) && db.updated.values[1] > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("subscription cancellation does not call Razorpay for a subscription owned by another account", async () => {
  const db = new CancellationDb({ subscription: null });
  const originalFetch = globalThis.fetch;
  let providerCalled = false;
  globalThis.fetch = async () => { providerCalled = true; throw new Error("must not call provider"); };
  try {
    const response = await handleSubscriptionRequest(
      makeSessionRequest("https://worker.example/api/payments/subscription/cancel", {
        subscription_id: "sub_test_123"
      }),
      { ...TEST_ENV, DB: db }, ""
    );
    assert.equal(response.status, 404);
    assert.equal(providerCalled, false);
    assert.equal(db.updated, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("full refund sends the exact captured INR amount to Razorpay Test Mode with an idempotency key", async () => {
  const db = new RefundDb();
  const originalFetch = globalThis.fetch;
  let call;
  globalThis.fetch = async (url, options) => {
    call = { url: String(url), options };
    return new Response(JSON.stringify({
      id: "rfnd_test_123", payment_id: "pay_test123", amount: 59900, currency: "INR", status: "created"
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await handleRefundRequest(
      makeSessionRequest("https://worker.example/api/payments/refund", {
        payment_id: "pay_test123", request_key: "refund_test_request_1234", reason: "test validation"
      }),
      { ...TEST_ENV, DB: db }, ""
    );
    assert.equal(response.status, 201);
    assert.equal(call.url, "https://api.razorpay.com/v1/payments/pay_test123/refund");
    assert.equal(call.options.method, "POST");
    assert.equal(call.options.headers.Authorization, "Basic " + btoa("rzp_test_Abc123:test_secret_value"));
    assert.equal(call.options.headers["Idempotency-Key"], "civil-ai-refund-refund_test_request_1234");
    const requestBody = JSON.parse(call.options.body);
    assert.equal(requestBody.amount, 59900);
    assert.equal(db.refundRequest.provider_refund_id, "rfnd_test_123");
    assert.equal(db.refundRequest.status, "created");
    const payload = await response.json();
    assert.equal(payload.mode, "test");
    assert.equal(payload.amount_minor, 59900);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("refund webhook rejects an invalid signature without changing the refund ledger", async () => {
  const db = new RefundDb();
  db.refundRequest = {
    provider_payment_id: "pay_test123", amount_minor: 59900,
    currency: "INR", status: "created", provider_refund_id: "rfnd_test_123", user_id: "customer-1"
  };
  const body = JSON.stringify({
    id: "evt_refund_bad_sig", event: "refund.processed",
    payload: { refund: { entity: {
      id: "rfnd_test_123", payment_id: "pay_test123",
      amount: 59900, currency: "INR"
    } } }
  });
  const response = await handlePaymentRequest(new Request("https://worker.example/api/payments/webhook", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Razorpay-Signature": "invalid" }, body
  }), { DB: db, RAZORPAY_WEBHOOK_SECRET: TEST_ENV.RAZORPAY_WEBHOOK_SECRET }, "");
  assert.equal(response.status, 400);
  assert.equal(db.refundRequest.status, "created");
  assert.equal(db.webhookEvents.size, 0);
  assert.equal(db.entitlementRefunded, false);
});

test("valid signed refund webhook reconciles the matching refund once and ignores replay", async () => {
  const db = new RefundDb();
  db.refundRequest = {
    provider_payment_id: "pay_test123", amount_minor: 59900,
    currency: "INR", status: "created", provider_refund_id: "rfnd_test_123", user_id: "customer-1"
  };
  const body = JSON.stringify({
    id: "evt_refund_processed", event: "refund.processed",
    payload: { refund: { entity: {
      id: "rfnd_test_123", payment_id: "pay_test123",
      amount: 59900, currency: "INR"
    } } }
  });
  const signature = await hmac(TEST_ENV.RAZORPAY_WEBHOOK_SECRET, body);
  const deliver = () => handlePaymentRequest(new Request("https://worker.example/api/payments/webhook", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Razorpay-Signature": signature }, body
  }), { DB: db, RAZORPAY_WEBHOOK_SECRET: TEST_ENV.RAZORPAY_WEBHOOK_SECRET }, "");
  const first = await deliver();
  assert.equal(first.status, 200);
  assert.equal(db.refundRequest.status, "processed");
  assert.equal(db.entitlementRefunded, true);
  assert.equal(db.webhookEvents.size, 1);
  const replay = await deliver();
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).duplicate, true);
  assert.equal(db.webhookEvents.size, 1);
});
