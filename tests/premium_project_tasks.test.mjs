import test from "node:test";
import assert from "node:assert/strict";
import { handlePremiumTaskRequest } from "../worker/premium-tasks.js";

function mockEnv() {
  const projects = new Set(["00000000-0000-4000-8000-000000000001"]);
  const tasks = new Map();
  const DB = { prepare(sql) {
    let args=[];
    const s={
      bind(...a){args=a;return s;},
      async first(){
        if(sql.startsWith("SELECT id FROM premium_projects")) return projects.has(args[0]) && args[1]==="user-a" ? {id:args[0]} : null;
        if(sql.startsWith("INSERT INTO premium_project_tasks")){
          const [id,project_id,user_id,title,description,start_date,due_date,duration_days,dependencies_json,created_at,updated_at]=args;
          const count=[...tasks.values()].filter(t=>t.project_id===project_id&&t.user_id===user_id).length;
          if(count>=200)return null;
          const row={id,project_id,user_id,title,description,start_date,due_date,status:"pending",duration_days,dependencies_json,created_at,updated_at};tasks.set(id,row);return {...row};
        }
        if(sql.startsWith("SELECT id FROM premium_project_tasks")){
          const t=tasks.get(args[0]);return t?.user_id===args[1]?{id:t.id}:null;
        }
        if(sql.startsWith("UPDATE premium_project_tasks")){
          const id=args[args.length-2], user=args[args.length-1], t=tasks.get(id);
          if(!t||t.user_id!==user)return null;
          const next={...t};let i=0;
          const set=sql.slice("UPDATE premium_project_tasks SET ".length,sql.indexOf(" WHERE"));
          for(const field of set.split(",")){const key=field.trim().split("=")[0];const value=args[i++];if(key==="updated_at")next.updated_at=value;else next[key]=value;}
          tasks.set(id,next);const projection=sql.split(" RETURNING ")[1]?.split(",")||Object.keys(next);return Object.fromEntries(projection.map(key=>[key,next[key]]));
        }
        return null;
      },
      async all(){
        if(sql.startsWith("SELECT id,title,duration_days")) return {results:[...tasks.values()].filter(t=>t.project_id===args[0]&&t.user_id===args[1]).map(t=>({...t}))};
        if(sql.startsWith("SELECT id,project_id,title"))return {results:[...tasks.values()].filter(t=>t.project_id===args[0]&&t.user_id===args[1]).map(t=>({...t}))};
        return {results:[]};
      },
      async run(){const [id,user]=args;const t=tasks.get(id);if(t?.user_id===user)tasks.delete(id);return {meta:{changes:t?1:0}};}
    };return s;
  }};
  return {DB,tasks};
}
async function call(env,method,path,user="user-a",body){
 const req=new Request("https://worker.test"+path,{method,headers:body===undefined?{}:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
 return handlePremiumTaskRequest(req,env,{id:user},{jsonResponse:(p,s)=>new Response(JSON.stringify(p),{status:s}),origin:""});
}
test("Premium project tasks create, list, update and delete",async()=>{
 const env=mockEnv(), path="/api/premium/projects/00000000-0000-4000-8000-000000000001/tasks";
 const created=await call(env,"POST",path,"user-a",{title:"Pour foundation",description:"Check reinforcement",start_date:"2026-12-10",due_date:"2026-12-20"});
 assert.equal(created.status,201);const task=(await created.json()).task;
 assert.equal(task.status,"pending"); assert.equal(task.start_date,"2026-12-10");
 const listed=await call(env,"GET",path);assert.equal((await listed.json()).tasks.length,1);
 const updated=await call(env,"PATCH","/api/premium/tasks/"+task.id,"user-a",{status:"in_progress",title:"Pour footing"});
 assert.equal(updated.status,200);const updatedTask=(await updated.json()).task;assert.equal(updatedTask.status,"in_progress");assert.equal(updatedTask.duration_days,1);assert.deepEqual(updatedTask.dependencies,[]);
 const deleted=await call(env,"DELETE","/api/premium/tasks/"+task.id);assert.equal(deleted.status,200);
 const final=await call(env,"GET",path);assert.equal((await final.json()).tasks.length,0);
});
test("Premium task edits return the saved duration and dependencies",async()=>{\n const env=mockEnv(), project="00000000-0000-4000-8000-000000000001", path="/api/premium/projects/"+project+"/tasks";\n const first=await call(env,"POST",path,"user-a",{title:"Excavation",duration_days:3});const firstId=(await first.json()).task.id;\n const second=await call(env,"POST",path,"user-a",{title:"Foundation",duration_days:4});const secondId=(await second.json()).task.id;\n const response=await call(env,"PATCH","/api/premium/tasks/"+secondId,"user-a",{duration_days:6,dependencies:[firstId]});\n assert.equal(response.status,200);const saved=(await response.json()).task;assert.equal(saved.duration_days,6);assert.deepEqual(saved.dependencies,[firstId]);\n});\n\ntest("Premium project tasks persist dependencies and expose critical path schedule",async()=>{
 const env=mockEnv(), project="00000000-0000-4000-8000-000000000001";
 const path="/api/premium/projects/"+project+"/tasks";
 const a=await call(env,"POST",path,"user-a",{title:"Excavation",duration_days:3});
 assert.equal(a.status,201); const aid=(await a.json()).task.id;
 const b=await call(env,"POST",path,"user-a",{title:"Foundation",duration_days:4,dependencies:[aid]});
 assert.equal(b.status,201); const bid=(await b.json()).task.id;
 const schedule=await call(env,"GET","/api/premium/projects/"+project+"/schedule?start_date=2026-12-07");
 const result=await schedule.json();
 assert.equal(schedule.status,200); assert.equal(result.project_duration_days,7);
 assert.deepEqual(result.critical_path_task_ids,[aid,bid]);
 assert.equal(result.projected_finish_date,"2026-12-14");
 const cycle=await call(env,"PATCH","/api/premium/tasks/"+aid,"user-a",{dependencies:[bid]});
 assert.equal(cycle.status,200);
 const rejected=await call(env,"GET","/api/premium/projects/"+project+"/schedule");
 assert.equal(rejected.status,400); assert.match((await rejected.json()).error,/cycle/);
 assert.equal((await call(env,"GET","/api/premium/projects/"+project+"/schedule","user-b")).status,404);
});

test("Premium project tasks enforce ownership, project existence and validation",async()=>{
 const env=mockEnv(), path="/api/premium/projects/00000000-0000-4000-8000-000000000001/tasks";
 assert.equal((await call(env,"GET",path,"user-b")).status,404);
 assert.equal((await call(env,"POST",path,"user-a",{title:" ",due_date:"2026-02-30"})).status,400);
 const created=await call(env,"POST",path,"user-a",{title:"Task"});const id=(await created.json()).task.id;
 assert.equal((await call(env,"PATCH","/api/premium/tasks/"+id,"user-b",{status:"completed"})).status,404);
 assert.equal((await call(env,"PATCH","/api/premium/tasks/"+id,"user-a",{status:"done"})).status,400);
 assert.equal((await call(env,"PATCH","/api/premium/tasks/"+id,"user-a",{start_date:"2026-12-30",due_date:"2026-12-20"})).status,400);
});
