/**
 * IS 456:2000 Table 3 / Table 5 / Table 6 durability selector.
 * The caller must choose the exposure class from the project environment;
 * this module never guesses environmental severity from location alone.
 *
 * Source basis: IS 456:2000, Tables 3, 5 and 6. Confirm applicable BIS
 * amendments/project specifications before issuing a production mix design.
 */
const TABLE_5 = {
  mild: {
    plain: { min_cement_kg_m3: 220, max_w_c: 0.60, min_grade: null },
    reinforced: { min_cement_kg_m3: 300, max_w_c: 0.55, min_grade: 20 }
  },
  moderate: {
    plain: { min_cement_kg_m3: 240, max_w_c: 0.60, min_grade: 15 },
    reinforced: { min_cement_kg_m3: 300, max_w_c: 0.50, min_grade: 25 }
  },
  severe: {
    plain: { min_cement_kg_m3: 250, max_w_c: 0.50, min_grade: 20 },
    reinforced: { min_cement_kg_m3: 320, max_w_c: 0.45, min_grade: 30 }
  },
  very_severe: {
    plain: { min_cement_kg_m3: 260, max_w_c: 0.45, min_grade: 20 },
    reinforced: { min_cement_kg_m3: 340, max_w_c: 0.45, min_grade: 35 }
  },
  extreme: {
    plain: { min_cement_kg_m3: 280, max_w_c: 0.40, min_grade: 25 },
    reinforced: { min_cement_kg_m3: 360, max_w_c: 0.40, min_grade: 40 }
  }
};
const AGGREGATE_ADJUSTMENT = { 10: 40, 20: 0, 40: -30 };

export const IS456_EXPOSURE_DESCRIPTIONS = Object.freeze({
  mild: "Protected from weather/aggressive conditions; not coastal.",
  moderate: "Sheltered from severe rain/freezing; condensation/rain; continuously underwater; non-aggressive soil/groundwater; sheltered saturated coastal salt air.",
  severe: "Severe rain, alternate wetting/drying, occasional wet freezing, severe condensation, fully immersed in seawater, or coastal environment.",
  very_severe: "Seawater spray, corrosive fumes, severe wet freezing, or aggressive sub-soil/groundwater.",
  extreme: "Tidal zone or direct contact with aggressive liquid/solid chemicals."
});

export function selectIS456DurabilityLimits({ exposure_class, structural_type, nominal_max_aggregate_mm }) {
  const exposure = String(exposure_class || "").toLowerCase();
  const structure = String(structural_type || "").toLowerCase();
  const size = Number(nominal_max_aggregate_mm);
  if (!TABLE_5[exposure]) return { error: "Select an IS 456 Table 3 exposure class: mild, moderate, severe, very_severe or extreme." };
  if (!["plain", "reinforced"].includes(structure)) return { error: "Select whether the concrete is plain or reinforced." };
  if (!Object.hasOwn(AGGREGATE_ADJUSTMENT, size)) return { error: "IS 456 Table 6 adjustment is available here only for 10, 20 or 40 mm aggregate." };
  const base = TABLE_5[exposure][structure];
  return {
    standard_basis: "IS 456:2000 Tables 3, 5 and 6",
    exposure_class: exposure,
    exposure_description: IS456_EXPOSURE_DESCRIPTIONS[exposure],
    structural_type: structure,
    nominal_max_aggregate_mm: size,
    minimum_cement_content_kg_m3: base.min_cement_kg_m3 + AGGREGATE_ADJUSTMENT[size],
    maximum_free_water_cement_ratio: base.max_w_c,
    minimum_grade: base.min_grade === null ? null : "M" + base.min_grade,
    table_6_cement_adjustment_kg_m3: AGGREGATE_ADJUSTMENT[size],
    notes: [
      "Maximum ratio in IS 456 Table 5 is a free water/cement ratio. Do not treat it as a blanket water/binder ratio allowance for SCMs; any SCM credit requires applicable standard provisions and documented suitability.",
      "Check sulphate/chemical attack, chloride, abrasion, freezing-thawing and project-specific exposure separately; the general exposure class does not replace those checks.",
      "The minimum cement content adjustment is from Table 6. Maximum cement content and thermal/cracking considerations require separate review."
    ]
  };
}
