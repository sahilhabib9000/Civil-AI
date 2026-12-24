import test from "node:test";
import assert from "node:assert/strict";
import { buildPaymentReceiptPdf } from "../worker/payment-receipts.js";

test("payment receipt PDF is a valid PDF and clearly not a tax invoice", () => {
  const encoded = buildPaymentReceiptPdf({
    receiptNumber: "CIVIL-R-20261224-AB12CD34",
    customerEmail: "customer@example.test",
    planName: "Individual",
    amountMinor: 59900,
    currency: "INR",
    paymentId: "pay_test_123",
    capturedAt: 1798118400
  });
  const binary = atob(encoded);
  assert.ok(binary.startsWith("%PDF-1.4"));
  assert.ok(binary.includes("PAYMENT RECEIPT - NOT A TAX INVOICE"));
  assert.ok(binary.includes("INR 599.00"));
  assert.ok(binary.includes("pay_test_123"));
  assert.ok(binary.endsWith("%%EOF"));
});

test("payment receipt PDF rejects unsupported currency and invalid amounts", () => {
  const base = {
    receiptNumber: "R-1", customerEmail: "a@example.test", planName: "Individual",
    amountMinor: 59900, currency: "INR", paymentId: "pay_123", capturedAt: 100
  };
  assert.throws(() => buildPaymentReceiptPdf({ ...base, currency: "USD" }), /payment_receipt_input_invalid/);
  assert.throws(() => buildPaymentReceiptPdf({ ...base, amountMinor: -1 }), /payment_receipt_input_invalid/);
});
