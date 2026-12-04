from __future__ import annotations

import pytest

pytest.importorskip("osgeo.gdal", reason="GDAL Python bindings (osgeo) are not installed")

from osgeo import gdal  # noqa: E402

from gis_io import PixelType, open_dataset, open_raster_layer  # noqa: E402

from . import helpers  # noqa: E402


def test_basic_raster_metadata(tmp_path):
    path = str(tmp_path / "r.tif")
    helpers.make_single_band_geotiff(path, width=16, height=8, nodata=255)

    opened = open_dataset(path)
    raster = open_raster_layer(opened.gdal_dataset)

    assert (raster.width, raster.height) == (16, 8)
    assert raster.band_count == 1
    assert raster.crs is not None
    assert raster.crs.epsg == 4326
    assert raster.georeference.georeferenced is True
    assert raster.georeference.geotransform == (10.0, 1.0, 0.0, 50.0, 0.0, -1.0)
    assert raster.bands[0].nodata == 255
    assert raster.bands[0].pixel_type == PixelType.BYTE


def test_per_band_dtypes(tmp_path):
    for dtype, expected in [
        (gdal.GDT_Byte, PixelType.BYTE),
        (gdal.GDT_UInt16, PixelType.UINT16),
        (gdal.GDT_Int16, PixelType.INT16),
        (gdal.GDT_UInt32, PixelType.UINT32),
        (gdal.GDT_Int32, PixelType.INT32),
        (gdal.GDT_Float32, PixelType.FLOAT32),
        (gdal.GDT_Float64, PixelType.FLOAT64),
    ]:
        path = str(tmp_path / f"r_{expected.value}.tif")
        helpers.make_single_band_geotiff(path, dtype=dtype)
        opened = open_dataset(path)
        raster = open_raster_layer(opened.gdal_dataset)
        assert raster.bands[0].pixel_type == expected


def test_worldfile_without_embedded_crs(tmp_path):
    path = str(tmp_path / "noembed.tif")
    helpers.make_worldfile_image(path)

    opened = open_dataset(path)
    raster = open_raster_layer(opened.gdal_dataset)

    assert raster.georeference.georeferenced is True
    assert raster.georeference.source == "worldfile"
    assert raster.crs is None  # world file gives geotransform, not CRS


def test_image_with_no_georeference_still_opens(tmp_path):
    from osgeo import gdal as _gdal

    path = str(tmp_path / "plain.tif")
    driver = _gdal.GetDriverByName("GTiff")
    ds = driver.Create(path, 4, 4, 1, _gdal.GDT_Byte)
    import numpy as np

    ds.GetRasterBand(1).WriteArray(np.zeros((4, 4), dtype=np.uint8))
    ds.FlushCache()
    ds = None

    opened = open_dataset(path)
    raster = open_raster_layer(opened.gdal_dataset)

    assert raster.georeference.georeferenced is False
    assert raster.crs is None


def test_read_window_never_loads_more_than_requested(tmp_path):
    path = str(tmp_path / "r.tif")
    helpers.make_single_band_geotiff(path, width=16, height=16)
    opened = open_dataset(path)
    raster = open_raster_layer(opened.gdal_dataset)

    window = raster.read_window(1, x_off=2, y_off=2, x_size=4, y_size=3)
    assert window.shape == (3, 4)


def test_large_raster_iter_blocks_covers_whole_image(tmp_path):
    path = str(tmp_path / "large.tif")
    size = 2048
    helpers.make_large_single_band_geotiff(path, size=size)

    opened = open_dataset(path)
    raster = open_raster_layer(opened.gdal_dataset)

    covered = 0
    for x_off, y_off, x_size, y_size, array in raster.iter_blocks(1):
        assert array.shape == (y_size, x_size)
        covered += x_size * y_size
    assert covered == size * size


def test_build_overviews_on_demand(tmp_path):
    path = str(tmp_path / "r.tif")
    helpers.make_single_band_geotiff(path, width=64, height=64)
    opened = open_dataset(path)
    raster = open_raster_layer(opened.gdal_dataset)

    assert raster.bands[0].overview_count == 0
    raster.build_overviews(levels=[2])

    # Re-read band info to see the freshly built overview.
    refreshed = open_raster_layer(opened.gdal_dataset)
    assert refreshed.bands[0].overview_count >= 1


def test_mixed_dtype_bands_via_vrt(tmp_path):
    """GTiff requires one dtype per dataset; a VRT can still combine bands of
    different source dtypes into one multi-band view, which is the
    "multi-band mixed types" case the spec calls out.
    """
    byte_path = str(tmp_path / "byte.tif")
    float_path = str(tmp_path / "float.tif")
    helpers.make_single_band_geotiff(byte_path, dtype=gdal.GDT_Byte)
    helpers.make_single_band_geotiff(float_path, dtype=gdal.GDT_Float32)

    vrt_path = str(tmp_path / "combo.vrt")
    vrt_ds = gdal.BuildVRT(vrt_path, [byte_path, float_path], separate=True)
    vrt_ds = None

    opened = open_dataset(vrt_path)
    raster = open_raster_layer(opened.gdal_dataset)

    assert raster.band_count == 2
    assert raster.bands[0].pixel_type == PixelType.BYTE
    assert raster.bands[1].pixel_type == PixelType.FLOAT32
