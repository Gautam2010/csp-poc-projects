// Finds buildings in an aerial picture. Runs as its own process (started by
// buildings.js), so the map stays usable while the model works.
//
// Message in:  { modelPath, pixels: RGBA bytes, width, height }, the picture at
//              web map zoom 19, the scale the model was trained on.
// Messages out: { progress: 0..1 }, then { buildings } or { error }. Outlines
//              are in half pixels of the picture.
const os = require('os');
const { findBuildings, mergeLooks } = require('./buildingOutlines');

const WINDOW = 256;  // px the model sees at once
const STRIDE = 192;  // windows overlap, and are blended
const BLOCK = 1024;  // px outlined at once
const MARGIN = 96;   // px around a block, so buildings on its edge are whole
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

const FADE = new Float32Array(2 * WINDOW); // windows count most in their middle
for (let i = 0; i < FADE.length; i++) FADE[i] = Math.exp(-0.5 * ((i - WINDOW + 0.5) / (WINDOW / 4)) ** 2);

let session = null;
async function loadModel(modelPath) {
  if (session) return;
  let ort;
  try {
    ort = require('onnxruntime-node');
  } catch (err) {
    throw new Error('the detection engine is not installed (' + err.message.split('\n')[0] + ')');
  }
  const threads = Math.max(1, Math.min(8, os.cpus().length - 1)); // leaves one for the map
  session = await ort.InferenceSession.create(modelPath, { intraOpNumThreads: threads });
  session.makeInput = (data) => new ort.Tensor('float32', data, [1, 3, WINDOW, WINDOW]);
}

function starts(from, to) {
  const list = [];
  for (let v = from; v + WINDOW < to; v += STRIDE) list.push(v);
  list.push(Math.max(from, to - WINDOW));
  return list;
}

// The blocks of a picture: the part each is responsible for, and the larger
// part it looks at.
function blocksOf({ width, height }) {
  const blocks = [];
  for (let y = 0; y < height; y += BLOCK) {
    for (let x = 0; x < width; x += BLOCK) {
      const x1 = Math.min(width, x + BLOCK), y1 = Math.min(height, y + BLOCK);
      // At least a window in size, even for a thin strip at the edge.
      const X1 = Math.min(width, x1 + MARGIN), Y1 = Math.min(height, y1 + MARGIN);
      const X0 = Math.max(0, Math.min(x - MARGIN, X1 - WINDOW)), Y0 = Math.max(0, Math.min(y - MARGIN, Y1 - WINDOW));
      const windows = [];
      for (const wy of starts(Y0, Y1)) for (const wx of starts(X0, X1)) windows.push([wx, wy]);
      blocks.push({ x, y, x1, y1, X0, Y0, X1, Y1, windows });
    }
  }
  return blocks;
}

// No picture here: every pixel is the same (transparent, black or white).
function isBlank({ pixels, width }, wx, wy) {
  const at = (wy * width + wx) * 4;
  for (let y = 0; y < WINDOW; y += 4) {
    for (let x = 0; x < WINDOW; x += 4) {
      const i = ((y + wy) * width + x + wx) * 4;
      if (pixels[i] !== pixels[at] || pixels[i + 1] !== pixels[at + 1] || pixels[i + 2] !== pixels[at + 2]) return false;
    }
  }
  return true;
}

async function detectIn(picture, block, onWindow) {
  const w = 2 * (block.X1 - block.X0), h = 2 * (block.Y1 - block.Y0), n = w * h;
  const sums = new Float32Array(4 * n), weights = new Float32Array(n);
  let seen = false;
  for (const [wx, wy] of block.windows) {
    if (!isBlank(picture, wx, wy)) {
      seen = true;
      const input = new Float32Array(3 * WINDOW * WINDOW);
      for (let y = 0, k = 0; y < WINDOW; y++) {
        for (let x = 0; x < WINDOW; x++, k++) {
          const i = ((y + wy) * picture.width + x + wx) * 4;
          for (let c = 0; c < 3; c++) input[c * WINDOW * WINDOW + k] = (picture.pixels[i + c] / 255 - MEAN[c]) / STD[c];
        }
      }
      const result = await session.run({ image: session.makeInput(input) });
      const maps = result.maps.data, size = 2 * WINDOW;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i = (y + 2 * (wy - block.Y0)) * w + x + 2 * (wx - block.X0), f = FADE[x] * FADE[y];
          weights[i] += f;
          for (let c = 0; c < 4; c++) sums[c * n + i] += f * maps[c * size * size + y * size + x];
        }
      }
    }
    onWindow();
  }
  if (!seen) return [];
  const maps = new Uint8Array(4 * n);
  for (let i = 0; i < n; i++) {
    if (!weights[i]) continue;
    for (let c = 0; c < 4; c++) maps[c * n + i] = Math.round(Math.min(1, Math.max(0, sums[c * n + i] / weights[i])) * 255);
  }
  return findBuildings(maps, w, h)
    .map((b) => ({ ...b, ring: b.ring.map(([x, y]) => [x + 2 * block.X0, y + 2 * block.Y0]) }))
    .filter(({ ring }) => { // each building belongs to the block its middle is in
      const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 4, cy = (Math.min(...ys) + Math.max(...ys)) / 4;
      return cx >= block.x && cx < block.x1 && cy >= block.y && cy < block.y1;
    });
}

function half({ pixels, width, height }) {
  const w = width >> 1, h = height >> 1, out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (2 * y * width + 2 * x) * 4;
      for (let c = 0; c < 4; c++) {
        out[(y * w + x) * 4 + c] = (pixels[i + c] + pixels[i + 4 + c] + pixels[i + 4 * width + c] + pixels[i + 4 * width + 4 + c]) >> 2;
      }
    }
  }
  return { pixels: out, width: w, height: h };
}

async function run({ modelPath, pixels, width, height }) {
  await loadModel(modelPath);
  const near = { pixels, width, height };
  const far = half(near); // a second look from further away, for large roofs
  const jobs = [near, far].map((picture) => ({ picture, blocks: blocksOf(picture), found: [] }));
  const total = jobs.reduce((sum, job) => sum + job.blocks.reduce((s, b) => s + b.windows.length, 0), 0);
  let done = 0;
  for (const job of jobs) {
    for (const block of job.blocks) {
      job.found.push(...await detectIn(job.picture, block, () => process.parentPort.postMessage({ progress: ++done / total })));
    }
  }
  const large = jobs[1].found.map((b) => ({ ...b, area: 4 * b.area, ring: b.ring.map(([x, y]) => [2 * x, 2 * y]) }));
  return mergeLooks(jobs[0].found, large).map(({ ring, score, area }) => ({ ring, score, area }));
}

process.parentPort.on('message', async ({ data }) => {
  try {
    process.parentPort.postMessage({ buildings: await run(data) });
  } catch (err) {
    process.parentPort.postMessage({ error: err.message });
  }
});
