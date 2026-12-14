import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker from "../worker/index.js";

const origin = "https://civil-ai.pages.dev";
const sessionToken = "admin-test-session-token-12345678901234567890";
const tokenHash = createHash("sha256").update(sessionToken).digest("hex");
const adminEmail = "owner@civil-ai.example";

function request(path, { method = "GET", cookie = true, requestOrigin = origin } = {}) {
  return new Request("https://backend.example" + path, {
    method,
    headers: {
      Origin: requestOrigin,
      ...(cookie ? { Cookie: "__Host-civilai_session=" + sessionToken } : {})
    }
  });
}

function mockDb({ sessionEmail = adminEmail, verified = 1, onCustomerQuery = () => {} } = {}) {
  return {
    prepare(sql) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          if (sql.includes("FROM sessions s JOIN users u")) {
            assert.equal(this.values[0], tokenHash);
            return { id: "admin-user", email: sessionEmail, email_verified: verified, expires_at: Math.floor(Date.now() / 1000) + 3600 };
          }
          if (sql.includes("FROM users WHERE id = ?")) {
            onCustomerQuery(sql, this.values);
            return null;
          }
          throw new Error("Unexpected first() query: " + sql);
        },
        async all() { throw new Error("Unexpected all() query: " + sql); },
        async run() { throw new Error("Unexpected run() query: " + sql); }
      };
    }
  };
}

const env = db => ({ DB: db, ADMIN_EMAILS: " Owner@Civil-AI.example " });

test("Admin APIs deny requests without a session before customer data access", async () => {
  let queried = false;
  const response = await worker.fetch(request("/api/admin/customers"), {
    ...env(mockDb()),
    DB: { prepare() { queried = true; throw new Error("Unauthenticated request reached DB"); } }
  });
  assert.equal(response.status, 403);
  assert.equal(queried, false);
});

test("Admin APIs reject unverified and non-admin sessions", async () => {
  for (const options of [
    { sessionEmail: adminEmail, verified: 0 },
    { sessionEmail: "customer@example.com", verified: 1 }
  ]) {
    const response = await worker.fetch(request("/api/admin/customers"), env(mockDb(options)));
    assert.equal(response.status, 403);
  }
});

test("Admin APIs reject untrusted browser origins before database access", async () => {
  let queried = false;
  const response = await worker.fetch(request("/api/admin/customers", {
    requestOrigin: "https://attacker.example"
  }), {
    ...env(mockDb()),
    DB: { prepare() { queried = true; throw new Error("Untrusted origin reached DB"); } }
  });
  assert.equal(response.status, 403);
  assert.equal(queried, false);
});

test("Admin customer detail excludes configured internal/admin accounts in SQL", async () => {
  let querySeen = false;
  const db = mockDb({
    onCustomerQuery(sql, bindings) {
      querySeen = true;
      assert.match(sql, /lower\(email\) NOT IN \(\?\)/);
      assert.deepEqual(bindings, ["admin-user", adminEmail.toLowerCase()]);
    }
  });
  const response = await worker.fetch(request("/api/admin/customers/detail?id=admin-user"), env(db));
  assert.equal(response.status, 404);
  assert.equal(querySeen, true);
  assert.match((await response.json()).error, /Customer not found/);
});

test("Admin customer detail rejects unsupported methods", async () => {
  const response = await worker.fetch(request("/api/admin/customers/detail?id=customer-1", {
    method: "POST"
  }), env(mockDb()));
  assert.equal(response.status, 405);
});
