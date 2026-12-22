import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateCreditNoteAdjustment,
  validatePaidBillingDocumentInput
} from "../worker/billing-documents.js";

test("calculates a partial refund tax adjustment in integer minor units", () => {
  const result = calculateCreditNoteAdjustment({
    originalTaxableMinor: 10000,
    originalTaxMinor: 1800,
    originalTotalMinor: 11800,
    refundAmountMinor: 5900
  });
  assert.deepEqual(result, {
    status: "calculated",
    refund_amount_minor: 5900,
    taxable_adjustment_minor: 5000,
    tax_adjustment_minor: 900,
    remaining_refundable_minor: 5900,
    remaining_tax_minor: 900
  });
});

test("final partial refund consumes exact remaining tax without rounding residue", () => {
  const first = calculateCreditNoteAdjustment({
    originalTaxableMinor: 10000, originalTaxMinor: 1800, originalTotalMinor: 11800,
    refundAmountMinor: 4000
  });
  const second = calculateCreditNoteAdjustment({
    originalTaxableMinor: 10000, originalTaxMinor: 1800, originalTotalMinor: 11800,
    refundAmountMinor: 7800,
    alreadyRefundedMinor: 4000,
    alreadyRefundedTaxMinor: first.tax_adjustment_minor
  });
  assert.equal(first.tax_adjustment_minor + second.tax_adjustment_minor, 1800);
  assert.equal(second.remaining_refundable_minor, 0);
  assert.equal(second.remaining_tax_minor, 0);
});

test("rejects over-refunds, invalid money and inconsistent source totals", () => {
  assert.equal(calculateCreditNoteAdjustment({
    originalTaxableMinor: 10000, originalTaxMinor: 1800, originalTotalMinor: 11800,
    refundAmountMinor: 11801
  }).status, "invalid");
  assert.equal(calculateCreditNoteAdjustment({
    originalTaxableMinor: 10000.5, originalTaxMinor: 1800, originalTotalMinor: 11800,
    refundAmountMinor: 100
  }).status, "invalid");
  assert.equal(calculateCreditNoteAdjustment({
    originalTaxableMinor: 10000, originalTaxMinor: 1800, originalTotalMinor: 12000,
    refundAmountMinor: 100
  }).status, "invalid");
});

const validInput = {
  payment: { status: "captured", provider_payment_id: "pay_test_123", amount_minor: 11800, currency: "INR" },
  tax: { status: "calculated", taxable_amount_minor: 10000, total_tax_minor: 1800, total_amount_minor: 11800, currency: "INR" },
  seller: { legal_name: "CIVIL AI Seller", address: { line1: "Registered address" } },
  buyer: { legal_name: "Customer", country: "IN", address: { line1: "Billing address" } }
};

test("only accepts captured payments whose final tax total matches the paid amount", () => {
  assert.equal(validatePaidBillingDocumentInput(validInput).ready, true);
  assert.equal(validatePaidBillingDocumentInput({
    ...validInput, payment: { ...validInput.payment, status: "created" }
  }).reason, "verified_captured_payment_required");
  assert.equal(validatePaidBillingDocumentInput({
    ...validInput, payment: { ...validInput.payment, amount_minor: 10000 }
  }).reason, "final_tax_amount_must_match_captured_payment");
});

test("foreign document validation never assumes LUT or zero-rated export", () => {
  const result = validatePaidBillingDocumentInput({
    ...validInput,
    payment: { ...validInput.payment, currency: "USD" },
    tax: { ...validInput.tax, currency: "USD" },
    buyer: { ...validInput.buyer, country: "US" }
  });
  assert.equal(result.ready, true);
  assert.equal(result.document_type, "export_invoice");
  assert.equal(result.declaration.export_treatment, "not_assumed");
  assert.equal(result.declaration.lut_status, "not_configured");
});
