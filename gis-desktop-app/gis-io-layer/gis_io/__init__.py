"""UI-free GDAL/OGR + PROJ backed I/O layer for a QGIS-like desktop GIS app.

See README.md for setup. All GDAL access is lazy (see ``_gdal_bootstrap``):
importing this package never requires GDAL to be installed; calling its
functions does.
"""
from .crs import Crs, crs_equal, read_crs, spatial_reference_for, spatial_reference_from_epsg
from .detect import LayerInfo, OpenedDataset, SubdatasetInfo, open_dataset
from .drivers import DriverInfo, list_readable_drivers, list_writable_drivers
from .errors import (
    ConversionLossError,
    GdalNotAvailableError,
    GisIoError,
    InvalidGeometryError,
    NoCRSError,
    UnsupportedFormatError,
    WriteNotSupportedError,
)
from .export import ExportOptions, export_raster, export_vector
from .raster import BandInfo, Georeference, PixelType, RasterLayer, open_raster_layer
from .report import ConversionReport, FieldChange
from .vector import FieldDef, FieldType, VectorFeature, VectorLayer, open_vector_layer, repair_geometry

__all__ = [
    "Crs",
    "crs_equal",
    "read_crs",
    "spatial_reference_for",
    "spatial_reference_from_epsg",
    "LayerInfo",
    "OpenedDataset",
    "SubdatasetInfo",
    "open_dataset",
    "DriverInfo",
    "list_readable_drivers",
    "list_writable_drivers",
    "GisIoError",
    "GdalNotAvailableError",
    "UnsupportedFormatError",
    "NoCRSError",
    "WriteNotSupportedError",
    "InvalidGeometryError",
    "ConversionLossError",
    "ExportOptions",
    "export_vector",
    "export_raster",
    "BandInfo",
    "Georeference",
    "PixelType",
    "RasterLayer",
    "open_raster_layer",
    "ConversionReport",
    "FieldChange",
    "FieldDef",
    "FieldType",
    "VectorFeature",
    "VectorLayer",
    "open_vector_layer",
    "repair_geometry",
]
