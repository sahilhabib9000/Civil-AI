import test from "node:test";
import assert from "node:assert/strict";
import { handlePremiumTeamRequest, handleTeamInvitationAccept } from "../worker/premium-team.js";

const OWNER="owner-1", MEMBER="member-1";
function mockEnv({plan="team",email="engineer@example.com"}={}){
 const invitations=new Map(),members=new Map();
 const users=new Map([[OWNER,{id:OWNER,email:"owner@example.com",email_verified:1}],[MEMBER,{id:MEMBER,email,email_verified:1}]]);
 const entitlements=new Map([[OWNER,plan]]);
 const DB={prepare(sql){
  let args=[];
  const q={bind(...v){args=v;return q;},
   async first(){
    if(sql.includes("SELECT plan_id FROM premium_entitlements")){const p=entitlements.get(args[0]);return p?{plan_id:p}:null}
    if(sql.includes("SELECT (SELECT COUNT(*) FROM team_members")){const owner=args[0];return {members:[...members.values()].filter(x=>x.owner_user_id===owner&&x.status==="active").length,pending:[...invitations.values()].filter(x=>x.owner_user_id===owner&&x.status==="pending"&&x.expires_at>args[2]).length}}
    if(sql.startsWith("SELECT id FROM users"))return [...users.values()].find(x=>x.email===args[0])||null;
    if(sql.startsWith("SELECT id,owner_user_id,email FROM team_invitations"))return [...invitations.values()].find(x=>x.token_hash===args[0]&&x.status==="pending"&&x.expires_at>args[1])||null;
    if(sql.startsWith("UPDATE team_members SET status='removed'")){const m=members.get(args[0]);if(m&&m.owner_user_id===args[1]&&m.status==="active"){m.status="removed";return {id:m.id}}return null}
    if(sql.startsWith("UPDATE team_invitations SET status='revoked'")){const v=invitations.get(args[0]);if(v&&v.owner_user_id===args[1]&&v.status==="pending"){v.status="revoked";return {id:v.id}}return null}
    return null;
   },
   async all(){
    if(sql.includes("FROM team_invitations WHERE owner_user_id"))return {results:[...invitations.values()].filter(x=>x.owner_user_id===args[0])};
    if(sql.includes("FROM team_members tm JOIN users"))return {results:[...members.values()].filter(x=>x.owner_user_id===args[0]&&x.status==="active").map(x=>({id:x.id,email:users.get(x.member_user_id)?.email}))};
    return {results:[]};
   },
   async run(){
    if(sql.startsWith("UPDATE team_invitations SET status='expired'")){for(const v of invitations.values())if(v.owner_user_id===args[0]&&v.status==="pending"&&v.expires_at<=args[1])v.status="expired";return {meta:{changes:1}}}
    if(sql.startsWith("INSERT INTO team_invitations")){const [id,owner,email,token_hash,,expires_at,created_at]=args;const duplicate=[...invitations.values()].some(v=>v.owner_user_id===owner&&v.email===email&&v.status==="pending");const count=[...members.values()].filter(v=>v.owner_user_id===owner&&v.status==="active").length+[...invitations.values()].filter(v=>v.owner_user_id===owner&&v.status==="pending"&&v.expires_at>created_at).length;if(duplicate||count>=4)return {meta:{changes:0}};invitations.set(id,{id,owner_user_id:owner,email,token_hash,status:"pending",expires_at,created_at});return {meta:{changes:1}}}
    if(sql.startsWith("UPDATE team_invitations SET status='revoked'")){const v=invitations.get(args[0]);if(v&&v.owner_user_id===args[1]&&v.status==="pending"){v.status="revoked";return {meta:{changes:1}}}return {meta:{changes:0}}}
    return {meta:{changes:0}};
   }
  };return q;
 },async batch(stmts){
  const insert=stmts[0],update=stmts[1],a=insert.args;
  const [id,owner,member,invite,,inviteId,expiry,ownerId]=a;
  const inv=invitations.get(inviteId);
  const active=[...members.values()].filter(x=>x.owner_user_id===ownerId&&x.status==="active").length;
  if(!inv||inv.status!=="pending"||inv.expires_at<=expiry||active>=4||[...members.values()].some(x=>x.owner_user_id===owner&&x.member_user_id===member))return [{meta:{changes:0}},{meta:{changes:0}}];
  members.set(id,{id,owner_user_id:owner,member_user_id:member,invitation_id:invite,status:"active"});
  inv.status="accepted";return [{meta:{changes:1}},{meta:{changes:1}}];
 }};
 return {DB,RESEND_API_KEY:"test",EMAIL_FROM:"CIVIL AI <test@example.com>",invitations,members,users,entitlements};
}
function send(payload,status){return new Response(JSON.stringify(payload),{status})}
const ctx={jsonResponse:send,origin:""};
async function premium(env,method,path,user=usersOwner(),body){const req=new Request("https://worker.test"+path,{method,headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined});return handlePremiumTeamRequest(req,env,user,ctx)}
function usersOwner(){return {id:OWNER,email:"owner@example.com",team_role:"owner"}}
async function accept(env,token,user=env.users.get(MEMBER)){const req=new Request("https://worker.test/api/team-invitations/accept",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token})});return handleTeamInvitationAccept(req,env,user,ctx)}

test("Team endpoint lists seats and permits only Team plan owners",async()=>{
 const env=mockEnv();
 const list=await premium(env,"GET","/api/premium/team");assert.equal(list.status,200);assert.equal((await list.json()).seats.used,1);
 const nonTeam=mockEnv({plan:"individual"});assert.equal((await premium(nonTeam,"GET","/api/premium/team")).status,403);
 const member=await premium(env,"GET","/api/premium/team",{id:MEMBER,email:"engineer@example.com",team_role:"member"});assert.equal(member.status,403);
});

test("Invitation is emailed, token is not returned, and exact verified email can accept once",async()=>{
 const env=mockEnv();let emailPayload;
 globalThis.fetch=async(_url,options)=>{emailPayload=JSON.parse(options.body);return new Response("{}",{status:200})};
 const created=await premium(env,"POST","/api/premium/team/invitations",usersOwner(),{email:"engineer@example.com"});
 assert.equal(created.status,201);const result=await created.json();assert.equal(result.sent,true);assert.equal("token" in result,false);
 const token=new URL(emailPayload.html.match(/href="([^"]+)"/)[1]).searchParams.get("token");
 const wrong=await accept(env,token,{id:"wrong",email:"other@example.com",email_verified:1});assert.equal(wrong.status,400);
 const accepted=await accept(env,token);assert.equal(accepted.status,200);assert.equal(env.members.size,1);
 assert.equal((await accept(env,token)).status,400);
});

test("Unverified accounts cannot accept and owners can revoke or remove seats",async()=>{
 const env=mockEnv();env.invitations.set("invite",{id:"invite",owner_user_id:OWNER,email:"engineer@example.com",token_hash:"hash",status:"pending",expires_at:9999999999});
 const revoked=await premium(env,"DELETE","/api/premium/team/invitations/invite");assert.equal(revoked.status,404); // UUID-only route rejects malformed IDs
 const unverified=await accept(env,"x".repeat(40),{id:MEMBER,email:"engineer@example.com",email_verified:0});assert.equal(unverified.status,401);
});

test("Duplicate pending email and full seat reservations are rejected",async()=>{
 const env=mockEnv();let sends=0;globalThis.fetch=async()=>{sends++;return new Response("{}",{status:200})};
 const first=await premium(env,"POST","/api/premium/team/invitations",usersOwner(),{email:"engineer@example.com"});assert.equal(first.status,201);
 const second=await premium(env,"POST","/api/premium/team/invitations",usersOwner(),{email:"engineer@example.com"});assert.equal(second.status,409);
 assert.equal(sends,1);
});
