import test from "node:test";
import assert from "node:assert/strict";
import { encryptBillingProfile, decryptBillingProfile } from "../worker/billing.js";

const key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

test("billing profile encryption round-trips and does not expose tax ID", async () => {
  const profile = {
    country: "IN", customer_type: "business", legal_name: "Example Engineering",
    address: { line1: "Test Road", city: "Kolkata", state_code: "19", postal_code: "700001", country: "IN" },
    tax_id: "19ABCDE1234F1Z5", tax_id_type: "GSTIN"
  };
  const encrypted = await encryptBillingProfile(profile, { CIVIL_AI_BILLING_ENCRYPTION_KEY: key });
  assert.equal(encrypted.includes("19ABCDE1234F1Z5"), false);
  assert.deepEqual(await decryptBillingProfile(encrypted, { CIVIL_AI_BILLING_ENCRYPTION_KEY: key }), profile);
});

test("billing profile ciphertext authentication rejects tampering", async () => {
  const encrypted = await encryptBillingProfile({ tax_id: "SENSITIVE" }, { CIVIL_AI_BILLING_ENCRYPTION_KEY: key });
  const parts = encrypted.split(".");
  const first = parts[2][0];
  parts[2] = (first === "A" ? "B" : "A") + parts[2].slice(1);
  const changed = parts.join(".");
  await assert.rejects(() => decryptBillingProfile(changed, { CIVIL_AI_BILLING_ENCRYPTION_KEY: key }));
});

test("billing profile encryption fails closed without a 256-bit key", async () => {
  await assert.rejects(() => encryptBillingProfile({ tax_id: "SENSITIVE" }, {}));
});
