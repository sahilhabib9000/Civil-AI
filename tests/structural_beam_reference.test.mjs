import test from "node:test";
import assert from "node:assert/strict";
import { analyzeSimplySupportedBeam } from "../worker/premium-tools.js";

test("simply supported beam under full-span UDL matches closed-form reactions and peak moment", () => {
  const r = analyzeSimplySupportedBeam({ span_m: 6, udl_kn_per_m: 10, point_loads: [] });
  assert.deepEqual(r.reactions_kn, { left: 30, right: 30 });
  assert.equal(r.maximum_absolute_shear_kn, 30);
  assert.equal(r.estimated_maximum_positive_bending_moment_kn_m, 45);
  assert.ok(Math.abs(r.estimated_maximum_moment_location_m - 3) <= 0.01);
});

test("simply supported beam under central point load matches closed-form reactions and moment", () => {
  const r = analyzeSimplySupportedBeam({
    span_m: 6, udl_kn_per_m: 0,
    point_loads: [{ position_m: 3, load_kn: 20 }]
  });
  assert.deepEqual(r.reactions_kn, { left: 10, right: 10 });
  assert.equal(r.estimated_maximum_positive_bending_moment_kn_m, 30);
  assert.ok(Math.abs(r.estimated_maximum_moment_location_m - 3) <= 0.01);
});

test("asymmetric point loads satisfy force and moment equilibrium", () => {
  const r = analyzeSimplySupportedBeam({
    span_m: 8, udl_kn_per_m: 2,
    point_loads: [
      { position_m: 2, load_kn: 12 },
      { position_m: 6, load_kn: 8 }
    ]
  });
  const totalApplied = 2 * 8 + 12 + 8;
  assert.ok(Math.abs(r.reactions_kn.left + r.reactions_kn.right - totalApplied) <= 0.001);
  const appliedMomentAboutLeft = 2 * 8 * 4 + 12 * 2 + 8 * 6;
  assert.ok(Math.abs(r.reactions_kn.right * 8 - appliedMomentAboutLeft) <= 0.001);
});

test("rejects negative loads, out-of-span positions and excessive point-load count", () => {
  assert.ok(analyzeSimplySupportedBeam({ span_m: 6, udl_kn_per_m: -1 }).error);
  assert.ok(analyzeSimplySupportedBeam({
    span_m: 6, point_loads: [{ position_m: 7, load_kn: 1 }]
  }).error);
  assert.ok(analyzeSimplySupportedBeam({
    span_m: 6,
    point_loads: Array.from({ length: 21 }, (_, i) => ({ position_m: i % 6, load_kn: 1 }))
  }).error);
});

test("result clearly limits scope to linear simply supported beam statics, not structural design certification", () => {
  const r = analyzeSimplySupportedBeam({ span_m: 5, udl_kn_per_m: 0 });
  assert.equal(r.model, "simply_supported_prismatic_beam");
  assert.match(r.limitations, /No frame, slab, column/);
  assert.match(r.limitations, /no.*design certification/i);
});
