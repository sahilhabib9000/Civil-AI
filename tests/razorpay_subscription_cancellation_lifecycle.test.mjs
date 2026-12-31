import test from "node:test";
import assert from "node:assert/strict";
import { handleSubscriptionWebhookEvent } from "../worker/razorpay-subscriptions.js";

class LifecycleDb {
  constructor() {
    this.subscription={id:"local-1",user_id:"user-1",plan_id:"individual",provider_plan_id:"plan_test_1"};
    this.events=new Set(); this.entitlements=new Map(); this.receipts=new Map(); this.lastEventCreatedAt=null; this.updated=null;
  }
  prepare(sql) {
    const db=this; let values=[];
    return { bind(...args){values=args;return this;},
      async first(){
        if(sql.includes("FROM razorpay_subscriptions WHERE provider_subscription_id")) return {...db.subscription,last_event_created_at:db.lastEventCreatedAt};
        if(sql.includes("FROM webhook_events")) return db.events.has(values[0])?{event_id:values[0]}:null;
        if(sql.includes("FROM subscription_payment_receipts WHERE provider_payment_id")) return db.receipts.get(values[0]) || null;
        if(sql.includes("SELECT email FROM users WHERE id = ?")) return {email:"customer@example.test"};
        throw new Error("Unexpected first query "+sql);
      },
      async run(){
        if(sql.includes("INSERT OR IGNORE INTO premium_entitlements")){
          const ref=values[4]; if(!db.entitlements.has(ref))db.entitlements.set(ref,{user_id:values[1],starts_at:values[2],expires_at:values[3],plan_id:values[6]});
          return {meta:{changes:1}};
        }
        if(sql.includes("UPDATE razorpay_subscriptions SET status")){
          const incoming=values[6]; if(db.lastEventCreatedAt===null||incoming>=db.lastEventCreatedAt){db.updated={status:values[0],cancel_at_cycle_end:values[4],current_end:values[3]};db.lastEventCreatedAt=incoming;return {meta:{changes:1}};}
          return {meta:{changes:0}};
        }
        if(sql.includes("INSERT OR IGNORE INTO subscription_payment_receipts")){
          const receipt={receipt_number:values[1],amount_minor:values[6],currency:"INR",captured_at:values[10],cycle_start:values[8],cycle_end:values[9]};
          db.receipts.set(values[4],receipt);return {meta:{changes:1}};
        }
        if(sql.includes("INSERT OR IGNORE INTO billing_email_outbox")) return {meta:{changes:1}};
        if(sql.includes("INSERT OR IGNORE INTO webhook_events")){
          const id=values[0],had=db.events.has(id);db.events.add(id);return {meta:{changes:had?0:1}};
        }
        throw new Error("Unexpected run query "+sql);
      }
    };
  }
}
function event(type,{id,created_at,status="active",cancelAtCycleEnd=false,payment}={}){
 return {id,created_at,event:type,payload:{subscription:{entity:{id:"sub_test_1",status,current_start:1800000000,current_end:1802592000,cancel_at_cycle_end:cancelAtCycleEnd}},...(payment?{payment:{entity:payment}}:{})}};
}
const capturedPayment=(id)=>({id,status:"captured",subscription_id:"sub_test_1",amount:59900,currency:"INR"});

test("scheduled cancellation preserves an already-paid entitlement until its recorded expiry",async()=>{
 const db=new LifecycleDb();
 await handleSubscriptionWebhookEvent(db,event("subscription.charged",{id:"evt_paid",created_at:1800000000,payment:capturedPayment("pay_paid")}));
 assert.equal(db.entitlements.size,1);
 const paidEntitlement=db.entitlements.get("pay_paid");
 assert.equal(paidEntitlement.expires_at,1802592000);
 const result=await handleSubscriptionWebhookEvent(db,event("subscription.cancelled",{id:"evt_cancel",created_at:1800000100,status:"cancelled",cancelAtCycleEnd:true}));
 assert.equal(result.status,"cancelled"); assert.equal(db.updated.cancel_at_cycle_end,1); assert.equal(db.entitlements.size,1);
 assert.equal(db.entitlements.get("pay_paid").expires_at,paidEntitlement.expires_at);
});
test("completed subscriptions do not grant a new Premium entitlement",async()=>{
 const db=new LifecycleDb();
 const result=await handleSubscriptionWebhookEvent(db,event("subscription.completed",{id:"evt_completed",created_at:1800000200,status:"completed"}));
 assert.equal(result.status,"completed"); assert.equal(db.entitlements.size,0);
});
test("duplicate cancellation webhooks are idempotent",async()=>{
 const db=new LifecycleDb(), message=event("subscription.cancelled",{id:"evt_cancel_duplicate",created_at:1800000300,status:"cancelled",cancelAtCycleEnd:true});
 await handleSubscriptionWebhookEvent(db,message); const replay=await handleSubscriptionWebhookEvent(db,message);
 assert.equal(replay.duplicate,true); assert.equal(db.events.size,1);
});
test("cancellation event alone cannot grant Premium entitlement",async()=>{
 const db=new LifecycleDb();
 const result=await handleSubscriptionWebhookEvent(db,event("subscription.cancelled",{id:"evt_cancel_no_charge",created_at:1800000400,status:"cancelled",cancelAtCycleEnd:true}));
 assert.equal(result.status,"cancelled"); assert.equal(db.entitlements.size,0);
});
test("a stale captured-charge webhook cannot resurrect a cancelled subscription",async()=>{
 const db=new LifecycleDb();
 await handleSubscriptionWebhookEvent(db,event("subscription.cancelled",{id:"evt_cancel_first",created_at:1800000500,status:"cancelled",cancelAtCycleEnd:true}));
 const stale=await handleSubscriptionWebhookEvent(db,event("subscription.charged",{id:"evt_old_charge",created_at:1800000499,payment:capturedPayment("pay_stale")}));
 assert.equal(stale.ignored,true); assert.equal(stale.reason,"stale_event"); assert.equal(db.entitlements.size,0);
});
test("a failed renewal marks the subscription halted without granting another entitlement",async()=>{
 const db=new LifecycleDb();
 await handleSubscriptionWebhookEvent(db,event("subscription.charged",{id:"evt_initial_charge",created_at:1800000000,payment:capturedPayment("pay_initial")}));
 const initialExpiry=db.entitlements.get("pay_initial").expires_at;
 const result=await handleSubscriptionWebhookEvent(db,event("subscription.halted",{id:"evt_renewal_halted",created_at:1802592100,status:"halted"}));
 assert.equal(result.status,"halted"); assert.equal(db.updated.status,"halted");
 assert.equal(db.entitlements.size,1);
 assert.equal(db.entitlements.get("pay_initial").expires_at,initialExpiry);
});
test("a later verified captured renewal creates a separate entitlement",async()=>{
 const db=new LifecycleDb();
 await handleSubscriptionWebhookEvent(db,event("subscription.halted",{id:"evt_halted_first",created_at:1802592000,status:"halted"}));
 const result=await handleSubscriptionWebhookEvent(db,event("subscription.charged",{id:"evt_renewal_paid",created_at:1802592100,payment:capturedPayment("pay_renewal")}));
 assert.equal(result.status,"active");
 assert.equal(db.entitlements.size,1);
 assert.equal(db.entitlements.has("pay_renewal"),true);
});
