from __future__ import annotations

import os

import pytest

# Every test module (and tests/helpers.py) calls
# `pytest.importorskip("osgeo.gdal", ...)` itself at module level, so each
# one skips cleanly and individually if GDAL is missing. We deliberately do
# NOT importorskip here: a conftest.py that raises Skipped at import time
# aborts the entire collection run as an error instead of a clean skip.


@pytest.fixture(scope="session")
def gdal_test_data() -> str:
    """Path to a local clone of the GDAL autotest data repo.

    Set GDAL_TEST_DATA to the `autotest/gdrivers` + `autotest/ogr` data root
    (https://github.com/OSGeo/gdal/tree/master/autotest). Skips with a clear
    message if unset, so CI without that clone still runs everything else.
    """
    path = os.environ.get("GDAL_TEST_DATA")
    if not path:
        pytest.skip(
            "GDAL_TEST_DATA is not set. Point it at a local clone of GDAL's "
            "autotest data (git clone https://github.com/OSGeo/gdal-test-data, "
            "or the autotest/ directory of the main GDAL repo) to run tests "
            "that need real-world sample files."
        )
    if not os.path.isdir(path):
        pytest.skip(f"GDAL_TEST_DATA={path!r} does not exist.")
    return path


def fixture_path(gdal_test_data: str, *parts: str) -> str:
    """Join a path under GDAL_TEST_DATA and skip if the specific file is missing.

    GDAL's autotest data layout varies by release; individual tests use this
    so a missing single sample file skips just that test, not the whole run.
    """
    path = os.path.join(gdal_test_data, *parts)
    if not os.path.exists(path):
        pytest.skip(f"Sample file not found under GDAL_TEST_DATA: {path!r}")
    return path


@pytest.fixture
def tmp_output_dir(tmp_path):
    out = tmp_path / "out"
    out.mkdir()
    return str(out)
