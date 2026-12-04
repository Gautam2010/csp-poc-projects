# Sample data

Real, valid files in formats a GIS import/export dialog is normally tested
against — covering Bangalore-area points/lines/polygons/rasters. Generated
by `generate_samples.py` (needs a Python with GDAL, e.g. QGIS's bundled
interpreter) and checked in so the app can be exercised without regenerating
them:

```powershell
& "C:\Program Files\QGIS 3.44.15\apps\Python312\python.exe" generate_samples.py
```

| File | Format | What it's for |
|---|---|---|
| `points.geojson` | GeoJSON, points | Baseline vector import — simple, single layer. |
| `roads.shp` (+ `.dbf`/`.shx`/`.prj`) | Shapefile, lines | 8 features — enough to see real line density on the map. Multi-file sidecar import; Shapefile's 10-char field-name limit matters on **export**. |
| `parcels.gpkg` | GeoPackage, polygons | **Multi-layer** source (`parcels` + `buildings`) — import should add both as separate layers, not just the first. |
| `placemarks.kml` | KML, points | 7 features. A different vector driver (LIBKML) and a format commonly round-tripped from other GIS tools. |
| `elevation.tif` | GeoTIFF, Float32 single-band | Raster import with a real CRS + geotransform; **not** Byte-typed, so it exercises the preview rescale path (PNG can't hold Float32 directly). |
| `satellite_worldfile.png` + `.pgw` | PNG + world file, RGB | Georeferenced via a world file with **no embedded CRS** — a deliberate edge case. It opens and reports `georeferenced: true`, but `bounds` comes back `null` since there's no CRS to place it in EPSG:4326 (the app should still open it, just not auto-position it on the map — this is intentional, not a bug). |

Use `points.geojson`, `roads.shp`, `parcels.gpkg`, or `placemarks.kml` to
test **vector import**; export any imported vector layer back out to GPKG/
Shapefile/GeoJSON/KML to test **vector export**. Use `elevation.tif` for a
normal **raster import** (positions correctly on the map); use
`satellite_worldfile.png` to confirm the no-CRS edge case is handled
gracefully instead of crashing.
