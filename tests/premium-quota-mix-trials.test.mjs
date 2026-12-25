import test from "node:test";
import assert from "node:assert/strict";
import { deriveWaterBinderRatioFromTrials as derive } from "../worker/mix-design-material-trials.js";
import { consumePremiumQuota } from "../worker/premium.js";
import { claimOutput, finishOutput, denyOutput } from "../worker/premium-tools.js";

const trials = [
  { water_binder_ratio: 0.4, mean_strength_mpa: 45, age_days: 28, material_signature: "A" },
  { water_binder_ratio: 0.5, mean_strength_mpa: 35, age_days: 28, material_signature: "A" },
  { water_binder_ratio: 0.6, mean_strength_mpa: 25, age_days: 28, material_signature: "A" }
];
test("interpolates only within measured 28-day trials", () => {
  const result = derive({target_mean_strength_mpa: 40, trials});
  assert.equal(result.water_binder_ratio, 0.45);
  assert.equal(result.extrapolated, false);
  assert.equal(derive({target_mean_strength_mpa: 35, trials}).water_binder_ratio, 0.5);
  assert.ok(derive({target_mean_strength_mpa: 50, trials}).error);
});
test("rejects incomplete, mismatched, duplicate and nonmonotonic trials", () => {
  for (const bad of [
    trials.slice(0, 2),
    trials.map((t,i) => i === 0 ? {...t, age_days: 7} : t),
    trials.map((t,i) => i === 0 ? {...t, material_signature: "B"} : t),
    trials.map((t,i) => i === 0 ? {...t, water_binder_ratio: 0.5} : t),
    trials.map((t,i) => i === 1 ? {...t, mean_strength_mpa: 50} : t)
  ]) assert.ok(derive({target_mean_strength_mpa: 40, trials: bad}).error);
});
function fakeDb() {
  const usage = new Map(), outputs = new Map();
  return { prepare(sql) { return { bind(...args) { return {
    async first() {
      if (sql.includes("FROM premium_entitlements")) return args[0] === "u" ? {plan_id:"individual"} : null;
      if (sql.includes("INSERT INTO premium_usage")) {
        const [u,f,p,n,,limit] = args, k = [u,f,p].join(":");
        const count = (usage.get(k)||0)+n;
        if (count > limit) return null;
        usage.set(k,count); return {used_count:count};
      }
      if (sql.includes("FROM premium_usage")) return {used_count:usage.get(args.join(":"))||0};
      if (sql.includes("FROM premium_outputs")) return outputs.get(args.join(":")) || null;
      throw Error(sql);
    },
    async run() {
      if (sql.includes("INSERT OR IGNORE INTO premium_outputs")) {
        const [id,u,key,feature,plan] = args, k = [u,key].join(":");
        if (outputs.has(k)) return {meta:{changes:0}};
        outputs.set(k,{id,feature_key:feature,plan_id:plan,status:"processing",payload_json:"{}"});
        return {meta:{changes:1}};
      }
      if (sql.includes("UPDATE premium_outputs")) {
        const [payload,id,u] = args;
        for (const [k,v] of outputs) if(v.id===id && k.startsWith(u+":")) {
          v.status=sql.includes("'completed'")?"completed":"denied"; v.payload_json=payload;
        }
        return {};
      }
      throw Error(sql);
    }
  }; } }; } };
}
const json = (payload,status) => ({payload,status});
test("quota cap and entitlement checked without live accounts", async () => {
  const db=fakeDb(), now=1767225600;
  assert.equal((await consumePremiumQuota(db,"u","individual","cost_estimates",1,now)).allowed,true);
  assert.equal((await consumePremiumQuota(db,"u","individual","cost_estimates",1,now)).reason,"quota_exceeded");
  assert.equal((await consumePremiumQuota(db,"other","individual","cost_estimates",1,now)).reason,"active_entitlement_required");
  assert.equal((await consumePremiumQuota(db,"u","individual","takeoff_pages",31,now)).reason,"invalid_amount");
});
test("output claim, in-progress, completion replay and denied replay", async () => {
  const db=fakeDb(), key="request_key_123456", now=1767225600;
  const claim = (feature="cost_estimates", k=key) => claimOutput(db,"u","individual",feature,k,now,json,"");
  const first=await claim(); assert.ok(first.outputId);
  assert.equal((await claim()).response.status,409);
  assert.equal((await claim("mix_designs")).response.status,409);
  await finishOutput(db,first.outputId,"u",{total:123});
  assert.deepEqual((await claim()).response,{payload:{total:123},status:200});
  const denied=await claim("cost_estimates","request_key_654321");
  await denyOutput(db,denied.outputId,"u",{error:"quota"});
  assert.equal((await claim("cost_estimates","request_key_654321")).response.status,429);
});
