import test from "node:test";
import assert from "node:assert/strict";
import { sendBillingEmail } from "../worker/billing-notifications.js";

test("billing email sends a transactional Resend message and escapes HTML", async () => {
  const originalFetch = globalThis.fetch;
  let sentRequest;
  globalThis.fetch = async (url, options) => {
    sentRequest = { url: String(url), options, body: JSON.parse(options.body) };
    return new Response(JSON.stringify({ id: "email_test_123" }), { status: 200 });
  };
  try {
    const result = await sendBillingEmail({
      RESEND_API_KEY: "re_test_secret",
      EMAIL_FROM: "CIVIL AI <billing@example.test>"
    }, {
      to: "customer@example.test",
      subject: "Payment received\r\nBcc: attacker@example.test",
      text: "Hello <Customer> & welcome"
    });
    assert.equal(result.sent, true);
    assert.equal(result.provider_message_id, "email_test_123");
    assert.equal(sentRequest.url, "https://api.resend.com/emails");
    assert.deepEqual(sentRequest.body.to, ["customer@example.test"]);
    assert.equal(sentRequest.body.html.includes("&lt;Customer&gt; &amp; welcome"), true);
    assert.equal(sentRequest.body.subject.includes("\r"), false);
    assert.equal(sentRequest.options.headers.Authorization, "Bearer re_test_secret");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("billing email safely skips when email configuration is absent", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error("must not call"); };
  try {
    const result = await sendBillingEmail({}, {
      to: "customer@example.test", subject: "Payment", text: "Paid"
    });
    assert.deepEqual(result, { sent: false, reason: "email_not_configured" });
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("billing email does not throw when provider rejects delivery", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 503 });
  try {
    const result = await sendBillingEmail({
      RESEND_API_KEY: "re_test_secret", EMAIL_FROM: "CIVIL AI <billing@example.test>"
    }, { to: "customer@example.test", subject: "Payment", text: "Paid" });
    assert.deepEqual(result, { sent: false, reason: "email_provider_rejected" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
