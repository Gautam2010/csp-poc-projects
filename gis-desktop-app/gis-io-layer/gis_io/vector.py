"""Uniform vector reading: the VectorLayer interface.

Field types, geometry (incl. Z/M, Multi-, empty, NULL), CRS, encoding, and
geometry validation are all handled here, independent of any particular
driver.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from enum import Enum
from typing import Any, Iterator

from ._gdal_bootstrap import require_gdal
from .crs import Crs, read_crs
from .errors import InvalidGeometryError


class FieldType(str, Enum):
    INT = "int"
    INT64 = "int64"
    REAL = "real"
    STRING = "string"
    DATE = "date"
    DATETIME = "datetime"
    BINARY = "binary"
    UNKNOWN = "unknown"


_OGR_TO_FIELD_TYPE: dict[int, FieldType] = {}  # populated lazily (needs ogr constants)


def _build_type_map(ogr) -> dict[int, FieldType]:
    return {
        ogr.OFTInteger: FieldType.INT,
        ogr.OFTInteger64: FieldType.INT64,
        ogr.OFTReal: FieldType.REAL,
        ogr.OFTString: FieldType.STRING,
        ogr.OFTDate: FieldType.DATE,
        ogr.OFTDateTime: FieldType.DATETIME,
        ogr.OFTBinary: FieldType.BINARY,
        # Widened/variant types collapse onto their scalar counterpart; the
        # list-ness is not modeled by FieldType (see FieldDef.is_list).
        ogr.OFTIntegerList: FieldType.INT,
        ogr.OFTInteger64List: FieldType.INT64,
        ogr.OFTRealList: FieldType.REAL,
        ogr.OFTStringList: FieldType.STRING,
    }


@dataclass(frozen=True)
class FieldDef:
    name: str
    type: FieldType
    is_list: bool
    width: int
    precision: int


@dataclass(frozen=True)
class GeometryValidity:
    is_valid: bool
    reason: str | None  # OGR's explanation when is_valid is False
    is_empty: bool


@dataclass
class VectorFeature:
    fid: int
    geometry_wkb: bytes | None  # None means NULL geometry, distinct from empty
    geometry_type: str
    attributes: dict[str, Any]  # NULL fields are present with value None
    validity: GeometryValidity | None  # None if validation was not requested
    style: str | None = None  # OGR style string (CAD colours, ...), if the source has one


@dataclass
class VectorLayer:
    """Uniform view over one OGR layer, read lazily.

    Construct via :func:`open_vector_layer`, not directly.
    """

    name: str
    fields: list[FieldDef]
    geometry_type: str
    crs: Crs | None
    feature_count: int
    encoding: str
    _ogr_layer: object = field(repr=False)

    def iter_features(self, *, validate: bool = False) -> Iterator[VectorFeature]:
        """Stream features one at a time (never materializes the whole layer)."""
        _gdal, ogr, _osr = require_gdal()
        self._ogr_layer.ResetReading()
        ogr_feature = self._ogr_layer.GetNextFeature()
        while ogr_feature is not None:
            yield _convert_feature(ogr_feature, validate=validate)
            ogr_feature = self._ogr_layer.GetNextFeature()

    def __iter__(self) -> Iterator[VectorFeature]:
        return self.iter_features()

    def __len__(self) -> int:
        return self.feature_count


def open_vector_layer(gdal_dataset, layer_index_or_name: int | str = 0) -> VectorLayer:
    """Build a :class:`VectorLayer` for one layer of an already-opened dataset.

    Use :func:`gis_io.detect.open_dataset` first, then pick a layer from
    ``OpenedDataset.layers`` by index/name (multi-layer sources are never
    collapsed to "the first layer" implicitly by this package).
    """
    gdal, ogr, _osr = require_gdal()
    global _OGR_TO_FIELD_TYPE
    if not _OGR_TO_FIELD_TYPE:
        _OGR_TO_FIELD_TYPE = _build_type_map(ogr)

    if isinstance(layer_index_or_name, int):
        ogr_layer = gdal_dataset.GetLayer(layer_index_or_name)
    else:
        ogr_layer = gdal_dataset.GetLayerByName(layer_index_or_name)
    if ogr_layer is None:
        raise ValueError(f"No such layer: {layer_index_or_name!r}")

    layer_defn = ogr_layer.GetLayerDefn()
    fields = []
    for i in range(layer_defn.GetFieldCount()):
        fd = layer_defn.GetFieldDefn(i)
        is_list = fd.GetType() in (
            ogr.OFTIntegerList,
            ogr.OFTInteger64List,
            ogr.OFTRealList,
            ogr.OFTStringList,
        )
        fields.append(
            FieldDef(
                name=fd.GetNameRef(),
                type=_OGR_TO_FIELD_TYPE.get(fd.GetType(), FieldType.UNKNOWN),
                is_list=is_list,
                width=fd.GetWidth(),
                precision=fd.GetPrecision(),
            )
        )

    encoding = _layer_encoding(ogr_layer)
    crs = read_crs(ogr_layer.GetSpatialRef())
    geometry_type = ogr.GeometryTypeToName(layer_defn.GetGeomType())

    return VectorLayer(
        name=ogr_layer.GetName(),
        fields=fields,
        geometry_type=geometry_type,
        crs=crs,
        feature_count=ogr_layer.GetFeatureCount(),
        encoding=encoding,
        _ogr_layer=ogr_layer,
    )


def _layer_encoding(ogr_layer) -> str:
    """Resolve the layer's text encoding (honors .cpg / DBF code pages).

    OGR's Shapefile driver already applies the .cpg / LDID code page and
    recodes attribute strings to UTF-8 by default (SHAPE_ENCODING), so by the
    time we read a string field it is UTF-8 — we surface that encoding name
    for display/reporting without re-decoding anything ourselves.
    """
    encoding = ogr_layer.GetMetadataItem("ENCODING")
    return encoding or "UTF-8"


def _convert_feature(ogr_feature, *, validate: bool) -> VectorFeature:
    _gdal, ogr, _osr = require_gdal()

    geom = ogr_feature.GetGeometryRef()
    geometry_wkb = None
    geometry_type = "None"
    validity = None

    if geom is not None:
        geometry_type = geom.GetGeometryName()
        geometry_wkb = geom.ExportToWkb(ogr.wkbNDR)  # preserves Z/M dimensions
        if validate:
            validity = _validate_geometry(geom)

    attributes: dict[str, Any] = {}
    defn = ogr_feature.GetDefnRef()
    for i in range(defn.GetFieldCount()):
        field_defn = defn.GetFieldDefn(i)
        name = field_defn.GetNameRef()
        if not ogr_feature.IsFieldSet(i):
            attributes[name] = None  # unset: treated the same as NULL for our purposes
        elif ogr_feature.IsFieldNull(i):
            attributes[name] = None  # NULL stays None, never "" — see module docstring
        else:
            attributes[name] = _read_field_value(ogr_feature, i, field_defn.GetType(), ogr)

    return VectorFeature(
        fid=ogr_feature.GetFID(),
        geometry_wkb=geometry_wkb,
        geometry_type=geometry_type,
        attributes=attributes,
        validity=validity,
        style=ogr_feature.GetStyleString(),
    )


def _read_field_value(ogr_feature, index: int, ogr_type: int, ogr) -> Any:
    if ogr_type == ogr.OFTInteger:
        return ogr_feature.GetFieldAsInteger(index)
    if ogr_type == ogr.OFTInteger64:
        return ogr_feature.GetFieldAsInteger64(index)
    if ogr_type == ogr.OFTReal:
        return ogr_feature.GetFieldAsDouble(index)
    if ogr_type == ogr.OFTString:
        return ogr_feature.GetFieldAsString(index)
    if ogr_type == ogr.OFTBinary:
        return bytes(ogr_feature.GetFieldAsBinary(index))
    if ogr_type == ogr.OFTDate:
        y, m, d, *_ = ogr_feature.GetFieldAsDateTime(index)
        return date(y, m, d)
    if ogr_type == ogr.OFTDateTime:
        y, m, d, hh, mm, ss, _tz = ogr_feature.GetFieldAsDateTime(index)
        return datetime(y, m, d, hh, mm, int(ss))
    if ogr_type in (ogr.OFTIntegerList, ogr.OFTInteger64List, ogr.OFTRealList, ogr.OFTStringList):
        return list(ogr_feature.GetField(index))
    return ogr_feature.GetFieldAsString(index)


def _validate_geometry(geom) -> GeometryValidity:
    is_empty = bool(geom.IsEmpty())
    if is_empty:
        return GeometryValidity(is_valid=True, reason=None, is_empty=True)

    is_valid = bool(geom.IsValid())
    reason = None
    if not is_valid:
        # Not every GDAL/OGR Python build exposes IsValidReason() (it needs a
        # GEOS build new enough to report it); fall back to a generic message
        # when it's missing rather than raising AttributeError on a nice-to-have.
        get_reason = getattr(geom, "IsValidReason", None)
        reason = (get_reason() if get_reason else None) or "geometry failed OGC validity check"
    return GeometryValidity(is_valid=is_valid, reason=reason, is_empty=False)


def repair_geometry(geometry_wkb: bytes) -> bytes | None:
    """Attempt to fix an invalid geometry (``MakeValid``), returning new WKB.

    Returns ``None`` if the geometry could not be repaired. Requires a GDAL
    built with GEOS (true for virtually every distributed build).
    """
    _gdal, ogr, _osr = require_gdal()
    geom = ogr.CreateGeometryFromWkb(geometry_wkb)
    if geom is None:
        raise InvalidGeometryError("Could not parse geometry WKB for repair")
    fixed = geom.MakeValid()
    if fixed is None or fixed.IsEmpty():
        return None
    return fixed.ExportToWkb(ogr.wkbNDR)
