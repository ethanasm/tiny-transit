# Corridor aerial survey

The map paints roofs, courtyards, piers and parks from these surveys at full
resolution. See `aerial.py` and [how the illustration works](CORRIDOR.md#how-the-illustration-works).
The full-resolution files stay in the ignored `.local/full/`.

`corridor-imagery.npz` contains vegetation and color measurements for the full
drawn extent. The renderer can read the snapshot with NumPy alone.

## Sources and reuse

- NOAA National Geodetic Survey photographed San Francisco on February 5–8,
  2025. [InPort 75476](https://www.fisheries.noaa.gov/inport/item/75476)
  grants [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)
  worldwide. The script reads the 1 m overviews of four 25 cm
  [NOAA RGB and near-infrared tiles](https://coastalimagery.blob.core.windows.net/digitalcoast/SanFranciscoCA_RGBN_2025_10318/index.html)
  in EPSG:6339.
- USDA-FSA Aerial Photography Field Office, California National Agriculture
  Imagery Program, May 18, 2022. Two [USDA tiles](https://coastalimagery.blob.core.windows.net/digitalcoast/CA_NAIP_2022_9868/index.html)
  fill the gap near Castro where NOAA's coastal flights end. The script uses
  their 1.2 m overviews in EPSG:26910. [USDA](https://www.fpacbc.usda.gov/geospatial-services/customer-services)
  places its aerial photography in the public domain. [InPort 70527](https://www.fisheries.noaa.gov/inport/item/70527)
  lists no use restrictions and requests credit to the office named above.

Both sources allow commercial publication. These measurements support an
illustration. NOAA advises against critical applications and litigation.

## Rebuild

From the repository root, run `uv run art/pilot/corridor_imagery.py` with
network access. The script pins its dependencies and reads only the needed
GeoTIFF windows. It checks the SHA-256 of the uncompressed source planes in
tile order and checks for coverage gaps before replacing the snapshot. The
tile names and projected bounds are in `NGS_TILES` and `NAIP_TILES`. If the
digest changes, review the source metadata and pixels before updating it.

## Sampling

Every 8 × 8 z0 cell touching a rectangle in `web/public/lidar/extent.json` is
sampled at the four quadrant centers. The inverse of the manifest ground
transform gives longitude and latitude using the same conversion as
`shared/src/project.ts`. The script projects those points into each survey
grid and reads the containing pixels. NOAA samples with alpha at least 128
take priority. Remaining points use the first nonzero four-band USDA sample.

Use `np.load("art/pilot/corridor-imagery.npz")` and index grids at
`[y // 8, x // 8]`. The grids have 3,157 rows and 1,806 columns.

| Key | Meaning |
| --- | --- |
| `step` | Scalar cell size in z0 pixels |
| `valid` | At least one valid sample in the drawn cell |
| `naip` | At least one sample from USDA, including mixed cells |
| `plants` | Fraction of valid samples classified as vegetation, scaled to 0–255 |
| `rgb` | Mean red, green and blue in the last axis, rounded to multiples of 17 |
| `light` | Mean color weighted by 0.2126, 0.7152 and 0.0722, rounded to multiples of 17 |

The vegetation test follows the park pilot. A sample qualifies when
`NIR - red > 0.18 × (NIR + red + 16)`. Water, shadows, seasonal differences
and displaced rooftops can produce errors. Brightness also reflects surface
color. Use shoreline and geometry masks before placing plants or shading.

All 3,024,145 drawn cells have coverage. Using the [DataSF land polygons](CITY.md)
to test cell centers, all 2,690,924 onshore cells have measurements.
2,263,617 use NOAA alone and 427,307 include USDA samples.
