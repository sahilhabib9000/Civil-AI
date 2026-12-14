/**
 * Premium business workflows: report drafting, cost estimation and project tracking.
 * Reports are structured from user-supplied facts; no missing project facts are invented.
 */
import { PLAN_CATALOG, consumePremiumQuota } from "./premium.js";

const UNITS = new Set(["m", "m²", "m³", "kg", "tonne", "Nos", "LS", "day", "hr"]);
const KEY_RE = /^[A-Za-z0-9_-]{16,80}$/;

function json(jsonResponse, payload, status, origin) {
  return jsonResponse(payload, status, origin);
}
async function bodyOf(request, jsonResponse, origin) {
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return { response: json(jsonResponse, { error: "Content-Type must be application/json." }, 415, origin) };
  }
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 64000) {
    return { response: json(jsonResponse, { error: "Request is too large." }, 413, origin) };
  }
  try { return { body: JSON.parse(raw) }; }
  catch { return { response: json(jsonResponse, { error: "Invalid JSON request." }, 400, origin) }; }
}
async function currentPlan(db, userId) {
  const now = Math.floor(Date.now() / 1000);
  const row = await db.prepare(
    "SELECT plan_id FROM premium_entitlements WHERE user_id = ? AND status = 'active' AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY starts_at DESC LIMIT 1"
  ).bind(userId, now, now).first();
  return row?.plan_id && PLAN_CATALOG[row.plan_id] ? row.plan_id : null;
}
export async function claimBusinessOutput(db, userId, planId, feature, key, now, jsonResponse, origin) {
  const id = crypto.randomUUID();
  const inserted = await db.prepare(
    "INSERT OR IGNORE INTO premium_outputs (id,user_id,request_key,feature_key,plan_id,status,payload_json,created_at) VALUES (?,?,?,?,?,'processing','{}',?)"
  ).bind(id, userId, key, feature, planId, now).run();
  if (Number(inserted?.meta?.changes || 0)) return { id };
  const old = await db.prepare("SELECT status,payload_json,feature_key,plan_id FROM premium_outputs WHERE user_id=? AND request_key=? LIMIT 1")
    .bind(userId, key).first();
  if (old && (old.feature_key !== feature || old.plan_id !== planId)) {
    return { response: json(jsonResponse, { error: "This request_key was already used for a different Premium operation. Generate a new request key." }, 409, origin) };
  }
  if (old?.status === "completed") {
    try { return { response: json(jsonResponse, JSON.parse(old.payload_json), 200, origin) }; } catch {}
  }
  if (old?.status === "denied") {
    try { return { response: json(jsonResponse, JSON.parse(old.payload_json), 429, origin) }; } catch {}
  }
  return { response: json(jsonResponse, { error: "This request is already processing. Please retry shortly." }, 409, origin) };
}
export async function saveOutput(db, id, userId, payload, status = "completed") {
  await db.prepare("UPDATE premium_outputs SET status=?,payload_json=? WHERE id=? AND user_id=?")
    .bind(status, JSON.stringify(payload), id, userId).run();
}
async function metered(db, userId, planId, feature, outputId, outputOwnerId, now, jsonResponse, origin) {
  const quota = await consumePremiumQuota(db, userId, planId, feature, 1, now);
  if (quota.allowed) return { quota };
  const status = quota.reason === "quota_exceeded" ? 429 : 403;
  const result = { error: quota.reason === "quota_exceeded"
    ? "Your allowance for this feature has been used for the current quota period."
    : "An active matching Premium plan is required.", quota };
  await saveOutput(db, outputId, outputOwnerId, result, "denied");
  return { response: json(jsonResponse, result, status, origin) };
}

export function calculateCostEstimate(input) {
  const rows = Array.isArray(input?.items) ? input.items : [];
  const tax = Number(input?.tax_percent ?? 0);
  if (!rows.length || rows.length > 200 || !Number.isFinite(tax) || tax < 0 || tax > 100) {
    return { error: "Provide 1–200 estimate items and a tax percentage from 0 to 100." };
  }
  let subtotal = 0;
  const items = [];
  for (const row of rows) {
    const description = typeof row?.description === "string" ? row.description.trim().slice(0, 180) : "";
    const quantity = Number(row?.quantity);
    const unit = typeof row?.unit === "string" ? row.unit : "";
    const rate = Number(row?.rate);
    if (!description || !Number.isFinite(quantity) || quantity <= 0 || quantity > 1e9 ||
        !UNITS.has(unit) || !Number.isFinite(rate) || rate < 0 || rate > 1e9) {
      return { error: "Each item needs a description, positive quantity, supported unit and non-negative rate." };
    }
    const amount = Math.round(quantity * rate * 100) / 100;
    if (!Number.isFinite(amount) || amount > 1e15) return { error: "An estimate line exceeds the supported amount." };
    subtotal += amount;
    if (!Number.isFinite(subtotal) || subtotal > 1e15) return { error: "The estimate subtotal exceeds the supported amount." };
    items.push({ description, quantity, unit, rate, amount });
  }
  subtotal = Math.round(subtotal * 100) / 100;
  const taxAmount = Math.round(subtotal * tax) / 100;
  if (!Number.isFinite(taxAmount) || taxAmount > 1e15 || subtotal + taxAmount > 1e15) return { error: "The estimate total exceeds the supported amount." };
  return {
    items, currency: typeof input?.currency === "string" && /^[A-Z]{3}$/.test(input.currency) ? input.currency : "INR",
    tax_percent: tax, subtotal, tax_amount: taxAmount,
    grand_total: Math.round((subtotal + taxAmount) * 100) / 100,
    method: "user_supplied_quantities_and_rates",
    limitation: "Estimate uses rates and quantities supplied by the user. It does not fetch live market rates, validate local schedules of rates, include unlisted overheads or certify a tender price."
  };
}

export function buildProjectReport(input) {
  const project = typeof input?.project_name === "string" ? input.project_name.trim().slice(0, 120) : "";
  const client = typeof input?.client_name === "string" ? input.client_name.trim().slice(0, 120) : "";
  const location = typeof input?.location === "string" ? input.location.trim().slice(0, 160) : "";
  const type = typeof input?.project_type === "string" ? input.project_type.trim().slice(0, 100) : "";
  const objective = typeof input?.objective === "string" ? input.objective.trim().slice(0, 2000) : "";
  const scope = Array.isArray(input?.scope) ? input.scope.filter(x => typeof x === "string").slice(0, 30).map(x => x.trim().slice(0, 240)).filter(Boolean) : [];
  const facts = input?.project_facts && typeof input.project_facts === "object" && !Array.isArray(input.project_facts) ? input.project_facts : {};
  if (!project || !client || !location || !type || !objective || !scope.length) {
    return { error: "Project name, client, location, project type, objective and at least one scope item are required." };
  }
  const cleanFacts = {};
  for (const [key, value] of Object.entries(facts).slice(0, 30)) {
    const safeKey = key.replace(/[^A-Za-z0-9 _-]/g, "").slice(0, 60);
    if (safeKey) cleanFacts[safeKey] = String(value).slice(0, 500);
  }
  return {
    title: project + " — Project Report",
    generated_at: new Date().toISOString(),
    sections: [
      { heading: "1. Project Overview", content: { project_name: project, client, location, project_type: type } },
      { heading: "2. Project Objective", content: objective },
      { heading: "3. Scope of Work", content: scope },
      { heading: "4. Project Information Supplied", content: cleanFacts },
      { heading: "5. Methodology and Execution", content: "To be completed using the approved drawings, specifications, applicable codes, site conditions and project-specific method statements." },
      { heading: "6. Quality, Safety and Compliance", content: "Insert project ITP, inspection records, risk assessment, safety plan and applicable statutory/code requirements before issue." },
      { heading: "7. Programme, Resources and Cost", content: "Attach an approved baseline programme, resource schedule and verified cost estimate. No duration or cost has been assumed by this report generator." },
      { heading: "8. Risks, Assumptions and Exclusions", content: "Record site, geotechnical, design, procurement, weather, statutory and interface risks. Confirm assumptions and exclusions with the project team." },
      { heading: "9. Conclusion and Approval", content: "This is a structured draft based only on information entered by the user. Complete missing sections and obtain responsible professional/client approval before formal issue." }
    ],
    limitations: "Drafting template only. It does not create engineering facts, perform design checks, certify compliance or replace project-specific professional review."
  };
}

async function projectRoutes(request, env, user, jsonResponse, origin, url) {
  const method = request.method;
  if (url.pathname === "/api/premium/projects" && method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT id,name,status,details_json,created_at,updated_at FROM premium_projects WHERE user_id=? ORDER BY updated_at DESC LIMIT 100"
    ).bind(user.id).all();
    return json(jsonResponse, { projects: (rows.results || []).map(p => ({ ...p, details: safeJson(p.details_json), details_json: undefined })) }, 200, origin);
  }
  if (url.pathname === "/api/premium/projects" && method === "POST") {
    const parsed = await bodyOf(request, jsonResponse, origin);
    if (parsed.response) return parsed.response;
    const name = typeof parsed.body?.name === "string" ? parsed.body.name.trim().slice(0, 140) : "";
    const details = parsed.body?.details && typeof parsed.body.details === "object" && !Array.isArray(parsed.body.details) ? parsed.body.details : {};
    const detailsJson = JSON.stringify(details);
    if (new TextEncoder().encode(detailsJson).byteLength > 20000) return json(jsonResponse, { error: "Project details must be 20 KB or smaller." }, 413, origin);
    if (!name) return json(jsonResponse, { error: "Project name is required." }, 400, origin);
    const quotaOwnerId = user.quota_owner_id || user.id;
  const planId = await currentPlan(env.DB, quotaOwnerId);
    if (!planId) return json(jsonResponse, { error: "An active Premium plan is required." }, 403, origin);
    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    const limit = PLAN_CATALOG[planId].quotas.active_projects;
    const inserted = await env.DB.prepare(
      "INSERT INTO premium_projects (id,user_id,name,status,details_json,created_at,updated_at) SELECT ?,?,?,'active',?,?,? WHERE (SELECT COUNT(*) FROM premium_projects WHERE status='active' AND (user_id=? OR user_id IN (SELECT member_user_id FROM team_members WHERE owner_user_id=? AND status='active'))) < ? RETURNING id,name,status,details_json,created_at,updated_at"
    ).bind(id, user.id, name, detailsJson, now, now, quotaOwnerId, quotaOwnerId, limit).first();
    if (!inserted) return json(jsonResponse, { error: "Your active-project limit has been reached. Archive a project or upgrade your plan.", limit }, 429, origin);
    return json(jsonResponse, { project: { ...inserted, details } }, 201, origin);
  }
  const match = url.pathname.match(/^\/api\/premium\/projects\/([0-9a-f-]{36})$/i);
  if (match && method === "PATCH") {
    const parsed = await bodyOf(request, jsonResponse, origin);
    if (parsed.response) return parsed.response;
    const fields = [];
    const values = [];
    if (Object.prototype.hasOwnProperty.call(parsed.body || {}, "name")) {
      if (typeof parsed.body.name !== "string" || !parsed.body.name.trim() || parsed.body.name.trim().length > 140) {
        return json(jsonResponse, { error: "Project name must contain 1–140 characters." }, 400, origin);
      }
      fields.push("name=?"); values.push(parsed.body.name.trim());
    }
    if (Object.prototype.hasOwnProperty.call(parsed.body || {}, "status")) {
      if (!["active", "archived", "completed"].includes(parsed.body.status)) {
        return json(jsonResponse, { error: "Project status is invalid." }, 400, origin);
      }
      fields.push("status=?"); values.push(parsed.body.status);
    }
    if (Object.prototype.hasOwnProperty.call(parsed.body || {}, "details")) {
      if (!parsed.body.details || typeof parsed.body.details !== "object" || Array.isArray(parsed.body.details)) {
        return json(jsonResponse, { error: "Project details must be a JSON object." }, 400, origin);
      }
      let detailsJson;
      try { detailsJson = JSON.stringify(parsed.body.details); }
      catch { return json(jsonResponse, { error: "Project details must be valid JSON data." }, 400, origin); }
      if (new TextEncoder().encode(detailsJson).byteLength > 20000) return json(jsonResponse, { error: "Project details must be 20 KB or smaller." }, 413, origin);
      fields.push("details_json=?"); values.push(detailsJson);
    }
    if (!fields.length) return json(jsonResponse, { error: "Provide a valid name, status or details update." }, 400, origin);
    fields.push("updated_at=?"); values.push(Math.floor(Date.now() / 1000), match[1], user.id);
    const existing = await env.DB.prepare("SELECT status FROM premium_projects WHERE id=? AND user_id=?")
      .bind(match[1], user.id).first();
    if (!existing) return json(jsonResponse, { error: "Project not found." }, 404, origin);
    const statusIndex = fields.findIndex(field => field.startsWith("status=?"));
    const requestedStatus = statusIndex >= 0 ? values[statusIndex] : existing.status;
    const reactivating = requestedStatus === "active" && existing.status !== "active";
    let updateSql = `UPDATE premium_projects SET ${fields.join(",")} WHERE id=? AND user_id=?`;
    const updateValues = [...values];
    if (reactivating) {
      const quotaOwnerId = user.quota_owner_id || user.id;
  const planId = await currentPlan(env.DB, quotaOwnerId);
      const limit = PLAN_CATALOG[planId]?.quotas.active_projects || 0;
      updateSql += " AND (SELECT COUNT(*) FROM premium_projects WHERE status='active' AND (user_id=? OR user_id IN (SELECT member_user_id FROM team_members WHERE owner_user_id=? AND status='active'))) < ?";
      updateValues.push(quotaOwnerId, quotaOwnerId, limit);
    }
    const updated = await env.DB.prepare(
      updateSql + " RETURNING id,name,status,details_json,created_at,updated_at"
    ).bind(...updateValues).first();
    if (!updated && reactivating) {
      return json(jsonResponse, { error: "This change would exceed your active-project limit. Archive another project first." }, 429, origin);
    }
    if (!updated) return json(jsonResponse, { error: "Project not found." }, 404, origin);
    return json(jsonResponse, { project: { ...updated, details: safeJson(updated.details_json), details_json: undefined } }, 200, origin);
  }
  if (match && method === "DELETE") {
    const now = Math.floor(Date.now() / 1000);
    const result = await env.DB.prepare(
      "UPDATE premium_projects SET status='archived',updated_at=? WHERE id=? AND user_id=? RETURNING id,status"
    ).bind(now, match[1], user.id).first();
    if (!result) return json(jsonResponse, { error: "Project not found." }, 404, origin);
    return json(jsonResponse, { archived: true, project: result }, 200, origin);
  }
  if (url.pathname === "/api/premium/projects" || /^\/api\/premium\/projects\/[0-9a-f-]{36}$/i.test(url.pathname)) return json(jsonResponse, { error: "Method not allowed." }, 405, origin);
  return null;
}
function safeJson(value) { try { return JSON.parse(value || "{}"); } catch { return {}; } }

export async function handlePremiumBusinessRequest(request, env, user, helpers) {
  const { jsonResponse, origin } = helpers;
  const url = new URL(request.url);
  if (user.team_role === "member" && url.pathname.startsWith("/api/premium/projects")) return json(jsonResponse, { error: "Team project sharing is not enabled yet. Project data remains private to its owner." }, 403, origin);
  const projectResponse = await projectRoutes(request, env, user, jsonResponse, origin, url);
  if (projectResponse) return projectResponse;
  const reportRoute = url.pathname === "/api/premium/reports/generate";
  const estimateRoute = url.pathname === "/api/premium/cost-estimates/calculate";
  if (!reportRoute && !estimateRoute) return null;
  if (request.method !== "POST") return json(jsonResponse, { error: "Method not allowed." }, 405, origin);
  const parsed = await bodyOf(request, jsonResponse, origin);
  if (parsed.response) return parsed.response;
  const input = parsed.body;
  if (!KEY_RE.test(input?.request_key || "")) return json(jsonResponse, { error: "A valid request_key (16–80 letters, numbers, _ or -) is required." }, 400, origin);
  const calculated = reportRoute ? buildProjectReport(input) : calculateCostEstimate(input);
  if (calculated.error) return json(jsonResponse, { error: calculated.error }, 400, origin);
  const quotaOwnerId = user.quota_owner_id || user.id;
  const planId = await currentPlan(env.DB, quotaOwnerId);
  if (!planId) return json(jsonResponse, { error: "Your active Premium plan could not be identified." }, 409, origin);
  const feature = reportRoute ? "report_generations" : "cost_estimates";
  const now = Math.floor(Date.now() / 1000);
  const output = await claimBusinessOutput(env.DB, user.id, planId, feature, input.request_key, now, jsonResponse, origin);
  if (output.response) return output.response;
  const reservation = await metered(env.DB, quotaOwnerId, planId, feature, output.id, user.id, now, jsonResponse, origin);
  if (reservation.response) return reservation.response;
  const result = { output_id: output.id, feature, plan: planId, ...calculated, quota: reservation.quota };
  await saveOutput(env.DB, output.id, user.id, result);
  return json(jsonResponse, result, 200, origin);
}
