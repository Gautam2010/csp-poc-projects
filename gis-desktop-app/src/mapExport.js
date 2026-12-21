// Export menu: the current screen, the vectors without a map, and KML.
// Shares the page's globals (map, addedLayers, featureStyle, ...).
(() => {
  'use strict';

  const DEFAULT_WIDTH = 2;

  // ---------- Shared ----------

  const visibleEntries = () => addedLayers.filter((e) => e.visible && (e.type === 'survey-features' || e.type === 'vector'));
  const stamp = () => {
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  };
  const fileNameOf = (filePath) => filePath.split(/[\\/]/).pop();

  let exporting = false; // one save dialog at a time
  async function run(job) {
    if (exporting) return;
    exporting = true;
    try {
      const message = await job();
      if (message) window.showResultToast(message);
    } catch (err) {
      console.error('Export failed', err);
      window.showResultToast('Export failed: ' + err.message, { isError: true });
    } finally {
      exporting = false;
    }
  }

  // ---------- Current screen ----------

  async function exportScreen() {
    const { left, top, width, height } = document.getElementById('mapCanvas').getBoundingClientRect();
    document.body.classList.add('exporting-map'); // hides buttons and messages
    try {
      await new Promise((resolve) => setTimeout(resolve, 100)); // let the page redraw without them
      const saved = await window.gisAPI.exportRaster({
        suggestedName: `map-${stamp()}.png`,
        rect: { x: left, y: top, width, height },
        pageWidth: window.innerWidth,
      });
      return saved && `Saved ${fileNameOf(saved.filePath)}`;
    } finally {
      document.body.classList.remove('exporting-map');
    }
  }

  // ---------- Vectors only, as an image ----------

  // Puts every selected feature back in its normal colors; returns an undo.
  function hideSelection(entries) {
    const undo = [];
    if (selectedFeatureLayer && selectedFeatureNormalStyle) {
      const layer = selectedFeatureLayer;
      const { color, weight, opacity, fillColor, fillOpacity } = layer.options;
      layer.setStyle(selectedFeatureNormalStyle);
      undo.push(() => layer.setStyle({ color, weight, opacity, fillColor, fillOpacity }));
    }
    entries.filter((e) => e.type === 'vector' && e.selected && e.selected.size).forEach((entry) => {
      entry.layer.eachLayer((l) => {
        if (!entry.selected.has(l.__fidx)) return;
        applyFeatureStyle(l, false);
        undo.push(() => applyFeatureStyle(l, true));
      });
    });
    return () => undo.forEach((fn) => fn());
  }

  // Each layer's drawing, cut to the part of it on screen.
  function copyDrawings(entries, size) {
    const origin = map.containerPointToLayerPoint([0, 0]);
    const font = getComputedStyle(map.getContainer()).fontFamily;
    const css = `.line-name path{fill:none;stroke:none}.line-name text{fill:#fff;font-family:${font};font-weight:600;`
      + 'text-anchor:middle;word-spacing:-1px;stroke:rgba(15,23,42,.9);stroke-width:3px;stroke-linejoin:round;paint-order:stroke}';
    const restore = hideSelection(entries);
    try {
      return entries.flatMap((entry) => {
        const pane = map.getPane(entry.paneName);
        return [...pane.querySelectorAll(':scope > svg')]
          .filter((svg) => [...svg.querySelectorAll('path')].some((p) => !/^(M0 0)?$/.test(p.getAttribute('d') || '')))
          .map((svg) => {
            const copy = svg.cloneNode(true);
            copy.removeAttribute('style');
            copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
            copy.setAttribute('viewBox', `${origin.x} ${origin.y} ${size.x} ${size.y}`);
            const style = L.SVG.create('style');
            style.textContent = css;
            copy.prepend(style);
            return { copy, opacity: pane.style.opacity === '' ? 1 : Number(pane.style.opacity) };
          });
      });
    } finally {
      restore();
    }
  }

  async function drawingToImage(svg) {
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function exportVectorImage() {
    const size = map.getSize();
    const scale = Math.max(2, window.devicePixelRatio || 1); // sharp when printed or zoomed
    const drawings = copyDrawings(visibleEntries(), size);
    if (!drawings.length) {
      alert('There are no vectors on the screen to export. Load features, or move the map to where they are.');
      return null;
    }
    const canvas = document.createElement('canvas'); // starts out transparent
    canvas.width = Math.round(size.x * scale);
    canvas.height = Math.round(size.y * scale);
    const ctx = canvas.getContext('2d');
    for (const { copy, opacity } of drawings) {
      copy.setAttribute('width', canvas.width);
      copy.setAttribute('height', canvas.height);
      ctx.globalAlpha = opacity;
      ctx.drawImage(await drawingToImage(copy), 0, 0, canvas.width, canvas.height);
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('the image could not be created');
    const saved = await window.gisAPI.saveExport({
      kind: 'png', suggestedName: `vectors-${stamp()}.png`, data: new Uint8Array(await blob.arrayBuffer()),
    });
    return saved && `Saved ${fileNameOf(saved.filePath)}`;
  }

  // ---------- KML ----------

  const xml = (value) => escHtml(String(value).toWellFormed()
    // Characters XML doesn't allow at all, even escaped.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, ''));

  // "#rrggbb" + opacity -> KML's aabbggrr
  function kmlColor(color, opacity = 1) {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.fillStyle = '#0ea5e9';
    ctx.fillStyle = color; // also turns names like "red" into hex
    const [, r, g, b] = /^#(..)(..)(..)$/.exec(ctx.fillStyle) || [null, 'e9', 'a5', '0e'];
    return Math.round(opacity * 255).toString(16).padStart(2, '0') + b + g + r;
  }

  const kmlCoords = (coords) => coords.map((c) => c.slice(0, 3).join(',')).join(' ');
  const isPosition = (c) => Array.isArray(c) && c.length >= 2 && c.slice(0, 3).every(Number.isFinite);
  const kmlRing = (ring) => {
    const closed = closeRingCoords((ring || []).filter(isPosition));
    return closed && closed.length >= 4 ? `<LinearRing><coordinates>${kmlCoords(closed)}</coordinates></LinearRing>` : '';
  };

  // GeoJSON geometry -> KML, or '' when there is nothing usable in it.
  function kmlGeometry(geometry) {
    if (!geometry) return '';
    const { type, coordinates } = geometry;
    const many = (parts) => {
      const found = parts.filter(Boolean);
      return found.length > 1 ? `<MultiGeometry>${found.join('')}</MultiGeometry>` : found[0] || '';
    };
    const single = (t) => many((coordinates || []).map((c) => kmlGeometry({ type: t, coordinates: c })));
    switch (type) {
      case 'Point': return isPosition(coordinates) ? `<Point><coordinates>${kmlCoords([coordinates])}</coordinates></Point>` : '';
      case 'LineString': {
        const line = (coordinates || []).filter(isPosition);
        return line.length > 1 ? `<LineString><tessellate>1</tessellate><coordinates>${kmlCoords(line)}</coordinates></LineString>` : '';
      }
      case 'Polygon': {
        const [outer, ...holes] = (coordinates || []).map(kmlRing);
        return outer ? `<Polygon><tessellate>1</tessellate><outerBoundaryIs>${outer}</outerBoundaryIs>${
          holes.filter(Boolean).map((h) => `<innerBoundaryIs>${h}</innerBoundaryIs>`).join('')}</Polygon>` : '';
      }
      case 'MultiPoint': return single('Point');
      case 'MultiLineString': return single('LineString');
      case 'MultiPolygon': return single('Polygon');
      case 'GeometryCollection': return many((geometry.geometries || []).map(kmlGeometry));
      default: return '';
    }
  }

  // A survey feature as it is drawn now, so moved nodes count even before
  // they are saved.
  function surveyFeature(layer) {
    const tag = layer._tag;
    const type = tagGeomType(tag);
    const lonLat = (ll) => [ll.lng, ll.lat];
    const coordinates = type === 'Point' ? lonLat(layer.getLatLng())
      : type === 'Polygon' ? layer.getLatLngs().map((ring) => ring.map(lonLat))
        : layer.getLatLngs().map(lonLat);
    const category = surveyCategory(tag);
    return {
      name: tag.gisName || tag.gisNumber,
      geometry: { type, coordinates },
      style: featureStyle(tag, type),
      isPoint: type === 'Point',
      properties: {
        'GIS Number': tag.gisNumber,
        'GIS Name': tag.gisName,
        'Question Type': tag.questionType,
        'Survey Category': type === 'LineString' ? null : type === 'Point' ? category.pointLabel : category.polygonLabel,
        'Survey Count': tag.surveyCount,
      },
    };
  }

  function importedFeature(entry, feature) {
    const properties = (feature && feature.properties) || {};
    const type = feature && feature.geometry && feature.geometry.type;
    const nameKey = Object.keys(properties).find((k) => k.toLowerCase() === 'name');
    return {
      name: nameKey && properties[nameKey],
      geometry: feature && feature.geometry,
      style: { ...VECTOR_BASE_STYLE, ...(entry.styleFn ? entry.styleFn(feature) : {}) },
      isPoint: type === 'Point' || type === 'MultiPoint',
      properties,
    };
  }

  function buildKml(entries) {
    const styles = new Map(); // style xml -> id
    const seen = new Set(); // the same feature can be in two survey layers
    let count = 0;
    let skipped = 0;

    const placemark = ({ name, geometry, style, isPoint, properties }) => {
      const shape = kmlGeometry(geometry);
      if (!shape) { skipped++; return ''; }
      count++;
      const line = kmlColor(style.color, style.opacity);
      const fill = kmlColor(style.fillColor || style.color, style.fillOpacity);
      const look = (isPoint
        ? `<IconStyle><color>${kmlColor(style.fillColor || style.color)}</color><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle>`
        : '') + `<LineStyle><color>${line}</color><width>${Number(style.weight) || DEFAULT_WIDTH}</width></LineStyle><PolyStyle><color>${fill}</color></PolyStyle>`;
      if (!styles.has(look)) styles.set(look, `style-${styles.size + 1}`);
      const data = Object.entries(properties)
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([k, v]) => `<Data name="${xml(k)}"><value>${xml(typeof v === 'object' ? JSON.stringify(v) : v)}</value></Data>`).join('');
      return `<Placemark>${name ? `<name>${xml(name)}</name>` : ''}<styleUrl>#${styles.get(look)}</styleUrl>${
        data ? `<ExtendedData>${data}</ExtendedData>` : ''}${shape}</Placemark>`;
    };

    const folders = entries.map((entry) => {
      const features = [];
      if (entry.type === 'survey-features') {
        entry.layer.eachLayer((layer) => {
          if (!layer._tag || seen.has(layer._tag._id)) return;
          seen.add(layer._tag._id);
          features.push(surveyFeature(layer));
        });
      } else {
        ((entry.extra.geojson && entry.extra.geojson.features) || []).forEach((f) => features.push(importedFeature(entry, f)));
      }
      const body = features.map(placemark).filter(Boolean).join('\n');
      return body && `<Folder><name>${xml(entry.label)}</name>\n${body}\n</Folder>`;
    }).filter(Boolean);

    const styleXml = [...styles].map(([look, id]) => `<Style id="${id}">${look}</Style>`).join('\n');
    return {
      count,
      skipped,
      text: `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n<name>GIS Desktop export</name>\n${
        styleXml}\n${folders.join('\n')}\n</Document>\n</kml>\n`,
    };
  }

  async function exportKml() {
    const { text, count, skipped } = buildKml(visibleEntries());
    if (!count) {
      alert('There are no vectors to export. Load survey features or import a vector layer, and make sure it is ticked in the Layers panel.');
      return null;
    }
    const saved = await window.gisAPI.saveExport({ kind: 'kml', suggestedName: `vectors-${stamp()}.kml`, data: text });
    return saved && `Saved ${count} feature${count === 1 ? '' : 's'} to ${fileNameOf(saved.filePath)}`
      + (skipped ? ` (${skipped} without a usable shape left out)` : '');
  }

  document.getElementById('btnExportRaster').addEventListener('click', () => run(exportScreen));
  document.getElementById('btnExportVectorImage').addEventListener('click', () => run(exportVectorImage));
  document.getElementById('btnExportKml').addEventListener('click', () => run(exportKml));
})();
