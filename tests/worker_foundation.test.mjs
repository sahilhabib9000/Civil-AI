import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

test("health endpoint reports backend foundation without claiming AI is active", async () => {
  const response = await worker.fetch(new Request("https://backend.example/api/health", {
    headers: { Origin: "https://civil-ai.pages.dev" }
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://civil-ai.pages.dev");
  const body = await response.json();
  assert.equal(body.service, "CIVIL AI Backend");
  assert.equal(body.status, "online");
  assert.equal(body.ai_enabled, false);
});

test("unknown API routes are not silently accepted", async () => {
  const response = await worker.fetch(new Request("https://backend.example/api/unknown"));
  assert.equal(response.status, 501);
});

test("untrusted browser origins are rejected", async () => {
  const response = await worker.fetch(new Request("https://backend.example/api/health", {
    headers: { Origin: "https://attacker.example" }
  }));
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("untrusted preflight requests are rejected", async () => {
  const response = await worker.fetch(new Request("https://backend.example/api/health", {
    method: "OPTIONS",
    headers: { Origin: "https://attacker.example" }
  }));
  assert.equal(response.status, 403);
});


test("CIVIL AI Pages preview origins are rejected and receive no credentialed CORS access", async () => {
  const previewOrigins = [
    "https://fix-pages-preview-cors.civil-ai.pages.dev",
    "https://b817c7a9.civil-ai.pages.dev",
    "https://civil-ai-git-main-sahilhabib9000.pages.dev"
  ];
  for (const previewOrigin of previewOrigins) {
    const response = await worker.fetch(new Request("https://backend.example/api/health", {
      headers: { Origin: previewOrigin }
    }));
    assert.equal(response.status, 403, previewOrigin);
    assert.equal(response.headers.get("access-control-allow-origin"), null, previewOrigin);
    assert.equal(response.headers.get("access-control-allow-credentials"), null, previewOrigin);
  }
});

test("unrelated Pages projects and insecure preview origins are rejected", async () => {
  for (const origin of [
    "https://attacker.pages.dev",
    "http://fix-pages-preview-cors.civil-ai.pages.dev",
    "https://civil-ai.pages.dev.attacker.example"
  ]) {
    const response = await worker.fetch(new Request("https://backend.example/api/health", {
      headers: { Origin: origin }
    }));
    assert.equal(response.status, 403, origin);
    assert.equal(response.headers.get("access-control-allow-origin"), null, origin);
  }
});
