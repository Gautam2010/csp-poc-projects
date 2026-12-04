"""Conversion reporting: what a read or write operation lost or changed."""
from __future__ import annotations

from dataclasses import dataclass, field

from .errors import ConversionLossError


@dataclass
class FieldChange:
    original_name: str
    written_name: str
    reason: str  # e.g. "truncated to 10 characters (Shapefile DBF limit)"


@dataclass
class ConversionReport:
    """Describes everything a conversion dropped, renamed, or approximated.

    Returned by :func:`gis_io.export.export_vector` /
    :func:`gis_io.export.export_raster` *before* data is committed, so the
    caller can inspect it, prompt the user, or abort. In ``strict`` mode the
    same findings are raised as :class:`gis_io.errors.ConversionLossError`
    instead of being merely reported.
    """

    source_path: str
    target_path: str
    driver: str

    dropped_fields: list[str] = field(default_factory=list)
    renamed_fields: list[FieldChange] = field(default_factory=list)
    crs_change: str | None = None
    nodata_change: str | None = None
    lossy_compression: str | None = None
    lost_styles: list[str] = field(default_factory=list)
    other_notes: list[str] = field(default_factory=list)

    @property
    def is_lossless(self) -> bool:
        return not (
            self.dropped_fields
            or self.renamed_fields
            or self.crs_change
            or self.nodata_change
            or self.lossy_compression
            or self.lost_styles
            or self.other_notes
        )

    def as_messages(self) -> list[str]:
        messages = []
        if self.dropped_fields:
            messages.append(f"dropped fields: {', '.join(self.dropped_fields)}")
        for rc in self.renamed_fields:
            messages.append(f"field '{rc.original_name}' -> '{rc.written_name}' ({rc.reason})")
        if self.crs_change:
            messages.append(f"CRS change: {self.crs_change}")
        if self.nodata_change:
            messages.append(f"NoData change: {self.nodata_change}")
        if self.lossy_compression:
            messages.append(f"lossy compression: {self.lossy_compression}")
        if self.lost_styles:
            messages.append(f"lost styling: {', '.join(self.lost_styles)}")
        messages.extend(self.other_notes)
        return messages

    def raise_if_strict(self, strict: bool) -> None:
        if strict and not self.is_lossless:
            raise ConversionLossError(
                f"Conversion from {self.source_path!r} to {self.target_path!r} "
                f"({self.driver}) would lose data",
                losses=self.as_messages(),
            )
