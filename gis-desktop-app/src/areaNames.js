// Society and area names on the map, while the toolbar button is on.
//
// The names are the ones surveyors entered for each property ("society name"
// and "area name"), grouped by place. They are only labels: nothing is added
// to the layers, saved or exported as a feature. Shares the page's globals.
(() => {
  'use strict';

  const DATA_ZOOM = 16; // names are fetched from here on, one map square at a time
  const KINDS = {
    area: { field: 'address_areaname', spread: 800, size: 13, weight: 700, width: 150 },
    society: { field: 'address_society', spread: 300, size: 11, weight: 600, width: 120 },
  };
  // How many properties a name needs before it shows; null = not at this zoom.
  function enoughFor(kind, zoom) {
    if (kind === 'area') return zoom < 13 ? null : zoom < 16 ? 5 : zoom < 17 ? 3 : 1;
    return zoom < 16 ? null : zoom < 17 ? 4 : zoom < 18 ? 2 : 1;
  }

  const button = document.getElementById('btnAreaNames');
  const pane = map.createPane('area-names');
  pane.style.zIndex = 640; // above features, below pins and popups
  pane.style.pointerEvents = 'none';
  const labels = L.layerGroup();
  const popup = L.popup({ className: 'area-name-popup', autoPan: false, offset: [0, -2] });

  let on = false;
  let server = null;        // the city the names belong to
  let properties = new Map(); // survey id -> { latlng, society, area }
  let groups = [];          // { kind, name, count, latlng }
  let squares = new Set();  // "x/y" map squares already fetched
  let fetching = false;
  let timer = null;
  let hinted = false;

  function forget() {
    properties = new Map();
    groups = [];
    squares = new Set();
    labels.clearLayers();
  }

  // ---------- Names ----------

  // What was typed, or '' for fillers such as "-", "0" and "NA".
  function cleanName(field) {
    const value = field && typeof field === 'object' ? field.inputValue : field;
    if (typeof value !== 'string') return '';
    const name = value.replace(/\s+/g, ' ').replace(/^[\s.,\-_/]+|[\s,\-_/]+$/g, '').trim();
    if (name.length < 2 || !/\p{L}/u.test(name)) return '';
    return /^(n\.?\/?a\.?|nil|none|null|undefined|no|not available|નથી|ના|નહી|નહીં|નીલ)$/i.test(name) ? '' : name;
  }
  // The same for different spellings: "Shivam Soc." and "SHIVAM SOCIETY".
  function nameKey(name) {
    return name.toLowerCase().normalize('NFC')
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
      .replace(/(^| )(society|soc|સોસાયટી|સોસાયટિ|સોસા|સો)(?= |$)/g, '$1soc')
      .replace(/(^| )(apartment|apartments|appartment|apt|એપાર્ટમેન્ટ|એપા)(?= |$)/g, '$1apt')
      .replace(/(^| )(road|rd|રોડ)(?= |$)/g, '$1rd')
      .replace(/ /g, '');
  }

  const middle = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];

  function buildGroups() {
    groups = [];
    Object.entries(KINDS).forEach(([kind, { spread }]) => {
      const byName = new Map();
      properties.forEach((p) => {
        const name = p[kind];
        if (!name) return;
        const key = nameKey(name);
        if (!byName.has(key)) byName.set(key, []);
        // The same name in another part of town is a different place.
        const places = byName.get(key);
        let place = places.find((g) => map.distance(g.center, p.latlng) < spread);
        if (!place) places.push(place = { center: L.latLng(p.latlng), points: [], spellings: new Map() });
        place.points.push(p.latlng);
        const n = place.points.length;
        place.center = L.latLng(place.center.lat + (p.latlng.lat - place.center.lat) / n, place.center.lng + (p.latlng.lng - place.center.lng) / n);
        place.spellings.set(name, (place.spellings.get(name) || 0) + 1);
      });
      byName.forEach((places) => places.forEach(({ points, spellings }) => {
        groups.push({
          kind,
          name: [...spellings].sort((a, b) => b[1] - a[1])[0][0],
          count: points.length,
          latlng: L.latLng(middle(points.map((p) => p.lat)), middle(points.map((p) => p.lng))),
        });
      }));
    });
    // Best-known names get their place on the map first.
    groups.sort((a, b) => (a.kind === b.kind ? b.count - a.count : a.kind === 'area' ? -1 : 1));
  }

  // ---------- Drawing ----------

  const measure = document.createElement('canvas').getContext('2d');
  function labelSize({ kind, name }) {
    const { size, weight, width } = KINDS[kind];
    measure.font = `${weight} ${size}px ${getComputedStyle(map.getContainer()).fontFamily}`;
    let lines = 1, line = 0, widest = 0;
    name.split(' ').forEach((word) => { // as the browser will wrap it
      const w = measure.measureText(`${word} `).width;
      if (line && line + w > width) { lines++; line = 0; }
      line += w;
      widest = Math.max(widest, Math.min(line, width));
    });
    return { w: widest + 4, h: lines * size * 1.2 + 2 };
  }

  function draw() {
    labels.clearLayers();
    if (!on) return;
    const zoom = map.getZoom();
    const view = map.getBounds().pad(0.15);
    const mapBox = map.getContainer().getBoundingClientRect();
    // Line names were there first.
    const taken = [...document.querySelectorAll('.line-name text')].map((el) => {
      const r = el.getBoundingClientRect();
      return { l: r.left - mapBox.left, t: r.top - mapBox.top, r: r.right - mapBox.left, b: r.bottom - mapBox.top };
    });
    groups.forEach((group) => {
      const enough = enoughFor(group.kind, zoom);
      if (enough === null || group.count < enough || !view.contains(group.latlng)) return;
      const { w, h } = labelSize(group);
      const { x, y } = map.latLngToContainerPoint(group.latlng);
      // In the middle of its place, or a little above or below if that's taken.
      const shift = [0, -20, 20, -36, 36].find((dy) => {
        const box = { l: x - w / 2 - 5, r: x + w / 2 + 5, t: y + dy - h / 2 - 3, b: y + dy + h / 2 + 3 };
        if (taken.some((o) => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t)) return false;
        taken.push(box);
        return true;
      });
      if (shift === undefined) return;
      L.marker(group.latlng, {
        pane: 'area-names', interactive: false, keyboard: false,
        icon: L.divIcon({ className: `area-name area-name-${group.kind}`, html: `<span style="max-width:${KINDS[group.kind].width + 4}px">${escHtml(group.name)}</span>`, iconSize: [0, 0], iconAnchor: [0, -shift] }),
      }).addTo(labels);
    });
  }

  // ---------- Loading ----------

  const square = (lat, lng) => map.project([lat, lng], DATA_ZOOM).divideBy(256).floor();
  function missingSquares() {
    const b = map.getBounds();
    const a = square(b.getNorth(), b.getWest()), z = square(b.getSouth(), b.getEast());
    const missing = [];
    for (let x = a.x; x <= z.x; x++) for (let y = a.y; y <= z.y; y++) if (!squares.has(`${x}/${y}`)) missing.push({ x, y });
    return missing;
  }

  async function load() {
    if (!on || fetching) return;
    if (!authState.accessToken || server !== authState.cityApiBase) { // signed out, or another city
      forget();
      popup.remove();
      server = authState.cityApiBase;
      if (!authState.accessToken) { setOn(false); return; }
    }
    if (map.getZoom() < DATA_ZOOM) {
      if (!properties.size && !hinted) {
        hinted = true;
        window.showResultToast('Zoom in to see society and area names.');
      }
      return;
    }
    const missing = missingSquares();
    if (!missing.length) return;
    const xs = missing.map((s) => s.x), ys = missing.map((s) => s.y);
    const nw = map.unproject(L.point(Math.min(...xs), Math.min(...ys)).multiplyBy(256), DATA_ZOOM);
    const se = map.unproject(L.point(Math.max(...xs) + 1, Math.max(...ys) + 1).multiplyBy(256), DATA_ZOOM);

    fetching = true;
    button.classList.add('loading');
    const from = server;
    let failed = false;
    try {
      const ring = [[nw.lng, se.lat], [se.lng, se.lat], [se.lng, nw.lat], [nw.lng, nw.lat], [nw.lng, se.lat]];
      const res = await authFetch('/survey/getFeaturesInPolygon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ polygon: ring, questionnaireTagTypes: ['property'] }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (on && from === authState.cityApiBase) {
        (data.gisTags || []).forEach((tag) => {
          const [lng, lat] = (tag.location && tag.location.coordinates) || [];
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
          (tag.surveys || []).forEach((survey) => {
            const info = (survey && survey.surveyInfo) || {};
            const society = cleanName(info[KINDS.society.field]), area = cleanName(info[KINDS.area.field]);
            // Only the names are kept, not the rest of the survey.
            if (society || area) properties.set(String(survey._id), { latlng: L.latLng(lat, lng), society, area });
          });
        });
        missing.forEach(({ x, y }) => squares.add(`${x}/${y}`));
        buildGroups();
        draw();
        if (!properties.size) window.showResultToast('No society or area names have been entered for properties here.');
      }
    } catch (err) {
      failed = true;
      console.error('Failed to load area names', err);
      if (on) window.showResultToast('Could not load area names: ' + err.message, { isError: true });
    } finally {
      fetching = false;
      button.classList.remove('loading');
    }
    if (!failed) load(); // the map may have moved meanwhile
  }

  function refresh() {
    if (!on) return;
    clearTimeout(timer);
    timer = setTimeout(() => { draw(); load(); }, 150); // after line names are placed
  }

  // ---------- Clicking the map ----------

  // The name most of the closest surveyed properties have.
  function nameAt(latlng, kind, reach) {
    const near = [];
    properties.forEach((p) => {
      if (!p[kind]) return;
      const distance = map.distance(latlng, p.latlng);
      if (distance <= reach) near.push({ name: p[kind], distance });
    });
    const votes = new Map();
    near.sort((a, b) => a.distance - b.distance).slice(0, 5).forEach(({ name, distance }) => {
      const key = nameKey(name);
      const vote = votes.get(key) || { name, score: 0 };
      vote.score += 1 / (distance + 10);
      votes.set(key, vote);
    });
    const best = [...votes.values()].sort((a, b) => b.score - a.score)[0];
    return best ? best.name : '';
  }

  map.on('click', (e) => {
    if (!on || drawMode || currentTool !== 'pan') return;
    const society = nameAt(e.latlng, 'society', 60);
    const area = nameAt(e.latlng, 'area', 150);
    let html;
    if (society || area) {
      html = `<div class="place-card-title">${escHtml(society || area)}</div>${society && area && nameKey(society) !== nameKey(area) ? `<div class="place-card-sub">${escHtml(area)}</div>` : ''}`;
    } else {
      html = `<div class="place-card-sub">${fetching ? 'Names are still loading…' : map.getZoom() < DATA_ZOOM && missingSquares().length ? 'Zoom in to load the names here.' : 'No society or area name entered near here.'}</div>`;
    }
    popup.setLatLng(e.latlng).setContent(html).openOn(map);
  });

  // ---------- On and off ----------

  function setOn(value) {
    on = value;
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
    if (on) {
      hinted = false;
      labels.addTo(map);
      draw();
      load();
    } else {
      clearTimeout(timer);
      labels.clearLayers().remove();
      popup.remove();
    }
  }
  button.addEventListener('click', () => setOn(!on));
  map.on('moveend zoomend', refresh);
})();
