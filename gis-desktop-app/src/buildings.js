// Main-process side of "Auto Detect Buildings": the model file, the map
// pictures, and the process that runs the model.
//
// The model is LundAI Society's hot-models v1.1-a (Apache-2.0), which includes
// Meta's DINOv3 encoder (DINOv3 License). It is downloaded once, after the user
// agrees, and works offline from then on. No map picture leaves the computer.
const { app, ipcMain, net, utilityProcess } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MODEL = {
  url: 'https://huggingface.co/LundAISociety/hot-models/resolve/6608ad981d30f99dea2db654a4b344fb80001a4d/fair/lundai-convnext-buildings/v1.1-a/lundai_convnext_buildings.onnx',
  sha256: '81083f230cc7595f410773ddf09c2cb2cd0d271156392479067e6aa7c9a3da1a',
  size: 123142801,
};
const modelPath = () => path.join(app.getPath('userData'), 'models', 'buildings-v1.1-a.onnx');
const hasModel = () => {
  try { return fs.statSync(modelPath()).size === MODEL.size; } catch (err) { return false; }
};

let downloading = null;
async function downloadModel(onProgress) {
  const file = modelPath(), part = file + '.part';
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const res = await net.fetch(MODEL.url);
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  const hash = crypto.createHash('sha256');
  const out = await fs.promises.open(part, 'w');
  try {
    let done = 0;
    for await (const chunk of res.body) {
      hash.update(chunk);
      await out.writeFile(chunk);
      done += chunk.length;
      onProgress(Math.min(1, done / MODEL.size));
    }
  } finally {
    await out.close();
  }
  if (hash.digest('hex') !== MODEL.sha256) {
    await fs.promises.unlink(part);
    throw new Error('the file arrived damaged');
  }
  await fs.promises.rename(part, file);
}

const IDLE = 3 * 60 * 1000; // the model uses a lot of memory, so it isn't kept for long
let worker = null;
let idleTimer = null;
let finish = null; // settles the detection that is running
function stopWorker(reason) {
  clearTimeout(idleTimer);
  if (worker) worker.kill();
  worker = null;
  if (finish) finish({ error: reason });
}
function startWorker() {
  const started = utilityProcess.fork(path.join(__dirname, 'buildingWorker.js'), [], { serviceName: 'Building detection' });
  started.on('exit', () => {
    if (worker === started) stopWorker('the detection process stopped. The area may be too large for this computer');
  });
  worker = started;
}

ipcMain.handle('buildings:hasModel', () => ({ ready: hasModel(), size: MODEL.size }));

ipcMain.handle('buildings:downloadModel', async (event) => {
  const report = (p) => { if (!event.sender.isDestroyed()) event.sender.send('buildings:progress', p); };
  downloading = downloading || downloadModel(report).finally(() => { downloading = null; });
  await downloading;
});

// A map picture for the page, which can't read pictures from other sites itself.
ipcMain.handle('buildings:fetchTile', async (_event, url) => {
  if (!/^https?:\/\//i.test(url)) throw new Error('Not a web address');
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await net.fetch(url, { signal: AbortSignal.timeout(30000) });
      if (res.status === 404 || res.status === 204) return null; // nothing mapped here
      if (!res.ok) throw new Error(`the server answered ${res.status}`);
      if (!/^image\//i.test(res.headers.get('content-type') || '')) throw new Error('the server sent no picture');
      return new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((resolve) => setTimeout(resolve, 700 * attempt));
    }
  }
});

ipcMain.handle('buildings:detect', (event, { pixels, width, height }) => new Promise((resolve) => {
  if (finish) { resolve({ error: 'a detection is already running' }); return; }
  clearTimeout(idleTimer);
  if (!worker) startWorker();
  const onMessage = (message) => {
    if (message.progress === undefined) finish(message);
    else if (!event.sender.isDestroyed()) event.sender.send('buildings:progress', message.progress);
  };
  const current = worker;
  finish = (result) => {
    finish = null;
    current.off('message', onMessage);
    clearTimeout(idleTimer);
    if (worker) idleTimer = setTimeout(() => stopWorker('stopped'), IDLE);
    resolve(result);
  };
  current.on('message', onMessage);
  current.postMessage({ modelPath: modelPath(), pixels, width, height });
  event.sender.once('did-start-loading', () => { if (worker === current && finish) stopWorker('stopped'); });
}));

ipcMain.handle('buildings:cancel', () => stopWorker('cancelled'));
app.on('before-quit', () => stopWorker('stopped'));
