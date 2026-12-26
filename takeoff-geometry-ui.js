import {matchDimensions} from "./research/drawing-geometry/ocr-line-match.mjs";
import { candidatesFromRaster, candidateBoq } from "./pdf-raster-geometry.mjs";
import { calibrateDrawingScale, measureLine, polygonArea, extractDimensionLabels, generateBoqSuggestions } from "./takeoff-geometry.js";
const output=document.getElementById("takeoffOcrPagesResult");
function downloadCsv(rows){
 const cell=v=>'"'+String(v??"").replace(/"/g,'""')+'"';
 const csv=rows.map(row=>row.map(cell).join(",")).join("\r\n");
 const url=URL.createObjectURL(new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"}));
 const a=document.createElement("a");a.href=url;a.download="civil-ai-drawing-boq-draft.csv";a.click();URL.revokeObjectURL(url);
}
function install(card){
 if(card.dataset.geometryReady==="true")return;
 const canvas=card.querySelector("canvas");const textArea=card.querySelector("textarea");
 if(!canvas||!textArea)return;
 card.dataset.geometryReady="true";
 const panel=document.createElement("div");panel.className="item";panel.style.marginTop="10px";
 panel.innerHTML='<strong>Scale calibration & drawing measurements</strong><p class="muted">Click points on the drawing preview. Calibrate with a known printed dimension before measuring. OCR-derived dimensions and BOQ rows remain review drafts.</p><div class="grid"><div class="field"><label>Known distance</label><input type="number" min="0.001" step="any" value="5" data-known-length></div><div class="field"><label>Unit</label><select data-known-unit><option value="m">m</option><option value="mm">mm</option><option value="cm">cm</option><option value="ft">ft</option><option value="in">in</option></select></div></div><div class="grid"><button type="button" data-mode="calibrate">Calibrate scale (2 clicks)</button><button type="button" data-mode="line">Measure line (2 clicks)</button><button type="button" data-mode="area">Measure area (3+ clicks)</button><button type="button" data-finish-area>Finish area</button></div><div class="grid"><button type="button" data-raster>Detect drawing geometry</button><button type="button" data-raster-boq>Generate geometry quantity draft</button></div><div data-raster-result class="result"></div><div class="grid"><button type="button" data-extract>Extract dimension labels from OCR</button><button type="button" data-boq>Generate BOQ quantity draft</button></div><p class="muted" data-status>Scale not calibrated. Select a mode above.</p><div data-measures class="result"></div><div data-dimensions class="result"></div><div data-boq-list class="result"></div><button type="button" data-add-boq hidden>Add draft rows to BOQ Generator</button><button type="button" data-export hidden>Export BOQ draft CSV</button>';
 card.append(panel);
 const auto=document.createElement("button");auto.type="button";auto.textContent="Propose scale and geometry BOQ from OCR";panel.prepend(auto);
 const autoStatus=document.createElement("p");autoStatus.className="muted";auto.after(autoStatus);
 auto.addEventListener("click",async()=>{
  auto.disabled=true;scale=null;boqRows=[];exportButton.hidden=true;addBoqButton.hidden=true;
  try{
   if(!window.Tesseract?.recognize)throw new Error("OCR engine unavailable. Use manual calibration.");
   autoStatus.textContent="Reading dimension labels…";
   const {data}=await window.Tesseract.recognize(canvas,"eng");
   const geometry=candidatesFromRaster(canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height));
   const result=matchDimensions(data.words||[],geometry.segments);
   if(result.status!=="review_required" || result.matches.length<2)throw new Error("Insufficient consistent dimension matches. Use manual calibration.");
   scale={metresPerPixel:result.metresPerPixel};raster=geometry;
   const page=Number(card.querySelector("strong").textContent.match(/\d+/)?.[0]||1);
   boqRows=candidateBoq(raster.rectangles,scale.metresPerPixel,page);
   autoStatus.textContent="Proposed scale: "+scale.metresPerPixel.toPrecision(5)+" m/pixel from "+result.matches.length+" matches. Check scale, boundaries and overlaps before adding.";
   panel.querySelector("[data-boq-list]").textContent=boqRows.map(x=>x.description+": "+x.quantity+" "+x.unit+" · REVIEW REQUIRED").join("\n");
   exportButton.hidden=!boqRows.length;addBoqButton.hidden=!boqRows.length;
  }catch(e){autoStatus.textContent=e.message}finally{auto.disabled=false}
 });
 const status=panel.querySelector("[data-status]"),measures=panel.querySelector("[data-measures]"),dimensionsBox=panel.querySelector("[data-dimensions]"),boqBox=panel.querySelector("[data-boq-list]"),known=panel.querySelector("[data-known-length]"),unit=panel.querySelector("[data-known-unit]"),exportButton=panel.querySelector("[data-export]");
 const addBoqButton=panel.querySelector("[data-add-boq]");
 let mode="",points=[],scale=null,dimensionRows=[],boqRows=[],measureRows=[],raster=null;
 const rasterBox=panel.querySelector("[data-raster-result]");
 panel.querySelector("[data-raster]").addEventListener("click",()=>{
  try{
   const ctx=canvas.getContext("2d");
   raster=candidatesFromRaster(ctx.getImageData(0,0,canvas.width,canvas.height));
   rasterBox.textContent=raster.rectangles.length+" rectangle candidates from "+raster.segments.length+" line segments. Includes possible borders and overlapping shapes; not classified rooms."+(raster.truncated?" Results capped.":"");
  }catch(e){raster=null;rasterBox.textContent=e.message}
 });
 panel.querySelector("[data-raster-boq]").addEventListener("click",()=>{
  try{
   if(!raster)throw new Error("Detect geometry first.");
   if(!scale)throw new Error("Calibrate scale first.");
   const page=Number(card.querySelector("strong").textContent.match(/\d+/)?.[0]||1);
   boqRows=candidateBoq(raster.rectangles,scale.metresPerPixel,page);
   boqBox.textContent=boqRows.map(x=>x.description+": "+x.quantity+" "+x.unit+" · REVIEW REQUIRED").join("\n");
   exportButton.hidden=!boqRows.length;addBoqButton.hidden=!boqRows.length;
   note("Geometry quantity draft prepared. Check overlaps and scope before adding.");
  }catch(e){note(e.message)}
 });
 function note(message){status.textContent=message}
 panel.querySelectorAll("[data-mode]").forEach(button=>button.addEventListener("click",()=>{mode=button.dataset.mode;points=[];note(mode==="calibrate"?"Click the two ends of a known printed dimension.":mode==="line"?"Click the two endpoints to measure a line.":"Click at least three polygon corners, then Finish area.")}));
 canvas.style.cursor="crosshair";
 canvas.addEventListener("click",event=>{
  if(!mode)return;
  const rect=canvas.getBoundingClientRect(),point={x:(event.clientX-rect.left)*canvas.width/rect.width,y:(event.clientY-rect.top)*canvas.height/rect.height};
  points.push(point);
  if(mode==="calibrate"&&points.length===2){
   try{scale=calibrateDrawingScale(points[0],points[1],Number(known.value),unit.value);note("Scale calibrated: "+scale.metresPerPixel.toPrecision(5)+" m per preview pixel. Calibrate each page separately.");}
   catch(error){note(error.message)}
   mode="";points=[];
  }else if(mode==="line"&&points.length===2){
   try{const result=measureLine(points[0],points[1],scale);measureRows.push({page_number:Number(card.querySelector("strong").textContent.match(/\d+/)?.[0]||1),description:"Measured line "+(measureRows.length+1),quantity:Number(result.metres.toFixed(3)),unit:"m",source:"calibrated_geometry",review_required:true});renderMeasures();note("Line length: "+result.metres.toFixed(3)+" m. Verify endpoints.");}
   catch(error){note(error.message)}
   mode="";points=[];
  }else if(mode==="area")note(points.length+" polygon point(s) selected.");
 });
 function renderMeasures(){measures.textContent=measureRows.map(x=>x.description+": "+x.quantity+" "+x.unit+" (review required)").join("\n")||"No geometry measurements yet."}
 panel.querySelector("[data-finish-area]").addEventListener("click",()=>{
  try{
   const result=polygonArea(points,scale),page=Number(card.querySelector("strong").textContent.match(/\d+/)?.[0]||1);
   measureRows.push({page_number:page,description:"Measured polygon area "+(measureRows.length+1),quantity:Number(result.squareMetres.toFixed(3)),unit:"m²",source:"calibrated_geometry",review_required:true});
   renderMeasures();note("Polygon area: "+result.squareMetres.toFixed(3)+" m². Verify boundary.");points=[];mode="";
  }catch(error){note(error.message)}
 });
 panel.querySelector("[data-extract]").addEventListener("click",()=>{
  dimensionRows=extractDimensionLabels(textArea.value,Number(card.querySelector("strong").textContent.match(/\d+/)?.[0]||1),Number(card.querySelector("p.muted")?.textContent.match(/(\d+)%/)?.[1]||0));
  dimensionsBox.textContent=dimensionRows.length?dimensionRows.map(x=>x.width_m+" × "+x.length_m+" m = "+x.area_m2+" m² (OCR suggestion; verify)").join("\n"):"No supported metric or feet-inch width × length labels found. Check OCR text and drawing.";
  note(dimensionRows.length+" dimension label(s) extracted as review-required suggestions.");
 });
 panel.querySelector("[data-boq]").addEventListener("click",()=>{
  if(!dimensionRows.length){note("Extract dimension labels first.");return}
  boqRows=generateBoqSuggestions(dimensionRows).concat(measureRows);
  boqBox.textContent=boqRows.map(x=>"Page "+x.page_number+" · "+x.description+": "+x.quantity+" "+x.unit+" · REVIEW REQUIRED").join("\n");
  exportButton.hidden=!boqRows.length;addBoqButton.hidden=!boqRows.length;note(boqRows.length+" draft quantity row(s) prepared. No wall, slab, concrete or reinforcement quantity is inferred without its required section/detail inputs.");
 });
 addBoqButton.addEventListener("click",()=>{
  const rows=document.getElementById("boqRows");
  for(const item of boqRows){
   if(rows.querySelectorAll(".item").length>=100){note("BOQ Generator limit reached (100 rows). Remaining draft rows were not added.");break}
   window.addBoqRow();
   const row=rows.lastElementChild;
   row.querySelector('[data-k="description"]').value=item.description;
   row.querySelector('[data-k="quantity"]').value=String(item.quantity);
   row.querySelector('[data-k="unit"]').value=item.unit;
   row.querySelector('[data-k="rate"]').value="0";
  }
  document.querySelector('[data-tab="boq"]').click();
  document.getElementById("boq").scrollIntoView({behavior:"smooth",block:"start"});
  note("Draft rows copied into BOQ Generator with rate 0. Enter actual rates and verify every quantity before generating the priced BOQ.");
 });
 exportButton.addEventListener("click",()=>downloadCsv([["Page","Description","Quantity","Unit","Source","Review Required"],...boqRows.map(x=>[x.page_number,x.description,x.quantity,x.unit,x.source,"YES"])]));
}
const observer=new MutationObserver(()=>output.querySelectorAll(".item").forEach(install));
observer.observe(output,{childList:true,subtree:true});
output.querySelectorAll(".item").forEach(install);
