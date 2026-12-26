import test from "node:test";
import assert from "node:assert/strict";
import { calibrateDrawingScale, measureLine, polygonArea, extractDimensionLabels, generateBoqSuggestions } from "../takeoff-geometry.js";

test("drawing scale calibrates known 5 metre reference", () => {
  const scale = calibrateDrawingScale({x:0,y:0},{x:500,y:0},5,"m");
  assert.equal(scale.metresPerPixel,0.01);
  assert.equal(measureLine({x:0,y:0},{x:300,y:400},scale).metres,5);
});
test("calibration rejects invalid points and unsupported units", () => {
  assert.throws(()=>calibrateDrawingScale({x:1,y:1},{x:1,y:1},5),/different calibration points/);
  assert.ok(Math.abs(calibrateDrawingScale({x:0,y:0},{x:10,y:0},5,"ft").metresPerPixel-0.1524)<1e-10);\n  assert.throws(()=>calibrateDrawingScale({x:0,y:0},{x:10,y:0},5,"yd"),/Unsupported/);
});
test("polygon area uses calibrated square scale", () => {
  const scale=calibrateDrawingScale({x:0,y:0},{x:100,y:0},1);
  const result=polygonArea([{x:0,y:0},{x:400,y:0},{x:400,y:300},{x:0,y:300}],scale);
  assert.equal(result.squareMetres,12);
});
test("OCR dimension labels extract metric room dimensions", () => {
  const result=extractDimensionLabels("BEDROOM DIMENSION 5.00 m x 4.00 m\nLIVING 6.00 x 4.00 m",2,92);
  assert.equal(result.length,2);
  assert.equal(result[0].area_m2,20);
  assert.equal(result[1].perimeter_m,20);
  assert.equal(result[0].page_number,2);
  assert.equal(result[0].ocr_confidence,92);
});
test("BOQ suggestions create review-required area and perimeter items", () => {
  const [area,perimeter]=generateBoqSuggestions([{page_number:1,width_m:5,length_m:4}]);
  assert.equal(area.quantity,20); assert.equal(area.unit,"m²"); assert.equal(area.review_required,true);
  assert.equal(perimeter.quantity,18); assert.equal(perimeter.unit,"m");
});
test("dimension extraction ignores zero and implausible dimensions", () => {
  assert.equal(extractDimensionLabels("0 x 4 m 900 x 800 m").length,0);
});


test("architectural feet-inch dimensions convert to metric BOQ suggestions", () => {
  const result=extractDimensionLabels("PLOT 34'-0\" x 34'-0\"; BUILT UP 34'-0\" x 31'-0\"; GRID 11'-4\"",8,87);
  assert.equal(result.length,2);
  assert.ok(Math.abs(result[0].width_m-10.3632)<1e-8);
  assert.ok(Math.abs(result[0].area_m2-107.39586624)<1e-6);
  assert.ok(Math.abs(result[1].length_m-9.4488)<1e-8);
  assert.equal(result[0].ocr_confidence,87);
  assert.equal(result[0].review_required,true);
});
test("feet and inches calibration accepts architectural units", () => {
  const scale=calibrateDrawingScale({x:0,y:0},{x:100,y:0},34,"ft");
  assert.ok(Math.abs(scale.metresPerPixel-0.103632)<1e-10);
  assert.throws(()=>calibrateDrawingScale({x:0,y:0},{x:100,y:0},34,"yd"),/Unsupported/);
});
