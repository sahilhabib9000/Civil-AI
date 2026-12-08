/** Read-only sharing of an owner's Premium projects with active Team members. */
const UUID = /^[0-9a-f-]{36}$/i;
const now = () => Math.floor(Date.now() / 1000);
const reply = (send, payload, status, origin) => send(payload, status, origin);

async function hasActiveTeam(db, ownerId) {
  const t = now();
  const plan = await db.prepare("SELECT plan_id FROM premium_entitlements WHERE user_id=? AND status='active' AND starts_at<=? AND (expires_at IS NULL OR expires_at>?) ORDER BY starts_at DESC LIMIT 1").bind(ownerId,t,t).first();
  return plan?.plan_id === "team";
}

export async function handleTeamProjectSharing(request, env, user, {jsonResponse, origin}) {
  const url = new URL(request.url);
  const path = url.pathname;
  const auditRoute = path.match(/^\/api\/premium\/projects\/([0-9a-f-]{36})\/shares\/audit$/i);
  if (auditRoute) {
    const projectId = auditRoute[1];
    if (user.team_role === "member") return reply(jsonResponse,{error:"Only the Team owner can view project sharing history."},403,origin);
    if (request.method !== "GET") return reply(jsonResponse,{error:"Method not allowed."},405,origin);
    if (!await hasActiveTeam(env.DB,user.id)) return reply(jsonResponse,{error:"An active Engineering Team plan is required."},403,origin);
    const project = await env.DB.prepare("SELECT id FROM premium_projects WHERE id=? AND user_id=?").bind(projectId,user.id).first();
    if (!project) return reply(jsonResponse,{error:"Project not found."},404,origin);
    const logs = await env.DB.prepare("SELECT id,action,member_user_id,created_at FROM team_project_share_audit_logs WHERE owner_user_id=? AND project_id=? ORDER BY created_at DESC LIMIT 100").bind(user.id,projectId).all();
    return reply(jsonResponse,{events:logs.results||[]},200,origin);
  }
  const ownerRoute = path.match(/^\/api\/premium\/projects\/([0-9a-f-]{36})\/shares(?:\/([0-9a-f-]{36}))?$/i);
  if (ownerRoute) {
    const projectId = ownerRoute[1];
    const shareId = ownerRoute[2];
    if (user.team_role === "member") return reply(jsonResponse,{error:"Only the Team owner can manage project sharing."},403,origin);
    if (!await hasActiveTeam(env.DB,user.id)) return reply(jsonResponse,{error:"An active Engineering Team plan is required."},403,origin);
    if (shareId && request.method === "DELETE") {
      const existing = await env.DB.prepare("SELECT member_user_id FROM premium_project_shares WHERE id=? AND project_id=? AND owner_user_id=?").bind(shareId,projectId,user.id).first();
      if (!existing) return reply(jsonResponse,{error:"Project share not found."},404,origin);
      const removed = await env.DB.batch([
        env.DB.prepare("DELETE FROM premium_project_shares WHERE id=? AND project_id=? AND owner_user_id=?").bind(shareId,projectId,user.id),
        env.DB.prepare("INSERT INTO team_project_share_audit_logs (id,owner_user_id,actor_user_id,project_id,member_user_id,action,created_at) SELECT ?,?,?,?,?, 'revoke', ? WHERE changes()>0").bind(crypto.randomUUID(),user.id,user.id,projectId,existing.member_user_id,now())
      ]);
      if (!Number(removed?.[0]?.meta?.changes||0)) return reply(jsonResponse,{error:"Project share not found."},404,origin);
      return reply(jsonResponse,{revoked:true},200,origin);
    }
    if (shareId) return reply(jsonResponse,{error:"Method not allowed."},405,origin);
    const project = await env.DB.prepare("SELECT id FROM premium_projects WHERE id=? AND user_id=?").bind(projectId,user.id).first();
    if (!project) return reply(jsonResponse,{error:"Project not found."},404,origin);
    if (request.method === "GET") {
      const rows = await env.DB.prepare("SELECT s.id,s.member_user_id,u.email,s.permission,s.created_at FROM premium_project_shares s JOIN team_members tm ON tm.owner_user_id=s.owner_user_id AND tm.member_user_id=s.member_user_id AND tm.status='active' JOIN users u ON u.id=s.member_user_id WHERE s.project_id=? AND s.owner_user_id=? ORDER BY s.created_at").bind(projectId,user.id).all();
      return reply(jsonResponse,{shares:rows.results||[]},200,origin);
    }
    if (request.method === "POST") {
      if (!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json")) return reply(jsonResponse,{error:"Content-Type must be application/json."},415,origin);
      let body; try { body=await request.json(); } catch { return reply(jsonResponse,{error:"Invalid JSON request."},400,origin); }
      const memberId=typeof body?.member_user_id==="string"?body.member_user_id:"";
      if (!UUID.test(memberId) || memberId===user.id) return reply(jsonResponse,{error:"Select a valid Team member."},400,origin);
      const member=await env.DB.prepare("SELECT member_user_id FROM team_members WHERE owner_user_id=? AND member_user_id=? AND status='active'").bind(user.id,memberId).first();
      if (!member) return reply(jsonResponse,{error:"The selected account is not an active Team member."},404,origin);
      const id=crypto.randomUUID(), created=now();
      const inserted=await env.DB.batch([
        env.DB.prepare("INSERT OR IGNORE INTO premium_project_shares (id,project_id,owner_user_id,member_user_id,permission,created_at) VALUES (?,?,?,?,'viewer',?)").bind(id,projectId,user.id,memberId,created),
        env.DB.prepare("INSERT INTO team_project_share_audit_logs (id,owner_user_id,actor_user_id,project_id,member_user_id,action,created_at) SELECT ?,?,?,?,?, 'share', ? WHERE changes()>0 AND EXISTS (SELECT 1 FROM premium_project_shares WHERE id=?)").bind(crypto.randomUUID(),user.id,user.id,projectId,memberId,created,id)
      ]);
      if (!Number(inserted?.[0]?.meta?.changes||0)) return reply(jsonResponse,{error:"This project is already shared with that member."},409,origin);
      return reply(jsonResponse,{shared:true,share:{id,project_id:projectId,member_user_id:memberId,permission:"viewer",created_at:created}},201,origin);
    }
    return reply(jsonResponse,{error:"Method not allowed."},405,origin);
  }
  if (path === "/api/premium/shared-projects") {
    if (user.team_role!=="member" || !user.team_owner_id) return reply(jsonResponse,{error:"This route is for active Team members."},403,origin);
    if (!await hasActiveTeam(env.DB,user.team_owner_id)) return reply(jsonResponse,{error:"The owner's Engineering Team subscription is not active."},403,origin);
    if (request.method!=="GET") return reply(jsonResponse,{error:"Method not allowed."},405,origin);
    const rows=await env.DB.prepare("SELECT p.id,p.name,p.status,p.details_json,p.created_at,p.updated_at,s.permission FROM premium_project_shares s JOIN premium_projects p ON p.id=s.project_id AND p.user_id=s.owner_user_id JOIN team_members tm ON tm.owner_user_id=s.owner_user_id AND tm.member_user_id=s.member_user_id AND tm.status='active' WHERE s.owner_user_id=? AND s.member_user_id=? ORDER BY p.updated_at DESC LIMIT 100").bind(user.team_owner_id,user.id).all();
    return reply(jsonResponse,{projects:(rows.results||[]).map(p=>({...p,details:(()=>{try{return JSON.parse(p.details_json||"{}")}catch{return {}}})(),details_json:undefined}))},200,origin);
  }
  const shared=path.match(/^\/api\/premium\/shared-projects\/([0-9a-f-]{36})$/i);
  if (shared) {
    if (request.method!=="GET") return reply(jsonResponse,{error:"Shared projects are read-only for Team members."},403,origin);
    if (user.team_role!=="member" || !user.team_owner_id || !await hasActiveTeam(env.DB,user.team_owner_id)) return reply(jsonResponse,{error:"Active Team membership is required."},403,origin);
    const project=await env.DB.prepare("SELECT p.id,p.name,p.status,p.details_json,p.created_at,p.updated_at FROM premium_projects p JOIN premium_project_shares s ON s.project_id=p.id AND s.owner_user_id=p.user_id JOIN team_members tm ON tm.owner_user_id=s.owner_user_id AND tm.member_user_id=s.member_user_id AND tm.status='active' WHERE p.id=? AND s.owner_user_id=? AND s.member_user_id=?").bind(shared[1],user.team_owner_id,user.id).first();
    if (!project) return reply(jsonResponse,{error:"Shared project not found."},404,origin);
    const tasks=await env.DB.prepare("SELECT id,title,description,start_date,due_date,status,duration_days,dependencies_json FROM premium_project_tasks WHERE project_id=? AND user_id=? ORDER BY created_at LIMIT 200").bind(project.id,user.team_owner_id).all();
    let details={};try{details=JSON.parse(project.details_json||"{}")}catch{}
    return reply(jsonResponse,{project:{...project,details,details_json:undefined},tasks:(tasks.results||[]).map(t=>({...t,dependencies:(()=>{try{return JSON.parse(t.dependencies_json||"[]")}catch{return []}})(),dependencies_json:undefined}))},200,origin);
  }
  return null;
}
