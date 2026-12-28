const RECIPIENT = "sahilhabib9000@gmail.com";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_ROLES = new Set([
  "Civil Engineer", "Civil Engineering Student", "Engineering Team",
  "Construction Firm", "Company / Organization", "Architect / Consultant", "Other"
]);
const ALLOWED_INTERESTS = new Set([
  "AI Engineering Assistant", "Concrete / Steel / Brick Calculators",
  "BOQ Generator", "Project Report Generator", "Mix Design",
  "Drawing / PDF Quantity Takeoff", "Cost Estimation / Structural Analysis",
  "Project Management"
]);
function clean(value, max) {
  return typeof value === "string" ? value.trim().replace(/[\r\n\t]+/g, " ").slice(0, max) : "";
}
function escapeHtml(value) {
  return value.replace(/[&<>"']/g, c => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
  })[c]);
}
export async function handleEarlyAccessRequest(request, env, { jsonResponse, origin }) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/early-access") return null;
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405, origin);
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > 12000)) {
    return jsonResponse({ error: "Registration is too large." }, 413, origin);
  }
  const limiter = env?.CONTACT_FORM_LIMITER;
  if (!limiter || typeof limiter.limit !== "function") {
    return jsonResponse({ error: "Registration protection is not configured." }, 503, origin);
  }
  let rate;
  try {
    rate = await limiter.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown-client" });
  } catch {
    return jsonResponse({ error: "Registration protection is temporarily unavailable." }, 503, origin);
  }
  if (!rate?.success) return jsonResponse({ error: "Too many attempts. Please wait and try again." }, 429, origin);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return jsonResponse({ error: "Content-Type must be application/json." }, 415, origin);
  }
  let raw, body;
  try { raw = await request.text(); } catch { return jsonResponse({ error: "Could not read registration." }, 400, origin); }
  if (new TextEncoder().encode(raw).byteLength > 12000) return jsonResponse({ error: "Registration is too large." }, 413, origin);
  try { body = JSON.parse(raw); } catch { return jsonResponse({ error: "Invalid registration." }, 400, origin); }
  if (typeof body?.website === "string" && body.website.trim()) return jsonResponse({ ok: true }, 200, origin);
  const name = clean(body?.name, 100);
  const email = clean(body?.email, 254).toLowerCase();
  const country = clean(body?.country, 80);
  const phone = clean(body?.phone, 30);
  const role = clean(body?.role, 80);
  const suggestion = typeof body?.suggestion === "string" ? body.suggestion.trim().slice(0, 1200) : "";
  const interests = Array.isArray(body?.interests)
    ? [...new Set(body.interests.filter(item => typeof item === "string" && ALLOWED_INTERESTS.has(item)))]
    : [];
  if (name.length < 2 || !EMAIL_RE.test(email) || !country || !ALLOWED_ROLES.has(role) ||
      !interests.length || body?.consent !== "on") {
    return jsonResponse({ error: "Please complete all required fields and select at least one feature." }, 400, origin);
  }
  if (!env?.RESEND_API_KEY || !env?.EMAIL_FROM) {
    return jsonResponse({ error: "Registration email service is not configured." }, 503, origin);
  }
  if (!env?.DB) return jsonResponse({ error: "Registration database is not configured." }, 503, origin);
  const now = Math.floor(Date.now() / 1000);
  const registrationId = crypto.randomUUID();
  try {
    await env.DB.prepare(
      "INSERT INTO early_access_registrations (id, name, email, country, phone, role, interests_json, suggestion, consent, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT(email) DO UPDATE SET name = excluded.name, country = excluded.country, phone = excluded.phone, role = excluded.role, interests_json = excluded.interests_json, suggestion = excluded.suggestion, consent = 1, updated_at = excluded.updated_at"
    ).bind(registrationId, name, email, country, phone || null, role, JSON.stringify(interests), suggestion || null, now, now).run();
  } catch (error) {
    console.error("CIVIL AI early-access database write failed:", { name: error instanceof Error ? error.name : "UnknownError" });
    return jsonResponse({ error: "Could not save registration. Please try again later." }, 503, origin);
  }
  const fields = [
    ["Name", name], ["Email", email], ["Country", country], ["Phone / WhatsApp", phone || "Not provided"],
    ["Role", role], ["Interested features", interests.join(", ")], ["Suggestion", suggestion || "None"]
  ];
  const textBody = ["New CIVIL AI early-access registration", "", ...fields.map(([key, value]) => key + ": " + value)].join("\n");
  const htmlBody = "<div style=\"font-family:Arial,sans-serif;line-height:1.65;color:#172126\"><h2>New CIVIL AI early-access registration</h2>" +
    fields.map(([key, value]) => "<p><strong>" + escapeHtml(key) + ":</strong> " + escapeHtml(value) + "</p>").join("") +
    "</div>";
  let providerResponse;
  try {
    providerResponse = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.EMAIL_FROM, to: [RECIPIENT], reply_to: email,
        subject: "CIVIL AI Early Access Registration — " + name,
        text: textBody, html: htmlBody
      })
    });
  } catch (error) {
    console.error("CIVIL AI early-access email request failed:", { name: error instanceof Error ? error.name : "UnknownError" });
    return jsonResponse({ error: "Could not submit registration. Please try again later." }, 502, origin);
  }
  if (!providerResponse.ok) {
    console.error("CIVIL AI early-access email provider rejected request:", { status: providerResponse.status });
    return jsonResponse({ error: "Could not submit registration. Please try again later." }, 502, origin);
  }
  return jsonResponse({ ok: true, message: "Registration received." }, 200, origin);
}
