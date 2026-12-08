/**
 * Client-side parsing of georeferenced PDFs (OGC/Adobe Geospatial PDF).
 * Plain-JS port of survey-admin-react's src/utils/geoPdf.ts (the /water-zone
 * GeoPDF import) — same algorithm, so both apps read a GeoPDF identically.
 *
 * A GeoPDF stores its registration on the page's /VP (Viewport) array: each
 * entry has a /Measure dict of /Subtype /GEO with /GPTS (ground tie points,
 * lat/lon pairs) and /LPTS (the matching page-space tie points, normalized
 * 0..1). Layers come from the PDF's Optional Content Groups (OCGs).
 *
 * pdf.js exposes OCGs and page drawing operators but not the Measure /
 * Viewport dict, so pdf-lib (window.PDFLib, loaded as a classic script) is
 * used alongside it purely for that low-level dict lookup.
 */
import { getDocument, GlobalWorkerOptions, OPS } from '../node_modules/pdfjs-dist/legacy/build/pdf.mjs';

GlobalWorkerOptions.workerSrc = new URL('../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs', import.meta.url).href;

export class GeoPdfError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // 'NOT_GEOREFERENCED' | 'PARSE_FAILED'
    this.name = 'GeoPdfError';
  }
}

function toNumberArray(arr) {
  const { PDFNumber } = window.PDFLib;
  const out = [];
  for (let i = 0; i < arr.size(); i++) {
    const v = arr.lookup(i);
    if (v instanceof PDFNumber) out.push(v.asNumber());
  }
  return out;
}

async function extractViewportGeoreference(bytes, pageHeightPt, pageWidthPt) {
  const { PDFDocument, PDFName, PDFArray, PDFDict } = window.PDFLib;
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const page = doc.getPage(0);
  const vp = page.node.lookup(PDFName.of('VP'));
  if (!(vp instanceof PDFArray) || vp.size() === 0) {
    throw new GeoPdfError('NOT_GEOREFERENCED', 'This PDF has no embedded georeference (not a GeoPDF)');
  }

  const tiePoints = [];
  for (let i = 0; i < vp.size(); i++) {
    const vpEntry = vp.lookup(i);
    if (!(vpEntry instanceof PDFDict)) continue;
    const measure = vpEntry.lookup(PDFName.of('Measure'));
    if (!(measure instanceof PDFDict)) continue;
    const subtype = measure.lookup(PDFName.of('Subtype'));
    if (!(subtype instanceof PDFName) || subtype.asString() !== '/GEO') continue;

    const gpts = measure.lookup(PDFName.of('GPTS'));
    const lpts = measure.lookup(PDFName.of('LPTS'));
    if (!(gpts instanceof PDFArray) || !(lpts instanceof PDFArray)) continue;

    const gptsFlat = toNumberArray(gpts); // [lat0, lon0, lat1, lon1, ...]
    const lptsFlat = toNumberArray(lpts); // [x0, y0, x1, y1, ...] normalized 0..1
    const count = Math.min(gptsFlat.length, lptsFlat.length) / 2;
    for (let p = 0; p < count; p++) {
      // LPTS and the raw page-content operators both use PDF user space
      // (origin bottom-left, y-up), so no flip is needed here.
      tiePoints.push({
        px: lptsFlat[p * 2] * pageWidthPt,
        py: lptsFlat[p * 2 + 1] * pageHeightPt,
        lat: gptsFlat[p * 2],
        lon: gptsFlat[p * 2 + 1],
      });
    }
  }

  if (tiePoints.length < 2) {
    throw new GeoPdfError('NOT_GEOREFERENCED', 'This PDF has no embedded georeference (not a GeoPDF)');
  }
  console.log('[GeoPDF] raw tiePoints:', JSON.stringify(tiePoints));
  return tiePoints;
}

function solveLinearSystem(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    }
    if (Math.abs(M[pivot][col]) < 1e-10) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col] / M[col][col];
      for (let k = col; k <= n; k++) M[row][k] -= factor * M[col][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Least-squares affine (px,py) -> (lon,lat) from >=3 tie points, axis-aligned for exactly 2. */
export function buildAffineTransform(tiePoints) {
  if (tiePoints.length === 2) {
    const [p0, p1] = tiePoints;
    const dPx = p1.px - p0.px, dPy = p1.py - p0.py;
    const sx = Math.abs(dPx) > 1e-6 ? (p1.lon - p0.lon) / dPx : 0;
    const sy = Math.abs(dPy) > 1e-6 ? (p1.lat - p0.lat) / dPy : 0;
    return {
      toLonLat: (px, py) => [p0.lon + (px - p0.px) * sx, p0.lat + (py - p0.py) * sy],
      isAxisAligned: true,
    };
  }
  const ATA = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const ATb_lon = [0, 0, 0], ATb_lat = [0, 0, 0];
  for (const { px, py, lon, lat } of tiePoints) {
    const row = [px, py, 1];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) ATA[r][c] += row[r] * row[c];
      ATb_lon[r] += row[r] * lon;
      ATb_lat[r] += row[r] * lat;
    }
  }
  const lonC = solveLinearSystem(ATA, ATb_lon);
  const latC = solveLinearSystem(ATA, ATb_lat);
  if (!lonC || !latC) {
    throw new GeoPdfError('PARSE_FAILED', 'GeoPDF tie points are degenerate (collinear) and cannot be fit');
  }
  const [a, b, c] = lonC, [d, e, f] = latC;
  const scale = Math.max(Math.abs(a), Math.abs(e), 1e-9);
  return {
    toLonLat: (px, py) => [a * px + b * py + c, d * px + e * py + f],
    isAxisAligned: Math.abs(b) / scale < 1e-3 && Math.abs(d) / scale < 1e-3,
  };
}

async function renderPreviewImage(page, scale = 1.5, optionalContentConfigPromise) {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new GeoPdfError('PARSE_FAILED', 'Failed to create canvas context for preview render');
  await page.render({ canvasContext: ctx, viewport, canvas, optionalContentConfigPromise }).promise;
  return canvas.toDataURL('image/png');
}

// ---- operator walk (2D affine [a,b,c,d,e,f], PDF row-vector convention) ----
const IDENTITY = [1, 0, 0, 1, 0, 0];
function matMul(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}
function applyMat(m, x, y) {
  return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
}

// pdf.js constructPath args: [terminatingPaintOp, [flatBuffer], bbox];
// flatBuffer = opcode + operands (moveTo/lineTo 2, curveTo 6, closePath 0).
const DRAW_OP_MOVE_TO = 0;
const DRAW_OP_LINE_TO = 1;
const DRAW_OP_CURVE_TO = 2;
const DRAW_OP_CLOSE_PATH = 4;

function flattenCubicBezier(p0, p1, p2, p3, segments = 8) {
  const out = [];
  for (let s = 1; s <= segments; s++) {
    const t = s / segments, mt = 1 - t;
    const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
    out.push([
      a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
      a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
    ]);
  }
  return out;
}

const PAINT_END_PATH = 28; // clip-only path, never painted
const PAINT_FILL_OPS = new Set([22, 23, 24, 25, 26, 27]);
const PAINT_CLOSE_OPS = new Set([21, 26, 27]);
const OP_SET_FILL_RGB = 59;
const OP_SET_STROKE_RGB = 58;

function resolveOcgId(ocgRef) {
  if (!ocgRef || typeof ocgRef !== 'object') return null;
  if (ocgRef.id !== undefined && ocgRef.id !== null) return String(ocgRef.id);
  if (Array.isArray(ocgRef.ids) && ocgRef.ids.length > 0) return String(ocgRef.ids[0]);
  if (Array.isArray(ocgRef.expression)) {
    const stack = [...ocgRef.expression];
    while (stack.length) {
      const item = stack.shift();
      if (typeof item === 'string' && item !== 'And' && item !== 'Or' && item !== 'Not') return item;
      if (Array.isArray(item)) stack.push(...item);
    }
  }
  return null;
}

function walkOperators(fnArray, argsArray, transform, opts) {
  const mcStack = [];
  const currentOcg = () => {
    for (let i = mcStack.length - 1; i >= 0; i--) if (mcStack[i] !== null) return mcStack[i];
    return null;
  };
  const stateStack = [];
  let state = { ctm: IDENTITY };
  const discovered = new Set();
  const features = [];
  let featureSeq = 0;

  const emitSubPaths = (buf, paintOp) => {
    if (paintOp === PAINT_END_PATH) return;
    if (opts.mode === 'discover') {
      if (buf.length > 0) discovered.add(currentOcg());
      return;
    }
    if (currentOcg() !== opts.targetOcgId) return;

    const isFill = PAINT_FILL_OPS.has(paintOp);
    const color = isFill ? state.fillColor : state.strokeColor;
    let pointBuf = [];
    const flush = (explicitlyClosed) => {
      if (pointBuf.length >= 2) {
        const coordPairs = pointBuf.map(([px, py]) => transform.toLonLat(px, py));
        features.push({ id: `geopdf-${featureSeq++}`, coordPairs, closed: explicitlyClosed || isFill, color });
      }
      pointBuf = [];
    };
    let i = 0;
    while (i < buf.length) {
      const op = buf[i++];
      if (op === DRAW_OP_MOVE_TO) {
        flush(false);
        pointBuf.push(applyMat(state.ctm, buf[i], buf[i + 1]));
        i += 2;
      } else if (op === DRAW_OP_LINE_TO) {
        pointBuf.push(applyMat(state.ctm, buf[i], buf[i + 1]));
        i += 2;
      } else if (op === DRAW_OP_CURVE_TO) {
        const p0 = pointBuf[pointBuf.length - 1] ?? applyMat(state.ctm, buf[i], buf[i + 1]);
        const p1 = applyMat(state.ctm, buf[i], buf[i + 1]);
        const p2 = applyMat(state.ctm, buf[i + 2], buf[i + 3]);
        const p3 = applyMat(state.ctm, buf[i + 4], buf[i + 5]);
        pointBuf.push(...flattenCubicBezier(p0, p1, p2, p3));
        i += 6;
      } else if (op === DRAW_OP_CLOSE_PATH) {
        flush(true);
      } else {
        break;
      }
    }
    flush(PAINT_CLOSE_OPS.has(paintOp));
  };

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];
    switch (fn) {
      case OPS.beginMarkedContentProps:
      case OPS.beginMarkedContent:
        mcStack.push(resolveOcgId(args?.[1]));
        break;
      case OPS.endMarkedContent:
        mcStack.pop();
        break;
      case OPS.save:
        stateStack.push(state);
        break;
      case OPS.restore:
        state = stateStack.pop() ?? { ctm: IDENTITY };
        break;
      case OPS.transform:
        state = { ...state, ctm: matMul(args, state.ctm) };
        break;
      case OPS.paintFormXObjectBegin: {
        stateStack.push(state);
        const formMatrix = args?.[0];
        if (formMatrix) state = { ...state, ctm: matMul(formMatrix, state.ctm) };
        break;
      }
      case OPS.paintFormXObjectEnd:
        state = stateStack.pop() ?? { ctm: IDENTITY };
        break;
      case OP_SET_FILL_RGB:
        state = { ...state, fillColor: args?.[0] };
        break;
      case OP_SET_STROKE_RGB:
        state = { ...state, strokeColor: args?.[0] };
        break;
      case OPS.constructPath: {
        const buf = args?.[1]?.[0];
        if (buf) emitSubPaths(buf, args?.[0]);
        break;
      }
      default:
        break;
    }
  }
  return opts.mode === 'discover' ? { ocgIds: discovered } : { features };
}

function resolveLayerName(ocgId, ocgNames) {
  return ocgId ? ocgNames.get(ocgId) || ocgId : ocgNames.size > 0 ? 'Page Content' : 'All Features';
}

/** bytes: ArrayBuffer of the PDF file. */
export async function parseGeoPdf(bytes) {
  const pdfDoc = await getDocument({ data: bytes.slice(0) }).promise.catch((err) => {
    throw new GeoPdfError('PARSE_FAILED', `Failed to parse PDF file: ${err?.message || err}`);
  });
  const page = await pdfDoc.getPage(1);
  const unscaled = page.getViewport({ scale: 1 });

  const tiePoints = await extractViewportGeoreference(bytes, unscaled.height, unscaled.width);
  const transform = buildAffineTransform(tiePoints);
  const previewDataUrl = await renderPreviewImage(page);

  const opList = await page.getOperatorList();
  const ocgConfig = await pdfDoc.getOptionalContentConfig().catch(() => null);
  const ocgNames = new Map();
  if (ocgConfig) {
    for (const [id, group] of ocgConfig) ocgNames.set(id, group?.name || id);
  }

  const { ocgIds } = walkOperators(opList.fnArray, opList.argsArray, transform, { mode: 'discover' });
  const layers = Array.from(ocgIds).map((ocgId) => ({ ocgId, name: resolveLayerName(ocgId, ocgNames) }));

  const warnings = [];
  if (!transform.isAxisAligned) {
    warnings.push('This GeoPDF appears rotated; the page preview is placed by its corners (imported features are still precisely transformed)');
  }
  const { width: pw, height: ph } = unscaled;
  const cornerLonLat = [
    transform.toLonLat(0, ph), // TL (PDF y-up: top = page height)
    transform.toLonLat(pw, ph), // TR
    transform.toLonLat(pw, 0), // BR
    transform.toLonLat(0, 0), // BL
  ];

  return {
    transform, cornerLonLat, previewDataUrl, layers, warnings,
    _opList: { fnArray: opList.fnArray, argsArray: opList.argsArray },
    _ocgNames: ocgNames, _page: page, _ocgConfig: ocgConfig,
  };
}

/** Re-render the page preview with the given OCG layers hidden. */
export async function renderGeoPdfPreview(parseResult, hiddenOcgIds) {
  const config = parseResult._ocgConfig;
  if (!config) return parseResult.previewDataUrl;
  for (const ocgId of parseResult._ocgNames.keys()) config.setVisibility(ocgId, !hiddenOcgIds.has(ocgId));
  return renderPreviewImage(parseResult._page, 1.5, Promise.resolve(config));
}

/** Materialize one layer's features (lon/lat). */
export function extractGeoPdfLayerFeatures(parseResult, ocgId) {
  const { features } = walkOperators(parseResult._opList.fnArray, parseResult._opList.argsArray, parseResult.transform, {
    mode: 'extract', targetOcgId: ocgId,
  });
  return { features };
}
