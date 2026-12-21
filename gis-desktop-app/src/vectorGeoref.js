// Vector drawings (DXF, DWG, DGN, Shapefile, GeoPackage, KML, ...) for the
// georeferencer. imageGeoref.js treats what this file makes just like a picture:
// it has a width and a height, and its points are in "pixels" measured from the
// top left, v pointing down. Only here are they known to be lines, not pixels.
//
// A drawing is { vector: true, naturalWidth, naturalHeight, unit, count,
//                layers: [{ name, features: [{ id, geometry, properties, color }] }] }
// where `unit` is how many pixels one unit of the file takes.
(function (root) {
  'use strict';

  const SIZE = 4000;         // px of the longer side
  const COLOR = '#ffb300';   // as imported vector layers
  const ALONE = 10;          // stray objects lie this many drawing sizes away

  // ---------- Geometry helpers ----------

  // Calls fn(point) for every [x, y, ...] of a GeoJSON geometry.
  function eachPoint(g, fn) {
    if (!g) return;
    if (g.type === 'GeometryCollection') { g.geometries.forEach((p) => eachPoint(p, fn)); return; }
    const walk = (c) => { if (typeof c[0] === 'number') fn(c); else c.forEach(walk); };
    if (g.coordinates && g.coordinates.length) walk(g.coordinates);
  }
  // The same geometry with every point replaced.
  function mapPoints(g, fn) {
    if (g.type === 'GeometryCollection') return { type: g.type, geometries: g.geometries.map((p) => mapPoints(p, fn)) };
    const walk = (c) => (typeof c[0] === 'number' ? fn(c) : c.map(walk));
    return { type: g.type, coordinates: g.coordinates.length ? walk(g.coordinates) : [] };
  }
  function boxOf(features) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    features.forEach((f) => eachPoint(f.geometry, ([x, y]) => {
      if (x < b[0]) b[0] = x;
      if (y < b[1]) b[1] = y;
      if (x > b[2]) b[2] = x;
      if (y > b[3]) b[3] = y;
    }));
    return b;
  }

  // ---------- File -> drawing ----------

  // CAD files often hold a few forgotten objects far away from the plan, which
  // would leave the plan itself as a dot. Returns the box of everything else.
  function mainArea(features) {
    if (features.length < 20) return null;
    const boxes = features.map((f) => boxOf([f]));
    const middle = (i) => {
      const v = boxes.map((b) => (b[i] + b[i + 2]) / 2).sort((a, b) => a - b);
      return [v[Math.floor(v.length * 0.02)], v[Math.ceil(v.length * 0.98) - 1]];
    };
    const [x0, x1] = middle(0), [y0, y1] = middle(1);
    const reach = Math.max(x1 - x0, y1 - y0) * ALONE;
    return reach ? [x0 - reach, y0 - reach, x1 + reach, y1 + reach] : null;
  }

  // `source` is what the import layer returns: layers of GeoJSON features, in
  // the file's own units. Returns { drawing, notes } or throws.
  function fromSource(source) {
    const notes = [];
    let layers = source.layers.map((l) => ({
      name: l.name,
      features: l.features.filter((f) => {
        let points = 0, fine = true;
        eachPoint(f.geometry, ([x, y]) => { points++; if (!Number.isFinite(x) || !Number.isFinite(y)) fine = false; });
        return points > 0 && fine;
      }),
    }));
    const all = () => layers.flatMap((l) => l.features);
    const keep = (test) => {
      const before = all().length;
      layers = layers.map((l) => ({ ...l, features: l.features.filter(test) }));
      return before - all().length;
    };
    const total = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

    // A DXF's print layouts have their own coordinates, unrelated to the plan's.
    const onSheet = (f) => !!(f.properties && Number(f.properties.PaperSpace));
    if (!all().every(onSheet)) {
      const n = keep((f) => !onSheet(f));
      if (n) notes.push(`${total(n, 'object')} on print layouts left out.`);
    }
    const main = mainArea(all());
    if (main) {
      const n = keep((f) => {
        const b = boxOf([f]);
        return b[2] >= main[0] && b[0] <= main[2] && b[3] >= main[1] && b[1] <= main[3];
      });
      if (n) notes.push(`${total(n, 'stray object')} far away from the drawing left out.`);
    }

    const features = all();
    if (!features.length) throw new Error('it has no shapes to place');
    const [x0, y0, x1, y1] = boxOf(features);
    const longest = Math.max(x1 - x0, y1 - y0) || 1;
    const pad = longest * 0.01; // so lines along the edge stay visible
    const unit = SIZE / (longest + 2 * pad);
    const left = x0 - pad, top = y1 + pad;
    const place = ([x, y, ...z]) => [(x - left) * unit, (top - y) * unit, ...z];
    const drawing = {
      vector: true,
      naturalWidth: (x1 - x0 + 2 * pad) * unit,
      naturalHeight: (y1 - y0 + 2 * pad) * unit,
      unit,
      count: features.length,
      layers: layers.filter((l) => l.features.length).map((l) => ({
        name: l.name,
        features: l.features.map((f) => ({ ...f, geometry: mapPoints(f.geometry, place), color: colorOf(f.style) })),
      })),
    };
    return { drawing, notes };
  }

  // The colour in an OGR style text such as PEN(c:#ff0000,w:2px). Black and
  // nearly black lines, meant for paper, can't be seen on the map.
  function colorOf(style) {
    const hex = /\bc:#([0-9a-f]{6})/i.exec(style || '');
    if (!hex) return COLOR;
    const n = parseInt(hex[1], 16);
    return Math.max(n >> 16, (n >> 8) & 255, n & 255) < 70 ? COLOR : '#' + hex[1].toLowerCase();
  }

  // ---------- Rotate and crop ----------

  // Cutting to the box 0,0 - w,h. Each returns null when nothing is left.
  function clipLine(pts, w, h) {
    const parts = [];
    let part = null;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], dx = b[0] - a[0], dy = b[1] - a[1];
      let t0 = 0, t1 = 1, out = false;
      for (const [p, q] of [[-dx, a[0]], [dx, w - a[0]], [-dy, a[1]], [dy, h - a[1]]]) {
        if (p === 0) { if (q < 0) out = true; } else if (p < 0) t0 = Math.max(t0, q / p); else t1 = Math.min(t1, q / p);
      }
      if (out || t0 > t1) { part = null; continue; }
      const at = (t) => [a[0] + t * dx, a[1] + t * dy];
      if (!part || t0 > 0) parts.push(part = [t0 > 0 ? at(t0) : a]);
      part.push(t1 < 1 ? at(t1) : b);
      if (t1 < 1) part = null;
    }
    const real = parts.filter((p) => p.some((q) => q[0] !== p[0][0] || q[1] !== p[0][1]));
    return real.length ? real : null;
  }
  function clipRing(ring, w, h) {
    let pts = ring.slice(0, -1); // first = last
    for (const [axis, limit, sign] of [[0, 0, 1], [0, w, -1], [1, 0, 1], [1, h, -1]]) {
      const inside = (p) => (p[axis] - limit) * sign >= 0;
      const next = [];
      pts.forEach((b, i) => {
        const a = pts[(i + pts.length - 1) % pts.length];
        if (inside(a) !== inside(b)) {
          const t = (limit - a[axis]) / (b[axis] - a[axis]);
          const p = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
          p[axis] = limit;
          next.push(p);
        }
        if (inside(b)) next.push(b);
      });
      pts = next;
    }
    return pts.length >= 3 ? [...pts, pts[0]] : null;
  }
  function areaOf(ring) {
    let a = 0;
    for (let i = 1; i < ring.length; i++) a += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
    return Math.abs(a / 2);
  }
  function clip(g, w, h) {
    const within = (p) => p[0] >= 0 && p[1] >= 0 && p[0] <= w && p[1] <= h;
    let whole = true;
    eachPoint(g, (p) => { if (whole && !within(p)) whole = false; });
    if (whole) return g;
    const polygon = (rings) => {
      const outer = rings[0] && clipRing(rings[0], w, h);
      if (!outer) return null;
      const holes = rings.slice(1).map((r) => clipRing(r, w, h)).filter(Boolean);
      const left = areaOf(outer) - holes.reduce((sum, r) => sum + areaOf(r), 0);
      return left > w * h * 1e-9 ? [outer, ...holes] : null; // else all of it is a hole
    };
    const many = (type, parts) => {
      if (!parts || !parts.length) return null;
      return parts.length === 1 ? { type, coordinates: parts[0] } : { type: 'Multi' + type, coordinates: parts };
    };
    switch (g.type) {
      case 'Point': return within(g.coordinates) ? g : null;
      case 'MultiPoint': return many('Point', g.coordinates.filter(within));
      case 'LineString': return many('LineString', clipLine(g.coordinates, w, h));
      case 'MultiLineString': return many('LineString', g.coordinates.flatMap((c) => clipLine(c, w, h) || []));
      case 'Polygon': return many('Polygon', [polygon(g.coordinates)].filter(Boolean));
      case 'MultiPolygon': return many('Polygon', g.coordinates.map(polygon).filter(Boolean));
      case 'GeometryCollection': {
        const geometries = g.geometries.map((p) => clip(p, w, h)).filter(Boolean);
        return geometries.length ? { type: g.type, geometries } : null;
      }
      default: return null;
    }
  }

  // Turns a drawing by `angle` around its middle, in a frame of `size`, and cuts
  // out the box [x, y, w, h] of that frame.
  function edit(drawing, angle, size, [x, y, w, h]) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const mx = drawing.naturalWidth / 2, my = drawing.naturalHeight / 2;
    const turn = ([u, v, ...z]) => [
      c * (u - mx) - s * (v - my) + size.w / 2 - x,
      s * (u - mx) + c * (v - my) + size.h / 2 - y, ...z];
    const layers = drawing.layers.map((l) => ({
      name: l.name,
      features: l.features.map((f) => ({ ...f, geometry: clip(mapPoints(f.geometry, turn), w, h) })).filter((f) => f.geometry),
    })).filter((l) => l.features.length);
    if (!layers.length) throw new Error('the cropped area is empty');
    return {
      ...drawing, layers, naturalWidth: w, naturalHeight: h,
      count: layers.reduce((n, l) => n + l.features.length, 0),
    };
  }

  // ---------- Drawing it ----------

  // Everything as flat lists of points per colour; made once per drawing.
  const shapesOf = new WeakMap();
  function shapes(drawing) {
    if (shapesOf.has(drawing)) return shapesOf.get(drawing);
    const byColor = new Map();
    const uv = [];
    const add = (pts) => { const from = uv.length / 2; pts.forEach((p) => uv.push(p[0], p[1])); return [from, uv.length / 2]; };
    const visit = (g, to) => {
      const c = g.coordinates;
      if (g.type === 'GeometryCollection') g.geometries.forEach((p) => visit(p, to));
      else if (g.type === 'Point') to.points.push(add([c])[0]);
      else if (g.type === 'MultiPoint') c.forEach((p) => to.points.push(add([p])[0]));
      else if (g.type === 'LineString') to.lines.push(add(c));
      else if (g.type === 'MultiLineString') c.forEach((l) => to.lines.push(add(l)));
      else if (g.type === 'Polygon') to.areas.push(c.map(add));
      else if (g.type === 'MultiPolygon') c.forEach((p) => to.areas.push(p.map(add)));
    };
    drawing.layers.forEach((l) => l.features.forEach((f) => {
      if (!byColor.has(f.color)) byColor.set(f.color, { points: [], lines: [], areas: [] });
      visit(f.geometry, byColor.get(f.color));
    }));
    const made = { uv: Float64Array.from(uv), byColor };
    shapesOf.set(drawing, made);
    return made;
  }

  // Draws with `at`, the canvas position of every point (as from `position`).
  function paint(ctx, drawing, at, { width = 1.5, dot = 2.5 } = {}) {
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    const trace = ([from, to]) => {
      ctx.moveTo(at[2 * from], at[2 * from + 1]);
      for (let i = from + 1; i < to; i++) ctx.lineTo(at[2 * i], at[2 * i + 1]);
    };
    const alpha = ctx.globalAlpha;
    shapes(drawing).byColor.forEach(({ points, lines, areas }, color) => {
      ctx.strokeStyle = ctx.fillStyle = color;
      if (areas.length) {
        ctx.beginPath();
        areas.forEach((rings) => rings.forEach(trace));
        ctx.globalAlpha = alpha * 0.15;
        ctx.fill('evenodd');
        ctx.globalAlpha = alpha;
        ctx.stroke();
      }
      ctx.beginPath();
      lines.forEach(trace);
      ctx.stroke();
      points.forEach((i) => ctx.fillRect(at[2 * i] - dot, at[2 * i + 1] - dot, 2 * dot, 2 * dot));
    });
  }

  // Faster drawing when the whole drawing moves by one affine [a,b,c,d,e,f]:
  // its outlines are made once and the canvas moves them.
  const pathsOf = new WeakMap();
  function paintMoved(ctx, drawing, m, { width = 1.5, dot = 2.5 } = {}) {
    if (!pathsOf.has(drawing)) {
      const { uv, byColor } = shapes(drawing);
      const trace = (path, [from, to]) => {
        path.moveTo(uv[2 * from], uv[2 * from + 1]);
        for (let i = from + 1; i < to; i++) path.lineTo(uv[2 * i], uv[2 * i + 1]);
      };
      const paths = [];
      byColor.forEach(({ points, lines, areas }, color) => {
        const area = new Path2D(), line = new Path2D();
        areas.forEach((rings) => rings.forEach((r) => trace(area, r)));
        lines.forEach((l) => trace(line, l));
        paths.push({ color, area: areas.length ? area : null, line, points });
      });
      pathsOf.set(drawing, paths);
    }
    const { uv } = shapes(drawing);
    const alpha = ctx.globalAlpha, base = ctx.getTransform();
    const scale = Math.sqrt(Math.abs(m[0] * m[4] - m[1] * m[3])) || 1;
    pathsOf.get(drawing).forEach(({ color, area, line, points }) => {
      ctx.strokeStyle = ctx.fillStyle = color;
      ctx.lineJoin = 'round';
      ctx.transform(m[0], m[3], m[1], m[4], m[2], m[5]);
      ctx.lineWidth = width / scale; // the same on screen at any size
      if (area) {
        ctx.globalAlpha = alpha * 0.15;
        ctx.fill(area, 'evenodd');
        ctx.globalAlpha = alpha;
        ctx.stroke(area);
      }
      ctx.stroke(line);
      ctx.setTransform(base);
      points.forEach((i) => {
        const x = m[0] * uv[2 * i] + m[1] * uv[2 * i + 1] + m[2], y = m[3] * uv[2 * i] + m[4] * uv[2 * i + 1] + m[5];
        ctx.fillRect(x - dot, y - dot, 2 * dot, 2 * dot);
      });
    });
  }

  // Where every point goes under one affine [a,b,c,d,e,f].
  function position(drawing, m) {
    const { uv } = shapes(drawing);
    const at = new Float64Array(uv.length);
    for (let i = 0; i < uv.length; i += 2) {
      at[i] = m[0] * uv[i] + m[1] * uv[i + 1] + m[2];
      at[i + 1] = m[3] * uv[i] + m[4] * uv[i + 1] + m[5];
    }
    return at;
  }

  // The drawing as a picture, for the popup.
  function preview(drawing, width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const k = width / drawing.naturalWidth;
    paintMoved(canvas.getContext('2d'), drawing, [k, 0, 0, 0, k, 0], { width: 2, dot: 3 });
    return canvas;
  }

  // The drawing as a picture as large as the drawing itself.
  const pictureOf = new WeakMap();
  function picture(drawing) {
    if (!pictureOf.has(drawing)) {
      pictureOf.set(drawing, preview(drawing, Math.ceil(drawing.naturalWidth), Math.ceil(drawing.naturalHeight)));
    }
    return pictureOf.get(drawing);
  }

  // ---------- Placed drawing -> map layers ----------

  // `locate` takes [[u, v], ...] and returns map positions { lat, lng }.
  function toLayers(drawing, locate) {
    return drawing.layers.map((l) => ({
      name: l.name,
      colors: new WeakMap(),
      geojson: { type: 'FeatureCollection', features: l.features },
    })).map((layer) => {
      const uv = [];
      layer.geojson.features.forEach((f) => eachPoint(f.geometry, (p) => uv.push([p[0], p[1]])));
      const at = locate(uv);
      let i = 0;
      const features = layer.geojson.features.map((f) => {
        const made = {
          type: 'Feature', id: f.id, properties: f.properties || {},
          geometry: mapPoints(f.geometry, ([, , ...z]) => { const p = at[i++]; return [+p.lng.toFixed(9), +p.lat.toFixed(9), ...z]; }),
        };
        layer.colors.set(made, f.color);
        return made;
      });
      return { ...layer, geojson: { type: 'FeatureCollection', features } };
    });
  }

  const api = { fromSource, edit, shapes, paint, paintMoved, position, preview, picture, toLayers };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VectorGeoref = api;
}(typeof self !== 'undefined' ? self : this));
