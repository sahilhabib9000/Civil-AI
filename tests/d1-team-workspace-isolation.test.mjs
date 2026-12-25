import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handleTeamProjectSharing } from "../worker/premium-project-sharing.js";

const file = process.env.D1_SQLITE_PATH;
assert.ok(file, "D1_SQLITE_PATH must point to isolated Wrangler local D1");
const sqlite = new DatabaseSync(file);
sqlite.exec("PRAGMA foreign_keys = ON");
const db = {
  prepare(sql) {
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async first() { return sqlite.prepare(sql).get(...values) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...values) }; },
      async run() {
        const result = sqlite.prepare(sql).run(...values);
        return { meta: { changes: Number(result.changes || 0), last_row_id: Number(result.lastInsertRowid || 0) } };
      },
      sql, get values() { return values; }
    };
  },
  async batch(statements) {
    sqlite.exec("BEGIN");
    try {
      const results = statements.map(statement => {
        const result = sqlite.prepare(statement.sql).run(...statement.values);
        return { meta: { changes: Number(result.changes || 0), last_row_id: Number(result.lastInsertRowid || 0) } };
      });
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  }
};
const now = Math.floor(Date.now() / 1000);
const ids = {
  ownerA: "11111111-1111-4111-8111-111111111111",
  ownerB: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  memberA: "22222222-2222-4222-8222-222222222222",
  memberB: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  projectA: "33333333-3333-4333-8333-333333333333",
  projectB: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  inviteA: "44444444-4444-4444-8444-444444444444",
  inviteB: "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
};
function seed() {
  const user = sqlite.prepare("INSERT INTO users (id,email,password_salt,password_hash,email_verified,status,created_at) VALUES (?,?,?,?,1,'active',?)");
  for (const [id,email] of [
    [ids.ownerA,"owner-a@example.test"],[ids.ownerB,"owner-b@example.test"],
    [ids.memberA,"member-a@example.test"],[ids.memberB,"member-b@example.test"]
  ]) user.run(id,email,"salt","hash",now);
  const entitlement = sqlite.prepare("INSERT INTO premium_entitlements (id,user_id,status,starts_at,expires_at,provider,provider_reference,created_at,plan_id) VALUES (?,?,'active',?,NULL,'test',?,?, 'team')");
  entitlement.run("ent-a",ids.ownerA,now-60,"ref-a",now);
  entitlement.run("ent-b",ids.ownerB,now-60,"ref-b",now);
  const invite = sqlite.prepare("INSERT INTO team_invitations (id,owner_user_id,email,token_hash,status,expires_at,created_at,accepted_at,accepted_user_id) VALUES (?,?,?,?,'accepted',?,?,?,?)");
  invite.run(ids.inviteA,ids.ownerA,"member-a@example.test","hash-a",now+86400,now,now,ids.memberA);
  invite.run(ids.inviteB,ids.ownerB,"member-b@example.test","hash-b",now+86400,now,now,ids.memberB);
  const member = sqlite.prepare("INSERT INTO team_members (id,owner_user_id,member_user_id,invitation_id,status,created_at) VALUES (?,?,?,?,'active',?)");
  member.run("member-row-a",ids.ownerA,ids.memberA,ids.inviteA,now);
  member.run("member-row-b",ids.ownerB,ids.memberB,ids.inviteB,now);
  const project = sqlite.prepare("INSERT INTO premium_projects (id,user_id,name,status,details_json,created_at,updated_at) VALUES (?,?,?,'active',?,?,?)");
  project.run(ids.projectA,ids.ownerA,"Owner A confidential project",'{"confidential":"A"}',now,now);
  project.run(ids.projectB,ids.ownerB,"Owner B confidential project",'{"confidential":"B"}',now,now);
  const share = sqlite.prepare("INSERT INTO premium_project_shares (id,project_id,owner_user_id,member_user_id,permission,created_at) VALUES (?,?,?,?,'viewer',?)");
  share.run("share-a",ids.projectA,ids.ownerA,ids.memberA,now);
  share.run("share-b",ids.projectB,ids.ownerB,ids.memberB,now);
}
const jsonResponse = (payload,status) => new Response(JSON.stringify(payload),{status,headers:{"Content-Type":"application/json"}});
const ctx = { jsonResponse, origin:"https://civil-ai.pages.dev" };
async function call(path,user,method="GET",body) {
  return handleTeamProjectSharing(new Request("https://worker.test"+path,{
    method,headers:body?{"Content-Type":"application/json"}:{},
    body:body?JSON.stringify(body):undefined
  }),{DB:db},user,ctx);
}
test("real local D1 isolates two Team owners, members, and shared projects",async()=>{
  seed();
  const memberA={id:ids.memberA,team_role:"member",team_owner_id:ids.ownerA};
  const memberB={id:ids.memberB,team_role:"member",team_owner_id:ids.ownerB};
  const ownerA={id:ids.ownerA,team_role:"owner"};
  const aList=await call("/api/premium/shared-projects",memberA);
  assert.equal(aList.status,200);
  const aProjects=(await aList.json()).projects;
  assert.deepEqual(aProjects.map(p=>p.id),[ids.projectA]);
  assert.equal(JSON.stringify(aProjects).includes("Owner B confidential"),false);
  const bList=await call("/api/premium/shared-projects",memberB);
  assert.equal(bList.status,200);
  assert.deepEqual((await bList.json()).projects.map(p=>p.id),[ids.projectB]);
  assert.equal((await call("/api/premium/shared-projects/"+ids.projectB,memberA)).status,404);
  assert.equal((await call("/api/premium/shared-projects/"+ids.projectA,memberB)).status,404);
  assert.equal((await call("/api/premium/projects/"+ids.projectB+"/shares",ownerA)).status,404);
  const audit=await call("/api/premium/projects/"+ids.projectB+"/shares/audit",ownerA);
  assert.equal(audit.status,404);
});
test.after(()=>sqlite.close());
