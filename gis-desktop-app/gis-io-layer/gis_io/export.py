"""Export pipeline: reproject -> cast -> write to temp -> atomic rename.

Both ``export_vector`` and ``export_raster`` always return a
:class:`gis_io.report.ConversionReport`. In non-strict mode (the default)
the report is informational and the write proceeds; in strict mode a lossy
report raises :class:`gis_io.errors.ConversionLossError` *before* anything is
written.
"""
from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass

from ._gdal_bootstrap import require_gdal
from .crs import Crs, spatial_reference_for
from .drivers import get_driver_info, list_writable_drivers
from .errors import WriteNotSupportedError
from .raster import RasterLayer
from .report import ConversionReport, FieldChange
from .vector import FieldType, VectorLayer

SHAPEFILE_FIELD_NAME_LIMIT = 10


@dataclass
class ExportOptions:
    target_crs: Crs | None = None  # None = keep source CRS
    creation_options: dict[str, str] | None = None
    strict: bool = False
    overwrite: bool = True


def _check_writable(kind: str, driver: str) -> None:
    writable_names = {d.short_name for d in list_writable_drivers(kind)}
    if driver not in writable_names:
        info = get_driver_info(driver)
        reason = "driver not found" if info is None else "no DCAP_CREATE / DCAP_CREATECOPY for this kind"
        raise WriteNotSupportedError(
            f"Driver {driver!r} cannot write {kind} data ({reason}). "
            f"Call list_writable_drivers({kind!r}) for options."
        )


def _make_scratch_dir(final_path: str) -> str:
    """A temp directory next to ``final_path`` (same filesystem, for atomic
    rename) that we build the real output filename inside.

    Building under the *real* final filename — just in a throwaway directory
    — instead of appending a suffix to the filename itself sidesteps every
    driver's own extension-sniffing (Shapefile/GPKG require a recognized
    extension to create a single-file datasource; GeoTIFF names its sidecar
    `X.tif.aux.xml` off of exactly `X.tif`). Moving each produced file up by
    matching basename afterwards needs no suffix arithmetic at all.
    """
    final_dir = os.path.dirname(os.path.abspath(final_path)) or "."
    os.makedirs(final_dir, exist_ok=True)
    return tempfile.mkdtemp(prefix=".gis_io_tmp_", dir=final_dir)


def export_vector(
    layer: VectorLayer,
    path: str,
    driver: str,
    options: ExportOptions | None = None,
) -> ConversionReport:
    """Export ``layer`` to ``path`` using OGR driver ``driver``.

    Returns a :class:`ConversionReport` describing dropped/renamed fields,
    CRS changes, and lost styling. Writes atomically: data is built at a
    temp path in the same directory, then ``os.replace``'d into place, so a
    crash mid-write never leaves a half-written file at ``path``.
    """
    options = options or ExportOptions()
    gdal, ogr, osr = require_gdal()

    _check_writable("vector", driver)
    driver_info = get_driver_info(driver)
    ogr_driver = ogr.GetDriverByName(driver)

    report = ConversionReport(source_path=layer.name, target_path=path, driver=driver)

    target_crs = options.target_crs or layer.crs
    if layer.crs is not None and options.target_crs is not None:
        if layer.crs.wkt != options.target_crs.wkt:
            report.crs_change = f"reprojected from {layer.crs} to {options.target_crs}"
    elif layer.crs is None and options.target_crs is not None:
        report.crs_change = f"source had no CRS; assigned {options.target_crs} (no actual reprojection)"

    field_plan = _plan_fields(layer.fields, driver, report)

    scratch_dir = _make_scratch_dir(path)
    tmp_path = os.path.join(scratch_dir, os.path.basename(path))

    out_ds = ogr_driver.CreateDataSource(tmp_path, options=_options_list(options.creation_options))
    if out_ds is None:
        raise WriteNotSupportedError(f"Driver {driver!r} refused to create {tmp_path!r}")

    out_sr = spatial_reference_for(target_crs) if target_crs is not None else None
    geom_type = _ogr_geom_type(layer.geometry_type, ogr)
    out_layer = out_ds.CreateLayer(layer.name, srs=out_sr, geom_type=geom_type)

    for new_name, field_def in field_plan:
        out_layer.CreateField(_make_field_defn(new_name, field_def, ogr))

    transform = None
    if layer.crs is not None and target_crs is not None and layer.crs.wkt != target_crs.wkt:
        src_sr = spatial_reference_for(layer.crs)
        transform = osr.CoordinateTransformation(src_sr, out_sr)

    out_defn = out_layer.GetLayerDefn()
    for feature in layer.iter_features():
        out_feature = ogr.Feature(out_defn)
        if feature.geometry_wkb is not None:
            geom = ogr.CreateGeometryFromWkb(feature.geometry_wkb)
            if transform is not None and not geom.IsEmpty():
                # An empty geometry has no coordinates to transform; OGR
                # raises "General Error" if asked to anyway.
                geom.Transform(transform)
            out_feature.SetGeometry(geom)
        for new_name, field_def in field_plan:
            value = feature.attributes.get(field_def.name)
            if value is None:
                out_feature.SetFieldNull(new_name)
            else:
                out_feature.SetField(new_name, value)
        out_layer.CreateFeature(out_feature)

    out_ds.FlushCache()
    out_ds = None  # close -> finalize sidecars on disk

    if driver_info and driver_info.short_name == "ESRI Shapefile":
        report.other_notes.append("Shapefile format has no native styling; symbology is not preserved.")

    report.raise_if_strict(options.strict)

    _finalize_move(scratch_dir, path, overwrite=options.overwrite)
    return report


def export_raster(
    layer: RasterLayer,
    path: str,
    driver: str,
    options: ExportOptions | None = None,
) -> ConversionReport:
    """Export ``layer`` to ``path`` using GDAL driver ``driver``.

    Uses CreateCopy when available (simplest, preserves metadata best);
    falls back to Create + band-by-band copy for drivers that only support
    DCAP_CREATE. Always goes through a temp path + atomic rename.
    """
    options = options or ExportOptions()
    gdal, _ogr, _osr = require_gdal()

    _check_writable("raster", driver)
    driver_info = get_driver_info(driver)
    gdal_driver = gdal.GetDriverByName(driver)

    report = ConversionReport(source_path="<raster>", target_path=path, driver=driver)

    if options.target_crs is not None and layer.crs is not None and layer.crs.wkt != options.target_crs.wkt:
        report.crs_change = f"reprojected from {layer.crs} to {options.target_crs}"

    for band in layer.bands:
        if band.nodata is not None and driver == "JPEG":
            report.nodata_change = "JPEG has no NoData support; NoData values become opaque pixels"
    if driver in ("JPEG", "WEBP"):
        report.lossy_compression = f"{driver} uses lossy compression; pixel values will change slightly"

    scratch_dir = _make_scratch_dir(path)
    tmp_path = os.path.join(scratch_dir, os.path.basename(path))

    report.raise_if_strict(options.strict)

    creation_options = _options_list(options.creation_options)

    needs_reprojection = (
        options.target_crs is not None
        and layer.crs is not None
        and layer.crs.wkt != options.target_crs.wkt
    )

    if needs_reprojection:
        warp_options = gdal.WarpOptions(
            dstSRS=options.target_crs.wkt,
            format=driver,
            creationOptions=creation_options,
        )
        out_ds = gdal.Warp(tmp_path, layer._gdal_dataset, options=warp_options)
        if out_ds is None:
            raise WriteNotSupportedError(f"gdal.Warp failed writing {tmp_path!r} with driver {driver!r}")
        out_ds = None
    elif driver_info and driver_info.can_create_copy:
        out_ds = gdal_driver.CreateCopy(tmp_path, layer._gdal_dataset, options=creation_options)
        if out_ds is None:
            raise WriteNotSupportedError(f"Driver {driver!r} refused CreateCopy to {tmp_path!r}")
        out_ds = None
    else:
        _create_and_copy_bands(layer, gdal_driver, tmp_path, creation_options, gdal)

    _finalize_move(scratch_dir, path, overwrite=options.overwrite)
    return report


def _create_and_copy_bands(layer: RasterLayer, gdal_driver, tmp_path, creation_options, gdal):
    gdal_type = getattr(gdal, f"GDT_{layer.bands[0].pixel_type.value}") if layer.bands else gdal.GDT_Byte
    out_ds = gdal_driver.Create(tmp_path, layer.width, layer.height, layer.band_count, gdal_type, creation_options)
    if out_ds is None:
        raise WriteNotSupportedError(f"Driver create failed for {tmp_path!r}")

    src_ds = layer._gdal_dataset
    gt = src_ds.GetGeoTransform(can_return_null=True)
    if gt is not None:
        out_ds.SetGeoTransform(gt)
    if src_ds.GetProjection():
        out_ds.SetProjection(src_ds.GetProjection())

    block = 1024
    for band_info in layer.bands:
        src_band = src_ds.GetRasterBand(band_info.index)
        dst_band = out_ds.GetRasterBand(band_info.index)
        if band_info.nodata is not None:
            dst_band.SetNoDataValue(band_info.nodata)
        dst_band.SetColorInterpretation(src_band.GetColorInterpretation())
        for y_off in range(0, layer.height, block):
            y_size = min(block, layer.height - y_off)
            for x_off in range(0, layer.width, block):
                x_size = min(block, layer.width - x_off)
                data = src_band.ReadAsArray(x_off, y_off, x_size, y_size)
                dst_band.WriteArray(data, x_off, y_off)
    out_ds.FlushCache()


def _finalize_move(scratch_dir: str, final_path: str, *, overwrite: bool) -> None:
    """Move every file GDAL produced in ``scratch_dir`` up to sit next to
    ``final_path``, each keeping its own basename (main file + any sidecars
    GDAL named after it, e.g. ``out.shp`` + ``out.dbf`` + ``out.shx``, or
    ``out.tif`` + ``out.tif.aux.xml``). ``os.replace`` is atomic per file on
    the same filesystem, so each individual file transitions atomically; the
    whole multi-file move is "mostly atomic" (GDAL readers that check for a
    required sidecar before the others land may transiently fail), which is
    the best available guarantee for formats that are inherently multi-file.
    """
    final_dir = os.path.dirname(os.path.abspath(final_path)) or "."
    os.makedirs(final_dir, exist_ok=True)

    produced_names = os.listdir(scratch_dir)
    if not produced_names:
        raise WriteNotSupportedError(f"No output files were produced for {final_path!r}")

    for produced_name in produced_names:
        source = os.path.join(scratch_dir, produced_name)
        target = os.path.join(final_dir, produced_name)
        if not overwrite and os.path.exists(target):
            raise FileExistsError(f"{target!r} already exists and overwrite=False")
        os.replace(source, target)

    os.rmdir(scratch_dir)


def _options_list(options: dict[str, str] | None) -> list[str]:
    if not options:
        return []
    return [f"{k}={v}" for k, v in options.items()]


_GEOM_NAME_TO_WKB_CACHE: dict[str, int] = {}


def _ogr_geom_type(name: str, ogr):
    """Map an OGR geometry-type display name (as returned by
    ``GeometryTypeToName``, e.g. "Point", "3D Multi Polygon") back to its
    ``ogr.wkb*`` constant, by building the reverse of that function once.
    """
    if not _GEOM_NAME_TO_WKB_CACHE:
        for attr in dir(ogr):
            if not attr.startswith("wkb"):
                continue
            value = getattr(ogr, attr)
            if not isinstance(value, int):
                continue
            try:
                display_name = ogr.GeometryTypeToName(value)
            except Exception:  # pragma: no cover - defensive against odd constants
                continue
            _GEOM_NAME_TO_WKB_CACHE.setdefault(display_name, value)
    return _GEOM_NAME_TO_WKB_CACHE.get(name, ogr.wkbUnknown)


def _plan_fields(fields, driver: str, report: ConversionReport):
    """Decide the field name each source field gets written under, logging drops/renames."""
    plan = []
    seen_names: set[str] = set()
    name_limit = SHAPEFILE_FIELD_NAME_LIMIT if driver == "ESRI Shapefile" else None

    for f in fields:
        if f.type == FieldType.BINARY and driver == "ESRI Shapefile":
            report.dropped_fields.append(f.name)
            continue

        new_name = f.name
        if name_limit and len(new_name) > name_limit:
            truncated = new_name[:name_limit]
            suffix = 1
            while truncated in seen_names:
                truncated = f"{new_name[: name_limit - 2]}_{suffix}"
                suffix += 1
            report.renamed_fields.append(
                FieldChange(
                    original_name=f.name,
                    written_name=truncated,
                    reason=f"truncated to {name_limit} characters (Shapefile DBF limit)",
                )
            )
            new_name = truncated

        seen_names.add(new_name)
        plan.append((new_name, f))
    return plan


def _make_field_defn(name: str, field_def, ogr):
    type_map = {
        FieldType.INT: ogr.OFTInteger,
        FieldType.INT64: ogr.OFTInteger64,
        FieldType.REAL: ogr.OFTReal,
        FieldType.STRING: ogr.OFTString,
        FieldType.DATE: ogr.OFTDate,
        FieldType.DATETIME: ogr.OFTDateTime,
        FieldType.BINARY: ogr.OFTBinary,
        FieldType.UNKNOWN: ogr.OFTString,
    }
    defn = ogr.FieldDefn(name, type_map[field_def.type])
    if field_def.width:
        defn.SetWidth(field_def.width)
    if field_def.precision:
        defn.SetPrecision(field_def.precision)
    return defn
