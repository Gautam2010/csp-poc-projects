// Turns the building model's maps into clean building outlines. Pure
// calculation, no dependencies; runs in buildingWorker.js.
//
//   findBuildings(maps, w, h) -> [{ ring: [[x, y], ...], score, area }]
//
// `maps` holds four w*h maps of 0-255 values, one after the other: how likely
// each pixel is a building, how likely it is a building's edge, and the x and y
// of the direction to the building's centre (-1..1 stored as 0..255).
// Separating buildings by following those directions, and the numbers used for
// it, come from the model's authors (LundAI Society, hot-models v1.1-a).
(function (root) {
  'use strict';

  const INSIDE = 0.68;       // building if at least this likely
  const EDGE = 0.01;         // an edge pixel counts too when next to such a pixel
  const STEPS = 48;          // px followed towards the centre
  const MEET = 12;           // paths that must end together to make a building
  const MIN_PIXELS = 24;
  const DOUBTFUL_PIXELS = 600; // smaller than this must pass `isBelievable`

  // ---------- Pixels -> buildings ----------

  // A number per pixel: 0 = no building, 1.. = the building it belongs to.
  function labelBuildings(maps, w, h) {
    const n = w * h;
    const P = maps.subarray(0, n), E = maps.subarray(n, 2 * n);
    const X = maps.subarray(2 * n, 3 * n), Y = maps.subarray(3 * n, 4 * n);
    const labels = new Int32Array(n);
    const inside = INSIDE * 255, edge = EDGE * 255;

    const foot = new Uint8Array(n);
    let any = false;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (P[y * w + x] <= inside) continue;
        any = true;
        for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) {
          for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) {
            const j = yy * w + xx;
            if (!foot[j] && (P[j] > inside || E[j] > edge)) foot[j] = 1;
          }
        }
      }
    }
    if (!any) return { labels, count: 0 };

    // Every building pixel walks towards its building's centre.
    const ux = new Float32Array(n), uy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const dx = X[i] / 127.5 - 1, dy = Y[i] / 127.5 - 1, d = Math.hypot(dx, dy) || 1;
      ux[i] = dx / d;
      uy[i] = dy / d;
    }
    const end = new Int32Array(n).fill(-1);
    const ends = new Uint16Array(n);
    for (let i = 0; i < n; i++) {
      if (!foot[i]) continue;
      let px = i % w, py = (i / w) | 0, at = i;
      for (let s = 0; s < STEPS; s++) {
        px += ux[at];
        py += uy[at];
        const cx = px < 0 ? 0 : px > w - 1 ? w - 1 : Math.round(px);
        const cy = py < 0 ? 0 : py > h - 1 ? h - 1 : Math.round(py);
        at = cy * w + cx;
      }
      if (foot[at]) { end[i] = at; ends[at]++; }
    }

    // Where many walks end together is a building.
    const meet = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) {
          for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) sum += ends[yy * w + xx];
        }
        if (sum >= MEET) meet[y * w + x] = 1;
      }
    }
    const centre = new Int32Array(n);
    let count = 0;
    const stack = [];
    for (let i = 0; i < n; i++) {
      if (!meet[i] || centre[i]) continue;
      centre[i] = ++count;
      stack.push(i);
      while (stack.length) {
        const j = stack.pop(), x = j % w, y = (j / w) | 0;
        for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
          for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
            const k = yy * w + xx;
            if (meet[k] && !centre[k]) { centre[k] = count; stack.push(k); }
          }
        }
      }
    }

    // Pixels whose walk got stuck join the building they touch, surest first.
    const queue = Array.from({ length: 256 }, () => []);
    for (let i = 0; i < n; i++) {
      if (end[i] >= 0 && centre[end[i]]) { labels[i] = centre[end[i]]; queue[255 - P[i]].push(i); }
    }
    for (let level = 0; level < 256; level++) {
      const q = queue[level];
      for (let k = 0; k < q.length; k++) {
        const i = q[k], x = i % w;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
          if (j < 0 || j >= n || !foot[j] || labels[j]) continue;
          labels[j] = labels[i];
          queue[Math.max(level, 255 - P[j])].push(j);
        }
      }
    }
    return { labels, count };
  }

  // Whether a small building is real: a rule its authors fitted on their
  // training images.
  function isBelievable(ring, max, mean, vector, perimeter) {
    return -9.0067 - 3.0483 * ring + 3.7087 * max + 6.1729 * mean + 2.3779 * vector + 2.4717 * perimeter >= 0;
  }

  // ---------- Geometry ----------

  function signedArea(ring) {
    let sum = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    return sum / 2;
  }

  // The outline of one building with sub-pixel precision: its pixels are
  // softened, and the line follows the halfway value. Two touching buildings
  // get the same line between them. x, y are the box's corner in the maps.
  function trace(mask, bw, bh, x0, y0) {
    const W = bw + 8, H = bh + 8; // room for the softening
    let a = new Float32Array(W * H);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) a[(y + 4) * W + x + 4] = mask[y * bw + x];
    const K = [0.0545, 0.2442, 0.4026, 0.2442, 0.0545];
    for (const step of [1, W]) {
      const b = new Float32Array(W * H);
      for (let y = 2; y < H - 2; y++) {
        for (let x = 2; x < W - 2; x++) {
          const i = y * W + x;
          b[i] = K[0] * (a[i - 2 * step] + a[i + 2 * step]) + K[1] * (a[i - step] + a[i + step]) + K[2] * a[i];
        }
      }
      a = b;
    }
    // Marching squares: each cell between four pixel centres has 0-2 line pieces.
    const next = new Map(); // from edge -> to edge
    const point = (key) => {
      const i = key >> 1, j = key & 1 ? i + W : i + 1;
      const t = (0.5 - a[i]) / (a[j] - a[i]);
      return [x0 - 4 + (i % W) + 0.5 + (key & 1 ? 0 : t), y0 - 4 + ((i / W) | 0) + 0.5 + (key & 1 ? t : 0)];
    };
    for (let y = 0; y < H - 1; y++) {
      for (let x = 0; x < W - 1; x++) {
        const i = y * W + x;
        const c = (a[i] > 0.5) | ((a[i + 1] > 0.5) << 1) | ((a[i + W + 1] > 0.5) << 2) | ((a[i + W] > 0.5) << 3);
        if (c === 0 || c === 15) continue;
        const T = i * 2, L = i * 2 + 1, R = (i + 1) * 2 + 1, B = (i + W) * 2; // top, left, right, bottom
        const go = (from, to) => next.set(from, to); // building on the right-hand side
        switch (c) {
          case 1: go(T, L); break;
          case 2: go(R, T); break;
          case 3: go(R, L); break;
          case 4: go(B, R); break;
          case 5: go(T, L); go(B, R); break;
          case 6: go(B, T); break;
          case 7: go(B, L); break;
          case 8: go(L, B); break;
          case 9: go(T, B); break;
          case 10: go(R, T); go(L, B); break;
          case 11: go(R, B); break;
          case 12: go(L, R); break;
          case 13: go(T, R); break;
          case 14: go(L, T); break;
        }
      }
    }
    let best = null, size = 0;
    while (next.size) {
      const start = next.keys().next().value;
      const ring = [];
      for (let key = start; next.has(key);) {
        ring.push(point(key));
        const to = next.get(key);
        next.delete(key);
        key = to;
      }
      const area = Math.abs(signedArea(ring));
      if (area > size) { size = area; best = ring; }
    }
    return best && signedArea(best) < 0 ? best.reverse() : best;
  }

  // Douglas-Peucker for a closed ring.
  function simplify(ring, tolerance) {
    const n = ring.length;
    if (n < 5) return ring;
    const away = (p, a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      return len ? Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / len : Math.hypot(p[0] - a[0], p[1] - a[1]);
    };
    const far = (from) => ring.reduce((b, p, i) => (
      Math.hypot(p[0] - ring[from][0], p[1] - ring[from][1]) > Math.hypot(ring[b][0] - ring[from][0], ring[b][1] - ring[from][1]) ? i : b), from);
    const s = far(0), e = far(s);
    const keep = new Set([s, e]);
    const stack = [[s, e < s ? e + n : e], [e, s < e ? s + n : s]];
    while (stack.length) {
      const [i, j] = stack.pop();
      let worst = tolerance, at = -1;
      for (let k = i + 1; k < j; k++) {
        const d = away(ring[k % n], ring[i % n], ring[j % n]);
        if (d > worst) { worst = d; at = k; }
      }
      if (at >= 0) { keep.add(at % n); stack.push([i, at], [at, j]); }
    }
    return [...keep].sort((a, b) => a - b).map((i) => ring[i]);
  }

  const rotate = (ring, angle) => {
    const c = Math.cos(angle), s = Math.sin(angle);
    return ring.map(([x, y]) => [x * c - y * s, x * s + y * c]);
  };

  // The direction most walls run in, from -45 to 45 degrees (in radians), and
  // how much the walls agree on it (0 to 1).
  function wallDirection(ring) {
    let c = 0, s = 0, total = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const dx = ring[i][0] - ring[j][0], dy = ring[i][1] - ring[j][1], len = Math.hypot(dx, dy);
      const t = 4 * Math.atan2(dy, dx);
      c += len * len * Math.cos(t);
      s += len * len * Math.sin(t);
      total += len * len;
    }
    return { angle: Math.atan2(s, c) / 4, agree: Math.hypot(c, s) / (total || 1), c, s };
  }

  // How much two outlines agree: shared area / combined area. Measured on a
  // grid of scanlines, which is plenty for choosing between shapes.
  function overlap(a, b) {
    let y0 = Infinity, y1 = -Infinity;
    for (const r of [a, b]) for (const p of r) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    const lines = Math.min(200, Math.max(24, Math.ceil(y1 - y0)));
    const spans = (r, y) => {
      const xs = [];
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        if ((r[i][1] > y) !== (r[j][1] > y)) xs.push(r[i][0] + ((y - r[i][1]) / (r[j][1] - r[i][1])) * (r[j][0] - r[i][0]));
      }
      return xs.sort((p, q) => p - q);
    };
    const length = (xs) => { let t = 0; for (let i = 0; i + 1 < xs.length; i += 2) t += xs[i + 1] - xs[i]; return t; };
    let both = 0, la = 0, lb = 0;
    for (let k = 0; k < lines; k++) {
      const y = y0 + ((k + 0.5) * (y1 - y0)) / lines;
      const A = spans(a, y), B = spans(b, y);
      la += length(A);
      lb += length(B);
      for (let i = 0; i + 1 < A.length; i += 2) {
        for (let j = 0; j + 1 < B.length; j += 2) both += Math.max(0, Math.min(A[i + 1], B[j + 1]) - Math.max(A[i], B[j]));
      }
    }
    return { iou: both / (la + lb - both || 1), shared: (both * (y1 - y0)) / lines };
  }

  // An outline whose walls run only along x and y, as a list of walls that
  // alternate between the two: { v: upright?, at: position, len }. Steps shorter
  // than `minWall` are evened out. Null if it isn't that kind of shape.
  function squareWalls(ring, minWall) {
    const walls = [];
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const dx = Math.abs(q[0] - p[0]), dy = Math.abs(q[1] - p[1]);
      if (dx + dy < 1e-9) continue;
      const v = dy > dx;
      const wall = { v, at: v ? (p[0] + q[0]) / 2 : (p[1] + q[1]) / 2, len: Math.max(dx, dy) };
      const last = walls[walls.length - 1];
      if (last && last.v === v) join(last, wall);
      else walls.push(wall);
    }
    if (walls.length > 1 && walls[0].v === walls[walls.length - 1].v) join(walls[0], walls.pop());
    if (walls.length < 4) return null;
    for (;;) {
      const n = walls.length;
      let short = -1, size = minWall;
      for (let i = 0; i < n; i++) {
        const d = Math.abs(walls[(i + 1) % n].at - walls[(i + n - 1) % n].at);
        if (d < size) { size = d; short = i; }
      }
      if (short < 0) return walls;
      if (n <= 4) return null;
      // Without the short wall, the ones on either side are one wall.
      const before = walls[(short + n - 1) % n], after = walls[(short + 1) % n];
      join(before, after);
      walls.splice(short, 1);
      walls.splice(walls.indexOf(after), 1);
    }
  }
  function join(into, wall) {
    const len = into.len + wall.len;
    into.at = (into.at * into.len + wall.at * wall.len) / len;
    into.len = len;
  }
  function wallsToRing(walls) {
    return walls.map((wall, i) => {
      const next = walls[(i + 1) % walls.length];
      return wall.v ? [wall.at, next.at] : [next.at, wall.at];
    });
  }
  function crossesItself(ring) {
    const n = ring.length;
    const side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        const a = ring[i], b = ring[i + 1], c = ring[j], d = ring[(j + 1) % n];
        if (side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0) return true;
      }
    }
    return false;
  }

  function hull(ring) {
    const pts = [...ring].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const half = (list) => {
      const out = [];
      for (const p of list) {
        while (out.length > 1) {
          const a = out[out.length - 2], b = out[out.length - 1];
          if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
          out.pop();
        }
        out.push(p);
      }
      out.pop();
      return out;
    };
    return [...half(pts), ...half(pts.reverse())];
  }

  // The simplest square-walled shape that still fits `ring` (already turned so
  // its walls run along x and y). Null if nothing square fits.
  function fitSquare(ring, area) {
    const size = Math.sqrt(area);
    const basic = simplify(ring, 1);
    let best = null;
    for (const [share, good] of [[0.3, 0.92], [0.2, 0.9], [0.12, 0.88], [0.07, 0.86], [0.04, 0]]) {
      const walls = squareWalls(basic, Math.max(4, size * share));
      if (!walls) continue;
      const shape = wallsToRing(walls);
      if (shape.length > 4 && crossesItself(shape)) continue;
      const { iou } = overlap(ring, shape);
      if (!best || iou > best.iou + 0.015) best = { walls, iou };
      if (iou >= good && good) break;
    }
    return best && best.iou >= 0.8 ? best : null;
  }

  // ---------- Buildings -> outlines ----------

  function findBuildings(maps, w, h) {
    const { labels, count } = labelBuildings(maps, w, h);
    if (!count) return [];
    const n = w * h;
    const found = Array.from({ length: count + 1 }, () => ({
      size: 0, sum: 0, max: 0, vec: 0, per: 0, x0: w, y0: h, x1: 0, y1: 0, ring: 0, around: 0, near: new Map(),
    }));
    for (let i = 0; i < n; i++) {
      const id = labels[i], x = i % w, y = (i / w) | 0;
      if (id) {
        const f = found[id];
        f.size++;
        f.sum += maps[i];
        if (maps[i] > f.max) f.max = maps[i];
        f.per += maps[n + i];
        f.vec += Math.hypot(maps[2 * n + i] / 127.5 - 1, maps[3 * n + i] / 127.5 - 1);
        if (x < f.x0) f.x0 = x;
        if (x > f.x1) f.x1 = x;
        if (y < f.y0) f.y0 = y;
        if (y > f.y1) f.y1 = y;
      }
      const seen = [];
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const other = labels[yy * w + xx];
          if (!other || other === id || seen.includes(other)) continue;
          seen.push(other);
          const f = found[other];
          f.ring += maps[i];
          f.around++;
          if (id) f.near.set(id, (f.near.get(id) || 0) + 1);
        }
      }
    }

    const buildings = new Map();
    found.forEach((f, id) => {
      if (!id || f.size < MIN_PIXELS) return;
      if (f.size < DOUBTFUL_PIXELS && !isBelievable(
        f.around ? f.ring / f.around / 255 : 0, f.max / 255, f.sum / f.size / 255, f.vec / f.size, f.per / f.size / 255)) return;
      const bw = f.x1 - f.x0 + 1, bh = f.y1 - f.y0 + 1;
      const mask = new Uint8Array(bw * bh);
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) mask[y * bw + x] = labels[(y + f.y0) * w + x + f.x0] === id ? 1 : 0;
      const outline = trace(mask, bw, bh, f.x0, f.y0);
      if (!outline || outline.length < 4) return;
      const area = signedArea(outline);
      if (area < MIN_PIXELS / 2) return;
      buildings.set(id, { id, outline, area, score: f.sum / f.size / 255, near: f.near, dir: wallDirection(simplify(outline, 1.5)) });
    });

    // Touching buildings that run nearly the same way get exactly the same
    // direction, so a row of houses lines up.
    const list = [...buildings.values()];
    const turn = (a, b) => { let d = (a - b) % (Math.PI / 2); if (d > Math.PI / 4) d -= Math.PI / 2; if (d < -Math.PI / 4) d += Math.PI / 2; return d; };
    const grouped = new Set();
    for (const first of [...list].sort((a, b) => b.area - a.area)) {
      if (grouped.has(first)) continue;
      grouped.add(first);
      const group = [first];
      for (let k = 0; k < group.length; k++) {
        for (const [id, touching] of group[k].near) {
          const b = buildings.get(id);
          if (!b || grouped.has(b) || touching < 6 || Math.abs(turn(b.dir.angle, first.dir.angle)) > 0.12) continue;
          grouped.add(b);
          group.push(b);
        }
      }
      let c = 0, s = 0;
      for (const b of group) { c += b.dir.c; s += b.dir.s; }
      for (const b of group) { b.angle = Math.atan2(s, c) / 4; b.group = first; }
    }

    for (const b of list) {
      b.turned = rotate(b.outline, -b.angle);
      let fit = fitSquare(b.turned, b.area);
      if (!fit) {
        // Ragged: try again without its dents (a tree, a shadow, a water tank).
        const whole = hull(b.turned);
        const size = Math.abs(signedArea(whole));
        if (b.area >= 0.7 * size) {
          fit = fitSquare(whole, size);
          if (fit) b.turned = whole;
        }
      }
      if (fit) b.walls = fit.walls;
      else b.ring = simplify(b.outline, 3);
    }

    // One wall between neighbours instead of two almost the same.
    const reach = (b, i) => {
      const k = b.walls.length, p = b.walls[(i + k - 1) % k].at, q = b.walls[(i + 1) % k].at;
      return [Math.min(p, q), Math.max(p, q)];
    };
    for (const a of list) {
      for (const id of a.near.keys()) {
        const b = buildings.get(id);
        if (!b || id < a.id || !a.walls || !b.walls || a.group !== b.group) continue;
        a.walls.forEach((p, i) => b.walls.forEach((q, j) => {
          if (p.v !== q.v || Math.abs(p.at - q.at) > 5) return;
          const [p0, p1] = reach(a, i), [q0, q1] = reach(b, j);
          if (Math.min(p1, q1) - Math.max(p0, q0) < 4) return;
          p.at = q.at = p.fixed ? p.at : q.fixed ? q.at : (p.at * p.len + q.at * q.len) / (p.len + q.len);
          p.fixed = q.fixed = true;
        }));
      }
    }
    for (const b of list) {
      if (!b.walls) continue;
      const shape = wallsToRing(b.walls);
      const ok = !crossesItself(shape) || shape.length === 4;
      b.ring = ok && overlap(b.turned, shape).iou >= 0.75 ? rotate(shape, b.angle) : simplify(b.outline, 2);
    }
    return list
      .filter((b) => b.ring.length >= 3)
      .map((b) => ({ ring: b.ring, score: b.score, area: Math.abs(signedArea(b.ring)) }));
  }

  // ---------- Two looks at the same place ----------

  const box = (ring) => ring.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)],
    [Infinity, Infinity, -Infinity, -Infinity]);
  function sharedArea(a, b) {
    const A = a.box || (a.box = box(a.ring)), B = b.box || (b.box = box(b.ring));
    if (A[0] >= B[2] || B[0] >= A[2] || A[1] >= B[3] || B[1] >= A[3]) return 0;
    return overlap(a.ring, b.ring).shared;
  }

  // Combines buildings found close up (`near`, which tells houses in a row
  // apart) with those found from further away (`far`, which sees large roofs
  // whole). Both in the same coordinates. A far one is used where the close
  // look found nothing, or only part of it.
  function mergeLooks(near, far) {
    const dropped = new Set(), added = [];
    for (const big of [...far].sort((a, b) => b.area - a.area)) {
      let covered = 0, outside = 0, houses = 0;
      const within = [];
      for (const b of near) {
        if (dropped.has(b)) continue;
        const shared = sharedArea(big, b);
        covered += shared;
        if (shared >= 0.6 * b.area) within.push(b);
        else outside += shared;
        if (shared >= 0.2 * big.area) houses++; // the rest are bits of a roof
      }
      if (covered >= (houses > 1 ? 0.5 : 0.75) * big.area || outside > 0.1 * big.area) continue;
      if (added.some((b) => sharedArea(big, b) > 0.1 * Math.min(big.area, b.area))) continue;
      within.forEach((b) => dropped.add(b));
      added.push(big);
    }
    const all = [...near.filter((b) => !dropped.has(b)), ...added].sort((a, b) => b.score - a.score);
    // Never two outlines for the same building.
    const kept = [];
    for (const b of all) if (!kept.some((k) => sharedArea(k, b) > 0.3 * Math.min(k.area, b.area))) kept.push(b);
    return kept;
  }

  const api = { findBuildings, mergeLooks, labelBuildings, overlap, signedArea, simplify };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BuildingOutlines = api;
}(typeof self !== 'undefined' ? self : this));
