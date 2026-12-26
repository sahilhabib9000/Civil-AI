/**
 * Local drawing takeoff helpers. No drawing bytes leave the browser.
 * Dimension-label extraction is a suggestion engine, not a substitute for geometry review.
 */
export function calibrateDrawingScale(pointA, pointB, realLength, unit = "m") {
  const pixels = distance(pointA, pointB);
  const length = Number(realLength);
  if (!Number.isFinite(pixels) || pixels <= 0 || !Number.isFinite(length) || length <= 0) {
    throw new Error("Choose two different calibration points and enter a positive known length.");
  }
  if (!["m","mm","cm","ft","in"].includes(unit)) throw new Error("Unsupported calibration unit.");
  const metres = unit === "mm" ? length / 1000 : unit === "cm" ? length / 100 : unit === "ft" ? length * 0.3048 : unit === "in" ? length * 0.0254 : length;
  return { metresPerPixel: metres / pixels, pixelsPerMetre: pixels / metres, source: "user_calibrated", unit: "m" };
}
export function distance(a, b) {
  if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) {
    throw new Error("Measurement points must have finite x/y coordinates.");
  }
  return Math.hypot(b.x - a.x, b.y - a.y);
}
export function measureLine(a, b, scale) {
  if (!scale || !Number.isFinite(scale.metresPerPixel) || scale.metresPerPixel <= 0) throw new Error("Calibrate the drawing scale before measuring.");
  return { metres: distance(a, b) * scale.metresPerPixel, unit: "m", method: "calibrated_pixel_distance" };
}
export function polygonArea(points, scale) {
  if (!Array.isArray(points) || points.length < 3) throw new Error("An area measurement needs at least three points.");
  if (!scale || !Number.isFinite(scale.metresPerPixel) || scale.metresPerPixel <= 0) throw new Error("Calibrate the drawing scale before measuring.");
  let twiceArea = 0;
  for (let i = 0; i < points.length; i++) {
    const current = points[i], next = points[(i + 1) % points.length];
    if (![current?.x, current?.y, next?.x, next?.y].every(Number.isFinite)) throw new Error("Area points must have finite x/y coordinates.");
    twiceArea += current.x * next.y - next.x * current.y;
  }
  return { squareMetres: Math.abs(twiceArea) / 2 * scale.metresPerPixel ** 2, unit: "m²", method: "calibrated_polygon_area" };
}
export function parseArchitecturalLengthToMetres(label) {
  if (typeof label !== "string") return null;
  const value=label.trim().replace(/[′’]/g,"'").replace(/[″”]/g,'"').replace(/\s+/g," ");
  const metric=value.match(/^(\d+(?:\.\d+)?)\s*(mm|cm|m)$/i);
  if(metric) return Number(metric[1])*({mm:0.001,cm:0.01,m:1}[metric[2].toLowerCase()]);
  const ftIn=value.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft|feet)(?:\s*-?\s*(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)?)?$/i);
  if(!ftIn) return null;
  const feet=Number(ftIn[1]),inches=Number(ftIn[2]||0);
  if(inches>=12) return null;
  return feet*0.3048+inches*0.0254;
}
export function extractDimensionLabels(text, pageNumber = 1, ocrConfidence = null) {
  const source = String(text || "").replace(/[×*]/g, "x").replace(/,/g, ".");
  // A number may omit its unit only when the paired metric value supplies it.
  // Feet-inch values remain explicitly marked so bare architectural numbers are never guessed.
  const number = "\\d{1,4}(?:\\.\\d{1,3})?";
  const feet = number + "\\s*(?:'|ft|feet)(?:\\s*-?\\s*\\d{1,2}(?:\\.\\d+)?\\s*(?:\\"|in|inch|inches)?)?";
  const metric = number + "\\s*(?:mm|cm|m|met(?:er|re)s?)?";
  const pairPattern = new RegExp("(" + feet + "|" + metric + ")\\s*x\\s*(" + feet + "|" + metric + ")", "gi");
  const metricUnit = /\\s*(mm|cm|m|met(?:er|re)s?)$/i;
  const found = [];
  for (const match of source.matchAll(pairPattern)) {
    let left = match[1].trim(), right = match[2].trim();
    const leftMetric = metricUnit.test(left), rightMetric = metricUnit.test(right);
    const leftFeet = /(?:'|ft|feet)/i.test(left), rightFeet = /(?:'|ft|feet)/i.test(right);
    // Only metric pairs may inherit a missing unit; never mix metric and imperial.
    if (leftFeet || rightFeet) {
      if (!(leftFeet && rightFeet)) continue;
    } else {
      if (!leftMetric && !rightMetric) continue;
      if (leftMetric && !rightMetric) right += " " + left.match(metricUnit)[1];
      if (rightMetric && !leftMetric) left += " " + right.match(metricUnit)[1];
    }
    const width = parseArchitecturalLengthToMetres(left), length = parseArchitecturalLengthToMetres(right);
    if (!(width > 0 && length > 0 && width <= 500 && length <= 500)) continue;
    const key = width.toFixed(3) + "x" + length.toFixed(3);
    if (found.some(item => item.key === key)) continue;
    found.push({
      key, page_number: pageNumber, width_m: width, length_m: length,
      area_m2: width * length, perimeter_m: 2 * (width + length),
      source_text: match[0].trim(), ocr_confidence: Number.isFinite(Number(ocrConfidence)) ? Number(ocrConfidence) : null,
      method: "ocr_dimension_label", review_required: true
    });
  }
  return found;
}
export function generateBoqSuggestions(dimensions) {
  if (!Array.isArray(dimensions)) throw new Error("Dimension records must be an array.");
  return dimensions.flatMap((item, index) => {
    if (!(Number(item.width_m) > 0 && Number(item.length_m) > 0)) return [];
    const area = Number(item.width_m) * Number(item.length_m);
    const perimeter = 2 * (Number(item.width_m) + Number(item.length_m));
    const page = Number.isInteger(item.page_number) && item.page_number > 0 ? item.page_number : 1;
    const label = "Dimension-derived space " + (index + 1);
    return [
      { page_number: page, description: label + " — floor area (verify finish scope)", quantity: Number(area.toFixed(3)), unit: "m²", source: "ocr_dimension_label", review_required: true },
      { page_number: page, description: label + " — perimeter (verify wall boundary)", quantity: Number(perimeter.toFixed(3)), unit: "m", source: "ocr_dimension_label", review_required: true }
    ];
  });
}
