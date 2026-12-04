from __future__ import annotations

import pytest

pytest.importorskip("osgeo.gdal", reason="GDAL Python bindings (osgeo) are not installed")

from gis_io import WriteNotSupportedError, list_readable_drivers, list_writable_drivers
from gis_io import open_dataset, open_raster_layer, open_vector_layer
from gis_io.export import export_raster, export_vector

from . import helpers


def test_list_writable_drivers_only_includes_create_capable():
    vector_drivers = list_writable_drivers("vector")
    names = {d.short_name for d in vector_drivers}
    assert "GPKG" in names
    assert "ESRI Shapefile" in names
    for d in vector_drivers:
        assert d.can_create or d.can_create_copy


def test_list_readable_drivers_is_superset_of_writable():
    readable = {d.short_name for d in list_readable_drivers("raster")}
    writable = {d.short_name for d in list_writable_drivers("raster")}
    assert writable <= readable


def test_export_vector_to_read_only_driver_raises(tmp_path):
    src_path = str(tmp_path / "mixed.geojson")
    helpers.make_mixed_vector_geojson(src_path)
    opened = open_dataset(src_path)
    layer = open_vector_layer(opened.gdal_dataset, 0)

    with pytest.raises(WriteNotSupportedError):
        export_vector(layer, str(tmp_path / "out.vrt"), "OGR_VRT")


def test_export_raster_to_unknown_driver_raises(tmp_path):
    src_path = str(tmp_path / "r.tif")
    helpers.make_single_band_geotiff(src_path)
    opened = open_dataset(src_path)
    raster = open_raster_layer(opened.gdal_dataset)

    with pytest.raises(WriteNotSupportedError):
        export_raster(raster, str(tmp_path / "out.nope"), "ThisDriverDoesNotExist")
