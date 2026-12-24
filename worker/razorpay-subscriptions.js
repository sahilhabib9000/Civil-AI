import { getSessionUser } from "./auth.js";
import { PLAN_CATALOG } from "./premium.js";
import { enqueueBillingEmail } from "./billing-notifications.js";

const ACTIVE_STATES = ["created", "authenticated", "active", "pending", "halted", "paused"];
const SUBSCRIPTION_EVENTS = new Set([
  "subscription.activated", "subscription.charged", "subscription.pending",
  "subscription.halted", "subscription.cancelled", "subscription.completed",
  "subscription.paused", "subscription.resumed", "subscription.updated"
]);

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
  if (new TextEncoder().encode(raw).byteLength > 8192) return null;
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

export function getRazorpaySubscriptionTestCredentials(env) {
  const keyId = typeof env?.RAZORPAY_KEY_ID === "string" ? env.RAZORPAY_KEY_ID.trim() : "";
  const keySecret = typeof env?.RAZORPAY_KEY_SECRET === "string" ? env.RAZORPAY_KEY_SECRET.trim() : "";
  // Recurring billing remains deliberately Test Mode only until a separate
  // production-readiness review explicitly authorizes a live-mode rollout.
  if (!/^rzp_test_[A-Za-z0-9]+$/.test(keyId) || !keySecret) return null;
  return { keyId, keySecret };
}

function credentials(env) {
  return getRazorpaySubscriptionTestCredentials(env);
}

async function razorpay(env, path, options = {}) {
  const pair = credentials(env);
  if (!pair) throw new Error("payment_not_configured");
  const response = await fetch("https://api.razorpay.com/v1" + path, {
    ...options,
    headers: {
      "Authorization": "Basic " + btoa(pair.keyId + ":" + pair.keySecret),
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error("razorpay_subscription_api_error");
    error.providerStatus = response.status;
    error.providerCode = typeof payload?.error?.code === "string" ? payload.error.code.slice(0, 80) : "provider_error";
    throw error;
  }
  return payload;
}

async function getOrCreatePlan(db, env, planId, now) {
  const existing = await db.prepare(
    "SELECT provider_plan_id FROM razorpay_subscription_plans WHERE plan_id = ? LIMIT 1"
  ).bind(planId).first();
  if (existing?.provider_plan_id) return existing.provider_plan_id;

  const plan = PLAN_CATALOG[planId];
  const created = await razorpay(env, "/plans", {
    method: "POST",
    body: JSON.stringify({
      period: "monthly",
      interval: 1,
      item: {
        name: "CIVIL AI " + plan.name,
        amount: plan.price.INR * 100,
        currency: "INR",
        description: "CIVIL AI " + plan.name + " monthly subscription"
      },
      notes: { civil_ai_plan_id: planId, environment: "test" }
    })
  });
  if (typeof created?.id !== "string" || created.item?.amount !== plan.price.INR * 100 ||
      created.item?.currency !== "INR" || created.period !== "monthly" || Number(created.interval) !== 1) {
    throw new Error("razorpay_plan_mismatch");
  }
  await db.prepare(
    "INSERT OR IGNORE INTO razorpay_subscription_plans (plan_id, provider_plan_id, created_at) VALUES (?, ?, ?)"
  ).bind(planId, created.id, now).run();
  const canonical = await db.prepare(
    "SELECT provider_plan_id FROM razorpay_subscription_plans WHERE plan_id = ? LIMIT 1"
  ).bind(planId).first();
  if (!canonical?.provider_plan_id) throw new Error("razorpay_plan_not_saved");
  return canonical.provider_plan_id;
}

async function verifiedUser(request, env) {
  const user = await getSessionUser(request, env);
  return user && Number(user.email_verified) === 1 ? user : null;
}

async function createSubscription(request, env, origin, user, body) {
  const planId = typeof body?.plan_id === "string" ? body.plan_id : "";
  const plan = PLAN_CATALOG[planId];
  if (!plan) return json({ error: "Choose a valid Premium plan." }, 400, origin);

  const placeholders = ACTIVE_STATES.map(() => "?").join(",");
  const now = Math.floor(Date.now() / 1000);
  const currentEntitlement = await env.DB.prepare(
    "SELECT id FROM premium_entitlements WHERE user_id = ? AND status = 'active' AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?) LIMIT 1"
  ).bind(user.id, now, now).first();
  if (currentEntitlement) {
    return json({ error: "This account already has active Premium access. Wait until it expires or contact support before starting recurring billing." }, 409, origin);
  }
  const existing = await env.DB.prepare(
    "SELECT provider_subscription_id, plan_id, status FROM razorpay_subscriptions WHERE user_id = ? AND status IN (" + placeholders + ") ORDER BY created_at DESC LIMIT 1"
  ).bind(user.id, ...ACTIVE_STATES).first();
  if (existing) {
    return json({
      error: "An existing subscription is already active or awaiting payment. Manage that subscription before starting another.",
      subscription: { id: existing.provider_subscription_id, plan_id: existing.plan_id, status: existing.status }
    }, 409, origin);
  }

  const pair = credentials(env);
  if (!pair) return json({ error: "Razorpay Test Mode credentials are not configured." }, 503, origin);
  let providerSubscription = null;
  try {
    const providerPlanId = await getOrCreatePlan(env.DB, env, planId, now);
    providerSubscription = await razorpay(env, "/subscriptions", {
      method: "POST",
      body: JSON.stringify({
        plan_id: providerPlanId,
        total_count: 1200,
        quantity: 1,
        customer_notify: true,
        expire_by: now + 86400,
        notes: {
          civil_ai_user_id: user.id,
          civil_ai_plan_id: planId,
          environment: "test"
        }
      })
    });
    if (typeof providerSubscription?.id !== "string" ||
        providerSubscription.plan_id !== providerPlanId ||
        !["created", "authenticated", "active"].includes(providerSubscription.status)) {
      throw new Error("razorpay_subscription_response_invalid");
    }
    await env.DB.prepare(
      "INSERT INTO razorpay_subscriptions (id, user_id, plan_id, provider_plan_id, provider_subscription_id, status, created_at, updated_at, current_start, current_end, cancel_at_cycle_end) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)"
    ).bind(
      crypto.randomUUID(), user.id, planId, providerPlanId, providerSubscription.id,
      providerSubscription.status, now, now,
      Number(providerSubscription.current_start) || null,
      Number(providerSubscription.current_end) || null
    ).run();
    return json({
      subscription_id: providerSubscription.id,
      key_id: pair.keyId,
      plan: { id: planId, name: plan.name, amount: plan.price.INR * 100, currency: "INR" },
      mode: "test",
      billing_interval: "monthly",
      total_billing_cycles: 1200
    }, 201, origin);
  } catch (error) {
    if (providerSubscription?.id) {
      try {
        await razorpay(env, "/subscriptions/" + encodeURIComponent(providerSubscription.id) + "/cancel", {
          method: "POST", body: JSON.stringify({ cancel_at_cycle_end: false })
        });
      } catch { /* Best-effort cleanup for an unpersisted provider subscription. */ }
    }
    console.error("CIVIL AI subscription creation failed", {
      name: error instanceof Error ? error.name : "UnknownError",
      provider_status: Number.isInteger(error?.providerStatus) ? error.providerStatus : null,
      provider_code: typeof error?.providerCode === "string" ? error.providerCode : null
    });
    return json({ error: Number.isInteger(error?.providerStatus)
      ? "Razorpay could not create the Test Mode subscription. Check the subscription plan and account settings."
      : "CIVIL AI could not save the subscription. Please retry after checking its status." }, 503, origin);
  }
}

async function verifySubscription(request, env, origin, user, body) {
  const subscriptionId = typeof body?.razorpay_subscription_id === "string" ? body.razorpay_subscription_id : "";
  const paymentId = typeof body?.razorpay_payment_id === "string" ? body.razorpay_payment_id : "";
  const signature = typeof body?.razorpay_signature === "string" ? body.razorpay_signature : "";
  if (!subscriptionId || !paymentId || !signature || subscriptionId.length > 100 || paymentId.length > 100) {
    return json({ error: "Subscription verification details are incomplete." }, 400, origin);
  }
  const local = await env.DB.prepare(
    "SELECT plan_id, provider_plan_id, status FROM razorpay_subscriptions WHERE provider_subscription_id = ? AND user_id = ? LIMIT 1"
  ).bind(subscriptionId, user.id).first();
  if (!local) return json({ error: "Subscription not found for this account." }, 404, origin);

  const pair = credentials(env);
  if (!pair) return json({ error: "Razorpay Test Mode credentials are unavailable." }, 503, origin);
  const expected = await hmacHex(pair.keySecret, paymentId + "|" + subscriptionId);
  if (!safeEqual(signature, expected)) return json({ error: "Subscription signature is invalid." }, 400, origin);

  try {
    const [payment, subscription] = await Promise.all([
      razorpay(env, "/payments/" + encodeURIComponent(paymentId)),
      razorpay(env, "/subscriptions/" + encodeURIComponent(subscriptionId))
    ]);
    const plan = PLAN_CATALOG[local.plan_id];
    if (!plan || subscription.id !== subscriptionId || subscription.plan_id !== local.provider_plan_id ||
        !["authenticated", "active", "pending"].includes(subscription.status) ||
        !["captured", "authorized"].includes(payment.status) ||
        payment.subscription_id !== subscriptionId ||
        payment.currency !== "INR" || Number(payment.amount) !== plan.price.INR * 100) {
      return json({ error: "Razorpay did not confirm this subscription authorization." }, 409, origin);
    }
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "UPDATE razorpay_subscriptions SET status = ?, updated_at = ?, current_start = COALESCE(?, current_start), current_end = COALESCE(?, current_end), last_payment_id = ? WHERE provider_subscription_id = ? AND user_id = ?"
    ).bind(
      subscription.status, now,
      Number(subscription.current_start) || null,
      Number(subscription.current_end) || null,
      paymentId, subscriptionId, user.id
    ).run();
    const entitlement = await env.DB.prepare(
      "SELECT id FROM premium_entitlements WHERE user_id = ? AND status = 'active' AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?) LIMIT 1"
    ).bind(user.id, now, now).first();
    return json({
      verified: true,
      subscription_authorized: true,
      subscription_status: subscription.status,
      premium_access: Boolean(entitlement),
      message: entitlement
        ? "Subscription is authorized and Premium access is active."
        : "Subscription authorization is verified. Premium access will activate when Razorpay confirms the subscription activation webhook."
    }, 200, origin);
  } catch (error) {
    console.error("CIVIL AI subscription verification failed", {
      name: error instanceof Error ? error.name : "UnknownError"
    });
    return json({ error: "Subscription verification is temporarily unavailable. Do not create another subscription yet." }, 503, origin);
  }
}

async function subscriptionStatus(env, origin, user) {
  const row = await env.DB.prepare(
    "SELECT provider_subscription_id, plan_id, status, created_at, current_start, current_end, cancel_at_cycle_end FROM razorpay_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1"
  ).bind(user.id).first();
  if (!row) {
    return json({
      subscription: null,
      provider: { checked: false, mode: "test", reason: "no_local_subscription_record" },
      read_only: true
    }, 200, origin);
  }

  // Provider-side verification is deliberately GET-only. This endpoint never
  // creates, authorizes, cancels, renews, or writes subscription/payment state.
  let provider = {
    checked: false,
    mode: "test",
    verified: false,
    status: null,
    current_start: null,
    current_end: null,
    paid_count: null,
    total_count: null,
    reason: "test_mode_credentials_unavailable"
  };
  if (credentials(env)) {
    try {
      const remote = await razorpay(
        env,
        "/subscriptions/" + encodeURIComponent(row.provider_subscription_id),
        { method: "GET" }
      );
      provider = {
        checked: true,
        mode: "test",
        verified: remote?.id === row.provider_subscription_id,
        status: typeof remote?.status === "string" ? remote.status : null,
        current_start: Number(remote?.current_start) || null,
        current_end: Number(remote?.current_end) || null,
        paid_count: Number.isFinite(Number(remote?.paid_count)) ? Number(remote.paid_count) : null,
        total_count: Number.isFinite(Number(remote?.total_count)) ? Number(remote.total_count) : null,
        reason: remote?.id === row.provider_subscription_id ? null : "provider_subscription_id_mismatch"
      };
    } catch (error) {
      provider = {
        checked: true,
        mode: "test",
        verified: false,
        status: null,
        current_start: null,
        current_end: null,
        paid_count: null,
        total_count: null,
        reason: Number.isInteger(error?.providerStatus)
          ? "provider_request_rejected"
          : "provider_unavailable"
      };
    }
  }

  return json({
    subscription: {
      id: row.provider_subscription_id,
      plan_id: row.plan_id,
      plan_name: PLAN_CATALOG[row.plan_id]?.name || row.plan_id,
      status: row.status,
      created_at: row.created_at,
      current_start: row.current_start,
      current_end: row.current_end,
      cancel_at_cycle_end: Number(row.cancel_at_cycle_end) === 1
    },
    provider,
    read_only: true
  }, 200, origin);
}

async function cancelSubscription(request, env, origin, user, body) {
  const subscriptionId = typeof body?.subscription_id === "string" ? body.subscription_id : "";
  if (!subscriptionId || subscriptionId.length > 100) return json({ error: "Subscription ID is required." }, 400, origin);
  const local = await env.DB.prepare(
    "SELECT status FROM razorpay_subscriptions WHERE provider_subscription_id = ? AND user_id = ? LIMIT 1"
  ).bind(subscriptionId, user.id).first();
  if (!local) return json({ error: "Subscription not found for this account." }, 404, origin);
  if (["cancelled", "completed", "expired"].includes(local.status)) {
    return json({ cancelled: true, already_ended: true, status: local.status }, 200, origin);
  }
  try {
    const result = await razorpay(env, "/subscriptions/" + encodeURIComponent(subscriptionId) + "/cancel", {
      method: "POST",
      body: JSON.stringify({ cancel_at_cycle_end: true })
    });
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "UPDATE razorpay_subscriptions SET status = ?, cancel_at_cycle_end = 1, updated_at = ?, current_start = COALESCE(?, current_start), current_end = COALESCE(?, current_end) WHERE provider_subscription_id = ? AND user_id = ?"
    ).bind(
      result.status || local.status, now,
      Number(result.current_start) || null,
      Number(result.current_end) || null,
      subscriptionId, user.id
    ).run();
    return json({
      cancelled: true,
      cancel_at_cycle_end: true,
      status: result.status || local.status,
      current_end: Number(result.current_end) || null,
      message: "Renewal cancellation has been requested. Existing paid access remains available until the current billing period ends."
    }, 200, origin);
  } catch (error) {
    console.error("CIVIL AI subscription cancellation failed", {
      name: error instanceof Error ? error.name : "UnknownError"
    });
    return json({ error: "Razorpay could not confirm cancellation. Check subscription status before retrying." }, 503, origin);
  }
}

export async function handleSubscriptionRequest(request, env, origin) {
  const route = new URL(request.url).pathname;
  if (!route.startsWith("/api/payments/subscription/")) return null;
  if (!env?.DB) return json({ error: "Subscription storage is not configured." }, 503, origin);
  const user = await verifiedUser(request, env);
  if (!user) return json({ error: "Verified sign-in is required." }, 401, origin);

  if (route === "/api/payments/subscription/status" && request.method === "GET") {
    try { return await subscriptionStatus(env, origin, user); }
    catch { return json({ error: "Could not load subscription status." }, 503, origin); }
  }
  if (!["POST"].includes(request.method)) return json({ error: "Method not allowed." }, 405, origin);
  const body = await readBody(request);
  if (!body) return json({ error: "Invalid JSON request." }, 400, origin);

  try {
    if (route === "/api/payments/subscription/create") return await createSubscription(request, env, origin, user, body);
    if (route === "/api/payments/subscription/verify") return await verifySubscription(request, env, origin, user, body);
    if (route === "/api/payments/subscription/cancel") return await cancelSubscription(request, env, origin, user, body);
    return json({ error: "Subscription route not found." }, 404, origin);
  } catch (error) {
    console.error("CIVIL AI subscription request failed", {
      name: error instanceof Error ? error.name : "UnknownError"
    });
    return json({ error: "Subscription service is temporarily unavailable." }, 503, origin);
  }
}

async function issueSubscriptionPaymentReceipt(db, { userId, subscriptionId, payment, planId, subscription, now }) {
  const existing = await db.prepare(
    "SELECT receipt_number, amount_minor, currency, captured_at, cycle_start, cycle_end FROM subscription_payment_receipts WHERE provider_payment_id = ? LIMIT 1"
  ).bind(payment.id).first();
  if (existing) return existing;
  const user = await db.prepare("SELECT email FROM users WHERE id = ? LIMIT 1").bind(userId).first();
  if (!user?.email) throw new Error("subscription_receipt_customer_missing");
  const cycleStart = Number(subscription.current_start);
  const cycleEnd = Number(subscription.current_end);
  if (!Number.isSafeInteger(cycleStart) || !Number.isSafeInteger(cycleEnd) || cycleStart <= 0 || cycleEnd <= cycleStart) {
    throw new Error("subscription_receipt_cycle_missing");
  }
  const nowAt = Number.isSafeInteger(Number(payment.created_at)) && Number(payment.created_at) > 0 ? Number(payment.created_at) : now;
  const receiptNumber = "CIVIL-SR-" + nowAt + "-" + crypto.randomUUID().slice(0, 8).toUpperCase();
  await db.prepare(
    "INSERT OR IGNORE INTO subscription_payment_receipts (id, receipt_number, user_id, provider_subscription_id, provider_payment_id, plan_id, amount_minor, currency, cycle_start, cycle_end, captured_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), receiptNumber, userId, subscriptionId, payment.id, planId, Number(payment.amount), cycleStart, cycleEnd, nowAt, now).run();
  const saved = await db.prepare(
    "SELECT receipt_number, amount_minor, currency, captured_at, cycle_start, cycle_end FROM subscription_payment_receipts WHERE provider_payment_id = ? LIMIT 1"
  ).bind(payment.id).first();
  if (!saved) throw new Error("subscription_receipt_not_saved");
  return { ...saved, customer_email: user.email };
}

async function queueSubscriptionEmail(db, userId, subscriptionId, eventType, planId, event, receipt = null) {
  try {
    const user = await db.prepare("SELECT email FROM users WHERE id = ? LIMIT 1").bind(userId).first();
    if (!user?.email) return;
    const plan = PLAN_CATALOG[planId];
    const charged = eventType === "subscription.charged";
    const subject = charged ? "CIVIL AI subscription payment confirmed" : "CIVIL AI subscription update";
    const detail = charged
      ? "Your recurring payment for the CIVIL AI " + (plan?.name || planId) + " plan has been confirmed and the paid entitlement period has been updated."
      : "Your CIVIL AI subscription status changed to " + eventType.replace("subscription.", "") + ". Please review your subscription status in your account.";
    let attachments;
    if (receipt) {
      const { buildSubscriptionPaymentReceiptPdf } = await import("./payment-receipts.js");
      const content = buildSubscriptionPaymentReceiptPdf({
        receiptNumber: receipt.receipt_number, customerEmail: user.email,
        planName: plan?.name || planId, amountMinor: Number(receipt.amount_minor),
        currency: receipt.currency, paymentId: event.payload.payment.entity.id,
        capturedAt: Number(receipt.captured_at), subscriptionId,
        cycleStart: Number(receipt.cycle_start), cycleEnd: Number(receipt.cycle_end)
      });
      attachments = [{ filename: receipt.receipt_number + ".pdf", content }];
    }
    await enqueueBillingEmail(db, {
      eventKey: receipt && eventType === "subscription.charged"
        ? "subscription-payment:" + event.payload.payment.entity.id + ":receipt"
        : "subscription:" + subscriptionId + ":" + eventType + ":" + String(event.id || event.created_at || "event"),
      userId, recipient: user.email, subject,
      text: detail + " Subscription reference: " + subscriptionId + (receipt ? ". Your individual billing-period receipt is attached." : "."),
      attachments
    });
  } catch (error) {
    console.error("CIVIL AI subscription email could not be queued", { name: error instanceof Error ? error.name : "UnknownError" });
    throw error;
  }
}
export async function handleSubscriptionWebhookEvent(db, event) {
  const eventType = event?.event;
  if (!SUBSCRIPTION_EVENTS.has(eventType)) return { handled: false };
  const subscription = event?.payload?.subscription?.entity;
  const payment = event?.payload?.payment?.entity || null;
  const subscriptionId = typeof subscription?.id === "string" ? subscription.id : "";
  if (!subscriptionId) throw new Error("subscription_webhook_missing_id");

  const local = await db.prepare(
    "SELECT id, user_id, plan_id, provider_plan_id, last_event_created_at FROM razorpay_subscriptions WHERE provider_subscription_id = ? LIMIT 1"
  ).bind(subscriptionId).first();
  if (!local) return { handled: true, ignored: true, reason: "unknown_subscription" };

  const eventId = typeof event.id === "string" && event.id.length <= 120
    ? event.id
    : eventType + ":" + subscriptionId + ":" + String(payment?.id || subscription?.paid_count || "state");
  const duplicate = await db.prepare(
    "SELECT event_id FROM webhook_events WHERE provider = 'razorpay' AND event_id = ? LIMIT 1"
  ).bind(eventId).first();
  if (duplicate) return { handled: true, duplicate: true };

  const now = Math.floor(Date.now() / 1000);
  const eventCreatedAt = Number.isSafeInteger(Number(event.created_at)) && Number(event.created_at) > 0
    ? Number(event.created_at) : now;

  // Reject stale provider events before applying side effects such as granting
  // Premium access. A delayed captured-charge webhook must not resurrect an
  // older billing cycle after a newer halted/cancelled state was recorded.
  if (Number.isSafeInteger(Number(local.last_event_created_at)) &&
      Number(local.last_event_created_at) > eventCreatedAt) {
    await db.prepare(
      "INSERT OR IGNORE INTO webhook_events (provider, event_id, processed_at) VALUES ('razorpay', ?, ?)"
    ).bind(eventId, now).run();
    return { handled: true, duplicate: false, ignored: true, reason: "stale_event" };
  }
  const statusByEvent = {
    "subscription.activated": "active",
    "subscription.charged": "active",
    "subscription.pending": "pending",
    "subscription.halted": "halted",
    "subscription.cancelled": "cancelled",
    "subscription.completed": "completed",
    "subscription.paused": "paused",
    "subscription.resumed": "active"
  };
  const status = statusByEvent[eventType] || (
    typeof subscription.status === "string" ? subscription.status : "unknown"
  );
  const currentStart = Number(subscription.current_start) || null;
  const currentEnd = Number(subscription.current_end) || null;

  if (eventType === "subscription.charged") {
    const plan = PLAN_CATALOG[local.plan_id];
    if (!plan || !payment?.id || payment.status !== "captured" ||
        payment.subscription_id !== subscriptionId ||
        payment.currency !== "INR" || Number(payment.amount) !== plan.price.INR * 100) {
      throw new Error("subscription_charge_does_not_match_plan");
    }
    if (!Number.isSafeInteger(currentStart) || !Number.isSafeInteger(currentEnd) || currentStart <= 0 || currentEnd <= currentStart) {
      throw new Error("subscription_charge_billing_period_invalid");
    }
    const startsAt = currentStart;
    const expiresAt = currentEnd;
    await db.prepare(
      "INSERT OR IGNORE INTO premium_entitlements (id, user_id, status, starts_at, expires_at, provider, provider_reference, created_at, plan_id) VALUES (?, ?, 'active', ?, ?, 'razorpay_subscription', ?, ?, ?)"
    ).bind(crypto.randomUUID(), local.user_id, startsAt, expiresAt, payment.id, now, local.plan_id).run();
  }

  await db.prepare(
    "UPDATE razorpay_subscriptions SET status = ?, updated_at = ?, current_start = COALESCE(?, current_start), current_end = COALESCE(?, current_end), cancel_at_cycle_end = COALESCE(?, cancel_at_cycle_end), last_payment_id = COALESCE(?, last_payment_id), last_event_created_at = ? WHERE provider_subscription_id = ? AND (last_event_created_at IS NULL OR last_event_created_at <= ?)"
  ).bind(
    status, now, currentStart, currentEnd,
    typeof subscription.cancel_at_cycle_end === "boolean" ? (subscription.cancel_at_cycle_end ? 1 : 0) : null,
    typeof payment?.id === "string" ? payment.id : null,
    eventCreatedAt, subscriptionId, eventCreatedAt
  ).run();
  let receipt = null;
  if (eventType === "subscription.charged") {
    receipt = await issueSubscriptionPaymentReceipt(db, {
      userId: local.user_id, subscriptionId, payment, planId: local.plan_id,
      subscription, now
    });
  }
  await queueSubscriptionEmail(db, local.user_id, subscriptionId, eventType, local.plan_id, event, receipt);
  await db.prepare(
    "INSERT OR IGNORE INTO webhook_events (provider, event_id, processed_at) VALUES ('razorpay', ?, ?)"
  ).bind(eventId, now).run();
  return { handled: true, duplicate: false, status, ...(receipt ? { receipt_number: receipt.receipt_number } : {}) };
}
