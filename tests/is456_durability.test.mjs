import test from "node:test";
import assert from "node:assert/strict";
import { selectIS456DurabilityLimits } from "../worker/is456-durability.js";

test("IS 456 exposure selector returns Table 5 limits and Table 6 aggregate adjustment", () => {
  const mild = selectIS456DurabilityLimits({ exposure_class:"mild", structural_type:"reinforced", nominal_max_aggregate_mm:20 });
  assert.equal(mild.minimum_cement_content_kg_m3, 300);
  assert.equal(mild.maximum_free_water_cement_ratio, 0.55);
  assert.equal(mild.minimum_grade, "M20");
  const severe10 = selectIS456DurabilityLimits({ exposure_class:"severe", structural_type:"reinforced", nominal_max_aggregate_mm:10 });
  assert.equal(severe10.minimum_cement_content_kg_m3, 360);
  assert.equal(severe10.maximum_free_water_cement_ratio, 0.45);
  const extreme40 = selectIS456DurabilityLimits({ exposure_class:"extreme", structural_type:"reinforced", nominal_max_aggregate_mm:40 });
  assert.equal(extreme40.minimum_cement_content_kg_m3, 330);
  assert.equal(extreme40.minimum_grade, "M40");
});

test("IS 456 selector requires explicit exposure, structural type and supported aggregate size", () => {
  assert.ok(selectIS456DurabilityLimits({ structural_type:"reinforced", nominal_max_aggregate_mm:20 }).error);
  assert.ok(selectIS456DurabilityLimits({ exposure_class:"extreme", structural_type:"RCC", nominal_max_aggregate_mm:20 }).error);
  assert.ok(selectIS456DurabilityLimits({ exposure_class:"extreme", structural_type:"reinforced", nominal_max_aggregate_mm:25 }).error);
});
