import { getSessionUser } from "./auth.js";
import { PLAN_CATALOG } from "./premium.js";
import { handleSubscriptionWebhookEvent } from "./razorpay-subscriptions.js";
import { enqueueBillingEmail } from "./billing-notifications.js";

const MAX_BODY_BYTES = 8192;
const PLAN_IDS = new Set(Object.keys(PLAN_CATALOG));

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

async function readBody(request) {
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return null;
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function hex(bytes) {
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function getRazorpayTestCredentials(env) {
  const keyId = typeof env?.RAZORPAY_KEY_ID === "string" ? env.RAZORPAY_KEY_ID.trim() : "";
  const keySecret = typeof env?.RAZORPAY_KEY_SECRET === "string" ? env.RAZORPAY_KEY_SECRET.trim() : "";
  // This integration is intentionally Test Mode only. Never let a live key
  // accidentally turn the Premium page into a real-money checkout.
  if (!/^rzp_test_[A-Za-z0-9]+$/.test(keyId) || !keySecret) return null;
  return { keyId, keySecret };
}

async function razorpay(env, path, options = {}) {
  const credentials = getRazorpayTestCredentials(env);
  if (!credentials) throw new Error("payment_not_configured");
  const auth = btoa(credentials.keyId + ":" + credentials.keySecret);
  const response = await fetch("https://api.razorpay.com/v1" + path, {
    ...options,
    headers: {
      "Authorization": "Basic " + auth,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const providerError = new Error("payment_provider_error");
    providerError.providerStatus = response.status;
    providerError.providerCode = typeof payload?.error?.code === "string" ? payload.error.code.slice(0, 80) : "provider_error";
    console.error("Razorpay API request failed", { status: providerError.providerStatus, code: providerError.providerCode });
    throw providerError;
  }
  return payload;
}

async function handleRefundWebhook(db, event) {
  const eventType = event?.event;
  const statusByEvent = {
    "refund.created": "created",
    "refund.processed": "processed",
    "refund.failed": "failed"
  };
  const status = statusByEvent[eventType];
  if (!status) return { handled: false };
  const refund = event?.payload?.refund?.entity;
  const refundId = typeof refund?.id === "string" ? refund.id : "";
  const paymentId = typeof refund?.payment_id === "string" ? refund.payment_id : "";
  if (!refundId || !paymentId || !Number.isSafeInteger(Number(refund.amount)) ||
      Number(refund.amount) <= 0 || typeof refund.currency !== "string") {
    throw new Error("refund_webhook_payload_invalid");
  }
  const eventId = typeof event.id === "string" && event.id.length <= 120
    ? event.id : eventType + ":" + refundId;
  const duplicate = await db.prepare(
    "SELECT event_id FROM webhook_events WHERE provider = 'razorpay' AND event_id = ? LIMIT 1"
  ).bind(eventId).first();
  if (duplicate) return { handled: true, duplicate: true };

  const now = Math.floor(Date.now() / 1000);
  let paymentRefund = null;
  let recurringRefund = null;
  try {
    paymentRefund = await db.prepare(
      "SELECT provider_payment_id, amount_minor, currency, status, user_id FROM payment_refund_requests WHERE provider_refund_id = ? LIMIT 1"
    ).bind(refundId).first();
    if (!paymentRefund) {
      recurringRefund = await db.prepare(
        "SELECT provider_payment_id, amount_minor, currency, status, user_id, id, provider_subscription_id FROM subscription_refund_requests WHERE provider_refund_id = ? LIMIT 1"
      ).bind(refundId).first();
    }
  } catch (error) {
    console.warn("New refund ledger unavailable; checking legacy billing ledger", {
      name: error instanceof Error ? error.name : "UnknownError"
    });
  }
  if (paymentRefund) {
    if (paymentRefund.provider_payment_id !== paymentId ||
        Number(paymentRefund.amount_minor) !== Number(refund.amount) ||
        paymentRefund.currency !== refund.currency) throw new Error("refund_webhook_does_not_match_local_payment_refund");
    await db.prepare(
      "UPDATE payment_refund_requests SET status = ?, updated_at = ?, processed_at = CASE WHEN ? = 'processed' THEN ? ELSE processed_at END WHERE provider_refund_id = ?"
    ).bind(status, now, status, now, refundId).run();
    if (status === "processed") {
      await db.prepare(
        "UPDATE premium_entitlements SET status = 'refunded' WHERE provider = 'razorpay' AND provider_reference = ? AND user_id = ?"
      ).bind(paymentId, paymentRefund.user_id).run();
    }
  } else if (recurringRefund) {
    if (recurringRefund.provider_payment_id !== paymentId ||
        Number(recurringRefund.amount_minor) !== Number(refund.amount) ||
        recurringRefund.currency !== refund.currency) throw new Error("refund_webhook_does_not_match_local_subscription_refund");
    await db.prepare(
      "UPDATE subscription_refund_requests SET status = ?, updated_at = ?, processed_at = CASE WHEN ? = 'processed' THEN ? ELSE processed_at END WHERE provider_refund_id = ?"
    ).bind(status, now, status, now, refundId).run();
    if (status === "processed") {
      await db.prepare(
        "UPDATE premium_entitlements SET status = 'refunded' WHERE provider = 'razorpay_subscription' AND provider_reference = ? AND user_id = ?"
      ).bind(paymentId, recurringRefund.user_id).run();
      const existingAdjustment = await db.prepare(
        "SELECT statement_number FROM subscription_refund_adjustments WHERE refund_id = ? LIMIT 1"
      ).bind(recurringRefund.id).first();
      if (!existingAdjustment) {
        const statementNumber = "CIVIL-SRA-" + now + "-" + crypto.randomUUID().slice(0, 8).toUpperCase();
        await db.prepare(
          "INSERT OR IGNORE INTO subscription_refund_adjustments (id, statement_number, refund_id, user_id, provider_payment_id, amount_minor, currency, processed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, ?)"
        ).bind(crypto.randomUUID(), statementNumber, recurringRefund.id, recurringRefund.user_id, paymentId, Number(refund.amount), now, now).run();
      }
      const adjustment = await db.prepare(
        "SELECT statement_number, amount_minor, currency, processed_at FROM subscription_refund_adjustments WHERE refund_id = ? LIMIT 1"
      ).bind(recurringRefund.id).first();
      const customer = await db.prepare("SELECT email FROM users WHERE id = ? LIMIT 1").bind(recurringRefund.user_id).first();
      const subscriptionRow = await db.prepare(
        "SELECT plan_id FROM razorpay_subscriptions WHERE provider_subscription_id = ? LIMIT 1"
      ).bind(recurringRefund.provider_subscription_id).first();
      if (adjustment && customer?.email) {
        const { buildRefundAdjustmentPdf } = await import("./payment-receipts.js");
        const content = buildRefundAdjustmentPdf({
          statementNumber: adjustment.statement_number, customerEmail: customer.email,
          planName: PLAN_CATALOG[subscriptionRow?.plan_id]?.name || subscriptionRow?.plan_id || "CIVIL AI",
          amountMinor: Number(adjustment.amount_minor), currency: adjustment.currency,
          paymentId, refundId, processedAt: Number(adjustment.processed_at)
        });
        await enqueueBillingEmail(db, {
          eventKey: "subscription-refund:" + refundId + ":processed",
          userId: recurringRefund.user_id, recipient: customer.email,
          subject: "CIVIL AI subscription refund processed",
          text: "Your recurring subscription payment refund has been processed. The refund adjustment statement is attached. It is not a tax credit note.",
          attachments: [{ filename: adjustment.statement_number + ".pdf", content }]
        });
      }
    }
  } else {
    const local = await db.prepare(
      "SELECT provider_payment_id, refund_amount_minor, currency, status FROM billing_refunds WHERE provider_refund_id = ? LIMIT 1"
    ).bind(refundId).first();
    if (!local) return { handled: true, ignored: true, reason: "unknown_refund" };
    if (local.provider_payment_id !== paymentId ||
        Number(local.refund_amount_minor) !== Number(refund.amount) ||
        local.currency !== refund.currency) throw new Error("refund_webhook_does_not_match_local_refund");
    await db.prepare(
      "UPDATE billing_refunds SET status = ?, processed_at = CASE WHEN ? = 'processed' THEN ? ELSE processed_at END WHERE provider_refund_id = ?"
    ).bind(status, status, now, refundId).run();
  }
  await db.prepare(
    "INSERT OR IGNORE INTO webhook_events (provider, event_id, processed_at) VALUES ('razorpay', ?, ?)"
  ).bind(eventId, now).run();
  return { handled: true, duplicate: false, status };
}

async function issuePaymentReceipt(db, { userId, orderId, paymentId, planId, now }) {
  const existing = await db.prepare(
    "SELECT receipt_number, amount_minor, currency, captured_at FROM payment_receipts WHERE provider_payment_id = ? LIMIT 1"
  ).bind(paymentId).first();
  if (existing) return existing;
  const order = await db.prepare(
    "SELECT id, amount, currency, paid_at FROM payment_orders WHERE provider_order_id = ? AND user_id = ? AND status = 'paid' LIMIT 1"
  ).bind(orderId, userId).first();
  if (!order || order.currency !== "INR" || !Number.isSafeInteger(Number(order.amount)) || Number(order.amount) <= 0) {
    throw new Error("captured_order_required_for_receipt");
  }
  const receiptNumber = "CIVIL-R-" + now + "-" + crypto.randomUUID().slice(0, 8).toUpperCase();
  await db.prepare(
    "INSERT OR IGNORE INTO payment_receipts (id, receipt_number, user_id, payment_order_id, provider_payment_id, plan_id, amount_minor, currency, captured_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?)"
  ).bind(crypto.randomUUID(), receiptNumber, userId, order.id, paymentId, planId, Number(order.amount), Number(order.paid_at) || now, now).run();
  const saved = await db.prepare(
    "SELECT receipt_number, amount_minor, currency, captured_at FROM payment_receipts WHERE provider_payment_id = ? LIMIT 1"
  ).bind(paymentId).first();
  if (!saved) throw new Error("payment_receipt_not_saved");
  return saved;
}

async function queuePaymentEmail(db, userId, paymentId, planId, receipt = null) {
  try {
    const user = await db.prepare("SELECT email FROM users WHERE id = ? LIMIT 1").bind(userId).first();
    if (!user?.email) return;
    const plan = PLAN_CATALOG[planId];
    let attachments;
    if (receipt) {
      const { buildPaymentReceiptPdf } = await import("./payment-receipts.js");
      const pdf = buildPaymentReceiptPdf({
        receiptNumber: receipt.receipt_number, customerEmail: user.email,
        planName: plan?.name || planId, amountMinor: Number(receipt.amount_minor),
        currency: receipt.currency, paymentId, capturedAt: Number(receipt.captured_at)
      });
      attachments = [{ filename: receipt.receipt_number + ".pdf", content: pdf }];
    }
    await enqueueBillingEmail(db, {
      eventKey: "payment:" + paymentId + ":captured",
      userId,
      recipient: user.email,
      subject: "CIVIL AI payment received",
      text: "Your payment for the CIVIL AI " + (plan?.name || planId) + " plan has been confirmed. Premium access is now active. Payment reference: " + paymentId + (receipt ? ". Your payment receipt is attached." : "."),
      attachments
    });
  } catch (error) {
    console.error("CIVIL AI payment email could not be queued", { name: error instanceof Error ? error.name : "UnknownError" });
    throw error;
  }
}

async function activatePayment(db, { userId, planId, orderId, paymentId, now }) {
  const plan = PLAN_CATALOG[planId];
  if (!plan) throw new Error("invalid_plan");
  const order = await db.prepare(
    "SELECT id, user_id, plan_id, amount, currency, status FROM payment_orders WHERE provider_order_id = ? LIMIT 1"
  ).bind(orderId).first();
  if (!order || order.user_id !== userId || order.plan_id !== planId ||
      order.amount !== plan.price.INR * 100 || order.currency !== "INR") {
    throw new Error("order_mismatch");
  }
  if (order.status === "paid") {
    const existing = await db.prepare(
      "SELECT id FROM premium_entitlements WHERE provider = 'razorpay' AND provider_reference = ? LIMIT 1"
    ).bind(paymentId).first();
    return { activated: Boolean(existing), already_processed: true };
  }
  const entitlementId = crypto.randomUUID();
  const expiresAt = now + 30 * 24 * 60 * 60;
  await db.batch([
    db.prepare(
      "INSERT OR IGNORE INTO premium_entitlements (id, user_id, status, starts_at, expires_at, provider, provider_reference, created_at, plan_id) VALUES (?, ?, 'active', ?, ?, 'razorpay', ?, ?, ?)"
    ).bind(entitlementId, userId, now, expiresAt, paymentId, now, planId),
    db.prepare(
      "UPDATE payment_orders SET status = 'paid', provider_payment_id = ?, paid_at = ? WHERE provider_order_id = ? AND user_id = ? AND status = 'created'"
    ).bind(paymentId, now, orderId, userId)
  ]);
  const confirmed = await db.prepare(
    "SELECT id FROM premium_entitlements WHERE provider = 'razorpay' AND provider_reference = ? AND user_id = ? LIMIT 1"
  ).bind(paymentId, userId).first();
  return { activated: Boolean(confirmed), already_processed: false };
}

export async function handlePaymentRequest(request, env, origin) {
  const url = new URL(request.url);
  const route = url.pathname;

  if (route === "/api/payments/webhook" && request.method === "POST") {
    if (!env.RAZORPAY_WEBHOOK_SECRET) return json({ error: "Webhook verification is not configured." }, 503, origin);
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return json({ error: "Payload too large." }, 413, origin);
    const supplied = request.headers.get("X-Razorpay-Signature") || "";
    const expected = await hmacHex(env.RAZORPAY_WEBHOOK_SECRET, raw);
    if (!safeEqual(supplied, expected)) return json({ error: "Invalid webhook signature." }, 400, origin);
    let event;
    try { event = JSON.parse(raw); } catch { return json({ error: "Invalid webhook payload." }, 400, origin); }
    if (typeof event?.event === "string" && event.event.startsWith("refund.")) {
      try {
        const result = await handleRefundWebhook(env.DB, event);
        return json({ received: true, ...result }, 200, origin);
      } catch (error) {
        console.error("Razorpay refund webhook failed", { name: error instanceof Error ? error.name : "UnknownError" });
        return json({ error: "Refund webhook could not be processed." }, 500, origin);
      }
    }
    if (typeof event?.event === "string" && event.event.startsWith("subscription.")) {
      try {
        const result = await handleSubscriptionWebhookEvent(env.DB, event);
        return json({ received: true, ...result }, 200, origin);
      } catch (error) {
        console.error("Razorpay subscription webhook failed", { name: error instanceof Error ? error.name : "UnknownError" });
        return json({ error: "Subscription webhook could not be processed." }, 500, origin);
      }
    }
    if (event?.event !== "payment.captured") {
      return json({ received: true, ignored: true }, 200, origin);
    }
    const payment = event?.payload?.payment?.entity;
    const orderId = payment?.order_id;
    const paymentId = payment?.id;
    if (!orderId || !paymentId || payment?.status !== "captured") return json({ error: "Captured payment details are missing." }, 400, origin);
    const eventId = typeof event.id === "string" && event.id.length <= 120 ? event.id : paymentId;
    const order = await env.DB.prepare(
      "SELECT user_id, plan_id, amount, currency FROM payment_orders WHERE provider_order_id = ? LIMIT 1"
    ).bind(orderId).first();
    if (!order) return json({ error: "Order not found." }, 404, origin);
    // A valid webhook signature proves Razorpay sent the event; it does not
    // replace checking that the captured payment matches this exact CIVIL AI
    // order. Reject mismatched amounts/currencies before granting Premium.
    if (!Number.isSafeInteger(Number(order.amount)) ||
        !Number.isSafeInteger(Number(payment.amount)) ||
        Number(payment.amount) !== Number(order.amount) ||
        typeof payment.currency !== "string" ||
        payment.currency !== order.currency) {
      return json({ error: "Captured payment does not match the stored order." }, 409, origin);
    }
    try {
      // Payment activation is idempotent at the database level: entitlement
      // provider_reference and payment_orders.provider_payment_id are unique.
      // Record the webhook event only after activation, so a transient failure
      // can be retried instead of leaving a permanently claimed, unprocessed event.
      const activation = await activatePayment(env.DB, {
        userId: order.user_id, planId: order.plan_id, orderId, paymentId,
        now: Math.floor(Date.now() / 1000)
      });
      if (!activation.activated) throw new Error("premium_activation_not_confirmed");
      const receipt = await issuePaymentReceipt(env.DB, {
        userId: order.user_id, orderId, paymentId, planId: order.plan_id,
        now: Math.floor(Date.now() / 1000)
      });
      await queuePaymentEmail(env.DB, order.user_id, paymentId, order.plan_id, receipt);
      const recorded = await env.DB.prepare(
        "INSERT OR IGNORE INTO webhook_events (provider, event_id, processed_at) VALUES ('razorpay', ?, ?)"
      ).bind(eventId, Math.floor(Date.now() / 1000)).run();
      return json({ received: true, duplicate: Number(recorded?.meta?.changes || 0) === 0 }, 200, origin);
    } catch (error) {
      console.error("Razorpay webhook processing failed", { name: error instanceof Error ? error.name : "UnknownError" });
      return json({ error: "Webhook could not be processed." }, 500, origin);
    }
  }

  // Read-only credential check. This calls Razorpay's Fetch All Orders endpoint
  // with count=1; it never creates an order or changes payment/account state.
  if (route === "/api/payments/diagnostics/credentials") {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405, origin);
    const user = await getSessionUser(request, env);
    if (!user || Number(user.email_verified) !== 1) {
      return json({ error: "Verified sign-in is required." }, 401, origin);
    }
    const credentials = getRazorpayTestCredentials(env);
    if (!credentials) {
      return json({
        ok: false,
        credentials_configured: false,
        diagnostic: "Test Mode credentials are missing or have an invalid format."
      }, 503, origin);
    }
    // Expose only a short Key ID fingerprint for safe comparison with the
    // merchant dashboard. Never return the Key Secret or the full Key ID.
    const keyIdFingerprint = {
      key_id_last4: credentials.keyId.slice(-4),
      key_id_length: credentials.keyId.length
    };
    try {
      const result = await razorpay(env, "/orders?count=1", { method: "GET" });
      if (result?.entity !== "collection" || !Array.isArray(result?.items)) {
        return json({
          ok: false,
          credentials_configured: true,
          diagnostic: "Razorpay responded, but the read-only Orders response was unexpected."
        }, 502, origin);
      }
      return json({
        ok: true,
        credentials_configured: true,
        credentials_accepted: true,
        provider: "Razorpay",
        mode: "test",
        diagnostic: "Razorpay accepted the configured Test Mode Key ID and Secret."
      }, 200, origin);
    } catch (error) {
      if (Number.isInteger(error?.providerStatus)) {
        return json({
          ok: false,
          credentials_configured: true,
          credentials_accepted: false,
          ...keyIdFingerprint,
          provider: "Razorpay",
          mode: "test",
          provider_status: error.providerStatus,
          provider_code: typeof error.providerCode === "string" ? error.providerCode : "provider_error",
          diagnostic: error.providerStatus === 401 || error.providerStatus === 400
            ? "Razorpay rejected the credentials. Confirm that the Key ID and Secret are the matching active Test Mode pair."
            : "Razorpay received the request but did not accept it. Check the Test Mode account/API access."
        }, 200, origin);
      }
      console.error("Razorpay credential diagnostic request failed", {
        name: error instanceof Error ? error.name : "UnknownError"
      });
      return json({
        ok: false,
        credentials_configured: true,
        credentials_accepted: false,
        ...keyIdFingerprint,
        diagnostic: "CIVIL AI could not reach Razorpay. Retry the read-only check."
      }, 503, origin);
    }
  }

  if (route !== "/api/payments/order" && route !== "/api/payments/verify") return null;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405, origin);
  const user = await getSessionUser(request, env);
  if (!user || Number(user.email_verified) !== 1) return json({ error: "Verified sign-in is required." }, 401, origin);
  if (!env?.DB || !env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    return json({ error: "Test payment service is not configured." }, 503, origin);
  }
  const body = await readBody(request);
  if (!body) return json({ error: "Invalid JSON request." }, 400, origin);

  if (route === "/api/payments/order") {
    const planId = typeof body.plan_id === "string" ? body.plan_id : "";
    if (!PLAN_IDS.has(planId)) return json({ error: "Choose a valid plan." }, 400, origin);
    const plan = PLAN_CATALOG[planId];
    const amount = plan.price.INR * 100;
    const credentials = getRazorpayTestCredentials(env);
    if (!credentials) return json({ error: "Test payment credentials are invalid or unavailable." }, 503, origin);
    try {
      const created = await razorpay(env, "/orders", {
        method: "POST",
        body: JSON.stringify({
          amount,
          currency: "INR",
          receipt: crypto.randomUUID(),
          notes: { civil_ai_user_id: user.id, civil_ai_plan_id: planId, billing_period: "30_days" }
        })
      });
      if (!created?.id || created.amount !== amount || created.currency !== "INR") {
        return json({ error: "Payment provider returned an invalid order." }, 502, origin);
      }
      const now = Math.floor(Date.now() / 1000);
      await env.DB.prepare(
        "INSERT INTO payment_orders (id, user_id, provider_order_id, plan_id, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, 'INR', 'created', ?)"
      ).bind(crypto.randomUUID(), user.id, created.id, planId, amount, now).run();
      return json({
        order_id: created.id,
        amount,
        currency: "INR",
        plan: { id: planId, name: plan.name },
        key_id: credentials.keyId,
        mode: "test"
      }, 201, origin);
    } catch (error) {
      console.error("Razorpay order creation failed", {
        name: error instanceof Error ? error.name : "UnknownError",
        provider_status: Number.isInteger(error?.providerStatus) ? error.providerStatus : null,
        provider_code: typeof error?.providerCode === "string" ? error.providerCode : null
      });
      if (Number.isInteger(error?.providerStatus)) {
        const code = typeof error.providerCode === "string" ? error.providerCode : "provider_error";
        return json({
          error: "Razorpay rejected the test order (HTTP " + error.providerStatus + ", " + code + ").",
          diagnostic: error.providerStatus === 401
            ? "Check that RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are the matching TEST MODE key pair."
            : "Check the Razorpay Test Mode account and order API settings."
        }, 502, origin);
      }
      return json({ error: "Could not save the test order in CIVIL AI. Check Worker database logs." }, 503, origin);
    }
  }

  const orderId = typeof body.razorpay_order_id === "string" ? body.razorpay_order_id : "";
  const paymentId = typeof body.razorpay_payment_id === "string" ? body.razorpay_payment_id : "";
  const signature = typeof body.razorpay_signature === "string" ? body.razorpay_signature : "";
  if (!orderId || !paymentId || !signature || orderId.length > 100 || paymentId.length > 100) {
    return json({ error: "Payment verification details are incomplete." }, 400, origin);
  }
  const order = await env.DB.prepare(
    "SELECT plan_id FROM payment_orders WHERE provider_order_id = ? AND user_id = ? LIMIT 1"
  ).bind(orderId, user.id).first();
  if (!order) return json({ error: "Payment order not found." }, 404, origin);
  try {
    const expected = await hmacHex(env.RAZORPAY_KEY_SECRET, orderId + "|" + paymentId);
    if (!safeEqual(signature, expected)) return json({ error: "Payment signature is invalid." }, 400, origin);
    const payment = await razorpay(env, "/payments/" + encodeURIComponent(paymentId));
    if (payment.order_id !== orderId || payment.status !== "captured" ||
        payment.currency !== "INR" || Number(payment.amount) !== PLAN_CATALOG[order.plan_id].price.INR * 100) {
      return json({ error: "Payment is not captured or does not match this order." }, 409, origin);
    }
    const result = await activatePayment(env.DB, {
      userId: user.id, planId: order.plan_id, orderId, paymentId, now: Math.floor(Date.now() / 1000)
    });
    if (!result.activated) return json({ error: "Premium activation could not be confirmed." }, 503, origin);
    const now = Math.floor(Date.now() / 1000);
    const receipt = await issuePaymentReceipt(env.DB, {
      userId: user.id, orderId, paymentId, planId: order.plan_id, now
    });
    await queuePaymentEmail(env.DB, user.id, paymentId, order.plan_id, receipt);
    return json({ verified: true, premium_access: true, plan_id: order.plan_id, receipt_number: receipt.receipt_number, already_processed: result.already_processed }, 200, origin);
  } catch (error) {
    console.error("Razorpay payment verification failed", { name: error instanceof Error ? error.name : "UnknownError" });
    return json({ error: "Payment verification is temporarily unavailable." }, 503, origin);
  }
}
