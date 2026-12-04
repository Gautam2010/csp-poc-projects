from __future__ import annotations

import os

import pytest

from gis_io import UnsupportedFormatError, open_dataset

from . import helpers


def test_open_vector_by_content_not_extension(tmp_path):
    # Deliberately give it a .txt extension even though it's really a GPKG
    # (see helpers.make_mixed_vector_geojson); detection must still work.
    path = str(tmp_path / "data.txt")
    helpers.make_mixed_vector_geojson(path)

    opened = open_dataset(path)

    assert opened.kind == "vector"
    assert opened.driver_short_name == "GPKG"
    assert len(opened.layers) == 1


def test_open_raster(tmp_path):
    path = str(tmp_path / "raster.tif")
    helpers.make_single_band_geotiff(path)

    opened = open_dataset(path)

    assert opened.kind == "raster"
    assert opened.driver_short_name == "GTiff"


def test_open_unknown_format_raises(tmp_path):
    path = str(tmp_path / "notgis.bin")
    with open(path, "wb") as f:
        f.write(os.urandom(64))

    with pytest.raises(UnsupportedFormatError):
        open_dataset(path)


def test_multi_layer_gpkg_lists_all_layers(tmp_path):
    path = str(tmp_path / "multi.gpkg")
    helpers.make_multi_layer_gpkg(path)

    opened = open_dataset(path)

    assert opened.kind == "vector"
    names = {layer.name for layer in opened.layers}
    assert names == {"towns", "roads"}


def test_shapefile_sidecars_open_as_one_dataset(tmp_path):
    path = str(tmp_path / "pts.shp")
    helpers.make_no_crs_shapefile(path)

    # Confirm the sidecars actually exist (sanity on the fixture itself).
    assert os.path.exists(str(tmp_path / "pts.dbf"))
    assert os.path.exists(str(tmp_path / "pts.shx"))

    opened = open_dataset(path)
    assert opened.kind == "vector"
    assert opened.layers[0].feature_count == 1
