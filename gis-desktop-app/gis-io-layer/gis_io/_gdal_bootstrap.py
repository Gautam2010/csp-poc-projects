"""Internal helper: lazily import osgeo and route GDAL errors through logging.

GDAL is a native-code dependency that is not installable as a plain pip wheel
on every platform (see README.md). Every other module in this package calls
:func:`require_gdal` instead of importing ``osgeo`` directly, so the rest of
the codebase (and anything importing it, e.g. for unit tests of pure-Python
logic) stays importable even on a machine without GDAL installed.
"""
from __future__ import annotations

import logging
import threading

from .errors import GdalNotAvailableError

_log = logging.getLogger("gis_io.gdal")

_lock = threading.Lock()
_gdal_module = None
_ogr_module = None
_osr_module = None
_handler_installed = False


def _gdal_error_handler(err_class, err_num, err_msg):  # pragma: no cover - thin shim
    from osgeo import gdal as _gdal

    level = {
        _gdal.CE_Debug: logging.DEBUG,
        _gdal.CE_Warning: logging.WARNING,
        _gdal.CE_Failure: logging.ERROR,
        _gdal.CE_Fatal: logging.CRITICAL,
    }.get(err_class, logging.ERROR)
    _log.log(level, "GDAL[%s]: %s", err_num, err_msg)


def require_gdal():
    """Import and configure osgeo, returning (gdal, ogr, osr).

    Raises GdalNotAvailableError with a precise, actionable message if the
    bindings are missing. Safe to call repeatedly; configuration happens once.
    """
    global _gdal_module, _ogr_module, _osr_module, _handler_installed

    with _lock:
        if _gdal_module is not None:
            return _gdal_module, _ogr_module, _osr_module

        try:
            from osgeo import gdal, ogr, osr
        except ImportError as exc:  # pragma: no cover - exercised when GDAL missing
            raise GdalNotAvailableError(
                "GDAL Python bindings (osgeo) are not installed or not importable. "
                "Install GDAL for your platform (conda-forge, OSGeo4W, or your OS "
                "package manager) before using gis_io's GDAL-backed functions. "
                "See README.md for instructions."
            ) from exc

        gdal.UseExceptions()
        ogr.UseExceptions()
        osr.UseExceptions()

        if not _handler_installed:
            gdal.PushErrorHandler(_gdal_error_handler)
            _handler_installed = True

        _gdal_module, _ogr_module, _osr_module = gdal, ogr, osr
        return gdal, ogr, osr


def gdal_available() -> bool:
    try:
        require_gdal()
        return True
    except GdalNotAvailableError:
        return False
