import test from "node:test";
import assert from "node:assert/strict";
import { handlePremiumBusinessRequest } from "../worker/premium-business.js";

function mockDb({ plan = "individual", limit = 1 } = {}) {
  const projects = new Map();
  const db = {
    prepare(sql) {
      let args = [];
      const statement = {
        bind(...values) { args = values; return statement; },
        async first() {
          if (sql.includes("SELECT plan_id FROM premium_entitlements")) return { plan_id: plan };
          if (sql.includes("INSERT INTO premium_projects")) {
            const [id, userId, name, details, createdAt, updatedAt, countOwner, teamOwner, cap] = args;
            const active = [...projects.values()].filter(p =>
              (p.user_id === countOwner || p.user_id === teamOwner) && p.status === "active"
            ).length;
            if (active >= cap) return null;
            const row = { id, user_id: userId, name, status: "active", details_json: details, created_at: createdAt, updated_at: updatedAt };
            projects.set(id, row);
            return { ...row };
          }
          if (sql.startsWith("SELECT status FROM premium_projects")) {
            const row = projects.get(args[0]);
            return row?.user_id === args[1] ? { status: row.status } : null;
          }
          if (sql.startsWith("UPDATE premium_projects SET") && sql.includes("RETURNING id,name,status")) {
            const [setClause] = [sql.slice("UPDATE premium_projects SET ".length, sql.indexOf(" WHERE"))];
            const id = args[args.length - 2], userId = args[args.length - 1];
            const row = projects.get(id);
            if (!row || row.user_id !== userId) return null;
            const next = { ...row };
            let i = 0;
            for (const field of setClause.split(",")) {
              const key = field.trim().split("=")[0];
              const value = args[i++];
              if (key === "name") next.name = value;
              if (key === "status") next.status = value;
              if (key === "details_json") next.details_json = value;
              if (key === "updated_at") next.updated_at = value;
            }
            if (sql.includes("COUNT(*)")) {
              const cap = args[args.length - 1], countUser = args[args.length - 2];
              const active = [...projects.values()].filter(p => p.user_id === countUser && p.status === "active" && p.id !== id).length;
              if (active >= cap) return null;
            }
            projects.set(id, next);
            return { ...next };
          }
          if (sql.startsWith("UPDATE premium_projects SET status='archived'")) {
            const [now, id, userId] = args;
            const row = projects.get(id);
            if (!row || row.user_id !== userId) return null;
            row.status = "archived"; row.updated_at = now;
            return { id, status: row.status };
          }
          return null;
        },
        async all() {
          if (sql.startsWith("SELECT id,name,status,details_json")) {
            const userId = args[0];
            return { results: [...projects.values()].filter(p => p.user_id === userId).map(p => ({ ...p })) };
          }
          return { results: [] };
        },
        async run() { return { meta: { changes: 1 } }; }
      };
      return statement;
    }
  };
  return { DB: db, projects };
}

function invoke(env, method, path, userId, body) {
  const request = new Request("https://backend.example" + path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return handlePremiumBusinessRequest(request, env, { id: userId }, {
    jsonResponse: (payload, status) => new Response(JSON.stringify(payload), { status }),
    origin: ""
  });
}

test("Project Management authenticated API supports create, list, update and archive", async () => {
  const env = mockDb();
  const created = await invoke(env, "POST", "/api/premium/projects", "user-a", {
    name: "CRUD test project", details: { location: "India" }
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  const id = createdBody.project.id;
  assert.equal(createdBody.project.status, "active");

  const listed = await invoke(env, "GET", "/api/premium/projects", "user-a");
  assert.equal(listed.status, 200);
  assert.equal((await listed.json()).projects.length, 1);

  const updated = await invoke(env, "PATCH", "/api/premium/projects/" + id, "user-a", {
    name: "Updated CRUD project", status: "completed", details: { stage: "design" }
  });
  assert.equal(updated.status, 200);
  const updatedBody = await updated.json();
  assert.equal(updatedBody.project.name, "Updated CRUD project");
  assert.equal(updatedBody.project.status, "completed");
  assert.deepEqual(updatedBody.project.details, { stage: "design" });

  const archived = await invoke(env, "DELETE", "/api/premium/projects/" + id, "user-a");
  assert.equal(archived.status, 200);
  assert.equal((await archived.json()).project.status, "archived");
  const finalList = await invoke(env, "GET", "/api/premium/projects", "user-a");
  assert.equal((await finalList.json()).projects[0].status, "archived");
});

test("Project Management enforces plan active-project limit and user ownership", async () => {
  const env = mockDb({ plan: "individual", limit: 1 });
  const first = await invoke(env, "POST", "/api/premium/projects", "user-a", { name: "First" });
  assert.equal(first.status, 201);
  const blocked = await invoke(env, "POST", "/api/premium/projects", "user-a", { name: "Second" });
  assert.equal(blocked.status, 429);

  const foreignList = await invoke(env, "GET", "/api/premium/projects", "user-b");
  assert.equal((await foreignList.json()).projects.length, 0);
  const foreignUpdate = await invoke(env, "PATCH", "/api/premium/projects/" + (await first.json()).project.id, "user-b", { name: "Hijack" });
  assert.equal(foreignUpdate.status, 404);
});

test("Project Management rejects invalid create and update requests", async () => {
  const env = mockDb();
  const missingName = await invoke(env, "POST", "/api/premium/projects", "user-a", { name: " " });
  assert.equal(missingName.status, 400);
  const invalidBody = await invoke(env, "PATCH", "/api/premium/projects/00000000-0000-0000-0000-000000000000", "user-a", {});
  assert.equal(invalidBody.status, 400);
});

test("Project Management edits name and details without changing status", async () => {
  const env = mockDb();
  const created = await invoke(env, "POST", "/api/premium/projects", "user-a", {
    name: "Existing project", details: { notes: "Old note", client: "Client A" }
  });
  const id = (await created.json()).project.id;
  const edited = await invoke(env, "PATCH", "/api/premium/projects/" + id, "user-a", {
    name: "Renamed project", details: { notes: "Updated scope and site notes", client: "Client A" }
  });
  assert.equal(edited.status, 200);
  const project = (await edited.json()).project;
  assert.equal(project.name, "Renamed project");
  assert.equal(project.status, "active");
  assert.deepEqual(project.details, { notes: "Updated scope and site notes", client: "Client A" });
});

test("Project Management rejects invalid edit fields", async () => {
  const env = mockDb();
  const created = await invoke(env, "POST", "/api/premium/projects", "user-a", { name: "Valid project" });
  const id = (await created.json()).project.id;
  const invalidName = await invoke(env, "PATCH", "/api/premium/projects/" + id, "user-a", { name: "   " });
  assert.equal(invalidName.status, 400);
  const invalidDetails = await invoke(env, "PATCH", "/api/premium/projects/" + id, "user-a", { details: "not-an-object" });
  assert.equal(invalidDetails.status, 400);
  const invalidStatus = await invoke(env, "PATCH", "/api/premium/projects/" + id, "user-a", { status: "deleted" });
  assert.equal(invalidStatus.status, 400);
});


test("Project Management enforces the exact active-project cap for every subscription plan", async () => {
  const cases = [
    ["individual", 1],
    ["professional", 3],
    ["team", 10]
  ];
  for (const [plan, limit] of cases) {
    const env = mockDb({ plan, limit });
    for (let index = 0; index < limit; index++) {
      const allowed = await invoke(env, "POST", "/api/premium/projects", "owner-" + plan, {
        name: plan + " project " + (index + 1)
      });
      assert.equal(allowed.status, 201, plan + " should allow project " + (index + 1));
    }
    const blocked = await invoke(env, "POST", "/api/premium/projects", "owner-" + plan, {
      name: plan + " over-limit project"
    });
    assert.equal(blocked.status, 429, plan + " must block project beyond its cap");
    assert.equal((await blocked.json()).limit, limit);
  }
});
