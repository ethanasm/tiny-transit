# Lanes for ambient cars

`npm run build:lanes` writes `shared/data/lanes.json` from the cached Overpass response in
`cache/overpass.json`. Types and the signal rule are in `shared/src/lanes.ts`. Cars are
decoration (no live car data exists), but the lanes they drive are real.

## Source

One Overpass query (`overpass.ts`): drivable roads (`trunk` down to `residential`, the `_link`
roads, `living_street`, `busway`; no service roads or alleys marked `service`) within 150 m of the
corridor streets, their nodes, and the turn restrictions on them. The corridor streets come from
`shared/data/static.json`: the F's shape along Market (cut at The Embarcadero), the J's on Church,
the N's on Duboce and the BART shape down Mission from Civic Center to 16th St.

The response is committed, so tests and rebuilds never use the network. To refresh it, delete the
cache and run `npm run build:lanes -- --fetch`: one POST, a generic User-Agent naming the tool, no
retry loop. The public server is often full (it answers 502); wait a few minutes and try again
by hand. The cached response is from OSM as of 2026-12-13 05:03 UTC.

## How lanes are made

- Roads are cut 145 m from the corridor streets (5 m inside the query's buffer, so every road that
  continues past a kept node is in the response). A lane with an empty `next` ends on that line.
- Roads are split at junctions. Pieces that meet end to end with the same lane layout are joined
  again (Market St alone is 206 OSM ways).
- Lanes per direction from `oneway`, `lanes`, `lanes:forward`, `lanes:backward` and
  `lanes:both_ways` (centre turn lanes take width but get no traffic). Two-way roads with only
  `lanes` split it evenly; a road with no `lanes` gets one lane each way.
- Each lane is offset from the OSM centreline at 3.3 m per lane: the road is as wide as its lanes
  and the centreline is its middle.
- Transit-only (no private cars) when any of:
  - the road bans cars: `motorcar`, `motor_vehicle`, `vehicle` or `access` is `no` or `private`
    (most specific key first, `:forward`/`:backward` respected), or `highway=busway`;
  - the lane is `designated` in `bus:lanes` / `psv:lanes`, or `no` in `motorcar:lanes`,
    `motor_vehicle:lanes`, `vehicle:lanes` or `access:lanes`;
  - `busway=lane` / `busway:left|right|both=lane` puts it on that side;
  - only a count (`lanes:bus`, `lanes:psv`) is given: the kerb-side lanes, a guess;
  - it runs against a one-way street on `oneway:bus=no` / `oneway:psv=no`.
  `motor_vehicle=destination` counts as open to cars.
- Speed from `maxspeed` (mph converted), else 40 km/h (San Francisco's 25 mph default); joined
  pieces keep the lower limit; turns through a junction are capped at 20 km/h.
- Junctions: lanes stop short of a junction by half the widest crossing road (4 to 12 m) and are
  joined by connector lanes (cubic curves). Straight on, lanes spread across the next road's lanes;
  left turns leave from the leftmost lane, right turns from the rightmost; a lane with neither (the
  middle of a T) turns with its half of the road. No U-turns. OSM `no_*` and `only_*` restrictions
  with a via node are applied (via-way restrictions and ones that exempt cars are skipped).
  `turn:lanes` is not used.
- Car lanes only lead into car lanes. Transit-only lanes list the next lanes directly, with no
  connector, so the graph shows where buses go but there are small gaps at junctions.
- Car lanes that lead nowhere (dead ends short of the cut line) or that no car can reach are
  dropped, repeatedly, until none are left. So a car lane with no predecessor starts on the cut
  line: those are the entry lanes.

## Signals

`highway=traffic_signals` nodes within 30 m of each other are one junction; it is anchored on the
road junctions within 15 m of them. Signal nodes with no junction that close are mid-block
crossings and are left out. Each junction's car approach lanes are split into two groups by
direction (within 45 degrees of the first approach, or not), giving up to two `signals` entries.

**The timing is invented**: there is no public signal timing data. Each junction gets a half-cycle
`phaseSec` of 24, 28, 32 or 36 s and an offset, both from a hash of the anchor node id, so they
are stable across rebuilds of the same data. The second group is offset by `phaseSec`, so the two
alternate. Green while `((t - offsetSec) mod 2*phaseSec) < phaseSec` (`signalGreen()`).

## Output (2026-12-12 build)

3,828 lanes: 1,621 street lanes (231 transit-only) and 2,207 connectors; 178 exit lanes; 133
signal groups at 80 junctions. 588 KB raw, 83 KB gzipped. The size is mostly the per-lane field
names fixed by the format; ids are short base-36 strings for the same reason. The page should
fetch it, not bundle it.

## Where OSM is wrong or ambiguous

- **Market St car ban**: OSM agrees with the rules. Eastbound, `motor_vehicle=no` runs from 10th
  St to Main; westbound, from Steuart to about 10 m short of Van Ness (between Steuart and Main
  the westbound side exists only as a contraflow bus lane, `oneway:bus=no`). Taxis are allowed by
  OSM and ignored here. The centre transit lanes from 6th to 12th are separate `highway=busway`
  ways. The 10 m westbound stub before Van Ness is unreachable and gets dropped.
- **Market between Bush/1st and Sutter**: one westbound piece (way 225719777) is
  `motor_vehicle=destination` while the pieces either side are `motor_vehicle=no`. Probably a
  tagging slip; it is unreachable by car and gets dropped either way.
- **Market's width**: OSM draws downtown Market as one to three narrow carriageways. On the
  placeholder art near Powell all of Market's lanes sit on the north-west half of the street.
  The placeholder georeference is only good to about 10 m, so this cannot yet be blamed on OSM.
  Recheck against the real map. Those lanes are transit-only, so cars are not affected.
- **Mission St south of 13th**: OSM has a kerb bus lane southbound only (`lanes=3`,
  `bus:lanes:backward=yes|designated`, one northbound lane), but the same ways also say
  `lanes:bus=1`. Whether there is a northbound red lane on the ground is not settled here; the
  data is used as tagged.
- **Bus lanes given only as a count** (`lanes:bus`/`lanes:psv` with no per-lane or side tag) on
  about 40 ways downtown (Sutter, Geary, Pine, Bush, Beale, Fremont, Sacramento, 4th): assumed
  kerb side. Some may be left-side lanes on one-way streets, as 1st St's is.
- **Part-time bans are ignored**: `vehicle:conditional` on Maiden Lane (no cars 11:00 to 18:00)
  and `access:conditional` on Golden Gate Ave (no access 06:00 to 18:00). Both are treated as open
  to cars all day.
- **Dropped streets** (29 dead-end and 37 unreachable street lanes): mostly dead-end alleys
  (Jessie, Stevenson, Harlow, Dehon, ...); the last block of 17th St at Castro (Jane Warner Plaza);
  the first block of Sutter, O'Farrell and Grant south of Market, which only Market feeds; and
  lanes whose only way out is a freeway ramp, which the query leaves out (Octavia Blvd at
  Market).
- 15 signal nodes are mid-block crossings and are left out; 4 signal junctions have only
  transit-only approaches and get no entry.

# Street route shapes (map-matching)

GTFS street shapes are coarse (the Powell cable car shape was nine points; the 38 cut corners on
Geary by 15 m), so `npm run build:static` map-matches every Muni stretch that runs on the street
to OpenStreetMap before it clips and simplifies it (`match.ts`). Buses go on roads; cable cars, the
F and Metro where it surfaces go on rails, falling back to roads where no track is mapped near.
Stretches in a tunnel (`TUNNELS` in `tools/gtfs/corridor.ts`, now including the N's Sunset Tunnel)
and BART are never matched. Stops and the shape format are unchanged; shapes just follow the street.

The box the shapes are clipped to is the map's extent plus 200 m (`MAP_EXTENT` and
`corridorBounds` in `corridor.ts`): Market and 420 m either side, the bay beyond the Ferry
Building, and the Embarcadero to past the Bay Bridge. The N leaves the Market St subway at the
portal on The Embarcadero (where OSM's tunnel ways end) and is matched to the light rail tracks
from there to King St. Each BART line is cut at the pierhead behind the Ferry Building (`TRANSBAY_TUBE`,
the same point as the page's tube mouth) and the part under the bay is a stretch of its own, with
an id ending `:tube`; `isTransbayTube` in `shared/src/tube.ts` picks it out, and `joinStretches`
there puts a line's stretches back end to end, which is how the worker places BART trains. `npx tsx tools/gtfs/extent-overlay.ts out.svg` draws the shapes and the recorded
vehicles over the map and its planned extent.

## Source

One Overpass query (`routes.ts`): roads a bus may use (`motorway` down to `residential`, the
`_link` roads, `living_street`, `busway`, and `service` roads other than parking aisles and
driveways) and rails (`tram`, `light_rail`, `rail`, `narrow_gauge`, `subway`), in the 100 m grid
cells within 80 m of the GTFS street stretches. The response is trimmed to the tags the matcher
reads and committed as `cache/routes.json`, one element per line. To refresh it, run
`npm run build:static -- --muni <zip> --bart <zip> --fetch-osm`: one POST, generic User-Agent, no
retry. The cached response is from OSM as of 2026-12-13 09:24 UTC, fetched for the wider box
(`MAP_EXTENT` in `tools/gtfs/corridor.ts`).

## How matching works

- The GTFS stretch (clipped to the box grown by 250 m, so it is matched with context up to the
  edge) is sampled every 20 m. Each sample's candidates are the OSM edges within 45 m (8 nearest).
- A hidden Markov model picks one candidate per sample (Viterbi): emission prefers candidates near
  the sample (sigma 9 m), transition prefers a route through the OSM graph about as long as the gap
  between samples (beta 6 m). Each candidate is a state per direction of travel, and a route may not
  U-turn on the edge it just drove.
- Costs that keep the route plausible: against a one-way street 4x its length (not banned: buses
  have contraflow lanes); service roads 1.5x and a small emission penalty; rail crossovers and
  sidings 40 m extra, so a train keeps to its track; a turn sharper than 120 degrees inside a route
  costs 60 m on a road and is impossible on rails beyond 150 degrees (tight streetcar curves bend
  over 120 degrees at one OSM vertex).
- Roads keep their tunnels and underpasses (Stockton Tunnel, Geary under Fillmore, the Transbay
  bus ramps, all tagged `tunnel`); rails in tunnels are left out.
- Where the chain breaks (no feasible route) it restarts; samples with no candidate keep their GTFS
  position. Out-and-back spurs under 40 m are cut from the result, and so are small loops: where
  the route crosses its own path again within 60 m (round the four corners of a junction of two
  divided streets, say), the loop goes and the crossing stays.
- For the J, N and T, `smoothSurfaceRails` pairs nearby inbound and outbound tracks
  and rounds bends on their shared centreline. It straightens the T on Fourth and
  the N on King only when the matched course stays within 8 m of the straight
  segment. Both clients draw the resulting vehicle lanes continuously, fading
  the rails behind buildings with the same mask as the tunnels.
  The N takes wider curves on the waterfront and eases into the Folsom
  tunnel. After updating these shapes, regenerate the waterfront artwork
  with `art/pilot/CORRIDOR.md` so both carriageways follow the tracks.
- Deterministic: same GTFS and cache, same bytes.

## Results (2026-12-13 build)

Every street shape is now within 2.5 m of its own network (roads for buses, rails for the rest) at
the 95th percentile, and under 1.5% of any line's length is more than 6 m off. Before, the worst were
the 25 (38% of its length more than 6 m from any road), N (21%, mostly the Sunset Tunnel stretch
drawn on the surface), 38 and 38R (14%), TBUS and 91 (13%), 15 (9%), 30 (8%).

## Known gaps

- The cable car lines leave their mapped rails for about 30 m at the Powell & Market turntable,
  where OSM's rails don't reach the turntable stub (up to 10 m off).
- The F's loop at Steuart and Don Chee Way: the curve rails don't share a node with the Steuart
  tracks, so the chain breaks and one corner is joined straight (about 10 m inside the curve).
- Rail lines are matched to one of the two tracks, not the street centreline; the page still keeps
  street vehicles 2 m right of their shape (`STREET_KEEP_RIGHT`), so a cable car or the F is drawn
  about 2 m right of its track.
- The 45's GTFS terminal U-turn on Townsend (140 m out and back) is dropped: its shape starts at the
  terminal heading the way the bus leaves.

## Station outlines and exits

`shared/data/market-stations.json` holds a reviewed snapshot of every underground
station in San Francisco: Embarcadero through Castro, the adjoining Union Square
station, Chinatown, Yerba Buena/Moscone, the four BART stations south of Civic Center, Forest Hill
and West Portal. Each outline lists the `placeIds` it serves. The Market Street map
draws the ones on its corridor and All SF draws them all. After editing the file run
`npm run build:stations`, which places it in the All SF artwork as
`shared/data/city-stations.json` for both clients. Powell and Union Square share one outline through the underground
passage at Ellis and Stockton. The two stops keep their own labels and services.
The outline follows OSM corridor 772827413 to the T platform (772827412)
and continues to the Geary stairs and elevator. Both clients project the same
latitude and longitude pairs into the current map. The source is OpenStreetMap
via Overpass, 2026-12-15 and 2026-12-29 UTC, under the ODbL (see NOTICE.md).

The exits were checked on 2026-12-29 against the entrances BART publishes in its GTFS feed
(`stops.txt`, `location_type` 2), the 511 station maps, SFMTA notices and the NOAA 2025
aerial. Where they disagree with OSM:

- Montgomery A3 and Powell B3 are tagged `access=no` in OSM from their canopy works, which
  are finished. BART lists both.
- Civic Center A3 and Montgomery A1 start at BART's street point. OSM's nodes are the doors
  at the bottom of the stairs, and are kept as landings.
- Civic Center's closed passage west of 8th Street (OSM 775776730, `access=no`) is left out.
- The Hallidie Plaza elevator is left out. The city has decommissioned it.
- The Van Ness northeast stair is OSM node 389458156. It is shown but unconfirmed. SFMTA closed
  it on March 11, 2023 for "up to six months", OSM still has `access=no` with the note "Closed until
  Fall 2023", and no notice says it has reopened. Check it on site.
- Yerba Buena/Moscone's two street elevators (OSM 10280866029 and 10280866030) are 4 m apart and
  share one sign.
- Castro's Harvey Milk Plaza elevator opened in November 2026 and is not in OSM. Its position
  is approximate, from the SFMTA plan linked in its `source`.
- Balboa Park follows the exit letters on the 511 station map. BART's feed gives B2 to the
  elevator instead.

The halls at 16th Street follow OSM's level −1 corridors. 24th Street has the same design on its
511 map and reuses them, moved to its own entrances. The halls between the entrance and the
platforms at the Central Subway stations, Glen Park, Balboa Park, Forest Hill and West Portal
are schematic: the platforms and station building from OSM, joined.

Powell A1 uses the street end of escalator 550618888 and retains the lower
Hallidie Plaza door (7215416042) as its landing. The Church street elevator has
no dedicated OSM node. Its local ID, source and approximate position reference
the Market frontage of building 114621472 at 2100 Market. See the
[city plan, page 21](https://commissions.sfplanning.org/cpcpackets/2019-020070CUA.pdf#page=21)
and [SFMTA elevator inventory](https://www.sfmta.com/travel-updates/muni-metro-elevator-status).

To update an OSM exit, look up its `node` in OpenStreetMap. Keep the street end of the
stairs or elevator anchored there. Keep the mapped exit reference when present and
use `landing` for the other end of a mapped stairway. Check access tags, exclude
private or closed entrances, and group doors that share the same exit at Hallidie
Plaza. The symbols show locations only. They do not indicate current opening hours
or elevator service.

The outline is schematic. It follows the length of mapped platforms and the shape
of level −1 corridors, widened to enclose the illustrated train lanes. Where a
passage is missing, the outline joins the entrance to the hall. It is not a
pedestrian routing graph. To inspect the source geometry, query
`railway=subway_entrance` nodes, `railway=platform` ways, `indoor=corridor` ways
and `highway=steps` ways along Market. Check against the station's exit references
on both sidewalks before refreshing the shared file.
