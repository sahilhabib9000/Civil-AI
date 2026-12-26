// Experimental: propose scale from explicit dimension labels and matched line endpoints.
// Coordinates must share the same rendered page pixel space. Never auto-approve.
export function proposeScale(dimensions, {relativeTolerance=0.05}={}) {
  if (!Array.isArray(dimensions) || !Number.isFinite(relativeTolerance) || relativeTolerance < 0 || relativeTolerance > 0.1) throw new Error("Invalid input");
  const candidates=[];
  for (const d of dimensions) {
    if (!d || typeof d.label !== "string" || !Array.isArray(d.line) || d.line.length !== 4 || !d.line.every(Number.isFinite)) continue;
    const m=d.label.trim().match(/^(\d+(?:\.\d+)?)\s*(mm|cm|m)$/i);
    if (!m) continue;
    const metres=Number(m[1])*({mm:0.001,cm:0.01,m:1}[m[2].toLowerCase()]);
    const [x1,y1,x2,y2]=d.line, pixels=Math.hypot(x2-x1,y2-y1);
    if (!(metres>0 && pixels>=20)) continue;
    candidates.push({metresPerPixel:metres/pixels,label:d.label});
  }
  if (!candidates.length) return {status:"manual_required",candidates};
  const sorted=candidates.map(c=>c.metresPerPixel).sort((a,b)=>a-b);
  const mid=Math.floor(sorted.length/2);
  const median=sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
  if (candidates.some(c=>Math.abs(c.metresPerPixel-median)/median>relativeTolerance)) return {status:"conflict",candidates};
  return {status:"review_required",metresPerPixel:median,candidates};
}
