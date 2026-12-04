"""Synthetic dataset builders shared across tests.

These do not depend on GDAL_TEST_DATA — they build tiny real files on disk
with GDAL/OGR itself, so the core round-trip tests always run as long as
GDAL is installed, while tests/conftest.py's `gdal_test_data` fixture is only
needed for tests that specifically want real-world sample files.
"""
from __future__ import annotations

import os

import pytest

pytest.importorskip("osgeo.gdal", reason="GDAL Python bindings (osgeo) are not installed")

from osgeo import gdal, ogr, osr  # noqa: E402


def make_mixed_vector_geojson(path: str) -> None:
    """A small layer covering: mixed field types, NULL vs empty string,
    Z geometry, an empty geometry, and a unicode attribute.

    Despite the name/extension this writes a GPKG, not GeoJSON: the GeoJSON
    spec has no way to represent an empty-but-not-null Point, so a real
    GeoJSON round-trip collapses that case into a null geometry. Using GPKG
    (which stores a proper empty-WKB geometry) while keeping a misleading
    path extension also doubles as a live demonstration of this package's
    "detect by content, never by extension" rule.
    """
    driver = ogr.GetDriverByName("GPKG")
    if os.path.exists(path):
        driver.DeleteDataSource(path)
    ds = driver.CreateDataSource(path)

    srs = osr.SpatialReference()
    srs.ImportFromEPSG(4326)
    srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)

    layer = ds.CreateLayer("points", srs=srs, geom_type=ogr.wkbPoint25D)
    layer.CreateField(ogr.FieldDefn("name", ogr.OFTString))
    layer.CreateField(ogr.FieldDefn("count", ogr.OFTInteger))
    layer.CreateField(ogr.FieldDefn("ratio", ogr.OFTReal))

    defn = layer.GetLayerDefn()

    # Normal feature with Z and a unicode name.
    f1 = ogr.Feature(defn)
    f1.SetField("name", "Cafe Müller")
    f1.SetField("count", 3)
    f1.SetField("ratio", 0.5)
    geom1 = ogr.CreateGeometryFromWkt("POINT Z (10 20 5)")
    f1.SetGeometry(geom1)
    layer.CreateFeature(f1)

    # NULL field (distinct from empty string) and NULL ratio.
    f2 = ogr.Feature(defn)
    f2.SetFieldNull("name")
    f2.SetField("count", 0)
    f2.SetFieldNull("ratio")
    geom2 = ogr.CreateGeometryFromWkt("POINT Z (1 1 0)")
    f2.SetGeometry(geom2)
    layer.CreateFeature(f2)

    # Empty string (distinct from NULL).
    f3 = ogr.Feature(defn)
    f3.SetField("name", "")
    f3.SetField("count", -1)
    f3.SetField("ratio", -0.5)
    geom3 = ogr.CreateGeometryFromWkt("POINT Z (-5 -5 -1)")
    f3.SetGeometry(geom3)
    layer.CreateFeature(f3)

    # Empty geometry (not NULL geometry).
    f4 = ogr.Feature(defn)
    f4.SetField("name", "empty-geom")
    f4.SetField("count", 1)
    f4.SetField("ratio", 1.0)
    empty_geom = ogr.Geometry(ogr.wkbPoint)
    empty_geom.Empty()
    f4.SetGeometry(empty_geom)
    layer.CreateFeature(f4)

    # NULL geometry.
    f5 = ogr.Feature(defn)
    f5.SetField("name", "null-geom")
    f5.SetField("count", 2)
    f5.SetField("ratio", 2.0)
    layer.CreateFeature(f5)

    ds.FlushCache()
    ds = None


def make_invalid_polygon_geojson(path: str) -> None:
    """A self-intersecting ("bowtie") polygon — invalid per OGC rules."""
    driver = ogr.GetDriverByName("GeoJSON")
    if os.path.exists(path):
        driver.DeleteDataSource(path)
    ds = driver.CreateDataSource(path)
    layer = ds.CreateLayer("polys", geom_type=ogr.wkbPolygon)
    defn = layer.GetLayerDefn()
    feature = ogr.Feature(defn)
    bowtie = ogr.CreateGeometryFromWkt(
        "POLYGON ((0 0, 2 2, 2 0, 0 2, 0 0))"
    )
    feature.SetGeometry(bowtie)
    layer.CreateFeature(feature)
    ds.FlushCache()
    ds = None


def make_no_crs_shapefile(path: str) -> None:
    """A Shapefile with deliberately no .prj (no CRS)."""
    driver = ogr.GetDriverByName("ESRI Shapefile")
    if os.path.exists(path):
        driver.DeleteDataSource(path)
    ds = driver.CreateDataSource(path)
    layer = ds.CreateLayer("nocrs", srs=None, geom_type=ogr.wkbPoint)
    layer.CreateField(ogr.FieldDefn("id", ogr.OFTInteger))
    defn = layer.GetLayerDefn()
    feature = ogr.Feature(defn)
    feature.SetField("id", 1)
    feature.SetGeometry(ogr.CreateGeometryFromWkt("POINT (0 0)"))
    layer.CreateFeature(feature)
    ds.FlushCache()
    ds = None


def make_multi_layer_gpkg(path: str) -> None:
    driver = ogr.GetDriverByName("GPKG")
    if os.path.exists(path):
        driver.DeleteDataSource(path)
    ds = driver.CreateDataSource(path)
    srs = osr.SpatialReference()
    srs.ImportFromEPSG(4326)
    srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)

    for name, wkt in (("towns", "POINT (1 1)"), ("roads", "LINESTRING (0 0, 1 1)")):
        layer = ds.CreateLayer(name, srs=srs)
        defn = layer.GetLayerDefn()
        feature = ogr.Feature(defn)
        feature.SetGeometry(ogr.CreateGeometryFromWkt(wkt))
        layer.CreateFeature(feature)
    ds.FlushCache()
    ds = None


def make_single_band_geotiff(
    path: str, *, width=16, height=16, dtype=None, nodata=None, epsg=4326
) -> None:
    dtype = dtype or gdal.GDT_Byte
    driver = gdal.GetDriverByName("GTiff")
    ds = driver.Create(path, width, height, 1, dtype)
    ds.SetGeoTransform((10.0, 1.0, 0.0, 50.0, 0.0, -1.0))
    srs = osr.SpatialReference()
    srs.ImportFromEPSG(epsg)
    ds.SetProjection(srs.ExportToWkt())

    band = ds.GetRasterBand(1)
    if nodata is not None:
        band.SetNoDataValue(nodata)
    import numpy as np

    data = (np.arange(width * height) % 200).reshape(height, width).astype(
        _gdal_dtype_to_numpy(dtype)
    )
    band.WriteArray(data)
    ds.FlushCache()
    ds = None


def make_large_single_band_geotiff(path: str, size: int = 2048) -> None:
    driver = gdal.GetDriverByName("GTiff")
    ds = driver.Create(path, size, size, 1, gdal.GDT_Byte, options=["TILED=YES"])
    ds.SetGeoTransform((0.0, 1.0, 0.0, 0.0, 0.0, -1.0))
    band = ds.GetRasterBand(1)
    band.SetNoDataValue(0)

    import numpy as np

    block_x, block_y = band.GetBlockSize()
    for y in range(0, size, block_y):
        h = min(block_y, size - y)
        row = np.full((h, size), (y // block_y) % 255, dtype=np.uint8)
        band.WriteArray(row, 0, y)
    ds.FlushCache()
    ds = None


def make_worldfile_image(path_without_crs_tif: str) -> None:
    """A .tif + .tfw world file pair, with no embedded CRS at all."""
    driver = gdal.GetDriverByName("GTiff")
    ds = driver.Create(path_without_crs_tif, 8, 8, 1, gdal.GDT_Byte)
    import numpy as np

    ds.GetRasterBand(1).WriteArray(np.ones((8, 8), dtype=np.uint8))
    ds.FlushCache()
    ds = None

    tfw_path = os.path.splitext(path_without_crs_tif)[0] + ".tfw"
    with open(tfw_path, "w", encoding="ascii") as f:
        f.write("1.0\n0.0\n0.0\n-1.0\n100.0\n200.0\n")


def _gdal_dtype_to_numpy(dtype):
    import numpy as np

    return {
        gdal.GDT_Byte: np.uint8,
        gdal.GDT_UInt16: np.uint16,
        gdal.GDT_Int16: np.int16,
        gdal.GDT_UInt32: np.uint32,
        gdal.GDT_Int32: np.int32,
        gdal.GDT_Float32: np.float32,
        gdal.GDT_Float64: np.float64,
    }[dtype]
