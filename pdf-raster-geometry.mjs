// Raster line extraction for rendered PDF previews. Only axis-aligned dark strokes.
import { detectRectangles } from "./research/drawing-geometry/rectangles.mjs";
export function extractRasterSegments({data,width,height}, {minLength=24, stride=2, maxSegments=120}={}) {
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||data.length!==width*height*4) throw new Error("Invalid raster");
  const dark=(x,y)=>{const i=(y*width+x)*4;return data[i+3]>128 && (data[i]+data[i+1]+data[i+2])/3<105};
  const segments=[];
  function scan(horizontal){
    const outer=horizontal?height:width, inner=horizontal?width:height;
    let previous=[];
    for(let a=0;a<outer;a+=stride){
      const current=[];let start=-1;
      for(let b=0;b<=inner;b++){
        const on=b<inner&&(horizontal?dark(b,a):dark(a,b));
        if(on&&start<0)start=b;
        if(!on&&start>=0){
          const end=b-1;
          if(end-start>=minLength){
            const match=previous.find(p=>Math.abs(p.start-start)<=stride&&Math.abs(p.end-end)<=stride);
            if(match){current.push(match)}
            else{
              const seg=horizontal?{x1:start,y1:a,x2:end,y2:a}:{x1:a,y1:start,x2:a,y2:end};
              const item={start,end,seg};current.push(item);segments.push(seg);
              if(segments.length>maxSegments)throw new Error("Too many lines for this prototype. Use a cropped or simpler drawing.");
            }
          }
          start=-1;
        }
      }
      previous=current;
    }
  }
  scan(true);scan(false);return segments;
}
export function candidatesFromRaster(image){
  const segments=extractRasterSegments(image);
  const rectangles=detectRectangles(segments,{tolerance:2,minSize:24,maxSegments:120});
  return {segments,rectangles:rectangles.slice(0,100),truncated:rectangles.length>100};
}
export function candidateBoq(rectangles,metresPerPixel,page=1){
  if(!Number.isFinite(metresPerPixel)||metresPerPixel<=0)throw new Error("Calibrate the page scale first.");
  const round=n=>Number(n.toFixed(3));
  return rectangles.flatMap((r,i)=>[
    {page_number:page,description:"Geometry candidate "+(i+1)+" — plan area (verify scope)",quantity:round(r.area*metresPerPixel**2),unit:"m²",source:"raster_geometry",review_required:true},
    {page_number:page,description:"Geometry candidate "+(i+1)+" — perimeter (verify boundary)",quantity:round(2*(r.width+r.height)*metresPerPixel),unit:"m",source:"raster_geometry",review_required:true}
  ]);
}
