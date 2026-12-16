import Foundation
import Testing

@testable import TinyTransit

/// The opening view on the shipped art (Logic/Opening.swift, a port of web/src/map/opening.ts).
struct OpeningTests {
  private let m: MapManifest
  private let bands: [Band]
  private let places: [Place]

  init() throws {
    let m = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let extent = (try? Repo.data("web/public/lidar/extent.json")).flatMap { parseExtent($0, width: m.width, height: m.height) }
    self.m = m
    bands = bandsOf(extent, width: m.width, height: m.height)
    places = try Repo.recordedStatic.places
  }

  @Test func framesEmbarcaderoAndTheFerryBuildingTogether() throws {
    let o = openingView(m, bands, places)
    let station = project(m, try #require(o.station))
    let building = project(m, ferryBuilding)
    let span = try #require(o.span)
    let top = o.centre.y - span / 2
    #expect(abs((station.y - top) / span - 0.38) < 1e-6)
    #expect(abs((building.y - top) / span - 0.88) < 1e-6)
    #expect(abs(o.centre.x - building.x) < 1e-6)
  }

  @Test func withoutAStationFramesTheFerryBuildingBetweenTheFootOfMarketAndTheBay() throws {
    let o = openingView(m, bands, [])
    let fb = project(m, ferryBuilding)
    let span = try #require(o.span, "the shipped art covers the Ferry Building")
    #expect(abs(o.centre.x - fb.x) < 1e-6)
    let y0 = o.centre.y - span / 2
    let y1 = o.centre.y + span / 2
    #expect(fb.y > y0 + 300 && fb.y < y1 - 300)
    // About 250 m of ground, top to bottom, as on the page.
    let metres = span / (m.pxPerMetre * 0.5.squareRoot())
    #expect(metres > 200 && metres < 320)
  }

  @Test func goesWithEmbarcaderosDepartures() {
    #expect(openingView(m, bands, places).station?.id == "embarcadero")
    #expect(openingView(m, bands, places.filter { !$0.station }).station == nil)
  }

  @Test func whenTheMapStopsShortOfTheBuildingItOpensOnTheStation() throws {
    let o = openingView(m, bands, places)
    let st = project(m, try #require(o.station))
    let fb = project(m, ferryBuilding)
    #expect(st.y < fb.y)
    // A map that ends between the station and the building.
    let short = [Band(x0: 0, y0: 0, x1: m.width, y1: (st.y + fb.y) / 2)]
    let s = openingView(m, short, places)
    #expect(s.span == nil && s.hold == nil)
    #expect(s.station?.id == "embarcadero")
    #expect(s.centre == st)
    #expect(!inOpeningHold(s, s.centre), "an opening with no frame of its own is left by any move")
    // With no station either: the nearest drawn point to the building.
    let none = openingView(m, short, [])
    #expect(none.station == nil && none.span == nil)
    #expect(none.centre.y == short[0].y1 && abs(none.centre.x - fb.x) < 1e-6)
  }

  @Test func theHoldEndsAtTheStationGoingUpMarket() throws {
    let o = openingView(m, bands, places)
    let half = try #require(o.span) / 2
    let st = project(m, try #require(o.station))
    #expect(st.y > o.centre.y - half && st.y < o.centre.y)
    #expect(o.hold == ImageRect(x0: o.centre.x - half, y0: st.y, x1: o.centre.x + half, y1: o.centre.y + half))
    #expect(inOpeningHold(o, o.centre))
    for (dx, dy) in [(1.0, 0.0), (-1, 0), (0, 1)] {
      #expect(inOpeningHold(o, Pt(x: o.centre.x + dx * (half - 1), y: o.centre.y + dy * (half - 1))))
      #expect(!inOpeningHold(o, Pt(x: o.centre.x + dx * (half + 1), y: o.centre.y + dy * (half + 1))))
    }
    #expect(inOpeningHold(o, Pt(x: o.centre.x, y: st.y + 1)))
    #expect(!inOpeningHold(o, Pt(x: o.centre.x, y: st.y - 1)))
  }

  @Test func theFrameFitsTheSpaceAboveTheSheetAtHalfHeight() throws {
    let o = openingView(m, bands, places)
    let span = try #require(o.span)
    let s = try #require(openingScale(o, height: 844, top: 110, docked: false, usual: 0.8))
    #expect(abs(s * span - (844 / 2 - 110 - Opening.creditsHeight) * 0.94) < 1e-9)
    #expect(s < 0.8)
    // Never closer than the usual zoom; docked, the whole height below the top inset.
    #expect(openingScale(o, height: 100_000, top: 0, docked: false, usual: 0.8) == 0.8)
    #expect(abs(try #require(openingScale(o, height: 1000, top: 24, docked: true, usual: 0.8)) * span - 976 * 0.94) < 1e-9)
    let short = openingView(m, [Band(x0: 0, y0: 0, x1: m.width, y1: 1000)], places)
    #expect(openingScale(short, height: 844, top: 110, docked: false, usual: 0.8) == nil)
  }
}
