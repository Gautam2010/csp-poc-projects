"""Typed exceptions for the gis_io package.

Every exception the public API raises is defined here so callers (CLI, UI,
tests) can catch specific failure modes instead of parsing message strings.
"""
from __future__ import annotations

from dataclasses import dataclass, field


class GisIoError(Exception):
    """Base class for all gis_io exceptions."""


class GdalNotAvailableError(GisIoError):
    """Raised when a GDAL-backed call is made but osgeo.gdal could not be imported."""


class UnsupportedFormatError(GisIoError):
    """Raised when a path cannot be opened as vector or raster by GDAL/OGR."""


class NoCRSError(GisIoError):
    """Raised (or attached as a warning) when a dataset has no discoverable CRS.

    The I/O layer never guesses a CRS. Callers that require one for an
    operation (e.g. reprojection) should catch this; callers that merely want
    to know should inspect ``VectorLayer.crs`` / ``RasterLayer.crs`` for
    ``None`` instead of relying on this exception.
    """


class WriteNotSupportedError(GisIoError):
    """Raised when exporting to a driver that lacks the needed write capability."""


class InvalidGeometryError(GisIoError):
    """Raised by strict-mode geometry validation."""


@dataclass
class ConversionLossError(GisIoError):
    """Raised in strict mode when a conversion would lose data.

    In non-strict mode the same information is returned as a
    :class:`gis_io.report.ConversionReport` instead of being raised.
    """

    message: str
    losses: list[str] = field(default_factory=list)

    def __str__(self) -> str:  # pragma: no cover - trivial
        if not self.losses:
            return self.message
        return f"{self.message}: " + "; ".join(self.losses)
