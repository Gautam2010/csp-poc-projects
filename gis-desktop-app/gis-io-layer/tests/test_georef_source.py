"""The bridge command that opens a file to be placed by hand."""
from __future__ import annotations

import pytest

pytest.importorskip("osgeo.gdal", reason="GDAL Python bindings (osgeo) are not installed")

from osgeo import gdal, ogr, osr  # noqa: E402

from gis_io_bridge import cmd_open_georef_source  # noqa: E402


def _write(path, driver, wkts, epsg=None):
    srs = None
    if epsg:
        srs = osr.SpatialReference()
        srs.ImportFromEPSG(epsg)
        srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    ds = ogr.GetDriverByName(driver).CreateDataSource(path)
    layer = ds.CreateLayer("plan", srs=srs)
    for wkt in wkts:
        feature = ogr.Feature(layer.GetLayerDefn())
        feature.SetGeometry(ogr.CreateGeometryFromWkt(wkt))
        feature.SetStyleString("PEN(c:#FF0000)")
        layer.CreateFeature(feature)
    ds = None


def test_dxf_keeps_its_own_coordinates(tmp_path):
    path = str(tmp_path / "plan.dxf")
    _write(path, "DXF", ["LINESTRING (100 200, 150 260)"])
    result = cmd_open_georef_source({"path": path})
    assert result["kind"] == "vector"
    assert result["crs"] is None
    (feature,) = [f for layer in result["layers"] for f in layer["features"]]
    assert [p[:2] for p in feature["geometry"]["coordinates"]] == [[100, 200], [150, 260]]
    assert "#ff0000" in feature["style"].lower()


def test_source_with_crs_comes_back_in_web_mercator(tmp_path):
    path = str(tmp_path / "plan.gpkg")
    _write(path, "GPKG", ["POINT (77 13)"], epsg=4326)
    result = cmd_open_georef_source({"path": path})
    assert result["crs"] == "WGS 84"
    x, y = result["layers"][0]["features"][0]["geometry"]["coordinates"][:2]
    assert x == pytest.approx(8571600.79, abs=0.1)
    assert y == pytest.approx(1459732.27, abs=0.1)


def test_curves_and_surfaces_become_plain_geometry(tmp_path):
    path = str(tmp_path / "plan.gpkg")
    _write(path, "GPKG", [
        "CIRCULARSTRING (0 0, 1 1, 2 0)",
        "TIN Z (((0 0 0, 0 1 0, 1 1 0, 0 0 0)))",
    ])
    features = cmd_open_georef_source({"path": path})["layers"][0]["features"]
    assert [f["geometry"]["type"] for f in features] == ["LineString", "MultiPolygon"]
    assert len(features[0]["geometry"]["coordinates"]) > 3


def test_raster_with_many_bands_becomes_a_picture(tmp_path):
    path = str(tmp_path / "scan.tif")
    gdal.GetDriverByName("GTiff").Create(path, 20, 10, 6, gdal.GDT_Byte).FlushCache()
    result = cmd_open_georef_source({"path": path})
    assert result["kind"] == "raster"
    assert result["png_base64"].startswith("iVBOR")
