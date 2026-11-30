import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

const origin = "https://civil-ai.pages.dev";

test("BOQ generation endpoint rejects requests without a verified Premium session", async () => {
  const response = await worker.fetch(new Request("https://backend.example/api/premium/boq/generate", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      request_key: "request-key-00000001",
      project_name: "Test",
      client_name: "Test",
      location: "Test",
      gst: 0,
      items: [{ description: "Concrete", quantity: 1, unit: "m³", rate: 100 }]
    })
  }), { DB: { prepare() { throw new Error("Unauthenticated request must not query database"); } } });

  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /Verified sign-in/);
});

test("BOQ generation endpoint rejects untrusted browser origins", async () => {
  const response = await worker.fetch(new Request("https://backend.example/api/premium/boq/generate", {
    method: "POST",
    headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
    body: "{}"
  }), { DB: { prepare() { throw new Error("Untrusted origin must not query database"); } } });

  assert.equal(response.status, 403);
});
