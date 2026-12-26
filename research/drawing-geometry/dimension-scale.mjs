// Experimental scale proposal from explicit metric or architectural feet-inch labels.
// Coordinates must share the same rendered page pixel space. Never auto-approve.
export function parseArchitecturalLength(label) {
  if (typeof label !== "string") return null;
  const value = label.trim().replace(/[′’]/g,"'").replace(/[″”]/g,'"').replace(/\s+/g," ");
  const metric = value.match(/^(\d+(?:\.\d+)?)\s*(mm|cm|m)$/i);
  if (metric) return Number(metric[1]) * ({mm:0.001,cm:0.01,m:1}[metric[2].toLowerCase()]);
  const ftIn = value.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft|feet)(?:\s*-?\s*(\d+(?:\.\d+)?)\s*(?:\"|in|inch|inches)?)?$/i);
  if (!ftIn) return null;
  const feet=Number(ftIn[1]), inches=Number(ftIn[2]||0);
  if (inches>=12 || feet<0 || inches<0) return null;
  return feet*0.3048+inches*0.0254;
}
export function proposeScale(dimensions, {relativeTolerance=0.05}={}) {
  if (!Array.isArray(dimensions) || !Number.isFinite(relativeTolerance) || relativeTolerance < 0 || relativeTolerance > 0.1) throw new Error("Invalid input");
  const candidates=[];
  for (const d of dimensions) {
    if (!d || typeof d.label !== "string" || !Array.isArray(d.line) || d.line.length !== 4 || !d.line.every(Number.isFinite)) continue;
    const metres=parseArchitecturalLength(d.label);
    if (!(metres>0)) continue;
    const [x1,y1,x2,y2]=d.line, pixels=Math.hypot(x2-x1,y2-y1);
    if (pixels<20) continue;
    candidates.push({metresPerPixel:metres/pixels,label:d.label});
  }
  if (!candidates.length) return {status:"manual_required",candidates};
  const sorted=candidates.map(c=>c.metresPerPixel).sort((a,b)=>a-b);
  const mid=Math.floor(sorted.length/2);
  const median=sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
  if (candidates.some(c=>Math.abs(c.metresPerPixel-median)/median>relativeTolerance)) return {status:"conflict",candidates};
  return {status:"review_required",metresPerPixel:median,candidates};
}
