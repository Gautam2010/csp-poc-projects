from __future__ import annotations

from gis_io import FieldType, open_dataset, open_vector_layer

from . import helpers


def test_mixed_fields_and_null_vs_empty_string(tmp_path):
    path = str(tmp_path / "mixed.geojson")
    helpers.make_mixed_vector_geojson(path)

    opened = open_dataset(path)
    layer = open_vector_layer(opened.gdal_dataset, 0)

    field_types = {f.name: f.type for f in layer.fields}
    assert field_types["name"] == FieldType.STRING
    assert field_types["count"] == FieldType.INT
    assert field_types["ratio"] == FieldType.REAL

    features = list(layer.iter_features())
    assert len(features) == 5

    by_count = {f.attributes["count"]: f for f in features}

    assert by_count[0].attributes["name"] is None  # NULL, not ""
    assert by_count[0].attributes["ratio"] is None
    assert by_count[-1].attributes["name"] == ""  # empty string, not NULL

    assert by_count[1].attributes["name"] == "empty-geom"
    assert by_count[2].attributes["name"] == "null-geom"


def test_z_geometry_preserved(tmp_path):
    from osgeo import ogr

    path = str(tmp_path / "mixed.geojson")
    helpers.make_mixed_vector_geojson(path)
    opened = open_dataset(path)
    layer = open_vector_layer(opened.gdal_dataset, 0)

    features = {f.attributes["count"]: f for f in layer.iter_features()}
    geom = ogr.CreateGeometryFromWkb(features[3].geometry_wkb)
    assert geom.Is3D()
    assert geom.GetZ() == 5


def test_empty_vs_null_geometry(tmp_path):
    path = str(tmp_path / "mixed.geojson")
    helpers.make_mixed_vector_geojson(path)
    opened = open_dataset(path)
    layer = open_vector_layer(opened.gdal_dataset, 0)

    features = {f.attributes["name"]: f for f in layer.iter_features()}

    empty_feature = features["empty-geom"]
    assert empty_feature.geometry_wkb is not None  # a geometry exists...
    from osgeo import ogr

    assert ogr.CreateGeometryFromWkb(empty_feature.geometry_wkb).IsEmpty()

    null_feature = features["null-geom"]
    assert null_feature.geometry_wkb is None  # ...but this one has none at all


def test_unicode_attribute_round_trips(tmp_path):
    path = str(tmp_path / "mixed.geojson")
    helpers.make_mixed_vector_geojson(path)
    opened = open_dataset(path)
    layer = open_vector_layer(opened.gdal_dataset, 0)

    names = {f.attributes["name"] for f in layer.iter_features()}
    assert "Cafe Müller" in names


def test_geometry_validation_flags_bowtie_polygon(tmp_path):
    path = str(tmp_path / "bowtie.geojson")
    helpers.make_invalid_polygon_geojson(path)
    opened = open_dataset(path)
    layer = open_vector_layer(opened.gdal_dataset, 0)

    features = list(layer.iter_features(validate=True))
    assert len(features) == 1
    assert features[0].validity is not None
    assert features[0].validity.is_valid is False
    assert features[0].validity.reason


def test_no_crs_returns_none_not_a_guess(tmp_path):
    path = str(tmp_path / "pts.shp")
    helpers.make_no_crs_shapefile(path)
    opened = open_dataset(path)
    layer = open_vector_layer(opened.gdal_dataset, 0)

    assert layer.crs is None


def test_epsg_4326_axis_order_is_traditional_lon_lat(tmp_path):
    path = str(tmp_path / "mixed.geojson")
    helpers.make_mixed_vector_geojson(path)
    opened = open_dataset(path)
    layer = open_vector_layer(opened.gdal_dataset, 0)

    assert layer.crs is not None
    assert layer.crs.epsg == 4326

    from osgeo import ogr

    features = {f.attributes["count"]: f for f in layer.iter_features()}
    geom = ogr.CreateGeometryFromWkb(features[3].geometry_wkb)
    # Fixture wrote POINT Z (10 20 5) i.e. X=10 (lon), Y=20 (lat).
    assert geom.GetX() == 10
    assert geom.GetY() == 20
