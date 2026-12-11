import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

const origin = "https://civil-ai.pages.dev";
const projectId = "11111111-1111-4111-8111-111111111111";
const shareId = "22222222-2222-4222-8222-222222222222";
const memberId = "33333333-3333-4333-8333-333333333333";
const invitationId = "44444444-4444-4444-8444-444444444444";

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
  ["GET", "/api/premium/projects/" + projectId + "/tasks"],
  ["POST", "/api/premium/projects/" + projectId + "/tasks"],
  ["GET", "/api/premium/projects/" + projectId + "/schedule"],
  ["GET", "/api/premium/team"],
  ["POST", "/api/premium/team/invitations"],
  ["DELETE", "/api/premium/team/invitations/" + invitationId],
  ["DELETE", "/api/premium/team/members/" + memberId],
  ["GET", "/api/premium/projects/" + projectId + "/shares"],
  ["POST", "/api/premium/projects/" + projectId + "/shares"],
  ["GET", "/api/premium/projects/" + projectId + "/shares/audit"],
  ["DELETE", "/api/premium/projects/" + projectId + "/shares/" + shareId],
  ["GET", "/api/premium/shared-projects"],
  ["GET", "/api/premium/shared-projects/" + projectId]
];

test("every Premium API family rejects requests without a verified session before accessing feature data", async () => {
  for (const [method, path] of routes) {
    const response = await worker.fetch(new Request("https://backend.example" + path, {
      method,
      headers: {
        Origin: origin,
        ...(method !== "GET" ? { "Content-Type": "application/json" } : {})
      },
      ...(method !== "GET" ? { body: "{}" } : {})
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
        ...(method !== "GET" ? { "Content-Type": "application/json" } : {})
      },
      ...(method !== "GET" ? { body: "{}" } : {})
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
