import { getSessionUser } from "./auth.js";
import { getRazorpayTestCredentials } from "./payments.js";

const MAX_BODY_BYTES = 4096;
function json(payload, status, origin) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Vary": "Origin"
  });
  if (origin === "https://civil-ai.pages.dev") {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
  }
  return new Response(JSON.stringify(payload), { status, headers });
}
async function readJson(request) {
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return null;
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/**
 * Owner/admin-only Test Mode refund endpoint.
 * Only full refunds are supported until a complete immutable commercial
 * document and partial-refund reconciliation flow is available.
 */
export async function handleRefundRequest(request, env, origin) {
  const route = new URL(request.url).pathname;
  if (route !== "/api/payments/refund") return null;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405, origin);
  if (!env?.DB) return json({ error: "Refund storage is not configured." }, 503, origin);

  const user = await getSessionUser(request, env);
  const admins = String(env.ADMIN_EMAILS || "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
  if (!user || Number(user.email_verified) !== 1 || !admins.includes(String(user.email || "").toLowerCase())) {
    return json({ error: "Verified administrator access is required." }, 403, origin);
  }
  const credentials = getRazorpayTestCredentials(env);
  if (!credentials) return json({ error: "Razorpay Test Mode credentials are unavailable." }, 503, origin);

  const body = await readJson(request);
  if (!body) return json({ error: "Invalid JSON request." }, 400, origin);
  const paymentId = typeof body.payment_id === "string" ? body.payment_id.trim() : "";
  const requestKey = typeof body.request_key === "string" ? body.request_key.trim() : "";
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 240) : "";
  if (!/^pay_[A-Za-z0-9]+$/.test(paymentId) || !/^[A-Za-z0-9_-]{16,80}$/.test(requestKey)) {
    return json({ error: "A valid Razorpay payment ID and unique request key are required." }, 400, origin);
  }

  const existingOneTime = await env.DB.prepare(
    "SELECT provider_refund_id, status, amount_minor, currency FROM payment_refund_requests WHERE provider_payment_id = ? OR request_key = ? LIMIT 1"
  ).bind(paymentId, requestKey).first();
  const existingRecurring = await env.DB.prepare(
    "SELECT provider_refund_id, status, amount_minor, currency FROM subscription_refund_requests WHERE provider_payment_id = ? OR request_key = ? LIMIT 1"
  ).bind(paymentId, requestKey).first();
  const existing = existingOneTime || existingRecurring;
  if (existing) {
    if (existing.provider_refund_id) return json({ refund_id: existing.provider_refund_id, status: existing.status, duplicate: true }, 200, origin);
    return json({ error: "A refund request for this payment is already being processed. Check the Razorpay dashboard before retrying.", status: existing.status }, 409, origin);
  }

  const order = await env.DB.prepare(
    "SELECT id, user_id, amount, currency, status FROM payment_orders WHERE provider_payment_id = ? LIMIT 1"
  ).bind(paymentId).first();
  const recurring = order ? null : await env.DB.prepare(
    "SELECT r.provider_subscription_id, r.user_id, r.plan_id, s.amount_minor, s.currency FROM razorpay_subscriptions r JOIN subscription_payment_receipts s ON s.provider_subscription_id = r.provider_subscription_id WHERE s.provider_payment_id = ? LIMIT 1"
  ).bind(paymentId).first();
  const amountMinor = order && order.status === "paid" ? Number(order.amount) : Number(recurring?.amount_minor);
  const currency = order?.currency || recurring?.currency;
  if ((!order || order.status !== "paid") && !recurring) return json({ error: "A matching captured CIVIL AI payment was not found." }, 404, origin);
  if (currency !== "INR" || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) return json({ error: "Only a matching captured INR payment can be refunded." }, 409, origin);

  const now = Math.floor(Date.now() / 1000);
  const localId = crypto.randomUUID();
  try {
    if (recurring) {
      await env.DB.prepare(
        "INSERT INTO subscription_refund_requests (id, user_id, provider_subscription_id, provider_payment_id, provider_refund_id, request_key, amount_minor, currency, status, reason, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, 'INR', 'requested', ?, ?, ?)"
      ).bind(localId, recurring.user_id, recurring.provider_subscription_id, paymentId, requestKey, amountMinor, reason || null, now, now).run();
    } else {
      await env.DB.prepare(
        "INSERT INTO payment_refund_requests (id, user_id, payment_order_id, provider_payment_id, provider_refund_id, request_key, amount_minor, currency, status, reason, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, 'INR', 'requested', ?, ?, ?)"
      ).bind(localId, order.user_id, order.id, paymentId, requestKey, amountMinor, reason || null, now, now).run();
    }
  } catch {
    return json({ error: "A refund request already exists for this payment or request key." }, 409, origin);
  }

  try {
    const auth = btoa(credentials.keyId + ":" + credentials.keySecret);
    const response = await fetch("https://api.razorpay.com/v1/payments/" + encodeURIComponent(paymentId) + "/refund", {
      method: "POST",
      headers: {
        "Authorization": "Basic " + auth,
        "Content-Type": "application/json",
        "Idempotency-Key": "civil-ai-refund-" + requestKey
      },
      body: JSON.stringify({ amount: amountMinor, notes: { civil_ai_refund_request: localId, reason, payment_type: recurring ? "subscription" : "one_time" } })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || typeof result.id !== "string" || result.payment_id !== paymentId) {
      await env.DB.prepare(
        "UPDATE " + (recurring ? "subscription_refund_requests" : "payment_refund_requests") + " SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'requested'"
      ).bind(Math.floor(Date.now() / 1000), localId).run();
      return json({ error: "Razorpay did not confirm the refund request. Verify the provider dashboard before retrying.", provider_status: response.status }, 502, origin);
    }
    const status = result.status === "processed" ? "processed" : "created";
    await env.DB.prepare(
      "UPDATE " + (recurring ? "subscription_refund_requests" : "payment_refund_requests") + " SET provider_refund_id = ?, status = ?, updated_at = ?, processed_at = ? WHERE id = ? AND status = 'requested'"
    ).bind(result.id, status, Math.floor(Date.now() / 1000), status === "processed" ? Math.floor(Date.now() / 1000) : null, localId).run();
    return json({
      requested: true,
      refund_id: result.id,
      payment_id: paymentId,
      amount_minor: amountMinor,
      currency: "INR",
      status,
      mode: "test",
      note: "Full refund requested in Razorpay Test Mode. Final status is reconciled by the signed refund webhook."
    }, 201, origin);
  } catch (error) {
    console.error("CIVIL AI refund provider request failed", { name: error instanceof Error ? error.name : "UnknownError" });
    return json({ error: "Refund provider response is uncertain. Check Razorpay before retrying; the local request is locked against duplicates." }, 503, origin);
  }
}
