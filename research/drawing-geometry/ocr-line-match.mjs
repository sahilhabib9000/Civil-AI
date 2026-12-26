import {proposeScale,parseArchitecturalLength} from './dimension-scale.mjs';
// OCR words and candidate lines must share the same rendered canvas pixel coordinates.
// Feet-inch OCR is often split across multiple words (e.g. 34, ', -, 0, ").
function collectLabels(words) {
 const result=[];
 for(let i=0;i<(words||[]).length;i++){
  const w=words[i]; if(!w || !(w.confidence>=80) || typeof w.text!=='string') continue;
  const raw=w.text.trim();
  if(parseArchitecturalLength(raw)>0){result.push({label:raw,box:w.bbox,confidence:w.confidence});continue;}
  const parts=[w]; let joined=raw;
  for(let j=i+1;j<Math.min(words.length,i+6);j++){
   const next=words[j]; if(!next || !(next.confidence>=80) || typeof next.text!=='string') break;
   if(w.bbox && next.bbox && Math.abs(((next.bbox.y0+next.bbox.y1)/2)-((w.bbox.y0+w.bbox.y1)/2))>Math.max(14,(w.bbox.y1-w.bbox.y0)*1.8)) break;
   joined+=next.text.trim(); parts.push(next);
   if(parseArchitecturalLength(joined)>0){
    const boxes=parts.map(p=>p.bbox).filter(Boolean);
    const box=boxes.length?{x0:Math.min(...boxes.map(b=>b.x0)),y0:Math.min(...boxes.map(b=>b.y0)),x1:Math.max(...boxes.map(b=>b.x1)),y1:Math.max(...boxes.map(b=>b.y1))}:null;
    result.push({label:joined,box,confidence:Math.min(...parts.map(p=>p.confidence))}); i=j; break;
   }
  }
 }
 return result;
}
export function matchDimensions(words,segments) {
 const matches=[];
 for(const w of collectLabels(words)){
  const metres=parseArchitecturalLength(w.label),b=w.box;
  if(!(metres>0)||!b||![b.x0,b.y0,b.x1,b.y1].every(Number.isFinite)) continue;
  const cx=(b.x0+b.x1)/2,cy=(b.y0+b.y1)/2,candidates=[];
  for(const s of segments||[]){
   if(!s||![s.x1,s.y1,s.x2,s.y2].every(Number.isFinite)) continue;
   const dx=s.x2-s.x1,dy=s.y2-s.y1,len=Math.hypot(dx,dy);
   if(len<30||(Math.abs(dx)>2&&Math.abs(dy)>2)) continue;
   const t=((cx-s.x1)*dx+(cy-s.y1)*dy)/(len*len); if(t<0.15||t>0.85) continue;
   const dist=Math.hypot(cx-s.x1-t*dx,cy-s.y1-t*dy);
   if(dist<=Math.max(12,Math.min(35,(b.y1-b.y0)*2))) candidates.push({dist,line:[s.x1,s.y1,s.x2,s.y2]});
  }
  candidates.sort((a,b)=>a.dist-b.dist);
  if(!candidates.length||(candidates[1]&&candidates[1].dist-candidates[0].dist<8)) continue;
  matches.push({label:w.label,line:candidates[0].line,confidence:w.confidence});
 }
 const scale=proposeScale(matches);
 return {matches,...scale};
}
