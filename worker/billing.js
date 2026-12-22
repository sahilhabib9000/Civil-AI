import { getSessionUser } from "./auth.js";
import { PLAN_CATALOG } from "./premium.js";
import { calculateBillingTax } from "./billing-tax.js";

const MAX_BODY_BYTES = 8192;
const COUNTRY = /^[A-Z]{2}$/;
const ALLOWED_CURRENCIES = new Set(["INR", "USD"]);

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

async function body(request) {
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return null;
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function decodeKey(env) {
  const encoded = typeof env?.CIVIL_AI_BILLING_ENCRYPTION_KEY === "string"
    ? env.CIVIL_AI_BILLING_ENCRYPTION_KEY.trim() : "";
  if (!/^[A-Za-z0-9_-]{43,44}$/.test(encoded)) return null;
  try {
    const standard = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(standard + "=".repeat((4 - standard.length % 4) % 4));
    if (raw.length !== 32) return null;
    return Uint8Array.from(raw, char => char.charCodeAt(0));
  } catch { return null; }
}

async function cryptoKey(env) {
  const raw = decodeKey(env);
  if (!raw) return null;
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function toBase64(bytes) {
  let binary = "";
  for (const value of bytes) binary += String.fromCharCode(value);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function encryptBillingProfile(profile, env) {
  const key = await cryptoKey(env);
  if (!key) throw new Error("billing_encryption_key_not_configured");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(profile));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  return "v1." + toBase64(iv) + "." + toBase64(new Uint8Array(ciphertext));
}

export async function decryptBillingProfile(envelope, env) {
  const key = await cryptoKey(env);
  if (!key) throw new Error("billing_encryption_key_not_configured");
  if (typeof envelope !== "string" || envelope.length > 12000) throw new Error("billing_profile_ciphertext_invalid");
  const parts = envelope.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("billing_profile_ciphertext_invalid");
  const decode = value => {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("billing_profile_ciphertext_invalid");
    const standard = value.replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(standard + "=".repeat((4 - standard.length % 4) % 4));
    return Uint8Array.from(raw, char => char.charCodeAt(0));
  };
  const iv = decode(parts[1]);
  const ciphertext = decode(parts[2]);
  if (iv.length !== 12 || ciphertext.length < 16) throw new Error("billing_profile_ciphertext_invalid");
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return JSON.parse(new TextDecoder().decode(plaintext));
}

function normalizeProfile(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const country = typeof input.country === "string" ? input.country.trim().toUpperCase() : "";
  const customerType = input.customer_type;
  const legalName = typeof input.legal_name === "string" ? input.legal_name.trim() : "";
  const address = input.address;
  if (!COUNTRY.test(country) || !["individual", "business"].includes(customerType) ||
      legalName.length < 2 || legalName.length > 160 || !address || typeof address !== "object" || Array.isArray(address)) return null;
  const fields = ["line1", "line2", "city", "state", "state_code", "postal_code", "country"];
  const cleanAddress = {};
  for (const field of fields) {
    const value = address[field] === undefined ? "" : address[field];
    if (typeof value !== "string" || value.length > 160 || /[\u0000-\u001f\u007f]/.test(value)) return null;
    cleanAddress[field] = value.trim();
  }
  cleanAddress.country = cleanAddress.country.toUpperCase();
  if (cleanAddress.country !== country || !cleanAddress.line1 || !cleanAddress.city || !cleanAddress.postal_code) return null;
  if (country === "IN" && !/^\d{2}$/.test(cleanAddress.state_code)) return null;
  const taxId = typeof input.tax_id === "string" ? input.tax_id.trim().toUpperCase() : "";
  if (taxId.length > 80 || /[\u0000-\u001f\u007f]/.test(taxId)) return null;
  const taxIdType = typeof input.tax_id_type === "string" ? input.tax_id_type.trim().toUpperCase() : "";
  if (taxId && (!taxIdType || taxIdType.length > 40)) return null;
  return {
    country,
    customer_type: customerType,
    legal_name: legalName,
    address: cleanAddress,
    tax_id: taxId || null,
    tax_id_type: taxId ? taxIdType : null
  };
}

async function verifiedUser(request, env) {
  const user = await getSessionUser(request, env);
  return user && Number(user.email_verified) === 1 ? user : null;
}

async function saveProfile(request, env, origin, user, input) {
  const profile = normalizeProfile(input);
  if (!profile) return json({ error: "Billing profile is incomplete or invalid." }, 400, origin);
  let encrypted;
  try { encrypted = await encryptBillingProfile(profile, env); }
  catch { return json({ error: "Secure billing profile storage is not configured." }, 503, origin); }
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "INSERT INTO billing_profiles (user_id, legal_name, country_code, billing_address_json, customer_type, tax_id_ciphertext, tax_id_type, tax_id_last4, tax_id_validation_status, created_at, updated_at, profile_ciphertext) VALUES (?, 'Encrypted', ?, '{}', ?, NULL, NULL, NULL, 'unverified', ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET legal_name = 'Encrypted', country_code = excluded.country_code, billing_address_json = '{}', customer_type = excluded.customer_type, tax_id_ciphertext = NULL, tax_id_type = NULL, tax_id_last4 = NULL, tax_id_validation_status = 'unverified', updated_at = excluded.updated_at, profile_ciphertext = excluded.profile_ciphertext"
  ).bind(user.id, profile.country, profile.customer_type, now, now, encrypted).run();
  return json({ saved: true, country: profile.country, customer_type: profile.customer_type, tax_id_present: Boolean(profile.tax_id), encrypted: true }, 200, origin);
}

async function readProfile(env, origin, user) {
  const row = await env.DB.prepare(
    "SELECT country_code, customer_type, profile_ciphertext FROM billing_profiles WHERE user_id = ? LIMIT 1"
  ).bind(user.id).first();
  if (!row) return json({ profile: null }, 200, origin);
  try {
    const profile = await decryptBillingProfile(row.profile_ciphertext, env);
    return json({ profile: { ...profile, tax_id: profile.tax_id ? "••••" + profile.tax_id.slice(-4) : null } }, 200, origin);
  } catch {
    return json({ error: "Billing profile cannot be decrypted. Contact support before retrying." }, 503, origin);
  }
}

async function taxQuote(request, env, origin, user) {
  const input = await body(request);
  if (!input) return json({ error: "Invalid JSON request." }, 400, origin);
  const plan = PLAN_CATALOG[input.plan_id];
  const currency = typeof input.currency === "string" ? input.currency.toUpperCase() : "";
  if (!plan || !ALLOWED_CURRENCIES.has(currency) || !Number.isFinite(plan.price[currency])) {
    return json({ error: "Choose a valid plan and supported currency." }, 400, origin);
  }
  const row = await env.DB.prepare(
    "SELECT profile_ciphertext FROM billing_profiles WHERE user_id = ? LIMIT 1"
  ).bind(user.id).first();
  if (!row) return json({ error: "Save a billing profile before requesting a tax quote." }, 409, origin);
  let profile;
  try { profile = await decryptBillingProfile(row.profile_ciphertext, env); }
  catch { return json({ error: "Billing profile cannot be decrypted." }, 503, origin); }
  const taxableAmountMinor = Math.round(plan.price[currency] * 100);
  let tax;
  try {
    tax = await calculateBillingTax({ taxableAmountMinor, currency, buyer: profile, env, planId: plan.id });
  } catch {
    return json({ error: "Tax calculation provider is temporarily unavailable." }, 503, origin);
  }
  if (tax.status !== "calculated") return json({ quote_ready: false, tax }, 422, origin);
  return json({
    quote_ready: true,
    plan_id: plan.id,
    currency,
    base_amount_minor: taxableAmountMinor,
    tax,
    checkout_enabled: false,
    note: "Quote only. Checkout remains disabled until provider, invoice and refund flows are fully integrated."
  }, 200, origin);
}

export async function handleBillingRequest(request, env, origin) {
  const route = new URL(request.url).pathname;
  if (!route.startsWith("/api/billing/")) return null;
  if (!env?.DB) return json({ error: "Billing storage is not configured." }, 503, origin);
  const user = await verifiedUser(request, env);
  if (!user) return json({ error: "Verified sign-in is required." }, 401, origin);
  if (route === "/api/billing/profile" && request.method === "GET") return readProfile(env, origin, user);
  if (route === "/api/billing/profile" && request.method === "PUT") {
    const input = await body(request);
    if (!input) return json({ error: "Invalid JSON request." }, 400, origin);
    try { return await saveProfile(request, env, origin, user, input); }
    catch { return json({ error: "Could not save billing profile." }, 503, origin); }
  }
  if (route === "/api/billing/tax/quote" && request.method === "POST") {
    try { return await taxQuote(request, env, origin, user); }
    catch { return json({ error: "Could not create tax quote." }, 503, origin); }
  }
  return json({ error: "Billing route not found." }, 404, origin);
}
