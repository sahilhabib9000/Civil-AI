import { calculateIS10262Mix } from "./is10262.js";
import { selectIS456DurabilityLimits } from "./is456-durability.js";
import { deriveWaterBinderRatioFromTrials } from "./mix-design-material-trials.js";
/**
 * Limited-scope, server-side Premium engineering tools.
 * These endpoints are quota-metered and deliberately disclose their scope.
 * They do not claim code certification or replace a qualified engineer.
 */

const UNIT_SET = new Set(["m", "m²", "m³", "kg", "tonne", "Nos", "LS"]);

function response(jsonResponse, payload, status, origin) {
  return jsonResponse(payload, status, origin);
}

async function parseBody(request, jsonResponse, origin) {
  const type = request.headers.get("Content-Type") || "";
  if (!type.toLowerCase().includes("application/json")) {
    return { error: response(jsonResponse, { error: "Content-Type must be application/json." }, 415, origin) };
  }
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 64000) {
    return { error: response(jsonResponse, { error: "Request is too large." }, 413, origin) };
  }
  try { return { body: JSON.parse(raw) }; }
  catch { return { error: response(jsonResponse, { error: "Invalid JSON request." }, 400, origin) }; }
}

function validRequestKey(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{16,80}$/.test(value);
}

export async function claimOutput(db, userId, planId, feature, requestKey, now, jsonResponse, origin) {
  const outputId = crypto.randomUUID();
  const claim = await db.prepare(
    "INSERT OR IGNORE INTO premium_outputs (id, user_id, request_key, feature_key, plan_id, status, payload_json, created_at) VALUES (?, ?, ?, ?, ?, 'processing', '{}', ?)"
  ).bind(outputId, userId, requestKey, feature, planId, now).run();
  if (Number(claim?.meta?.changes || 0)) return { outputId };
  const existing = await db.prepare(
    "SELECT status, payload_json, feature_key, plan_id FROM premium_outputs WHERE user_id = ? AND request_key = ? LIMIT 1"
  ).bind(userId, requestKey).first();
  if (existing && (existing.feature_key !== feature || existing.plan_id !== planId)) {
    return { response: response(jsonResponse, { error: "This request key was already used for a different Premium operation or plan. Generate a new request key." }, 409, origin) };
  }
  if (existing?.status === "completed") {
    try { return { response: response(jsonResponse, JSON.parse(existing.payload_json), 200, origin) }; } catch {}
  }
  if (existing?.status === "denied") {
    let payload = { error: "This request was previously denied. Submit a new request after resolving the quota issue." };
    try { payload = JSON.parse(existing.payload_json); } catch {}
    return { response: response(jsonResponse, payload, 429, origin) };
  }
  return { response: response(jsonResponse, { error: "This request is already being processed. Please wait before retrying." }, 409, origin) };
}

export async function finishOutput(db, outputId, userId, payload) {
  await db.prepare("UPDATE premium_outputs SET status = 'completed', payload_json = ? WHERE id = ? AND user_id = ?")
    .bind(JSON.stringify(payload), outputId, userId).run();
}

export async function denyOutput(db, outputId, userId, payload) {
  await db.prepare("UPDATE premium_outputs SET status = 'denied', payload_json = ? WHERE id = ? AND user_id = ?")
    .bind(JSON.stringify(payload), outputId, userId).run();
}

async function activePlan(db, userId) {
  const now = Math.floor(Date.now() / 1000);
  const row = await db.prepare(
    "SELECT plan_id FROM premium_entitlements WHERE user_id = ? AND status = 'active' AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY starts_at DESC LIMIT 1"
  ).bind(userId, now, now).first();
  return row?.plan_id || null;
}

async function reserveQuota(db, userId, planId, feature, amount, now, outputId, outputOwnerId, jsonResponse, origin, consumePremiumQuota) {
  const quota = await consumePremiumQuota(db, userId, planId, feature, amount, now);
  if (quota.allowed) return { quota };
  const status = quota.reason === "quota_exceeded" ? 429 : 403;
  const payload = {
    error: quota.reason === "quota_exceeded"
      ? "Your monthly allowance for this Premium tool has been used. Upgrade your plan or wait for the next billing month."
      : "An active matching Premium plan is required.",
    quota
  };
  await denyOutput(db, outputId, outputOwnerId, payload);
  return { response: response(jsonResponse, payload, status, origin) };
}

export function calculateTakeoff(body) {
  const pages = Array.isArray(body?.pages) ? body.pages : [];
  if (!pages.length || pages.length > 30 || Number(body?.page_count) !== pages.length) {
    return { error: "Provide 1–30 measurement pages and make page_count match the pages array." };
  }
  const normalizedPages = [];
  const totals = new Map();
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const pageNumber = Number(page?.page_number);
    const items = Array.isArray(page?.items) ? page.items : [];
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 10000 || !items.length || items.length > 100) {
      return { error: "Each page needs a valid page_number and 1–100 measured items." };
    }
    const normalizedItems = [];
    for (const item of items) {
      const description = typeof item?.description === "string" ? item.description.trim().slice(0, 160) : "";
      const quantity = Number(item?.quantity);
      const unit = typeof item?.unit === "string" ? item.unit : "";
      if (!description || !Number.isFinite(quantity) || quantity <= 0 || quantity > 1e9 || !UNIT_SET.has(unit)) {
        return { error: "Each takeoff item needs a description, positive quantity and supported unit." };
      }
      normalizedItems.push({ description, quantity, unit });
      const key = pageNumber + "|" + description.toLowerCase() + "|" + unit;
      const current = totals.get(key) || { page_number: pageNumber, description, unit, quantity: 0 };
      current.quantity += quantity;
      totals.set(key, current);
    }
    normalizedPages.push({ page_number: pageNumber, items: normalizedItems });
  }
  return {
    page_count: pages.length,
    pages: normalizedPages,
    totals: [...totals.values()].map(row => ({ ...row, quantity: Number(row.quantity.toFixed(4)) })),
    method: "aggregation_of_user_supplied_measurements",
    limitation: "This endpoint totals user-verified measurements by page, description and unit. It does not open, OCR, interpret or scale drawing/PDF files."
  };
}

export function calculatePreliminaryMix(body) {
  const volume = Number(body?.batch_volume_m3);
  const water = Number(body?.water_content_l_per_m3);
  const wc = Number(body?.water_cement_ratio);
  const cementSG = Number(body?.cement_specific_gravity);
  const fineSG = Number(body?.fine_aggregate_specific_gravity);
  const coarseSG = Number(body?.coarse_aggregate_specific_gravity);
  const fineFraction = Number(body?.fine_aggregate_volume_fraction);
  const air = Number(body?.air_content_percent ?? 2);
  const grade = typeof body?.grade === "string" ? body.grade.trim().slice(0, 30) : "";
  const coarseFraction = 1 - fineFraction;
  if (!grade || !Number.isFinite(volume) || volume < 0.01 || volume > 1000 ||
      !Number.isFinite(water) || water < 120 || water > 240 ||
      !Number.isFinite(wc) || wc < 0.3 || wc > 0.7 ||
      ![cementSG, fineSG, coarseSG].every(v => Number.isFinite(v) && v >= 2.4 && v <= 3.2) ||
      !Number.isFinite(fineFraction) || fineFraction <= 0 || fineFraction >= 1 ||
      !Number.isFinite(air) || air < 0 || air > 5) {
    return { error: "Enter valid batch volume, water content, water-cement ratio, specific gravities, fine aggregate fraction and air content." };
  }
  const cementKgPerM3 = water / wc;
  const cementVolume = cementKgPerM3 / (cementSG * 1000);
  const waterVolume = water / 1000;
  const airVolume = air / 100;
  const aggregateVolume = 1 - cementVolume - waterVolume - airVolume;
  if (aggregateVolume <= 0.1) return { error: "Inputs leave an unrealistic aggregate volume. Review water, ratio, air and specific gravities." };
  const fineMassPerM3 = aggregateVolume * fineFraction * fineSG * 1000;
  const coarseMassPerM3 = aggregateVolume * coarseFraction * coarseSG * 1000;
  const result = {
    grade_label: grade,
    batch_volume_m3: volume,
    per_m3: {
      water_l: water,
      cement_kg: cementKgPerM3,
      cement_50kg_bags: cementKgPerM3 / 50,
      fine_aggregate_kg: fineMassPerM3,
      coarse_aggregate_kg: coarseMassPerM3
    },
    batch: {
      water_l: water * volume,
      cement_kg: cementKgPerM3 * volume,
      cement_50kg_bags: cementKgPerM3 * volume / 50,
      fine_aggregate_kg: fineMassPerM3 * volume,
      coarse_aggregate_kg: coarseMassPerM3 * volume
    },
    inputs: { water_cement_ratio: wc, cement_specific_gravity: cementSG, fine_aggregate_specific_gravity: fineSG, coarse_aggregate_specific_gravity: coarseSG, fine_aggregate_volume_fraction: fineFraction, coarse_aggregate_volume_fraction: coarseFraction, air_content_percent: air },
    method: "user_input_absolute_volume_estimate",
    limitation: "Preliminary calculation only. This does not select IS 10262 mix-design inputs, verify target mean strength, exposure/durability, aggregate grading, moisture corrections, trial mixes or laboratory performance. It is not an approved concrete mix design."
  };
  for (const group of [result.per_m3, result.batch]) {
    for (const key of Object.keys(group)) group[key] = Number(group[key].toFixed(3));
  }
  return result;
}

export function analyzeSimplySupportedBeam(body) {
  const span = Number(body?.span_m);
  const udl = Number(body?.udl_kn_per_m ?? 0);
  const loads = Array.isArray(body?.point_loads) ? body.point_loads : [];
  if (!Number.isFinite(span) || span <= 0 || span > 100 ||
      !Number.isFinite(udl) || udl < 0 || udl > 10000 || loads.length > 20) {
    return { error: "Enter a span up to 100 m, UDL from 0–10,000 kN/m and no more than 20 point loads." };
  }
  const points = [];
  for (const item of loads) {
    const position = Number(item?.position_m);
    const load = Number(item?.load_kn);
    if (!Number.isFinite(position) || position < 0 || position > span || !Number.isFinite(load) || load < 0 || load > 1e6) {
      return { error: "Each point load must be downward, non-negative and located within the beam span." };
    }
    points.push({ position, load });
  }
  const totalUdl = udl * span;
  const totalPoint = points.reduce((sum, p) => sum + p.load, 0);
  const momentAboutA = udl * span * (span / 2) + points.reduce((sum, p) => sum + p.load * p.position, 0);
  const rb = momentAboutA / span;
  const ra = totalUdl + totalPoint - rb;
  const momentAt = x => ra * x - udl * x * x / 2 -
    points.reduce((sum, p) => sum + (x > p.position ? p.load * (x - p.position) : 0), 0);
  let maxMoment = -Infinity, maxMomentX = 0, maxShear = 0;
  const steps = 2000;
  for (let i = 0; i <= steps; i++) {
    const x = span * i / steps;
    const shear = ra - udl * x - points.reduce((sum, p) => sum + (x >= p.position ? p.load : 0), 0);
    const moment = momentAt(x);
    if (moment > maxMoment) { maxMoment = moment; maxMomentX = x; }
    maxShear = Math.max(maxShear, Math.abs(shear));
  }
  return {
    model: "simply_supported_prismatic_beam",
    units: "kN, m",
    span_m: span,
    reactions_kn: { left: Number(ra.toFixed(3)), right: Number(rb.toFixed(3)) },
    maximum_absolute_shear_kn: Number(maxShear.toFixed(3)),
    estimated_maximum_positive_bending_moment_kn_m: Number(Math.max(0, maxMoment).toFixed(3)),
    estimated_maximum_moment_location_m: Number(maxMomentX.toFixed(3)),
    applied_loads: { full_span_udl_kn_per_m: udl, point_loads: points },
    limitations: "Linear statics for a simply supported beam only. No frame, slab, column, lateral, stability, deflection, reinforcement, code checks, load combinations, seismic/wind analysis or design certification. Verify model, units, supports and load cases with a qualified structural engineer."
  };
}

export async function handlePremiumToolRequest(request, env, user, helpers) {
  const { jsonResponse, origin, consumePremiumQuota } = helpers;
  const url = new URL(request.url);
  const routes = {
    "/api/premium/takeoff/calculate": { feature: "takeoff_pages", label: "takeoff" },
    "/api/premium/mix-design/calculate": { feature: "mix_designs", label: "mix-design" },
    "/api/premium/structural/beam-analysis": { feature: "structural_runs", label: "structural" }
  };
  const route = routes[url.pathname];
  if (!route) return null;
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405, origin);
  const parsed = await parseBody(request, jsonResponse, origin);
  if (parsed.error) return parsed.error;
  const body = parsed.body;
  if (!validRequestKey(body?.request_key)) {
    return jsonResponse({ error: "A valid request_key (16–80 letters, numbers, _ or -) is required." }, 400, origin);
  }
  let calculated;
  if (route.label === "takeoff") calculated = calculateTakeoff(body);
  else if (route.label === "mix-design") {
    const selected = selectIS456DurabilityLimits({
      exposure_class: body.exposure_class,
      structural_type: body.structural_type,
      nominal_max_aggregate_mm: body.nominal_max_aggregate_mm
    });
    if (selected.error) return jsonResponse({ error: selected.error }, 400, origin);
    const hasSCM = Number(body.fly_ash_replacement_percent || 0) +
      Number(body.ggbS_replacement_percent || 0) +
      Number(body.silica_fume_replacement_percent || 0) > 0;
    const durability = { ...(body.durability || {}) };
    const gradeNumber = Number(String(body.grade || "").replace(/^M/i, ""));
    const minimumGrade = selected.minimum_grade ? Number(selected.minimum_grade.slice(1)) : null;
    if (minimumGrade !== null && gradeNumber < minimumGrade) {
      return jsonResponse({ error: "Selected IS 456 exposure class requires at least " + selected.minimum_grade + " for this concrete type." }, 400, origin);
    }
    if (!hasSCM) {
      durability.max_water_binder_ratio = Math.min(Number(durability.max_water_binder_ratio), selected.maximum_free_water_cement_ratio);
      durability.min_binder_kg_m3 = Math.max(Number(durability.min_binder_kg_m3), selected.minimum_cement_content_kg_m3);
    }
    calculated = calculateIS10262Mix({ ...body, durability });
    if (!calculated.error) {
      calculated.is456_selected_durability = selected;
      calculated.is456_application_note = hasSCM
        ? "IS 456 exposure limits are displayed, but Table 5 free water/cement and minimum cement content have not been converted into SCM water/binder limits. Manually supplied project-specific binder limits remain active."
        : "For cement-only mixes, selected IS 456 maximum free water/cement ratio and minimum cement content were applied as calculation limits.";
      if (Array.isArray(body.material_trial_records) && body.material_trial_records.length) {
        calculated.material_trial_ratio_assessment = deriveWaterBinderRatioFromTrials({
          target_mean_strength_mpa: calculated.target_mean_strength_mpa,
          trials: body.material_trial_records
        });
      }
    }
  } else calculated = analyzeSimplySupportedBeam(body);
  if (calculated.error) return jsonResponse({ error: calculated.error }, 400, origin);
  const quotaOwnerId = user.quota_owner_id || user.id;
  const planId = await activePlan(env.DB, quotaOwnerId);
  if (!planId) return jsonResponse({ error: "Your active Premium plan could not be identified." }, 409, origin);
  const now = Math.floor(Date.now() / 1000);
  const claim = await claimOutput(env.DB, user.id, planId, route.feature, body.request_key, now, jsonResponse, origin);
  if (claim.response) return claim.response;
  const amount = route.feature === "takeoff_pages" ? calculated.page_count : 1;
  const reservation = await reserveQuota(env.DB, quotaOwnerId, planId, route.feature, amount, now, claim.outputId, user.id, jsonResponse, origin, consumePremiumQuota);
  if (reservation.response) return reservation.response;
  const result = {
    output_id: claim.outputId,
    feature: route.feature,
    plan: planId,
    ...calculated,
    quota: reservation.quota
  };
  await finishOutput(env.DB, claim.outputId, user.id, result);
  return jsonResponse(result, 200, origin);
}
