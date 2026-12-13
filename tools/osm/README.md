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

3,827 lanes: 1,620 street lanes (231 transit-only) and 2,207 connectors; 178 exit lanes; 133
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
