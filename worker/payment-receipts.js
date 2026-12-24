function pdfEscape(value) {
  return String(value).replace(/[^\x20-\x7E]/g, "?").replace(/([\\()])/g, "\\$1").slice(0, 180);
}
export function buildPaymentReceiptPdf({ receiptNumber, customerEmail, planName, amountMinor, currency, paymentId, capturedAt }) {
  if (!receiptNumber || !customerEmail || !planName || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || currency !== "INR" || !paymentId || !Number.isSafeInteger(capturedAt)) throw new Error("payment_receipt_input_invalid");
  const date = new Date(capturedAt * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
  const lines = ["CIVIL AI", "PAYMENT RECEIPT - NOT A TAX INVOICE", "Receipt number: " + receiptNumber, "Payment date: " + date, "Customer: " + customerEmail, "Plan: " + planName, "Amount received: INR " + (amountMinor / 100).toFixed(2), "Payment reference: " + paymentId, "", "This document confirms receipt of payment only.", "It is not a GST invoice, tax invoice, or credit note."];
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
