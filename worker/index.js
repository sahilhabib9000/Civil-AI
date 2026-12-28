/**
 * CIVIL AI backend.
 * AI answers are informational only; never a substitute for engineering review.
 */
import { handleAuthRequest, getSessionUser, requirePremium } from "./auth.js";
import { PLAN_CATALOG, readPremiumUsage, consumePremiumQuota } from "./premium.js";
import { handlePaymentRequest } from "./payments.js";
import { handleRefundRequest } from "./refunds.js";
import { handleSubscriptionRequest } from "./razorpay-subscriptions.js";
import { handlePremiumToolRequest } from "./premium-tools.js";
import { handlePremiumBusinessRequest } from "./premium-business.js";
import { handlePremiumTaskRequest } from "./premium-tasks.js";
import { handlePremiumTeamRequest, handleTeamInvitationAccept } from "./premium-team.js";
import { handleTeamProjectSharing } from "./premium-project-sharing.js";
import { buildInternalAccountExclusion } from "./internal-accounts.js";
import { handleContactRequest } from "./contact.js";
import { handleEarlyAccessRequest } from "./early-access.js";
import { handleBillingRequest } from "./billing.js";
import { processBillingEmailOutbox } from "./billing-notifications.js";

const ALLOWED_ORIGIN = "https://civil-ai.pages.dev";
const PREVIEW_HOST_SUFFIX = ".civil-ai.pages.dev";

function isAllowedOrigin(origin) {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "https:" || parsed.origin !== origin) return false;
    return parsed.origin === ALLOWED_ORIGIN ||
      (parsed.hostname.endsWith(PREVIEW_HOST_SUFFIX) &&
       parsed.hostname.length > PREVIEW_HOST_SUFFIX.length);
  } catch {
    return false;
  }
}
const AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const MAX_BODY_BYTES = 16 * 1024;
const MAX_QUESTION_CHARS = 4000;

function corsHeaders(origin) {
  const headers = new Headers({
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400"
  });
  if (origin && isAllowedOrigin(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
  }
  return headers;
}

function jsonResponse(payload, status, origin) {
  const headers = corsHeaders(origin);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(JSON.stringify(payload), { status, headers });
}

function getAnswer(result) {
  if (typeof result?.response === "string") return result.response.trim();
  const choice = result?.choices?.[0]?.message?.content;
  if (typeof choice === "string") return choice.trim();
  return "";
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";

    if (origin && !isAllowedOrigin(origin)) {
      return jsonResponse({ error: "Origin not allowed." }, 403, "");
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    // SameSite=None session cookies are sent cross-site. CORS alone does not
    // prevent a browser from sending a state-changing request, so require an
    // allowlisted Origin whenever a session cookie accompanies an unsafe method.
    // Server-to-server webhooks without a browser session cookie remain unaffected.
    const hasSessionCookie = (request.headers.get("Cookie") || "")
      .split(";")
      .some(part => part.trim().startsWith("__Host-civilai_session="));
    const isStateChangingMethod = !["GET", "HEAD"].includes(request.method);
    if (hasSessionCookie && isStateChangingMethod && !origin) {
      return jsonResponse({ error: "A trusted Origin is required for session changes." }, 403, "");
    }

    if (url.pathname === "/api/early-access") {
      try {
        const registrationResponse = await handleEarlyAccessRequest(request, env, { jsonResponse, origin });
        if (registrationResponse) return registrationResponse;
      } catch (error) {
        console.error("CIVIL AI early-access handler failed:", { name: error instanceof Error ? error.name : "UnknownError" });
        return jsonResponse({ error: "Could not submit registration. Please try again later." }, 503, origin);
      }
    }

    if (url.pathname === "/api/contact") {
      try {
        const contactResponse = await handleContactRequest(request, env, { jsonResponse, origin });
        if (contactResponse) return contactResponse;
      } catch (error) {
        console.error("CIVIL AI contact handler failed:", { name: error instanceof Error ? error.name : "UnknownError" });
        return jsonResponse({ error: "Could not send your enquiry. Please try again later." }, 503, origin);
      }
    }

    if (url.pathname.startsWith("/api/auth/")) {
      return await handleAuthRequest(request, env, origin);
    }

    if (url.pathname === "/api/team-invitations/accept") {
      const user = await getSessionUser(request, env);
      try {
        const invitationResponse = await handleTeamInvitationAccept(request, env, user, { jsonResponse, origin });
        if (invitationResponse) return invitationResponse;
      } catch (error) {
        console.error("CIVIL AI team invitation acceptance failed:", { name: error instanceof Error ? error.name : "UnknownError" });
        return jsonResponse({ error: "Invitation acceptance is temporarily unavailable." }, 503, origin);
      }
    }

    if (url.pathname.startsWith("/api/billing/")) {
      try {
        const billingResponse = await handleBillingRequest(request, env, origin);
        if (billingResponse) return billingResponse;
      } catch (error) {
        console.error("CIVIL AI billing handler failed:", {
          name: error instanceof Error ? error.name : "UnknownError"
        });
        return jsonResponse({ error: "Billing service is temporarily unavailable." }, 503, origin);
      }
    }

    if (url.pathname === "/api/payments/refund") {
      try {
        const refundResponse = await handleRefundRequest(request, env, origin);
        if (refundResponse) return refundResponse;
      } catch (error) {
        console.error("CIVIL AI refund handler failed:", { name: error instanceof Error ? error.name : "UnknownError" });
        return jsonResponse({ error: "Refund service is temporarily unavailable." }, 503, origin);
      }
    }

    if (url.pathname.startsWith("/api/payments/subscription/")) {
      try {
        const subscriptionResponse = await handleSubscriptionRequest(request, env, origin);
        if (subscriptionResponse) return subscriptionResponse;
      } catch (error) {
        console.error("CIVIL AI subscription handler failed:", { name: error instanceof Error ? error.name : "UnknownError" });
        return jsonResponse({ error: "Subscription service is temporarily unavailable." }, 503, origin);
      }
    }

    if (url.pathname.startsWith("/api/payments/")) {
      try {
        const paymentResponse = await handlePaymentRequest(request, env, origin);
        if (paymentResponse) return paymentResponse;
      } catch (error) {
        console.error("CIVIL AI payment handler failed:", { name: error instanceof Error ? error.name : "UnknownError" });
        return jsonResponse({ error: "Payment service is temporarily unavailable." }, 503, origin);
      }
    }

    // Public, read-only subscription catalogue.
    if (url.pathname === "/api/plans" && request.method === "GET") {
      return jsonResponse({
        currency_options: ["INR", "USD"],
        billing_interval: "month",
        plans: Object.values(PLAN_CATALOG)
      }, 200, origin);
    }

    // All Premium APIs are fail-closed behind the same server-side entitlement guard.
    // Add feature handlers below this gate; never rely on frontend-only locks.
    if (url.pathname === "/api/premium" || url.pathname.startsWith("/api/premium/")) {
      let premium;
      try {
        premium = await requirePremium(request, env);
      } catch (error) {
        console.error("CIVIL AI Premium authorization lookup failed:", {
          name: error instanceof Error ? error.name : "UnknownError"
        });
        return jsonResponse({ error: "Premium authorization is temporarily unavailable." }, 503, origin);
      }
      if (!premium.allowed) {
        const status = premium.status === 401 ? 401 : premium.status === 403 ? 403 : 503;
        return jsonResponse({
          error: status === 401 ? "Verified sign-in is required." :
            status === 403 ? "An active Premium entitlement is required." :
            "Premium authorization is not configured."
        }, status, origin);
      }
      const sharingResponse = await handleTeamProjectSharing(request, env, premium.user, { jsonResponse, origin });
      if (sharingResponse) return sharingResponse;

      if (url.pathname === "/api/premium/access" && request.method === "GET") {
        return jsonResponse({
          premium_access: true,
          team_role: premium.user.team_role || "owner",
          team_owner_id: premium.user.team_owner_id || null,
          user: { id: premium.user.id, email: premium.user.email }
        }, 200, origin);
      }

      if (url.pathname === "/api/premium/usage" && request.method === "GET") {
        try {
          const usage = await readPremiumUsage(env.DB, premium.user.quota_owner_id || premium.user.id);
          if (usage.error === "plan_not_configured") {
            return jsonResponse({
              error: "This Premium entitlement has no subscription plan assigned yet."
            }, 409, origin);
          }
          return jsonResponse({ premium_access: true, ...usage }, 200, origin);
        } catch (error) {
          console.error("CIVIL AI Premium usage lookup failed:", {
            name: error instanceof Error ? error.name : "UnknownError"
          });
          return jsonResponse({ error: "Could not load Premium usage." }, 503, origin);
        }
      }
      if (url.pathname === "/api/premium/boq/generate" && request.method === "POST") {
        const contentType = request.headers.get("Content-Type") || "";
        if (!contentType.toLowerCase().includes("application/json")) {
          return jsonResponse({ error: "Content-Type must be application/json." }, 415, origin);
        }
        const raw = await request.text();
        if (new TextEncoder().encode(raw).byteLength > 24000) {
          return jsonResponse({ error: "BOQ request is too large." }, 413, origin);
        }
        let body;
        try { body = JSON.parse(raw); } catch {
          return jsonResponse({ error: "Invalid BOQ request." }, 400, origin);
        }
        const requestKey = typeof body?.request_key === "string" ? body.request_key : "";
        if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestKey)) {
          return jsonResponse({ error: "A valid request key is required. Please retry the BOQ generation." }, 400, origin);
        }
        const project = typeof body?.project_name === "string" ? body.project_name.trim().slice(0, 120) : "";
        const client = typeof body?.client_name === "string" ? body.client_name.trim().slice(0, 120) : "";
        const location = typeof body?.location === "string" ? body.location.trim().slice(0, 160) : "";
        const gst = Number(body?.gst);
        const items = Array.isArray(body?.items) ? body.items : [];
        const units = new Set(["m³", "m²", "m", "kg", "tonne", "Nos", "LS"]);
        if (!project || !client || !location || !Number.isFinite(gst) || gst < 0 || gst > 100 ||
            items.length < 1 || items.length > 100) {
          return jsonResponse({ error: "Enter project, client, location, valid tax and 1–100 BOQ items." }, 400, origin);
        }
        let subtotal = 0;
        const calculatedItems = [];
        for (const item of items) {
          const description = typeof item?.description === "string" ? item.description.trim().slice(0, 180) : "";
          const quantity = Number(item?.quantity);
          const unit = typeof item?.unit === "string" ? item.unit : "";
          const rate = Number(item?.rate);
          if (!description || !Number.isFinite(quantity) || quantity <= 0 || quantity > 1e9 ||
              !units.has(unit) || !Number.isFinite(rate) || rate < 0 || rate > 1e9) {
            return jsonResponse({ error: "One or more BOQ rows contain invalid descriptions, quantities, units or rates." }, 400, origin);
          }
          const amount = Math.round(quantity * rate * 100) / 100;
          if (!Number.isFinite(amount) || amount > 1e15) {
            return jsonResponse({ error: "A BOQ amount is outside the supported range." }, 400, origin);
          }
          subtotal += amount;
          calculatedItems.push({ description, quantity, unit, rate, amount });
        }
        subtotal = Math.round(subtotal * 100) / 100;
        const taxAmount = Math.round(subtotal * gst) / 100;
        const grandTotal = Math.round((subtotal + taxAmount) * 100) / 100;
        const active = await env.DB.prepare(
          "SELECT plan_id FROM premium_entitlements WHERE user_id = ? AND status = 'active' AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY starts_at DESC LIMIT 1"
        ).bind(premium.user.quota_owner_id || premium.user.id, Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000)).first();
        const planId = active?.plan_id;
        if (!planId || !PLAN_CATALOG[planId]) {
          return jsonResponse({ error: "Your Premium subscription has no valid plan. Contact support." }, 409, origin);
        }
        const outputId = crypto.randomUUID();
        const now = Math.floor(Date.now() / 1000);
        const claim = await env.DB.prepare(
          "INSERT OR IGNORE INTO premium_outputs (id, user_id, request_key, feature_key, plan_id, status, payload_json, created_at) VALUES (?, ?, ?, 'boq_generations', ?, 'processing', '{}', ?)"
        ).bind(outputId, premium.user.id, requestKey, planId, now).run();
        if (!Number(claim?.meta?.changes || 0)) {
          const existing = await env.DB.prepare(
            "SELECT status, payload_json, feature_key, plan_id FROM premium_outputs WHERE user_id = ? AND request_key = ? LIMIT 1"
          ).bind(premium.user.id, requestKey).first();
          if (existing && (existing.feature_key !== "boq_generations" || existing.plan_id !== planId)) {
            return jsonResponse({ error: "This request key was already used for a different Premium operation or plan. Generate a new request key." }, 409, origin);
          }
          if (existing?.status === "completed") {
            try { return jsonResponse(JSON.parse(existing.payload_json), 200, origin); } catch {}
          }
          if (existing?.status === "denied") {
            let denial = {};
            try { denial = JSON.parse(existing.payload_json); } catch {}
            return jsonResponse(denial, 429, origin);
          }
          return jsonResponse({ error: "This BOQ request is already being processed. Please wait and retry." }, 409, origin);
        }
        const quota = await consumePremiumQuota(env.DB, premium.user.quota_owner_id || premium.user.id, planId, "boq_generations", 1, now);
        if (!quota.allowed) {
          const status = quota.reason === "quota_exceeded" ? 429 : 403;
          const denial = { error: quota.reason === "quota_exceeded" ? "Your monthly BOQ quota is used up. Upgrade your plan or wait for the next billing month." : "An active matching Premium plan is required." };
          await env.DB.prepare("UPDATE premium_outputs SET status = 'denied', payload_json = ? WHERE id = ? AND user_id = ?")
            .bind(JSON.stringify(denial), outputId, premium.user.id).run();
          return jsonResponse({ ...denial, quota }, status, origin);
        }
        const result = {
          output_id: outputId,
          feature: "boq_generations",
          plan: planId,
          project_name: project,
          client_name: client,
          location,
          items: calculatedItems,
          gst_percent: gst,
          subtotal,
          tax_amount: taxAmount,
          grand_total: grandTotal,
          quota
        };
        await env.DB.prepare("UPDATE premium_outputs SET status = 'completed', payload_json = ? WHERE id = ? AND user_id = ?")
          .bind(JSON.stringify(result), outputId, premium.user.id).run();
        return jsonResponse(result, 200, origin);
      }
      try {
        const teamResponse = await handlePremiumTeamRequest(request, env, premium.user, { jsonResponse, origin });
        if (teamResponse) return teamResponse;
        const businessResponse = await handlePremiumBusinessRequest(request, env, premium.user, {
          jsonResponse, origin, consumePremiumQuota
        });
        if (businessResponse) return businessResponse;
        const taskResponse = await handlePremiumTaskRequest(request, env, premium.user, { jsonResponse, origin });
        if (taskResponse) return taskResponse;
        const toolResponse = await handlePremiumToolRequest(request, env, premium.user, {
          jsonResponse, origin, consumePremiumQuota
        });
        if (toolResponse) return toolResponse;
      } catch (error) {
        console.error("CIVIL AI Premium handler failed:", {
          name: error instanceof Error ? error.name : "UnknownError"
        });
        return jsonResponse({ error: "Premium tool is temporarily unavailable." }, 503, origin);
      }
      return jsonResponse({ error: "Premium API route is protected but not implemented yet." }, 501, origin);
    }

    if (url.pathname === "/api/admin/overview") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "Method not allowed." }, 405, origin);
      }
      const allowedAdmins = String(env?.ADMIN_EMAILS || "")
        .split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
      if (!allowedAdmins.length) {
        return jsonResponse({ error: "Admin access is not configured." }, 503, origin);
      }
      const admin = await getSessionUser(request, env);
      if (!admin || Number(admin.email_verified) !== 1 ||
          !allowedAdmins.includes(String(admin.email || "").toLowerCase())) {
        return jsonResponse({ error: "Admin access denied." }, 403, origin);
      }
      try {
        // Configured admin accounts are internal CIVIL AI owner/development accounts,
        // not real customers. Keep their Premium access and quota unchanged.
        const internalUsers = buildInternalAccountExclusion("email", allowedAdmins);
        const internalPremiumUsers = buildInternalAccountExclusion("u.email", allowedAdmins);
        const now = Math.floor(Date.now() / 1000);
        const [totals, verified, premium, recent] = await Promise.all([
          env.DB.prepare(`SELECT COUNT(*) AS total FROM users WHERE status = 'active' AND ${internalUsers.sql}`).bind(...internalUsers.bindings).first(),
          env.DB.prepare(`SELECT COUNT(*) AS total FROM users WHERE status = 'active' AND email_verified = 1 AND ${internalUsers.sql}`).bind(...internalUsers.bindings).first(),
          env.DB.prepare(`SELECT COUNT(DISTINCT p.user_id) AS total FROM premium_entitlements p INNER JOIN users u ON u.id = p.user_id WHERE p.status = 'active' AND p.starts_at <= ? AND (p.expires_at IS NULL OR p.expires_at > ?) AND ${internalPremiumUsers.sql}`).bind(now, now, ...internalPremiumUsers.bindings).first(),
          env.DB.prepare(`SELECT id, email, email_verified, status, created_at FROM users WHERE ${internalUsers.sql} ORDER BY created_at DESC LIMIT 50`).bind(...internalUsers.bindings).all()
        ]);
        return jsonResponse({
          admin: { email: admin.email },
          stats: {
            total_customers: Number(totals?.total || 0),
            verified_customers: Number(verified?.total || 0),
            active_premium_customers: Number(premium?.total || 0),
            internal_accounts_excluded: allowedAdmins.length
          },
          customers: (recent?.results || []).map(user => ({
            id: user.id,
            email: user.email,
            email_verified: Number(user.email_verified) === 1,
            status: user.status,
            created_at: user.created_at
          }))
        }, 200, origin);
      } catch (error) {
        console.error("CIVIL AI admin overview failed:", {
          name: error instanceof Error ? error.name : "UnknownError"
        });
        return jsonResponse({ error: "Could not load admin data." }, 500, origin);
      }
    }

    if (url.pathname === "/api/admin/customers") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "Method not allowed." }, 405, origin);
      }
      const allowedAdmins = String(env?.ADMIN_EMAILS || "")
        .split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
      const admin = await getSessionUser(request, env);
      if (!admin || Number(admin.email_verified) !== 1 ||
          !allowedAdmins.includes(String(admin.email || "").toLowerCase())) {
        return jsonResponse({ error: "Admin access denied." }, 403, origin);
      }
      const search = (url.searchParams.get("search") || "").trim().slice(0, 120);
      const now = Math.floor(Date.now() / 1000);
      try {
        const internalUsers = buildInternalAccountExclusion("u.email", allowedAdmins);
        const result = await env.DB.prepare(
          `SELECT u.id, u.email, u.email_verified, u.status, u.created_at, (SELECT p.plan_id FROM premium_entitlements p WHERE p.user_id = u.id AND p.status = 'active' AND p.starts_at <= ? AND (p.expires_at IS NULL OR p.expires_at > ?) ORDER BY p.starts_at DESC LIMIT 1) AS plan_id, CASE WHEN EXISTS (SELECT 1 FROM premium_entitlements p WHERE p.user_id = u.id AND p.status = 'active' AND p.starts_at <= ? AND (p.expires_at IS NULL OR p.expires_at > ?)) THEN 1 ELSE 0 END AS premium_active, (SELECT COALESCE(SUM(pu.used_count), 0) FROM premium_usage pu WHERE pu.user_id = u.id AND pu.period_key = ?) AS monthly_metered_usage FROM users u WHERE (? = '' OR instr(lower(u.email), lower(?)) > 0) AND ${internalUsers.sql} ORDER BY u.created_at DESC LIMIT 100`
        ).bind(now, now, now, now, new Date(now * 1000).toISOString().slice(0, 7), search, search, ...internalUsers.bindings).all();
        return jsonResponse({
          customers: (result?.results || []).map(user => ({
            id: user.id,
            email: user.email,
            email_verified: Number(user.email_verified) === 1,
            status: user.status,
            premium_active: Number(user.premium_active) === 1,
            plan_id: user.plan_id || null,
            monthly_metered_usage: Number(user.monthly_metered_usage || 0),
            created_at: user.created_at
          })),
          limit: 100,
          search
        }, 200, origin);
      } catch (error) {
        console.error("CIVIL AI admin customers failed:", {
          name: error instanceof Error ? error.name : "UnknownError"
        });
        return jsonResponse({ error: "Could not load customer records." }, 500, origin);
      }
    }

    if (url.pathname.startsWith("/api/admin/")) {
      const allowedAdmins = String(env?.ADMIN_EMAILS || "")
        .split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
      const admin = await getSessionUser(request, env);
      if (!admin || Number(admin.email_verified) !== 1 ||
          !allowedAdmins.includes(String(admin.email || "").toLowerCase())) {
        return jsonResponse({ error: "Admin access denied." }, 403, origin);
      }

      if (url.pathname === "/api/admin/early-access") {
        if (request.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405, origin);
        const search = (url.searchParams.get("search") || "").trim().slice(0, 120).toLowerCase();
        try {
          const totals = await env.DB.prepare("SELECT COUNT(*) AS total FROM early_access_registrations").first();
          const result = await env.DB.prepare(
            "SELECT id, name, email, country, phone, role, interests_json, suggestion, created_at, updated_at FROM early_access_registrations WHERE (? = '' OR instr(lower(email), ?) > 0 OR instr(lower(name), ?) > 0) ORDER BY created_at DESC LIMIT 100"
          ).bind(search, search, search).all();
          return jsonResponse({
            total_registrations: Number(totals?.total || 0),
            registrations: (result?.results || []).map(item => ({
              ...item,
              interests: (() => { try { const value = JSON.parse(item.interests_json || "[]"); return Array.isArray(value) ? value : []; } catch { return []; } })()
            })),
            limit: 100,
            search
          }, 200, origin);
        } catch (error) {
          console.error("CIVIL AI admin early-access list failed:", { name: error instanceof Error ? error.name : "UnknownError" });
          return jsonResponse({ error: "Could not load early-access registrations. Confirm migration 0023 is applied." }, 503, origin);
        }
      }

      if (url.pathname === "/api/admin/customers/detail") {
        if (request.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405, origin);
        const userId = (url.searchParams.get("id") || "").trim();
        if (!userId || userId.length > 80) return jsonResponse({ error: "A valid customer ID is required." }, 400, origin);
        try {
          const internalCustomer = buildInternalAccountExclusion("email", allowedAdmins);
          const customer = await env.DB.prepare(
            `SELECT id, email, email_verified, status, created_at FROM users WHERE id = ? AND ${internalCustomer.sql} LIMIT 1`
          ).bind(userId, ...internalCustomer.bindings).first();
          if (!customer) return jsonResponse({ error: "Customer not found." }, 404, origin);
          const now = Math.floor(Date.now() / 1000);
          const entitlements = await env.DB.prepare(
            "SELECT status, starts_at, expires_at FROM premium_entitlements WHERE user_id = ? ORDER BY starts_at DESC LIMIT 20"
          ).bind(userId).all();
          const auditId = crypto.randomUUID();
          await env.DB.prepare(
            "INSERT INTO admin_audit_logs (id, admin_email, action, target_user_id, metadata_json, created_at) VALUES (?, ?, 'view_customer_details', ?, '{}', ?)"
          ).bind(auditId, admin.email, userId, now).run();
          return jsonResponse({
            customer: {
              id: customer.id, email: customer.email,
              email_verified: Number(customer.email_verified) === 1,
              status: customer.status, created_at: customer.created_at
            },
            premium_entitlements: (entitlements?.results || []).map(item => ({
              status: item.status,
              starts_at: item.starts_at,
              expires_at: item.expires_at,
              currently_active: item.status === "active" && Number(item.starts_at) <= now &&
                (item.expires_at == null || Number(item.expires_at) > now)
            }))
          }, 200, origin);
        } catch (error) {
          console.error("CIVIL AI admin customer detail failed:", {
            name: error instanceof Error ? error.name : "UnknownError"
          });
          return jsonResponse({ error: "Could not load customer details. Check that the admin audit migration has been applied." }, 500, origin);
        }
      }

      if (url.pathname === "/api/admin/audit-logs") {
        if (request.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405, origin);
        try {
          const logs = await env.DB.prepare(
            "SELECT id, admin_email, action, target_user_id, metadata_json, created_at FROM admin_audit_logs ORDER BY created_at DESC LIMIT 100"
          ).all();
          return jsonResponse({ logs: logs?.results || [] }, 200, origin);
        } catch (error) {
          console.error("CIVIL AI admin audit list failed:", {
            name: error instanceof Error ? error.name : "UnknownError"
          });
          return jsonResponse({ error: "Audit log table is not ready. Apply the admin audit migration first." }, 503, origin);
        }
      }
    }

    if (url.pathname === "/api/health" && request.method === "GET") {
      return jsonResponse({
        service: "CIVIL AI Backend",
        status: "online",
        mode: "ai-assistant",
        ai_enabled: Boolean(env?.AI),
        model: AI_MODEL
      }, 200, origin);
    }

    if (url.pathname === "/api/ai/ask" && request.method === "POST") {
      if (!env?.AI_ASSISTANT_LIMITER || typeof env.AI_ASSISTANT_LIMITER.limit !== "function") {
        return jsonResponse({ error: "AI request protection is not configured." }, 503, origin);
      }
      const clientIp = request.headers.get("CF-Connecting-IP") || "unknown-client";
      try {
        const rate = await env.AI_ASSISTANT_LIMITER.limit({ key: clientIp });
        if (!rate.success) {
          return jsonResponse({ error: "Too many questions. Please wait one minute and try again." }, 429, origin);
        }
      } catch {
        return jsonResponse({ error: "AI request protection is temporarily unavailable." }, 503, origin);
      }
      if (!env?.AI || typeof env.AI.run !== "function") {
        return jsonResponse({ error: "AI service is not configured yet." }, 503, origin);
      }

      const contentType = request.headers.get("Content-Type") || "";
      if (!contentType.toLowerCase().includes("application/json")) {
        return jsonResponse({ error: "Content-Type must be application/json." }, 415, origin);
      }

      const declaredLength = Number(request.headers.get("Content-Length") || 0);
      if (declaredLength > MAX_BODY_BYTES) {
        return jsonResponse({ error: "Request is too large." }, 413, origin);
      }

      let rawBody;
      try {
        rawBody = await request.text();
      } catch {
        return jsonResponse({ error: "Could not read request body." }, 400, origin);
      }
      if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
        return jsonResponse({ error: "Request is too large." }, 413, origin);
      }

      let body;
      try {
        body = JSON.parse(rawBody);
      } catch {
        return jsonResponse({ error: "Request body must be valid JSON." }, 400, origin);
      }

      const question = typeof body?.question === "string" ? body.question.trim() : "";
      if (!question) {
        return jsonResponse({ error: "Please enter a question." }, 400, origin);
      }
      if (question.length > MAX_QUESTION_CHARS) {
        return jsonResponse({ error: "Question must be 4000 characters or fewer." }, 413, origin);
      }

      const messages = [
        {
          role: "system",
          content: [
            "You are CIVIL AI, a helpful civil engineering learning and productivity assistant.",
            "Answer clearly and show units and assumptions when relevant. Ask for missing project details rather than guessing.",
            "Never fabricate standards, code clauses, material properties, site conditions, calculations, or citations.",
            "For calculations, explain the method and state that results need independent checking.",
            "Do not provide final structural design approval, certify safety, or replace a licensed/qualified engineer's review.",
            "For structural, geotechnical, seismic, fire, temporary works, or life-safety decisions, advise review by a qualified local professional.",
            "If uncertain or the question lacks essential data, say so plainly.",
            "You may answer in the language used by the user."
          ].join(" ")
        },
        { role: "user", content: question }
      ];

      try {
        const result = await env.AI.run(AI_MODEL, { messages });
        const answer = getAnswer(result);
        if (!answer) {
          return jsonResponse({ error: "AI returned an empty response. Please try again." }, 502, origin);
        }
        return jsonResponse({
          answer,
          model: AI_MODEL,
          disclaimer: "Informational assistance only. Verify calculations, standards and project decisions with a qualified engineer."
        }, 200, origin);
      } catch {
        return jsonResponse({
          error: "The AI service is temporarily unavailable. Please try again later."
        }, 503, origin);
      }
    }

    if (url.pathname.startsWith("/api/")) {
      return jsonResponse({ error: "API route not implemented yet." }, 501, origin);
    }

    return jsonResponse({ error: "Not found." }, 404, origin);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(processBillingEmailOutbox(env));
  }
};
