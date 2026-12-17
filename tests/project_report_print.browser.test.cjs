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

const reportPayload = {
  feature: "report_generations",
  plan: "individual",
  output_id: "isolated-report-output",
  title: "Browser Test Road — Project Report",
  generated_at: "2026-12-17T12:00:00.000Z",
  sections: [
    { heading: "Project Overview", content: "Browser test project overview." },
    { heading: "Scope", content: ["Earthwork", "Pavement"] }
  ],
  limitations: "Draft only; verify all project information before formal issue.",
  quota: { used: 1, limit: 1, remaining: 0, period: "2026-12" }
};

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

async function openReportPage(responseStatus = 200) {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.__printCallCount = 0;
    window.print = () => { window.__printCallCount += 1; };
  });
  await page.route("**/api/**", async route => {
    const request = route.request();
    if (request.url().includes("/api/premium/usage")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          premium_access: true,
          plan: { id: "individual", name: "Individual", interval: "month", price: { INR: 599 } },
          period: "2026-12",
          usage: { report_generations: { used: 0, limit: 1, remaining: 1 } }
        })
      });
    }
    if (request.url().includes("/api/premium/reports/generate")) {
      return route.fulfill({
        status: responseStatus,
        contentType: "application/json",
        body: JSON.stringify(responseStatus === 200 ? reportPayload : { error: "Synthetic report failure" })
      });
    }
    return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "Unexpected API request in isolated browser test" }) });
  });
  await page.goto(baseUrl + "/premium-workspace.html");
  await page.locator("#reportForm").waitFor({ state: "visible" });
  return page;
}

async function fillValidReport(page) {
  const form = page.locator("#reportForm");
  await form.locator('[name="project_name"]').fill("Browser Test Road");
  await form.locator('[name="client_name"]').fill("Test Client");
  await form.locator('[name="location"]').fill("Kolkata");
  await form.locator('[name="project_type"]').fill("Road work");
  await form.locator('[name="objective"]').fill("Prepare a draft report from supplied project facts.");
  await form.locator('[name="scope"]').fill("Earthwork\\nPavement");
  await form.locator('[name="facts"]').fill("Length: 1.2 km");
}

test("Project Report browser flow renders a successful API draft and enables Print / Save as PDF", async () => {
  const page = await openReportPage(200);
  const requests = [];
  page.on("request", request => {
    if (request.url().includes("/api/premium/reports/generate")) requests.push(request);
  });

  const printButton = page.locator("#printReport");
  assert.equal(await printButton.isVisible(), false);
  await fillValidReport(page);
  await page.locator('#reportForm button[type="submit"]').click();

  await page.getByText("Browser Test Road — Project Report", { exact: true }).waitFor();
  assert.equal(await page.locator("#reportResult").isVisible(), true);
  assert.equal(await printButton.isVisible(), true);
  assert.match(await page.locator("#reportResult").innerText(), /Browser test project overview/);
  assert.match(await page.locator("#reportResult").innerText(), /Draft only/);
  assert.equal(requests.length, 1);
  const sent = requests[0].postDataJSON();
  assert.equal(sent.project_name, "Browser Test Road");
  assert.deepEqual(sent.scope, ["Earthwork", "Pavement"]);
  assert.deepEqual(sent.project_facts, { Length: "1.2 km" });
  assert.ok(sent.request_key, "report request must include an idempotency key");

  await page.evaluate(() => window.print());
  assert.equal(await page.evaluate(() => window.__printCallCount), 1);

  await page.emulateMedia({ media: "print" });
  assert.equal(await page.locator("#report").evaluate(el => getComputedStyle(el).display), "block");
  assert.equal(await page.locator("#reportResult").evaluate(el => getComputedStyle(el).display), "block");
  assert.equal(await page.locator("#reportForm").evaluate(el => getComputedStyle(el).display), "none");
  assert.equal(await page.locator("header").evaluate(el => getComputedStyle(el).display), "none");
  assert.equal(await printButton.evaluate(el => getComputedStyle(el).display), "none");
  await page.close();
});

test("failed Project Report request keeps the Print / Save as PDF action hidden", async () => {
  const page = await openReportPage(500);
  await fillValidReport(page);
  await page.locator('#reportForm button[type="submit"]').click();
  await page.getByText("Synthetic report failure", { exact: false }).waitFor();
  assert.equal(await page.locator("#reportResult").isVisible(), false);
  assert.equal(await page.locator("#printReport").isVisible(), false);
  assert.equal(await page.evaluate(() => window.__printCallCount), 0);
  await page.close();
});
