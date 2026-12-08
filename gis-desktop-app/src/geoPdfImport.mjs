// ---------- GeoPDF Import ----------
// Click "GeoPDF Import" → pick a PDF → all layers auto-imported into the
// existing Layers panel as a collapsible group. No separate panel.
// Uses globals from index.html: map, createLayerPane, registerLayerEntry,
// buildVectorLeafletLayer, addedLayers, createLayerGroup.
import { parseGeoPdf, extractGeoPdfLayerFeatures, GeoPdfError } from './geoPdf.mjs';

const LAYER_COLORS = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#a855f7', '#06b6d4', '#ec4899', '#84cc16'];

function busy(on) {
  if (on) {
    if (typeof window.showLoader === 'function') window.showLoader('Importing GeoPDF…');
  } else {
    if (typeof window.hideLoader === 'function') window.hideLoader();
  }
}

function dominantColor(features, fallback) {
  const counts = new Map();
  for (const f of features) if (f.color) counts.set(f.color, (counts.get(f.color) || 0) + 1);
  let best = fallback, n = 0;
  for (const [c, k] of counts) if (k > n) { best = c; n = k; }
  return best;
}

function featuresToGeojson(features, layerName, fileName, layerColor) {
  return {
    type: 'FeatureCollection',
    features: features.map((f) => {
      const ring = f.coordPairs.map(([lon, lat]) => [lon, lat]);
      const polygon = f.closed && ring.length >= 3;
      if (polygon && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) ring.push(ring[0]);
      return {
        type: 'Feature',
        properties: { layer: layerName, color: f.color || layerColor, source: fileName },
        geometry: polygon
          ? { type: 'Polygon', coordinates: [ring] }
          : { type: 'LineString', coordinates: ring },
      };
    }),
  };
}

async function startImport() {
  const file = await pickPdf();
  if (!file) return;
  busy(true);
  try {
    const bytes = await file.arrayBuffer();
    const parse = await parseGeoPdf(bytes);

    // Debug: surface coordinates so we can verify placement
    console.log('[GeoPDF] cornerLonLat:', JSON.stringify(parse.cornerLonLat));
    console.log('[GeoPDF] layers:', parse.layers.map((l) => l.name));
    if (parse.layers.length > 0) {
      const { features: dbgF } = extractGeoPdfLayerFeatures(parse, parse.layers[0].ocgId);
      if (dbgF.length > 0) {
        console.log('[GeoPDF] layer[0] first feature coordPairs[0..2]:', JSON.stringify(dbgF[0].coordPairs.slice(0, 3)));
      }
    }

    // Create a group in the Layers panel named after the PDF file
    const group = window.createLayerGroup(file.name);

    // Page preview raster — first child of the group
    const lats = parse.cornerLonLat.map((c) => c[1]);
    const lons = parse.cornerLonLat.map((c) => c[0]);
    const bounds = L.latLngBounds(
      [Math.min(...lats), Math.min(...lons)],
      [Math.max(...lats), Math.max(...lons)]
    );
    console.log('[GeoPDF] bounds SW:', JSON.stringify(bounds.getSouthWest()), 'NE:', JSON.stringify(bounds.getNorthEast()));
    const { id: pageId, paneName: pagePaneName } = createLayerPane();
    registerLayerEntry({
      id: pageId, paneName: pagePaneName,
      type: 'raster', key: 'geopdf-page-' + pageId,
      label: file.name + ' (page)', icon: 'bi-file-earmark-pdf',
      layer: L.imageOverlay(parse.previewDataUrl, bounds, { pane: pagePaneName }),
      visible: true, groupId: group.id,
    });
    map.fitBounds(bounds);

    // Import every PDF layer immediately — no manual step
    for (let i = 0; i < parse.layers.length; i++) {
      const pdfLayer = parse.layers[i];
      const fallbackColor = LAYER_COLORS[i % LAYER_COLORS.length];
      const { features } = extractGeoPdfLayerFeatures(parse, pdfLayer.ocgId);
      if (!features.length) continue;

      const color = dominantColor(features, fallbackColor);
      const geojson = featuresToGeojson(features, pdfLayer.name, file.name, color);

      const { id, paneName } = createLayerPane();
      const entry = {
        id, paneName, type: 'vector', key: 'geopdf-' + id,
        label: pdfLayer.name + ' (' + features.length + ')',
        icon: 'bi-bounding-box', visible: true, selected: new Set(),
        extra: { geojson }, groupId: group.id,
        styleFn: (f) => {
          const c = (f.properties && f.properties.color) || color;
          return { color: c, fillColor: c, weight: 1.5, fillOpacity: 0.15 };
        },
      };
      entry.layer = buildVectorLeafletLayer(entry);
      registerLayerEntry(entry);
    }

    if (parse.warnings.length) {
      console.warn('[GeoPDF]', parse.warnings.join(' '));
    }
  } catch (err) {
    console.error('Error importing GeoPDF:', err);
    alert(err instanceof GeoPdfError && err.code === 'NOT_GEOREFERENCED'
      ? 'This PDF has no embedded georeference (not a GeoPDF).'
      : 'Failed to import GeoPDF: ' + err.message);
  } finally {
    busy(false);
  }
}

const fileInput = document.createElement('input');
fileInput.type = 'file';
fileInput.accept = 'application/pdf,.pdf';
fileInput.style.display = 'none';
document.body.appendChild(fileInput);

function pickPdf() {
  return new Promise((resolve) => {
    fileInput.value = '';
    fileInput.onchange = () => resolve(fileInput.files[0] || null);
    fileInput.click();
  });
}

document.getElementById('btnImportGeoPdf').addEventListener('click', startImport);
