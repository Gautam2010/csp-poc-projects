"""Content-based dataset discovery and opening.

Detection is always by content (``gdal.OpenEx`` probes driver signatures), not
by file extension. This module also exposes the multi-layer / multi-subdataset
listing required by GPKG, KML, DXF, NetCDF, HDF5, GRIB and multi-page TIFF.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from ._gdal_bootstrap import require_gdal
from .errors import UnsupportedFormatError

DatasetKind = Literal["vector", "raster", "unknown"]


@dataclass(frozen=True)
class SubdatasetInfo:
    """One entry from a GDAL subdataset list (NetCDF, HDF5, GRIB, multi-page TIFF)."""

    name: str  # the GDAL-openable path, e.g. 'NETCDF:"file.nc":temperature'
    description: str


@dataclass(frozen=True)
class LayerInfo:
    """One OGR layer inside a multi-layer vector source (GPKG, KML, DXF, ...)."""

    name: str
    index: int
    geometry_type: str
    feature_count: int


@dataclass
class OpenedDataset:
    """Result of :func:`open_dataset`.

    ``gdal_dataset`` is the raw ``gdal.Dataset`` handle (valid for both vector
    and raster — OGR layers hang off a vector-opened ``gdal.Dataset`` too,
    since GDAL 2.0 unified the vector and raster object models).
    """

    path: str
    kind: DatasetKind
    gdal_dataset: object
    driver_short_name: str
    driver_long_name: str
    subdatasets: list[SubdatasetInfo]
    layers: list[LayerInfo]


def open_dataset(path: str) -> OpenedDataset:
    """Open any file or folder GDAL can read, detected by content.

    Uses ``gdal.OpenEx`` with ``OF_VECTOR | OF_RASTER`` so GDAL's own driver
    probing (magic bytes / directory signatures) decides the format — never
    the file extension. Supports directory datasets (File GDB, Zarr, tiled
    TIFF folders), multi-file sets (Shapefile sidecars), and virtual
    filesystem paths (``/vsizip/``, ``/vsicurl/``, etc.) because those are all
    just strings GDAL's drivers already understand.

    Raises:
        UnsupportedFormatError: if GDAL cannot identify any driver for ``path``.
    """
    gdal, ogr, _osr = require_gdal()

    open_flags = gdal.OF_VECTOR | gdal.OF_RASTER | gdal.OF_READONLY | gdal.OF_VERBOSE_ERROR
    try:
        ds = gdal.OpenEx(path, open_flags)
    except RuntimeError:
        ds = None

    if ds is None:
        raise UnsupportedFormatError(
            f"GDAL could not identify a driver for {path!r}. It is either not a "
            "GIS dataset, corrupted, or needs a driver not built into this GDAL."
        )

    driver = ds.GetDriver()
    layer_count = ds.GetLayerCount()
    raster_band_count = ds.RasterCount

    if layer_count > 0:
        kind: DatasetKind = "vector"
    elif raster_band_count > 0:
        kind = "raster"
    else:
        # Containers that only expose subdatasets (NetCDF/HDF5/GRIB) have
        # neither OGR layers nor raster bands on the outer dataset.
        subdataset_md = ds.GetMetadata("SUBDATASETS")
        kind = "unknown" if not subdataset_md else "raster"

    subdatasets = _list_subdatasets(ds)
    layers = _list_layers(ds) if kind == "vector" else []

    if kind == "unknown" and not subdatasets:
        raise UnsupportedFormatError(
            f"{path!r} was opened by driver {driver.ShortName!r} but exposes "
            "neither vector layers, raster bands, nor subdatasets."
        )

    return OpenedDataset(
        path=path,
        kind=kind,
        gdal_dataset=ds,
        driver_short_name=driver.ShortName,
        driver_long_name=driver.LongName,
        subdatasets=subdatasets,
        layers=layers,
    )


def _list_subdatasets(ds) -> list[SubdatasetInfo]:
    md = ds.GetMetadata("SUBDATASETS") or {}
    entries: dict[str, dict[str, str]] = {}
    for key, value in md.items():
        # Keys look like SUBDATASET_1_NAME / SUBDATASET_1_DESC
        _, index, field = key.split("_", 2)
        entries.setdefault(index, {})[field] = value
    ordered = sorted(entries.items(), key=lambda kv: int(kv[0]))
    return [SubdatasetInfo(name=v.get("NAME", ""), description=v.get("DESC", "")) for _, v in ordered]


def _list_layers(ds) -> list[LayerInfo]:
    gdal, ogr, _osr = require_gdal()
    layers = []
    for i in range(ds.GetLayerCount()):
        layer = ds.GetLayer(i)
        geom_type = ogr.GeometryTypeToName(layer.GetGeomType())
        layers.append(
            LayerInfo(
                name=layer.GetName(),
                index=i,
                geometry_type=geom_type,
                feature_count=layer.GetFeatureCount(),
            )
        )
    return layers
