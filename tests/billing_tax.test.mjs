import test from "node:test";
import assert from "node:assert/strict";
import { calculateBillingTax, validateGstin } from "../worker/billing-tax.js";

const sellerEnv = {
  CIVIL_AI_GST_REGISTERED: "true",
  CIVIL_AI_GSTIN: "19ABCDE1234F1Z5",
  CIVIL_AI_GST_STATE_CODE: "19",
  CIVIL_AI_GST_RATE_BPS: "1800"
};

test("validates GSTIN format and state prefix", () => {
  assert.equal(validateGstin("19ABCDE1234F1Z5", "19"), true);
  assert.equal(validateGstin("27ABCDE1234F1Z5", "19"), false);
  assert.equal(validateGstin("not-a-gstin", "19"), false);
});

test("calculates intra-state CGST and SGST in integer paise", async () => {
  const result = await calculateBillingTax({
    taxableAmountMinor: 10000, currency: "INR", planId: "individual",
    buyer: { country: "IN", customer_type: "business", tax_id: "19ABCDE1234F1Z5",
      address: { country: "IN", state_code: "19" } },
    env: sellerEnv
  });
  assert.equal(result.status, "calculated");
  assert.equal(result.supply_type, "intra_state");
  assert.equal(result.cgst_minor, 900);
  assert.equal(result.sgst_minor, 900);
  assert.equal(result.igst_minor, 0);
  assert.equal(result.total_amount_minor, 11800);
});

test("calculates inter-state IGST and rejects mismatched GSTIN state", async () => {
  const result = await calculateBillingTax({
    taxableAmountMinor: 10000, currency: "INR", planId: "individual",
    buyer: { country: "IN", tax_id: "27ABCDE1234F1Z5",
      address: { country: "IN", state_code: "27" } },
    env: sellerEnv
  });
  assert.equal(result.status, "calculated");
  assert.equal(result.supply_type, "inter_state");
  assert.equal(result.igst_minor, 1800);
  assert.equal(result.cgst_minor + result.sgst_minor, 0);

  const invalid = await calculateBillingTax({
    taxableAmountMinor: 10000, currency: "INR",
    buyer: { country: "IN", tax_id: "19ABCDE1234F1Z5",
      address: { country: "IN", state_code: "27" } },
    env: sellerEnv
  });
  assert.equal(invalid.status, "invalid");
  assert.equal(invalid.reason, "buyer_gstin_invalid_or_state_mismatch");
});

test("fails closed when seller GST registration configuration is incomplete", async () => {
  const result = await calculateBillingTax({
    taxableAmountMinor: 10000, currency: "INR",
    buyer: { country: "IN", address: { country: "IN", state_code: "19" } },
    env: {}
  });
  assert.equal(result.status, "needs_configuration");
});

test("requires a configured external tax provider for non-Indian customers", async () => {
  const result = await calculateBillingTax({
    taxableAmountMinor: 1299, currency: "USD", planId: "individual",
    buyer: { country: "US", address: { country: "US", postal_code: "10001" } },
    env: {}
  });
  assert.equal(result.status, "needs_configuration");
  assert.equal(result.reason, "international_tax_provider_not_configured");
});

test("rejects country/address mismatch and floating point amounts", async () => {
  const mismatch = await calculateBillingTax({
    taxableAmountMinor: 10000, currency: "INR",
    buyer: { country: "IN", address: { country: "US", state_code: "19" } },
    env: sellerEnv
  });
  assert.equal(mismatch.status, "invalid");
  assert.equal(mismatch.reason, "billing_address_country_must_match_customer_country");

  const float = await calculateBillingTax({
    taxableAmountMinor: 100.5, currency: "INR",
    buyer: { country: "IN", address: { country: "IN", state_code: "19" } },
    env: sellerEnv
  });
  assert.equal(float.status, "invalid");
});
