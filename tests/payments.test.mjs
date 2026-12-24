import test from "node:test";
import assert from "node:assert/strict";

function hex(bytes) {
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
}

async function sign(secret, body) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
}

class FakeD1 {
  constructor() {
    this.order = {
      id: "order-local-1", user_id: "user-1", plan_id: "individual", amount: 59900,
      currency: "INR", status: "created", provider_payment_id: null, paid_at: null
    };
    this.entitlements = new Map();
    this.events = new Set();
    this.receipts = new Map();
    this.outbox = new Map();
    this.entitlementInserts = 0;
  }

  prepare(sql) {
    const db = this;
    let values = [];
    const statement = {
      bind(...args) { values = args; return statement; },
      async first() {
        if (sql.includes("SELECT email FROM users WHERE id = ?")) return { email: "customer@example.test" };
        if (sql.includes("FROM payment_receipts WHERE provider_payment_id = ?")) return db.receipts.get(values[0]) || null;
        if (sql.includes("FROM payment_orders WHERE provider_order_id = ? AND user_id = ? AND status = 'paid'")) return db.order.status === "paid" ? { id: db.order.id, amount: db.order.amount, currency: db.order.currency, paid_at: db.order.paid_at } : null;
        if (sql.includes("FROM payment_orders WHERE provider_order_id = ? LIMIT 1")) return db.order;
        if (sql.includes("SELECT id FROM premium_entitlements WHERE provider = 'razorpay' AND provider_reference = ? LIMIT 1")) {
          const item = db.entitlements.get(values[0]);
          return item ? { id: item.id } : null;
        }
        if (sql.includes("SELECT id FROM premium_entitlements WHERE provider = 'razorpay' AND provider_reference = ? AND user_id = ?")) {
          const item = db.entitlements.get(values[0]);
          return item && item.user_id === values[1] ? { id: item.id } : null;
        }
        throw new Error("Unexpected first query: " + sql);
      },
      async run() {
        if (sql.includes("INSERT OR IGNORE INTO billing_email_outbox")) {
          if (!db.outbox.has(values[1])) db.outbox.set(values[1], {
            recipient: values[3], subject: values[4], text_body: values[5], attachments_json: values[6]
          });
          return { meta: { changes: 1 } };
        }
        if (sql.includes("INSERT OR IGNORE INTO payment_receipts")) {
          if (!db.receipts.has(values[4])) db.receipts.set(values[4], { receipt_number: values[1], amount_minor: values[6], currency: "INR", captured_at: values[8] });
          return { meta: { changes: 1 } };
        }
        if (sql.includes("INSERT OR IGNORE INTO webhook_events")) {
          const key = values[0];
          if (db.events.has(key)) return { meta: { changes: 0 } };
          db.events.add(key);
          return { meta: { changes: 1 } };
        }
        throw new Error("Unexpected run query: " + sql);
      }
    };
    statement.sql = sql;
    statement.values = () => values;
    return statement;
  }

  async batch(statements) {
    for (const statement of statements) {
      const sql = statement.sql;
      const values = statement.values();
      if (sql.includes("INSERT OR IGNORE INTO premium_entitlements")) {
        const paymentId = values[4];
        if (!this.entitlements.has(paymentId)) {
          this.entitlements.set(paymentId, {
            id: values[0], user_id: values[1], plan_id: values[6]
          });
          this.entitlementInserts++;
        }
      } else if (sql.includes("UPDATE payment_orders SET status = 'paid'")) {
        if (this.order.status === "created") {
          this.order.status = "paid";
          this.order.provider_payment_id = values[0];
          this.order.paid_at = values[1];
        }
      } else {
        throw new Error("Unexpected batch query: " + sql);
      }
    }
    return statements.map(() => ({ meta: { changes: 1 } }));
  }
}

async function deliverWebhook(db, secret, eventId = "evt_1", paymentOverrides = {}) {
  const body = JSON.stringify({
    id: eventId,
    event: "payment.captured",
    payload: {
      payment: { entity: {
        id: "pay_123", order_id: "order_123", status: "captured",
        amount: 59900, currency: "INR",
        ...paymentOverrides
      } }
    }
  });
  const signature = await sign(secret, body);
  const request = new Request("https://worker.example/api/payments/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Razorpay-Signature": signature },
    body
  });
  const { handlePaymentRequest } = await import("../worker/payments.js");
  return await handlePaymentRequest(request, {
    DB: db, RAZORPAY_WEBHOOK_SECRET: secret,
    RAZORPAY_KEY_ID: "test_key_id", RAZORPAY_KEY_SECRET: "test_key_secret"
  }, "");
}

test("Razorpay webhook rejects an invalid signature without changing payment state", async () => {
  const db = new FakeD1();
  const body = JSON.stringify({ id: "evt_bad", event: "payment.captured", payload: {} });
  const request = new Request("https://worker.example/api/payments/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Razorpay-Signature": "bad" },
    body
  });
  const { handlePaymentRequest } = await import("../worker/payments.js");
  const response = await handlePaymentRequest(request, {
    DB: db, RAZORPAY_WEBHOOK_SECRET: "webhook-test-secret"
  }, "");
  assert.equal(response.status, 400);
  assert.equal(db.order.status, "created");
  assert.equal(db.entitlements.size, 0);
});

test("Razorpay captured webhook activates one entitlement and safely accepts duplicate delivery", async () => {
  const db = new FakeD1();
  const secret = "webhook-test-secret";
  const first = await deliverWebhook(db, secret);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { received: true, duplicate: false });
  assert.equal(db.order.status, "paid");
  assert.equal(db.entitlements.size, 1);
  assert.equal(db.entitlementInserts, 1);

  const duplicate = await deliverWebhook(db, secret);
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), { received: true, duplicate: true });
  assert.equal(db.entitlements.size, 1);
  assert.equal(db.entitlementInserts, 1);
});

test("Razorpay webhook retries can recover after a temporary event-recording failure", async () => {
  const db = new FakeD1();
  const originalPrepare = db.prepare.bind(db);
  let failOnce = true;
  db.prepare = (sql) => {
    const statement = originalPrepare(sql);
    if (sql.includes("INSERT OR IGNORE INTO webhook_events") && failOnce) {
      const originalRun = statement.run;
      statement.run = async () => {
        failOnce = false;
        throw new Error("temporary database error");
      };
    }
    return statement;
  };
  const first = await deliverWebhook(db, "webhook-test-secret");
  assert.equal(first.status, 500);
  assert.equal(db.order.status, "paid");
  assert.equal(db.entitlements.size, 1);

  const retry = await deliverWebhook(db, "webhook-test-secret");
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { received: true, duplicate: false });
  assert.equal(db.entitlements.size, 1);
  assert.equal(db.entitlementInserts, 1);
});


import { getRazorpayTestCredentials } from "../worker/payments.js";

test("Razorpay credentials are trimmed and only Test Mode key IDs are accepted", () => {
  assert.deepEqual(
    getRazorpayTestCredentials({ RAZORPAY_KEY_ID: "  rzp_test_abc123  ", RAZORPAY_KEY_SECRET: " secret-value " }),
    { keyId: "rzp_test_abc123", keySecret: "secret-value" }
  );
  assert.equal(
    getRazorpayTestCredentials({ RAZORPAY_KEY_ID: "rzp_live_abc123", RAZORPAY_KEY_SECRET: "secret-value" }),
    null
  );
  assert.equal(
    getRazorpayTestCredentials({ RAZORPAY_KEY_ID: "rzp_test_abc123", RAZORPAY_KEY_SECRET: "   " }),
    null
  );
});


// Read-only credential diagnostic tests. The fake session DB only serves the
// authenticated user lookup; no payment-order or entitlement writes are used.
function diagnosticSessionEnv() {
  return {
    DB: {
      prepare(sql) {
        return {
          bind() { return this; },
          async first() {
            if (sql.includes("FROM sessions s JOIN users u")) {
              return { id: "user-1", email: "engineer@example.test", email_verified: 1 };
            }
            throw new Error("Unexpected diagnostic DB query: " + sql);
          }
        };
      }
    },
    RAZORPAY_KEY_ID: "  rzp_test_abc123  ",
    RAZORPAY_KEY_SECRET: " secret-value "
  };
}

test("read-only Razorpay diagnostic authenticates with trimmed Test credentials and creates no order", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  let requestedMethod = "";
  let authorization = "";
  globalThis.fetch = async (url, options) => {
    requestedUrl = String(url);
    requestedMethod = options.method;
    authorization = options.headers.Authorization;
    return new Response(JSON.stringify({ entity: "collection", count: 0, items: [] }), {
      status: 200, headers: { "Content-Type": "application/json" }
    });
  };
  try {
    const { handlePaymentRequest } = await import("../worker/payments.js");
    const request = new Request("https://worker.example/api/payments/diagnostics/credentials", {
      method: "GET",
      headers: { Cookie: "__Host-civilai_session=session-token" }
    });
    const response = await handlePaymentRequest(request, diagnosticSessionEnv(), "");
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.credentials_accepted, true);
    assert.equal(requestedUrl, "https://api.razorpay.com/v1/orders?count=1");
    assert.equal(requestedMethod, "GET");
    assert.equal(atob(authorization.slice("Basic ".length)), "rzp_test_abc123:secret-value");
    assert.equal(JSON.stringify(payload).includes("secret-value"), false);
    assert.equal(JSON.stringify(payload).includes("abc123"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("read-only Razorpay diagnostic reports a rejected credential pair without exposing secrets", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    error: { code: "BAD_REQUEST_ERROR", description: "The api key provided is invalid" }
  }), { status: 401, headers: { "Content-Type": "application/json" } });
  try {
    const { handlePaymentRequest } = await import("../worker/payments.js");
    const request = new Request("https://worker.example/api/payments/diagnostics/credentials", {
      method: "GET",
      headers: { Cookie: "__Host-civilai_session=session-token" }
    });
    const response = await handlePaymentRequest(request, diagnosticSessionEnv(), "");
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.credentials_accepted, false);
    assert.equal(payload.provider_status, 401);
    assert.equal(payload.provider_code, "BAD_REQUEST_ERROR");
    assert.equal(JSON.stringify(payload).includes("secret-value"), false);
    assert.equal(JSON.stringify(payload).includes("abc123"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("read-only Razorpay diagnostic requires a verified signed-in session", async () => {
  const { handlePaymentRequest } = await import("../worker/payments.js");
  const request = new Request("https://worker.example/api/payments/diagnostics/credentials", { method: "GET" });
  const response = await handlePaymentRequest(request, {
    DB: { prepare() { return { bind() { return this; }, async first() { return null; } }; } },
    RAZORPAY_KEY_ID: "rzp_test_abc123",
    RAZORPAY_KEY_SECRET: "secret-value"
  }, "");
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Verified sign-in is required." });
});


test("Razorpay captured webhook rejects an amount mismatch before granting Premium", async () => {
  const db = new FakeD1();
  const response = await deliverWebhook(db, "webhook-test-secret", "evt_wrong_amount", { amount: 1 });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "Captured payment does not match the stored order." });
  assert.equal(db.order.status, "created");
  assert.equal(db.entitlements.size, 0);
  assert.equal(db.events.size, 0);
});

test("Razorpay captured webhook rejects a currency mismatch before granting Premium", async () => {
  const db = new FakeD1();
  const response = await deliverWebhook(db, "webhook-test-secret", "evt_wrong_currency", { currency: "USD" });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "Captured payment does not match the stored order." });
  assert.equal(db.order.status, "created");
  assert.equal(db.entitlements.size, 0);
  assert.equal(db.events.size, 0);
});


class FakeRefundDb {
  constructor() {
    this.refund = {
      provider_payment_id: "pay_refund_1",
      refund_amount_minor: 25000,
      currency: "INR",
      status: "created"
    };
    this.events = new Set();
    this.updated = null;
    this.recurringRefund = null;
    this.adjustment = null;
    this.outbox = [];
    this.entitlementRefunded = false;
  }
  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async first() {
        if (sql.includes("FROM webhook_events")) return db.events.has(values[0]) ? { event_id: values[0] } : null;
        if (sql.includes("FROM payment_refund_requests")) return null;
        if (sql.includes("FROM subscription_refund_requests")) return db.recurringRefund?.provider_refund_id === values[0] ? db.recurringRefund : null;
        if (sql.includes("FROM subscription_refund_adjustments")) return db.adjustment?.refund_id === values[0] ? db.adjustment : null;
        if (sql.includes("SELECT email FROM users")) return { email: "customer@example.test" };
        if (sql.includes("SELECT plan_id FROM razorpay_subscriptions")) return { plan_id: "individual" };
        if (sql.includes("FROM billing_refunds")) return values[0] === "rfnd_1" ? db.refund : null;
        throw new Error("Unexpected first query: " + sql);
      },
      async run() {
        if (sql.includes("UPDATE subscription_refund_requests")) {
          db.recurringRefund.status = values[0];
          return { meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE premium_entitlements SET status = 'refunded'")) {
          db.entitlementRefunded = true;
          return { meta: { changes: 1 } };
        }
        if (sql.includes("INSERT OR IGNORE INTO subscription_refund_adjustments")) {
          if (!db.adjustment) db.adjustment = { statement_number: values[1], refund_id: values[2], user_id: values[3], provider_payment_id: values[4], amount_minor: values[5], currency: "INR", processed_at: values[6] };
          return { meta: { changes: 1 } };
        }
        if (sql.includes("INSERT OR IGNORE INTO billing_email_outbox")) {
          db.outbox.push({ event_key: values[1], recipient: values[3], subject: values[4], attachments_json: values[6] });
          return { meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE billing_refunds")) {
          db.updated = { status: values[0], refund_id: values[3] };
          db.refund.status = values[0];
          return { meta: { changes: 1 } };
        }
        if (sql.includes("INSERT OR IGNORE INTO webhook_events")) {
          const existed = db.events.has(values[0]);
          db.events.add(values[0]);
          return { meta: { changes: existed ? 0 : 1 } };
        }
        throw new Error("Unexpected run query: " + sql);
      }
    };
  }
}

async function deliverRefundWebhook(db, secret, eventId, refundOverrides = {}, eventType = "refund.processed") {
  const body = JSON.stringify({
    id: eventId,
    event: eventType,
    payload: { refund: { entity: {
      id: "rfnd_1", payment_id: "pay_refund_1", amount: 25000,
      currency: "INR", status: "processed", ...refundOverrides
    } } }
  });
  const signature = await sign(secret, body);
  const request = new Request("https://worker.example/api/payments/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Razorpay-Signature": signature },
    body
  });
  const { handlePaymentRequest } = await import("../worker/payments.js");
  return handlePaymentRequest(request, { DB: db, RAZORPAY_WEBHOOK_SECRET: secret }, "");
}

test("Razorpay refund.processed webhook reconciles only the matching local refund", async () => {
  const db = new FakeRefundDb();
  const response = await deliverRefundWebhook(db, "webhook-test-secret", "evt_refund_processed");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { received: true, handled: true, duplicate: false, status: "processed" });
  assert.equal(db.refund.status, "processed");
  assert.equal(db.events.has("evt_refund_processed"), true);
});

test("Razorpay refund webhook rejects a payment or amount mismatch without updating refund", async () => {
  const db = new FakeRefundDb();
  const response = await deliverRefundWebhook(db, "webhook-test-secret", "evt_refund_mismatch", { amount: 1 });
  assert.equal(response.status, 500);
  assert.equal(db.refund.status, "created");
  assert.equal(db.events.size, 0);
});

test("Razorpay refund webhook ignores refunds not recorded in the local ledger", async () => {
  const db = new FakeRefundDb();
  const originalPrepare = db.prepare.bind(db);
  db.prepare = sql => {
    const statement = originalPrepare(sql);
    if (sql.includes("FROM billing_refunds")) {
      return { bind() { return this; }, async first() { return null; } };
    }
    return statement;
  };
  const response = await deliverRefundWebhook(db, "webhook-test-secret", "evt_unknown_refund");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { received: true, handled: true, ignored: true, reason: "unknown_refund" });
  assert.equal(db.events.size, 0);
});

test("Razorpay refund webhook duplicate delivery is idempotent", async () => {
  const db = new FakeRefundDb();
  db.events.add("evt_refund_duplicate");
  const response = await deliverRefundWebhook(db, "webhook-test-secret", "evt_refund_duplicate");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { received: true, handled: true, duplicate: true });
  assert.equal(db.updated, null);
});


test("recurring refund webhook creates one adjustment statement, revokes paid cycle and queues PDF email", async () => {
  const db = new FakeRefundDb();
  db.recurringRefund = {
    id: "local-sub-refund-1", provider_subscription_id: "sub_test_1",
    user_id: "user-1", provider_payment_id: "pay_refund_1",
    amount_minor: 25000, currency: "INR", status: "created",
    provider_refund_id: "rfnd_1"
  };
  const response = await deliverRefundWebhook(db, "webhook-test-secret", "evt_recurring_refund");
  assert.equal(response.status, 200);
  assert.equal(db.recurringRefund.status, "processed");
  assert.equal(db.entitlementRefunded, true);
  assert.ok(db.adjustment.statement_number.startsWith("CIVIL-SRA-"));
  assert.equal(db.adjustment.amount_minor, 25000);
  assert.equal(db.outbox.length, 1);
  const attachment = JSON.parse(db.outbox[0].attachments_json)[0];
  assert.ok(attachment.filename.endsWith(".pdf"));
  assert.ok(atob(attachment.content).includes("NOT A TAX CREDIT NOTE"));
});

test("duplicate recurring refund webhook does not create a second statement or email", async () => {
  const db = new FakeRefundDb();
  db.recurringRefund = {
    id: "local-sub-refund-1", provider_subscription_id: "sub_test_1",
    user_id: "user-1", provider_payment_id: "pay_refund_1",
    amount_minor: 25000, currency: "INR", status: "created",
    provider_refund_id: "rfnd_1"
  };
  const first = await deliverRefundWebhook(db, "webhook-test-secret", "evt_recurring_refund_duplicate");
  const duplicate = await deliverRefundWebhook(db, "webhook-test-secret", "evt_recurring_refund_duplicate");
  assert.equal(first.status, 200);
  assert.equal(duplicate.status, 200);
  assert.equal(db.outbox.length, 1);
  assert.ok(db.adjustment.statement_number);
});
