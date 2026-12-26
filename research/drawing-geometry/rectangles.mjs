// Experimental: axis-aligned closed rectangles from normalized drawing segments.
// Coordinates are in one page coordinate system. Candidates are NOT classified rooms.
export function detectRectangles(segments, { tolerance = 1, minSize = 10, maxSegments = 250 } = {}) {
  if (!Array.isArray(segments) || segments.length > maxSegments ||
      !Number.isFinite(tolerance) || tolerance < 0 ||
      !Number.isFinite(minSize) || minSize <= 2 * tolerance) throw new Error("Invalid geometry input");
  const h = [], v = [];
  for (const s of segments) {
    if (!s || ![s.x1,s.y1,s.x2,s.y2].every(Number.isFinite)) continue;
    if (Math.abs(s.y2-s.y1) <= tolerance && Math.abs(s.x2-s.x1) >= minSize)
      h.push({ y:(s.y1+s.y2)/2, a:Math.min(s.x1,s.x2), b:Math.max(s.x1,s.x2) });
    else if (Math.abs(s.x2-s.x1) <= tolerance && Math.abs(s.y2-s.y1) >= minSize)
      v.push({ x:(s.x1+s.x2)/2, a:Math.min(s.y1,s.y2), b:Math.max(s.y1,s.y2) });
  }
  const covers = (s,a,b) => s.a <= a+tolerance && s.b >= b-tolerance;
  const result = [], seen = new Set();
  for (let i=0;i<h.length;i++) for (let j=i+1;j<h.length;j++) {
    const top = Math.min(h[i].y,h[j].y), bottom = Math.max(h[i].y,h[j].y);
    if (bottom-top < minSize) continue;
    const sides = v.filter(s=>covers(s,top,bottom) && covers(h[i],s.x,s.x) && covers(h[j],s.x,s.x)).sort((a,b)=>a.x-b.x);
    for (let k=0;k<sides.length;k++) for (let l=k+1;l<sides.length;l++) {
      const left=sides[k].x, right=sides[l].x;
      if (right-left < minSize) continue;
      const key=[left,top,right,bottom].map(n=>n.toFixed(3)).join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({left,top,right,bottom,width:right-left,height:bottom-top,
        area:(right-left)*(bottom-top), reviewRequired:true, kind:"rectangle_candidate"});
    }
  }
  return result;
}
