import Foundation
import Testing
@testable import TinyTransit

// The planner logic ported from web/src/ui/ must give the page's answers. `npm run golden` writes
// shared/fixtures/golden/{departures,places,results,strip,following,corridor}.json from the
// TypeScript; a Vitest test fails when they are stale.

private func golden<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
  try Repo.decode(T.self, "shared/fixtures/golden/\(name)")
}

private func close(_ a: Double, _ b: Double, _ tol: Double = 1e-6) -> Bool { a == b || abs(a - b) <= tol }
private func close(_ a: Double?, _ b: Double?) -> Bool {
  switch (a, b) {
  case (nil, nil): true
  case let (a?, b?): (a.isInfinite && b.isInfinite && a.sign == b.sign) || close(a, b)
  default: false
  }
}

private let manifests: [String: MapManifest] = {
  struct M: Decodable { var manifests: [String: MapManifest] }
  return (try? golden(M.self, "projection.json").manifests) ?? [:]
}()

private func fixture(_ name: String) throws -> (staticData: StaticData, snapshot: Snapshot) { try Repo.fixture(name) }

// MARK: - Shapes of the golden files

private struct DeparturesGolden: Decodable {
  struct Case: Decodable {
    var fixture, placeId: String
    var now: Double
    var groups: [DepartureGroup]
    var labels: [String]
    /// Made-up runs that stand in for the fixture's own trips, for rules the snapshots do not exercise.
    var trips: [TripPrediction]?
  }
  struct InView: Decodable {
    var fixture: String
    var lat, lon: Double
    var currentId, placeId: String?
  }
  var cases: [Case]
  var inView: [InView]
}

private struct PlacesGolden: Decodable {
  struct Listed: Decodable {
    var id: String
    var s: Double?
  }
  struct Search: Decodable {
    var query: String
    var ids: [String]
  }
  struct Ride: Decodable {
    var originId: String
    var now: Double
    var minutes: [String: Int]
  }
  struct Case: Decodable {
    var fixture, manifest: String
    var market, off: [Listed]
    var badges: [String: [PlaceBadge]]
    var search: [Search]
    var ride: [Ride]
  }
  var cases: [Case]
}

private struct ResultsGolden: Decodable {
  struct Row: Decodable {
    var fixture: String
    var option: TripOption
    var fresh: Freshness?
    var `where`: String
    var fixAge: Double
    var stopsAway: Int?
    var now: Double
    var row: ResultRow
  }
  struct List: Decodable {
    var fixture, origin, dest, title, note, noteWalk: String
    var modes: [RowMode]
    var chips: [ModeChip]
  }
  struct Short: Decodable {
    var `where`: String
    var stopsAway: Int?
    var text: String
  }
  struct Before: Decodable {
    var fixture, tripId, stopId: String
    var now: Double
    var count: Int?
  }
  struct Clock: Decodable {
    var t: Double
    var text: String
  }
  struct Age: Decodable {
    var seconds: Double
    var text: String
  }
  struct Described: Decodable {
    var fixture, manifest, vehicleId, text: String
  }
  var rows: [Row]
  var lists: [List]
  var described: [Described]
  var shortWhere: [Short]
  var stopsBefore: [Before]
  var clock: [Clock]
  var age: [Age]
}

private struct StripGolden: Decodable {
  struct S: Decodable {
    var key: String
    var stops: [StripStop]
    var span: [Double]
    var at: [Double]
  }
  struct Token: Decodable {
    var vehicleId: String
    var at: StripPosition?
  }
  struct Case: Decodable {
    var fixture, manifest, line, origin, dest: String
    var agency: Agency
    var strip: S?
    var tokens: [Token]
  }
  struct Name: Decodable { var name, short: String }
  struct Spread: Decodable {
    var xs: [Double]
    var gap, lo, hi: Double
    var widths: [Double]?
    var out: [Double]
  }
  var cases: [Case]
  var names: [Name]
  var spreads: [Spread]
}

private struct FollowingGolden: Decodable {
  struct Case: Decodable {
    var fixture: String
    var option: TripOption
    var route: [RouteStop]
    var keepTrip: Bool
    var now: Double
    var model: FollowModel
  }
  var cases: [Case]
}

private struct CorridorGolden: Decodable {
  struct C: Decodable {
    var pts: [P]
    var cum: [Double]
    var length: Double
    var stations: [CorridorStation]
  }
  struct P: Decodable { var x, y: Double }
  struct Point: Decodable {
    var s: Double
    var p: P
  }
  struct Probe: Decodable { var x, y, s, offset: Double }
  struct Rect: Decodable { var x0, y0, x1, y1: Double? }
  struct Step: Decodable {
    var s: Double
    var dir: Int
    var to: Double
  }
  struct Worth: Decodable { var hidden, shown: Bool }
  struct Camera: Decodable {
    var scale, width, height, top, bottom: Double
    /// The drawn part the camera is held to: [x0, y0, x1, y1] each, top to bottom.
    var bands: [[Double]]
    var rect: Rect
    var range: CorridorRange?
    var worth: Worth
    var steps: [Step]
  }
  struct Labels: Decodable {
    var gap: Double
    var shown: [String]
  }
  struct Case: Decodable {
    var fixture, manifest: String
    var corridor: C?
    var points: [Point]?
    var probes: [Probe]?
    var cameras: [Camera]?
    var labels: [Labels]?
  }
  var cases: [Case]
}

/// A camera with only what the slider maths reads, as the golden file describes it.
private struct PlainCamera: CorridorCamera {
  var scale, width, height: Double
  var insets: MapCamera.Insets
  var bands: [Band]
  var centre: Pt
  var openMiddle: Pt { Pt(x: width / 2, y: (insets.top + height - insets.bottom) / 2) }
  func toImage(_ s: Pt) -> Pt {
    let ox = openMiddle.x - centre.x * scale
    let oy = openMiddle.y - centre.y * scale
    return Pt(x: (s.x - ox) / scale, y: (s.y - oy) / scale)
  }
}

@Suite("Planner parity with the TypeScript")
struct PlannerGoldenTests {
  @Test func departuresMatch() throws {
    let g = try golden(DeparturesGolden.self, "departures.json")
    let fx = ["recorded": try fixture("recorded"), "sample": try fixture("sample")]
    #expect(g.cases.filter { !$0.groups.isEmpty }.count > 20)
    #expect(g.cases.filter { $0.trips != nil }.count >= 7)
    for c in g.cases {
      let f = try #require(fx[c.fixture])
      var snapshot = f.snapshot
      if let trips = c.trips { snapshot.trips = trips }
      let got = departures(snapshot: snapshot, staticData: f.staticData, placeId: c.placeId, now: c.now)
      #expect(got == c.groups, "\(c.fixture) \(c.placeId) at \(c.now)")
      #expect(got.flatMap { $0.rows.map { departureLabel($0, now: c.now) } } == c.labels, "\(c.placeId) labels")
    }
    for c in g.inView {
      let places = try #require(fx[c.fixture]).staticData.places
      let current = places.first { $0.id == c.currentId }
      #expect(placeInView(places, at: LatLon(lat: c.lat, lon: c.lon), current: current)?.id == c.placeId, "\(c.lat),\(c.lon) from \(c.currentId ?? "-")")
    }
  }

  @Test func placesMatch() throws {
    let g = try golden(PlacesGolden.self, "places.json")
    for c in g.cases {
      let f = try fixture(c.fixture)
      let m = try #require(manifests[c.manifest])
      let list = placeList(f.staticData, m)
      #expect(list.market.map(\.id) == c.market.map(\.id), "\(c.fixture) market order")
      #expect(zip(list.market, c.market).allSatisfy { close($0.s, $1.s ?? .nan) })
      #expect(list.off.map(\.id) == c.off.map(\.id), "\(c.fixture) off-Market order")
      #expect(zip(list.off, c.off).allSatisfy { close($0.s.isFinite ? $0.s : nil, $1.s) })
      for p in f.staticData.places {
        #expect(placeBadges(p, lines: f.staticData.lines) == c.badges[p.id], "\(p.id) badges")
      }
      for s in c.search {
        #expect(searchPlaces(s.query, f.staticData.places).map(\.id) == s.ids, "search \"\(s.query)\"")
      }
      for r in c.ride {
        #expect(rideMinutes(f.snapshot, originId: r.originId, now: r.now) == r.minutes, "ride from \(r.originId)")
      }
    }
  }

  @Test func resultRowsMatch() throws {
    let g = try golden(ResultsGolden.self, "results.json")
    let fx = ["recorded": try fixture("recorded"), "sample": try fixture("sample")]
    #expect(g.rows.count > 300)
    for c in g.rows {
      let f = try #require(fx[c.fixture])
      let line = f.staticData.lines.first { $0.agency == c.option.agency && $0.line == c.option.line }
      let got = rowModel(c.option, RowInput(line: line, fresh: c.fresh, whereText: c.where, fixAge: c.fixAge, stopsAway: c.stopsAway, now: c.now))
      #expect(got == c.row, "\(c.option.tripId) \(c.fresh?.rawValue ?? "none")")
    }
    for l in g.lists {
      let f = try #require(fx[l.fixture])
      let options = try tripOptions(snapshot: f.snapshot, staticData: f.staticData, origin: l.origin, dest: l.dest, now: f.snapshot.generatedAt)
      let dest = try #require(f.staticData.places.first { $0.id == l.dest })
      #expect(resultsTitle(options.count, dest: dest.name) == l.title)
      #expect(resultsNote(options, walkMinutes: nil, origin: "Powell") == l.note)
      #expect(resultsNote(options, walkMinutes: 4, origin: "Powell") == l.noteWalk)
      #expect(modeChips(l.modes) == l.chips, "\(l.origin) to \(l.dest) chips")
    }
    #expect(g.described.filter { $0.text.contains("between") }.count > 20)
    for c in g.described {
      let f = try #require(fx[c.fixture])
      let geo = MapGeometry(manifest: try #require(manifests[c.manifest]), staticData: f.staticData)
      let v = try #require(f.snapshot.vehicles.first { $0.id == c.vehicleId })
      #expect(describeVehicle(v, next: nil, geometry: geo) == c.text, "\(c.vehicleId)")
    }
    for s in g.shortWhere { #expect(shortWhere(s.where, stopsAway: s.stopsAway) == s.text, "\(s.where) \(String(describing: s.stopsAway))") }
    for b in g.stopsBefore {
      let f = try #require(fx[b.fixture])
      let trip = try #require(f.snapshot.trips.first { $0.tripId == b.tripId })
      #expect(stopsBefore(trip, boardStopId: b.stopId, now: b.now) == b.count)
    }
    for c in g.clock { #expect(clockTime(c.t) == c.text, "\(c.t)") }
    for a in g.age { #expect(ageText(a.seconds) == a.text, "\(a.seconds)") }
  }

  @Test func stripMatches() throws {
    let g = try golden(StripGolden.self, "strip.json")
    let fx = ["recorded": try fixture("recorded"), "sample": try fixture("sample")]
    #expect(g.cases.filter { $0.strip != nil }.count > 50)
    var tokens = 0
    for c in g.cases {
      let f = try #require(fx[c.fixture])
      let m = try #require(manifests[c.manifest])
      let got = buildStrip(f.staticData, m, agency: c.agency, line: c.line, origin: c.origin, dest: c.dest)
      let label = "\(c.agency):\(c.line) \(c.origin) to \(c.dest)"
      guard let want = c.strip else {
        #expect(got == nil, "\(label) should have no strip")
        continue
      }
      let s = try #require(got, "\(label) should have a strip")
      #expect(s.key == want.key && s.stops.map(\.id) == want.stops.map(\.id), "\(label) stops")
      #expect(zip(s.stops, want.stops).allSatisfy { $0.role == $1.role && $0.labelled == $1.labelled && $0.short == $1.short && close($0.x, $1.x) }, "\(label)")
      #expect(zip(s.span, want.span).allSatisfy { close($0, $1) } && zip(s.at, want.at).allSatisfy { close($0, $1) }, "\(label) span")
      for t in c.tokens {
        let v = try #require(f.snapshot.vehicles.first { $0.id == t.vehicleId })
        let at = stripX(s, v, m)
        #expect(at?.beyond == t.at?.beyond && close(at?.x, t.at?.x), "\(label) \(t.vehicleId)")
        tokens += 1
      }
    }
    #expect(tokens > 200)
    for n in g.names { #expect(shortName(n.name) == n.short) }
    for c in g.spreads {
      let got = spread(c.xs, gap: c.gap, lo: c.lo, hi: c.hi, widths: c.widths)
      #expect(got.count == c.out.count && zip(got, c.out).allSatisfy { close($0, $1) }, "spread \(c.xs)")
    }
  }

  @Test func followingMatches() throws {
    let g = try golden(FollowingGolden.self, "following.json")
    let fx = ["recorded": try fixture("recorded"), "sample": try fixture("sample")]
    #expect(Set(g.cases.map(\.model.phase)).count == 3)
    for c in g.cases {
      let f = try #require(fx[c.fixture])
      let trip = f.snapshot.trips.first { $0.tripId == c.option.tripId }
      #expect(routeFor(c.option, trip: trip, staticData: f.staticData) == c.route, "\(c.option.tripId) route")
      let live = c.keepTrip ? trip.map { t -> TripPrediction in
        var t = t
        t.stops = t.stops.filter { $0.depart >= c.now - 1 }
        return t
      } : nil
      let vehicle = c.option.vehicleId.flatMap { id in f.snapshot.vehicles.first { $0.id == id } }
      let line = f.staticData.lines.first { $0.agency == c.option.agency && $0.line == c.option.line }
      let got = followModel(
        Followed(option: c.option, route: c.route),
        FollowContext(staticData: f.staticData, line: line, trip: live, vehicle: vehicle, fresh: vehicle.map { freshness($0, serverNow: c.now) }, now: c.now))
      var want = c.model
      // Positions are fractions: compare them to a tolerance, everything else exactly.
      #expect(close(got.at?.pos, want.at?.pos), "\(c.option.tripId) at \(c.now) pos")
      want.at?.pos = got.at?.pos ?? 0
      #expect(got == want, "\(c.option.tripId) at \(c.now) keepTrip \(c.keepTrip)")
    }
  }

  @Test func corridorMatches() throws {
    let g = try golden(CorridorGolden.self, "corridor.json")
    for c in g.cases {
      let f = try fixture(c.fixture)
      let m = try #require(manifests[c.manifest])
      let got = buildCorridor(f.staticData, m)
      guard let want = c.corridor else {
        #expect(got == nil)
        continue
      }
      let k = try #require(got)
      #expect(k.track.pts.count == want.pts.count && zip(k.track.pts, want.pts).allSatisfy { close($0.x, $1.x) && close($0.y, $1.y) }, "\(c.manifest) track")
      #expect(close(k.track.length, want.length) && zip(k.track.cum, want.cum).allSatisfy { close($0, $1) })
      #expect(k.stations.map(\.id) == want.stations.map(\.id) && zip(k.stations, want.stations).allSatisfy { close($0.s, $1.s) }, "\(c.manifest) stations")
      for p in c.points ?? [] {
        let q = k.track.pointAt(p.s)
        #expect(close(q.x, p.p.x) && close(q.y, p.p.y))
      }
      for p in c.probes ?? [] {
        let l = k.track.locate(Pt(x: p.x, y: p.y))
        #expect(close(l.s, p.s) && close(l.offset, p.offset), "probe \(p.x),\(p.y)")
      }
      for cam in c.cameras ?? [] {
        let camera = PlainCamera(
          scale: cam.scale, width: cam.width, height: cam.height, insets: .init(top: cam.top, bottom: cam.bottom),
          bands: cam.bands.map { Band(x0: $0[0], y0: $0[1], x1: $0[2], y1: $0[3]) }, centre: k.track.pointAt(k.track.length / 2))
        let r = centrableRect(camera)
        #expect(close(r.x0, cam.rect.x0 ?? -.infinity) && close(r.x1, cam.rect.x1 ?? .infinity), "rect x at \(cam.scale)")
        #expect(close(r.y0, cam.rect.y0 ?? -.infinity) && close(r.y1, cam.rect.y1 ?? .infinity), "rect y at \(cam.scale)")
        let range = reachableRange(k, camera)
        #expect(close(range?.lo, cam.range?.lo) && close(range?.hi, cam.range?.hi), "range at \(cam.scale)")
        #expect(sliderWorthShowing(range, camera, shownNow: false) == cam.worth.hidden, "worth showing at \(cam.scale)")
        #expect(sliderWorthShowing(range, camera, shownNow: true) == cam.worth.shown, "worth keeping at \(cam.scale)")
        if let range {
          for s in cam.steps { #expect(close(stepStation(k.stations, range, s.s, s.dir), s.to), "step from \(s.s) by \(s.dir)") }
        }
      }
      for l in c.labels ?? [] {
        let shown = fitLabels(k.stations.enumerated().map { (id: $1.id, y: 20 + Double($0) * 22) }, minGap: l.gap)
        #expect(shown.sorted() == l.shown, "labels at gap \(l.gap)")
      }
    }
  }
}
