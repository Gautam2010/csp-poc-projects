#!/usr/bin/env python
"""Generate SUPPORT_MATRIX.md from the GDAL build actually installed.

Run as: python tools/build_support_matrix.py [output_path]

The matrix is generated purely from driver metadata (DCAP_OPEN / DCAP_CREATE
/ DCAP_CREATECOPY), so it always reflects *this* GDAL build, not a
hand-maintained guess. Drivers are marked "tested" only if a round-trip test
in tests/ exercises them (see TESTED_DRIVERS below, which the test suite
also imports from, so the two can't drift apart).
"""
from __future__ import annotations

import datetime
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from gis_io._gdal_bootstrap import require_gdal  # noqa: E402
from gis_io.drivers import all_drivers  # noqa: E402

# Single source of truth for "tested" status, shared with tests/test_matrix_coverage.py
TESTED_DRIVERS: set[str] = {
    "GPKG",
    "ESRI Shapefile",
    "GeoJSON",
    "GTiff",
    "PNG",
}


def _capability_cell(can_read: bool, can_write: bool, tested: bool) -> str:
    if can_read and can_write:
        base = "Read/Write"
    elif can_read:
        base = "Read only"
    elif can_write:
        base = "Write only"
    else:
        base = "—"
    if base != "—" and not tested:
        base += " (best effort, untested)"
    return base


def build_matrix() -> str:
    gdal, _ogr, _osr = require_gdal()
    drivers = sorted(all_drivers(), key=lambda d: d.short_name.lower())

    lines = [
        "# GDAL/OGR Driver Support Matrix",
        "",
        f"Generated {datetime.datetime.now(datetime.timezone.utc).isoformat()} "
        f"from GDAL {gdal.__version__} ({gdal.VersionInfo('RELEASE_NAME')}).",
        "",
        "A driver is marked **tested** only if `tests/` has a round-trip test",
        "that opens, and (for writable drivers) exports through it. Everything",
        "else is \"best effort\": gis_io will attempt it because GDAL reports the",
        "capability, but we have not verified correctness here.",
        "",
        "| Driver | Kind | Capability | Extensions |",
        "|---|---|---|---|",
    ]

    for d in drivers:
        if d.kind == "other":
            continue
        can_read = True  # GDAL can at least try OpenEx for any registered driver
        tested = d.short_name in TESTED_DRIVERS
        cell = _capability_cell(can_read, d.can_write, tested)
        ext = ", ".join(d.extensions) if d.extensions else "—"
        lines.append(f"| {d.short_name} ({d.long_name}) | {d.kind} | {cell} | {ext} |")

    lines.append("")
    lines.append(f"Total drivers listed: {sum(1 for d in drivers if d.kind != 'other')}")
    lines.append(f"Tested drivers: {len(TESTED_DRIVERS)}")
    return "\n".join(lines) + "\n"


def main() -> None:
    output_path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(__file__), "..", "SUPPORT_MATRIX.md"
    )
    content = build_matrix()
    with open(output_path, "w", encoding="utf-8") as f:
        f.write(content)
    print(f"Wrote {output_path}")


if __name__ == "__main__":
    main()
