import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

const origin = "https://civil-ai.pages.dev";

test("BOQ generation endpoint rejects requests without a verified Premium session", async () => {
  const response = await worker.fetch(new Request("https://backend.example/api/premium/boq/generate", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      request_key: "request-key-00000001",
      project_name: "Test",
      client_name: "Test",
      location: "Test",
      gst: 0,
      items: [{ description: "Concrete", quantity: 1, unit: "m³", rate: 100 }]
    })
  }), { DB: { prepare() { throw new Error("Unauthenticated request must not query database"); } } });

  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /Verified sign-in/);
});

test("BOQ generation endpoint rejects untrusted browser origins", async () => {
  const response = await worker.fetch(new Request("https://backend.example/api/premium/boq/generate", {
    method: "POST",
    headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
    body: "{}"
  }), { DB: { prepare() { throw new Error("Untrusted origin must not query database"); } } });

  assert.equal(response.status, 403);
});


import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createHash } from "node:crypto";

test("BOQ generation completes, reserves quota once, persists output and replays idempotently", async () => {
  const planId = "individual";
  const userId = "boq-test-owner";
  const token = "isolated-boq-session-token";
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const outputs = new Map();
  const usage = new Map();
  const db = {
    prepare(sql) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          if (sql.includes("SELECT u.id, u.email, u.email_verified, s.expires_at")) {
            assert.equal(this.values[0], tokenHash);
            return { id: userId, email: "boq-test@example.invalid", email_verified: 1, expires_at: Math.floor(Date.now() / 1000) + 3600 };
          }
          if (sql.includes("SELECT plan_id FROM premium_entitlements")) return { plan_id: planId };
          if (sql.includes("SELECT status, payload_json, feature_key, plan_id FROM premium_outputs")) {
            const row = [...outputs.values()].find(item => item.user_id === this.values[0] && item.request_key === this.values[1]);
            return row ? { status: row.status, payload_json: row.payload_json, feature_key: row.feature_key, plan_id: row.plan_id } : null;
          }
          if (sql.includes("INSERT INTO premium_usage")) {
            const [owner, feature, period, amount] = this.values;
            const key = owner + ":" + feature + ":" + period;
            const next = (usage.get(key) || 0) + amount;
            usage.set(key, next);
            return { used_count: next };
          }
          if (sql.includes("SELECT used_count FROM premium_usage")) {
            const [owner, feature, period] = this.values;
            return { used_count: usage.get(owner + ":" + feature + ":" + period) || 0 };
          }
          throw new Error("Unexpected first() query: " + sql);
        },
        async run() {
          if (sql.includes("INSERT OR IGNORE INTO premium_outputs")) {
            const [id, owner, requestKey, plan, createdAt] = this.values;
            if ([...outputs.values()].some(row => row.user_id === owner && row.request_key === requestKey)) return { meta: { changes: 0 } };
            outputs.set(id, { id, user_id: owner, request_key: requestKey, feature_key: "boq_generations", plan_id: plan, status: "processing", payload_json: "{}", created_at: createdAt });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE premium_outputs SET status = 'completed'")) {
            const [payload, id, owner] = this.values;
            const row = outputs.get(id);
            if (row && row.user_id === owner) {
              row.status = "completed"; row.payload_json = payload;
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 0 } };
          }
          throw new Error("Unexpected run() query: " + sql);
        }
      };
    }
  };
  const body = {
    request_key: "boq-api-request-key-0001",
    project_name: "Test building", client_name: "Test client", location: "Kolkata",
    gst: 18, items: [{ description: "RCC concrete", quantity: 2, unit: "m³", rate: 5000 }]
  };
  const makeRequest = () => new Request("https://worker.test/api/premium/boq/generate", {
    method: "POST",
    headers: {
      Origin: "https://civil-ai.pages.dev",
      Cookie: "__Host-civilai_session=" + token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });
  const env = { DB: db };
  const firstResponse = await worker.fetch(makeRequest(), env);
  assert.equal(firstResponse.status, 200);
  const firstPayload = await firstResponse.json();
  assert.equal(firstPayload.feature, "boq_generations");
  assert.equal(firstPayload.plan, planId);
  assert.equal(firstPayload.subtotal, 10000);
  assert.equal(firstPayload.tax_amount, 1800);
  assert.equal(firstPayload.grand_total, 11800);
  assert.equal(firstPayload.quota.used, 1);
  const saved = outputs.get(firstPayload.output_id);
  assert.ok(saved);
  assert.equal(saved.status, "completed");
  assert.deepEqual(JSON.parse(saved.payload_json), firstPayload);

  const retryResponse = await worker.fetch(makeRequest(), env);
  assert.equal(retryResponse.status, 200);
  assert.deepEqual(await retryResponse.json(), firstPayload);
  assert.equal(outputs.size, 1);
  assert.equal(usage.get(userId + ":boq_generations:" + firstPayload.quota.period), 1,
    "idempotent BOQ retry must not reserve another quota unit");
});

test("CSV export neutralizes spreadsheet formula prefixes and preserves ordinary values", async () => {
  const html = await readFile(new URL("../premium-workspace.html", import.meta.url), "utf8");
  const match = html.match(/function escapeCsvCell\\(value\\)\\s*\\{[\\s\\S]*?\\n\\}/);
  assert.ok(match, "shared CSV cell escaper must exist in Premium Workspace");
  const escapeCsvCell = vm.runInNewContext("(" + match[0] + "; escapeCsvCell)");
  for (const prefix of ["=", "+", "-", "@", "\\t=", "\\r=", "\\n="]) {
    assert.equal(escapeCsvCell(prefix + "1+1").startsWith('"\\''), true, "unsafe prefix " + JSON.stringify(prefix));
  }
  assert.equal(escapeCsvCell("Concrete, M25"), '"Concrete, M25"');
  assert.equal(escapeCsvCell('Quoted "value"'), '"Quoted ""value"""');
});
