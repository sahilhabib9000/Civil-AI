import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

test("session-authenticated state-changing requests require an Origin", async () => {
  const request = new Request("https://worker.test/api/premium/access", {
    method: "POST",
    headers: { Cookie: "__Host-civilai_session=opaque-session-token" }
  });
  const response = await worker.fetch(request, {});
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /trusted Origin/i);
});

test("session-authenticated GET requests remain eligible without an Origin", async () => {
  const request = new Request("https://worker.test/api/premium/access", {
    headers: { Cookie: "__Host-civilai_session=opaque-session-token" }
  });
  const response = await worker.fetch(request, {});
  assert.notEqual(response.status, 403);
});

test("server-to-server requests without a session cookie are not blocked by the Origin guard", async () => {
  const request = new Request("https://worker.test/api/team-invitations/accept", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "x".repeat(40) })
  });
  const response = await worker.fetch(request, {});
  assert.notEqual(response.status, 403);
});
