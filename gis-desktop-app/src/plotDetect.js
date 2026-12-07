// ---------- Plot detection from a layout-plan image ----------
// Pure raster processing, no dependencies. Finds every area enclosed by
// dark lines (plots, common plots, ...) and returns its outline as a ring
// of image-pixel coordinates.
//
//   detectPlots(img, {
//     threshold: 0-255   pixels darker than this count as "line"
//     closeGaps: px      grow lines by this many px to seal small breaks
//     minAreaPct, maxAreaPct: keep regions within this % of the image area
//     simplify: px       Douglas–Peucker tolerance
//   }) → [{ ring: [[u,v],...], areaPx }]
(function () {
  const MAX_SIDE = 3000; // process at most this resolution for speed

  function detectPlots(img, opts = {}) {
    const threshold = opts.threshold ?? 120;
    const closeGaps = opts.closeGaps ?? 1;
    const minAreaPct = opts.minAreaPct ?? 0.02;
    const maxAreaPct = opts.maxAreaPct ?? 5;
    const simplifyTol = opts.simplify ?? 1.5;
    const textPct = opts.textPct ?? 1.2; // dark blobs smaller than this % of the image side = text
    const smoothPct = opts.smoothPct ?? 0.3;
    const convexSolidity = opts.convexSolidity ?? 0.85; // 0 disables hull straightening // fill notches narrower than ~2x this % of the side

    const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const W = Math.round(img.naturalWidth * k), H = Math.round(img.naturalHeight * k);
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(img, 0, 0, W, H);
    const px = ctx.getImageData(0, 0, W, H).data;

    // 1. line mask
    let line = new Uint8Array(W * H);
    for (let i = 0, j = 0; i < line.length; i++, j += 4) {
      const lum = 0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2];
      line[i] = lum < threshold ? 1 : 0;
    }

    // 1b. remove text / symbols / hatching dots: any dark 8-connected blob
    // whose bounding box is smaller than textPx. Plot lines all join up into
    // one long network, so they survive.
    const textPx = (Math.max(W, H) * textPct) / 100;
    if (textPx > 0) {
      const seen = new Uint8Array(W * H), st = new Int32Array(W * H), blob = [];
      for (let s0 = 0; s0 < line.length; s0++) {
        if (!line[s0] || seen[s0]) continue;
        let sp = 0, minX = W, minY = H, maxX = 0, maxY = 0;
        blob.length = 0;
        st[sp++] = s0;
        seen[s0] = 1;
        while (sp) {
          const i = st[--sp];
          blob.push(i);
          const x = i % W, y = (i / W) | 0;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          for (let dy = -1; dy <= 1; dy++) {
            const yy = y + dy;
            if (yy < 0 || yy >= H) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx;
              if (xx < 0 || xx >= W) continue;
              const n = yy * W + xx;
              if (line[n] && !seen[n]) { seen[n] = 1; st[sp++] = n; }
            }
          }
        }
        if (Math.max(maxX - minX, maxY - minY) + 1 < textPx) blob.forEach((i) => (line[i] = 0));
      }
    }

    // 2. close small gaps: dilate (separable square kernel)
    for (let pass = 0; pass < closeGaps; pass++) {
      const out = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (line[i] || (x > 0 && line[i - 1]) || (x < W - 1 && line[i + 1]) ||
              (y > 0 && line[i - W]) || (y < H - 1 && line[i + W])) out[i] = 1;
        }
      }
      line = out;
    }

    // 3. label enclosed (non-line) regions, 4-connected
    const labels = new Int32Array(W * H);
    const regions = [];
    const stack = new Int32Array(W * H);
    let next = 0;
    for (let s = 0; s < labels.length; s++) {
      if (line[s] || labels[s]) continue;
      const id = ++next;
      let sp = 0, area = 0, border = false, minX = W, minY = H, maxX = 0, maxY = 0, first = s;
      stack[sp++] = s;
      labels[s] = id;
      while (sp) {
        const i = stack[--sp];
        const x = i % W, y = (i / W) | 0;
        area++;
        if (i < first) first = i;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (x === 0 || y === 0 || x === W - 1 || y === H - 1) border = true;
        if (x > 0 && !line[i - 1] && !labels[i - 1]) { labels[i - 1] = id; stack[sp++] = i - 1; }
        if (x < W - 1 && !line[i + 1] && !labels[i + 1]) { labels[i + 1] = id; stack[sp++] = i + 1; }
        if (y > 0 && !line[i - W] && !labels[i - W]) { labels[i - W] = id; stack[sp++] = i - W; }
        if (y < H - 1 && !line[i + W] && !labels[i + W]) { labels[i + W] = id; stack[sp++] = i + W; }
      }
      regions.push({ id, area, border, first, minX, minY, bw: maxX - minX + 1, bh: maxY - minY + 1 });
    }

    // 4. keep plot-like regions
    const total = W * H;
    const keep = regions.filter((r) =>
      !r.border &&
      r.area >= (total * minAreaPct) / 100 &&
      r.area <= (total * maxAreaPct) / 100 &&
      r.area / (r.bw * r.bh) > 0.3 // drops thin slivers / text gaps
    );

    // 5. trace outer boundary along pixel edges + simplify
    // Half the line-mask growth is added back so outlines sit on the line
    // centres rather than inside them.
    const grow = closeGaps + 0.5;
    const smoothR = Math.round((Math.max(W, H) * smoothPct) / 100);
    return keep.map((r) => {
      let ring = traceSmoothed(labels, W, H, r, smoothR);
      // Nearly-convex plot (most plots): use its convex hull, which drops
      // every notch left by text touching the lines and keeps edges straight.
      if (convexSolidity > 0) {
        const hull = convexHull(ring);
        if (Math.abs(ringArea(ring)) >= convexSolidity * Math.abs(ringArea(hull)) &&
            maxDentDepth(ring, hull) <= textPx * 2) ring = hull;
      }
      ring = simplify(ring, simplifyTol);
      ring = offsetRing(ring, grow);
      return { ring: ring.map(([x, y]) => [x / k, y / k]), areaPx: r.area / (k * k) };
    }).filter((r) => r.ring.length >= 4);
  }

  // Morphological closing (dilate then erode by r, square kernel) of one
  // region in its own crop: fills notches left by text touching the lines
  // and holes, without moving straight edges or convex corners. Then trace.
  function traceSmoothed(labels, W, H, r, rad) {
    const pad = rad + 2;
    const cw = r.bw + 2 * pad, ch = r.bh + 2 * pad, ox = r.minX - pad, oy = r.minY - pad;
    let m = new Uint8Array(cw * ch);
    for (let y = 0; y < r.bh; y++) {
      for (let x = 0; x < r.bw; x++) {
        if (labels[(r.minY + y) * W + r.minX + x] === r.id) m[(y + pad) * cw + x + pad] = 1;
      }
    }
    const pass = (src, wantMax, horiz) => {
      const out = new Uint8Array(cw * ch);
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          let v = wantMax ? 0 : 1;
          for (let t = -rad; t <= rad; t++) {
            const xx = horiz ? x + t : x, yy = horiz ? y : y + t;
            const s = xx < 0 || yy < 0 || xx >= cw || yy >= ch ? 0 : src[yy * cw + xx];
            if (wantMax ? s : !s) { v = wantMax ? 1 : 0; break; }
          }
          out[y * cw + x] = v;
        }
      }
      return out;
    };
    if (rad > 0) {
      m = pass(pass(m, true, true), true, false); // dilate
      m = pass(pass(m, false, true), false, false); // erode
    }
    let first = -1;
    for (let i = 0; i < m.length && first < 0; i++) if (m[i]) first = i;
    const ring = traceBoundary((x, y) => x >= 0 && y >= 0 && x < cw && y < ch && m[y * cw + x] === 1, cw, ch, first);
    return ring.map(([x, y]) => [x + ox, y + oy]);
  }

  // Deepest point of the outline below its hull (how big the biggest dent is).
  function maxDentDepth(ring, hull) {
    let worst = 0;
    for (const [px, py] of ring) {
      let best = Infinity;
      for (let i = 0; i < hull.length - 1; i++) {
        const [ax, ay] = hull[i], [bx, by] = hull[i + 1];
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
        const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
        if (d < best) best = d;
      }
      if (best > worst) worst = best;
    }
    return worst;
  }
  function ringArea(r) {
    let a = 0;
    for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
    return a / 2;
  }
  // Andrew monotone chain; returns a closed ring.
  function convexHull(pts) {
    const P = pts.slice(0, -1).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const p of P) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    for (let i = P.length - 1; i >= 0; i--) {
      const p = P[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    const h = lower.slice(0, -1).concat(upper.slice(0, -1));
    h.push(h[0]);
    return h;
  }

  // Crack-following: walk pixel edges keeping the region on the right.
  function traceBoundary(inside, W, H, first) {
    const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1]; // E S W N
    const sx = first % W, sy = (first / W) | 0;
    let x = sx, y = sy, d = 0;
    const pts = [[x, y]];
    for (let guard = 0; guard < 4 * W * H; guard++) {
      x += DX[d];
      y += DY[d];
      if (x === sx && y === sy && d === 0) break;
      // pixels ahead-left / ahead-right of vertex (x,y) for heading d
      let fl, fr;
      if (d === 0) { fl = inside(x, y - 1); fr = inside(x, y); }
      else if (d === 1) { fl = inside(x, y); fr = inside(x - 1, y); }
      else if (d === 2) { fl = inside(x - 1, y); fr = inside(x - 1, y - 1); }
      else { fl = inside(x - 1, y - 1); fr = inside(x, y - 1); }
      let nd = fl ? (d + 3) % 4 : fr ? d : (d + 1) % 4;
      if (nd !== d) pts.push([x, y]);
      d = nd;
      if (x === sx && y === sy && d === 0) break;
    }
    pts.push(pts[0]);
    return pts;
  }

  function simplify(pts, tol) {
    if (pts.length < 4) return pts;
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    // split closed ring at the point farthest from the start
    let far = 0, fd = -1;
    pts.forEach((p, i) => {
      const d = (p[0] - pts[0][0]) ** 2 + (p[1] - pts[0][1]) ** 2;
      if (d > fd) { fd = d; far = i; }
    });
    keep[far] = 1;
    const stack = [[0, far], [far, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const [ax, ay] = pts[a], [bx, by] = pts[b];
      const L = Math.hypot(bx - ax, by - ay) || 1;
      let md = 0, mi = -1;
      for (let i = a + 1; i < b; i++) {
        const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / L;
        if (d > md) { md = d; mi = i; }
      }
      if (md > tol) {
        keep[mi] = 1;
        stack.push([a, mi], [mi, b]);
      }
    }
    return pts.filter((_, i) => keep[i]);
  }

  // Push each vertex outward by `dist` along its averaged edge normals.
  function offsetRing(ring, dist) {
    const pts = ring.slice(0, -1);
    const n = pts.length;
    let signed = 0;
    for (let i = 0; i < n; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % n];
      signed += x1 * y2 - x2 * y1;
    }
    const s = signed > 0 ? 1 : -1; // outward side depends on winding
    const out = pts.map((p, i) => {
      const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n];
      const n1 = norm(p[1] - a[1], a[0] - p[0]), n2 = norm(b[1] - p[1], p[0] - b[0]);
      let nx = n1[0] + n2[0], ny = n1[1] + n2[1];
      const l = Math.hypot(nx, ny) || 1;
      nx /= l; ny /= l;
      const cos = Math.max(0.5, nx * n1[0] + ny * n1[1]); // limit spikes at sharp corners
      return [p[0] + (s * nx * dist) / cos, p[1] + (s * ny * dist) / cos];
    });
    out.push(out[0]);
    return out;
  }
  function norm(x, y) {
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  }

  window.detectPlots = detectPlots;
})();
