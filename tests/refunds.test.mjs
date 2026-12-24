import test from "node:test";
import assert from "node:assert/strict";
import { handleRefundRequest } from "../worker/refunds.js";

function envFor(user = null) {
  return {
    ADMIN_EMAILS: "owner@example.test",
    RAZORPAY_KEY_ID: "rzp_test_abc123",
    RAZORPAY_KEY_SECRET: "test_secret",
    DB: {
      prepare(sql) {
        return {
          bind() { return this; },
          async first() {
            if (sql.includes("FROM sessions s JOIN users u")) return user;
            if (sql.includes("FROM payment_refund_requests")) return null;
            if (sql.includes("FROM subscription_refund_requests")) return null;
            throw new Error("Unexpected query: " + sql);
          }
        };
      }
    }
  };
}

test("refund endpoint requires verified administrator access", async () => {
  const request = new Request("https://worker.example/api/payments/refund", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ payment_id: "pay_123", request_key: "request_key_123456" })
  });
  const response = await handleRefundRequest(request, envFor({
    id: "user-1", email: "customer@example.test", email_verified: 1
  }), "");
  assert.equal(response.status, 403);
});

test("refund endpoint rejects unverified accounts", async () => {
  const request = new Request("https://worker.example/api/payments/refund", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ payment_id: "pay_123", request_key: "request_key_123456" })
  });
  const response = await handleRefundRequest(request, envFor({
    id: "admin-1", email: "owner@example.test", email_verified: 0
  }), "");
  assert.equal(response.status, 403);
});

test("refund endpoint requires Test Mode credentials", async () => {
  const env = envFor({ id: "admin-1", email: "owner@example.test", email_verified: 1 });
  env.RAZORPAY_KEY_ID = "rzp_live_abc123";
  const request = new Request("https://worker.example/api/payments/refund", {
    method: "POST", headers: { "Content-Type": "application/json", "Cookie": "__Host-civilai_session=test-session-token" },
    body: JSON.stringify({ payment_id: "pay_123", request_key: "request_key_123456" })
  });
  const response = await handleRefundRequest(request, env, "");
  assert.equal(response.status, 503);
});

test("refund endpoint rejects malformed payment and idempotency identifiers", async () => {
  const request = new Request("https://worker.example/api/payments/refund", {
    method: "POST", headers: { "Content-Type": "application/json", "Cookie": "__Host-civilai_session=test-session-token" },
    body: JSON.stringify({ payment_id: "not-a-payment", request_key: "short" })
  });
  const response = await handleRefundRequest(request, envFor({
    id: "admin-1", email: "owner@example.test", email_verified: 1
  }), "");
  assert.equal(response.status, 400);
});
