# City ground data

From the repository root, run the following with the pilot's Python environment active.

```sh
python art/pilot/city_data.py
```

The script reads the app's map manifest and writes `art/pilot/.local/city.json`.
It caches DataSF responses in `art/pilot/.local/data/city/`. Move that directory
aside to refresh the municipal data. For a different map, pass `--manifest` and
`--output`. The output and cache are ignored by Git.

## Sources

The City and County of San Francisco publishes these records through DataSF
under the [Open Data Commons Public Domain Dedication and License][pddl].
The script verifies the license field for each source.

| DataSF dataset | Map geometry |
| --- | --- |
| [Streets][streets] | Active street centerlines and one-way direction |
| [Digital Curb][curbs] | Curb segments and distance from the centerline for street widths |
| [Continental Crosswalks][crossings] | Intersections with continental markings |
| [24hr Transit Only Lanes][lanes] | Existing permanent red transit lanes and their directions |
| [Street Tree Inventory][trees] | Street tree locations and recorded trunk diameters |
| [SF Shoreline and Islands][shore] | Land and shoreline boundaries |
| [Recreation and Parks Properties][parks] | Parks, playgrounds, community gardens and parkways managed by the department |

## Geometry

Coordinates are east and north in metres relative to the manifest origin, using
the same conversion as `shared/src/project.ts`. The script derives its query
bounds from the complete pixel rectangle in the manifest, with 240 m of padding.
Polygon rings start with the exterior and omit the repeated closing vertex.

Each road uses the median offset from matched curb segments. For gaps in the
curb inventory, the script checks the parent street segment and then uses the
typical width of the named street. It uses a 12 m total road width when neither
is available. Lane widths and the positions of individual crosswalk arms are
inferred from the records and street geometry. The shoreline is a historical
municipal survey. The map may omit newer changes to piers or public spaces.

[pddl]: https://opendatacommons.org/licenses/pddl/1-0/
[streets]: https://data.sf.gov/d/3psu-pn9h
[curbs]: https://data.sf.gov/d/wntw-x37e
[crossings]: https://data.sf.gov/d/g9zy-srvv
[lanes]: https://data.sf.gov/d/u453-mbgq
[trees]: https://data.sf.gov/d/tkzw-k3nq
[shore]: https://data.sf.gov/d/txuc-3kzm
[parks]: https://data.sf.gov/d/gtr9-ntp6
