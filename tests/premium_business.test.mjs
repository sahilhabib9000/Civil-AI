import test from "node:test";
import assert from "node:assert/strict";
import { buildProjectReport, calculateCostEstimate } from "../worker/premium-business.js";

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
