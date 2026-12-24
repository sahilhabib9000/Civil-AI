import test from "node:test";
import assert from "node:assert/strict";
import { enqueueBillingEmail, processBillingEmailOutbox } from "../worker/billing-notifications.js";

class OutboxDb {
  constructor(rows = []) { this.rows = rows; }
  prepare(sql) {
    const db = this;
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async run() {
        if (sql.includes("INSERT OR IGNORE INTO billing_email_outbox")) {
          if (db.rows.some(row => row.event_key === values[1])) return { meta: { changes: 0 } };
          db.rows.push({ id: values[0], event_key: values[1], user_id: values[2], recipient: values[3], subject: values[4], text_body: values[5], status: "pending", attempts: 0, attachments_json: values[6], next_attempt_at: values[7], created_at: values[8] });
          return { meta: { changes: 1 } };
        }
        const row = db.rows.find(item => item.id === (sql.includes("SET status = 'sent'") ? values[1] : values[4]));
        if (row && sql.includes("SET status = 'sent'")) { row.status = "sent"; row.sent_at = values[0]; }
        else if (row) { row.attempts = values[0]; row.status = values[1]; row.next_attempt_at = values[2]; }
        return { meta: { changes: row ? 1 : 0 } };
      },
      async all() { return { results: db.rows.filter(row => row.status === "pending" && row.next_attempt_at <= values[0]).slice(0, values[1]) }; }
    };
  }
}

test("billing notification outbox enqueues once per event key", async () => {
  const db = new OutboxDb();
  const message = { eventKey: "payment:pay_1:confirmed", userId: "user-1", recipient: "customer@example.test", subject: "Payment received", text: "Payment received." };
  assert.deepEqual(await enqueueBillingEmail(db, message), { queued: true, duplicate: false });
  assert.deepEqual(await enqueueBillingEmail(db, message), { queued: false, duplicate: true });
  assert.equal(db.rows.length, 1);
});

test("billing notification outbox rejects invalid recipient", async () => {
  const db = new OutboxDb();
  assert.deepEqual(await enqueueBillingEmail(db, { eventKey: "e", userId: "u", recipient: "bad", subject: "s", text: "t" }), { queued: false, reason: "notification_input_invalid" });
  assert.equal(db.rows.length, 0);
});

test("billing notification sender sends escaped HTML and marks row sent", async () => {
  const db = new OutboxDb([{ id: "outbox-1", recipient: "customer@example.test", subject: "Payment", text_body: "Hello <Customer>", status: "pending", attempts: 0, next_attempt_at: 100 }]);
  const originalFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, options) => { sent = { url: String(url), options, body: JSON.parse(options.body) }; return new Response("{}", { status: 200 }); };
  try {
    assert.deepEqual(await processBillingEmailOutbox({ DB: db, RESEND_API_KEY: "re_test", EMAIL_FROM: "CIVIL AI <billing@example.test>" }, { now: 100 }), { processed: 1 });
    assert.equal(db.rows[0].status, "sent");
    assert.ok(sent.body.html.includes("&lt;Customer&gt;"));
    assert.equal(sent.options.headers["Idempotency-Key"], "civil-ai-billing-outbox-1");
  } finally { globalThis.fetch = originalFetch; }
});

test("billing notification sender retries provider errors", async () => {
  const db = new OutboxDb([{ id: "outbox-2", recipient: "customer@example.test", subject: "Payment", text_body: "Failed", status: "pending", attempts: 0, next_attempt_at: 100 }]);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 503 });
  try {
    await processBillingEmailOutbox({ DB: db, RESEND_API_KEY: "re_test", EMAIL_FROM: "CIVIL AI <billing@example.test>" }, { now: 100 });
    assert.equal(db.rows[0].status, "pending");
    assert.equal(db.rows[0].attempts, 1);
    assert.ok(db.rows[0].next_attempt_at > 100);
  } finally { globalThis.fetch = originalFetch; }
});

test("billing notification sender skips safely when not configured", async () => {
  assert.deepEqual(await processBillingEmailOutbox({ DB: new OutboxDb() }, { now: 100 }), { processed: 0, skipped: "email_not_configured" });
});

test("billing email outbox persists PDF attachments", async () => {
  const db = new OutboxDb();
  const attachment = { filename: "receipt.pdf", content: "JVBERi0xLjQ=" };
  const result = await enqueueBillingEmail(db, {
    eventKey: "payment:pay_2:captured", userId: "user-2",
    recipient: "customer@example.test", subject: "Receipt",
    text: "Your receipt is attached.", attachments: [attachment]
  });
  assert.equal(result.queued, true);
  assert.deepEqual(JSON.parse(db.rows[0].attachments_json), [attachment]);
});

test("billing email sender includes persisted PDF attachments in Resend payload", async () => {
  const attachment = { filename: "receipt.pdf", content: "JVBERi0xLjQ=" };
  const db = new OutboxDb([{ id: "outbox-pdf", recipient: "customer@example.test", subject: "Receipt", text_body: "Attached", attachments_json: JSON.stringify([attachment]), status: "pending", attempts: 0, next_attempt_at: 100 }]);
  const originalFetch = globalThis.fetch;
  let payload;
  globalThis.fetch = async (_url, options) => { payload = JSON.parse(options.body); return new Response("{}", { status: 200 }); };
  try {
    await processBillingEmailOutbox({ DB: db, RESEND_API_KEY: "re_test", EMAIL_FROM: "CIVIL AI <billing@example.test>" }, { now: 100 });
    assert.deepEqual(payload.attachments, [attachment]);
  } finally { globalThis.fetch = originalFetch; }
});
