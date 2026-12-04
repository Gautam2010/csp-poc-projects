# gis-io

UI-free GDAL/OGR + PROJ backed I/O layer for a QGIS-like desktop GIS app.

`gis_io/` contains no UI code and no imports from any UI package — it is
designed to be driven headlessly (scripts, tests, a backend process) and
called *from* a separate UI layer, not the other way around.

## Installing GDAL

GDAL ships native C/C++ libraries, so it is **not** a plain `pip install`
on every platform:

- **Windows**: use [conda-forge](https://conda-forge.org/) —
  `conda install -c conda-forge gdal pyproj` — or install
  [OSGeo4W](https://trac.osgeo.org/osgeo4w/) and point your venv's `PATH` /
  `PYTHONPATH` at its `python/` and `bin/` directories. A plain
  `pip install gdal` only works if you already have a matching prebuilt
  wheel source (e.g. Christoph Gohlke's archive) or MSVC Build Tools to
  compile it from the PyPI sdist.
- **Linux**: `apt install gdal-bin libgdal-dev python3-gdal` (Debian/Ubuntu)
  or your distro's equivalent, then `pip install gdal==$(gdal-config
  --version)` so the Python bindings match the installed native version
  exactly.
- **macOS**: `brew install gdal`, then
  `pip install gdal==$(gdal-config --version)`.

Verify with:

```sh
python -c "from osgeo import gdal; print(gdal.__version__)"
```

**Already have QGIS installed?** Its bundled Python interpreter ships a
complete, working GDAL/OGR/PROJ stack (that's what QGIS itself runs on) —
no separate OSGeo4W/conda install needed. On Windows that's typically:

```powershell
& "C:\Program Files\QGIS <version>\apps\Python3<minor>\python.exe" -m pip install --user pytest
& "C:\Program Files\QGIS <version>\apps\Python3<minor>\python.exe" -m pytest
```

This is exactly how the test suite below was run and verified for this
project (GDAL 3.13.3, via QGIS 3.44.15's bundled Python 3.12).

`pyproj` (pure dependency, listed in `pyproject.toml`) has prebuilt wheels on
PyPI for all major platforms and installs normally with `pip install pyproj`.

Every function in `gis_io` that touches GDAL calls
`gis_io._gdal_bootstrap.require_gdal()` first, which raises a precise
`GdalNotAvailableError` (not an `ImportError` buried somewhere) if GDAL
isn't importable yet — so the package itself, and its pure-Python logic,
stay importable and testable even before GDAL is set up.

## Running the tests

```sh
pip install -e ".[dev]"
pytest
```

Most tests build tiny synthetic datasets on the fly with GDAL/OGR itself
(`tests/helpers.py`) and need nothing beyond a working GDAL install.

A few tests in `tests/test_gdal_autotest_samples.py` additionally want real
sample files from GDAL's own test corpus. Set `GDAL_TEST_DATA` to a local
clone's `autotest/` directory:

```sh
git clone https://github.com/OSGeo/gdal.git
export GDAL_TEST_DATA=$(pwd)/gdal/autotest
pytest
```

Without `GDAL_TEST_DATA` set, those specific tests `pytest.skip()` with a
message explaining why — they do not fail the run.

Current status on this machine (GDAL 3.13.3 via QGIS 3.44.15's bundled
Python): **32 passed, 2 skipped** (the two `GDAL_TEST_DATA` tests, since
that env var isn't set here).

## Generating the support matrix

```sh
python tools/build_support_matrix.py
```

Writes `SUPPORT_MATRIX.md` from the drivers actually registered in your
installed GDAL build (via `DCAP_CREATE` / `DCAP_CREATECOPY` metadata — not a
hand-maintained list). A driver is only marked **tested** if a round-trip
test in `tests/` exercises it; everything else GDAL reports as writable is
listed as "best effort, untested" rather than implicitly endorsed.

## Supported-format policy

- **Detection is always by content**, via `gdal.OpenEx`, never by file
  extension (`gis_io.detect.open_dataset`).
- **Multi-layer / multi-subdataset sources are never silently collapsed.**
  `open_dataset` always returns the full list of layers (GPKG, KML, DXF) or
  subdatasets (NetCDF, HDF5, GRIB, multi-page TIFF); the caller picks.
- **No CRS is ever guessed.** `VectorLayer.crs` / `RasterLayer.crs` is `None`
  when the source genuinely has none; nothing defaults to WGS84.
- **EPSG:4326 always uses traditional (lon, lat) axis order** in this
  package, regardless of GDAL's default authority-compliant (lat, lon)
  behavior since GDAL 3 — see `gis_io.crs.spatial_reference_for`.
- **Export never writes partial output.** Data is built at a temp path next
  to the destination, then moved into place with `os.replace` (plus a
  rename pass for any sidecars GDAL produced), so a crash mid-export cannot
  leave a half-written file at the destination path.
- **Every export returns a `ConversionReport`** describing drops, renames,
  CRS changes, NoData changes, and lossy compression *before* it's too
  late to react. `ExportOptions(strict=True)` turns a lossy report into a
  raised `ConversionLossError` instead, so the write can be aborted.
- **"Supported" means round-trip tested.** `SUPPORT_MATRIX.md` only claims a
  driver works because a test in `tests/` imports *and* (for writable
  drivers) exports through it and checks the result. Anything GDAL reports
  as capable but that has no such test is labeled "best effort, untested" —
  it will probably work, because GDAL says so, but this project has not
  verified it.

## Package layout

```
gis_io/
  detect.py     open_dataset(), layer/subdataset listing
  vector.py     VectorLayer, VectorFeature, field type mapping, geometry validation
  raster.py     RasterLayer, windowed/blocked reads, georeference, overviews
  crs.py        Crs, axis-order-safe SpatialReference construction
  drivers.py    driver capability queries (list_readable_drivers / list_writable_drivers)
  export.py     export_vector() / export_raster(): reproject -> cast -> write -> atomic rename
  report.py     ConversionReport
  errors.py     typed exceptions
tools/
  build_support_matrix.py
tests/
  helpers.py                      synthetic dataset builders (no external data needed)
  conftest.py                     GDAL_TEST_DATA fixture loader
  test_detect.py, test_vector.py, test_raster.py, test_export.py, test_drivers.py
  test_gdal_autotest_samples.py   optional, needs GDAL_TEST_DATA
```

## Known limitations / not yet implemented

- RPC- and GCP-georeferenced rasters are *read* (georeference metadata is
  exposed via `RasterLayer.georeference`) but `export_raster` does not yet
  orthorectify against RPCs — only `gdal.Warp`-based reprojection between
  two already-flat CRSs is wired up.
- Vector export only maps scalar OGR field types explicitly; list-valued
  fields (`OFTIntegerList` etc.) round-trip as Python lists but are written
  back using the same list-aware OGR type only when the target driver
  supports it — no down-casting to e.g. a delimited string is attempted.
- Style (`OGR_STYLE`) and layer rendering metadata (SLD, QML, .lyr) are out
  of scope for this I/O layer; `ConversionReport.lost_styles` exists as a
  hook for a future styling-aware layer but nothing populates it yet beyond
  a Shapefile-has-no-styling note.
