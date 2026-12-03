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
      user_id: "user-1", plan_id: "individual", amount: 59900,
      currency: "INR", status: "created", provider_payment_id: null
    };
    this.entitlements = new Map();
    this.events = new Set();
    this.entitlementInserts = 0;
  }

  prepare(sql) {
    const db = this;
    let values = [];
    const statement = {
      bind(...args) { values = args; return statement; },
      async first() {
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
        }
      } else {
        throw new Error("Unexpected batch query: " + sql);
      }
    }
    return statements.map(() => ({ meta: { changes: 1 } }));
  }
}

async function deliverWebhook(db, secret, eventId = "evt_1") {
  const body = JSON.stringify({
    id: eventId,
    event: "payment.captured",
    payload: {
      payment: { entity: {
        id: "pay_123", order_id: "order_123", status: "captured",
        amount: 59900, currency: "INR"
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


import { diagnoseRazorpayCredentials } from "../worker/payments.js";

test("read-only Razorpay credential diagnostic accepts valid Test Mode credentials without creating an order", async () => {
  const originalFetch = globalThis.fetch;
  let calledUrl = "";
  let calledMethod = "";
  try {
    globalThis.fetch = async (url, options) => {
      calledUrl = String(url);
      calledMethod = options.method;
      return new Response(JSON.stringify({ items: [] }), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    };
    const result = await diagnoseRazorpayCredentials({
      RAZORPAY_KEY_ID: "rzp_test_example123",
      RAZORPAY_KEY_SECRET: "test-secret"
    });
    assert.deepEqual(result, { ok: true, status: 200, code: "authentication_accepted" });
    assert.equal(calledUrl, "https://api.razorpay.com/v1/orders?count=1");
    assert.equal(calledMethod, "GET");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("read-only Razorpay credential diagnostic reports rejected credentials without exposing them", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({
      error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" }
    }), { status: 401, headers: { "Content-Type": "application/json" } });
    const result = await diagnoseRazorpayCredentials({
      RAZORPAY_KEY_ID: "rzp_test_example123",
      RAZORPAY_KEY_SECRET: "test-secret"
    });
    assert.deepEqual(result, { ok: false, status: 401, code: "BAD_REQUEST_ERROR" });
    assert.equal(JSON.stringify(result).includes("test-secret"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("read-only Razorpay credential diagnostic rejects missing or live credentials without making a request", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  try {
    globalThis.fetch = async () => { called = true; throw new Error("must not call provider"); };
    const result = await diagnoseRazorpayCredentials({
      RAZORPAY_KEY_ID: "rzp_live_example123",
      RAZORPAY_KEY_SECRET: "test-secret"
    });
    assert.deepEqual(result, { ok: false, status: null, code: "credentials_missing_or_invalid" });
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


import { handlePaymentRequest } from "../worker/payments.js";

test("credential diagnostic rejects requests outside the CIVIL AI Pages origin", async () => {
  const request = new Request("https://worker.example/api/payments/diagnostic", {
    method: "POST",
    headers: { Origin: "https://attacker.example" }
  });
  const response = await handlePaymentRequest(request, {}, "https://attacker.example");
  assert.equal(response.status, 403);
});

test("credential diagnostic requires a verified signed-in session", async () => {
  const db = {
    prepare() {
      return {
        bind() { return this; },
        async first() { return null; }
      };
    }
  };
  const request = new Request("https://worker.example/api/payments/diagnostic", {
    method: "POST",
    headers: { Origin: "https://civil-ai.pages.dev" }
  });
  const response = await handlePaymentRequest(request, { DB: db }, "https://civil-ai.pages.dev");
  assert.equal(response.status, 401);
});
