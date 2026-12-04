"""CRS handling: reading, comparing, and axis-order enforcement.

The I/O layer never guesses a CRS. ``read_crs`` returns ``None`` when a
dataset genuinely has none (bare .shp with no .prj, raster with no SRS, etc.)
instead of defaulting to WGS84 or anything else.
"""
from __future__ import annotations

from dataclasses import dataclass

from ._gdal_bootstrap import require_gdal


@dataclass(frozen=True)
class Crs:
    """A coordinate reference system, carried as WKT (the only lossless form).

    ``authority`` / ``code`` are populated when GDAL can map the CRS to an
    EPSG (or other authority) entry, e.g. ("EPSG", "4326"); otherwise both are
    None, which is normal for custom/local CRSs.
    """

    wkt: str
    authority: str | None
    code: str | None
    is_geographic: bool
    axis_order: tuple[str, str] | None  # e.g. ("Longitude", "Latitude")

    @property
    def epsg(self) -> int | None:
        if self.authority == "EPSG" and self.code is not None:
            return int(self.code)
        return None

    def __str__(self) -> str:  # pragma: no cover - cosmetic
        return f"{self.authority}:{self.code}" if self.authority else "<custom CRS>"


def read_crs(spatial_ref) -> Crs | None:
    """Build a :class:`Crs` from an ``osr.SpatialReference``, or ``None``.

    ``spatial_ref`` may be ``None`` (dataset has no CRS) or a GDAL
    SpatialReference with no content (``IsEmpty()``/no root node) — both mean
    "no CRS", surfaced as ``None`` rather than guessed.
    """
    _gdal, _ogr, osr = require_gdal()

    if spatial_ref is None:
        return None
    if spatial_ref.Validate() != 0 and spatial_ref.ExportToWkt() == "":
        return None

    wkt = spatial_ref.ExportToWkt()
    if not wkt:
        return None

    authority = spatial_ref.GetAuthorityName(None)
    code = spatial_ref.GetAuthorityCode(None)
    is_geographic = bool(spatial_ref.IsGeographic())

    axis_order = None
    if spatial_ref.GetAxesCount() >= 2:
        axis_order = (
            spatial_ref.GetAxisName(None, 0) or "",
            spatial_ref.GetAxisName(None, 1) or "",
        )

    return Crs(
        wkt=wkt,
        authority=authority,
        code=code,
        is_geographic=is_geographic,
        axis_order=axis_order,
    )


def spatial_reference_for(crs: Crs):
    """Build an ``osr.SpatialReference`` from a :class:`Crs`, forcing
    traditional GIS (lon/lat, x/y) axis order.

    GDAL >= 3 defaults new SpatialReferences to authority-compliant axis order
    (lat/lon for EPSG:4326), which silently transposes coordinates for every
    caller that assumes lon/lat. We opt back into the traditional order
    explicitly and exclusively through this constructor.
    """
    _gdal, _ogr, osr = require_gdal()

    sr = osr.SpatialReference()
    sr.ImportFromWkt(crs.wkt)
    sr.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return sr


def spatial_reference_from_epsg(epsg: int):
    """Build a traditional-axis-order ``osr.SpatialReference`` from an EPSG code."""
    _gdal, _ogr, osr = require_gdal()

    sr = osr.SpatialReference()
    sr.ImportFromEPSG(epsg)
    sr.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return sr


def crs_equal(a: Crs | None, b: Crs | None) -> bool:
    """Compare two CRSs by authority code first, falling back to OGC equality."""
    if a is None or b is None:
        return a is b
    if a.authority and a.code and a.authority == b.authority and a.code == b.code:
        return True

    _gdal, _ogr, osr = require_gdal()
    sr_a, sr_b = osr.SpatialReference(), osr.SpatialReference()
    sr_a.ImportFromWkt(a.wkt)
    sr_b.ImportFromWkt(b.wkt)
    return bool(sr_a.IsSame(sr_b))
