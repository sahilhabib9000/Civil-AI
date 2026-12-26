const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const html = fs.readFileSync(path.join(__dirname, "..", "premium-workspace.html"));
let server;
let browser;
let baseUrl;

const pdfStub = `
window.pdfjsLib = {
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: Promise.resolve({
    numPages: window.__fakePdfPages || 2,
    destroy: async () => { window.__pdfDocumentDestroyed = true; },
    getPage: async (pageNo) => ({
      getViewport: () => ({ width: 640, height: 480 }),
      render: () => ({ promise: Promise.resolve() })
    })
  }) })
};`;
const ocrStub = `
window.Tesseract = {
  createWorker: async () => ({
    setParameters: async () => {},
    recognize: async () => ({ data: { text: "DRAWING NOTE\\nCONCRETE M25", confidence: 93 } }),
    terminate: async () => {}
  })
};`;

test.before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/" || req.url === "/premium-workspace.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  baseUrl = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ headless: true });
});

test.after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

async function openTakeoffPage(fakePages = 2) {
  const page = await browser.newPage();
  await page.addInitScript(pages => { window.__fakePdfPages = pages; window.__pdfDocumentDestroyed = false; }, fakePages);
  await page.route("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js", route =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: pdfStub }));
  await page.route("https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js", route =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: ocrStub }));
  await page.goto(baseUrl + "/premium-workspace.html");
  await page.locator('[data-tab="takeoff"]').click();
  await page.locator("#takeoff").waitFor({ state: "visible" });
  return page;
}

function pdfFile(name = "drawing.pdf") {
  return { name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\\nCIVIL AI browser test") };
}

test("PDF/OCR browser flow renders each selected page and exposes editable OCR draft", async () => {
  const page = await openTakeoffPage(2);
  const postRequests = [];
  page.on("request", request => {
    if (request.method() !== "GET" && request.url().includes("/api/")) postRequests.push(request.url());
  });
  await page.locator("#takeoffPdf").setInputFiles(pdfFile());
  await page.locator("#takeoffOcrPages").fill("2");
  await page.locator("#runTakeoffOcr").click();
  await page.getByText("OCR finished for 2 page(s)", { exact: false }).waitFor();
  assert.equal(await page.locator("#takeoffOcrPagesResult section").count(), 2);
  assert.equal(await page.locator("#takeoffOcrPagesResult textarea").count(), 2);
  assert.match(await page.locator("#takeoffOcrPagesResult textarea").first().inputValue(), /DRAWING NOTE/);
  assert.match(await page.locator("#takeoffOcrPagesResult").innerText(), /OCR confidence: 93%/);
  assert.equal(await page.locator("#takeoffItems").innerText(), "No measurements added yet.");
  assert.deepEqual(postRequests, [], "PDF bytes and OCR text must not be posted to the CIVIL AI API");
  assert.equal(await page.locator("#runTakeoffOcr").isDisabled(), false);
  assert.equal(await page.evaluate(() => window.__pdfDocumentDestroyed), true, "PDF document resources should be released after OCR");
  await page.close();
});

test("PDF/OCR rejects page limits above 30 before loading libraries", async () => {
  const page = await openTakeoffPage(2);
  let libraryRequests = 0;
  page.on("request", request => {
    if (request.url().includes("pdf.min.js") || request.url().includes("tesseract.min.js")) libraryRequests++;
  });
  await page.locator("#takeoffPdf").setInputFiles(pdfFile());
  await page.locator("#takeoffOcrPages").fill("31");
  await page.locator("#runTakeoffOcr").click();
  await page.getByText("Choose between 1 and 30 pages to process.", { exact: false }).waitFor();
  assert.equal(libraryRequests, 0);
  await page.close();
});

test("PDF/OCR stops PDFs over 30 pages and restores the button", async () => {
  const page = await openTakeoffPage(31);
  await page.locator("#takeoffPdf").setInputFiles(pdfFile());
  await page.locator("#runTakeoffOcr").click();
  await page.getByText("PDF/OCR stopped: This first release supports PDFs up to 30 pages.", { exact: false }).waitFor();
  assert.equal(await page.locator("#runTakeoffOcr").isDisabled(), false);
  assert.equal(await page.locator("#takeoffOcrPagesResult section").count(), 0);
  await page.close();
});

test("PDF/OCR requires a PDF file and does not start OCR for a non-PDF", async () => {
  const page = await openTakeoffPage(2);
  await page.locator("#takeoffPdf").setInputFiles({
    name: "drawing.txt", mimeType: "text/plain", buffer: Buffer.from("not a PDF")
  });
  await page.locator("#runTakeoffOcr").click();
  await page.getByText("Only PDF files are supported.", { exact: false }).waitFor();
  assert.equal(await page.locator("#takeoffOcrPagesResult section").count(), 0);
  await page.close();
});


test("PDF/OCR requires a selected file and leaves the action available", async () => {
  const page = await openTakeoffPage(2);
  await page.locator("#runTakeoffOcr").click();
  await page.getByText("Select a PDF drawing first.", { exact: false }).waitFor();
  assert.equal(await page.locator("#runTakeoffOcr").isDisabled(), false);
  await page.close();
});

test("PDF/OCR rejects files larger than 20 MB before loading libraries", async () => {
  const page = await openTakeoffPage(2);
  let libraryRequests = 0;
  page.on("request", request => {
    if (request.url().includes("pdf.min.js") || request.url().includes("tesseract.min.js")) libraryRequests++;
  });
  await page.locator("#takeoffPdf").setInputFiles({
    name: "oversized.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.alloc(20 * 1024 * 1024 + 1, 0)
  });
  await page.locator("#runTakeoffOcr").click();
  await page.getByText("PDF is larger than 20 MB. Please use a smaller or split PDF.", { exact: false }).waitFor();
  assert.equal(libraryRequests, 0);
  assert.equal(await page.locator("#runTakeoffOcr").isDisabled(), false);
  await page.close();
});


test("PDF/OCR clears the previous draft when a different file is selected", async () => {
  const page = await openTakeoffPage(2);
  await page.locator("#takeoffPdf").setInputFiles(pdfFile("first-drawing.pdf"));
  await page.locator("#runTakeoffOcr").click();
  await page.getByText("OCR finished for 2 page(s)", { exact: false }).waitFor();
  assert.equal(await page.locator("#takeoffOcrPagesResult section").count(), 2);
  await page.locator("#takeoffPdf").setInputFiles(pdfFile("second-drawing.pdf"));
  assert.equal(await page.locator("#takeoffOcrPagesResult section").count(), 0);
  await page.getByText("PDF selected: second-drawing.pdf", { exact: false }).waitFor();
  await page.close();
});
