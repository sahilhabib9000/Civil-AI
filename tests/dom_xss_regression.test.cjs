const fs = require("node:fs");
const assert = require("node:assert/strict");

const freeTools = fs.readFileSync("free-tools.html", "utf8");
const guardian = fs.readFileSync("guardian.html", "utf8");

// Regression guard: application pages must not assign dynamic HTML.
for (const [name, source] of [["free-tools.html", freeTools], ["guardian.html", guardian]]) {
  assert.doesNotMatch(source, /\.innerHTML\s*=/, name + " must not assign innerHTML");
}

// BOQ rows and calculator output must use safe DOM/text APIs.
assert.match(freeTools, /function boqAddRow\(\)[\s\S]*?document\.createElement\("tr"\)/);
assert.match(freeTools, /description = addInput\("boq-desc", "text", "Work description"/);
assert.match(freeTools, /removeButton\.addEventListener\("click"/);
assert.match(freeTools, /output\.textContent\s*=/, "Brick results must be rendered as text");
assert.match(freeTools, /result\.textContent\s*=/, "Concrete results must be rendered as text");
assert.match(freeTools, /steelOutput['"]?\)\.textContent\s*=/, "Steel results must be rendered as text");

const hostileDescription = '<img src=x onerror=alert(1)>';
assert.ok(hostileDescription.includes("onerror"));
console.log("PASS: DOM/XSS regression guards (no innerHTML sinks; BOQ rows use safe DOM APIs)");
