import { PLAN_CATALOG } from "./premium.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_SECONDS = 7 * 24 * 60 * 60;
const json = (send, payload, status, origin) => send(payload, status, origin);
const now = () => Math.floor(Date.now() / 1000);

async function readBody(request) {
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return null;
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 4096) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
function hex(bytes) { return [...new Uint8Array(bytes)].map(v => v.toString(16).padStart(2,"0")).join(""); }
async function hash(value) { return hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))); }
function token() {
  const bytes=crypto.getRandomValues(new Uint8Array(32));let binary="";
  for(const b of bytes)binary+=String.fromCharCode(b);
  return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
}
async function activeTeamPlan(db, ownerId) {
  const t=now();
  const row=await db.prepare("SELECT plan_id FROM premium_entitlements WHERE user_id=? AND status='active' AND starts_at<=? AND (expires_at IS NULL OR expires_at>?) ORDER BY starts_at DESC LIMIT 1").bind(ownerId,t,t).first();
  return row?.plan_id==="team" ? PLAN_CATALOG.team : null;
}
async function sendInvite(env,email,rawToken) {
  if(!env?.RESEND_API_KEY||!env?.EMAIL_FROM)return false;
  const url="https://civil-ai.pages.dev/team-invite.html?token="+encodeURIComponent(rawToken);
  const result=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+env.RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({from:env.EMAIL_FROM,to:[email],subject:"You are invited to a CIVIL AI Engineering Team",html:'<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>CIVIL AI Team Invitation</h2><p>You have been invited to join an Engineering Team workspace.</p><p><a href="'+url+'">Review and accept invitation</a></p><p>This one-time invitation expires in 7 days. Sign in with this invited email address before accepting. If you did not expect this invitation, ignore this email.</p></div>'})});
  return result.ok;
}
async function seatCounts(db,ownerId) {
  const row=await db.prepare("SELECT (SELECT COUNT(*) FROM team_members WHERE owner_user_id=? AND status='active') AS members,(SELECT COUNT(*) FROM team_invitations WHERE owner_user_id=? AND status='pending' AND expires_at>?) AS pending").bind(ownerId,ownerId,now()).first();
  return {members:Number(row?.members||0),pending:Number(row?.pending||0),used:1+Number(row?.members||0)+Number(row?.pending||0),limit:5};
}
function isOwner(user){return !user?.team_role||user.team_role==="owner";}

export async function handlePremiumTeamRequest(request,env,user,{jsonResponse,origin}) {
  const url=new URL(request.url), path=url.pathname, method=request.method;
  if(path!=="/api/premium/team"&&!path.startsWith("/api/premium/team/"))return null;
  if(!isOwner(user))return json(jsonResponse,{error:"Only the Team plan owner can manage invitations."},403,origin);
  if(!await activeTeamPlan(env.DB,user.id))return json(jsonResponse,{error:"An active Engineering Team plan is required to manage team seats."},403,origin);
  if(path==="/api/premium/team"&&method==="GET"){
    const [invites,members,seats]=await Promise.all([
      env.DB.prepare("SELECT id,email,status,expires_at,created_at FROM team_invitations WHERE owner_user_id=? ORDER BY created_at DESC LIMIT 50").bind(user.id).all(),
      env.DB.prepare("SELECT tm.id,tm.member_user_id,u.email,tm.created_at FROM team_members tm JOIN users u ON u.id=tm.member_user_id WHERE tm.owner_user_id=? AND tm.status='active' ORDER BY tm.created_at LIMIT 10").bind(user.id).all(),
      seatCounts(env.DB,user.id)
    ]);
    return json(jsonResponse,{invitations:invites.results||[],members:members.results||[],seats},200,origin);
  }
  if(path==="/api/premium/team/invitations"&&method==="POST"){
    const body=await readBody(request),email=typeof body?.email==="string"?body.email.trim().toLowerCase():"";
    if(!body||!EMAIL_RE.test(email)||email.length>254)return json(jsonResponse,{error:"Enter a valid team member email address."},400,origin);
    if(email===String(user.email||"").toLowerCase())return json(jsonResponse,{error:"You cannot invite your own account."},400,origin);
    await env.DB.prepare("UPDATE team_invitations SET status='expired' WHERE owner_user_id=? AND status='pending' AND expires_at<=?").bind(user.id,now()).run();
    const seats=await seatCounts(env.DB,user.id);
    if(seats.used>=seats.limit)return json(jsonResponse,{error:"All 5 Team seats are already assigned or reserved. Revoke a pending invitation or remove a member first."},409,origin);
    const existing=await env.DB.prepare("SELECT id FROM users WHERE email=? AND status='active' LIMIT 1").bind(email).first();
    if(existing?.id===user.id)return json(jsonResponse,{error:"You cannot invite your own account."},400,origin);
    if(existing?.id){const prior=await env.DB.prepare("SELECT id FROM team_members WHERE owner_user_id=? AND member_user_id=? AND status='active' LIMIT 1").bind(user.id,existing.id).first();if(prior)return json(jsonResponse,{error:"This account is already an active team member."},409,origin)}
    const rawToken=token(),tokenHash=await hash(rawToken),id=crypto.randomUUID(),created=now(),expires=created+INVITE_SECONDS;
    const inserted=await env.DB.prepare(
      "INSERT OR IGNORE INTO team_invitations (id,owner_user_id,email,token_hash,status,expires_at,created_at) SELECT ?,?,?,?,'pending',?,? WHERE (SELECT COUNT(*) FROM team_members WHERE owner_user_id=? AND status='active') + (SELECT COUNT(*) FROM team_invitations WHERE owner_user_id=? AND status='pending' AND expires_at>?) < 4"
    ).bind(id,user.id,email,tokenHash,expires,created,user.id,user.id,created).run();
    if(!Number(inserted?.meta?.changes||0))return json(jsonResponse,{error:"All 5 Team seats are assigned or reserved. Revoke a pending invitation or remove a member first."},409,origin);
    let sent=false;try{sent=await sendInvite(env,email,rawToken)}catch{}
    if(!sent){await env.DB.prepare("UPDATE team_invitations SET status='revoked' WHERE id=? AND owner_user_id=? AND status='pending'").bind(id,user.id).run();return json(jsonResponse,{error:"Invitation email could not be sent. Check the email service configuration and try again."},503,origin);}
    return json(jsonResponse,{sent:true,invitation:{id,email,status:"pending",expires_at:expires},message:"Invitation email sent. The invited person must sign in with this exact email and accept within 7 days."},201,origin);
  }
  const memberMatch=path.match(/^\/api\/premium\/team\/members\/([0-9a-f-]{36})$/i);
  if(memberMatch&&method==="DELETE"){
    const removal = await env.DB.batch([
      env.DB.prepare("UPDATE team_members SET status='removed' WHERE id=? AND owner_user_id=? AND status='active' RETURNING member_user_id").bind(memberMatch[1],user.id),
      env.DB.prepare("DELETE FROM premium_project_shares WHERE owner_user_id=? AND member_user_id=(SELECT member_user_id FROM team_members WHERE id=? AND owner_user_id=? AND status='removed')").bind(user.id,memberMatch[1],user.id)
    ]);
    if(!Number(removal?.[0]?.meta?.changes||0))return json(jsonResponse,{error:"Active team member not found."},404,origin);
    return json(jsonResponse,{removed:true,project_shares_revoked:true},200,origin);
  }
  const match=path.match(/^\/api\/premium\/team\/invitations\/([0-9a-f-]{36})$/i);
  if(match&&method==="DELETE"){
    const changed=await env.DB.prepare("UPDATE team_invitations SET status='revoked' WHERE id=? AND owner_user_id=? AND status='pending' RETURNING id").bind(match[1],user.id).first();
    if(!changed)return json(jsonResponse,{error:"Pending invitation not found."},404,origin);
    return json(jsonResponse,{revoked:true},200,origin);
  }
  return json(jsonResponse,{error:"Method not allowed."},405,origin);
}

export async function handleTeamInvitationAccept(request,env,user,{jsonResponse,origin}) {
  const url=new URL(request.url);
  if(url.pathname!=="/api/team-invitations/accept")return null;
  if(request.method!=="POST")return json(jsonResponse,{error:"Method not allowed."},405,origin);
  if(!user||Number(user.email_verified)!==1)return json(jsonResponse,{error:"Verified sign-in is required."},401,origin);
  const body=await readBody(request),raw=typeof body?.token==="string"?body.token:"";
  if(!body||raw.length<32||raw.length>128)return json(jsonResponse,{error:"Invalid or expired invitation."},400,origin);
  const tokenHash=await hash(raw),t=now();
  const invitation=await env.DB.prepare("SELECT id,owner_user_id,email FROM team_invitations WHERE token_hash=? AND status='pending' AND expires_at>? LIMIT 1").bind(tokenHash,t).first();
  if(!invitation||String(invitation.email).toLowerCase()!==String(user.email).toLowerCase())return json(jsonResponse,{error:"Invitation is invalid, expired, or belongs to another email address."},400,origin);
  if(!await activeTeamPlan(env.DB,invitation.owner_user_id))return json(jsonResponse,{error:"The inviting Team subscription is no longer active."},403,origin);
  const memberId=crypto.randomUUID();
  const results=await env.DB.batch([
    env.DB.prepare("INSERT INTO team_members (id,owner_user_id,member_user_id,invitation_id,status,created_at) SELECT ?,?,?,?,'active',? WHERE EXISTS (SELECT 1 FROM team_invitations WHERE id=? AND status='pending' AND expires_at>?) AND (SELECT COUNT(*) FROM team_members WHERE owner_user_id=? AND status='active')<4 ON CONFLICT(owner_user_id,member_user_id) DO UPDATE SET invitation_id=excluded.invitation_id,status='active',created_at=excluded.created_at").bind(memberId,invitation.owner_user_id,user.id,invitation.id,t,invitation.id,t,invitation.owner_user_id),
    env.DB.prepare("UPDATE team_invitations SET status='accepted',accepted_at=?,accepted_user_id=? WHERE id=? AND status='pending' AND EXISTS (SELECT 1 FROM team_members WHERE invitation_id=? AND member_user_id=?)").bind(t,user.id,invitation.id,invitation.id,user.id)
  ]);
  if(!Number(results?.[0]?.meta?.changes||0))return json(jsonResponse,{error:"This invitation was already used or the Team has no available seat."},409,origin);
  return json(jsonResponse,{accepted:true,message:"You have joined the CIVIL AI Engineering Team."},200,origin);
}
