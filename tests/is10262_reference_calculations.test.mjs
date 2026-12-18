import test from "node:test";
import assert from "node:assert/strict";
import { calculateIS10262Mix } from "../worker/is10262.js";

const base = {
  grade: "M25",
  batch_volume_m3: 1,
  slump_mm: 100,
  nominal_max_aggregate_mm: 20,
  fine_aggregate_zone: "II",
  water_binder_ratio: 0.45,
  durability: {
    max_water_binder_ratio: 0.50,
    min_binder_kg_m3: 300,
    max_binder_kg_m3: 450
  },
  cement_specific_gravity: 3.15,
  fine_aggregate_specific_gravity: 2.65,
  coarse_aggregate_specific_gravity: 2.70,
  fine_absorption_percent: 1,
  coarse_absorption_percent: 0.5,
  fine_moisture_percent: 3,
  coarse_moisture_percent: 1
};

test("IS 10262 reference fixture checks target strength, binder, aggregate and moisture-corrected water", () => {
  const result = calculateIS10262Mix(base);
  assert.equal(result.target_mean_strength_mpa, 33.25);
  assert.equal(result.per_m3.binder_kg, 438.133);
  assert.equal(result.per_m3.fine_aggregate_wet_kg, 653.695);
  assert.equal(result.per_m3.coarse_aggregate_wet_kg, 1117.561);
  assert.equal(result.per_m3.water_to_add_l, 178.934);
  assert.equal(result.durability_check.passed, true);
});

test("IS 10262 batch quantities scale linearly without changing per-cubic-metre design", () => {
  const one = calculateIS10262Mix(base);
  const larger = calculateIS10262Mix({ ...base, batch_volume_m3: 2.5 });
  assert.equal(larger.per_m3.binder_kg, one.per_m3.binder_kg);
  assert.equal(larger.per_m3.fine_aggregate_wet_kg, one.per_m3.fine_aggregate_wet_kg);
  assert.equal(larger.batch.binder_kg, Number((one.batch.binder_kg * 2.5).toFixed(3)));
  assert.equal(larger.batch.water_to_add_l, Number((one.batch.water_to_add_l * 2.5).toFixed(3)));
});

test("SSD aggregate condition adds no free-moisture correction to design water", () => {
  const result = calculateIS10262Mix({
    ...base,
    fine_absorption_percent: 1,
    fine_moisture_percent: 1,
    coarse_absorption_percent: 0.5,
    coarse_moisture_percent: 0.5
  });
  assert.equal(result.per_m3.water_to_add_l, 197.16);
  assert.equal(result.per_m3.fine_aggregate_wet_kg, 641.002);
  assert.equal(result.per_m3.coarse_aggregate_wet_kg, 1112.029);
});

test("recorded trial and strength data never claim laboratory verification or engineer approval", () => {
  const trials = [1, 2, 3].map(trial_number => ({
    trial_number,
    slump_mm: 100,
    bleeding_observed: false,
    segregation_observed: false
  }));
  const result = calculateIS10262Mix({
    ...base,
    trial_records: trials,
    strength_tests: [{ age_days: 28, mean_strength_mpa: 40, lab_report_reference: "LAB-REF-001" }]
  });
  assert.equal(result.design_status, "lab_results_recorded_pending_independent_engineer_review");
  assert.equal(result.verification.software_calculation, "completed");
  assert.equal(result.verification.laboratory_verification, "not_performed_by_software");
  assert.equal(result.verification.engineer_approval, "required");
});
