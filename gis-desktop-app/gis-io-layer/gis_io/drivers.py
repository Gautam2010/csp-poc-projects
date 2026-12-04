"""Driver capability queries for vector and raster export.

Nothing here hardcodes a list of "supported" drivers: everything is read off
the GDAL build installed at runtime, via driver metadata, so the result
matches whatever GDAL is actually linked in.
"""
from __future__ import annotations

from dataclasses import dataclass, field

from ._gdal_bootstrap import require_gdal

DEFAULT_VECTOR_DRIVER = "GPKG"
DEFAULT_RASTER_DRIVER = "GTiff"


@dataclass(frozen=True)
class DriverInfo:
    short_name: str
    long_name: str
    kind: str  # "vector" | "raster" | "vector+raster"
    can_create: bool
    can_create_copy: bool
    creation_options_xml: str
    extensions: list[str] = field(default_factory=list)

    @property
    def can_write(self) -> bool:
        return self.can_create or self.can_create_copy


def _driver_kind(driver) -> str:
    md = driver.GetMetadata() or {}
    is_vector = md.get("DCAP_VECTOR") == "YES"
    is_raster = md.get("DCAP_RASTER") == "YES"
    if is_vector and is_raster:
        return "vector+raster"
    if is_vector:
        return "vector"
    if is_raster:
        return "raster"
    return "other"


def _driver_info(driver) -> DriverInfo:
    md = driver.GetMetadata() or {}
    extensions = (md.get("DMD_EXTENSIONS") or "").split()
    return DriverInfo(
        short_name=driver.ShortName,
        long_name=driver.LongName,
        kind=_driver_kind(driver),
        can_create=md.get("DCAP_CREATE") == "YES",
        can_create_copy=md.get("DCAP_CREATECOPY") == "YES",
        creation_options_xml=md.get("DMD_CREATIONOPTIONLIST") or "",
        extensions=extensions,
    )


def all_drivers() -> list[DriverInfo]:
    gdal, _ogr, _osr = require_gdal()
    infos = []
    for i in range(gdal.GetDriverCount()):
        infos.append(_driver_info(gdal.GetDriver(i)))
    return infos


def list_readable_drivers(kind: str) -> list[DriverInfo]:
    """Drivers that can at least open datasets of ``kind`` ('vector' | 'raster')."""
    if kind not in ("vector", "raster"):
        raise ValueError("kind must be 'vector' or 'raster'")
    return [d for d in all_drivers() if kind in d.kind]


def list_writable_drivers(kind: str) -> list[DriverInfo]:
    """Drivers with DCAP_CREATE or DCAP_CREATECOPY for ``kind``.

    This is the single source of truth :func:`gis_io.export.export_vector`
    and :func:`gis_io.export.export_raster` check against before writing.
    """
    return [d for d in list_readable_drivers(kind) if d.can_write]


def get_driver_info(short_name: str) -> DriverInfo | None:
    gdal, _ogr, _osr = require_gdal()
    driver = gdal.GetDriverByName(short_name)
    if driver is None:
        return None
    return _driver_info(driver)
