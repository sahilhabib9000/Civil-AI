function pdfEscape(value) {
  return String(value).replace(/[^\x20-\x7E]/g, "?").replace(/([\\()])/g, "\\$1").slice(0, 180);
}
function renderPdf(lines) {
  const commands = ["BT", "/F1 11 Tf", "50 790 Td"];
  lines.forEach((line, index) => { if (index) commands.push("0 -28 Td"); commands.push("(" + pdfEscape(line) + ") Tj"); });
  commands.push("ET");
  const stream = commands.join("\n");
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", "<< /Length " + new TextEncoder().encode(stream).length + " >>\nstream\n" + stream + "\nendstream"];
  let out = "%PDF-1.4\n", offsets = [0];
  for (let i=0;i<objects.length;i++){ offsets.push(new TextEncoder().encode(out).length); out+=(i+1)+" 0 obj\n"+objects[i]+"\nendobj\n"; }
  const xref = new TextEncoder().encode(out).length;
  out+="xref\n0 "+(objects.length+1)+"\n0000000000 65535 f \n";
  for(const off of offsets.slice(1)) out+=String(off).padStart(10,"0")+" 00000 n \n";
  out+="trailer\n<< /Size "+(objects.length+1)+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF";
  const bytes=new TextEncoder().encode(out); let bin="";
  for(let i=0;i<bytes.length;i+=32768) bin+=String.fromCharCode(...bytes.subarray(i,i+32768));
  return btoa(bin);
}
function validDocumentInput(input) {
  return input && typeof input.receiptNumber === "string" && input.receiptNumber &&
    typeof input.customerEmail === "string" && input.customerEmail &&
    typeof input.planName === "string" && input.planName &&
    Number.isSafeInteger(input.amountMinor) && input.amountMinor > 0 &&
    input.currency === "INR" && typeof input.paymentId === "string" && input.paymentId &&
    Number.isSafeInteger(input.capturedAt) && input.capturedAt > 0;
}
function formatDate(value) {
  return new Date(value * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}
export function buildPaymentReceiptPdf(input) {
  if (!validDocumentInput(input)) throw new Error("payment_receipt_input_invalid");
  return renderPdf([
    "CIVIL AI", "PAYMENT RECEIPT - NOT A TAX INVOICE",
    "Receipt number: " + input.receiptNumber, "Payment date: " + formatDate(input.capturedAt),
    "Customer: " + input.customerEmail, "Plan: " + input.planName,
    "Amount received: INR " + (input.amountMinor / 100).toFixed(2),
    "Payment reference: " + input.paymentId, "",
    "This document confirms receipt of payment only.",
    "It is not a GST invoice, tax invoice, or credit note."
  ]);
}
export function buildSubscriptionPaymentReceiptPdf(input) {
  if (!validDocumentInput(input) || typeof input.subscriptionId !== "string" || !input.subscriptionId ||
      !Number.isSafeInteger(input.cycleStart) || !Number.isSafeInteger(input.cycleEnd) ||
      input.cycleStart <= 0 || input.cycleEnd <= input.cycleStart) {
    throw new Error("subscription_receipt_input_invalid");
  }
  return renderPdf([
    "CIVIL AI", "RECURRING PAYMENT RECEIPT - NOT A TAX INVOICE",
    "Receipt number: " + input.receiptNumber, "Payment date: " + formatDate(input.capturedAt),
    "Customer: " + input.customerEmail, "Plan: " + input.planName,
    "Billing period: " + formatDate(input.cycleStart) + " to " + formatDate(input.cycleEnd),
    "Amount received: INR " + (input.amountMinor / 100).toFixed(2),
    "Payment reference: " + input.paymentId, "Subscription reference: " + input.subscriptionId, "",
    "This document confirms receipt of payment only.",
    "It is not a GST invoice, tax invoice, or credit note."
  ]);
}
export function buildRefundAdjustmentPdf(input) {
  if (!input || typeof input.statementNumber !== "string" || !input.statementNumber ||
      typeof input.customerEmail !== "string" || !input.customerEmail ||
      typeof input.planName !== "string" || !input.planName ||
      !Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 ||
      input.currency !== "INR" || typeof input.paymentId !== "string" || !input.paymentId ||
      typeof input.refundId !== "string" || !input.refundId ||
      !Number.isSafeInteger(input.processedAt) || input.processedAt <= 0) {
    throw new Error("refund_adjustment_input_invalid");
  }
  return renderPdf([
    "CIVIL AI", "REFUND ADJUSTMENT STATEMENT - NOT A TAX CREDIT NOTE",
    "Statement number: " + input.statementNumber, "Refund processed: " + formatDate(input.processedAt),
    "Customer: " + input.customerEmail, "Plan: " + input.planName,
    "Refund amount: INR " + (input.amountMinor / 100).toFixed(2),
    "Original payment reference: " + input.paymentId, "Refund reference: " + input.refundId, "",
    "This statement confirms a processed refund only.",
    "It is not a statutory credit note or tax document."
  ]);
}
