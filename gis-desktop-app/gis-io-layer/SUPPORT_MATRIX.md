# GDAL/OGR Driver Support Matrix

Generated 2026-11-25T11:30:04.204311+00:00 from GDAL 3.13.3 (3.13.3).

A driver is marked **tested** only if `tests/` has a round-trip test
that opens, and (for writable drivers) exports through it. Everything
else is "best effort": gis_io will attempt it because GDAL reports the
capability, but we have not verified correctness here.

| Driver | Kind | Capability | Extensions |
|---|---|---|---|
| AAIGrid (Arc/Info ASCII Grid) | raster | Read/Write (best effort, untested) | asc |
| ACE2 (ACE2) | raster | Read only (best effort, untested) | ACE2 |
| ADBC (Arrow Database Connectivity) | vector | Read only (best effort, untested) | — |
| ADRG (ARC Digitized Raster Graphics) | raster | Read only (best effort, untested) | gen |
| AIG (Arc/Info Binary Grid) | raster | Read only (best effort, untested) | — |
| AirSAR (AirSAR Polarimetric Image) | raster | Read only (best effort, untested) | — |
| AIVector (Artificial Intelligence powered vector driver) | vector | Read only (best effort, untested) | — |
| AmigoCloud (AmigoCloud) | vector | Read/Write (best effort, untested) | — |
| Arrow ((Geo)Arrow IPC File Format / Stream) | vector | Read/Write (best effort, untested) | arrow, feather, arrows, ipc |
| AVCBin (Arc/Info Binary Coverage) | vector | Read only (best effort, untested) | — |
| AVCE00 (Arc/Info E00 (ASCII) Coverage) | vector | Read only (best effort, untested) | e00 |
| BIGGIF (Graphics Interchange Format (.gif)) | raster | Read only (best effort, untested) | gif |
| BMP (MS Windows Device Independent Bitmap) | raster | Read/Write (best effort, untested) | bmp |
| BSB (Maptech BSB Nautical Charts) | raster | Read only (best effort, untested) | kap |
| BT (VTP .bt (Binary Terrain) 1.3 Format) | raster | Read/Write (best effort, untested) | bt |
| BYN (Natural Resources Canada's Geoid) | raster | Read only (best effort, untested) | byn, err |
| CAD (AutoCAD Driver) | vector+raster | Read only (best effort, untested) | dwg |
| CALS (CALS (Type 1)) | raster | Read/Write (best effort, untested) | cal, ct1 |
| Carto (Carto) | vector | Read/Write (best effort, untested) | — |
| CEOS (CEOS Image) | raster | Read only (best effort, untested) | — |
| COASP (DRDC COASP SAR Processor Raster) | raster | Read only (best effort, untested) | hdr |
| COG (Cloud optimized GeoTIFF generator) | raster | Read/Write (best effort, untested) | tif, tiff |
| COSAR (COSAR Annotated Binary Matrix (TerraSAR-X)) | raster | Read only (best effort, untested) | — |
| CPG (Convair PolGASP) | raster | Read only (best effort, untested) | — |
| CSV (Comma Separated Value (.csv)) | vector | Read/Write (best effort, untested) | csv, tsv, psv |
| CSW (OGC CSW (Catalog  Service for the Web)) | vector | Read only (best effort, untested) | — |
| CTG (USGS LULC Composite Theme Grid) | raster | Read only (best effort, untested) | — |
| DAAS (Airbus DS Intelligence Data As A Service driver) | raster | Read only (best effort, untested) | — |
| DERIVED (Derived datasets using VRT pixel functions) | raster | Read only (best effort, untested) | — |
| DGN (Microstation DGN) | vector | Read/Write (best effort, untested) | dgn |
| DIMAP (SPOT DIMAP) | raster | Read only (best effort, untested) | — |
| DOQ1 (USGS DOQ (Old Style)) | raster | Read only (best effort, untested) | — |
| DOQ2 (USGS DOQ (New Style)) | raster | Read only (best effort, untested) | — |
| DTED (DTED Elevation Raster) | raster | Read/Write (best effort, untested) | dt0, dt1, dt2 |
| DXF (AutoCAD DXF) | vector | Read/Write (best effort, untested) | dxf |
| E57 (ASTM E57 3D file format (image part)) | raster | Read only (best effort, untested) | e57 |
| ECRGTOC (ECRG TOC format) | raster | Read only (best effort, untested) | xml |
| EDIGEO (French EDIGEO exchange format) | vector | Read only (best effort, untested) | thf |
| EEDA (Earth Engine Data API) | vector | Read only (best effort, untested) | — |
| EEDAI (Earth Engine Data API Image) | raster | Read only (best effort, untested) | — |
| EHdr (ESRI .hdr Labelled) | raster | Read/Write (best effort, untested) | bil |
| EIR (Erdas Imagine Raw) | raster | Read only (best effort, untested) | — |
| Elasticsearch (Elastic Search) | vector | Read/Write (best effort, untested) | — |
| ENVI (ENVI .hdr Labelled) | raster | Read/Write (best effort, untested) | — |
| ERS (ERMapper .ers Labelled) | raster | Read/Write (best effort, untested) | ers |
| ESAT (Envisat Image Format) | raster | Read only (best effort, untested) | n1 |
| ESRI Shapefile (ESRI Shapefile) | vector | Read/Write | shp, dbf, shz, shp.zip |
| ESRIC (Esri Compact Cache) | raster | Read only (best effort, untested) | json, tpkx |
| ESRIJSON (ESRIJSON) | vector | Read only (best effort, untested) | json |
| FAST (EOSAT FAST Format) | raster | Read only (best effort, untested) | — |
| FlatGeobuf (FlatGeobuf) | vector | Read/Write (best effort, untested) | fgb |
| GDALG (GDAL Streamed Algorithm driver) | vector+raster | Read only (best effort, untested) | gdalg.json |
| GenBin (Generic Binary (.hdr Labelled)) | raster | Read only (best effort, untested) | — |
| GeoJSON (GeoJSON) | vector | Read/Write | json, geojson |
| GeoJSONSeq (GeoJSON Sequence) | vector | Read/Write (best effort, untested) | geojsonl, geojsons |
| GeoRSS (GeoRSS) | vector | Read/Write (best effort, untested) | — |
| GFF (Ground-based SAR Applications Testbed File Format (.gff)) | raster | Read only (best effort, untested) | gff |
| GIF (Graphics Interchange Format (.gif)) | raster | Read/Write (best effort, untested) | gif |
| GML (Geography Markup Language (GML)) | vector | Read/Write (best effort, untested) | gml, xml |
| GMLAS (Geography Markup Language (GML) driven by application schemas) | vector | Read/Write (best effort, untested) | gml, xml |
| GPKG (GeoPackage) | vector+raster | Read/Write | gpkg, gpkg.zip |
| GPSBabel (GPSBabel) | vector | Read/Write (best effort, untested) | mps, gdb, osm, tcx, igc |
| GPX (GPX) | vector | Read/Write (best effort, untested) | gpx |
| GRASSASCIIGrid (GRASS ASCII Grid) | raster | Read only (best effort, untested) | — |
| GRIB (GRIdded Binary (.grb, .grb2)) | raster | Read/Write (best effort, untested) | grb, grb2, grib2 |
| GS7BG (Golden Software 7 Binary Grid (.grd)) | raster | Read/Write (best effort, untested) | grd |
| GSAG (Golden Software ASCII Grid (.grd)) | raster | Read/Write (best effort, untested) | grd |
| GSBG (Golden Software Binary Grid (.grd)) | raster | Read/Write (best effort, untested) | grd |
| GSC (GSC Geogrid) | raster | Read only (best effort, untested) | — |
| GTFS (General Transit Feed Specification) | vector | Read only (best effort, untested) | zip |
| GTI (GDAL Raster Tile Index) | raster | Read only (best effort, untested) | gti.gpkg, gti.fgb, gti |
| GTiff (GeoTIFF) | raster | Read/Write | tif, tiff |
| GTX (NOAA Vertical Datum .GTX) | raster | Read/Write (best effort, untested) | gtx |
| GXF (GeoSoft Grid Exchange Format) | raster | Read only (best effort, untested) | gxf |
| HDF4 (Hierarchical Data Format Release 4) | raster | Read only (best effort, untested) | hdf |
| HDF4Image (HDF4 Dataset) | raster | Read/Write (best effort, untested) | — |
| HF2 (HF2/HFZ heightfield raster) | raster | Read/Write (best effort, untested) | hf2 |
| HFA (Erdas Imagine Images (.img)) | raster | Read/Write (best effort, untested) | img |
| HTTP (HTTP Fetching Wrapper) | vector+raster | Read only (best effort, untested) | — |
| Idrisi (Idrisi Vector (.vct)) | vector | Read only (best effort, untested) | vct |
| ILWIS (ILWIS Raster Map) | raster | Read/Write (best effort, untested) | mpr, mpl |
| Interlis 1 (Interlis 1) | vector | Read only (best effort, untested) | itf, ili |
| Interlis 2 (Interlis 2) | vector | Read only (best effort, untested) | xtf, xml, ili |
| IRIS (IRIS data (.PPI, .CAPPi etc)) | raster | Read only (best effort, untested) | ppi |
| ISCE (ISCE raster) | raster | Read/Write (best effort, untested) | — |
| ISG (International Service for the Geoid) | raster | Read only (best effort, untested) | isg |
| ISIS2 (USGS Astrogeology ISIS cube (Version 2)) | raster | Read only (best effort, untested) | — |
| ISIS3 (USGS Astrogeology ISIS cube (Version 3)) | raster | Read/Write (best effort, untested) | lbl, cub |
| JAXAPALSAR (JAXA PALSAR Product Reader (Level 1.1/1.5)) | raster | Read only (best effort, untested) | — |
| JDEM (Japanese DEM (.mem)) | raster | Read only (best effort, untested) | mem |
| JML (OpenJUMP JML) | vector | Read/Write (best effort, untested) | jml |
| JP2OpenJPEG (JPEG-2000 driver based on JP2OpenJPEG library) | vector+raster | Read/Write (best effort, untested) | jp2, j2k |
| JPEG (JPEG JFIF) | raster | Read/Write (best effort, untested) | jpg, jpeg |
| JPEGXL (JPEG-XL) | raster | Read/Write (best effort, untested) | jxl |
| JSONFG (OGC Features and Geometries JSON) | vector | Read/Write (best effort, untested) | json |
| KML (Keyhole Markup Language (KML)) | vector | Read/Write (best effort, untested) | kml |
| KMLSUPEROVERLAY (Kml Super Overlay) | raster | Read/Write (best effort, untested) | kml, kmz |
| KRO (KOLOR Raw) | raster | Read/Write (best effort, untested) | kro |
| L1B (NOAA Polar Orbiter Level 1b Data Set) | raster | Read only (best effort, untested) | — |
| LAN (Erdas .LAN/.GIS) | raster | Read only (best effort, untested) | — |
| LCP (FARSITE v.4 Landscape File (.lcp)) | raster | Read/Write (best effort, untested) | lcp |
| Leveller (Leveller heightfield) | raster | Read/Write (best effort, untested) | ter |
| LIBERTIFF (GeoTIFF (using LIBERTIFF library)) | raster | Read only (best effort, untested) | tif, tiff |
| LIBKML (Keyhole Markup Language (LIBKML)) | vector | Read/Write (best effort, untested) | kml, kmz |
| LOSLAS (NADCON .los/.las Datum Grid Shift) | raster | Read only (best effort, untested) | — |
| LVBAG (Kadaster LV BAG Extract 2.0) | vector | Read only (best effort, untested) | xml |
| MAP (OziExplorer .MAP) | raster | Read only (best effort, untested) | — |
| MapInfo File (MapInfo File) | vector | Read/Write (best effort, untested) | tab, mif, mid |
| MapML (MapML) | vector | Read/Write (best effort, untested) | — |
| MBTiles (MBTiles) | vector+raster | Read/Write (best effort, untested) | mbtiles |
| MEM (In Memory raster, vector and multidimensional raster) | vector+raster | Read/Write (best effort, untested) | — |
| MFF (Vexcel MFF Raster) | raster | Read only (best effort, untested) | hdr |
| MFF2 (Vexcel MFF2 (HKV) Raster) | raster | Read only (best effort, untested) | — |
| MiraMonRaster (MiraMon Raster Images) | raster | Read/Write (best effort, untested) | rel, img |
| MiraMonVector (MiraMon Vectors (.pol, .arc, .pnt)) | vector | Read/Write (best effort, untested) | pol, arc, pnt |
| MRF (Meta Raster Format) | raster | Read/Write (best effort, untested) | mrf |
| MSGN (EUMETSAT Archive native (.nat)) | raster | Read only (best effort, untested) | nat |
| MVT (Mapbox Vector Tiles) | vector | Read/Write (best effort, untested) | mvt, mvt.gz, pbf |
| MySQL (MySQL) | vector | Read/Write (best effort, untested) | — |
| NAS (NAS - ALKIS) | vector | Read only (best effort, untested) | xml |
| NDF (NLAPS Data Format) | raster | Read only (best effort, untested) | — |
| netCDF (Network Common Data Format) | vector+raster | Read/Write (best effort, untested) | nc |
| NGSGEOID (NOAA NGS Geoid Height Grids) | raster | Read only (best effort, untested) | bin |
| NGW (NextGIS Web) | vector+raster | Read/Write (best effort, untested) | — |
| NITF (National Imagery Transmission Format) | raster | Read/Write (best effort, untested) | ntf |
| NOAA_B (NOAA GEOCON/NADCON5 .b format) | raster | Read only (best effort, untested) | b |
| NSIDCbin (NSIDC Sea Ice Concentrations binary (.bin)) | raster | Read only (best effort, untested) | bin |
| NTv2 (NTv2 Datum Grid Shift) | raster | Read only (best effort, untested) | gsb, gvb |
| NUMPY (Numeric Python Array) | raster | Read only (best effort, untested) | — |
| NWT_GRC (Northwood Classified Grid Format .grc/.tab) | raster | Read only (best effort, untested) | grc |
| NWT_GRD (Northwood Numeric Grid Format .grd/.tab) | raster | Read/Write (best effort, untested) | grd |
| OAPIF (OGC API - Features) | vector | Read only (best effort, untested) | — |
| ODBC (Open Database Connectivity (ODBC)) | vector | Read only (best effort, untested) | mdb, accdb |
| ODS (Open Document/ LibreOffice / OpenOffice Spreadsheet) | vector | Read/Write (best effort, untested) | ods |
| OGCAPI (OGCAPI) | vector+raster | Read only (best effort, untested) | — |
| OGR_GMT (GMT ASCII Vectors (.gmt)) | vector | Read/Write (best effort, untested) | gmt |
| OGR_PDS (Planetary Data Systems TABLE) | vector | Read only (best effort, untested) | — |
| OGR_VRT (VRT - Virtual Datasource) | vector | Read only (best effort, untested) | vrt |
| OpenFileGDB (ESRI FileGeodatabase (using OpenFileGDB)) | vector+raster | Read/Write (best effort, untested) | gdb |
| OSM (OpenStreetMap XML and PBF) | vector | Read only (best effort, untested) | osm, pbf |
| Parquet ((Geo)Parquet) | vector | Read/Write (best effort, untested) | parquet |
| PAux (PCI .aux Labelled) | raster | Read only (best effort, untested) | — |
| PCIDSK (PCIDSK Database File) | vector+raster | Read/Write (best effort, untested) | pix |
| PCRaster (PCRaster Raster File) | raster | Read/Write (best effort, untested) | map |
| PDF (Geospatial PDF) | vector+raster | Read/Write (best effort, untested) | pdf |
| PDS (NASA Planetary Data System) | raster | Read only (best effort, untested) | — |
| PDS4 (NASA Planetary Data System 4) | vector+raster | Read/Write (best effort, untested) | xml |
| PGDUMP (PostgreSQL SQL dump) | vector | Read/Write (best effort, untested) | sql |
| PGeo (ESRI Personal GeoDatabase) | vector | Read only (best effort, untested) | mdb |
| PLMOSAIC (Planet Labs Mosaics API) | raster | Read only (best effort, untested) | — |
| PLSCENES (Planet Labs Scenes API) | vector+raster | Read only (best effort, untested) | — |
| PMTiles (ProtoMap Tiles) | vector | Read/Write (best effort, untested) | pmtiles |
| PNG (Portable Network Graphics) | raster | Read/Write | png |
| PNM (Portable Pixmap Format (netpbm)) | raster | Read/Write (best effort, untested) | pgm, ppm, pnm |
| PostGISRaster (PostGIS Raster driver) | raster | Read/Write (best effort, untested) | — |
| PostgreSQL (PostgreSQL/PostGIS) | vector | Read/Write (best effort, untested) | — |
| PRF (Racurs PHOTOMOD PRF) | raster | Read only (best effort, untested) | prf |
| RCM (Radarsat Constellation Mission XML Product) | raster | Read only (best effort, untested) | — |
| RIK (Swedish Grid RIK (.rik)) | raster | Read only (best effort, untested) | rik |
| RMF (Raster Matrix Format) | raster | Read/Write (best effort, untested) | rsw |
| ROI_PAC (ROI_PAC raster) | raster | Read/Write (best effort, untested) | — |
| RPFTOC (Raster Product Format TOC format) | raster | Read only (best effort, untested) | toc |
| RRASTER (R Raster) | raster | Read/Write (best effort, untested) | grd |
| RS2 (RadarSat 2 XML Product) | raster | Read only (best effort, untested) | — |
| RST (Idrisi Raster A.1) | raster | Read/Write (best effort, untested) | rst |
| S57 (IHO S-57 (ENC)) | vector | Read/Write (best effort, untested) | 000 |
| SAFE (Sentinel-1 SAR SAFE Product) | raster | Read only (best effort, untested) | — |
| SAGA (SAGA GIS Binary Grid (.sdat, .sg-grd-z)) | raster | Read/Write (best effort, untested) | sdat, sg-grd-z |
| SAR_CEOS (CEOS SAR Image) | raster | Read only (best effort, untested) | — |
| Selafin (Selafin) | vector | Read/Write (best effort, untested) | — |
| SENTINEL2 (Sentinel 2) | raster | Read only (best effort, untested) | — |
| SIGDEM (Scaled Integer Gridded DEM .sigdem) | raster | Read/Write (best effort, untested) | sigdem |
| SNAP_TIFF (Sentinel Application Processing GeoTIFF) | raster | Read only (best effort, untested) | — |
| SNODAS (Snow Data Assimilation System) | raster | Read only (best effort, untested) | hdr |
| SQLite (SQLite / Spatialite) | vector | Read/Write (best effort, untested) | sqlite, db |
| SRP (Standard Raster Product (ASRP/USRP)) | raster | Read only (best effort, untested) | img |
| SRTMHGT (SRTMHGT File Format) | raster | Read/Write (best effort, untested) | hgt |
| STACIT (Spatio-Temporal Asset Catalog Items) | raster | Read only (best effort, untested) | — |
| STACTA (Spatio-Temporal Asset Catalog Tiled Assets) | raster | Read only (best effort, untested) | json |
| SXF (Storage and eXchange Format) | vector | Read only (best effort, untested) | sxf |
| Terragen (Terragen heightfield) | raster | Read/Write (best effort, untested) | ter |
| TGA (TGA/TARGA Image File Format) | raster | Read only (best effort, untested) | tga |
| TIGER (U.S. Census TIGER/Line) | vector | Read only (best effort, untested) | — |
| TIL (EarthWatch .TIL) | raster | Read only (best effort, untested) | — |
| TopoJSON (TopoJSON) | vector | Read only (best effort, untested) | json, topojson |
| TSX (TerraSAR-X Product) | raster | Read only (best effort, untested) | — |
| UK .NTF (UK .NTF) | vector | Read only (best effort, untested) | — |
| USGSDEM (USGS Optional ASCII DEM (and CDED)) | raster | Read only (best effort, untested) | dem |
| VDV (VDV-451/VDV-452/INTREST Data Format) | vector | Read/Write (best effort, untested) | txt, x10 |
| VFK (Czech Cadastral Exchange Data Format) | vector | Read only (best effort, untested) | vfk |
| VICAR (MIPL VICAR file) | vector+raster | Read/Write (best effort, untested) | — |
| VRT (Virtual Raster) | raster | Read/Write (best effort, untested) | vrt |
| WAsP (WAsP .map format) | vector | Read/Write (best effort, untested) | map |
| WCS (OGC Web Coverage Service) | raster | Read only (best effort, untested) | — |
| WEBP (WEBP) | raster | Read/Write (best effort, untested) | webp |
| WFS (OGC WFS (Web Feature Service)) | vector | Read only (best effort, untested) | — |
| WMS (OGC Web Map Service) | raster | Read/Write (best effort, untested) | — |
| WMTS (OGC Web Map Tile Service) | raster | Read/Write (best effort, untested) | — |
| XLS (MS Excel format) | vector | Read only (best effort, untested) | xls |
| XLSX (MS Office Open XML spreadsheet) | vector | Read/Write (best effort, untested) | xlsx, xlsm |
| XYZ (ASCII Gridded XYZ) | raster | Read/Write (best effort, untested) | xyz |
| Zarr (Zarr) | raster | Read/Write (best effort, untested) | zarr |
| ZMap (ZMap Plus Grid) | raster | Read/Write (best effort, untested) | dat |

Total drivers listed: 203
Tested drivers: 5
