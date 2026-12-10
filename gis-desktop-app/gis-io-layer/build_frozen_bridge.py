"""Freezes gis_io_bridge.py (+ GDAL/OGR/OSR and their native DLLs) into a
standalone onedir bundle with PyInstaller, so gis-desktop-app can ship
without requiring Python or QGIS/GDAL to be separately installed on the
target machine.

Must be run with a Python interpreter that already has working `osgeo`
bindings (e.g. QGIS's own bundled Python) — PyInstaller freezes whatever
is actually importable in the interpreter that runs it; it can't freeze
GDAL support out of a plain CPython that never had it.

Usage (from a GDAL-capable Python, e.g. QGIS's bundled interpreter):
    "C:\\Program Files\\QGIS 3.44.15\\apps\\Python312\\python.exe" build_frozen_bridge.py

Output: dist/gis_io_bridge/  (gis_io_bridge.exe + all its DLLs/data, onedir)
gisIoBridge.js picks this up automatically when it exists (see PYTHON_CANDIDATES
there) — no further wiring needed once this has been run once and the
output folder is committed/shipped alongside the app.

Why onedir, not onefile: onefile unpacks itself to a temp directory on
every single launch, which is slow and makes this long-lived bridge
process's first `ping` noticeably slower, and it occasionally mishandles
GDAL_DATA/PROJ_LIB path discovery when data files are unpacked to a
rotating temp location rather than a fixed path. onedir is simpler to get
right and starts up instantly.

Why not PyInstaller's automatic dependency resolution for the native
DLLs: GDAL is linked against ~50 third-party native libraries (GEOS,
PROJ, libcurl, HDF5, SQLite/SpatiaLite, Arrow/Parquet, image codecs,
...), most of them NOT referenced anywhere in Python-visible import
tables, so PyInstaller's own binary analysis misses most of them for a
non-standard (QGIS bundled) GDAL build like this one — there's no GDAL
pip wheel wrapping all this for Windows the way there is on Linux/Mac.
This script instead walks the real PE import tables of osgeo's own
.pyd files (via `pefile`, transitively) to find the exact DLL set GDAL
actually needs on THIS machine, and hands them to PyInstaller explicitly.
"""
from __future__ import annotations

import os
import sys

QGIS_ROOT = os.environ.get("QGIS_ROOT", r"C:\Program Files\QGIS 3.44.15")
PYTHON_SITE_PACKAGES = os.path.join(QGIS_ROOT, "apps", "Python312", "Lib", "site-packages")
OSGEO_DIR = os.path.join(PYTHON_SITE_PACKAGES, "osgeo")
GDAL_DATA_DIR = os.path.join(QGIS_ROOT, "apps", "gdal", "share", "gdal")
PROJ_DATA_DIR = os.path.join(QGIS_ROOT, "share", "proj")

# Windows DLLs that are always present on any modern Windows install — never
# worth (and sometimes not legal/possible) to bundle; skipped while walking
# the dependency graph below.
SYSTEM_DLL_SKIPLIST = {
    "kernel32.dll", "user32.dll", "advapi32.dll", "ws2_32.dll", "shell32.dll",
    "ole32.dll", "oleaut32.dll", "gdi32.dll", "msvcrt.dll", "ntdll.dll",
    "crypt32.dll", "secur32.dll", "bcrypt.dll", "rpcrt4.dll", "shlwapi.dll",
    "version.dll", "winmm.dll", "wldap32.dll", "comctl32.dll", "comdlg32.dll",
    "normaliz.dll", "iphlpapi.dll", "psapi.dll", "userenv.dll", "setupapi.dll",
    "mswsock.dll", "dnsapi.dll", "wtsapi32.dll", "imm32.dll", "odbc32.dll",
    "xmllite.dll",
}

DLL_SEARCH_DIRS = [
    os.path.join(QGIS_ROOT, "bin"),
    os.path.join(QGIS_ROOT, "apps", "Python312", "DLLs"),
    os.path.join(QGIS_ROOT, "apps", "Python312"),
    OSGEO_DIR,
]


def resolve_native_dll_closure() -> list[str]:
    """Transitive closure of native DLLs osgeo's .pyd files import, found by
    walking real PE import tables — see module docstring for why this
    (rather than PyInstaller's own binary analysis) is what's reliable here.
    """
    import pefile

    def find_dll(name: str) -> str | None:
        for d in DLL_SEARCH_DIRS:
            p = os.path.join(d, name)
            if os.path.exists(p):
                return p
        return None

    resolved: dict[str, str] = {}
    queue = [os.path.join(OSGEO_DIR, f) for f in os.listdir(OSGEO_DIR) if f.endswith(".pyd")]
    seen_paths = set()

    while queue:
        path = queue.pop()
        if path in seen_paths:
            continue
        seen_paths.add(path)
        try:
            pe = pefile.PE(path, fast_load=True)
            pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"]])
        except Exception as exc:
            print(f"!! failed to parse {path}: {exc}", file=sys.stderr)
            continue
        if not hasattr(pe, "DIRECTORY_ENTRY_IMPORT"):
            continue
        for entry in pe.DIRECTORY_ENTRY_IMPORT:
            dll_name = entry.dll.decode("ascii")
            key = dll_name.lower()
            if key in resolved or key in SYSTEM_DLL_SKIPLIST or key.startswith(("api-ms-win-", "ext-ms-win-")):
                continue
            found = find_dll(dll_name)
            if found:
                resolved[key] = found
                queue.append(found)
            # else: silently not found — matches the "unresolved" set this
            # script's exploratory run confirmed were just odbc32/xmllite.

    return sorted(resolved.values())


def main():
    if sys.prefix != os.path.join(QGIS_ROOT, "apps", "Python312") and not os.path.samefile(
        os.path.dirname(sys.executable), os.path.join(QGIS_ROOT, "apps", "Python312")
    ):
        print(
            "WARNING: this doesn't look like the QGIS-bundled Python "
            f"({QGIS_ROOT}\\apps\\Python312\\python.exe) — GDAL bindings may not "
            "be importable, or the wrong DLLs may get bundled.",
            file=sys.stderr,
        )

    import PyInstaller.__main__

    here = os.path.dirname(os.path.abspath(__file__))
    bridge_script = os.path.join(here, "gis_io_bridge.py")

    dlls = resolve_native_dll_closure()
    print(f"Bundling {len(dlls)} native DLLs ({sum(os.path.getsize(p) for p in dlls) / 1024 / 1024:.1f} MB)")

    args = [
        bridge_script,
        "--name", "gis_io_bridge",
        "--onedir",
        "--noconfirm",
        "--clean",
        "--console",
        "--distpath", os.path.join(here, "dist"),
        "--workpath", os.path.join(here, "build"),
        "--specpath", os.path.join(here, "build"),
        "--paths", PYTHON_SITE_PACKAGES,
        f"--add-data={GDAL_DATA_DIR};gdal-data",
        f"--add-data={PROJ_DATA_DIR};proj-data",
        "--hidden-import=osgeo.gdal",
        "--hidden-import=osgeo.ogr",
        "--hidden-import=osgeo.osr",
        "--hidden-import=osgeo.gdalconst",
        "--hidden-import=osgeo.gdal_array",
        "--hidden-import=osgeo.gnm",
    ]
    for dll in dlls:
        args.append(f"--add-binary={dll};.")

    PyInstaller.__main__.run(args)


if __name__ == "__main__":
    main()
