import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../premium-workspace.html", import.meta.url), "utf8");

function handlerBetween(start, end) {
  const from = html.indexOf(start);
  assert.notEqual(from, -1, "handler start should exist: " + start);
  const to = html.indexOf(end, from + start.length);
  assert.notEqual(to, -1, "handler end should exist: " + end);
  return html.slice(from, to);
}

test("all four business tools expose their intended output/export action", () => {
  assert.match(html, /id="exportBoqCsv"[^>]*hidden/);
  assert.match(html, /id="printReport"[^>]*hidden/);
  assert.match(html, /id="exportCostCsv"[^>]*hidden/);
  assert.match(html, /id="exportStructuralCsv"[^>]*hidden/);
  assert.match(html, /civil-ai-boq\.csv/);
  assert.match(html, /civil-ai-cost-estimate\.csv/);
  assert.match(html, /civil-ai-beam-analysis\.csv/);
  assert.match(html, /window\.print\(\)/);
});

test("structural export contains the displayed analysis values and limitations", () => {
  const structural = handlerBetween(
    'document.getElementById("structuralForm").addEventListener',
    'function addBoqRow()'
  );
  for (const field of [
    "result.model", "result.span_m", "result.reactions_kn.left",
    "result.reactions_kn.right", "result.maximum_absolute_shear_kn",
    "result.estimated_maximum_positive_bending_moment_kn_m",
    "result.estimated_maximum_moment_location_m", "result.limitations"
  ]) assert.ok(structural.includes(field), "missing structural output field: " + field);
  assert.match(structural, /exportStructuralCsv/);
});

test("a new or failed calculation cannot leave a previous CSV export available", () => {
  const boq = handlerBetween('document.getElementById("boqForm").addEventListener', 'function appendReportContent');
  const takeoff = handlerBetween('document.getElementById("calculateTakeoff").addEventListener', 'let rowIndex=0');
  const cost = handlerBetween('document.getElementById("costForm").addEventListener', 'async function loadTeam');
  const structural = handlerBetween('document.getElementById("structuralForm").addEventListener', 'function addBoqRow()');
  for (const [name, source, state, button] of [
    ["BOQ",boq,"latestBoqCsv","exportBoqCsv"],
    ["Takeoff",takeoff,"latestTakeoffCsv","exportTakeoffCsv"],
    ["Cost estimate",cost,"latestCostCsv","exportCostCsv"],
    ["Structural analysis",structural,"latestStructuralCsv","exportStructuralCsv"]
  ]) {
    assert.match(source, new RegExp(state + "=null"), name + " must clear stale export data");
    assert.ok(source.includes(button + '"') && source.includes(".hidden=true"), name + " must hide export before request");
  }
});

test("report PDF action is hidden until a fresh report succeeds", () => {
  const report = handlerBetween('document.getElementById("reportForm").addEventListener', 'document.getElementById("mixForm").addEventListener');
  assert.match(report, /print\.hidden=true/);
  assert.match(report, /print\.hidden=false/);
});
