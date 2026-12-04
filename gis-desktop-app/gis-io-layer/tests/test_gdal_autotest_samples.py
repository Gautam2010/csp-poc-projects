"""Opportunistic tests against real GDAL autotest sample data.

These only run when GDAL_TEST_DATA points at a local clone of the GDAL
autotest data (see conftest.gdal_test_data); otherwise every test here
skips with a clear reason instead of failing the suite.
"""
from __future__ import annotations

from gis_io import open_dataset, open_raster_layer, open_vector_layer

from .conftest import fixture_path


def test_open_real_shapefile(gdal_test_data):
    path = fixture_path(gdal_test_data, "ogr", "data", "poly.shp")
    opened = open_dataset(path)
    layer = open_vector_layer(opened.gdal_dataset, 0)
    assert layer.feature_count > 0


def test_open_real_geotiff(gdal_test_data):
    path = fixture_path(gdal_test_data, "gdrivers", "data", "gtiff", "byte.tif")
    opened = open_dataset(path)
    raster = open_raster_layer(opened.gdal_dataset)
    assert raster.width > 0 and raster.height > 0
