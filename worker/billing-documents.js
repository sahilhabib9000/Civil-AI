function isMinor(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * Calculates a partial/full refund's proportional tax adjustment in integer
 * minor units. The caller must pass cumulative prior refund totals from the
 * immutable refund ledger; this function does not call a payment provider.
 */
export function calculateCreditNoteAdjustment({
  originalTaxableMinor,
  originalTaxMinor,
  originalTotalMinor,
  refundAmountMinor,
  alreadyRefundedMinor = 0,
  alreadyRefundedTaxMinor = 0
}) {
  const values = [originalTaxableMinor, originalTaxMinor, originalTotalMinor,
    refundAmountMinor, alreadyRefundedMinor, alreadyRefundedTaxMinor];
  if (!values.every(isMinor) || originalTotalMinor <= 0 ||
      originalTaxableMinor + originalTaxMinor !== originalTotalMinor ||
      refundAmountMinor <= 0 || alreadyRefundedMinor > originalTotalMinor ||
      alreadyRefundedTaxMinor > originalTaxMinor) {
    return { status: "invalid", reason: "refund_amounts_invalid" };
  }
  const remainingRefundable = originalTotalMinor - alreadyRefundedMinor;
  const remainingTax = originalTaxMinor - alreadyRefundedTaxMinor;
  if (refundAmountMinor > remainingRefundable) {
    return { status: "invalid", reason: "refund_exceeds_remaining_paid_amount" };
  }

  const completesRefund = refundAmountMinor === remainingRefundable;
  const taxAdjustmentMinor = completesRefund
    ? remainingTax
    : Math.min(remainingTax, Math.round(originalTaxMinor * refundAmountMinor / originalTotalMinor));
  if (taxAdjustmentMinor > refundAmountMinor) {
    return { status: "invalid", reason: "tax_adjustment_exceeds_refund" };
  }
  return {
    status: "calculated",
    refund_amount_minor: refundAmountMinor,
    taxable_adjustment_minor: refundAmountMinor - taxAdjustmentMinor,
    tax_adjustment_minor: taxAdjustmentMinor,
    remaining_refundable_minor: remainingRefundable - refundAmountMinor,
    remaining_tax_minor: remainingTax - taxAdjustmentMinor
  };
}

/**
 * Validate a provider-confirmed payment and tax result before a future invoice
 * writer is allowed to create an immutable ledger record. It deliberately
 * refuses to invent seller identity, buyer identity, tax, or LUT declarations.
 */
export function validatePaidBillingDocumentInput({
  payment,
  tax,
  seller,
  buyer
}) {
  if (!payment || payment.status !== "captured" ||
      typeof payment.provider_payment_id !== "string" ||
      !payment.provider_payment_id || payment.provider_payment_id.length > 120 ||
      !isMinor(payment.amount_minor) || payment.amount_minor <= 0 ||
      typeof payment.currency !== "string") {
    return { ready: false, reason: "verified_captured_payment_required" };
  }
  if (!tax || tax.status !== "calculated" ||
      !isMinor(tax.taxable_amount_minor) || !isMinor(tax.total_tax_minor ?? tax.tax_amount_minor) ||
      !isMinor(tax.total_amount_minor) ||
      tax.total_amount_minor !== payment.amount_minor ||
      tax.currency !== payment.currency ||
      tax.taxable_amount_minor + (tax.total_tax_minor ?? tax.tax_amount_minor) !== tax.total_amount_minor) {
    return { ready: false, reason: "final_tax_amount_must_match_captured_payment" };
  }
  if (!seller || typeof seller.legal_name !== "string" || !seller.legal_name.trim() ||
      !seller.address || typeof seller.address !== "object" ||
      !buyer || typeof buyer.legal_name !== "string" || !buyer.legal_name.trim() ||
      !buyer.address || typeof buyer.address !== "object" ||
      typeof buyer.country !== "string" || !/^[A-Z]{2}$/.test(buyer.country)) {
    return { ready: false, reason: "complete_seller_and_buyer_snapshots_required" };
  }
  const documentType = buyer.country === "IN" ? "tax_invoice" : "export_invoice";
  const declaration = buyer.country === "IN"
    ? { export_treatment: "not_applicable" }
    : {
        export_treatment: "not_assumed",
        lut_status: seller.lut_status === "valid" && typeof seller.lut_reference === "string" &&
          seller.lut_reference.trim() ? "configured" : "not_configured"
      };
  return {
    ready: true,
    document_type: documentType,
    provider_payment_id: payment.provider_payment_id,
    currency: payment.currency,
    taxable_amount_minor: tax.taxable_amount_minor,
    tax_amount_minor: tax.total_tax_minor ?? tax.tax_amount_minor,
    total_amount_minor: tax.total_amount_minor,
    declaration
  };
}
