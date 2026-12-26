import assert from 'node:assert/strict';
import {matchDimensions} from './ocr-line-match.mjs';
const word=(text,x,y)=>({text,confidence:95,bbox:{x0:x-5,x1:x+5,y0:y-5,y1:y+5}});
const lines=[{x1:0,y1:20,x2:100,y2:20},{x1:0,y1:100,x2:200,y2:100}];
assert.equal(matchDimensions([word('5000mm',50,10),word('10m',100,90)],lines).metresPerPixel,0.05);
assert.equal(matchDimensions([word('5000mm',50,10),word('20m',100,90)],lines).status,'conflict');
assert.equal(matchDimensions([word('5000',50,10)],lines).status,'manual_required');
assert.equal(matchDimensions([word('5000mm',50,10)],[lines[0],lines[0]]).matches.length,0);
console.log('OCR matching tests passed');
