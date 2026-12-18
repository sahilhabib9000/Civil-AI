import test from "node:test";
import assert from "node:assert/strict";
import { handleTeamProjectSharing } from "../worker/premium-project-sharing.js";

const OWNER_A="11111111-1111-4111-8111-111111111111";
const OWNER_B="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEMBER_A="22222222-2222-4222-8222-222222222222";
const MEMBER_B="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PROJECT_A="33333333-3333-4333-8333-333333333333";
const PROJECT_B="cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function fixture(){
  const memberships=new Set([OWNER_A+":"+MEMBER_A,OWNER_B+":"+MEMBER_B]);
  const shares=new Map([
    ["share-A",{id:"share-A",owner_user_id:OWNER_A,member_user_id:MEMBER_A,project_id:PROJECT_A}],
    ["share-B",{id:"share-B",owner_user_id:OWNER_B,member_user_id:MEMBER_B,project_id:PROJECT_B}]
  ]);
  const projects=new Map([
    [PROJECT_A,{id:PROJECT_A,user_id:OWNER_A,name:"Owner A confidential project",status:"active",details_json:'{"confidential":"A"}',created_at:1,updated_at:2}],
    [PROJECT_B,{id:PROJECT_B,user_id:OWNER_B,name:"Owner B confidential project",status:"active",details_json:'{"confidential":"B"}',created_at:1,updated_at:2}]
  ]);
  const DB={prepare(sql){let args=[];const q={bind(...a){args=a;return q;},async first(){
    if(sql.includes("SELECT plan_id FROM premium_entitlements"))return {plan_id:"team"};
    if(sql.startsWith("SELECT p.id,p.name,p.status,p.details_json")) {
      const [pid,owner,member]=args;
      const s=[...shares.values()].find(x=>x.project_id===pid&&x.owner_user_id===owner&&x.member_user_id===member);
      return s&&memberships.has(owner+":"+member)?projects.get(pid)||null:null;
    }
    if(sql.startsWith("SELECT id FROM premium_projects")) {
      const [pid,owner]=args;const p=projects.get(pid);return p?.user_id===owner?{id:pid}:null;
    }
    return null;
  },async all(){
    if(sql.startsWith("SELECT p.id,p.name,p.status,p.details_json")) {
      const [owner,member]=args;
      return {results:[...shares.values()].filter(s=>s.owner_user_id===owner&&s.member_user_id===member&&memberships.has(owner+":"+member)).map(s=>({...projects.get(s.project_id),permission:"viewer"}))};
    }
    if(sql.startsWith("SELECT id,title,description"))return {results:[]};
    if(sql.startsWith("SELECT id,action,member_user_id"))return {results:[]};
    return {results:[]};
  }};return q;}};
  return {DB,shares,memberships};
}
const ctx={jsonResponse:(p,s)=>new Response(JSON.stringify(p),{status:s}),origin:""};
async function call(env,user,method,path){
  return handleTeamProjectSharing(new Request("https://worker.test"+path,{method}),env,user,ctx);
}

test("a Team member cannot enumerate another owner's shared projects",async()=>{
  const e=fixture();
  const a={id:MEMBER_A,team_role:"member",team_owner_id:OWNER_A};
  const response=await call(e,a,"GET","/api/premium/shared-projects");
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.projects.length,1);
  assert.equal(payload.projects[0].id,PROJECT_A);
  assert.doesNotMatch(JSON.stringify(payload),/Owner B confidential project|confidential.*B/);
});

test("a Team member cannot open another owner's project even if its project ID is known",async()=>{
  const e=fixture();
  const a={id:MEMBER_A,team_role:"member",team_owner_id:OWNER_A};
  const response=await call(e,a,"GET",`/api/premium/shared-projects/${PROJECT_B}`);
  assert.equal(response.status,404);
  assert.doesNotMatch(await response.text(),/Owner B confidential project|confidential.*B/);
});

test("a removed Team membership loses access to previously shared project immediately",async()=>{
  const e=fixture();
  const a={id:MEMBER_A,team_role:"member",team_owner_id:OWNER_A};
  e.memberships.delete(OWNER_A+":"+MEMBER_A);
  assert.equal((await call(e,a,"GET","/api/premium/shared-projects")).status,200);
  const list=await (await call(e,a,"GET","/api/premium/shared-projects")).json();
  assert.equal(list.projects.length,0);
  assert.equal((await call(e,a,"GET",`/api/premium/shared-projects/${PROJECT_A}`)).status,404);
});

test("owner cannot manage shares for a project belonging to another owner",async()=>{
  const e=fixture();
  const a={id:OWNER_A};
  const response=await call(e,a,"GET",`/api/premium/projects/${PROJECT_B}/shares`);
  assert.equal(response.status,404);
});
