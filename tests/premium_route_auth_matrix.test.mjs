import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

const origin = "https://civil-ai.pages.dev";
const routes = [
  ["GET", "/api/premium/access"],
  ["GET", "/api/premium/usage"],
  ["POST", "/api/premium/boq/generate"],
  ["POST", "/api/premium/reports/generate"],
  ["POST", "/api/premium/cost-estimates/calculate"],
  ["POST", "/api/premium/mix-design/calculate"],
  ["POST", "/api/premium/takeoff/calculate"],
  ["POST", "/api/premium/structural/beam-analysis"],
  ["GET", "/api/premium/projects"],
  ["POST", "/api/premium/projects"],
  ["GET", "/api/premium/team"],
  ["GET", "/api/premium/shared-projects"]
];

test("every Premium API family rejects requests without a verified session before accessing feature data", async () => {
  for (const [method, path] of routes) {
    const response = await worker.fetch(new Request("https://backend.example" + path, {
      method,
      headers: {
        Origin: origin,
        ...(method === "POST" ? { "Content-Type": "application/json" } : {})
      },
      ...(method === "POST" ? { body: "{}" } : {})
    }), {
      DB: {
        prepare() {
          throw new Error("Unauthenticated Premium request must not reach feature queries");
        }
      }
    });
    assert.equal(response.status, 401, method + " " + path + " must require verified sign-in");
    assert.match((await response.json()).error, /Verified sign-in/);
  }
});

test("every Premium API family rejects untrusted browser origins before database access", async () => {
  for (const [method, path] of routes) {
    const response = await worker.fetch(new Request("https://backend.example" + path, {
      method,
      headers: {
        Origin: "https://attacker.example",
        ...(method === "POST" ? { "Content-Type": "application/json" } : {})
      },
      ...(method === "POST" ? { body: "{}" } : {})
    }), {
      DB: {
        prepare() {
          throw new Error("Untrusted-origin Premium request must not reach the database");
        }
      }
    });
    assert.equal(response.status, 403, method + " " + path + " must reject untrusted origins");
  }
});
