/**
 * Derive a preliminary water/binder ratio only from actual 28-day trial data
 * for the same material combination. No generic strength curve is invented.
 */
export function deriveWaterBinderRatioFromTrials({ target_mean_strength_mpa, trials }) {
  const target = Number(target_mean_strength_mpa);
  if (!Number.isFinite(target) || target <= 0 || !Array.isArray(trials) || trials.length < 3) {
    return { error: "At least three valid 28-day material-matched trial results and a target mean strength are required." };
  }
  const rows = trials.map(t => ({
    ratio: Number(t?.water_binder_ratio),
    strength: Number(t?.mean_strength_mpa),
    age: Number(t?.age_days),
    material: String(t?.material_signature || "").trim()
  }));
  if (rows.some(t => !Number.isFinite(t.ratio) || t.ratio < 0.25 || t.ratio > 0.8 ||
      !Number.isFinite(t.strength) || t.strength <= 0 || t.age !== 28 || !t.material)) {
    return { error: "Every trial must include a valid water/binder ratio, measured 28-day mean strength and material signature." };
  }
  if (new Set(rows.map(t => t.ratio)).size !== rows.length ||
      new Set(rows.map(t => t.material)).size !== 1) {
    return { error: "Trials must use unique ratios and the same material signature; do not combine different material sources or proportions." };
  }
  rows.sort((a,b) => a.ratio - b.ratio);
  for (let i=1;i<rows.length;i++) {
    if (rows[i].strength >= rows[i-1].strength) {
      return { error: "Trial strengths must show a consistent decreasing trend as water/binder ratio increases; review the test data instead of forcing a curve." };
    }
  }
  const exact = rows.find(t => t.strength === target);
  let ratio;
  if (exact) ratio = exact.ratio;
  else {
    let lowerIndex = -1;
    for (let i = 0; i < rows.length - 1; i++) {
      if (rows[i].strength > target && rows[i + 1].strength < target) { lowerIndex = i; break; }
    }
    if (lowerIndex < 0) return { error: "Target strength is outside the measured trial range; no extrapolation is permitted. Run additional trials." };
    const lower = rows[lowerIndex], upper = rows[lowerIndex + 1];
    ratio = lower.ratio + (target-lower.strength) * (upper.ratio-lower.ratio) / (upper.strength-lower.strength);
  }
  return {
    water_binder_ratio: Number(ratio.toFixed(3)),
    method: "linear_interpolation_between_adjacent_same-material_28_day_trials",
    trial_count: rows.length,
    material_signature: rows[0].material,
    extrapolated: false,
    note: "Preliminary estimate only; confirm through additional trial mixes and responsible engineer approval."
  };
}
