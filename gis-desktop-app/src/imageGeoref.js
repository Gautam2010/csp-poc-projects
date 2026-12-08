// ---------- In-map image georeferencing (rubber sheet) ----------
// Loaded after the main inline script in index.html; uses its globals:
// map, createLayerPane, registerLayerEntry, removeLayer, renderLayersPanel.
//
// Workflow:
//   1. "Georeference Image" → pick an image; it is placed over the centre of
//      the current view.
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
//   4. "Finish" keeps the image as a raster layer in the Layers panel.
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
      const img = this._s.img;
      const mesh = this._s.screenMesh();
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
    const uv = S.screenToImage(map.latLngToContainerPoint(latlng));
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
    if (!addGcp(e.latlng)) flashPanel('Click on the image to place a GCP');
  });

  // ---------- panel ----------
  const panel = document.createElement('div');
  panel.className = 'georef-panel';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="georef-title"><i class="bi bi-pin-map"></i> Georeference Image <span id="grName"></span></div>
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
    if (keep) {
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

  // ---------- entry point ----------
  function startFromFile(file) {
    if (typeof window.showLoader === 'function') window.showLoader('Loading image…');
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (typeof window.hideLoader === 'function') window.hideLoader();
      if (S) endSession(true);
      if (typeof setTool === 'function') setTool('pan');
      S = makeSession(img, file.name);
      const { id, paneName } = createLayerPane();
      S.layer = new WarpImageLayer(S, { pane: paneName });
      S.entry = registerLayerEntry({
        id, paneName, type: 'raster', key: 'warp-' + id,
        label: 'Georef: ' + file.name, icon: 'bi-pin-map', layer: S.layer, visible: true,
      });
      createHandles();
      document.getElementById('grName').textContent = '— ' + file.name;
      document.getElementById('grOpacity').value = S.opacity;
      panel.hidden = false;
      refresh();
    };
    img.onerror = () => { if (typeof window.hideLoader === 'function') window.hideLoader(); alert('Could not load that image (use PNG, JPEG, WebP, GIF or BMP).'); };
    img.src = url;
  }

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';
  fileInput.style.display = 'none';
  document.body.appendChild(fileInput);
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) startFromFile(fileInput.files[0]);
    fileInput.value = '';
  });

  document.getElementById('btnGeorefImage').addEventListener('click', () => fileInput.click());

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
