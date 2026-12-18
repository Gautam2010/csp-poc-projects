#!/usr/bin/env python
"""Persistent JSON-RPC bridge: lets the Electron app drive gis_io without
paying a fresh-interpreter-startup cost on every import/export click.

Protocol: one JSON object per line on stdin, one JSON object per line on
stdout. Request: {"id": <int>, "cmd": <str>, "args": {...}}.
Response:  {"id": <int>, "ok": true,  "result": {...}}
        or {"id": <int>, "ok": false, "error": <str>}

Nothing but JSON-RPC response lines is ever written to stdout: GDAL error
logging goes through Python's `logging` module (see gis_io._gdal_bootstrap),
which defaults to stderr, so it can't corrupt the stdout protocol stream.

Run as: python gis_io_bridge.py   (stdin/stdout are the whole interface)
"""
from __future__ import annotations

import base64
import glob
import json
import os
import sys
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def _bootstrap_windows_gdal_dll_path() -> None:
    """Make sure a directory with gdal*.dll is on PATH before osgeo imports.

    GDAL's Windows Python bindings (as shipped by QGIS/OSGeo4W) locate their
    native DLL by scanning PATH for a directory containing gdal*.dll at
    *import* time (see osgeo/__init__.py). That scan is process-local and,
    empirically, does not reliably see directories that were only ever on an
    ancestor process's PATH — so a fresh child process (exactly how this
    bridge gets launched, by Electron) can fail to import osgeo even though
    `python -c "from osgeo import gdal"` succeeds when run directly. We fix
    it here, once, regardless of who spawned us or what their PATH was.
    """
    if sys.platform != "win32":
        return
    try:
        import osgeo  # noqa: F401

        return  # already importable, nothing to do
    except ImportError:
        pass

    python_dir = os.path.dirname(sys.executable)
    candidates = [
        python_dir,
        os.path.join(python_dir, "..", "..", "bin"),  # QGIS: apps/Python3xx/../../bin
        os.path.join(python_dir, "Library", "bin"),  # conda layout
        os.environ.get("GDAL_HOME", ""),
    ]
    for candidate in candidates:
        if not candidate:
            continue
        candidate = os.path.abspath(candidate)
        if glob.glob(os.path.join(candidate, "gdal*.dll")) or glob.glob(
            os.path.join(candidate, "libgdal*.dll")
        ):
            os.environ["PATH"] = candidate + os.pathsep + os.environ.get("PATH", "")
            if hasattr(os, "add_dll_directory"):
                try:
                    os.add_dll_directory(candidate)
                except OSError:
                    pass
            return


_bootstrap_windows_gdal_dll_path()

from gis_io._gdal_bootstrap import require_gdal  # noqa: E402
from gis_io.detect import open_dataset  # noqa: E402
from gis_io.export import ExportOptions, export_vector  # noqa: E402
from gis_io.raster import open_raster_layer  # noqa: E402
from gis_io.vector import open_vector_layer  # noqa: E402

MAX_PREVIEW_DIM = 2048
MAX_GEOREF_DIM = 6000  # a scan being georeferenced is kept, so it needs more detail


def _emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, default=_json_default) + "\n")
    sys.stdout.flush()


def _json_default(value):
    import datetime

    if isinstance(value, (bytes, bytearray)):
        return base64.b64encode(bytes(value)).decode("ascii")
    if isinstance(value, (datetime.date, datetime.datetime)):
        return value.isoformat()
    raise TypeError(f"not JSON serializable: {value!r}")


def _geometry_to_geojson(geom, transform):
    gdal, ogr, _osr = require_gdal()
    if geom is None:
        return None
    if transform is not None and not geom.IsEmpty():
        geom.Transform(transform)
    return json.loads(geom.ExportToJson())


def cmd_open_vector(args: dict) -> dict:
    """Open any GDAL-readable vector source and return every layer as
    EPSG:4326 GeoJSON (Leaflet's only supported CRS), one FeatureCollection
    per layer so multi-layer sources (GPKG, KML, DXF) are never collapsed.
    """
    gdal, ogr, osr = require_gdal()
    path = args["path"]

    opened = open_dataset(path)
    if opened.kind != "vector":
        raise ValueError(f"{path!r} is not a vector dataset (detected kind: {opened.kind})")

    wgs84 = osr.SpatialReference()
    wgs84.ImportFromEPSG(4326)
    wgs84.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)

    layers_out = []
    for layer_info in opened.layers:
        layer = open_vector_layer(opened.gdal_dataset, layer_info.index)

        transform = None
        if layer.crs is not None and layer.crs.epsg != 4326:
            src_sr = osr.SpatialReference()
            src_sr.ImportFromWkt(layer.crs.wkt)
            src_sr.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
            transform = osr.CoordinateTransformation(src_sr, wgs84)

        features = []
        for feature in layer.iter_features():
            geom = ogr.CreateGeometryFromWkb(feature.geometry_wkb) if feature.geometry_wkb else None
            # Source fields (e.g. KML ExtendedData) land directly in
            # "properties"; the OGR feature id is not a field, so it would
            # otherwise be lost on import. Stash it under "metadata" so it
            # can still be looked up later against the original source.
            properties = dict(feature.attributes)
            properties["metadata"] = {"fid": feature.fid}
            features.append(
                {
                    "type": "Feature",
                    "id": feature.fid,
                    "geometry": _geometry_to_geojson(geom, transform),
                    "properties": properties,
                }
            )

        layers_out.append(
            {
                "name": layer.name,
                "feature_count": layer.feature_count,
                "crs_epsg": layer.crs.epsg if layer.crs else None,
                "geojson": {"type": "FeatureCollection", "features": features},
            }
        )

    return {"driver": opened.driver_short_name, "layers": layers_out}


def cmd_export_vector(args: dict) -> dict:
    """Write an in-memory GeoJSON FeatureCollection (as produced by Leaflet,
    always EPSG:4326) out to any GDAL-writable vector driver.
    """
    gdal, ogr, _osr = require_gdal()

    vsi_path = f"/vsimem/{uuid.uuid4().hex}.geojson"
    gdal.FileFromMemBuffer(vsi_path, json.dumps(args["geojson"]).encode("utf-8"))
    try:
        opened = open_dataset(vsi_path)
        layer = open_vector_layer(opened.gdal_dataset, 0)

        report = export_vector(
            layer,
            args["out_path"],
            args["driver"],
            ExportOptions(strict=bool(args.get("strict", False))),
        )
        opened.gdal_dataset = None
    finally:
        gdal.Unlink(vsi_path)

    return {
        "out_path": args["out_path"],
        "is_lossless": report.is_lossless,
        "messages": report.as_messages(),
    }


def cmd_open_raster(args: dict) -> dict:
    """Open any GDAL-readable raster and return a downsampled PNG preview
    (base64) plus its EPSG:4326 bounds, so the renderer can drop it on the
    Leaflet map as a plain image overlay regardless of the source format.
    """
    gdal, _ogr, osr = require_gdal()
    path = args["path"]

    opened = open_dataset(path)
    if opened.kind != "raster":
        raise ValueError(f"{path!r} is not a raster dataset (detected kind: {opened.kind})")

    raster = open_raster_layer(opened.gdal_dataset)
    ds = opened.gdal_dataset

    bounds = None
    if raster.crs is not None and raster.georeference.geotransform is not None:
        bounds = _geotransform_to_wgs84_bounds(
            raster.georeference.geotransform, raster.width, raster.height, raster.crs.wkt, osr
        )
    elif raster.georeference.georeferenced and raster.georeference.geotransform is not None:
        # Georeferenced (geotransform present) but no CRS: coordinates are in
        # whatever local/unknown unit the geotransform uses, not lon/lat —
        # we still report them so the caller can decide, but they are not
        # meaningful Leaflet bounds.
        bounds = None

    png_bytes = _render_png_preview(ds, raster.width, raster.height, raster.bands)

    return {
        "driver": opened.driver_short_name,
        "width": raster.width,
        "height": raster.height,
        "georeferenced": raster.georeference.georeferenced,
        "crs_epsg": raster.crs.epsg if raster.crs else None,
        "bounds": bounds,  # [[south, west], [north, east]] or null
        "png_base64": base64.b64encode(png_bytes).decode("ascii"),
    }


def _render_png_preview(ds, width, height, bands=None, max_dim=MAX_PREVIEW_DIM) -> bytes:
    """Downsample ``ds`` to at most ``max_dim`` per side and return PNG
    bytes. PNG can only hold Byte (or UInt16 grayscale) data, so a non-Byte
    source (Float32 DEM, Int16 imagery, ...) has each band's value range
    stretched into 0-255 first, or CreateCopy to PNG fails outright.
    """
    gdal, _ogr, _osr = require_gdal()

    if bands is None:
        band_range = range(1, ds.RasterCount + 1)
        needs_byte_scale = any(
            gdal.GetDataTypeName(ds.GetRasterBand(i).DataType) != "Byte" for i in band_range
        )
        band_indices = list(band_range)
    else:
        needs_byte_scale = any(band.pixel_type.value != "Byte" for band in bands)
        band_indices = [band.index for band in bands]

    # PNG holds at most four bands; show the first three of e.g. multispectral imagery.
    too_many_bands = len(band_indices) > 4
    if too_many_bands:
        band_indices = band_indices[:3]

    scale = min(1.0, max_dim / max(width, height, 1))
    preview_width = max(1, round(width * scale))
    preview_height = max(1, round(height * scale))

    translate_kwargs = {"width": preview_width, "height": preview_height}
    if too_many_bands:
        translate_kwargs["bandList"] = band_indices
    if needs_byte_scale:
        translate_kwargs["outputType"] = gdal.GDT_Byte
        translate_kwargs["scaleParams"] = [
            list(ds.GetRasterBand(i).ComputeRasterMinMax(False)) for i in band_indices
        ]

    vsi_resized = f"/vsimem/{uuid.uuid4().hex}.tif"
    vsi_png = f"/vsimem/{uuid.uuid4().hex}.png"
    try:
        gdal.Translate(vsi_resized, ds, **translate_kwargs)
        png_driver = gdal.GetDriverByName("PNG")
        resized_ds = gdal.Open(vsi_resized)
        out_ds = png_driver.CreateCopy(vsi_png, resized_ds)
        resized_ds = None
        out_ds = None
        return _read_vsimem(vsi_png, gdal)
    finally:
        gdal.Unlink(vsi_resized)
        gdal.Unlink(vsi_png)


def cmd_open_image_preview(args: dict) -> dict:
    """Open any GDAL-readable image (georeferenced or not) and return a
    downsampled PNG preview plus its ORIGINAL full-resolution pixel
    dimensions — the georeferencer UI marks ground control points against
    those original pixel coordinates, not the preview's downsampled ones.
    """
    gdal, _ogr, _osr = require_gdal()
    path = args["path"]

    ds = gdal.Open(path)
    if ds is None:
        raise ValueError(f"Could not open {path!r} as an image")

    width, height = ds.RasterXSize, ds.RasterYSize
    png_bytes = _render_png_preview(ds, width, height)

    return {"width": width, "height": height, "png_base64": base64.b64encode(png_bytes).decode("ascii")}


def cmd_open_georef_source(args: dict) -> dict:
    """Open any file to be placed by hand with ground control points.

    Unlike ``open_vector``, coordinates are NOT turned into longitude/latitude:
    a CAD drawing has none yet. A source with a CRS comes back in EPSG:3857, so
    its shape looks as it does on the map; one without keeps its own units.

    Returns {"kind": "vector", "layers": [{name, features}], "crs"} or
    {"kind": "raster", "png_base64", "crs"}.
    """
    _gdal, ogr, osr = require_gdal()
    path = args["path"]
    lower = path.lower()
    if lower.endswith(".zip") and not lower.endswith(".gdb.zip"):
        path = "/vsizip/" + path.replace("\\", "/")  # e.g. a zipped shapefile

    opened = open_dataset(path)
    ds = opened.gdal_dataset

    # A PDF offers both its lines and the whole page; only the page is complete.
    if ds.RasterCount > 0 and (opened.kind == "raster" or opened.driver_short_name == "PDF"):
        png_bytes = _render_png_preview(ds, ds.RasterXSize, ds.RasterYSize, max_dim=MAX_GEOREF_DIM)
        return {
            "kind": "raster",
            "crs": None,
            "png_base64": base64.b64encode(png_bytes).decode("ascii"),
        }
    if opened.kind != "vector":
        raise ValueError("the file holds several datasets. Export the one you need to GeoTIFF first")

    mercator = osr.SpatialReference()
    mercator.ImportFromEPSG(3857)
    mercator.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)

    crs_name = None
    layers_out = []
    for layer_info in opened.layers:
        layer = open_vector_layer(ds, layer_info.index)
        transform = None
        if layer.crs is not None:
            src_sr = osr.SpatialReference()
            src_sr.ImportFromWkt(layer.crs.wkt)
            src_sr.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
            crs_name = crs_name or src_sr.GetName()
            transform = osr.CoordinateTransformation(src_sr, mercator)

        features = []
        for feature in layer.iter_features():
            if not feature.geometry_wkb:
                continue
            geom = _plain_geometry(ogr.CreateGeometryFromWkb(feature.geometry_wkb), ogr)
            if geom is None or geom.IsEmpty():
                continue
            properties = dict(feature.attributes)
            properties["metadata"] = {"fid": feature.fid}
            features.append(
                {
                    "id": feature.fid,
                    "geometry": _geometry_to_geojson(geom, transform),
                    "properties": properties,
                    "style": feature.style,
                }
            )
        layers_out.append({"name": layer.name, "features": features})

    return {"kind": "vector", "crs": crs_name, "layers": layers_out}


def _plain_geometry(geom, ogr):
    """``geom`` using only types GeoJSON has: curves become short lines, and 3D
    surfaces (CAD faces, TINs) become polygons."""
    if geom is None:
        return None
    if geom.HasCurveGeometry():
        geom = geom.GetLinearGeometry()
    if ogr.GT_Flatten(geom.GetGeometryType()) in (ogr.wkbPolyhedralSurface, ogr.wkbTIN, ogr.wkbTriangle):
        geom = ogr.ForceToMultiPolygon(geom)
    return geom


def cmd_georeference_image(args: dict) -> dict:
    """Warp a plain (un-georeferenced) image into EPSG:4326 using manually
    assigned ground control points — the same gdal.Translate(GCPs=...) +
    gdal.Warp pipeline QGIS's own Georeferencer plugin is built on.

    args: path, gcps (list of {pixelX, pixelY, lat, lon}), order (1/2/3 for
    polynomial, 0 for thin-plate-spline — matches QGIS's transform choices).
    """
    gdal, _ogr, osr = require_gdal()
    path = args["path"]
    gcps = args["gcps"]
    order = int(args.get("order", 1))

    if len(gcps) < 3:
        raise ValueError("At least 3 ground control points are required to georeference an image")

    src_ds = gdal.Open(path)
    if src_ds is None:
        raise ValueError(f"Could not open {path!r}")

    gdal_gcps = [
        gdal.GCP(float(p["lon"]), float(p["lat"]), 0.0, float(p["pixelX"]), float(p["pixelY"]))
        for p in gcps
    ]

    wgs84 = osr.SpatialReference()
    wgs84.ImportFromEPSG(4326)
    wgs84.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    wgs84_wkt = wgs84.ExportToWkt()

    vsi_gcp = f"/vsimem/{uuid.uuid4().hex}.tif"
    vsi_warped = f"/vsimem/{uuid.uuid4().hex}.tif"
    try:
        gcp_ds = gdal.Translate(vsi_gcp, src_ds, GCPs=gdal_gcps, outputSRS=wgs84_wkt)
        if gcp_ds is None:
            raise ValueError("Failed to assign ground control points to the image")

        warp_kwargs = {"dstSRS": wgs84_wkt, "resampleAlg": "bilinear", "format": "GTiff"}
        if order == 0:
            warp_kwargs["tps"] = True
        else:
            warp_kwargs["polynomialOrder"] = order
        warped_ds = gdal.Warp(vsi_warped, gcp_ds, options=gdal.WarpOptions(**warp_kwargs))
        gcp_ds = None
        if warped_ds is None:
            raise ValueError(
                "Georeferencing failed — check that your ground control points aren't "
                "collinear and that you have enough of them for the chosen transform order"
            )

        width, height = warped_ds.RasterXSize, warped_ds.RasterYSize
        bounds = _geotransform_to_wgs84_bounds(warped_ds.GetGeoTransform(), width, height, wgs84_wkt, osr)
        png_bytes = _render_png_preview(warped_ds, width, height)
        warped_ds = None

        return {
            "width": width,
            "height": height,
            "bounds": bounds,
            "png_base64": base64.b64encode(png_bytes).decode("ascii"),
        }
    finally:
        gdal.Unlink(vsi_gcp)
        gdal.Unlink(vsi_warped)


def cmd_export_georef_tiff(args: dict) -> dict:
    """Write a georeferenced GeoTIFF (EPSG:4326) from an in-map georef
    session: the image arrives as base64 PNG (RGBA) plus control points.

    args: png_base64, gcps (list of {pixelX, pixelY, lat, lon}),
    tps (bool: thin-plate spline for rubber-sheet; else 1st-order affine),
    out_path.
    """
    gdal, _ogr, osr = require_gdal()
    gcps = args["gcps"]
    out_path = args["out_path"]
    if len(gcps) < 3:
        raise ValueError("At least 3 control points are required")

    wgs84 = osr.SpatialReference()
    wgs84.ImportFromEPSG(4326)
    wgs84.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    wgs84_wkt = wgs84.ExportToWkt()

    vsi_png = f"/vsimem/{uuid.uuid4().hex}.png"
    vsi_gcp = f"/vsimem/{uuid.uuid4().hex}.tif"
    gdal.FileFromMemBuffer(vsi_png, base64.b64decode(args["png_base64"]))
    try:
        src_ds = gdal.Open(vsi_png)
        if src_ds is None:
            raise ValueError("Could not decode the image")
        gdal_gcps = [
            gdal.GCP(float(p["lon"]), float(p["lat"]), 0.0, float(p["pixelX"]), float(p["pixelY"]))
            for p in gcps
        ]
        gcp_ds = gdal.Translate(vsi_gcp, src_ds, GCPs=gdal_gcps, outputSRS=wgs84_wkt)
        src_ds = None
        if gcp_ds is None:
            raise ValueError("Failed to assign control points to the image")

        warp_kwargs = {
            "dstSRS": wgs84_wkt,
            "resampleAlg": "bilinear",
            "format": "GTiff",
            "creationOptions": ["COMPRESS=LZW", "TILED=YES"],
        }
        if args.get("tps"):
            warp_kwargs["tps"] = True
        else:
            warp_kwargs["polynomialOrder"] = 1
        if os.path.exists(out_path):
            gdal.GetDriverByName("GTiff").Delete(out_path)
        out_ds = gdal.Warp(out_path, gcp_ds, options=gdal.WarpOptions(**warp_kwargs))
        gcp_ds = None
        if out_ds is None:
            raise ValueError("GeoTIFF export failed (are the control points collinear?)")
        width, height = out_ds.RasterXSize, out_ds.RasterYSize
        out_ds = None
        return {"out_path": out_path, "width": width, "height": height}
    finally:
        gdal.Unlink(vsi_png)
        gdal.Unlink(vsi_gcp)


def _geotransform_to_wgs84_bounds(gt, width, height, src_wkt, osr):
    src_sr = osr.SpatialReference()
    src_sr.ImportFromWkt(src_wkt)
    src_sr.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)

    wgs84 = osr.SpatialReference()
    wgs84.ImportFromEPSG(4326)
    wgs84.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)

    transform = osr.CoordinateTransformation(src_sr, wgs84)

    def pixel_to_lonlat(px, py):
        x = gt[0] + px * gt[1] + py * gt[2]
        y = gt[3] + px * gt[4] + py * gt[5]
        lon, lat, _ = transform.TransformPoint(x, y)
        return lon, lat

    corners = [pixel_to_lonlat(0, 0), pixel_to_lonlat(width, 0), pixel_to_lonlat(0, height), pixel_to_lonlat(width, height)]
    lons = [c[0] for c in corners]
    lats = [c[1] for c in corners]
    return [[min(lats), min(lons)], [max(lats), max(lons)]]


def _read_vsimem(vsi_path: str, gdal) -> bytes:
    handle = gdal.VSIFOpenL(vsi_path, "rb")
    gdal.VSIFSeekL(handle, 0, 2)
    size = gdal.VSIFTellL(handle)
    gdal.VSIFSeekL(handle, 0, 0)
    data = gdal.VSIFReadL(1, size, handle)
    gdal.VSIFCloseL(handle)
    return bytes(data)


COMMANDS = {
    "ping": lambda args: {"pong": True},
    "open_vector": cmd_open_vector,
    "export_vector": cmd_export_vector,
    "open_raster": cmd_open_raster,
    "open_image_preview": cmd_open_image_preview,
    "open_georef_source": cmd_open_georef_source,
    "georeference_image": cmd_georeference_image,
    "export_georef_tiff": cmd_export_georef_tiff,
}


def main() -> None:
    require_gdal()  # fail fast with a clear error if GDAL isn't importable

    for line in sys.stdin:
        line = line.strip().lstrip("﻿")  # tolerate a stray BOM from some shells
        if not line:
            continue
        try:
            request = json.loads(line)
            handler = COMMANDS.get(request["cmd"])
            if handler is None:
                raise ValueError(f"unknown command: {request['cmd']!r}")
            result = handler(request.get("args", {}))
            _emit({"id": request["id"], "ok": True, "result": result})
        except Exception as exc:  # noqa: BLE001 - must never crash the bridge loop
            request_id = None
            try:
                request_id = request.get("id")  # type: ignore[union-attr]
            except Exception:
                pass
            _emit({"id": request_id, "ok": False, "error": f"{type(exc).__name__}: {exc}"})


if __name__ == "__main__":
    main()
