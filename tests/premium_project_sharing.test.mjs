import test from "node:test";
import assert from "node:assert/strict";
import { handleTeamProjectSharing } from "../worker/premium-project-sharing.js";

const OWNER="11111111-1111-4111-8111-111111111111";
const MEMBER="22222222-2222-4222-8222-222222222222";
const PROJECT="33333333-3333-4333-8333-333333333333";

function envMock(){
 const shares=new Map(), audit=[]; let activePlan="team", activeMember=true;
 const project={id:PROJECT,user_id:OWNER,name:"Bridge",status:"active",details_json:'{"site":"A"}',created_at:1,updated_at:2};
 const DB={prepare(sql){let a=[];const q={bind(...x){a=x;return q;},async first(){
  if(sql.includes("SELECT plan_id FROM premium_entitlements"))return activePlan?{plan_id:activePlan}:null;
  if(sql.startsWith("SELECT id FROM premium_projects"))return a[0]===PROJECT&&a[1]===OWNER?{id:PROJECT}:null;
  if(sql.startsWith("SELECT member_user_id FROM team_members"))return activeMember&&a[0]===OWNER&&a[1]===MEMBER?{member_user_id:MEMBER}:null;
  if(sql.startsWith("SELECT member_user_id FROM premium_project_shares")){const s=shares.get(a[0]);return s&&s.project_id===a[1]&&s.owner_user_id===a[2]?{member_user_id:s.member_user_id}:null;}
  if(sql.startsWith("SELECT p.id,p.name,p.status,p.details_json")){const s=[...shares.values()].find(x=>x.project_id===a[0]&&x.owner_user_id===a[1]&&x.member_user_id===a[2]);return s&&activeMember?project:null;}
  return null;
 },async all(){
  if(sql.startsWith("SELECT s.id,s.member_user_id"))return{results:[...shares.values()].filter(x=>x.project_id===a[0]&&x.owner_user_id===a[1]&&activeMember).map(x=>({...x,email:"member@example.com"}))};
  if(sql.startsWith("SELECT id,action,member_user_id"))return{results:audit.filter(x=>x.owner_user_id===a[0]&&x.project_id===a[1]).sort((x,y)=>y.created_at-x.created_at)};
  if(sql.startsWith("SELECT p.id,p.name,p.status,p.details_json"))return{results:[...shares.values()].filter(x=>x.owner_user_id===a[0]&&x.member_user_id===a[1]&&activeMember).map(()=>({...project,permission:"viewer"}))};
  if(sql.startsWith("SELECT id,title,description"))return{results:[{id:"task-1",title:"Pour",dependencies_json:"[]"}]};
  return{results:[]};
 },async run(){
  if(sql.startsWith("INSERT OR IGNORE INTO premium_project_shares")){const [id,project_id,owner_user_id,member_user_id,created_at]=a;if([...shares.values()].some(x=>x.project_id===project_id&&x.member_user_id===member_user_id))return{meta:{changes:0}};shares.set(id,{id,project_id,owner_user_id,member_user_id,permission:"viewer",created_at});return{meta:{changes:1}};}
  return{meta:{changes:0}};
 }};return q;},
 async batch(queries){
  const results=[];
  for(const q of queries){
   const sql=q.sql, a=q.args;
   if(sql.startsWith("INSERT OR IGNORE INTO premium_project_shares")){
    const [id,project_id,owner_user_id,member_user_id,created_at]=a;
    if([...shares.values()].some(x=>x.project_id===project_id&&x.member_user_id===member_user_id)){results.push({meta:{changes:0}});continue;}
    shares.set(id,{id,project_id,owner_user_id,member_user_id,permission:"viewer",created_at});results.push({meta:{changes:1}});
   } else if(sql.startsWith("INSERT INTO team_project_share_audit_logs")){
    const [id,owner_user_id,actor_user_id,project_id,member_user_id,created_at,shareId]=a;
    const action=sql.includes("'revoke'")?"revoke":"share";
    const previousChanges=Number(results.at(-1)?.meta?.changes||0);
    if(previousChanges>0&&(action==="revoke"||shares.has(shareId)))audit.push({id,owner_user_id,actor_user_id,project_id,member_user_id,action,created_at});
    results.push({meta:{changes:1}});
   } else if(sql.startsWith("DELETE FROM premium_project_shares")){
    const [id,project_id,owner_user_id]=a, s=shares.get(id);
    if(s&&s.project_id===project_id&&s.owner_user_id===owner_user_id){shares.delete(id);results.push({meta:{changes:1}});}else results.push({meta:{changes:0}});
   } else results.push({meta:{changes:0}});
  }
  return results;
 }};
 // D1 prepared statements expose SQL and bound args to this test double.
 const prepare=DB.prepare.bind(DB);
 DB.prepare=(sql)=>{const q=prepare(sql);const bind=q.bind.bind(q);q.bind=(...args)=>{bind(...args);q.sql=sql;q.args=args;return q;};return q;};
 return{DB,shares,audit,setPlan(x){activePlan=x},setMember(x){activeMember=x}};
}
const ctx={jsonResponse:(p,s)=>new Response(JSON.stringify(p),{status:s}),origin:""};
const owner={id:OWNER}, member={id:MEMBER,team_role:"member",team_owner_id:OWNER};
async function call(env,method,path,user,body){return handleTeamProjectSharing(new Request("https://worker.test"+path,{method,headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined}),env,user,ctx);}

test("Team owner can share, inspect audit history, and revoke a project share",async()=>{
 const e=envMock();
 const created=await call(e,"POST",`/api/premium/projects/${PROJECT}/shares`,owner,{member_user_id:MEMBER});
 assert.equal(created.status,201);assert.equal((await created.json()).share.permission,"viewer");
 assert.equal(e.audit.length,1);assert.equal(e.audit[0].action,"share");
 assert.equal((await call(e,"GET",`/api/premium/projects/${PROJECT}/shares`,owner)).status,200);
 const id=[...e.shares.keys()][0];
 assert.equal((await call(e,"DELETE",`/api/premium/projects/${PROJECT}/shares/${id}`,owner)).status,200);
 assert.equal(e.shares.size,0);assert.equal(e.audit.length,2);assert.equal(e.audit[1].action,"revoke");
 const history=await call(e,"GET",`/api/premium/projects/${PROJECT}/shares/audit`,owner);
 assert.equal(history.status,200);assert.deepEqual((await history.json()).events.map(x=>x.action).sort(),["revoke","share"]);
});
test("Only active Team members can be shared and owner must have active Team plan",async()=>{
 const e=envMock();e.setMember(false);
 assert.equal((await call(e,"POST",`/api/premium/projects/${PROJECT}/shares`,owner,{member_user_id:MEMBER})).status,404);
 e.setMember(true);e.setPlan("individual");
 assert.equal((await call(e,"GET",`/api/premium/projects/${PROJECT}/shares`,owner)).status,403);
});
test("Team member cannot manage shares or read the owner's audit history",async()=>{
 const e=envMock();
 assert.equal((await call(e,"GET",`/api/premium/projects/${PROJECT}/shares/audit`,member)).status,403);
 assert.equal((await call(e,"POST",`/api/premium/projects/${PROJECT}/shares`,member,{member_user_id:OWNER})).status,403);
});
test("Team member can read only explicitly shared projects and cannot write",async()=>{
 const e=envMock();
 await call(e,"POST",`/api/premium/projects/${PROJECT}/shares`,owner,{member_user_id:MEMBER});
 assert.equal((await call(e,"GET","/api/premium/shared-projects",member)).status,200);
 assert.equal((await call(e,"GET",`/api/premium/shared-projects/${PROJECT}`,member)).status,200);
 assert.equal((await call(e,"PATCH",`/api/premium/shared-projects/${PROJECT}`,member,{})).status,403);
 e.setMember(false);
 assert.equal((await call(e,"GET",`/api/premium/shared-projects/${PROJECT}`,member)).status,404);
});
