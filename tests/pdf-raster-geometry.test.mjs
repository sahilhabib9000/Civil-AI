import assert from "node:assert/strict";
import {candidatesFromRaster,candidateBoq} from "../pdf-raster-geometry.mjs";
const width=180,height=140,data=new Uint8ClampedArray(width*height*4).fill(255);
function dot(x,y){const i=(y*width+x)*4;data[i]=data[i+1]=data[i+2]=0;}
for(let x=20;x<=120;x++){dot(x,20);dot(x,100)}
for(let y=20;y<=100;y++){dot(20,y);dot(120,y)}
const result=candidatesFromRaster({width,height,data});
assert.equal(result.rectangles.length,1);
const rows=candidateBoq(result.rectangles,0.05,1);
assert.equal(rows[0].quantity,20);assert.equal(rows[1].quantity,18);
assert.throws(()=>candidateBoq(result.rectangles,0));
console.log("Raster rectangle and quantity draft tests passed");
