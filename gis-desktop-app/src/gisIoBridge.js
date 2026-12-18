const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

// Candidates for "a Python with GDAL bindings already working", checked in
// order. GIS_IO_PYTHON lets a user/dev override explicitly. The QGIS path is
// what this machine actually has (QGIS ships a complete, working GDAL/OGR/
// PROJ stack in its bundled interpreter) — see gis-io-layer/README.md.
// Any installed QGIS (newest version first) — its bundled interpreter has a
// working GDAL/OGR/PROJ stack — so no exact QGIS version is hard-coded.
function findQgisPythons() {
  const found = [];
  const scan = (base) => {
    const apps = path.join(base, 'apps');
    let pys = [];
    try { pys = fs.readdirSync(apps).filter((x) => /^Python\d+$/i.test(x)); } catch { return; }
    pys.forEach((py) => found.push(path.join(apps, py, 'python.exe')));
  };
  try {
    fs.readdirSync('C:\\Program Files')
      .filter((d) => /^QGIS/i.test(d))
      .forEach((d) => scan(path.join('C:\\Program Files', d)));
  } catch { /* not Windows / no Program Files */ }
  ['C:\\OSGeo4W', 'C:\\OSGeo4W64'].forEach(scan);
  return found.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

const PYTHON_CANDIDATES = [
  process.env.GIS_IO_PYTHON,
  ...findQgisPythons(),
  process.platform === 'win32' ? 'python' : 'python3',
].filter(Boolean);

// In a packaged build gis-io-layer is shipped unpacked under resources/
// (see "extraResources" in package.json) — Python can't read inside app.asar.
const BRIDGE_SCRIPT = __dirname.includes('app.asar')
  ? path.join(process.resourcesPath, 'gis-io-layer', 'gis_io_bridge.py')
  : path.join(__dirname, '..', 'gis-io-layer', 'gis_io_bridge.py');

function resolvePython() {
  for (const candidate of PYTHON_CANDIDATES) {
    if (!path.isAbsolute(candidate)) return candidate;
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'python';
}

/**
 * A long-lived gis_io_bridge.py child process, talked to over newline-
 * delimited JSON on stdin/stdout. Spawned once (see main.js), not per call —
 * that's the whole point: GDAL + interpreter startup cost is paid once, not
 * on every import/export click.
 */
class GisIoBridge {
  constructor() {
    this.nextId = 1;
    this.pending = new Map();
    this.proc = null;
    this.ready = null;
  }

  start() {
    const pythonPath = resolvePython();
    this.proc = spawn(pythonPath, [BRIDGE_SCRIPT], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => this._handleLine(line));

    this.proc.stderr.on('data', (chunk) => {
      // GDAL/Python errors land here (see gis_io's logging setup) — surface
      // them for debugging without ever touching the stdout JSON stream.
      console.error('[gis_io_bridge]', chunk.toString().trim());
    });

    // No such program: without this the app itself would stop with an error.
    this.proc.on('error', (err) => {
      for (const { reject } of this.pending.values()) reject(err);
      this.pending.clear();
      this.proc = null;
    });
    this.proc.stdin.on('error', () => {}); // it stopped while being written to; 'exit' reports it

    this.proc.on('exit', (code) => {
      console.error(`[gis_io_bridge] exited with code ${code}`);
      for (const { reject } of this.pending.values()) {
        reject(new Error('gis_io_bridge process exited unexpectedly'));
      }
      this.pending.clear();
      this.proc = null;
    });

    this.ready = this.call('ping', {}).catch((err) => {
      throw new Error(`gis_io_bridge failed to start (is GDAL installed for ${pythonPath}?): ${err.message}`);
    });
    return this.ready;
  }

  _handleLine(line) {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch (err) {
      console.error('[gis_io_bridge] non-JSON line:', line);
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if (message.ok) {
      pending.resolve(message.result);
    } else {
      pending.reject(new Error(message.error || 'gis_io_bridge error'));
    }
  }

  call(cmd, args) {
    if (!this.proc) {
      return Promise.reject(new Error('gis_io_bridge process is not running'));
    }
    const id = this.nextId++;
    const request = JSON.stringify({ id, cmd, args }) + '\n';
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(request);
    });
  }

  stop() {
    if (this.proc) {
      this.proc.stdin.end();
      this.proc.kill();
      this.proc = null;
    }
  }
}

module.exports = { GisIoBridge };
