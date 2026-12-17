import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const html = await readFile(new URL("../premium-workspace.html", import.meta.url), "utf8");

test("Cost Estimate CSV download works in an isolated mocked browser without calling the Premium API", () => {
  const start = html.indexOf("function escapeCsvCell(value)");
  const end = html.indexOf("\nlet latestBoqCsv", start);
  assert.notEqual(start, -1, "CSV helper should exist");
  assert.notEqual(end, -1, "CSV helper section should have a clear end");
  const helpers = html.slice(start, end);

  let downloadedBlob = null;
  let clickedLink = null;
  let revokedUrl = null;
  const appended = [];
  const removed = [];
  class MockBlob {
    constructor(parts, options) {
      this.parts = parts;
      this.type = options?.type;
      downloadedBlob = this;
    }
  }
  const document = {
    createElement(tag) {
      assert.equal(tag, "a");
      const link = {
        click() { clickedLink = { href: this.href, download: this.download }; },
        remove() { removed.push(this); }
      };
      return link;
    },
    body: { append(link) { appended.push(link); } }
  };
  const URL = {
    createObjectURL(blob) {
      assert.equal(blob, downloadedBlob);
      return "blob:mock-cost-estimate";
    },
    revokeObjectURL(url) { revokedUrl = url; }
  };

  const context = { Blob: MockBlob, URL, document };
  vm.runInNewContext(helpers + "\ndownloadCsv('civil-ai-cost-estimate.csv', rows);", {
    ...context,
    rows: [
      ["Description", "Quantity", "Unit", "Rate", "Amount"],
      ["Concrete", 2, "m3", 25000, 50000],
      ["User item", "=1+1", "item", 0, 0],
      ["Quoted, item", 'A "quoted" item', "nos", 10, 10],
      ["Grand total", 67260, "", "", ""]
    ]
  });

  assert.ok(downloadedBlob, "download should create a Blob");
  assert.equal(downloadedBlob.type, "text/csv;charset=utf-8");
  const csv = downloadedBlob.parts.join("");
  assert.ok(csv.startsWith("\uFEFF"), "CSV should include UTF-8 BOM");
  assert.ok(csv.includes('"\'=1+1"'), "formula-like cell should be neutralized");
  assert.ok(csv.includes('"A ""quoted"" item"'), "quotes should be escaped");
  assert.ok(csv.includes('"Quoted, item"'), "comma-containing cells should be quoted");
  assert.ok(csv.includes("\r\n"), "CSV rows should use CRLF separators");
  assert.deepEqual(clickedLink, { href: "blob:mock-cost-estimate", download: "civil-ai-cost-estimate.csv" });
  assert.equal(appended.length, 1, "download link should be attached before clicking");
  assert.equal(removed.length, 1, "temporary link should be removed after clicking");
  assert.equal(revokedUrl, "blob:mock-cost-estimate", "object URL should be revoked");
});
