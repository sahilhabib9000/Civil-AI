import {proposeScale} from './dimension-scale.mjs';
// Conservative proximity matching. OCR boxes and segments must be in canvas pixels.
export function matchDimensions(words,segments) {
 const matches=[];
 for(const w of words||[]){
  if(!w || typeof w.text!=='string' || !(w.confidence>=80)) continue;
  const label=w.text.trim();
  if(!/^\d+(?:\.\d+)?(?:mm|cm|m)$/i.test(label)) continue;
  const b=w.bbox;
  if(!b || ![b.x0,b.y0,b.x1,b.y1].every(Number.isFinite)) continue;
  const cx=(b.x0+b.x1)/2,cy=(b.y0+b.y1)/2;
  const candidates=[];
  for(const s of segments||[]){
   if(!s || ![s.x1,s.y1,s.x2,s.y2].every(Number.isFinite)) continue;
   const dx=s.x2-s.x1,dy=s.y2-s.y1,len=Math.hypot(dx,dy);
   if(len<30 || (Math.abs(dx)>2 && Math.abs(dy)>2)) continue;
   const t=((cx-s.x1)*dx+(cy-s.y1)*dy)/(len*len);
   if(t<0.15||t>0.85) continue;
   const dist=Math.hypot(cx-s.x1-t*dx,cy-s.y1-t*dy);
   if(dist<=Math.max(12,Math.min(35,(b.y1-b.y0)*2))) candidates.push({dist,line:[s.x1,s.y1,s.x2,s.y2]});
  }
  candidates.sort((a,b)=>a.dist-b.dist);
  if(!candidates.length || (candidates[1] && candidates[1].dist-candidates[0].dist<8)) continue;
  matches.push({label,line:candidates[0].line});
 }
 const scale=proposeScale(matches);
 return {matches,...scale};
}
