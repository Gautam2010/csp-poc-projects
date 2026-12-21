// Search box on the map: places and addresses, coordinates, Plus Codes, map
// links, and the features already loaded. Shares the page's globals.
//
// Places come from OpenStreetMap: suggestions from Photon while typing, and
// Nominatim only on Enter (its rules don't allow search-as-you-type). Text
// that is read as coordinates is never sent anywhere.
(() => {
  'use strict';

  const PHOTON = 'https://photon.komoot.io/api/';
  const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
  const RECENT_KEY = 'gis_recentPlaces';
  const ENABLED_KEY = 'gis_placeSearch';
  const MAX_RECENT = 6;
  const MAX_FEATURES = 5;

  const input = document.getElementById('placeSearchInput');
  const list = document.getElementById('placeSearchList');
  const clearBtn = document.getElementById('placeSearchClear');
  const box = document.getElementById('placeSearch');

  // ---------- Reading coordinates ----------

  const validPoint = (lat, lng) => (Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null);

  // Gujarati and Hindi digits, and the many kinds of quote marks.
  const normalize = (text) => text
    .replace(/[०-९]/g, (c) => c.charCodeAt(0) - 0x0966)
    .replace(/[૦-૯]/g, (c) => c.charCodeAt(0) - 0x0AE6)
    .replace(/[′‘’´`]/g, "'").replace(/[″“”]/g, '"').replace(/''/g, '"')
    .replace(/º/g, '°').replace(/−/g, '-')
    .replace(/\s+/g, ' ').trim();

  function parseMapLink(text) {
    if (!/^(https?:\/\/|geo:|www\.|maps\.)/i.test(text)) return null;
    let link = text;
    try { link = decodeURIComponent(text); } catch (err) { /* keep as typed */ }
    const N = '(-?\\d{1,3}(?:\\.\\d+)?)';
    const patterns = [
      new RegExp(`!3d${N}!4d${N}`), // the place itself, rather than the view
      new RegExp(`[?&](?:q|query|ll|center|destination|daddr|sll)=(?:loc:)?${N},\\s*\\+?${N}`),
      new RegExp(`[?&]mlat=${N}&mlon=${N}`),
      new RegExp(`/(?:place|search|dir)/${N},\\s*\\+?${N}`),
      new RegExp(`^geo:${N},${N}`, 'i'),
      new RegExp(`@${N},${N}`),
      new RegExp(`#map=[\\d.]+/${N}/${N}`),
    ];
    for (const pattern of patterns) {
      const m = link.match(pattern);
      const point = m && validPoint(Number(m[1]), Number(m[2]));
      if (point) return [point];
    }
    return [];
  }

  // Decimal degrees, degrees-minutes and degrees-minutes-seconds, with or
  // without N/S/E/W. Returns the possible points, or null if it isn't one.
  function parseDegrees(text) {
    const s = text.toUpperCase().replace(/LATITUDE|LAT|LONGITUDE|LONG|LNG|LON/g, ' ').replace(/[:=()[\]]/g, ' ').trim();
    if (!/^[\d\s.,;°'"+\-NSEW]+$/.test(s)) return null;
    const letters = [...s.matchAll(/[NSEW]/g)];
    let halves;
    if (letters.length === 2) {
      const cut = /^[NSEW]/.test(s) ? letters[1].index : letters[0].index + 1;
      halves = [s.slice(0, cut), s.slice(cut)];
    } else if (letters.length === 0) {
      const separated = s.split(/[,;]/).map((p) => p.trim()).filter(Boolean);
      if (separated.length === 2) halves = separated;
      else if (separated.length === 1 && (s.match(/°/g) || []).length === 2) {
        const second = s.search(/[+-]?\s*[\d.]+\s*°[^°]*$/);
        halves = [s.slice(0, second), s.slice(second)];
      } else if (/^[+-]?\d+\.\d+ [+-]?\d+\.\d+$/.test(s)) halves = s.split(' ');
    }
    if (!halves) return null;

    const read = (half) => {
      const numbers = half.match(/[+-]?\d+(?:\.\d+)?/g) || [];
      if (!numbers.length || numbers.length > 3) return null;
      const [d, m = 0, sec = 0] = numbers.map((n) => Math.abs(Number(n)));
      if (m >= 60 || sec >= 60) return null;
      const letter = (half.match(/[NSEW]/) || [])[0];
      const negative = numbers[0].startsWith('-') || letter === 'S' || letter === 'W';
      return { value: (d + m / 60 + sec / 3600) * (negative ? -1 : 1), letter };
    };
    const a = read(halves[0]), b = read(halves[1]);
    if (!a || !b) return null;
    const isLng = (letter) => letter === 'E' || letter === 'W';
    if (a.letter && b.letter) {
      if (isLng(a.letter) === isLng(b.letter)) return null;
      return [isLng(a.letter) ? validPoint(b.value, a.value) : validPoint(a.value, b.value)].filter(Boolean);
    }
    // No letters: both orders are possible, so the one nearest the map is first.
    const options = [validPoint(a.value, b.value), validPoint(b.value, a.value)].filter(Boolean);
    const center = map.getCenter();
    return options.sort((p, q) => map.distance(center, p) - map.distance(center, q));
  }

  // "43Q 288550 2297300": zone, band, easting, northing (WGS 84).
  function parseUtm(text) {
    const m = text.match(/^(\d{1,2})\s*([C-HJ-NP-X])[\s,]+(\d{6}(?:\.\d+)?)\s*(?:m\s*)?E?[\s,]+(\d{1,8}(?:\.\d+)?)\s*(?:m\s*)?N?$/i);
    if (!m || Number(m[1]) < 1 || Number(m[1]) > 60) return null;
    const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996;
    const e2 = f * (2 - f), ep2 = e2 / (1 - e2);
    const x = Number(m[3]) - 500000;
    const y = Number(m[4]) - (m[2].toUpperCase() >= 'N' ? 0 : 10000000);
    const mu = y / k0 / (a * (1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256));
    const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    const p1 = mu + ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu)
      + ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) + ((151 * e1 ** 3) / 96) * Math.sin(6 * mu);
    const C = ep2 * Math.cos(p1) ** 2, T = Math.tan(p1) ** 2;
    const N = a / Math.sqrt(1 - e2 * Math.sin(p1) ** 2);
    const R = (a * (1 - e2)) / (1 - e2 * Math.sin(p1) ** 2) ** 1.5;
    const D = x / (N * k0);
    const lat = p1 - ((N * Math.tan(p1)) / R) * (D ** 2 / 2 - ((5 + 3 * T + 10 * C - 4 * C ** 2 - 9 * ep2) * D ** 4) / 24
      + ((61 + 90 * T + 298 * C + 45 * T ** 2 - 252 * ep2 - 3 * C ** 2) * D ** 6) / 720);
    const lng = (D - ((1 + 2 * T + C) * D ** 3) / 6
      + ((5 - 2 * C + 28 * T - 3 * C ** 2 + 8 * ep2 + 24 * T ** 2) * D ** 5) / 120) / Math.cos(p1);
    const point = validPoint((lat * 180) / Math.PI, (lng * 180) / Math.PI + (Number(m[1]) * 6 - 183));
    return point ? [point] : null;
  }

  // ---------- Plus Codes ----------

  const PLUS_DIGITS = '23456789CFGHJMPQRVWX';
  const PLUS_STEPS = [20, 1, 0.05, 0.0025, 0.000125];

  function decodePlusCode(code) {
    const digits = code.replace('+', '').toUpperCase();
    let lat = -90, lng = -180, height = 20, width = 20;
    for (let i = 0; i < Math.min(10, digits.length); i += 2) {
      height = width = PLUS_STEPS[i / 2];
      lat += PLUS_DIGITS.indexOf(digits[i]) * height;
      lng += PLUS_DIGITS.indexOf(digits[i + 1]) * width;
    }
    for (const digit of digits.slice(10, 15)) { // finer 5 x 4 grid
      height /= 5;
      width /= 4;
      const n = PLUS_DIGITS.indexOf(digit);
      lat += Math.floor(n / 4) * height;
      lng += (n % 4) * width;
    }
    return validPoint(lat + height / 2, lng + width / 2);
  }

  // A short code ("QX4G+2X") leaves out the area, taken from a nearby point.
  function completePlusCode(code, near) {
    const missing = 8 - code.indexOf('+');
    let lat = near.lat + 90, lng = near.lng + 180, prefix = '';
    for (let i = 0; i < missing; i += 2) {
      const step = PLUS_STEPS[i / 2];
      const a = Math.floor(lat / step + 1e-9), b = Math.floor(lng / step + 1e-9);
      prefix += PLUS_DIGITS[a] + PLUS_DIGITS[b];
      lat -= a * step;
      lng -= b * step;
    }
    const point = decodePlusCode(prefix + code);
    const area = PLUS_STEPS[missing / 2 - 1];
    const closest = (value, target) => (value - target > area / 2 ? value - area : target - value > area / 2 ? value + area : value);
    return point && validPoint(closest(point.lat, near.lat), closest(point.lng, near.lng));
  }

  // { code, isShort, locality } or null
  function readPlusCode(text) {
    const m = text.match(/^([23456789CFGHJMPQRVWX]{4}|[23456789CFGHJMPQRVWX]{6}|[23456789CFGHJMPQRVWX]{8})\+([23456789CFGHJMPQRVWX]{2,7})(?:[\s,]+(.+))?$/i);
    return m && { code: `${m[1]}+${m[2]}`.toUpperCase(), isShort: m[1].length < 8, locality: (m[3] || '').trim() };
  }

  // ---------- Finding things ----------

  const coordText = ({ lat, lng }) => `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  const pointResult = (point, sub) => ({ icon: 'bi-crosshair', title: coordText(point), sub, lat: point.lat, lng: point.lng, zoom: 18 });

  // null = not coordinates; otherwise the points it can mean.
  function coordinateResults(text) {
    const fromLink = parseMapLink(text);
    if (fromLink) return fromLink.map((p) => pointResult(p, 'From map link'));
    const utm = parseUtm(text);
    if (utm) return utm.map((p) => pointResult(p, 'UTM coordinates'));
    const points = parseDegrees(text);
    if (!points) return null;
    return points.map((p, i) => pointResult(p, i ? 'If longitude and latitude are the other way round' : 'Coordinates (latitude, longitude)'));
  }

  function featureResults(text) {
    const wanted = text.toLowerCase();
    const found = []; // { rank, result }
    const consider = (values, makeResult) => {
      let rank = 3;
      let hit = null;
      values.forEach((v) => {
        if (v === null || v === undefined || typeof v === 'object') return;
        const value = String(v).toLowerCase();
        const r = value === wanted ? 0 : value.startsWith(wanted) ? 1 : value.includes(wanted) ? 2 : 3;
        if (r < rank) { rank = r; hit = String(v); }
      });
      if (hit !== null) found.push({ rank, result: makeResult(hit) });
    };
    const kinds = { Point: 'bi-geo-alt', LineString: 'bi-slash-lg', Polygon: 'bi-pentagon' };
    addedLayers.forEach((entry) => {
      if (!entry.visible) return;
      if (entry.type === 'survey-features') {
        entry.layer.eachLayer((layer) => {
          const tag = layer._tag;
          if (!tag) return;
          const surveyValues = (tag.surveys || []).flatMap((survey) => [survey && survey.surveyRefId,
            survey && survey.surveyInfo && survey.surveyInfo.occupierNameAsPerSurvey && survey.surveyInfo.occupierNameAsPerSurvey.inputValue]);
          consider([tag.gisName, tag.gisNumber, ...surveyValues], (hit) => {
            const title = String(tag.gisName || tag.gisNumber || hit);
            return {
              icon: kinds[tagGeomType(tag)] || 'bi-geo-alt',
              title,
              sub: [...new Set(['Loaded feature', String(tag.gisNumber || ''), hit])].filter((v) => v && v !== title).join(' · '),
              layer, tag,
            };
          });
        });
      } else if (entry.type === 'vector') {
        entry.layer.eachLayer((layer) => {
          const properties = (layer.feature && layer.feature.properties) || {};
          consider(Object.values(properties), (hit) => ({ icon: 'bi-bounding-box', title: hit, sub: entry.label, layer }));
        });
      }
    });
    return found.sort((a, b) => a.rank - b.rank).slice(0, MAX_FEATURES).map((f) => ({ ...f.result, exact: f.rank === 0 }));
  }

  const PLACE_ICONS = {
    railway: 'bi-train-front', aeroway: 'bi-airplane', highway: 'bi-signpost-split', waterway: 'bi-water',
    building: 'bi-building', shop: 'bi-shop', amenity: 'bi-shop', office: 'bi-building', leisure: 'bi-tree', tourism: 'bi-camera',
    place: 'bi-geo', boundary: 'bi-geo',
  };
  const ZOOM_BY_TYPE = { country: 5, state: 7, county: 10, city: 14, district: 15, locality: 16, street: 17 };
  const joinParts = (parts) => [...new Set(parts.filter(Boolean))].join(', ');

  async function getJson(url, signal) {
    const timeout = AbortSignal.timeout(10000);
    const res = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function searchPhoton(text, signal) {
    const center = map.getCenter().wrap();
    const params = new URLSearchParams({
      q: text, limit: 7, lang: 'en',
      // Roughly where the map is, so nearby places come first.
      lat: center.lat.toFixed(2), lon: center.lng.toFixed(2), zoom: Math.max(4, Math.min(16, Math.round(map.getZoom()))),
    });
    const data = await getJson(`${PHOTON}?${params}`, signal);
    const seen = new Set();
    return (data.features || []).flatMap(({ properties: p, geometry }) => {
      const point = geometry && validPoint(geometry.coordinates[1], geometry.coordinates[0]);
      if (!point) return [];
      const street = [p.housenumber, p.street].filter(Boolean).join(' ');
      const title = p.name || street || p.city || p.country;
      if (!title) return [];
      const sub = joinParts([p.name && street, p.district, p.city, p.county, p.state, p.postcode, p.country].filter((v) => v !== title));
      if (seen.has(`${title}|${sub}`)) return []; // e.g. every platform of a station
      seen.add(`${title}|${sub}`);
      const [w, n, e, s] = p.extent || [];
      return [{
        icon: PLACE_ICONS[p.osm_key] || 'bi-geo-alt', title, sub, ...point,
        zoom: ZOOM_BY_TYPE[p.type] || 18, bounds: p.extent ? [[s, w], [n, e]] : null,
      }];
    });
  }

  async function searchNominatim(text, signal) {
    const params = new URLSearchParams({ q: text, format: 'jsonv2', limit: 7, 'accept-language': 'en' });
    const data = await getJson(`${NOMINATIM}?${params}`, signal);
    return data.flatMap((p) => {
      const point = validPoint(Number(p.lat), Number(p.lon));
      if (!point) return [];
      const title = p.name || p.display_name.split(',')[0];
      const [s, n, w, e] = (p.boundingbox || []).map(Number);
      return [{
        icon: PLACE_ICONS[p.category] || 'bi-geo-alt', title,
        sub: p.display_name.startsWith(`${title}, `) ? p.display_name.slice(title.length + 2) : p.display_name,
        ...point, zoom: 17, bounds: p.boundingbox ? [[s, w], [n, e]] : null,
      }];
    });
  }

  async function plusCodeResults({ code, isShort, locality }, signal) {
    if (!isShort) return [pointResult(decodePlusCode(code), `Plus Code ${code}`)];
    let near = map.getCenter().wrap();
    let nearName = 'near the map center';
    if (locality) {
      const [place] = await searchPhoton(locality, signal);
      if (!place) return [];
      near = place;
      nearName = `near ${place.title}`;
    }
    const point = completePlusCode(code, near);
    return point ? [pointResult(point, `Plus Code ${code}, ${nearName}`)] : [];
  }

  // ---------- Showing the choice on the map ----------

  let marker = null;
  let flash = null;

  function removePin() {
    if (marker) marker.remove();
    marker = null;
  }

  function showPin(result) {
    removePin();
    const card = document.createElement('div');
    card.className = 'place-card';
    card.innerHTML = `<div class="place-card-title">${escHtml(result.title)}</div>
      ${result.sub ? `<div class="place-card-sub">${escHtml(result.sub)}</div>` : ''}
      <div class="place-card-coords">${coordText(result)}</div>
      <div class="place-card-actions"><button type="button" data-do="copy">Copy coordinates</button><button type="button" data-do="remove">Remove pin</button></div>`;
    card.addEventListener('click', (e) => {
      const action = e.target.dataset.do;
      if (action === 'remove') removePin();
      if (action === 'copy') {
        window.gisAPI.copyToClipboard(coordText(result));
        e.target.textContent = 'Copied!';
        setTimeout(() => { e.target.textContent = 'Copy coordinates'; }, 1200);
      }
    });
    marker = L.marker([result.lat, result.lng], {
      icon: L.divIcon({ className: 'place-pin', html: '<i class="bi bi-geo-alt-fill"></i>', iconSize: [32, 32], iconAnchor: [16, 31], popupAnchor: [0, -28] }),
      zIndexOffset: 1500,
    }).addTo(map).bindPopup(card, { minWidth: 210, autoPan: false }).openPopup();
  }

  // A brief outline around a loaded feature, so it can be spotted.
  function flashFeature(layer) {
    if (flash) flash.remove();
    const style = { color: '#22d3ee', weight: 5, opacity: 1, fill: false, interactive: false, className: 'place-flash' };
    if (layer.getLatLng) flash = L.circleMarker(layer.getLatLng(), { ...style, radius: 18 });
    else if (layer instanceof L.Polygon) flash = L.polygon(layer.getLatLngs(), style);
    else if (layer instanceof L.Polyline) flash = L.polyline(layer.getLatLngs(), style);
    else return;
    const shown = flash.addTo(map);
    setTimeout(() => shown.remove(), 2600);
  }

  function choose(result) {
    if (!result) return;
    close();
    input.blur();
    if (result.layer) {
      const { layer, tag } = result;
      if (!layer._map) return; // hidden or deleted since the list was made
      removePin();
      if (layer.getLatLng) map.setView(layer.getLatLng(), Math.max(map.getZoom(), 18), { animate: false });
      else map.fitBounds(layer.getBounds(), { padding: [60, 60], maxZoom: 19, animate: false });
      // Opens its details, as a click would. Not while drawing, which uses clicks.
      if (tag && !drawMode && selectedFeatureLayer !== layer) toggleGisFeatureSelection(layer, tagGeomType(tag), tag);
      flashFeature(layer);
      return;
    }
    input.value = result.title;
    clearBtn.hidden = false;
    if (result.bounds) map.fitBounds(result.bounds, { maxZoom: 18, animate: false });
    else map.setView([result.lat, result.lng], result.zoom || 17, { animate: false });
    showPin(result);
    remember(result);
  }

  // ---------- Recent places ----------

  function recentPlaces() {
    try {
      const saved = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      return Array.isArray(saved) ? saved.filter((r) => r && r.title && validPoint(r.lat, r.lng)) : [];
    } catch (err) {
      return [];
    }
  }
  function remember({ icon, title, sub, lat, lng, zoom, bounds }) {
    const others = recentPlaces().filter((r) => r.title !== title || r.sub !== sub);
    localStorage.setItem(RECENT_KEY, JSON.stringify([{ icon, title, sub, lat, lng, zoom, bounds }, ...others].slice(0, MAX_RECENT)));
  }

  // ---------- The list ----------

  let results = [];
  let active = -1;

  function render(groups, note) {
    results = groups.flatMap((g) => g.items);
    active = results.length ? 0 : -1;
    let index = 0;
    list.innerHTML = groups.filter((g) => g.items.length).map((g) => `
      <div class="place-group">${escHtml(g.label)}${g.clear ? '<button type="button" data-clear-recent>Clear</button>' : ''}</div>
      ${g.items.map((r) => `<div class="place-item" role="option" id="place-item-${index}" data-index="${index++}">
        <i class="bi ${escHtml(r.icon || 'bi-geo-alt')}"></i>
        <span class="place-text"><span class="place-title">${escHtml(r.title)}</span>${r.sub ? `<span class="place-sub">${escHtml(r.sub)}</span>` : ''}</span></div>`).join('')}`).join('')
      + (note ? `<div class="place-note">${escHtml(note)}</div>` : '')
      + (groups.some((g) => g.online && g.items.length) ? '<div class="place-credit">Places © OpenStreetMap contributors</div>' : '');
    list.hidden = !list.innerHTML.trim();
    input.setAttribute('aria-expanded', String(!list.hidden));
    setActive(active);
  }
  function setActive(index) {
    active = index;
    list.querySelectorAll('.place-item').forEach((el) => {
      const on = Number(el.dataset.index) === active;
      el.classList.toggle('active', on);
      el.setAttribute('aria-selected', String(on));
      if (on) el.scrollIntoView({ block: 'nearest' });
    });
    if (active >= 0) input.setAttribute('aria-activedescendant', `place-item-${active}`);
    else input.removeAttribute('aria-activedescendant');
  }
  function close() {
    cancelSearch();
    list.hidden = true;
    results = [];
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  function showRecent() {
    const items = recentPlaces();
    render([{ label: 'Recent', items, clear: true }], items.length ? '' : 'Search a place, address, coordinates, Plus Code, map link or loaded feature.');
    setActive(-1);
  }

  let timer = null;
  let request = null;
  let doneFor = null; // the text the list is complete for
  function cancelSearch() {
    clearTimeout(timer);
    if (request) request.abort();
    request = null;
    doneFor = null;
  }

  // deep: Enter was pressed, so also ask Nominatim and go to the best result.
  async function search(deep) {
    cancelSearch();
    const text = normalize(input.value);
    if (!text) { showRecent(); return; }

    const points = coordinateResults(text);
    if (points) {
      const features = points.length ? [] : featureResults(text);
      render([{ label: 'Location', items: points }, { label: 'Loaded features', items: features }],
        points.length || features.length ? '' : 'No coordinates found in this. For a short map link, open it in a browser first and copy the full address.');
      doneFor = text;
      if (deep) choose(results[0]);
      return;
    }

    const local = { label: 'Loaded features', items: featureResults(text) };
    const plusCode = readPlusCode(text);
    if (text.length < 3 && !deep) {
      render([local], local.items.length ? '' : 'Keep typing to search places…');
      return;
    }
    render([local], 'Searching…');
    const mine = request = new AbortController();
    let places = [];
    let failed = false;
    try {
      if (plusCode) places = await plusCodeResults(plusCode, mine.signal);
      else {
        try {
          places = await searchPhoton(text, mine.signal);
        } catch (err) {
          if (mine.signal.aborted || !deep) throw err;
        }
        if (deep && !places.length) places = await searchNominatim(text, mine.signal);
      }
    } catch (err) {
      if (mine.signal.aborted) return; // replaced by a newer search
      console.warn('Place search failed', err);
      failed = true;
    }
    if (request !== mine) return;
    request = null;
    const chosen = active > 0 ? results[active] : null; // keep what the arrows picked
    const nothing = !places.length && !local.items.length;
    const found = { label: plusCode ? 'Location' : 'Places', items: places, online: !plusCode };
    // Whichever fits the text best goes first: a feature with exactly this
    // name or number, then a place starting with it, then other features.
    const featuresFirst = !plusCode && (local.items.some((f) => f.exact)
      || !places.some((p) => p.title.toLowerCase().startsWith(text.toLowerCase())));
    render(featuresFirst ? [local, found] : [found, local],
      failed ? 'Place search is not available. Check your internet connection.'
        : nothing ? (deep || plusCode ? 'Nothing found.' : 'No suggestions. Press Enter to search more widely.') : '');
    if (chosen && results.includes(chosen)) setActive(results.indexOf(chosen));
    if (!failed) doneFor = text;
    if (deep) choose(results[0]);
  }

  // ---------- Typing and clicking ----------

  input.addEventListener('input', () => {
    clearBtn.hidden = !input.value;
    cancelSearch();
    timer = setTimeout(() => search(false), 300);
  });
  input.addEventListener('focus', () => { input.select(); if (list.hidden) { if (input.value.trim()) search(false); else showRecent(); } });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the map's own keys stay out of it
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length) setActive((active + (e.key === 'ArrowDown' ? 1 : active < 0 ? 0 : -1) + results.length) % results.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const current = normalize(input.value);
      if (active > 0 || (active === 0 && (doneFor === current || !current))) choose(results[active]);
      else if (current) search(true);
    } else if (e.key === 'Escape') {
      input.blur();
      setEnabled(false);
    } else if (e.key === 'Tab') close();
  });
  list.addEventListener('mousedown', (e) => e.preventDefault()); // keeps the cursor in the box
  list.addEventListener('mousemove', (e) => {
    const item = e.target.closest('.place-item');
    if (item && Number(item.dataset.index) !== active) setActive(Number(item.dataset.index));
  });
  list.addEventListener('click', (e) => {
    if (e.target.closest('[data-clear-recent]')) {
      localStorage.removeItem(RECENT_KEY);
      showRecent();
      return;
    }
    const item = e.target.closest('.place-item');
    if (item) choose(results[Number(item.dataset.index)]);
  });
  clearBtn.addEventListener('click', () => {
    input.value = '';
    clearBtn.hidden = true;
    removePin();
    close();
    input.focus();
    showRecent();
  });
  document.getElementById('btnPlaceSearch').addEventListener('click', () => input.focus());

  // The bar is only on the map while its toolbar button is on.
  const toggle = document.getElementById('btnSearchToggle');
  function setEnabled(on) {
    box.hidden = !on;
    toggle.classList.toggle('active', on);
    toggle.setAttribute('aria-pressed', String(on));
    localStorage.setItem(ENABLED_KEY, String(on));
    if (on) return;
    input.value = '';
    clearBtn.hidden = true;
    removePin();
    close();
  }
  toggle.addEventListener('click', () => {
    setEnabled(box.hidden);
    if (!box.hidden) input.focus();
  });
  setEnabled(localStorage.getItem(ENABLED_KEY) === 'true');
  document.addEventListener('pointerdown', (e) => {
    if (box.contains(e.target)) return;
    close();
    if (document.activeElement === input) input.blur();
  }, true);
})();
