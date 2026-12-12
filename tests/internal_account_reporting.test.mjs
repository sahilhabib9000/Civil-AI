import test from "node:test";
import assert from "node:assert/strict";
import { buildInternalAccountExclusion } from "../worker/internal-accounts.js";

test("internal account exclusion normalizes and deduplicates configured admin emails", () => {
  const result = buildInternalAccountExclusion("u.email", [
    " Owner@CivilAI.example ",
    "owner@civilai.example",
    "ADMIN@CivilAI.example"
  ]);
  assert.equal(result.sql, "lower(u.email) NOT IN (?, ?)");
  assert.deepEqual(result.bindings, ["owner@civilai.example", "admin@civilai.example"]);
});

test("no configured internal accounts leaves customer query unrestricted", () => {
  assert.deepEqual(buildInternalAccountExclusion("email", []), {
    sql: "1 = 1",
    bindings: []
  });
});

test("internal account exclusion rejects unsafe SQL column expressions", () => {
  assert.throws(() => buildInternalAccountExclusion("email) OR 1=1 --", ["owner@example.com"]), TypeError);
});

test("internal account exclusion does not treat blank or non-string entries as accounts", () => {
  assert.deepEqual(buildInternalAccountExclusion("email", [" ", null, 42]), {
    sql: "1 = 1",
    bindings: []
  });
});
