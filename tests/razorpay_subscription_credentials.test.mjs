import test from "node:test";
import assert from "node:assert/strict";
import { getRazorpaySubscriptionTestCredentials } from "../worker/razorpay-subscriptions.js";

test("recurring subscription billing accepts only a complete Razorpay Test Mode credential pair", () => {
  assert.deepEqual(getRazorpaySubscriptionTestCredentials({
    RAZORPAY_KEY_ID: "rzp_test_Abc123",
    RAZORPAY_KEY_SECRET: "test_secret_value"
  }), {
    keyId: "rzp_test_Abc123",
    keySecret: "test_secret_value"
  });
});

test("recurring subscription billing rejects Live Mode credentials", () => {
  assert.equal(getRazorpaySubscriptionTestCredentials({
    RAZORPAY_KEY_ID: "rzp_live_Abc123",
    RAZORPAY_KEY_SECRET: "live_secret_must_not_be_used"
  }), null);
});

test("recurring subscription billing rejects missing or malformed credentials", () => {
  assert.equal(getRazorpaySubscriptionTestCredentials({ RAZORPAY_KEY_ID: "rzp_test_Abc123" }), null);
  assert.equal(getRazorpaySubscriptionTestCredentials({ RAZORPAY_KEY_SECRET: "secret" }), null);
  assert.equal(getRazorpaySubscriptionTestCredentials({
    RAZORPAY_KEY_ID: "not-a-razorpay-key",
    RAZORPAY_KEY_SECRET: "secret"
  }), null);
});
