import test from "node:test";
import assert from "node:assert/strict";
import { calculateTakeoff, calculatePreliminaryMix, analyzeSimplySupportedBeam, claimOutput, finishOutput, denyOutput } from "../worker/premium-tools.js";

test("takeoff aggregates supplied measurements and discloses that it does not parse PDFs", () => {
  const result = calculateTakeoff({
    page_count: 2,
    pages: [
      { page_number: 1, items: [{ description: "Concrete slab", quantity: 12, unit: "m³" }] },
      { page_number: 2, items: [{ description: "concrete slab", quantity: 8, unit: "m³" }] }
    ]
  });
  assert.equal(result.page_count, 2);
  assert.equal(result.totals.length, 2);
  assert.deepEqual(result.totals.map(row => [row.page_number, row.quantity]), [[1, 12], [2, 8]]);
  assert.match(result.limitation, /by page, description and unit/);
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


import { calculateIS10262Mix } from "../worker/is10262.js";

const validISMix = {
  grade: "M25", batch_volume_m3: 1, slump_mm: 100,
  nominal_max_aggregate_mm: 20, fine_aggregate_zone: "II",
  water_binder_ratio: 0.45,
  durability: { max_water_binder_ratio: 0.50, min_binder_kg_m3: 300, max_binder_kg_m3: 450 },
  cement_specific_gravity: 3.15,
  fine_aggregate_specific_gravity: 2.65, coarse_aggregate_specific_gravity: 2.70,
  fine_absorption_percent: 1, coarse_absorption_percent: 0.5,
  fine_moisture_percent: 3, coarse_moisture_percent: 1
};

test("IS 10262 workflow calculates target mean strength and moisture-corrected quantities", () => {
  const result = calculateIS10262Mix(validISMix);
  assert.equal(result.grade, "M25");
  assert.equal(result.target_mean_strength_mpa, 33.25);
  assert.ok(result.per_m3.binder_kg >= 300);
  assert.ok(result.per_m3.water_to_add_l > 0);
  assert.equal(result.verification.laboratory_verification, "not_performed_by_software");
  assert.match(result.notes.join(" "), /does not invent the IS 10262 strength curve/);
});

test("IS 10262 workflow fails closed when durability limits are missing or exceeded", () => {
  const missing = { ...validISMix, durability: {} };
  assert.ok(calculateIS10262Mix(missing).error);
  const exceeded = { ...validISMix, water_binder_ratio: 0.60 };
  assert.match(calculateIS10262Mix(exceeded).error, /exceeds the supplied IS 456 durability maximum/);
});

test("IS 10262 workflow rejects unsupported special concrete and invalid aggregate moisture", () => {
  assert.ok(calculateIS10262Mix({ ...validISMix, grade: "M80" }).error);
  assert.ok(calculateIS10262Mix({ ...validISMix, fine_moisture_percent: 30 }).error);
});

test("IS 10262 workflow accepts complete trial and 28-day lab records but keeps engineer review pending", () => {
  const result = calculateIS10262Mix({
    ...validISMix,
    trial_records: [1,2,3].map(trial_number => ({
      trial_number, slump_mm: 100, bleeding_observed: false, segregation_observed: false
    })),
    strength_tests: [{ age_days: 28, mean_strength_mpa: 34, lab_report_reference: "LAB-28-001" }]
  });
  assert.equal(result.design_status, "lab_results_recorded_pending_independent_engineer_review");
  assert.equal(result.verification.engineer_approval, "required");
  assert.equal(result.trial_records.length, 3);
  assert.equal(result.strength_tests.length, 1);
});

test("IS 10262 workflow does not advance status for low 28-day strength or observed bleeding", () => {
  const trials = [1,2,3].map(trial_number => ({
    trial_number, slump_mm: 100, bleeding_observed: false, segregation_observed: false
  }));
  const lowStrength = calculateIS10262Mix({
    ...validISMix, trial_records: trials,
    strength_tests: [{ age_days: 28, mean_strength_mpa: 30, lab_report_reference: "LAB-LOW-01" }]
  });
  assert.equal(lowStrength.design_status, "trial_mix_and_laboratory_testing_required");
  const bleeding = calculateIS10262Mix({
    ...validISMix,
    trial_records: trials.map((t,i) => ({ ...t, bleeding_observed: i === 0 })),
    strength_tests: [{ age_days: 28, mean_strength_mpa: 40, lab_report_reference: "LAB-OK-01" }]
  });
  assert.equal(bleeding.design_status, "trial_mix_and_laboratory_testing_required");
});

test("IS 10262 workflow rejects incomplete, duplicate and excessive laboratory records", () => {
  const baseTrial = { trial_number: 1, slump_mm: 100, bleeding_observed: false, segregation_observed: false };
  assert.ok(calculateIS10262Mix({ ...validISMix, trial_records: [{ ...baseTrial, segregation_observed: undefined }] }).error);
  assert.ok(calculateIS10262Mix({ ...validISMix, trial_records: [baseTrial, baseTrial] }).error);
  assert.ok(calculateIS10262Mix({ ...validISMix, trial_records: [1,2,3,4,5].map(n => ({ ...baseTrial, trial_number:n })) }).error);
  assert.ok(calculateIS10262Mix({ ...validISMix, strength_tests: [{ age_days:28, mean_strength_mpa:35, lab_report_reference:"x" }] }).error);
});


test("Premium idempotency rejects a request key previously claimed by another feature or plan", async () => {
  let insertAttempted = false;
  const db = { prepare(sql) {
    const q = { args: [], bind(...args) { this.args = args; return this; } };
    q.run = async () => { insertAttempted = true; return { meta: { changes: 0 } }; };
    q.first = async () => ({ status: "completed", feature_key: "report_generations", plan_id: "professional", payload_json: JSON.stringify({ feature: "report_generations", private_report: true }) });
    return q;
  }};
  const result = await claimOutput(db, "user-a", "individual", "mix_designs", "shared-request-key-0001", 1,
    (payload, status) => new Response(JSON.stringify(payload), { status }), "");
  assert.equal(insertAttempted, true);
  assert.equal(result.response.status, 409);
  const body = await result.response.json();
  assert.match(body.error, /different Premium operation or plan/);
  assert.equal("private_report" in body, false);
});


test("Premium output completion and denial updates are scoped to the owning user", async () => {
  for (const [update, status] of [[finishOutput, "completed"], [denyOutput, "denied"]]) {
    let statement = "";
    let bindings = [];
    const db = { prepare(sql) {
      statement = sql;
      return { bind(...args) { bindings = args; return this; }, run: async () => ({ meta: { changes: 0 } }) };
    }};
    await update(db, "output-owned-by-a", "user-b", { safe: true });
    assert.ok(statement.includes("WHERE id = ? AND user_id = ?"));
    assert.deepEqual(bindings, [JSON.stringify({ safe: true }), "output-owned-by-a", "user-b"]);
    assert.match(statement, new RegExp("status = '" + status + "'"));
  }
});
