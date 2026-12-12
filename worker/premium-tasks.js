/**
 * Premium project task scheduling API.
 * Tasks are owned by the authenticated user and scoped to their project.
 */
import { calculateCriticalPath } from "./premium-scheduling.js";
const STATUSES = new Set(["pending", "in_progress", "completed"]);
const UUID_RE = /^[0-9a-f-]{36}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function reply(jsonResponse, payload, status, origin) {
  return jsonResponse(payload, status, origin);
}
async function parseBody(request, jsonResponse, origin) {
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return { response: reply(jsonResponse, { error: "Content-Type must be application/json." }, 415, origin) };
  }
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 12000) {
    return { response: reply(jsonResponse, { error: "Task request is too large." }, 413, origin) };
  }
  try { return { body: JSON.parse(raw) }; }
  catch { return { response: reply(jsonResponse, { error: "Invalid JSON request." }, 400, origin) }; }
}
function validDate(value) {
  if (value === null || value === "") return true;
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function cleanTask(row) {
  return { id: row.id, project_id: row.project_id, title: row.title,
    description: row.description, start_date: row.start_date, due_date: row.due_date, status: row.status,
    duration_days: Number(row.duration_days || 1), dependencies: (() => { try { return JSON.parse(row.dependencies_json || "[]"); } catch { return []; } })(),
    created_at: row.created_at, updated_at: row.updated_at };
}
export async function handlePremiumTaskRequest(request, env, user, helpers) {
  const { jsonResponse, origin } = helpers;
  const url = new URL(request.url);
  if (user.team_role === "member" && (url.pathname.startsWith("/api/premium/projects/") || url.pathname.startsWith("/api/premium/tasks/"))) return reply(jsonResponse, { error: "Team project sharing is not enabled yet. Project data remains private to its owner." }, 403, origin);
  const scheduleMatch = url.pathname.match(/^\/api\/premium\/projects\/([0-9a-f-]{36})\/schedule$/i);
  if (scheduleMatch) {
    if (request.method !== "GET") return reply(jsonResponse, { error: "Method not allowed." }, 405, origin);
    const projectId = scheduleMatch[1];
    const project = await env.DB.prepare("SELECT id FROM premium_projects WHERE id=? AND user_id=?").bind(projectId,user.id).first();
    if (!project) return reply(jsonResponse, { error: "Project not found." }, 404, origin);
    const rows = await env.DB.prepare("SELECT id,title,duration_days,dependencies_json FROM premium_project_tasks WHERE project_id=? AND user_id=? ORDER BY created_at LIMIT 200").bind(projectId,user.id).all();
    const tasks = (rows.results || []).map(row => ({ id: row.id, title: row.title, duration_days: Number(row.duration_days || 1), dependencies: (() => { try { return JSON.parse(row.dependencies_json || "[]"); } catch { return []; } })() }));
    const result = calculateCriticalPath({ tasks, project_start_date: url.searchParams.get("start_date") || undefined });
    return result.error ? reply(jsonResponse, { error: result.error }, 400, origin) : reply(jsonResponse, result, 200, origin);
  }
  const projectMatch = url.pathname.match(/^\/api\/premium\/projects\/([0-9a-f-]{36})\/tasks$/i);
  if (projectMatch) {
    const projectId = projectMatch[1];
    const project = await env.DB.prepare("SELECT id FROM premium_projects WHERE id=? AND user_id=?")
      .bind(projectId, user.id).first();
    if (!project) return reply(jsonResponse, { error: "Project not found." }, 404, origin);
    if (request.method === "GET") {
      const rows = await env.DB.prepare(
        "SELECT id,project_id,title,description,start_date,due_date,status,duration_days,dependencies_json,created_at,updated_at FROM premium_project_tasks WHERE project_id=? AND user_id=? ORDER BY CASE WHEN start_date IS NULL AND due_date IS NULL THEN 1 ELSE 0 END,COALESCE(start_date,due_date),created_at LIMIT 200"
      ).bind(projectId, user.id).all();
      return reply(jsonResponse, { tasks: (rows.results || []).map(cleanTask), limit: 200 }, 200, origin);
    }
    if (request.method === "POST") {
      const parsed = await parseBody(request, jsonResponse, origin);
      if (parsed.response) return parsed.response;
      const title = typeof parsed.body?.title === "string" ? parsed.body.title.trim() : "";
      const description = typeof parsed.body?.description === "string" ? parsed.body.description.trim() : "";
      const startDate = parsed.body?.start_date ?? null;
      const dueDate = parsed.body?.due_date ?? null;
      if (!title || title.length > 160 || description.length > 2000 || !validDate(startDate) || !validDate(dueDate) || (startDate && dueDate && startDate > dueDate)) {
        return reply(jsonResponse, { error: "Enter a task title (1–160 characters), description up to 2,000 characters and a valid due date." }, 400, origin);
      }
      const duration = parsed.body?.duration_days === undefined ? 1 : Number(parsed.body.duration_days);
      const dependencies = parsed.body?.dependencies === undefined ? [] : parsed.body.dependencies;
      if (!Number.isInteger(duration) || duration < 1 || duration > 3650 || !Array.isArray(dependencies) || dependencies.length > 200 || dependencies.some(x => typeof x !== "string" || !UUID_RE.test(x)) || new Set(dependencies).size !== dependencies.length) return reply(jsonResponse, { error: "Invalid duration or dependency list." }, 400, origin);
      const now = Math.floor(Date.now() / 1000);
      const id = crypto.randomUUID();
      const row = await env.DB.prepare(
        "INSERT INTO premium_project_tasks (id,project_id,user_id,title,description,start_date,due_date,status,duration_days,dependencies_json,created_at,updated_at) SELECT ?,?,?,?,?,?,?,'pending',?,?,?,? WHERE (SELECT COUNT(*) FROM premium_project_tasks WHERE project_id=? AND user_id=?) < 200 RETURNING id,project_id,title,description,start_date,due_date,status,duration_days,dependencies_json,created_at,updated_at"
      ).bind(id, projectId, user.id, title, description, startDate || null, dueDate || null, duration, JSON.stringify(dependencies), now, now, projectId, user.id).first();
      if (!row) return reply(jsonResponse, { error: "This project has reached its 200-task limit." }, 429, origin);
      return reply(jsonResponse, { task: cleanTask(row) }, 201, origin);
    }
    return reply(jsonResponse, { error: "Method not allowed." }, 405, origin);
  }
  const taskMatch = url.pathname.match(/^\/api\/premium\/tasks\/([0-9a-f-]{36})$/i);
  if (!taskMatch) return null;
  const taskId = taskMatch[1];
  const existing = await env.DB.prepare("SELECT id FROM premium_project_tasks WHERE id=? AND user_id=?")
    .bind(taskId, user.id).first();
  if (!existing) return reply(jsonResponse, { error: "Task not found." }, 404, origin);
  if (request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM premium_project_tasks WHERE id=? AND user_id=?")
      .bind(taskId, user.id).run();
    return reply(jsonResponse, { deleted: true }, 200, origin);
  }
  if (request.method !== "PATCH") return reply(jsonResponse, { error: "Method not allowed." }, 405, origin);
  const parsed = await parseBody(request, jsonResponse, origin);
  if (parsed.response) return parsed.response;
  const body = parsed.body || {};
  const fields = [], values = [];
  if (Object.hasOwn(body, "title")) {
    if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 160)
      return reply(jsonResponse, { error: "Task title must contain 1–160 characters." }, 400, origin);
    fields.push("title=?"); values.push(body.title.trim());
  }
  if (Object.hasOwn(body, "description")) {
    if (typeof body.description !== "string" || body.description.length > 2000)
      return reply(jsonResponse, { error: "Task description must be 2,000 characters or fewer." }, 400, origin);
    fields.push("description=?"); values.push(body.description.trim());
  }
  if (Object.hasOwn(body, "start_date")) {
    if (!validDate(body.start_date)) return reply(jsonResponse, { error: "Invalid start date." }, 400, origin);
    fields.push("start_date=?"); values.push(body.start_date || null);
  }
  if (Object.hasOwn(body, "due_date")) {
    if (!validDate(body.due_date)) return reply(jsonResponse, { error: "Due date must be a valid YYYY-MM-DD date or blank." }, 400, origin);
    fields.push("due_date=?"); values.push(body.due_date || null);
  }
  if (Object.hasOwn(body, "duration_days")) {
    const duration = Number(body.duration_days);
    if (!Number.isInteger(duration) || duration < 1 || duration > 3650) return reply(jsonResponse, { error: "Duration must be 1–3,650 days." }, 400, origin);
    fields.push("duration_days=?"); values.push(duration);
  }
  if (Object.hasOwn(body, "dependencies")) {
    if (!Array.isArray(body.dependencies) || body.dependencies.length > 200 || body.dependencies.some(x => typeof x !== "string" || !UUID_RE.test(x)) || new Set(body.dependencies).size !== body.dependencies.length) return reply(jsonResponse, { error: "Invalid dependency list." }, 400, origin);
    fields.push("dependencies_json=?"); values.push(JSON.stringify(body.dependencies));
  }
  if (Object.hasOwn(body, "status")) {
    if (!STATUSES.has(body.status)) return reply(jsonResponse, { error: "Task status must be pending, in_progress or completed." }, 400, origin);
    fields.push("status=?"); values.push(body.status);
  }
  if (!fields.length) return reply(jsonResponse, { error: "Provide at least one valid task field to update." }, 400, origin);
  fields.push("updated_at=?"); values.push(Math.floor(Date.now() / 1000), taskId, user.id);
  const dates = await env.DB.prepare("SELECT start_date,due_date FROM premium_project_tasks WHERE id=? AND user_id=?").bind(taskId,user.id).first();
  const sd = Object.hasOwn(body,"start_date") ? (body.start_date || null) : dates?.start_date;
  const dd = Object.hasOwn(body,"due_date") ? (body.due_date || null) : dates?.due_date;
  if (sd && dd && sd > dd) return reply(jsonResponse, { error: "Start date cannot be after due date." }, 400, origin);
  const row = await env.DB.prepare(
    "UPDATE premium_project_tasks SET " + fields.join(",") + " WHERE id=? AND user_id=? RETURNING id,project_id,title,description,start_date,due_date,status,duration_days,dependencies_json,created_at,updated_at"
  ).bind(...values).first();
  return row ? reply(jsonResponse, { task: cleanTask(row) }, 200, origin)
    : reply(jsonResponse, { error: "Task not found." }, 404, origin);
}
