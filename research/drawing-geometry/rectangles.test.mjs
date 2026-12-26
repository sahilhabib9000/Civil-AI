import test from "node:test";
import assert from "node:assert/strict";
import {detectRectangles} from "./rectangles.mjs";
const rect=(x,y,w,h)=>[
{x1:x,y1:y,x2:x+w,y2:y},{x1:x,y1:y+h,x2:x+w,y2:y+h},
{x1:x,y1:y,x2:x,y2:y+h},{x1:x+w,y1:y,x2:x+w,y2:y+h}];
test("closed rectangle is a review-required candidate",()=>{
const out=detectRectangles(rect(0,0,40,30));assert.equal(out.length,1);assert.equal(out[0].area,1200);assert.equal(out[0].reviewRequired,true);
});
test("open and diagonal lines are not closed rectangles",()=>{
assert.equal(detectRectangles(rect(0,0,40,30).slice(0,3)).length,0);
assert.equal(detectRectangles([{x1:0,y1:0,x2:40,y2:30}]).length,0);
});
test("invalid inputs are rejected",()=>{assert.throws(()=>detectRectangles(null));assert.throws(()=>detectRectangles([],{tolerance:5,minSize:10}));});
