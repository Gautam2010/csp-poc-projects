"""Generates sample-data/* — real, valid files in the formats a GIS app
import/export dialog is typically tested against. Run once with a Python
that has GDAL (e.g. QGIS's bundled interpreter); the output files are
checked in, this script is not needed at app runtime.
"""
from __future__ import annotations

import os

from osgeo import gdal, ogr, osr

HERE = os.path.dirname(os.path.abspath(__file__))


def _wgs84():
    srs = osr.SpatialReference()
    srs.ImportFromEPSG(4326)
    srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return srs


def make_points_geojson(path):
    driver = ogr.GetDriverByName("GeoJSON")
    if os.path.exists(path):
        driver.DeleteDataSource(path)
    ds = driver.CreateDataSource(path)
    layer = ds.CreateLayer("points", srs=_wgs84(), geom_type=ogr.wkbPoint)
    layer.CreateField(ogr.FieldDefn("name", ogr.OFTString))
    layer.CreateField(ogr.FieldDefn("population", ogr.OFTInteger))
    defn = layer.GetLayerDefn()

    cities = [
        ("Bangalore", 77.5946, 12.9716, 8443675),
        ("Mumbai", 72.8777, 19.0760, 12442373),
        ("Delhi", 77.1025, 28.7041, 16787941),
    ]
    for name, lon, lat, pop in cities:
        f = ogr.Feature(defn)
        f.SetField("name", name)
        f.SetField("population", pop)
        f.SetGeometry(ogr.CreateGeometryFromWkt(f"POINT ({lon} {lat})"))
        layer.CreateFeature(f)
    ds.FlushCache()


def make_roads_shapefile(path):
    driver = ogr.GetDriverByName("ESRI Shapefile")
    if os.path.exists(path):
        driver.DeleteDataSource(path)
    ds = driver.CreateDataSource(path)
    layer = ds.CreateLayer("roads", srs=_wgs84(), geom_type=ogr.wkbLineString)
    layer.CreateField(ogr.FieldDefn("name", ogr.OFTString))
    layer.CreateField(ogr.FieldDefn("lanes", ogr.OFTInteger))
    defn = layer.GetLayerDefn()

    roads = [
        ("MG Road", 2, "LINESTRING (77.60 12.97, 77.61 12.98, 77.62 12.975)"),
        ("Outer Ring Road", 4, "LINESTRING (77.58 12.90, 77.65 12.95, 77.70 13.00)"),
        ("Hosur Road", 3, "LINESTRING (77.62 12.90, 77.64 12.93, 77.66 12.96)"),
        ("Bannerghatta Road", 2, "LINESTRING (77.60 12.88, 77.61 12.92, 77.615 12.95)"),
        ("Sarjapur Road", 2, "LINESTRING (77.63 12.91, 77.68 12.93, 77.72 12.94)"),
        ("Tumkur Road", 4, "LINESTRING (77.55 13.00, 77.52 13.05, 77.48 13.10)"),
        ("Old Airport Road", 3, "LINESTRING (77.63 12.95, 77.65 12.96, 77.67 12.965)"),
        ("Mysore Road", 4, "LINESTRING (77.56 12.96, 77.50 12.93, 77.44 12.90)"),
    ]
    for name, lanes, wkt in roads:
        f = ogr.Feature(defn)
        f.SetField("name", name)
        f.SetField("lanes", lanes)
        f.SetGeometry(ogr.CreateGeometryFromWkt(wkt))
        layer.CreateFeature(f)
    ds.FlushCache()


def make_parcels_gpkg(path):
    driver = ogr.GetDriverByName("GPKG")
    if os.path.exists(path):
        driver.DeleteDataSource(path)
    ds = driver.CreateDataSource(path)

    parcels = ds.CreateLayer("parcels", srs=_wgs84(), geom_type=ogr.wkbPolygon)
    parcels.CreateField(ogr.FieldDefn("parcel_id", ogr.OFTString))
    parcels.CreateField(ogr.FieldDefn("area_sqm", ogr.OFTReal))
    defn = parcels.GetLayerDefn()
    polys = [
        ("P-001", 1250.5, "POLYGON ((77.59 12.97, 77.60 12.97, 77.60 12.98, 77.59 12.98, 77.59 12.97))"),
        ("P-002", 980.25, "POLYGON ((77.61 12.96, 77.62 12.96, 77.62 12.97, 77.61 12.97, 77.61 12.96))"),
    ]
    for pid, area, wkt in polys:
        f = ogr.Feature(defn)
        f.SetField("parcel_id", pid)
        f.SetField("area_sqm", area)
        f.SetGeometry(ogr.CreateGeometryFromWkt(wkt))
        parcels.CreateFeature(f)

    # A second layer, to exercise "multi-layer source" handling in the app.
    buildings = ds.CreateLayer("buildings", srs=_wgs84(), geom_type=ogr.wkbPoint)
    buildings.CreateField(ogr.FieldDefn("use", ogr.OFTString))
    bdefn = buildings.GetLayerDefn()
    for use, wkt in [("residential", "POINT (77.595 12.975)"), ("commercial", "POINT (77.615 12.965)")]:
        f = ogr.Feature(bdefn)
        f.SetField("use", use)
        f.SetGeometry(ogr.CreateGeometryFromWkt(wkt))
        buildings.CreateFeature(f)

    ds.FlushCache()


def make_placemarks_kml(path):
    driver = ogr.GetDriverByName("KML")
    if driver is None:
        print("skip placemarks.kml: KML driver not available in this GDAL build")
        return
    if os.path.exists(path):
        driver.DeleteDataSource(path)
    ds = driver.CreateDataSource(path)
    layer = ds.CreateLayer("placemarks", srs=_wgs84(), geom_type=ogr.wkbPoint)
    layer.CreateField(ogr.FieldDefn("name", ogr.OFTString))
    defn = layer.GetLayerDefn()
    placemarks = [
        ("Survey Marker A", "POINT (77.605 12.972)"),
        ("Survey Marker B", "POINT (77.612 12.968)"),
        ("Survey Marker C", "POINT (77.598 12.980)"),
        ("Survey Marker D", "POINT (77.620 12.985)"),
        ("Survey Marker E", "POINT (77.590 12.960)"),
        ("Benchmark 1", "POINT (77.615 12.955)"),
        ("Benchmark 2", "POINT (77.630 12.975)"),
    ]
    for name, wkt in placemarks:
        f = ogr.Feature(defn)
        f.SetField("name", name)
        f.SetGeometry(ogr.CreateGeometryFromWkt(wkt))
        layer.CreateFeature(f)
    ds.FlushCache()


def make_elevation_geotiff(path):
    import numpy as np

    width, height = 64, 64
    driver = gdal.GetDriverByName("GTiff")
    ds = driver.Create(path, width, height, 1, gdal.GDT_Float32)
    # Roughly Bangalore's area; pixel size ~ a few hundred meters in degrees.
    ds.SetGeoTransform((77.55, 0.003, 0.0, 13.02, 0.0, -0.003))
    ds.SetProjection(_wgs84().ExportToWkt())

    band = ds.GetRasterBand(1)
    band.SetNoDataValue(-9999.0)
    y, x = np.mgrid[0:height, 0:width]
    elevation = 800 + 50 * np.sin(x / 8.0) * np.cos(y / 8.0)
    band.WriteArray(elevation.astype(np.float32))
    ds.FlushCache()


def make_satellite_worldfile_png(path):
    import numpy as np

    width, height = 128, 128
    driver = gdal.GetDriverByName("PNG")
    mem_driver = gdal.GetDriverByName("MEM")
    mem_ds = mem_driver.Create("", width, height, 3, gdal.GDT_Byte)

    y, x = np.mgrid[0:height, 0:width]
    red = (120 + 60 * np.sin(x / 10.0)).astype(np.uint8)
    green = (140 + 50 * np.cos(y / 12.0)).astype(np.uint8)
    blue = np.full((height, width), 90, dtype=np.uint8)
    mem_ds.GetRasterBand(1).WriteArray(red)
    mem_ds.GetRasterBand(2).WriteArray(green)
    mem_ds.GetRasterBand(3).WriteArray(blue)

    driver.CreateCopy(path, mem_ds)

    # Deliberately no embedded CRS: georeferenced only via a .pgw world file,
    # to exercise the "image + world file, no CRS" raster import path.
    pgw_path = os.path.splitext(path)[0] + ".pgw"
    pixel_size = 0.0008
    with open(pgw_path, "w", encoding="ascii") as f:
        f.write(f"{pixel_size}\n0.0\n0.0\n-{pixel_size}\n77.58\n12.99\n")


def main():
    make_points_geojson(os.path.join(HERE, "points.geojson"))
    make_roads_shapefile(os.path.join(HERE, "roads.shp"))
    make_parcels_gpkg(os.path.join(HERE, "parcels.gpkg"))
    make_placemarks_kml(os.path.join(HERE, "placemarks.kml"))
    make_elevation_geotiff(os.path.join(HERE, "elevation.tif"))
    make_satellite_worldfile_png(os.path.join(HERE, "satellite_worldfile.png"))
    print("Done. Files written to", HERE)


if __name__ == "__main__":
    main()
