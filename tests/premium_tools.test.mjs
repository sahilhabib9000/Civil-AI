import test from "node:test";
import assert from "node:assert/strict";
import { calculateTakeoff, calculatePreliminaryMix, analyzeSimplySupportedBeam } from "../worker/premium-tools.js";

test("takeoff aggregates supplied measurements and discloses that it does not parse PDFs", () => {
  const result = calculateTakeoff({
    page_count: 2,
    pages: [
      { page_number: 1, items: [{ description: "Concrete slab", quantity: 12, unit: "m³" }] },
      { page_number: 2, items: [{ description: "concrete slab", quantity: 8, unit: "m³" }] }
    ]
  });
  assert.equal(result.page_count, 2);
  assert.equal(result.totals[0].quantity, 20);
  assert.match(result.limitation, /does not open, OCR/);
});

test("takeoff rejects mismatched page count and unsupported units", () => {
  assert.ok(calculateTakeoff({ page_count: 2, pages: [{ page_number: 1, items: [{ description: "x", quantity: 1, unit: "m³" }] }] }).error);
  assert.ok(calculateTakeoff({ page_count: 1, pages: [{ page_number: 1, items: [{ description: "x", quantity: 1, unit: "pixels" }] }] }).error);
});

test("preliminary mix calculation uses supplied inputs and produces finite batch quantities", () => {
  const result = calculatePreliminaryMix({
    grade: "M25", batch_volume_m3: 1, water_content_l_per_m3: 180,
    water_cement_ratio: 0.45, cement_specific_gravity: 3.15,
    fine_aggregate_specific_gravity: 2.65, coarse_aggregate_specific_gravity: 2.7,
    fine_aggregate_volume_fraction: 0.4, air_content_percent: 2
  });
  assert.equal(result.batch_volume_m3, 1);
  assert.ok(result.batch.cement_kg > 0);
  assert.ok(result.batch.fine_aggregate_kg > 0);
  assert.match(result.limitation, /not an approved concrete mix design/);
});

test("preliminary mix rejects unsafe or incomplete design inputs", () => {
  assert.ok(calculatePreliminaryMix({ grade: "M25", batch_volume_m3: 1 }).error);
});

test("simply supported beam reactions satisfy vertical equilibrium for UDL and point load", () => {
  const result = analyzeSimplySupportedBeam({
    span_m: 6, udl_kn_per_m: 10,
    point_loads: [{ position_m: 3, load_kn: 20 }]
  });
  assert.equal(result.reactions_kn.left, 40);
  assert.equal(result.reactions_kn.right, 40);
  assert.ok(result.estimated_maximum_positive_bending_moment_kn_m > 0);
  assert.match(result.limitations, /No frame, slab, column/);
});

test("beam analysis rejects loads outside the span", () => {
  assert.ok(analyzeSimplySupportedBeam({ span_m: 5, udl_kn_per_m: 0, point_loads: [{ position_m: 6, load_kn: 10 }] }).error);
});
