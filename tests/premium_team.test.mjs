import test from "node:test";
import assert from "node:assert/strict";
import { handlePremiumTeamRequest, handleTeamInvitationAccept } from "../worker/premium-team.js";

const OWNER = "owner-0001";
const MEMBER = "member-0001";
const UUID = "11111111-1111-4111-8111-111111111111";
const now = Math.floor(Date.now() / 1000);

function mockEnv(plan = "team") {
  const invitations = new Map();
  const members = new Map();
  const shares = new Map();
  const state = { plan };
  const users = new Map([
    [OWNER, { id: OWNER, email: "owner@example.com", email_verified: 1 }],
    [MEMBER, { id: MEMBER, email: "engineer@example.com", email_verified: 1 }]
  ]);
  const DB = {
    prepare(sql) {
      const q = { sql, args: [], bind(...args) { this.args = args; return this; } };
      q.first = async () => {
        const a = q.args;
        if (sql.includes("SELECT plan_id FROM premium_entitlements")) return state.plan ? { plan_id: state.plan } : null;
        if (sql.includes("SELECT (SELECT COUNT(*) FROM team_members")) {
          return {
            members: [...members.values()].filter(x => x.owner_user_id === a[0] && x.status === "active").length,
            pending: [...invitations.values()].filter(x => x.owner_user_id === a[1] && x.status === "pending" && x.expires_at > a[2]).length
          };
        }
        if (sql.startsWith("SELECT id FROM users")) return [...users.values()].find(x => x.email === a[0]) || null;
        if (sql.startsWith("SELECT id FROM team_members WHERE owner_user_id")) return [...members.values()].find(x => x.owner_user_id === a[0] && x.member_user_id === a[1] && x.status === "active") || null;
        if (sql.startsWith("SELECT id,owner_user_id,email FROM team_invitations")) return [...invitations.values()].find(x => x.token_hash === a[0] && x.status === "pending" && x.expires_at > a[1]) || null;
        if (sql.startsWith("UPDATE team_members SET status='removed'")) {
          const m = members.get(a[0]);
          if (m && m.owner_user_id === a[1] && m.status === "active") { m.status = "removed"; return { id: m.id }; }
          return null;
        }
        if (sql.startsWith("UPDATE team_invitations SET status='revoked'")) {
          const v = invitations.get(a[0]);
          if (v && v.owner_user_id === a[1] && v.status === "pending") { v.status = "revoked"; return { id: v.id }; }
          return null;
        }
        return null;
      };
      q.all = async () => {
        if (sql.includes("FROM team_invitations WHERE owner_user_id")) return { results: [...invitations.values()].filter(x => x.owner_user_id === q.args[0]) };
        if (sql.includes("FROM team_members tm JOIN users")) return { results: [...members.values()].filter(x => x.owner_user_id === q.args[0] && x.status === "active").map(x => ({ id: x.id, email: users.get(x.member_user_id)?.email })) };
        return { results: [] };
      };
      q.run = async () => {
        const a = q.args;
        if (sql.startsWith("UPDATE team_invitations SET status='expired'")) {
          for (const v of invitations.values()) if (v.owner_user_id === a[0] && v.status === "pending" && v.expires_at <= a[1]) v.status = "expired";
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT OR IGNORE INTO team_invitations")) {
          const [id, owner_user_id, email, token_hash, expires_at, created_at] = a;
          const duplicate = [...invitations.values()].some(x => x.owner_user_id === owner_user_id && x.email === email && x.status === "pending");
          const used = [...members.values()].filter(x => x.owner_user_id === owner_user_id && x.status === "active").length +
            [...invitations.values()].filter(x => x.owner_user_id === owner_user_id && x.status === "pending" && x.expires_at > created_at).length;
          if (duplicate || used >= 4) return { meta: { changes: 0 } };
          invitations.set(id, { id, owner_user_id, email, token_hash, status: "pending", expires_at, created_at });
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      };
      return q;
    },
    async batch(stmts) {
      if (stmts[0].sql.startsWith("UPDATE team_members SET status='removed'")) {
        const [memberId, ownerId] = stmts[0].args;
        const member = members.get(memberId);
        if (!member || member.owner_user_id !== ownerId || member.status !== "active") return [{ meta: { changes: 0 } }, { meta: { changes: 0 } }];
        member.status = "removed";
        const [, memberRowId, shareOwnerId] = stmts[1].args;
        const shareMemberId = members.get(memberRowId)?.member_user_id;
        let deleted = 0;
        for (const [id, share] of shares) if (share.owner_user_id === shareOwnerId && share.member_user_id === shareMemberId) { shares.delete(id); deleted++; }
        return [{ meta: { changes: 1 } }, { meta: { changes: deleted } }];
      }
      const a = stmts[0].args;
      const [id, owner_user_id, member_user_id, invitation_id, created_at] = a;
      const invite = invitations.get(invitation_id);
      const active = [...members.values()].filter(x => x.owner_user_id === owner_user_id && x.status === "active").length;
      if (!invite || invite.status !== "pending" || invite.expires_at <= created_at || active >= 4) return [{ meta: { changes: 0 } }, { meta: { changes: 0 } }];
      members.set(id, { id, owner_user_id, member_user_id, invitation_id, status: "active", created_at });
      invite.status = "accepted";
      return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
    }
  };
  return { DB, RESEND_API_KEY: "test-key", EMAIL_FROM: "CIVIL AI <test@example.com>", invitations, members, shares, users, setPlan(value) { state.plan = value; } };
}
const response = (payload, status) => new Response(JSON.stringify(payload), { status });
const ctx = { jsonResponse: response, origin: "https://civil-ai.pages.dev" };
const owner = { id: OWNER, email: "owner@example.com" };
async function callTeam(env, method, path, user = owner, body) {
  const request = new Request("https://worker.test" + path, {
    method, headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return handlePremiumTeamRequest(request, env, user, ctx);
}
async function accept(env, token, user = env.users.get(MEMBER)) {
  const request = new Request("https://worker.test/api/team-invitations/accept", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token })
  });
  return handleTeamInvitationAccept(request, env, user, ctx);
}

test("Team list route works and requires active Team plan owner", async () => {
  const env = mockEnv();
  const result = await callTeam(env, "GET", "/api/premium/team");
  assert.equal(result.status, 200);
  assert.equal((await result.json()).seats.used, 1);
  assert.equal((await callTeam(mockEnv("individual"), "GET", "/api/premium/team")).status, 403);
  assert.equal((await callTeam(env, "GET", "/api/premium/team", { id: MEMBER, email: "engineer@example.com", team_role: "member" })).status, 403);
});

test("Invitation email contains one-time token; only matching verified email can accept", async () => {
  const env = mockEnv();
  const originalFetch = globalThis.fetch;
  let emailPayload;
  globalThis.fetch = async (_url, options) => { emailPayload = JSON.parse(options.body); return new Response("{}", { status: 200 }); };
  try {
    const created = await callTeam(env, "POST", "/api/premium/team/invitations", owner, { email: "engineer@example.com" });
    assert.equal(created.status, 201);
    const payload = await created.json();
    assert.equal(payload.sent, true);
    assert.equal("token" in payload, false);
    const url = emailPayload.html.match(/href="([^"]+)"/)[1];
    const token = new URL(url).searchParams.get("token");
    assert.ok(token && token.length >= 40);
    assert.equal((await accept(env, token, { id: MEMBER, email: "other@example.com", email_verified: 1 })).status, 400);
    assert.equal((await accept(env, token, { id: MEMBER, email: "engineer@example.com", email_verified: 0 })).status, 401);
    assert.equal((await accept(env, token)).status, 200);
    assert.equal(env.members.size, 1);
    assert.equal((await accept(env, token)).status, 400);
  } finally { globalThis.fetch = originalFetch; }
});

test("Duplicate pending invitations are rejected and owner can revoke or remove members", async () => {
  const env = mockEnv();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 200 });
  try {
    const first = await callTeam(env, "POST", "/api/premium/team/invitations", owner, { email: "engineer@example.com" });
    assert.equal(first.status, 201);
    const duplicate = await callTeam(env, "POST", "/api/premium/team/invitations", owner, { email: "engineer@example.com" });
    assert.equal(duplicate.status, 409);
    const invite = [...env.invitations.values()][0];
    assert.equal((await callTeam(env, "DELETE", "/api/premium/team/invitations/" + invite.id)).status, 200);
    env.members.set(UUID, { id: UUID, owner_user_id: OWNER, member_user_id: MEMBER, status: "active" });
    env.shares.set("share-1", { id: "share-1", owner_user_id: OWNER, member_user_id: MEMBER });
    const removed = await callTeam(env, "DELETE", "/api/premium/team/members/" + UUID);
    assert.equal(removed.status, 200);
    assert.equal(env.members.get(UUID).status, "removed");
    assert.equal((await removed.json()).project_shares_revoked, true);
    assert.equal(env.shares.size, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("Invalid email and malformed requests are rejected without sending email", async () => {
  const env = mockEnv();
  let sent = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { sent = true; return new Response("{}", { status: 200 }); };
  try {
    assert.equal((await callTeam(env, "POST", "/api/premium/team/invitations", owner, { email: "not-an-email" })).status, 400);
    assert.equal((await callTeam(env, "POST", "/api/premium/team/invitations", owner, { email: "owner@example.com" })).status, 400);
    assert.equal(sent, false);
  } finally { globalThis.fetch = originalFetch; }
});

test("Invitation acceptance rejects missing or unverified users", async () => {
  const env = mockEnv();
  assert.equal((await accept(env, "x".repeat(40), null)).status, 401);
  assert.equal((await accept(env, "x".repeat(40), { id: MEMBER, email: "engineer@example.com", email_verified: 0 })).status, 401);
});

test("Expired invitations are marked expired and cannot be accepted", async () => {
  const env = mockEnv();
  const originalFetch = globalThis.fetch;
  let emailPayload;
  globalThis.fetch = async (_url, options) => { emailPayload = JSON.parse(options.body); return new Response("{}", { status: 200 }); };
  try {
    const created = await callTeam(env, "POST", "/api/premium/team/invitations", owner, { email: "engineer@example.com" });
    assert.equal(created.status, 201);
    const url = emailPayload.html.match(/href="([^"]+)"/)[1];
    const token = new URL(url).searchParams.get("token");
    const invitation = [...env.invitations.values()][0];
    invitation.expires_at = now - 1;
    assert.equal((await accept(env, token)).status, 400);
    const next = await callTeam(env, "POST", "/api/premium/team/invitations", owner, { email: "second@example.com" });
    assert.equal(next.status, 201);
    assert.equal(env.invitations.get(invitation.id).status, "expired");
  } finally { globalThis.fetch = originalFetch; }
});

test("Team seat limit includes owner and blocks invitations after four member seats", async () => {
  const env = mockEnv();
  for (let i = 0; i < 4; i++) {
    const id = "member-seat-" + i;
    env.members.set(id, { id, owner_user_id: OWNER, member_user_id: "user-" + i, status: "active" });
  }
  let sent = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { sent = true; return new Response("{}", { status: 200 }); };
  try {
    const result = await callTeam(env, "POST", "/api/premium/team/invitations", owner, { email: "another@example.com" });
    assert.equal(result.status, 409);
    assert.equal(sent, false);
    const payload = await result.json();
    assert.match(payload.error, /All 5 Team seats/);
  } finally { globalThis.fetch = originalFetch; }
});


test("Team invitation cannot be accepted after the owner's Team entitlement is no longer active", async () => {
  const env = mockEnv();
  const originalFetch = globalThis.fetch;
  let emailPayload;
  globalThis.fetch = async (_url, options) => { emailPayload = JSON.parse(options.body); return new Response("{}", { status: 200 }); };
  try {
    const created = await callTeam(env, "POST", "/api/premium/team/invitations", owner, { email: "engineer@example.com" });
    assert.equal(created.status, 201);
    const inviteUrl = emailPayload.html.match(/href="([^"]+)"/)[1];
    const token = new URL(inviteUrl).searchParams.get("token");
    env.setPlan(null);
    const denied = await accept(env, token);
    assert.equal(denied.status, 403);
    assert.equal(env.members.size, 0);
    assert.equal([...env.invitations.values()][0].status, "pending");
  } finally { globalThis.fetch = originalFetch; }
});
