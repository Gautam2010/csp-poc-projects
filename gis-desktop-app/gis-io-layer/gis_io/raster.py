"""Uniform raster reading: the RasterLayer interface.

Reads geotransform / world files / GCPs / RPCs, preserves NoData, color
tables, color interpretation, scale/offset, and reads in windows/blocks so a
full raster is never pulled into memory unless the caller explicitly asks for
a window the size of the whole image.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Iterator

from ._gdal_bootstrap import require_gdal
from .crs import Crs, read_crs


class PixelType(str, Enum):
    BYTE = "Byte"
    UINT16 = "UInt16"
    INT16 = "Int16"
    UINT32 = "UInt32"
    INT32 = "Int32"
    FLOAT32 = "Float32"
    FLOAT64 = "Float64"
    OTHER = "Other"


_GDT_NAME_TO_PIXEL_TYPE = {
    "Byte": PixelType.BYTE,
    "UInt16": PixelType.UINT16,
    "Int16": PixelType.INT16,
    "UInt32": PixelType.UINT32,
    "Int32": PixelType.INT32,
    "Float32": PixelType.FLOAT32,
    "Float64": PixelType.FLOAT64,
}


@dataclass(frozen=True)
class GroundControlPoint:
    pixel: float
    line: float
    x: float
    y: float
    z: float


@dataclass(frozen=True)
class BandInfo:
    index: int  # 1-based, matching GDAL
    pixel_type: PixelType
    nodata: float | None
    color_interpretation: str  # "Red", "Green", "Blue", "Alpha", "Gray", "Palette", "Undefined", ...
    has_color_table: bool
    scale: float
    offset: float
    block_size: tuple[int, int]
    overview_count: int


@dataclass
class Georeference:
    """How (if at all) this raster is georeferenced."""

    georeferenced: bool
    geotransform: tuple[float, float, float, float, float, float] | None
    source: str  # "geotransform" | "worldfile" | "gcps" | "rpc" | "none"
    gcps: list[GroundControlPoint] = field(default_factory=list)
    has_rpc: bool = False


@dataclass
class RasterLayer:
    """Uniform view over a raster dataset, read lazily in windows.

    Construct via :func:`open_raster_layer`, not directly.
    """

    width: int
    height: int
    band_count: int
    crs: Crs | None
    georeference: Georeference
    bands: list[BandInfo]
    driver_short_name: str
    _gdal_dataset: object = field(repr=False)

    def read_window(
        self, band_index: int, x_off: int, y_off: int, x_size: int, y_size: int
    ):
        """Read one window of one band as a numpy-compatible array.

        ``band_index`` is 1-based. Never reads more than the requested
        window — safe to call in a tiled loop over an arbitrarily large
        raster.
        """
        band = self._gdal_dataset.GetRasterBand(band_index)
        return band.ReadAsArray(x_off, y_off, x_size, y_size)

    def iter_blocks(self, band_index: int) -> Iterator[tuple[int, int, int, int, Any]]:
        """Yield ``(x_off, y_off, x_size, y_size, array)`` for each natural
        block of ``band_index``, matching the driver's block size so reads
        are I/O-efficient and memory stays bounded by one block at a time.
        """
        band = self._gdal_dataset.GetRasterBand(band_index)
        block_x, block_y = band.GetBlockSize()
        for y_off in range(0, self.height, block_y):
            y_size = min(block_y, self.height - y_off)
            for x_off in range(0, self.width, block_x):
                x_size = min(block_x, self.width - x_off)
                array = band.ReadAsArray(x_off, y_off, x_size, y_size)
                yield x_off, y_off, x_size, y_size, array

    def build_overviews(self, levels: list[int] | None = None, resampling: str = "AVERAGE") -> None:
        """Build (or rebuild) overviews on demand, e.g. before display.

        Mutates the underlying dataset; the caller must have opened it
        read-write (``gdal.OF_UPDATE``) for this to persist to disk, though
        it is also valid to call on a read-only handle to get in-memory
        overviews for the current session (GDAL creates external .ovr as
        needed when the dataset itself is read-only).
        """
        levels = levels or [2, 4, 8, 16]
        self._gdal_dataset.BuildOverviews(resampling, levels)


def open_raster_layer(gdal_dataset) -> RasterLayer:
    """Build a :class:`RasterLayer` for an already-opened raster dataset."""
    gdal, _ogr, _osr = require_gdal()

    width = gdal_dataset.RasterXSize
    height = gdal_dataset.RasterYSize
    band_count = gdal_dataset.RasterCount
    crs = read_crs(gdal_dataset.GetSpatialRef()) if hasattr(gdal_dataset, "GetSpatialRef") else None

    georeference = _read_georeference(gdal_dataset, gdal)
    bands = [_read_band_info(gdal_dataset.GetRasterBand(i), i, gdal) for i in range(1, band_count + 1)]

    return RasterLayer(
        width=width,
        height=height,
        band_count=band_count,
        crs=crs,
        georeference=georeference,
        bands=bands,
        driver_short_name=gdal_dataset.GetDriver().ShortName,
        _gdal_dataset=gdal_dataset,
    )


def _read_georeference(ds, gdal) -> Georeference:
    gt = ds.GetGeoTransform(can_return_null=True)
    gcps = ds.GetGCPs()
    rpc_md = ds.GetMetadata("RPC")

    # A dataset with no explicit geotransform defaults to the identity
    # transform in GDAL; can_return_null=True lets us tell that apart from a
    # real (even if trivial) georeference.
    if gt is not None:
        source = "worldfile" if _opened_via_worldfile(ds) else "geotransform"
        return Georeference(georeferenced=True, geotransform=tuple(gt), source=source)

    if gcps:
        points = [
            GroundControlPoint(pixel=g.GCPPixel, line=g.GCPLine, x=g.GCPX, y=g.GCPY, z=g.GCPZ)
            for g in gcps
        ]
        return Georeference(georeferenced=True, geotransform=None, source="gcps", gcps=points)

    if rpc_md:
        return Georeference(georeferenced=True, geotransform=None, source="rpc", has_rpc=True)

    return Georeference(georeferenced=False, geotransform=None, source="none")


def _opened_via_worldfile(ds) -> bool:
    files = ds.GetFileList() or []
    return any(f.lower().endswith((".tfw", ".jgw", ".pgw", ".wld")) for f in files)


def _read_band_info(band, index: int, gdal) -> BandInfo:
    type_name = gdal.GetDataTypeName(band.DataType)
    nodata = band.GetNoDataValue()  # None when unset
    color_interp = gdal.GetColorInterpretationName(band.GetColorInterpretation())
    scale = band.GetScale()
    offset = band.GetOffset()
    return BandInfo(
        index=index,
        pixel_type=_GDT_NAME_TO_PIXEL_TYPE.get(type_name, PixelType.OTHER),
        nodata=nodata,
        color_interpretation=color_interp,
        has_color_table=band.GetColorTable() is not None,
        scale=1.0 if scale is None else scale,
        offset=0.0 if offset is None else offset,
        block_size=tuple(band.GetBlockSize()),
        overview_count=band.GetOverviewCount(),
    )
