import Foundation
import Testing
@testable import TinyTransit

/// Where the planner goes on each screen, the iPhone Duo's two included. The side safe areas are
/// what the simulators report.
@Suite("Chrome layout")
struct ChromeLayoutTests {
  @Test func aPhoneInPortraitHasTheSheet() {
    let l = ChromeLayout(screen: CGSize(width: 402, height: 874), safe: .init(leading: 0, trailing: 0))
    #expect(!l.docked && l.sheetWidth == nil)
    #expect(l.mapLeft == 0 && l.mapRight == 402)
  }

  @Test func theFoldedDuoHasTheSheet() {
    // The cover screen: the sensor bar down the right edge leaves 382 points.
    let l = ChromeLayout(screen: CGSize(width: 466, height: 678), safe: .init(leading: 0, trailing: 84))
    #expect(!l.docked && l.sheetWidth == nil && l.mapRight == 382)
  }

  @Test func theUnfoldedDuoUprightHasANarrowSheet() {
    let l = ChromeLayout(screen: CGSize(width: 669, height: 951), safe: .init(leading: 0, trailing: 0))
    #expect(!l.docked && l.sheetWidth == 480)
  }

  @Test func aPhoneInLandscapeHasAPanel() {
    let l = ChromeLayout(screen: CGSize(width: 874, height: 402), safe: .init(leading: 62, trailing: 62))
    #expect(l.docked && l.panelLeft == 74 && l.panelWidth == 360)
    #expect(l.mapLeft == 434 && l.mapRight == 812)
  }

  @Test func aWideWindowHasAWiderPanel() {
    let l = ChromeLayout(screen: CGSize(width: 951, height: 669), safe: .init(leading: 0, trailing: 0))
    #expect(l.docked && l.panelWidth == 390 && l.margin == 16 && l.mapLeft == 406)
  }
}

extension ChromeLayoutTests {
  @Test func aBookUsesTheActiveFoldAndKeepsControlsClearOfBothMargins() throws {
    let screen = CGSize(width: 951, height: 669)
    let fold = CGRect(x: 466, y: 0, width: 19, height: 669)
    let book = try #require(BookLayout(width: screen.width, division: fold,
                                       margins: .init(top: 0, leading: 10, bottom: 0, trailing: 12)))
    let layout = ChromeLayout(screen: screen, safe: .init(leading: 4, trailing: 8), book: book)
    #expect(layout.docked && layout.panelLeft == 4 && layout.panelWidth == 452)
    #expect(layout.mapLeft == 497 && layout.mapRight == 943)
    #expect(BookLayout(width: 669, division: CGRect(x: 0, y: 440, width: 669, height: 21), margins: .init()) == nil)
    #expect(BookLayout(width: 540, division: fold, margins: .init()) == nil)
  }

  @Test @MainActor func theListHasChurchAndSharedStationsOnce() throws {
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let stops = rail.stations()
    let aligned = rail.aligningStops().stops
    #expect(stops.allSatisfy { aligned.contains($0.platform) })
    #expect(stops.filter { $0.id == "Church" }.count == 1)
    #expect(stops.filter { $0.id == "Powell" }.count == 1)
    #expect(Set(stops.map(\.id)).count == stops.count)
    let filtered = rail.stations(hidden: [.metro, .streetcars])
    #expect(filtered.map(\.id) == stops.map(\.id))
    let powell = try #require(filtered.first { $0.id == "Powell" })
    #expect(powell.lines.contains("Blue"))
    #expect(!powell.lines.contains("N"))
    #expect(filtered.first { $0.id == "Church" }?.lines.isEmpty == true)
  }
}
