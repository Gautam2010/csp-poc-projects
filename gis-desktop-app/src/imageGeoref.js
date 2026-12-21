// ---------- In-map image georeferencing (rubber sheet) ----------
// Loaded after the main inline script in index.html; uses its globals:
// map, createLayerPane, registerLayerEntry, removeLayer, renderLayersPanel.
//
// The "image" can also be a vector drawing (DXF, Shapefile, ...), which
// vectorGeoref.js makes look like one. Every step is the same; only Finish
// differs, leaving editable vector layers instead of a picture.
//
// Workflow:
//   1. "Georeference Image or Drawing" → drop or pick a file, rotate / crop it in the
//      popup; it is then placed over the centre of the current view.
//   2. With 0 GCPs: drag the centre handle to move, the round handle to
//      rotate, the square corner handle to resize.
//   3. "Add GCP" then click a spot on the image to pin it. Drag a GCP to
//      where that spot really is on the map: the image follows while every
//      other GCP stays locked in place.
//        1 GCP  → image slides (rotate/resize handles pivot on it)
//        2 GCPs → rotate + scale through both points
//        3 GCPs → affine through all three
//        4+     → rubber sheet: each GCP is matched exactly, the image is
//                 warped piecewise between them (triangulated mesh).
//   Right-click a GCP to delete it.
//   4. "Finish" keeps the image as a raster layer in the Layers panel, or a
//      drawing as vector layers.
(function () {
  const crs = L.CRS.EPSG3857;
  const proj = (latlng) => crs.project(latlng); // metres, y = north
  const unproj = (p) => crs.unproject(L.point(p.x, p.y));

  // ---------- small maths helpers ----------
  // Affine [a,b,c,d,e,f]: X = a*u + b*v + c ; Y = d*u + e*v + f
  const applyAff = (m, u, v) => ({ x: m[0] * u + m[1] * v + m[2], y: m[3] * u + m[4] * v + m[5] });

  function solve3(M, r) {
    const det = (A) =>
      A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) -
      A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) +
      A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
    const D = det(M);
    if (Math.abs(D) < 1e-12) return null;
    return [0, 1, 2].map((k) => det(M.map((row, i) => row.map((val, j) => (j === k ? r[i] : val)))) / D);
  }

  // Least-squares affine (exact for 3 pairs). src: {u,v}, dst: {x,y}
  function fitAffine(src, dst) {
    const N = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
    src.forEach((s, i) => {
      const r = [s.u, s.v, 1];
      for (let j = 0; j < 3; j++) {
        for (let k = 0; k < 3; k++) N[j][k] += r[j] * r[k];
        bx[j] += r[j] * dst[i].x;
        by[j] += r[j] * dst[i].y;
      }
    });
    const X = solve3(N, bx), Y = solve3(N, by);
    return X && Y ? [...X, ...Y] : null;
  }

  function invertAff(m) {
    const det = m[0] * m[4] - m[1] * m[3];
    if (Math.abs(det) < 1e-15) return null;
    const ia = m[4] / det, ib = -m[1] / det, id = -m[3] / det, ie = m[0] / det;
    return [ia, ib, -(ia * m[2] + ib * m[5]), id, ie, -(id * m[2] + ie * m[5])];
  }

  // Bowyer–Watson Delaunay on {u,v}; returns index triples.
  function delaunay(pts) {
    const xs = pts.map((p) => p.u), ys = pts.map((p) => p.v);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    const dm = Math.max(Math.max(...xs) - minX, Math.max(...ys) - minY) * 20 + 1;
    const all = pts.concat([
      { u: minX - dm, v: minY - dm },
      { u: minX + 2 * dm, v: minY - dm },
      { u: minX - dm, v: minY + 2 * dm },
    ]);
    const n = pts.length;
    const circ = (t) => {
      const [a, b, c] = t.map((i) => all[i]);
      const d = 2 * (a.u * (b.v - c.v) + b.u * (c.v - a.v) + c.u * (a.v - b.v));
      if (Math.abs(d) < 1e-12) return { x: 0, y: 0, r2: Infinity };
      const a2 = a.u * a.u + a.v * a.v, b2 = b.u * b.u + b.v * b.v, c2 = c.u * c.u + c.v * c.v;
      const x = (a2 * (b.v - c.v) + b2 * (c.v - a.v) + c2 * (a.v - b.v)) / d;
      const y = (a2 * (c.u - b.u) + b2 * (a.u - c.u) + c2 * (b.u - a.u)) / d;
      return { x, y, r2: (a.u - x) ** 2 + (a.v - y) ** 2 };
    };
    let tris = [{ t: [n, n + 1, n + 2] }];
    tris[0].c = circ(tris[0].t);
    for (let i = 0; i < n; i++) {
      const p = all[i];
      const bad = tris.filter((T) => (p.u - T.c.x) ** 2 + (p.v - T.c.y) ** 2 < T.c.r2);
      const edges = [];
      bad.forEach((T) => {
        [[T.t[0], T.t[1]], [T.t[1], T.t[2]], [T.t[2], T.t[0]]].forEach((e) => {
          const k = edges.findIndex((f) => (f[0] === e[1] && f[1] === e[0]) || (f[0] === e[0] && f[1] === e[1]));
          if (k >= 0) edges.splice(k, 1); else edges.push(e);
        });
      });
      tris = tris.filter((T) => !bad.includes(T));
      edges.forEach((e) => {
        const T = { t: [e[0], e[1], i] };
        T.c = circ(T.t);
        tris.push(T);
      });
    }
    return tris.filter((T) => T.t.every((i) => i < n)).map((T) => T.t);
  }

  // ---------- canvas layer that draws the (warped) image ----------
  const WarpImageLayer = L.Layer.extend({
    initialize(session, options) {
      this._s = session;
      L.setOptions(this, options);
    },
    onAdd(m) {
      this._canvas = L.DomUtil.create('canvas', 'leaflet-zoom-hide georef-canvas');
      this.getPane().appendChild(this._canvas);
      m.on('move zoomend viewreset resize', this.redraw, this);
      this.redraw();
    },
    onRemove(m) {
      m.off('move zoomend viewreset resize', this.redraw, this);
      L.DomUtil.remove(this._canvas);
      this._canvas = null;
    },
    redraw() {
      const cv = this._canvas;
      if (!cv || !this._map) return;
      const size = this._map.getSize();
      const dpr = window.devicePixelRatio || 1;
      if (cv.width !== size.x * dpr || cv.height !== size.y * dpr) {
        cv.width = size.x * dpr;
        cv.height = size.y * dpr;
        cv.style.width = size.x + 'px';
        cv.style.height = size.y + 'px';
      }
      L.DomUtil.setPosition(cv, this._map.containerPointToLayerPoint([0, 0]));
      const ctx = cv.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.globalAlpha = this._s.opacity;
      let img = this._s.img;
      const mesh = this._s.screenMesh();
      if (img.vector) {
        // A big drawing is too slow to redraw while it moves. Until it stops,
        // it is shown as a picture of itself, like an image.
        clearTimeout(this._sharpen);
        if (this._slow && !this._sharpening) {
          this._sharpen = setTimeout(() => { this._sharpening = true; this.redraw(); this._sharpening = false; }, 150);
          img = window.VectorGeoref.picture(img);
        } else {
          const started = performance.now();
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          if (mesh.global) window.VectorGeoref.paintMoved(ctx, img, mesh.global);
          else window.VectorGeoref.paint(ctx, img, this._s.vertexPositions(mesh));
          // The canvas finishes drawing later, so time alone undercounts.
          this._slow = performance.now() - started > 25 || window.VectorGeoref.shapes(img).uv.length > 2 * 60000;
          return;
        }
      }
      if (mesh.global) {
        const m = mesh.global;
        ctx.setTransform(dpr * m[0], dpr * m[3], dpr * m[1], dpr * m[4], dpr * m[2], dpr * m[5]);
        ctx.drawImage(img, 0, 0);
        return;
      }
      mesh.tris.forEach(({ src, dst }) => {
        const m = fitAffine(src, dst);
        if (!m) return;
        // Grow the clip triangle ~0.7px about its centroid to hide seams.
        const cx = (dst[0].x + dst[1].x + dst[2].x) / 3, cy = (dst[0].y + dst[1].y + dst[2].y) / 3;
        const grow = (p) => {
          const dx = p.x - cx, dy = p.y - cy, l = Math.hypot(dx, dy) || 1;
          return { x: p.x + (dx / l) * 0.7, y: p.y + (dy / l) * 0.7 };
        };
        const g = dst.map(grow);
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.beginPath();
        ctx.moveTo(g[0].x, g[0].y);
        ctx.lineTo(g[1].x, g[1].y);
        ctx.lineTo(g[2].x, g[2].y);
        ctx.closePath();
        ctx.clip();
        ctx.setTransform(dpr * m[0], dpr * m[3], dpr * m[1], dpr * m[4], dpr * m[2], dpr * m[5]);
        ctx.drawImage(img, 0, 0);
        ctx.restore();
      });
    },
  });

  // ---------- session ----------
  let S = null; // active editing session

  function makeSession(img, name) {
    const w = img.naturalWidth, h = img.naturalHeight;
    const size = map.getSize();
    const c = proj(map.getCenter());
    // Fit ~60% of the view.
    const mPerScreenPx =
      proj(map.containerPointToLatLng([size.x, 0])).x - proj(map.containerPointToLatLng([0, 0])).x;
    const s = Math.min((size.x * 0.6) / w, (size.y * 0.6) / h) * (mPerScreenPx / size.x);

    const sess = {
      img, w, h, name,
      base: { cx: c.x, cy: c.y, rot: 0, s },
      gcps: [], // { src:{u,v}, tgt: LatLng, marker }
      opacity: 0.7,
      addingGcp: false,

      baseMatrix() {
        const { cx, cy, rot, s } = this.base;
        const a = s * Math.cos(rot), b = s * Math.sin(rot), d = s * Math.sin(rot), e = -s * Math.cos(rot);
        return [a, b, cx - a * w / 2 - b * h / 2, d, e, cy - d * w / 2 - e * h / 2];
      },
      // Global image-px → projected-metres transform from the GCPs.
      globalMatrix() {
        const g = this.gcps;
        if (g.length === 0) return this.baseMatrix();
        if (g.length === 1) {
          const m = this.baseMatrix();
          const at = applyAff(m, g[0].src.u, g[0].src.v), t = proj(g[0].tgt);
          m[2] += t.x - at.x;
          m[5] += t.y - at.y;
          return m;
        }
        if (g.length === 2) {
          // similarity via complex numbers: z = u - i v, Z = X + iY
          const z1 = { r: g[0].src.u, i: -g[0].src.v }, z2 = { r: g[1].src.u, i: -g[1].src.v };
          const Z1 = proj(g[0].tgt), Z2 = proj(g[1].tgt);
          const dz = { r: z2.r - z1.r, i: z2.i - z1.i }, dZ = { r: Z2.x - Z1.x, i: Z2.y - Z1.y };
          const den = dz.r * dz.r + dz.i * dz.i || 1e-12;
          const mr = (dZ.r * dz.r + dZ.i * dz.i) / den, mi = (dZ.i * dz.r - dZ.r * dz.i) / den;
          const tx = Z1.x - (mr * z1.r - mi * z1.i), ty = Z1.y - (mi * z1.r + mr * z1.i);
          return [mr, mi, tx, mi, -mr, ty];
        }
        return fitAffine(g.map((p) => p.src), g.map((p) => proj(p.tgt))) || this.baseMatrix();
      },
      toScreen(p) {
        return map.latLngToContainerPoint(unproj(p));
      },
      // Either { global: affine img→screen } or { tris: [{src,dst}] }.
      screenMesh() {
        const G = this.globalMatrix();
        const corners = [{ u: 0, v: 0 }, { u: w, v: 0 }, { u: w, v: h }, { u: 0, v: h }];
        if (this.gcps.length < 4) {
          const scr = corners.slice(0, 3).map((c) => this.toScreen(applyAff(G, c.u, c.v)));
          const m = fitAffine(corners.slice(0, 3), scr);
          return m ? { global: m, corners, cornerScr: corners.map((c) => applyAffScreen(m, c)) } : { tris: [] };
        }
        const verts = this.gcps.map((g) => ({ src: g.src, dst: map.latLngToContainerPoint(g.tgt) }));
        corners.forEach((c) => {
          // skip a corner if a GCP sits on it already
          if (!this.gcps.some((g) => Math.abs(g.src.u - c.u) < 1 && Math.abs(g.src.v - c.v) < 1)) {
            verts.push({ src: c, dst: this.toScreen(applyAff(G, c.u, c.v)) });
          }
        });
        const tris = delaunay(verts.map((v) => v.src)).map((t) => ({
          src: t.map((i) => verts[i].src),
          dst: t.map((i) => verts[i].dst),
        }));
        return { tris };
      },
      // Where each point of a vector drawing is on screen. Which triangle of
      // the rubber sheet a point is in depends only on where the GCPs are in
      // the drawing, so dragging one doesn't look that up again.
      vertexPositions(mesh) {
        const VG = window.VectorGeoref;
        if (mesh.global) return VG.position(img, mesh.global);
        const G = this.globalMatrix();
        const corners = [{ u: 0, v: 0 }, { u: w, v: 0 }, { u: w, v: h }];
        const all = fitAffine(corners, corners.map((c) => this.toScreen(applyAff(G, c.u, c.v))));
        if (!all) return new Float64Array(VG.shapes(img).uv.length);
        const at = VG.position(img, all); // for points no triangle covers
        const { uv } = VG.shapes(img);
        const key = JSON.stringify(mesh.tris.map((t) => t.src));
        if (!this.inTri || this.inTri.key !== key) {
          const index = new Int32Array(uv.length / 2).fill(-1);
          mesh.tris.forEach(({ src: [a, b, c] }, t) => {
            const den = (b.v - c.v) * (a.u - c.u) + (c.u - b.u) * (a.v - c.v);
            for (let i = 0; i < index.length; i++) {
              if (index[i] >= 0) continue;
              const u = uv[2 * i] - c.u, v = uv[2 * i + 1] - c.v;
              const l1 = ((b.v - c.v) * u + (c.u - b.u) * v) / den, l2 = ((c.v - a.v) * u + (a.u - c.u) * v) / den;
              if (l1 >= -1e-6 && l2 >= -1e-6 && 1 - l1 - l2 >= -1e-6) index[i] = t;
            }
          });
          this.inTri = { key, index };
        }
        const fits = mesh.tris.map(({ src, dst }) => fitAffine(src, dst));
        this.inTri.index.forEach((t, i) => {
          const m = t >= 0 && fits[t];
          if (!m) return;
          at[2 * i] = m[0] * uv[2 * i] + m[1] * uv[2 * i + 1] + m[2];
          at[2 * i + 1] = m[3] * uv[2 * i] + m[4] * uv[2 * i + 1] + m[5];
        });
        return at;
      },
      // The drawing's own point nearest to a screen point, within `reach` px.
      nearestVertex(pt, reach) {
        const at = this.vertexPositions(this.screenMesh());
        let best = -1, dist = reach * reach;
        for (let i = 0; i < at.length; i += 2) {
          const d = (at[i] - pt.x) ** 2 + (at[i + 1] - pt.y) ** 2;
          if (d < dist) { dist = d; best = i; }
        }
        if (best < 0) return null;
        const { uv } = window.VectorGeoref.shapes(img);
        return { u: uv[best], v: uv[best + 1] };
      },
      // Screen point → image pixel, or null if not on the image.
      screenToImage(pt) {
        const mesh = this.screenMesh();
        let uv = null;
        if (mesh.global) {
          const inv = invertAff(mesh.global);
          if (inv) uv = applyAff(inv, pt.x, pt.y);
          if (uv) uv = { u: uv.x, v: uv.y };
        } else {
          for (const { src, dst } of mesh.tris) {
            const m = fitAffine(dst.map((d) => ({ u: d.x, v: d.y })), src.map((s) => ({ x: s.u, y: s.v })));
            if (!m) continue;
            // barycentric inside-test in screen space
            const [a, b, c] = dst;
            const den = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
            const l1 = ((b.y - c.y) * (pt.x - c.x) + (c.x - b.x) * (pt.y - c.y)) / den;
            const l2 = ((c.y - a.y) * (pt.x - c.x) + (a.x - c.x) * (pt.y - c.y)) / den;
            if (l1 >= -1e-6 && l2 >= -1e-6 && 1 - l1 - l2 >= -1e-6) {
              const r = applyAff(m, pt.x, pt.y);
              uv = { u: r.x, v: r.y };
              break;
            }
          }
        }
        if (!uv || uv.u < 0 || uv.v < 0 || uv.u > w || uv.v > h) return null;
        return uv;
      },
      // Image pixel → map LatLng, following the rubber-sheet mesh when
      // there are 4+ GCPs (built once per call to imagesToLatLngs).
      imagesToLatLngs(uvs) {
        const G = this.globalMatrix();
        if (this.gcps.length < 4) return uvs.map(([u, v]) => unproj(applyAff(G, u, v)));
        const verts = this.gcps.map((g) => ({ src: g.src, dst: proj(g.tgt) }));
        [{ u: 0, v: 0 }, { u: w, v: 0 }, { u: w, v: h }, { u: 0, v: h }].forEach((c) => {
          if (!this.gcps.some((g) => Math.abs(g.src.u - c.u) < 1 && Math.abs(g.src.v - c.v) < 1)) {
            verts.push({ src: c, dst: applyAff(G, c.u, c.v) });
          }
        });
        const tris = delaunay(verts.map((v) => v.src)).map((t) => {
          const src = t.map((i) => verts[i].src);
          return { src, m: fitAffine(src, t.map((i) => verts[i].dst)) };
        });
        return uvs.map(([u, v]) => {
          for (const { src: [a, b, c], m } of tris) {
            if (!m) continue;
            const den = (b.v - c.v) * (a.u - c.u) + (c.u - b.u) * (a.v - c.v);
            const l1 = ((b.v - c.v) * (u - c.u) + (c.u - b.u) * (v - c.v)) / den;
            const l2 = ((c.v - a.v) * (u - c.u) + (a.u - c.u) * (v - c.v)) / den;
            if (l1 >= -1e-6 && l2 >= -1e-6 && 1 - l1 - l2 >= -1e-6) return unproj(applyAff(m, u, v));
          }
          return unproj(applyAff(G, u, v));
        });
      },
      // Re-derive move/rotate/scale from the current fit so changing the
      // number of GCPs never makes the image jump.
      rebase() {
        const G = this.globalMatrix();
        const c = applyAff(G, w / 2, h / 2);
        this.base = { cx: c.x, cy: c.y, rot: Math.atan2(G[3], G[0]), s: Math.hypot(G[0], G[3]) };
      },
    };
    return sess;
  }
  function applyAffScreen(m, c) {
    const p = applyAff(m, c.u, c.v);
    return L.point(p.x, p.y);
  }

  // ---------- handles (move / rotate / scale) ----------
  function handleIcon(cls, html) {
    return L.divIcon({ className: 'georef-handle ' + cls, html: html || '', iconSize: [16, 16], iconAnchor: [8, 8] });
  }

  function imgPtLatLng(u, v) {
    return unproj(applyAff(S.globalMatrix(), u, v));
  }

  function createHandles() {
    S.handles = {
      move: L.marker([0, 0], { draggable: true, icon: handleIcon('move', '<i class="bi bi-arrows-move"></i>'), zIndexOffset: 1000 }),
      rotate: L.marker([0, 0], { draggable: true, icon: handleIcon('rotate', '<i class="bi bi-arrow-clockwise"></i>'), zIndexOffset: 1000 }),
      scale: L.marker([0, 0], { draggable: true, icon: handleIcon('scale', '<i class="bi bi-arrows-angle-expand"></i>'), zIndexOffset: 1000 }),
    };
    S.outline = L.polygon([], { color: '#22d3ee', weight: 1, dashArray: '4 4', fill: false, interactive: false }).addTo(map);
    S.rotLine = L.polyline([], { color: '#22d3ee', weight: 1, interactive: false }).addTo(map);
    Object.values(S.handles).forEach((h) => h.addTo(map));

    const pivot = () => (S.gcps.length === 1 ? proj(S.gcps[0].tgt) : { x: S.base.cx, y: S.base.cy });
    let start = null;
    const onStart = (e) => {
      const p = proj(e.target.getLatLng()), c = pivot();
      start = { ang: Math.atan2(p.y - c.y, p.x - c.x), dist: Math.hypot(p.x - c.x, p.y - c.y), rot: S.base.rot, s: S.base.s };
    };
    S.handles.rotate.on('dragstart', onStart).on('drag', (e) => {
      const p = proj(e.target.getLatLng()), c = pivot();
      S.base.rot = start.rot + Math.atan2(p.y - c.y, p.x - c.x) - start.ang;
      refresh(e.target);
    });
    S.handles.scale.on('dragstart', onStart).on('drag', (e) => {
      const p = proj(e.target.getLatLng()), c = pivot();
      S.base.s = start.s * Math.max(0.01, Math.hypot(p.x - c.x, p.y - c.y) / start.dist);
      refresh(e.target);
    });
    S.handles.move.on('drag', (e) => {
      const p = proj(e.target.getLatLng());
      S.base.cx = p.x;
      S.base.cy = p.y;
      refresh(e.target);
    });
    [S.handles.rotate, S.handles.scale, S.handles.move].forEach((h) => h.on('dragend', () => refresh()));
  }

  function removeHandles() {
    if (!S || !S.handles) return;
    Object.values(S.handles).forEach((h) => map.removeLayer(h));
    map.removeLayer(S.outline);
    map.removeLayer(S.rotLine);
    S.handles = null;
  }

  // Redraw image + reposition helpers. `dragging` = the marker being dragged
  // (left where the mouse is).
  function refresh(dragging) {
    if (!S) return;
    S.layer.redraw();
    const { w, h } = S;
    if (S.handles) {
      const n = S.gcps.length;
      const outline = [[0, 0], [w, 0], [w, h], [0, h]].map(([u, v]) => imgPtLatLng(u, v));
      S.outline.setLatLngs(n >= 4 ? [] : outline);
      const top = imgPtLatLng(w / 2, 0);
      // Rotate handle sits a fixed ~40 screen px above the top edge.
      const topScr = map.latLngToContainerPoint(top);
      const cScr = map.latLngToContainerPoint(imgPtLatLng(w / 2, h / 2));
      const dir = topScr.subtract(cScr);
      const len = Math.hypot(dir.x, dir.y) || 1;
      const rotLL = map.containerPointToLatLng(topScr.add(L.point((dir.x / len) * 40, (dir.y / len) * 40)));
      S.rotLine.setLatLngs(n >= 2 ? [] : [top, rotLL]);
      const show = (hdl, on, ll) => {
        const el = hdl.getElement();
        if (el) el.style.display = on ? '' : 'none';
        if (on && hdl !== dragging) hdl.setLatLng(ll);
      };
      show(S.handles.move, n === 0, imgPtLatLng(w / 2, h / 2));
      show(S.handles.rotate, n <= 1, rotLL);
      show(S.handles.scale, n <= 1, imgPtLatLng(w, h));
    }
    updatePanel();
  }

  // ---------- GCPs ----------
  function gcpIcon(i) {
    return L.divIcon({ className: 'georef-gcp', html: `<span>${i + 1}</span>`, iconSize: [18, 18], iconAnchor: [9, 9] });
  }
  function renumberGcps() {
    S.gcps.forEach((g, i) => g.marker.setIcon(gcpIcon(i)));
  }

  function addGcp(latlng) {
    const pt = map.latLngToContainerPoint(latlng);
    let uv = S.screenToImage(pt);
    // A drawing has exact corners, so a click near one means that corner.
    const corner = S.img.vector && S.nearestVertex(pt, 10);
    if (corner) {
      uv = corner;
      [latlng] = S.imagesToLatLngs([[uv.u, uv.v]]);
    }
    if (!uv) return false;
    const g = { src: { u: uv.u, v: uv.v }, tgt: latlng };
    g.marker = L.marker(latlng, { draggable: true, icon: gcpIcon(S.gcps.length), zIndexOffset: 2000 })
      .addTo(map)
      .bindTooltip('Drag to its true map position · right-click to delete', { direction: 'top', offset: [0, -10] });
    g.marker.on('drag', (e) => {
      g.tgt = e.target.getLatLng();
      refresh(e.target);
    });
    g.marker.on('dragstart', () => g.marker.getElement().classList.add('dragging'));
    g.marker.on('dragend', () => g.marker.getElement().classList.remove('dragging'));
    g.marker.on('contextmenu', (e) => {
      L.DomEvent.stop(e);
      removeGcp(g);
    });
    S.rebase();
    S.gcps.push(g);
    refresh();
    return true;
  }

  function removeGcp(g) {
    S.rebase();
    map.removeLayer(g.marker);
    S.gcps.splice(S.gcps.indexOf(g), 1);
    renumberGcps();
    refresh();
  }

  map.on('click', (e) => {
    if (!S || !S.addingGcp || currentTool === 'measure') return;
    if (!addGcp(e.latlng)) flashPanel(`Click on the ${S.img.vector ? 'drawing' : 'image'} to place a GCP`);
  });

  // ---------- panel ----------
  const panel = document.createElement('div');
  panel.className = 'georef-panel';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="georef-title"><i class="bi bi-pin-map"></i> Georeference <span id="grName"></span></div>
    <label class="georef-row">Opacity <input type="range" id="grOpacity" min="0" max="1" step="0.05" value="0.7" /></label>
    <div class="georef-row">
      <button id="grAddGcp" class="georef-btn"><i class="bi bi-plus-circle"></i> Add GCP</button>
      <button id="grUndoGcp" class="georef-btn" title="Remove last GCP"><i class="bi bi-arrow-counterclockwise"></i></button>
      <span id="grInfo" class="georef-info"></span>
    </div>
    <div class="georef-row georef-detect">
      <button id="grDetect" class="georef-btn" title="Trace every area enclosed by the plan's lines into polygons (one new layer)"><i class="bi bi-magic"></i> Auto-create plots</button>
      <label title="Pixels darker than this are treated as plan lines">Line <input type="number" id="grThr" min="20" max="250" value="120" /></label>
      <label title="Seal small breaks in lines (px)">Gap <input type="number" id="grGap" min="0" max="5" value="1" /></label>
      <label title="Remove text, numbers and hatching: dark marks smaller than this % of the image size are erased before tracing">Text % <input type="number" id="grText" min="0" max="5" step="0.1" value="1.2" /></label>
      <label title="Ignore areas smaller than this % of the image (text, hatching)">Min % <input type="number" id="grMin" min="0" max="10" step="0.01" value="0.02" /></label>
    </div>
    <div class="georef-row">
      <button id="grExportTif" class="georef-btn" title="Save the image as a georeferenced GeoTIFF (EPSG:4326)"><i class="bi bi-file-earmark-image"></i> Export GeoTIFF</button>
      <button id="grFinish" class="georef-btn primary"><i class="bi bi-check-lg"></i> Finish</button>
      <button id="grCancel" class="georef-btn"><i class="bi bi-x-lg"></i> Cancel</button>
    </div>`;
  document.querySelector('.map-area').appendChild(panel);
  L.DomEvent.disableClickPropagation(panel);
  L.DomEvent.disableScrollPropagation(panel);

  let flashTimer = null;
  function flashPanel(msg) {
    const info = document.getElementById('grInfo');
    info.textContent = msg;
    info.classList.add('warn');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { info.classList.remove('warn'); updatePanel(); }, 1500);
  }

  function updatePanel() {
    if (!S) return;
    const n = S.gcps.length;
    const modeText = ['free move/rotate/resize', 'slide', 'rotate + scale', 'affine'][n] || 'rubber sheet';
    const info = document.getElementById('grInfo');
    if (!info.classList.contains('warn')) info.textContent = `${n} GCP${n === 1 ? '' : 's'} · ${modeText}`;
    document.getElementById('grAddGcp').classList.toggle('active', S.addingGcp);
    document.getElementById('grUndoGcp').disabled = n === 0;
    if (currentTool !== 'measure') map.getContainer().classList.toggle('drawing-mode', S.addingGcp);
  }

  document.getElementById('grOpacity').addEventListener('input', (e) => {
    if (!S) return;
    S.opacity = +e.target.value;
    S.layer.redraw();
  });
  document.getElementById('grAddGcp').addEventListener('click', () => {
    if (!S) return;
    // Coming back from Measure: leave it (finishes any open measurement).
    if (currentTool === 'measure') {
      setTool('pan');
      S.addingGcp = true;
    } else {
      S.addingGcp = !S.addingGcp;
    }
    updatePanel();
  });
  document.getElementById('grUndoGcp').addEventListener('click', () => {
    if (S && S.gcps.length) removeGcp(S.gcps[S.gcps.length - 1]);
  });
  document.getElementById('grDetect').addEventListener('click', () => {
    if (!S) return;
    const doDetect = () => {
      const btn = document.getElementById('grDetect');
      btn.disabled = true;
      btn.innerHTML = '<i class="bi bi-hourglass-split"></i> Detecting…';
      setTimeout(() => {
        try {
        createPlotLayer(window.detectPlots(S.img, {
          threshold: +document.getElementById('grThr').value,
          closeGaps: +document.getElementById('grGap').value,
          minAreaPct: +document.getElementById('grMin').value,
          textPct: +document.getElementById('grText').value,
        }));
      } catch (err) {
        console.error(err);
        alert('Plot detection failed: ' + err.message);
      } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="bi bi-magic"></i> Auto-create plots';
      }
    }, 30);
    };
    if (S.gcps.length < 2) {
      flashPanel('Align the image first (2+ GCPs recommended)');
      (typeof window.showConfirm === 'function'
        ? window.showConfirm('The image has fewer than 2 GCPs, so plots may be placed inaccurately. Continue anyway?', { title: 'Low GCP Count' })
        : Promise.resolve(window.confirm('The image has fewer than 2 GCPs, so plots may be placed inaccurately. Continue anyway?'))
      ).then((ok) => { if (ok) doDetect(); });
    } else {
      doDetect();
    }
  });

  function createPlotLayer(found) {
    if (!found.length) {
      alert('No enclosed plots found. Try raising "Line" (lines lighter than expected) or "Gap" (broken lines), or lowering "Min %".');
      return;
    }
    const features = found.map((f, i) => {
      const ll = S.imagesToLatLngs(f.ring);
      const coords = ll.map((p) => [+p.lng.toFixed(8), +p.lat.toFixed(8)]);
      coords[coords.length - 1] = coords[0];
      return {
        type: 'Feature',
        properties: { plot_id: i + 1, area_m2: +geoArea(ll).toFixed(2), source: S.name },
        geometry: { type: 'Polygon', coordinates: [coords] },
      };
    });
    const { id, paneName } = createLayerPane();
    const entry = {
      id, paneName, type: 'vector', key: 'plots-' + id,
      label: 'Plots: ' + S.name + ' (' + features.length + ')',
      icon: 'bi-grid-3x3', visible: true, selected: new Set(),
      extra: { geojson: { type: 'FeatureCollection', features } },
    };
    entry.layer = buildVectorLeafletLayer(entry);
    registerLayerEntry(entry);
    flashPanel(features.length + ' plots created');
  }

  // Geodesic polygon area in m² (spherical excess).
  function geoArea(ll) {
    const R = 6378137, r = Math.PI / 180;
    let a = 0;
    for (let i = 0; i < ll.length - 1; i++) {
      a += (ll[i + 1].lng - ll[i].lng) * r * (2 + Math.sin(ll[i].lat * r) + Math.sin(ll[i + 1].lat * r));
    }
    return Math.abs((a * R * R) / 2);
  }

  // Frozen copy of everything the GeoTIFF export needs: control points
  // that reproduce exactly what is on screen.
  function exportSnapshot(sess) {
    const { w, h } = sess;
    const corners = [[0, 0], [w, 0], [w, h], [0, h]];
    const tps = sess.gcps.length >= 4;
    const pts = tps
      ? sess.gcps.map((g) => [g.src.u, g.src.v]).concat(
          corners.filter(([u, v]) => !sess.gcps.some((g) => Math.abs(g.src.u - u) < 1 && Math.abs(g.src.v - v) < 1)))
      : corners;
    const ll = sess.imagesToLatLngs(pts);
    return {
      img: sess.img,
      name: sess.name,
      tps,
      gcps: pts.map(([u, v], i) => ({ pixelX: u, pixelY: v, lat: ll[i].lat, lon: ll[i].lng })),
    };
  }

  window.exportGeorefTiff = async function (snap) {
    try {
      const cv = document.createElement('canvas');
      cv.width = snap.img.naturalWidth;
      cv.height = snap.img.naturalHeight;
      cv.getContext('2d').drawImage(snap.img, 0, 0);
      const pngBase64 = cv.toDataURL('image/png').split(',')[1];
      const res = await window.gisAPI.exportGeorefTiff({
        suggestedName: snap.name.replace(/\.[^.]+$/, '') + '_georef.tif',
        pngBase64,
        gcps: snap.gcps,
        tps: snap.tps,
      });
      if (res) alert('GeoTIFF saved:\n' + res.out_path);
    } catch (err) {
      console.error(err);
      alert('GeoTIFF export failed: ' + err.message);
    }
  };

  document.getElementById('grExportTif').addEventListener('click', () => {
    if (S) window.exportGeorefTiff(exportSnapshot(S));
  });

  document.getElementById('grFinish').addEventListener('click', () => endSession(true));
  document.getElementById('grCancel').addEventListener('click', () => endSession(false));

  function endSession(keep) {
    if (!S) return;
    removeHandles();
    S.gcps.forEach((g) => map.removeLayer(g.marker));
    map.getContainer().classList.remove('drawing-mode');
    const entry = S.entry;
    if (keep && S.img.vector) {
      finishDrawing();
    } else if (keep) {
      entry.extra = {
        georef: {
          gcps: S.gcps.map((g) => ({ pixel: [g.src.u, g.src.v], lat: g.tgt.lat, lng: g.tgt.lng })),
          affine: S.globalMatrix(), // image px → EPSG:3857 metres
        },
      };
      entry.georefExport = exportSnapshot(S);
      renderLayersPanel();
      // Keep the warp frozen but drop editing affordances.
      S.addingGcp = false;
    } else {
      removeLayer(entry.id);
    }
    panel.hidden = true;
    S = null;
  }

  // The placed drawing becomes ordinary vector layers, like imported ones: they
  // can be selected, deleted, exported and sent to the server.
  function finishDrawing() {
    const layers = window.VectorGeoref.toLayers(S.img, (uvs) => S.imagesToLatLngs(uvs));
    const georef = {
      gcps: S.gcps.map((g) => ({ pixel: [g.src.u, g.src.v], lat: g.tgt.lat, lng: g.tgt.lng })),
      affine: S.globalMatrix(),
    };
    removeLayer(S.entry.id);
    layers.forEach(({ name, colors, geojson }) => {
      const { id, paneName } = createLayerPane();
      const entry = {
        id, paneName, type: 'vector', key: 'georef-vector-' + id,
        label: 'Georef: ' + S.name + (layers.length > 1 ? ' — ' + name : ''),
        icon: 'bi-bounding-box', visible: true, selected: new Set(), extra: { geojson, georef },
        styleFn: (f) => (colors.has(f) ? { color: colors.get(f), fillColor: colors.get(f) } : {}),
      };
      entry.layer = buildVectorLeafletLayer(entry);
      registerLayerEntry(entry);
    });
    const n = S.img.count;
    showResultToast(`${n} object${n === 1 ? '' : 's'} placed. Export them from the Layers panel.`);
  }

  // ---------- entry point ----------
  function startSession(img, name) {
    if (S) endSession(true);
    if (typeof setTool === 'function') setTool('pan');
    S = makeSession(img, name);
    const { id, paneName } = createLayerPane();
    S.layer = new WarpImageLayer(S, { pane: paneName });
    S.entry = registerLayerEntry({
      id, paneName, type: 'raster', key: 'warp-' + id,
      label: 'Georef: ' + name, icon: 'bi-pin-map', layer: S.layer, visible: true,
    });
    createHandles();
    document.getElementById('grName').textContent = '— ' + name;
    document.getElementById('grOpacity').value = S.opacity;
    // These two work on pixels.
    panel.querySelector('.georef-detect').style.display = img.vector ? 'none' : '';
    document.getElementById('grExportTif').style.display = img.vector ? 'none' : '';
    panel.hidden = false;
    refresh();
  }

  // ---------- popup: choose, rotate, crop ----------
  const $ = (id) => document.getElementById(id);
  const modal = $('georefImageModal');
  const canvas = $('giCanvas');
  const ctx = canvas.getContext('2d');
  const HANDLE = 9; // half size of the area that grabs a crop handle, screen px
  const PAD = 14; // room around the picture for the handles

  // The picture being prepared: { img, name, preview, turns, fine, crop }.
  //   turns  quarter turns clockwise; fine: extra degrees
  //   crop   [left, top, right, bottom] in image px, measured from the middle of
  //          the picture after rotating. null = all of it.
  let E = null;
  let view = null; // how E is drawn now: { scale, cx, cy }
  let drag = null;
  let loadId = 0;

  const angleOf = (e) => ((e.turns * 90 + e.fine) * Math.PI) / 180;
  function rotatedSize(e) {
    const w = e.img.naturalWidth, h = e.img.naturalHeight;
    const c = Math.abs(Math.cos(angleOf(e))), s = Math.abs(Math.sin(angleOf(e)));
    return { w: Math.max(1, Math.round(w * c + h * s)), h: Math.max(1, Math.round(w * s + h * c)) };
  }
  function fullCrop(e) {
    const { w, h } = rotatedSize(e);
    return [-w / 2, -h / 2, w / 2, h / 2];
  }
  const cropOf = (e) => e.crop || fullCrop(e);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  // Keeps a crop inside the picture after its angle changed.
  function fitCrop(e) {
    if (!e.crop) return;
    const full = fullCrop(e);
    const c = e.crop.map((v, i) => clamp(v, full[i % 2], full[(i % 2) + 2]));
    e.crop = c[2] - c[0] >= 1 && c[3] - c[1] >= 1 ? c : null;
  }

  function showError(text) {
    $('giError').textContent = text || '';
    $('giError').hidden = !text;
  }
  function showNote(text) {
    $('giNote').textContent = text || '';
    $('giNote').hidden = !text;
  }
  function showStep() {
    $('giDrop').hidden = !!E;
    $('giEditor').hidden = $('giFooter').hidden = !E;
  }
  function openModal() {
    loadId++;
    E = null;
    drag = null;
    showError('');
    showNote('');
    showStep();
    modal.hidden = false;
    $('giImport').focus();
  }
  function closeModal() {
    loadId++; // ignore a picture that is still loading
    modal.hidden = true;
    E = null;
    drag = null;
    $('giPlace').disabled = false;
  }

  function loadFile(file) {
    const id = ++loadId;
    showError('');
    if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)) { loadOther(file, id); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (id !== loadId) { URL.revokeObjectURL(url); return; }
      startEditing(img, file.name);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      if (id === loadId) showError(`Could not open "${file.name}". Use a PNG, JPEG, WebP, GIF or BMP image.`);
    };
    img.src = url;
  }

  // Everything the page can't show itself is read by the import layer.
  async function loadOther(file, id) {
    showLoader(`Opening ${file.name}…`);
    try {
      const source = await window.gisAPI.openGeorefSource(file);
      if (id !== loadId) return;
      if (source.error) throw new Error(source.error);
      if (source.kind === 'raster') {
        const img = new Image();
        img.src = 'data:image/png;base64,' + source.png_base64;
        await img.decode();
        if (id === loadId) startEditing(img, file.name);
        return;
      }
      const { drawing, notes } = window.VectorGeoref.fromSource(source);
      if (source.crs) notes.unshift(`This file already has map coordinates (${source.crs}). Import Vector Layer would place it by itself.`);
      startEditing(drawing, file.name, notes.join(' '));
    } catch (err) {
      console.error(err);
      if (id === loadId) showError(`Could not open "${file.name}": ${err.message}.`);
    } finally {
      hideLoader();
    }
  }

  function startEditing(img, name, note) {
    // A smaller copy keeps dragging smooth with big scans.
    const k = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * k)), height = Math.max(1, Math.round(img.naturalHeight * k));
    let preview;
    if (img.vector) {
      preview = window.VectorGeoref.preview(img, width, height);
    } else {
      preview = document.createElement('canvas');
      preview.width = width;
      preview.height = height;
      preview.getContext('2d').drawImage(img, 0, 0, width, height);
    }
    E = { img, name, preview, turns: 0, fine: 0, crop: null };
    $('giName').textContent = name;
    $('giName').title = name;
    showNote(note);
    showStep();
    syncAngle();
    draw();
    $('giPlace').focus();
  }

  function syncAngle() {
    $('giAngle').value = E.fine;
    $('giAngleNum').value = E.fine;
  }

  function draw() {
    if (!E) return;
    const stage = $('giStage');
    const W = stage.clientWidth, H = stage.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!W || !H) return;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const size = rotatedSize(E);
    const scale = Math.min((W - PAD * 2) / size.w, (H - PAD * 2) / size.h);
    view = { scale, cx: W / 2, cy: H / 2 };
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.translate(view.cx, view.cy);
    ctx.rotate(angleOf(E));
    const w = E.img.naturalWidth * scale, h = E.img.naturalHeight * scale;
    ctx.drawImage(E.preview, -w / 2, -h / 2, w, h);
    ctx.restore();

    const [l, t, r, b] = cropBox();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.rect(l, t, r - l, b - t);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1;
    ctx.strokeRect(l, t, r - l, b - t);
    if (drag || E.fine) { // thirds, to judge straightness by
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
      ctx.beginPath();
      [1 / 3, 2 / 3].forEach((f) => {
        ctx.moveTo(l + (r - l) * f, t); ctx.lineTo(l + (r - l) * f, b);
        ctx.moveTo(l, t + (b - t) * f); ctx.lineTo(r, t + (b - t) * f);
      });
      ctx.stroke();
    }
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#0e639c';
    handles().forEach(({ x, y }) => {
      ctx.fillRect(x - 4, y - 4, 8, 8);
      ctx.strokeRect(x - 4, y - 4, 8, 8);
    });
    const c = cropOf(E);
    const sides = [c[2] - c[0], c[3] - c[1]];
    $('giSize').textContent = E.img.vector
      ? `${E.img.count} object${E.img.count === 1 ? '' : 's'} · ${sides.map((v) => +(v / E.img.unit).toPrecision(4)).join(' × ')} units`
      : `${sides.map(Math.round).join(' × ')} px`;
  }

  // Crop rectangle on screen.
  function cropBox() {
    const c = cropOf(E);
    return [view.cx + c[0] * view.scale, view.cy + c[1] * view.scale, view.cx + c[2] * view.scale, view.cy + c[3] * view.scale];
  }
  // sx / sy: which sides a handle moves (-1 left/top, 1 right/bottom, 0 none).
  function handles() {
    const [l, t, r, b] = cropBox();
    const list = [];
    [-1, 0, 1].forEach((sx) => [-1, 0, 1].forEach((sy) => {
      if (sx || sy) list.push({ sx, sy, x: sx < 0 ? l : sx > 0 ? r : (l + r) / 2, y: sy < 0 ? t : sy > 0 ? b : (t + b) / 2 });
    }));
    return list.sort((p, q) => Math.abs(q.sx * q.sy) - Math.abs(p.sx * p.sy)); // corners first
  }
  // What a press at a screen position would drag.
  function hit(x, y) {
    const handle = handles().find((p) => Math.abs(p.x - x) <= HANDLE && Math.abs(p.y - y) <= HANDLE);
    if (handle) return { sx: handle.sx, sy: handle.sy };
    const [l, t, r, b] = cropBox();
    const inX = x > l - HANDLE && x < r + HANDLE, inY = y > t - HANDLE && y < b + HANDLE;
    if (inY && Math.abs(x - l) <= HANDLE) return { sx: -1, sy: 0 };
    if (inY && Math.abs(x - r) <= HANDLE) return { sx: 1, sy: 0 };
    if (inX && Math.abs(y - t) <= HANDLE) return { sx: 0, sy: -1 };
    if (inX && Math.abs(y - b) <= HANDLE) return { sx: 0, sy: 1 };
    return x > l && x < r && y > t && y < b ? { sx: 0, sy: 0 } : null;
  }
  function cursorFor(h) {
    if (!h) return 'default';
    if (!h.sx && !h.sy) return E.crop ? 'move' : 'default';
    if (!h.sx) return 'ns-resize';
    if (!h.sy) return 'ew-resize';
    return h.sx === h.sy ? 'nwse-resize' : 'nesw-resize';
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (!E || e.button !== 0) return;
    const h = hit(e.offsetX, e.offsetY);
    if (!h) return;
    e.preventDefault(); // no text selection while dragging outside the picture
    drag = { ...h, x: e.clientX, y: e.clientY, from: cropOf(E).slice() };
    draw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (E && !drag) canvas.style.cursor = cursorFor(hit(e.offsetX, e.offsetY));
  });
  // On window, so a drag goes on outside the picture.
  window.addEventListener('pointermove', (e) => {
    if (!E || !drag) return;
    let dx = (e.clientX - drag.x) / view.scale, dy = (e.clientY - drag.y) / view.scale;
    const full = fullCrop(E), c = drag.from.slice();
    // At least 10 image px, or 20 on screen, so the handles stay apart.
    const min = [0, 1].map((i) => Math.min(Math.max(10, 20 / view.scale), drag.from[i + 2] - drag.from[i]));
    if (!drag.sx && !drag.sy) {
      dx = clamp(dx, full[0] - c[0], full[2] - c[2]);
      dy = clamp(dy, full[1] - c[1], full[3] - c[3]);
      c[0] += dx; c[2] += dx; c[1] += dy; c[3] += dy;
    } else {
      if (drag.sx < 0) c[0] = clamp(c[0] + dx, full[0], c[2] - min[0]);
      if (drag.sx > 0) c[2] = clamp(c[2] + dx, c[0] + min[0], full[2]);
      if (drag.sy < 0) c[1] = clamp(c[1] + dy, full[1], c[3] - min[1]);
      if (drag.sy > 0) c[3] = clamp(c[3] + dy, c[1] + min[1], full[3]);
    }
    E.crop = c.every((v, i) => Math.abs(v - full[i]) < 0.5) ? null : c;
    draw();
  });
  const endDrag = () => { if (drag) { drag = null; draw(); } };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  new ResizeObserver(draw).observe($('giStage'));

  // The crop turns together with the picture.
  function turn(dir) {
    if (!E) return;
    E.turns = (E.turns + dir + 4) % 4;
    if (E.crop) {
      const [l, t, r, b] = E.crop;
      E.crop = dir > 0 ? [-b, l, -t, r] : [t, -r, b, -l];
    }
    fitCrop(E);
    draw();
  }
  $('giLeft').addEventListener('click', () => turn(-1));
  $('giRight').addEventListener('click', () => turn(1));
  function setFine(value) {
    if (!E) return;
    E.fine = clamp(Math.round((Number(value) || 0) * 10) / 10, -45, 45);
    fitCrop(E);
    draw();
  }
  $('giAngle').addEventListener('input', (e) => { setFine(e.target.value); if (E) $('giAngleNum').value = E.fine; });
  $('giAngleNum').addEventListener('input', (e) => { setFine(e.target.value); if (E) $('giAngle').value = E.fine; });
  $('giAngleNum').addEventListener('change', () => E && syncAngle());
  $('giReset').addEventListener('click', () => {
    if (!E) return;
    Object.assign(E, { turns: 0, fine: 0, crop: null });
    syncAngle();
    draw();
  });

  // The edited picture at full resolution; the original if nothing changed.
  async function render(e) {
    if (!e.crop && !e.turns && !e.fine) return e.img;
    const size = rotatedSize(e);
    const c = cropOf(e);
    // Whole pixels, so quarter turns and crops stay perfectly sharp.
    const x = Math.round(c[0] + size.w / 2), y = Math.round(c[1] + size.h / 2);
    const w = Math.max(1, Math.round(c[2] + size.w / 2) - x), h = Math.max(1, Math.round(c[3] + size.h / 2) - y);
    if (e.img.vector) return window.VectorGeoref.edit(e.img, angleOf(e), size, [x, y, w, h]);
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const o = out.getContext('2d');
    o.translate(size.w / 2 - x, size.h / 2 - y);
    o.rotate(angleOf(e));
    o.drawImage(e.img, -e.img.naturalWidth / 2, -e.img.naturalHeight / 2);
    // PNG keeps the corners left by straightening transparent.
    const blob = await new Promise((resolve) => out.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('the image is too large to edit. Try a smaller copy of it.');
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    await img.decode();
    return img;
  }
  $('giPlace').addEventListener('click', async () => {
    if (!E) return;
    const id = loadId, editing = E;
    $('giPlace').disabled = true;
    showError('');
    try {
      const img = await render(editing);
      if (id !== loadId) return; // cancelled or replaced meanwhile
      closeModal();
      startSession(img, editing.name);
    } catch (err) {
      console.error(err);
      if (id === loadId) showError('Could not prepare the file: ' + err.message);
    } finally {
      $('giPlace').disabled = false;
    }
  });

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.style.display = 'none';
  document.body.appendChild(fileInput);
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) loadFile(fileInput.files[0]);
    fileInput.value = '';
  });
  $('giImport').addEventListener('click', () => fileInput.click());
  $('giOther').addEventListener('click', () => fileInput.click());
  $('giClose').addEventListener('click', closeModal);
  $('giCancel').addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || modal.hidden) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    closeModal();
  }, true);

  // Files can be dropped anywhere while the popup is open. Elsewhere a dropped
  // file is ignored: by default it would replace the whole app.
  const hasFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  ['dragenter', 'dragover'].forEach((type) => document.addEventListener(type, (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = modal.hidden ? 'none' : 'copy';
    modal.classList.toggle('dropping', !modal.hidden);
  }));
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) modal.classList.remove('dropping'); });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    modal.classList.remove('dropping');
    // A shapefile comes as several files; the .shp leads to the others.
    const files = [...e.dataTransfer.files];
    const file = files.find((f) => /\.shp$/i.test(f.name)) || files[0];
    if (!modal.hidden && file) loadFile(file);
  });

  $('btnGeorefImage').addEventListener('click', openModal);

  // Measure tool has priority: picking it pauses GCP placement.
  document.addEventListener('gis-tool-change', (e) => {
    if (S && e.detail === 'measure' && S.addingGcp) {
      S.addingGcp = false;
      updatePanel();
    }
  });

  // Re-place helpers after zoom (their screen offsets depend on zoom).
  map.on('zoomend', () => S && refresh());
})();
