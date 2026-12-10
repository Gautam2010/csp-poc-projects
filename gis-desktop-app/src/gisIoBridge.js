const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

// Self-contained bundle built by gis-io-layer/build_frozen_bridge.py: a
// PyInstaller onedir freeze of gis_io_bridge.py with GDAL/OGR/PROJ and every
// native DLL they need sitting right next to it — no system Python, QGIS, or
// GDAL install required. Ships with the packaged app (see package.json's
// "build.files"), so this is what end users actually run; checked first.
const FROZEN_BRIDGE_EXE = path.join(__dirname, '..', 'gis-io-layer', 'dist', 'gis_io_bridge', 'gis_io_bridge.exe');

// Candidates for "a Python with GDAL bindings already working", checked in
// order when the frozen bundle above isn't present (e.g. local development
// before ever running build_frozen_bridge.py). GIS_IO_PYTHON lets a
// user/dev override explicitly. The QGIS path is what this dev machine
// actually has (QGIS ships a complete, working GDAL/OGR/PROJ stack in its
// bundled interpreter) — see gis-io-layer/README.md.
const PYTHON_CANDIDATES = [
  process.env.GIS_IO_PYTHON,
  'C:\\Program Files\\QGIS 3.44.15\\apps\\Python312\\python.exe',
  'python',
].filter(Boolean);

const BRIDGE_SCRIPT = path.join(__dirname, '..', 'gis-io-layer', 'gis_io_bridge.py');

function resolvePython() {
  for (const candidate of PYTHON_CANDIDATES) {
    if (candidate === 'python' || path.isAbsolute(candidate) === false) return candidate;
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'python';
}

// Returns either { exe: <frozen bundle path>, args: [] } or
// { exe: <python interpreter>, args: [BRIDGE_SCRIPT] } — the frozen bundle
// IS the entry point (no script argument needed), a Python interpreter
// needs the script path passed to it.
function resolveLaunchTarget() {
  if (fs.existsSync(FROZEN_BRIDGE_EXE)) {
    return { exe: FROZEN_BRIDGE_EXE, args: [] };
  }
  return { exe: resolvePython(), args: [BRIDGE_SCRIPT] };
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
    const { exe, args } = resolveLaunchTarget();
    this.proc = spawn(exe, args, {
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

    this.proc.on('exit', (code) => {
      console.error(`[gis_io_bridge] exited with code ${code}`);
      for (const { reject } of this.pending.values()) {
        reject(new Error('gis_io_bridge process exited unexpectedly'));
      }
      this.pending.clear();
      this.proc = null;
    });

    this.ready = this.call('ping', {}).catch((err) => {
      throw new Error(`gis_io_bridge failed to start (launched ${exe}): ${err.message}`);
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
