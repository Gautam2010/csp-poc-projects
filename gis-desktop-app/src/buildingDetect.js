// Auto Detect Buildings: outlines the buildings in the aerial picture on
// screen, lets the user check them, and saves them as GIS features.
// The model runs on this computer (buildings.js, buildingWorker.js). Shares the
// page's globals.
(() => {
  'use strict';

  const ZOOM = 19;          // the scale the model was trained on
  const TILE = 256;
  const MARGIN = 96;        // px around the screen, so buildings at its edge are whole
  const MIN_SIDE = 768;     // px; a smaller picture lacks surroundings to judge by
  const MAX_PIXELS = 16e6;  // about 1 km² in India
  const SAME = 0.4;         // overlap from which an existing polygon is the same building

  const $ = (id) => document.getElementById(id);
  const button = $('btnDetectBuildings');
  const panel = $('buildingPanel');
  const pane = map.createPane('building-preview');
  pane.style.zIndex = 645; // above features, below pins and popups
  const preview = L.featureGroup([], { pane: 'building-preview' });

  let found = [];      // { latlngs, score, area, skip, layer }
  let already = 0;     // how many were left out because they're mapped already
  let missing = 0;     // share of the picture that could not be loaded
  let step = 'start';  // start | working | results | saving
  let run = 0;         // goes up when a run is abandoned
  let wantStop = false;

  // ---------- Which picture ----------

  const pictures = () => [...addedLayers].reverse().filter((e) => e.visible
    && (e.layer instanceof L.TileLayer || (e.layer instanceof L.ImageOverlay && e.layer.getElement())));
  // Drawn maps have no roofs to find.
  const isStreetMap = (e) => e.key === 'osm' || /openstreetmap|street ?map/i.test(e.label || '');

  function fillSources() {
    const select = $('bdSource'), before = select.value;
    const list = pictures();
    select.innerHTML = '';
    for (const entry of list) select.add(new Option(entry.label, entry.id));
    const keep = list.find((e) => String(e.id) === before);
    const best = keep || list.find((e) => !isStreetMap(e)) || list[0];
    if (best) select.value = String(best.id);
    $('bdNoSource').hidden = list.some((e) => !isStreetMap(e));
    $('bdStart').disabled = !list.length;
  }

  // ---------- Reading it ----------

  // The screen as a box of zoom 19 pixels, with some room around it.
  function areaOnScreen() {
    const b = map.getBounds();
    const nw = map.project(b.getNorthWest(), ZOOM), se = map.project(b.getSouthEast(), ZOOM);
    const side = (a, z) => {
      const size = Math.max(MIN_SIDE, Math.ceil(z - a) + 2 * MARGIN);
      return [Math.floor((a + z - size) / 2), size];
    };
    const [x, width] = side(nw.x, se.x), [y, height] = side(nw.y, se.y);
    return { x, y, width, height, inner: L.bounds(nw, se) };
  }

  // The address of one of a layer's tiles at any zoom, whatever the map shows.
  function tileUrl(layer, coords) {
    const copy = Object.create(layer);
    copy._tileZoom = coords.z;
    copy._globalTileRange = L.bounds([0, 0], [2 ** coords.z - 1, 2 ** coords.z - 1]); // for layers counting from the south
    const url = layer.getTileUrl.call(copy, coords);
    // Map servers shrink a picture roughly, so ask for twice the detail.
    return layer instanceof L.TileLayer.WMS ? url.replace(/([?&](?:width|height)=)\d+/gi, '$1' + 2 * TILE) : url;
  }

  async function readPicture(entry, area, stopped, onProgress) {
    const canvas = document.createElement('canvas');
    canvas.width = area.width;
    canvas.height = area.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    if (entry.layer instanceof L.ImageOverlay) {
      const b = entry.layer.getBounds();
      const nw = map.project(b.getNorthWest(), ZOOM), se = map.project(b.getSouthEast(), ZOOM);
      ctx.drawImage(entry.layer.getElement(), nw.x - area.x, nw.y - area.y, se.x - nw.x, se.y - nw.y);
    } else {
      const o = entry.layer.options;
      const z = Math.min(ZOOM, o.maxNativeZoom || o.maxZoom || ZOOM);
      const size = TILE * 2 ** (ZOOM - z);
      const jobs = [];
      for (let y = Math.floor(area.y / size); y * size < area.y + area.height; y++) {
        for (let x = Math.floor(area.x / size); x * size < area.x + area.width; x++) jobs.push(Object.assign(L.point(x, y), { z }));
      }
      const total = jobs.length;
      let done = 0, drawn = 0, failed = 0;
      const load = async () => {
        for (let c = jobs.shift(); c && !stopped(); c = jobs.shift()) {
          try {
            const data = await window.gisAPI.fetchMapTile(tileUrl(entry.layer, c));
            if (data) {
              ctx.drawImage(await createImageBitmap(new Blob([data])), c.x * size - area.x, c.y * size - area.y, size, size);
              drawn++;
            }
          } catch (err) {
            if (!failed++) console.warn('Map picture not loaded', err);
          }
          onProgress(++done / total);
        }
      };
      await Promise.all(Array.from({ length: 8 }, load));
      if (!drawn && !stopped()) throw new Error(failed ? 'the picture could not be loaded' : 'this layer has no picture here');
      missing = failed / total;
    }
    return ctx.getImageData(0, 0, area.width, area.height).data;
  }

  // ---------- Detecting ----------

  async function getModel(stopped) {
    const { ready, size } = await window.gisAPI.hasBuildingModel();
    if (ready) return true;
    const agreed = await showConfirm(
      `Detecting buildings needs a one-time download of ${Math.round(size / 1e6)} MB from huggingface.co. After that it runs on this computer, and your map pictures are never sent anywhere. Download it now?`,
      { title: 'Auto Detect Buildings' });
    if (!agreed || stopped()) return false;
    working('Downloading the building model…');
    try {
      await window.gisAPI.downloadBuildingModel();
    } catch (err) {
      console.error('Building model download failed', err);
      throw new Error('the model could not be downloaded. Check the internet connection and try again');
    }
    return true;
  }

  async function detect() {
    if (step === 'working' || step === 'saving') return;
    fillSources(); // layers may have changed since the panel opened
    const entry = addedLayers.find((e) => String(e.id) === $('bdSource').value);
    if (!entry) return;
    const area = areaOnScreen();
    if (area.width * area.height > MAX_PIXELS) {
      showResultToast('This area is too large. Zoom in closer and try again.', { isError: true });
      return;
    }
    const mine = ++run;
    const stopped = () => mine !== run;
    clearFound();
    working('Getting ready…');
    try {
      if (!await getModel(stopped)) { if (!stopped()) show('start'); return; }
      working('Reading the picture…');
      const pixels = await readPicture(entry, area, stopped, setProgress);
      if (stopped()) return;
      working('Finding buildings…');
      const result = await window.gisAPI.detectBuildings({ pixels, width: area.width, height: area.height });
      if (stopped()) return;
      if (result.error) throw new Error(result.error);
      takeResults(result.buildings, area);
      show('results');
    } catch (err) {
      if (stopped()) return;
      console.error('Building detection failed', err);
      show('start');
      showResultToast('Buildings could not be detected: ' + err.message, { isError: true, duration: 8000 });
    }
  }

  function takeResults(buildings, area) {
    const { overlap, signedArea } = window.BuildingOutlines;
    // Outlines are in half pixels of zoom 19, which are zoom 20 pixels.
    const boxOf = (ring) => L.bounds(ring.map((p) => L.point(p)));
    const mapped = [];
    forEachGisLayer((l) => {
      if (tagGeomType(l._tag) !== 'Polygon') return;
      const [outer] = polygonRings(l._tag._nodes);
      if (!outer || outer.length < 3) return;
      const ring = outer.map((n) => { const p = map.project([n.lat, n.lon], ZOOM + 1); return [p.x, p.y]; });
      mapped.push({ ring, box: boxOf(ring) });
    });
    already = 0;
    for (const b of buildings) {
      const ring = b.ring.map(([x, y]) => [x + 2 * area.x, y + 2 * area.y]);
      const box = boxOf(ring);
      if (!area.inner.contains(box.getCenter().divideBy(2))) continue; // not on screen
      if (mapped.some((m) => m.box.intersects(box) && overlap(m.ring, ring).iou >= SAME)) { already++; continue; }
      const latlngs = ring.map((p) => map.unproject(p, ZOOM + 1));
      const metres = (156543.034 * Math.cos((latlngs[0].lat * Math.PI) / 180)) / 2 ** (ZOOM + 1);
      const item = { latlngs, score: b.score, area: Math.abs(signedArea(ring)) * metres * metres, skip: false };
      item.layer = L.polygon(latlngs, { pane: 'building-preview', bubblingMouseEvents: false });
      item.layer.on('click', () => {
        if (step !== 'results') return;
        item.skip = !item.skip;
        refresh();
      });
      item.layer.bindTooltip(() => `${Math.round(item.area)} m² · ${Math.round(item.score * 100)}% sure<br>`
        + (item.skip ? 'Left out. Click to include' : 'Click to leave out'), { sticky: true });
      found.push(item);
    }
    preview.addTo(map);
  }

  // ---------- Checking and saving ----------

  const passes = (b) => b.score * 100 >= Number($('bdSure').value) && b.area >= Number($('bdSize').value || 0);
  const chosen = () => found.filter((b) => !b.skip && passes(b));

  function refresh() {
    $('bdSureValue').textContent = $('bdSure').value + '%';
    for (const b of found) {
      if (!passes(b)) { preview.removeLayer(b.layer); continue; }
      if (!preview.hasLayer(b.layer)) preview.addLayer(b.layer);
      b.layer.setStyle(b.skip
        ? { color: '#f87171', weight: 1.5, dashArray: '4 4', fillOpacity: 0.05 }
        : { color: '#22d3ee', weight: 2, dashArray: null, fillOpacity: 0.18 });
    }
    const n = chosen().length;
    $('bdCount').textContent = n === 1 ? '1 building' : n + ' buildings';
    $('bdMissing').hidden = !missing;
    $('bdMissing').textContent = `${Math.max(1, Math.round(missing * 100))}% of the picture didn't load, so buildings may be missing there.`;
    $('bdAlready').hidden = !already;
    $('bdAlready').textContent = `${already} more already on the map, left out.`;
    $('bdSave').textContent = n ? `Save ${n}` : 'Save';
    $('bdSave').disabled = !n;
  }

  async function save() {
    const list = chosen();
    if (!list.length || step !== 'results') return;
    if (!await showConfirm(`Save ${list.length === 1 ? '1 building' : list.length + ' buildings'} as GIS features?`, { title: 'Save Buildings' })) return;
    if (step !== 'results') return;
    working('Saving…', 'saving');
    wantStop = false;
    let saved = 0, problem = null;
    for (const b of list) { // one at a time: the server numbers them in order
      if (wantStop) break;
      try {
        await postJson('/survey/createPolygon', {
          coordinates: b.latlngs.map((p) => [+p.lng.toFixed(8), +p.lat.toFixed(8)]),
          type: 'Polygon',
          attributes: { source: 'Auto-detected building', confidence: +b.score.toFixed(2), area_sqm: +b.area.toFixed(1) },
        });
      } catch (err) {
        problem = err;
        break;
      }
      saved++;
      found.splice(found.indexOf(b), 1);
      preview.removeLayer(b.layer);
      setProgress(saved / list.length);
    }
    if (saved) await loadSurveyFeatures();
    if (problem) console.error('Saving detected buildings failed', problem);
    if (saved === list.length) {
      close();
      showResultToast(saved === 1 ? '1 building saved' : saved + ' buildings saved');
    } else {
      show('results');
      showResultToast(`${saved} of ${list.length} buildings saved. The rest are still here.`, { isError: !!problem, duration: 8000 });
    }
  }

  // ---------- Panel ----------

  function setProgress(p) {
    $('bdBar').style.width = Math.round(p * 100) + '%';
    $('bdPercent').textContent = Math.round(p * 100) + '%';
  }
  function working(text, as = 'working') {
    $('bdStatus').textContent = text;
    setProgress(0);
    show(as);
  }
  function show(next) {
    step = next;
    $('bdStartView').hidden = step !== 'start';
    $('bdWorkView').hidden = step !== 'working' && step !== 'saving';
    $('bdResultView').hidden = step !== 'results';
    if (step === 'start') fillSources();
    if (step === 'results') refresh();
  }
  function clearFound() {
    found = [];
    already = 0;
    missing = 0;
    preview.clearLayers();
    preview.remove();
  }
  function abandon() {
    run++;
    if (step === 'working') window.gisAPI.cancelBuildings();
  }
  function open() {
    panel.hidden = false;
    button.classList.add('active');
    button.setAttribute('aria-pressed', 'true');
    show('start');
  }
  function close() {
    abandon();
    clearFound();
    panel.hidden = true;
    button.classList.remove('active');
    button.setAttribute('aria-pressed', 'false');
    step = 'start';
  }
  async function askToClose() {
    if (step === 'saving') return;
    if (step === 'results' && chosen().length
      && !await showConfirm('Close without saving the detected buildings?', { title: 'Auto Detect Buildings' })) return;
    close();
  }

  button.addEventListener('click', () => { if (panel.hidden) open(); else askToClose(); });
  $('bdClose').addEventListener('click', askToClose);
  $('bdStart').addEventListener('click', detect);
  $('bdSource').addEventListener('mousedown', fillSources);
  $('bdStop').addEventListener('click', () => {
    if (step === 'saving') { wantStop = true; return; }
    abandon();
    show('start');
  });
  $('bdAgain').addEventListener('click', async () => {
    if (chosen().length && !await showConfirm('Discard these buildings and start again?', { title: 'Auto Detect Buildings' })) return;
    clearFound();
    show('start');
  });
  $('bdSave').addEventListener('click', save);
  $('bdSure').addEventListener('input', refresh);
  $('bdSize').addEventListener('input', refresh);
  window.gisAPI.onBuildingProgress((p) => { if (step === 'working') setProgress(p); });
  L.DomEvent.disableClickPropagation(panel);
  L.DomEvent.disableScrollPropagation(panel);
})();
