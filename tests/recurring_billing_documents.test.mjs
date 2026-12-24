import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSubscriptionPaymentReceiptPdf,
  buildRefundAdjustmentPdf
} from "../worker/payment-receipts.js";

test("recurring payment PDF includes a unique receipt, payment and billing cycle", () => {
  const pdf = atob(buildSubscriptionPaymentReceiptPdf({
    receiptNumber: "CIVIL-SR-1800000100-AB12CD34",
    customerEmail: "customer@example.test",
    planName: "Individual",
    amountMinor: 59900,
    currency: "INR",
    paymentId: "pay_cycle_2",
    capturedAt: 1802592100,
    subscriptionId: "sub_test_1",
    cycleStart: 1802592000,
    cycleEnd: 1805184000
  }));
  assert.ok(pdf.startsWith("%PDF-1.4"));
  assert.ok(pdf.includes("RECURRING PAYMENT RECEIPT - NOT A TAX INVOICE"));
  assert.ok(pdf.includes("CIVIL-SR-1800000100-AB12CD34"));
  assert.ok(pdf.includes("pay_cycle_2"));
  assert.ok(pdf.includes("sub_test_1"));
  assert.ok(pdf.includes("Billing period:"));
  assert.ok(pdf.includes("INR 599.00"));
  assert.ok(pdf.endsWith("%%EOF"));
});

test("refund adjustment PDF is explicitly not a statutory tax credit note", () => {
  const pdf = atob(buildRefundAdjustmentPdf({
    statementNumber: "CIVIL-SRA-1800000100-AB12CD34",
    customerEmail: "customer@example.test",
    planName: "Individual",
    amountMinor: 59900,
    currency: "INR",
    paymentId: "pay_cycle_2",
    refundId: "rfnd_test_1",
    processedAt: 1802592200
  }));
  assert.ok(pdf.startsWith("%PDF-1.4"));
  assert.ok(pdf.includes("REFUND ADJUSTMENT STATEMENT - NOT A TAX CREDIT NOTE"));
  assert.ok(pdf.includes("rfnd_test_1"));
  assert.ok(pdf.includes("INR 599.00"));
  assert.ok(pdf.endsWith("%%EOF"));
});

test("subscription and refund PDFs reject invalid billing-cycle or amount inputs", () => {
  const base = {
    receiptNumber: "R-1", customerEmail: "a@example.test", planName: "Individual",
    amountMinor: 59900, currency: "INR", paymentId: "pay_1", capturedAt: 100,
    subscriptionId: "sub_1", cycleStart: 100, cycleEnd: 200
  };
  assert.throws(() => buildSubscriptionPaymentReceiptPdf({ ...base, cycleEnd: 100 }), /subscription_receipt_input_invalid/);
  assert.throws(() => buildRefundAdjustmentPdf({
    statementNumber: "S-1", customerEmail: "a@example.test", planName: "Individual",
    amountMinor: 0, currency: "INR", paymentId: "pay_1", refundId: "rfnd_1", processedAt: 100
  }), /refund_adjustment_input_invalid/);
});
