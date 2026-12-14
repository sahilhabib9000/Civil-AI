import test from "node:test";
import assert from "node:assert/strict";
import { buildProjectReport, calculateCostEstimate, claimBusinessOutput, handlePremiumBusinessRequest, saveOutput } from "../worker/premium-business.js";

test("project report requires project-specific inputs and does not invent cost or schedule", () => {
  assert.ok(buildProjectReport({}).error);
  const report = buildProjectReport({
    project_name: "Bridge approach road", client_name: "Public Works",
    location: "India", project_type: "Road work", objective: "Construct approach road",
    scope: ["Earthwork", "Pavement"], project_facts: { length: "1.2 km" }
  });
  assert.equal(report.title, "Bridge approach road — Project Report");
  assert.match(report.sections[6].content, /No duration or cost has been assumed/);
  assert.match(report.limitations, /Drafting template only/);
});

test("cost estimator calculates item totals and tax from user-supplied rates", () => {
  const result = calculateCostEstimate({
    currency: "INR", tax_percent: 18,
    items: [
      { description: "Concrete", quantity: 10, unit: "m³", rate: 5000 },
      { description: "Steel", quantity: 100, unit: "kg", rate: 70 }
    ]
  });
  assert.equal(result.subtotal, 57000);
  assert.equal(result.tax_amount, 10260);
  assert.equal(result.grand_total, 67260);
  assert.match(result.limitation, /does not fetch live market rates/);
});

test("cost estimator rejects missing rows, negative quantities and unsupported units", () => {
  assert.ok(calculateCostEstimate({ items: [] }).error);
  assert.ok(calculateCostEstimate({ items: [{ description: "x", quantity: -1, unit: "m³", rate: 5 }] }).error);
  assert.ok(calculateCostEstimate({ items: [{ description: "x", quantity: 1, unit: "pixel", rate: 5 }] }).error);
});


test("cost estimator rejects overflowed aggregate totals", () => {
  const result = calculateCostEstimate({
    tax_percent: 100,
    items: [
      { description: "Large", quantity: 1e9, unit: "Nos", rate: 1e9 },
      { description: "Overflow", quantity: 1e9, unit: "Nos", rate: 1e9 }
    ]
  });
  assert.ok(result.error);
});

test("cost estimator rejects malformed item values", () => {
  assert.ok(calculateCostEstimate({
    items: [{ description: "Concrete", quantity: 1, unit: "m³", rate: Infinity }]
  }).error);
});


test("Business output idempotency rejects cross-feature and cross-plan request-key reuse", async () => {
  const existingRows = [
    { status: "completed", feature_key: "report_generations", plan_id: "professional", payload_json: JSON.stringify({ feature: "report_generations", confidential: "report data" }) },
    { status: "completed", feature_key: "cost_estimates", plan_id: "individual", payload_json: JSON.stringify({ feature: "cost_estimates", confidential: "estimate data" }) }
  ];
  for (const existing of existingRows) {
    const db = { prepare() {
      const q = { bind() { return this; }, run: async () => ({ meta: { changes: 0 } }), first: async () => existing };
      return q;
    }};
    const feature = existing.feature_key === "report_generations" ? "cost_estimates" : "cost_estimates";
    const plan = existing.plan_id === "individual" ? "professional" : "professional";
    const result = await claimBusinessOutput(db, "user-a", plan, feature, "business-request-key-0001", 1,
      (payload, status) => new Response(JSON.stringify(payload), { status }), "");
    assert.equal(result.response.status, 409);
    assert.match((await result.response.json()).error, /different Premium operation/);
  }
});

test("Team members cannot access owner project data until an explicit share exists", async () => {
  const request = new Request("https://worker.test/api/premium/projects", { method: "GET" });
  const response = await handlePremiumBusinessRequest(request, {}, {
    id: "member-1", team_role: "member", quota_owner_id: "owner-1"
  }, { jsonResponse: (payload, status) => new Response(JSON.stringify(payload), { status }), origin: "" });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /sharing is not enabled/);
  const createRequest = new Request("https://worker.test/api/premium/projects", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Forbidden member project" })
  });
  const createResponse = await handlePremiumBusinessRequest(createRequest, {}, {
    id: "member-1", team_role: "member", quota_owner_id: "owner-1"
  }, { jsonResponse: (payload, status) => new Response(JSON.stringify(payload), { status }), origin: "" });
  assert.equal(createResponse.status, 403);
  const editRequest = new Request("https://worker.test/api/premium/projects/00000000-0000-0000-0000-000000000000", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Forbidden edit" })
  });
  const editResponse = await handlePremiumBusinessRequest(editRequest, {}, {
    id: "member-1", team_role: "member", quota_owner_id: "owner-1"
  }, { jsonResponse: (payload, status) => new Response(JSON.stringify(payload), { status }), origin: "" });
  assert.equal(editResponse.status, 403);
});


test("Team pooled active-project quota counts owner and all active members", async () => {
  const ownerId = "owner-1";
  const sqlSeen = [];
  const db = {
    prepare(sql) {
      sqlSeen.push(sql);
      return {
        bind(...values) {
          return {
            async first() {
              if (sql.includes("SELECT plan_id FROM premium_entitlements")) return { plan_id: "team" };
              if (sql.includes("INSERT INTO premium_projects")) {
                assert.ok(sql.includes("user_id IN (SELECT member_user_id FROM team_members"));
                assert.deepEqual(values.slice(-3), [ownerId, ownerId, 10]);
                return null;
              }
              throw new Error("Unexpected SQL: " + sql);
            }
          };
        }
      };
    }
  };
  const request = new Request("https://worker.test/api/premium/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Pooled quota test" })
  });
  const response = await handlePremiumBusinessRequest(request, { DB: db }, {
    id: ownerId, team_role: "owner", quota_owner_id: ownerId
  }, { jsonResponse: (payload, status) => new Response(JSON.stringify(payload), { status }), origin: "" });
  assert.equal(response.status, 429);
  assert.ok(sqlSeen.some(sql => sql.includes("user_id IN (SELECT member_user_id FROM team_members")));
});


test("Business output completion and denial updates are scoped to the owning user", async () => {
  for (const status of ["completed", "denied"]) {
    let sql = "";
    let values = [];
    const db = { prepare(statement) {
      sql = statement;
      return { bind(...args) { values = args; return this; }, run: async () => ({ meta: { changes: 0 } }) };
    }};
    await saveOutput(db, "output-owned-by-a", "user-b", { private: true }, status);
    assert.ok(sql.includes("WHERE id=? AND user_id=?"));
    assert.deepEqual(values, [status, JSON.stringify({ private: true }), "output-owned-by-a", "user-b"]);
  }
});
