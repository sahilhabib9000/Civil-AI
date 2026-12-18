import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../premium-workspace.html", import.meta.url), "utf8");
const fixture = await readFile(new URL("../cost-estimate-csv-browser-test.html", import.meta.url), "utf8");

function extractHelper(source) {
  const escape = source.match(/function escapeCsvCell\\(value\\)\\{[\\s\\S]*?\\n\\}/);
  const download = source.match(/function downloadCsv\\(filename,rows\\)\\{[\\s\\S]*?\\n\\}/);
  assert.ok(escape, "CSV escaping helper should exist");
  assert.ok(download, "CSV download helper should exist");
  return escape[0] + "\\n" + download[0];
}

test("isolated real-browser CSV fixture uses the exact production CSV helper", () => {
  const productionHelper = extractHelper(app);
  const fixtureHelper = extractHelper(fixture);
  assert.equal(fixtureHelper, productionHelper);
  assert.match(fixture, /civil-ai-cost-estimate-browser-test\.csv/);
  assert.match(fixture, /synthetic rows rather than a generated Premium estimate/);
  assert.doesNotMatch(fixture, /fetch\s*\(/, "fixture must not call any API");
  assert.doesNotMatch(fixture, /\/api\//, "fixture must not call Premium API routes");
});

test("browser fixture exercises the exact production Cost Estimate payload-to-CSV mapping", () => {
  const mapping = app.match(/function buildCostEstimateCsvRows\(d\)\{[\s\S]*?\n\}/);
  assert.ok(mapping, "production Cost Estimate mapping helper should exist");
  assert.ok(fixture.includes(mapping[0]), "browser fixture must use the exact production mapping helper");
  assert.match(fixture, /buildCostEstimateCsvRows\(\{/);
  assert.match(fixture, /grand_total:67271\.8/);
  assert.doesNotMatch(fixture, /fetch\s*\(/, "fixture must not call any API");
  assert.doesNotMatch(fixture, /\/api\//, "fixture must not call Premium API routes");
});
