/**
 * IS 10262:2019 normal/standard concrete mix-design calculation workflow.
 * Inputs such as strength-selected w/b ratio and IS 456 durability limits must be
 * supplied/approved by the responsible engineer from project materials and the
 * controlled standards. No material-strength curve is fabricated here.
 */
const round = (n, d = 3) => Number(n.toFixed(d));
const finite = (v) => Number.isFinite(Number(v));
const CA_FRACTION_AT_050 = {
  10: { IV: 0.54, III: 0.52, II: 0.50, I: 0.48 },
  20: { IV: 0.66, III: 0.64, II: 0.62, I: 0.60 },
  40: { IV: 0.73, III: 0.72, II: 0.71, I: 0.69 }
};
const WATER_BASE = { 10: 208, 20: 186, 40: 165 };
const ASSUMED_SD = [
  { max: 15, sd: 3.5, increment: 5 },
  { max: 25, sd: 4, increment: 5.5 },
  { max: 60, sd: 5, increment: 6.5 }
];

function invalid(message) { return { error: message }; }
function positive(value, min, max) {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max;
}

export function calculateIS10262Mix(body) {
  const grade = Number(String(body?.grade || "").replace(/^M/i, ""));
  const category = body?.concrete_type || "ordinary";
  if (category !== "ordinary" || !Number.isInteger(grade) || grade < 10 || grade > 60) {
    return invalid("This workflow currently supports ordinary/standard concrete M10–M60 only. High-strength, SCC and mass-concrete require separate IS 10262 procedures and are not silently extrapolated.");
  }
  const volume = Number(body.batch_volume_m3);
  const slump = Number(body.slump_mm);
  const aggSize = Number(body.nominal_max_aggregate_mm);
  const zone = String(body.fine_aggregate_zone || "").toUpperCase();
  const strengthRatio = Number(body.water_binder_ratio);
  const sdInput = body.standard_deviation_mpa == null ? null : Number(body.standard_deviation_mpa);
  const strengthDataCount = Number(body.strength_test_count || 0);
  const fck = grade;
  const assumed = ASSUMED_SD.find(x => fck <= x.max);
  if (!positive(volume, 0.01, 1000) || !positive(slump, 25, 200) ||
      ![10,20,40].includes(aggSize) || !["I","II","III","IV"].includes(zone) ||
      !positive(strengthRatio, 0.30, 0.70)) {
    return invalid("Required: batch volume 0.01–1000 m³, slump 25–200 mm, aggregate size 10/20/40 mm, fine aggregate Zone I–IV and engineer-selected water/binder ratio 0.30–0.70.");
  }
  if (!assumed) return invalid("No assumed standard-deviation value is available for this grade in this workflow. Provide a valid project statistical basis and use the separate high-strength procedure.");
  if (sdInput !== null && (!positive(sdInput, 0.1, 20) || strengthDataCount < 30)) {
    return invalid("Use an actual standard deviation only with at least 30 valid strength test results; otherwise leave it blank for the IS 10262 assumed value.");
  }
  const sd = sdInput ?? assumed.sd + 1; // IS 10262 recommends increase by 1 MPa for fair site control.
  const target = Math.max(fck + 1.65 * sd, fck + assumed.increment);
  const durability = body.durability || {};
  const maxWb = Number(durability.max_water_binder_ratio);
  const minBinder = Number(durability.min_binder_kg_m3);
  const maxBinder = Number(durability.max_binder_kg_m3);
  if (!positive(maxWb, 0.3, 0.8) || !positive(minBinder, 200, 600) ||
      !positive(maxBinder, minBinder, 700)) {
    return invalid("Enter the project-applicable IS 456 durability limits: maximum water/binder ratio, minimum cementitious content and maximum cementitious content. Select exposure and RCC/plain-concrete basis from your controlled IS 456 copy.");
  }
  if (strengthRatio > maxWb) return invalid("The engineer-selected water/binder ratio exceeds the supplied IS 456 durability maximum. Re-select the ratio and redesign.");
  const cementSG = Number(body.cement_specific_gravity);
  const flyAshPct = Number(body.fly_ash_replacement_percent ?? 0);
  const ggbsPct = Number(body.ggbS_replacement_percent ?? 0);
  const silicaPct = Number(body.silica_fume_replacement_percent ?? 0);
  const replacement = flyAshPct + ggbsPct + silicaPct;
  const waterReducer = Number(body.water_reduction_percent ?? 0);
  const air = Number(body.air_content_percent ?? ({10:1.5,20:1,40:0.8}[aggSize]));
  const shape = body.aggregate_shape || "angular";
  const baseWater = WATER_BASE[aggSize];
  const shapeReduction = ({angular:0, subangular:10, gravel_crushed:15, rounded:20})[shape];
  if (![cementSG].every(x => positive(x,2.8,3.3)) ||
      ![flyAshPct,ggbsPct,silicaPct].every(x => positive(x,0,70)) ||
      replacement > 50 || !positive(waterReducer,0,30) ||
      !positive(air,0,5) || shapeReduction === undefined) {
    return invalid("Check cement specific gravity, SCM replacement percentages (combined maximum 50% for this calculator), aggregate shape, water reduction and air content.");
  }
  const baseForSlump = (baseWater - shapeReduction) * (1 + ((slump - 50) / 25) * 0.03);
  const water = baseForSlump * (1 - waterReducer / 100);
  const binder = water / strengthRatio;
  if (binder < minBinder || binder > maxBinder) {
    return invalid("Calculated total cementitious content falls outside the project-supplied IS 456 durability limits. Change the design inputs; do not override the limit.");
  }
  const coarseAt050 = CA_FRACTION_AT_050[aggSize][zone];
  const coarseFraction = Math.min(0.80, Math.max(0.40, coarseAt050 + ((0.50 - strengthRatio) / 0.05) * 0.01));
  const cementPct = 100 - replacement;
  const components = [
    ["cement",cementPct,cementSG],
    ["fly_ash",flyAshPct,Number(body.fly_ash_specific_gravity || 2.2)],
    ["ggbs",ggbsPct,Number(body.ggbS_specific_gravity || 2.9)],
    ["silica_fume",silicaPct,Number(body.silica_fume_specific_gravity || 2.2)]
  ];
  if (components.some(([,pct,sg]) => !positive(sg,1.8,3.5) || pct < 0)) return invalid("Provide valid specific gravities for every cementitious material used.");
  const binderVolume = components.reduce((sum,[,pct,sg]) => sum + (binder*pct/100)/(sg*1000),0);
  const waterVolume = water/1000;
  const airVolume = air/100;
  const admixtureDose = Number(body.admixture_dosage_percent_of_binder ?? 0);
  const admixtureSG = Number(body.admixture_specific_gravity ?? 1.1);
  if (!positive(admixtureDose,0,5) || !positive(admixtureSG,0.8,2)) return invalid("Enter valid chemical-admixture dosage and specific gravity (use 0 dosage if none).");
  const admixtureKg = binder * admixtureDose / 100;
  const admixtureVolume = admixtureKg / (admixtureSG * 1000);
  const aggregateVolume = 1 - binderVolume - waterVolume - airVolume - admixtureVolume;
  if (aggregateVolume <= 0.1) return invalid("Absolute-volume balance leaves insufficient aggregate volume. Review the mix inputs.");
  const fineSG = Number(body.fine_aggregate_specific_gravity);
  const coarseSG = Number(body.coarse_aggregate_specific_gravity);
  if (!positive(fineSG,2.3,3.2) || !positive(coarseSG,2.3,3.2)) return invalid("Enter SSD specific gravity for fine and coarse aggregates.");
  const coarseMass = aggregateVolume * coarseFraction * coarseSG * 1000;
  const fineMass = aggregateVolume * (1-coarseFraction) * fineSG * 1000;
  const fineAbs = Number(body.fine_absorption_percent);
  const coarseAbs = Number(body.coarse_absorption_percent);
  const fineMC = Number(body.fine_moisture_percent);
  const coarseMC = Number(body.coarse_moisture_percent);
  if (![fineAbs,coarseAbs,fineMC,coarseMC].every(x => positive(x,0,15))) {
    return invalid("Provide fine/coarse aggregate absorption and current moisture percentages (0–15%).");
  }
  const fineWet = fineMass * (1+fineMC/100) / (1+fineAbs/100);
  const coarseWet = coarseMass * (1+coarseMC/100) / (1+coarseAbs/100);
  const fineFreeWater = fineMass * (fineMC-fineAbs)/(100+fineAbs);
  const coarseFreeWater = coarseMass * (coarseMC-coarseAbs)/(100+coarseAbs);
  const batch = {
    water_to_add_l: water - fineFreeWater - coarseFreeWater,
    binder_kg: binder,
    cement_kg: binder*cementPct/100,
    fly_ash_kg: binder*flyAshPct/100,
    ggbs_kg: binder*ggbsPct/100,
    silica_fume_kg: binder*silicaPct/100,
    admixture_kg: admixtureKg,
    fine_aggregate_wet_kg: fineWet,
    coarse_aggregate_wet_kg: coarseWet
  };
  if (batch.water_to_add_l < 0) return invalid("Aggregate free moisture exceeds design water. Recheck moisture/absorption inputs.");
  const trialRecords = body.trial_records ?? [];
  if (!Array.isArray(trialRecords) || trialRecords.length > 4 ||
      trialRecords.some(t => !positive(t?.trial_number,1,4) || !Number.isInteger(Number(t.trial_number)) ||
        !positive(t?.slump_mm,0,300) || typeof t.bleeding_observed !== "boolean" ||
        typeof t.segregation_observed !== "boolean") ||
      new Set(trialRecords.map(t => Number(t.trial_number))).size !== trialRecords.length) {
    return invalid("Provide up to four complete, uniquely numbered trial records. Each record needs a trial number, measured slump (0–300 mm), and explicit bleeding and segregation observations.");
  }
  const strengthRecords = body.strength_tests ?? [];
  if (!Array.isArray(strengthRecords) || strengthRecords.length > 5 ||
      strengthRecords.some(t => ![3,7,28,56,90].includes(Number(t?.age_days)) ||
        !positive(t?.mean_strength_mpa,1,150) || typeof t.lab_report_reference !== "string" ||
        t.lab_report_reference.trim().length < 3) ||
      new Set(strengthRecords.map(t => Number(t.age_days))).size !== strengthRecords.length) {
    return invalid("Provide up to five complete strength records with unique test ages (3, 7, 28, 56 or 90 days), mean strength (1–150 MPa) and a lab report reference of at least three characters.");
  }
  const validTrials = trialRecords;
  const validStrengths = strengthRecords;
  const acceptableTrials = validTrials.length >= 3 &&
    validTrials.every(t => !t.bleeding_observed && !t.segregation_observed);
  const day28 = validStrengths.find(t => Number(t.age_days) === 28);
  const labStatus = acceptableTrials && day28 && Number(day28.mean_strength_mpa) >= target
    ? "lab_results_recorded_pending_independent_engineer_review"
    : "trial_mix_and_laboratory_testing_required";
  const perM3 = Object.fromEntries(Object.entries(batch).map(([k,v]) => [k,round(v)]));
  const scaledBatch = Object.fromEntries(Object.entries(batch).map(([k,v]) => [k,round(v*volume)]));
  return {
    standard_basis: "IS 10262:2019 normal/standard concrete calculation workflow; durability limits supplied from project-applicable IS 456.",
    design_status: labStatus,
    grade: "M"+grade,
    target_mean_strength_mpa: round(target,2),
    standard_deviation_mpa: round(sd,2),
    standard_deviation_basis: sdInput === null ? "assumed_table_value_plus_1_MPa_for_fair_site_control" : "user_supplied_minimum_30_test_results",
    water_binder_ratio: strengthRatio,
    durability_check: { supplied_max_water_binder_ratio: maxWb, supplied_min_binder_kg_m3: minBinder, supplied_max_binder_kg_m3: maxBinder, passed: strengthRatio <= maxWb && binder >= minBinder && binder <= maxBinder },
    per_m3: perM3,
    batch: scaledBatch,
    proportions_by_mass: { binder:1, fine_aggregate:round(fineMass/binder,3), coarse_aggregate:round(coarseMass/binder,3), water:round(water/binder,3) },
    mix_volumes: { binder_m3:round(binderVolume,4), water_m3:round(waterVolume,4), air_m3:round(airVolume,4), admixture_m3:round(admixtureVolume,4), aggregates_m3:round(aggregateVolume,4) },
    trial_records: validTrials,
    strength_tests: validStrengths,
    pending_trial_count: Math.max(0,4-validTrials.length),
    notes: [
      "Water/binder ratio is an engineer-selected input based on material strength relationship or prior trial data; this tool does not invent the IS 10262 strength curve.",
      "Water content and coarse-aggregate fraction are starting estimates; verify by trial mixes and applicable amendments/project specifications.",
      "SCM replacement, chemical admixture, aggregate grading, pumping and workability require material-specific trials.",
      "A stored lab report reference and entered strength values are not independently authenticated. CIVIL AI cannot physically test concrete or issue laboratory verification."
    ],
    verification: { software_calculation: "completed", laboratory_verification: "not_performed_by_software", engineer_approval: "required" },
    batch_volume_m3: volume
  };
}
