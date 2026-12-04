from __future__ import annotations

import os

import pytest

pytest.importorskip("osgeo.gdal", reason="GDAL Python bindings (osgeo) are not installed")

from gis_io import (
    Crs,
    ExportOptions,
    open_dataset,
    open_raster_layer,
    open_vector_layer,
    spatial_reference_from_epsg,
)
from gis_io.export import export_raster, export_vector

from . import helpers


def test_vector_round_trip_geojson_to_gpkg(tmp_path):
    src_path = str(tmp_path / "mixed.geojson")
    helpers.make_mixed_vector_geojson(src_path)
    src_opened = open_dataset(src_path)
    src_layer = open_vector_layer(src_opened.gdal_dataset, 0)

    out_path = str(tmp_path / "out.gpkg")
    report = export_vector(src_layer, out_path, "GPKG")

    assert os.path.exists(out_path)
    assert report.is_lossless

    out_opened = open_dataset(out_path)
    out_layer = open_vector_layer(out_opened.gdal_dataset, 0)

    assert out_layer.feature_count == src_layer.feature_count
    assert out_layer.crs is not None and out_layer.crs.epsg == 4326

    src_names = {f.attributes["name"] for f in src_layer.iter_features()}
    out_names = {f.attributes["name"] for f in out_layer.iter_features()}
    assert src_names == out_names


def test_vector_round_trip_preserves_bbox(tmp_path):
    src_path = str(tmp_path / "mixed.geojson")
    helpers.make_mixed_vector_geojson(src_path)
    src_opened = open_dataset(src_path)
    src_layer = open_vector_layer(src_opened.gdal_dataset, 0)

    out_path = str(tmp_path / "out.gpkg")
    export_vector(src_layer, out_path, "GPKG")

    out_opened = open_dataset(out_path)
    ogr_layer_src = src_opened.gdal_dataset.GetLayer(0)
    ogr_layer_out = out_opened.gdal_dataset.GetLayer(0)
    assert ogr_layer_src.GetExtent() == ogr_layer_out.GetExtent()


def test_shapefile_field_name_truncation_reported(tmp_path):
    src_path = str(tmp_path / "mixed.geojson")
    helpers.make_mixed_vector_geojson(src_path)
    src_opened = open_dataset(src_path)
    src_layer = open_vector_layer(src_opened.gdal_dataset, 0)

    # Rename a field in the in-memory layer definition to something >10 chars.
    for f in src_layer.fields:
        if f.name == "count":
            object.__setattr__(f, "name", "a_very_long_field_name")

    out_path = str(tmp_path / "out.shp")
    report = export_vector(src_layer, out_path, "ESRI Shapefile")

    assert any(rc.original_name == "a_very_long_field_name" for rc in report.renamed_fields)
    assert not report.is_lossless


def test_strict_mode_raises_on_loss(tmp_path):
    from gis_io.errors import ConversionLossError

    src_path = str(tmp_path / "mixed.geojson")
    helpers.make_mixed_vector_geojson(src_path)
    src_opened = open_dataset(src_path)
    src_layer = open_vector_layer(src_opened.gdal_dataset, 0)
    for f in src_layer.fields:
        if f.name == "count":
            object.__setattr__(f, "name", "a_very_long_field_name")

    out_path = str(tmp_path / "out.shp")
    try:
        export_vector(src_layer, out_path, "ESRI Shapefile", ExportOptions(strict=True))
        assert False, "expected ConversionLossError"
    except ConversionLossError:
        pass


def test_vector_reprojection_changes_coordinates(tmp_path):
    src_path = str(tmp_path / "mixed.geojson")
    helpers.make_mixed_vector_geojson(src_path)
    src_opened = open_dataset(src_path)
    src_layer = open_vector_layer(src_opened.gdal_dataset, 0)

    target_sr = spatial_reference_from_epsg(3857)
    target_crs = Crs(
        wkt=target_sr.ExportToWkt(),
        authority="EPSG",
        code="3857",
        is_geographic=False,
        axis_order=None,
    )

    out_path = str(tmp_path / "out3857.gpkg")
    report = export_vector(src_layer, out_path, "GPKG", ExportOptions(target_crs=target_crs))

    assert report.crs_change is not None
    out_opened = open_dataset(out_path)
    out_layer = open_vector_layer(out_opened.gdal_dataset, 0)
    assert out_layer.crs.epsg == 3857

    feature = next(f for f in out_layer.iter_features() if f.attributes["count"] == 3)
    from osgeo import ogr

    geom = ogr.CreateGeometryFromWkb(feature.geometry_wkb)
    # (10, 20) in EPSG:4326 is far from (10, 20) in EPSG:3857 (meters vs degrees).
    assert abs(geom.GetX() - 10) > 1000


def test_raster_round_trip_tif_to_png(tmp_path):
    src_path = str(tmp_path / "r.tif")
    helpers.make_single_band_geotiff(src_path, width=16, height=16, nodata=255)
    opened = open_dataset(src_path)
    raster = open_raster_layer(opened.gdal_dataset)

    out_path = str(tmp_path / "out.png")
    report = export_raster(raster, out_path, "PNG")

    assert os.path.exists(out_path)
    out_opened = open_dataset(out_path)
    out_raster = open_raster_layer(out_opened.gdal_dataset)
    assert (out_raster.width, out_raster.height) == (16, 16)
    assert report is not None


def test_raster_round_trip_checksum_matches(tmp_path):
    src_path = str(tmp_path / "r.tif")
    helpers.make_single_band_geotiff(src_path, width=32, height=32)
    opened = open_dataset(src_path)
    raster = open_raster_layer(opened.gdal_dataset)

    out_path = str(tmp_path / "out.tif")
    export_raster(raster, out_path, "GTiff")

    src_band = opened.gdal_dataset.GetRasterBand(1)
    out_opened = open_dataset(out_path)
    out_band = out_opened.gdal_dataset.GetRasterBand(1)

    assert src_band.Checksum() == out_band.Checksum()


def test_raster_export_atomic_write_leaves_no_temp_file(tmp_path):
    src_path = str(tmp_path / "r.tif")
    helpers.make_single_band_geotiff(src_path)
    opened = open_dataset(src_path)
    raster = open_raster_layer(opened.gdal_dataset)

    out_path = str(tmp_path / "out.tif")
    export_raster(raster, out_path, "GTiff")

    leftovers = [p for p in os.listdir(tmp_path) if "gis_io_tmp" in p]
    assert leftovers == []
