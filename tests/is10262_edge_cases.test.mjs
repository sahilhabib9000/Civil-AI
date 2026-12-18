import test from "node:test";
import assert from "node:assert/strict";
import { calculateIS10262Mix } from "../worker/is10262.js";

const valid = {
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

test("rejects unsupported grades and concrete categories instead of extrapolating", () => {
  assert.match(calculateIS10262Mix({ ...valid, grade: "M70" }).error, /M10–M60/);
  assert.match(calculateIS10262Mix({ ...valid, concrete_type: "SCC" }).error, /M10–M60/);
});

test("rejects water-binder ratio above project durability maximum", () => {
  assert.match(calculateIS10262Mix({ ...valid, water_binder_ratio: 0.55 }).error, /durability maximum/);
});

test("requires project durability limits rather than silently assuming them", () => {
  assert.match(calculateIS10262Mix({ ...valid, durability: undefined }).error, /IS 456 durability limits/);
});

test("rejects user-entered standard deviation unless at least 30 strength tests are declared", () => {
  assert.match(calculateIS10262Mix({
    ...valid,
    standard_deviation_mpa: 4,
    strength_test_count: 29
  }).error, /at least 30 valid strength test results/);
});

test("rejects combined supplementary cementitious replacement above calculator limit", () => {
  assert.match(calculateIS10262Mix({
    ...valid,
    fly_ash_replacement_percent: 30,
    ggbS_replacement_percent: 25
  }).error, /combined maximum 50%/);
});

test("rejects duplicate trial numbers and incomplete trial observations", () => {
  const duplicate = [1, 1].map(trial_number => ({
    trial_number, slump_mm: 100,
    bleeding_observed: false, segregation_observed: false
  }));
  assert.match(calculateIS10262Mix({ ...valid, trial_records: duplicate }).error, /uniquely numbered trial records/);
  assert.match(calculateIS10262Mix({
    ...valid,
    trial_records: [{ trial_number: 1, slump_mm: 100 }]
  }).error, /explicit bleeding and segregation observations/);
});

test("strength record alone does not imply trial mix or laboratory validation", () => {
  const result = calculateIS10262Mix({
    ...valid,
    strength_tests: [{ age_days: 28, mean_strength_mpa: 40, lab_report_reference: "LAB-REF-002" }]
  });
  assert.equal(result.design_status, "trial_mix_and_laboratory_testing_required");
  assert.equal(result.verification.laboratory_verification, "not_performed_by_software");
  assert.equal(result.verification.engineer_approval, "required");
});
