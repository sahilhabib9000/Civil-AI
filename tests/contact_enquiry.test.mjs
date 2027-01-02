import test from "node:test";
import assert from "node:assert/strict";
import { handleContactRequest } from "../worker/contact.js";

const origin = "https://civil-ai.pages.dev";
const validBody = {
  name: "Test Customer",
  email: "customer@example.com",
  projectType: "Commercial project",
  message: "Please contact me about a commercial project."
};
const env = {
  RESEND_API_KEY: "test-key",
  EMAIL_FROM: "CIVIL AI <verified@example.com>",
  CONTACT_FORM_LIMITER: { limit: async () => ({ success: true }) }
};
const jsonResponse = (payload, status, requestOrigin) => {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (requestOrigin) headers.set("Access-Control-Allow-Origin", requestOrigin);
  return new Response(JSON.stringify(payload), { status, headers });
};
function request(body = validBody, method = "POST") {
  return new Request("https://backend.example/api/contact", {
    method,
    headers: { Origin: origin, "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.8" },
    body: method === "POST" ? JSON.stringify(body) : undefined
  });
}
const context = { jsonResponse, origin };

test("contact enquiry sends a Resend email to the configured CIVIL AI inbox", async () => {
  const originalFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://api.resend.com/emails");
    sent = JSON.parse(options.body);
    assert.equal(options.headers.Authorization, "Bearer test-key");
    return new Response(JSON.stringify({ id: "email_test_1" }), { status: 200 });
  };
  try {
    const response = await handleContactRequest(request(), env, context);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
    assert.deepEqual(sent.to, ["sahilrockhabib@gmail.com"]);
    assert.equal(sent.reply_to, validBody.email);
    assert.match(sent.text, /Test Customer/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("oversized declared content length is rejected before rate limiting", async () => {
  let limiterCalled = false;
  const guardedEnv = {
    ...env,
    CONTACT_FORM_LIMITER: { limit: async () => { limiterCalled = true; return { success: true }; } }
  };
  const req = new Request("https://backend.example/api/contact", {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "Content-Length": "9000",
      "CF-Connecting-IP": "203.0.113.8"
    },
    body: JSON.stringify(validBody)
  });
  const response = await handleContactRequest(req, guardedEnv, context);
  assert.equal(response.status, 413);
  assert.equal(limiterCalled, false);
});

test("invalid contact details are rejected before sending email", async () => {
  const response = await handleContactRequest(request({ ...validBody, email: "not-an-email" }), env, context);
  assert.equal(response.status, 400);
});

test("contact endpoint rejects non-POST requests", async () => {
  const response = await handleContactRequest(request(undefined, "GET"), env, context);
  assert.equal(response.status, 405);
});

test("contact endpoint fails closed when rate limiting is unavailable", async () => {
  const response = await handleContactRequest(request(), { ...env, CONTACT_FORM_LIMITER: undefined }, context);
  assert.equal(response.status, 503);
});

test("contact endpoint returns an error when Resend rejects the message", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("provider error", { status: 422 });
  try {
    const response = await handleContactRequest(request(), env, context);
    assert.equal(response.status, 502);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("honeypot submissions are discarded without calling Resend", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Resend must not be called"); };
  try {
    const response = await handleContactRequest(request({ ...validBody, website: "bot-filled" }), env, context);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("contact enquiry uses the existing Google Apps Script Gmail service when configured", async () => {
  const originalFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://script.google.com/macros/s/test-deployment/exec");
    sent = JSON.parse(options.body);
    assert.equal(sent.secret, "test-shared-secret");
    assert.equal(sent.to, "sahilrockhabib@gmail.com");
    assert.equal(sent.subject, "CIVIL AI Project Enquiry — Commercial project");
    assert.match(sent.textBody, /customer@example.com/);
    assert.match(sent.htmlBody, /Test Customer/);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  try {
    const gmailEnv = {
      ...env,
      GOOGLE_APPS_SCRIPT_URL: "https://script.google.com/macros/s/test-deployment/exec",
      GOOGLE_APPS_SCRIPT_SHARED_SECRET: "test-shared-secret"
    };
    const response = await handleContactRequest(request(), gmailEnv, context);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("contact enquiry fails closed when Google Apps Script rejects the message", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 200 });
  try {
    const gmailEnv = {
      ...env,
      GOOGLE_APPS_SCRIPT_URL: "https://script.google.com/macros/s/test-deployment/exec",
      GOOGLE_APPS_SCRIPT_SHARED_SECRET: "test-shared-secret"
    };
    const response = await handleContactRequest(request(), gmailEnv, context);
    assert.equal(response.status, 502);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
