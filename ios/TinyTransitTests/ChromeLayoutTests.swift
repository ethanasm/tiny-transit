import Foundation
import Testing
@testable import TinyTransit

/// Where the planner goes on each screen, the iPhone Duo's two included. The side safe areas are
/// what the simulators report.
@Suite("Chrome layout")
struct ChromeLayoutTests {
  @Test func theFoldedDuoKeepsTheSheet() {
    // The cover screen: the sensor bar down the right edge leaves 382 points.
    let l = ChromeLayout(screen: CGSize(width: 466, height: 678), safe: .init(leading: 0, trailing: 84), regularWidth: false)
    #expect(!l.docked)
    #expect(l.card == .sheet && !l.floatCard)
    #expect(l.panelWidth == 0)
    #expect(l.mapLeft == 0 && l.mapRight == 382)
  }

  @Test func theUnfoldedDuoDocksWithTheCardInThePanel() {
    // The inner screen: 669 wide clears the 640 breakpoint; half of it is under the 340 floor.
    let l = ChromeLayout(screen: CGSize(width: 669, height: 951), safe: .init(leading: 0, trailing: 0), regularWidth: false)
    #expect(l.docked)
    #expect(l.panelWidth == 340)
    #expect(l.mapLeft == 350 && l.mapRight == 659)
    // 309 points of map is too narrow for a 360-point card beside the slider.
    #expect(l.card == .panel && !l.floatCard)
  }

  @Test func aPhoneInPortraitKeepsTheSheet() {
    let l = ChromeLayout(screen: CGSize(width: 402, height: 874), safe: .init(leading: 0, trailing: 0), regularWidth: false)
    #expect(!l.docked && l.card == .sheet)
    #expect(l.mapLeft == 0 && l.mapRight == 402)
  }

  @Test func aPhoneInLandscapeDocks() {
    let l = ChromeLayout(screen: CGSize(width: 874, height: 402), safe: .init(leading: 62, trailing: 62), regularWidth: false)
    #expect(l.docked)
    #expect(l.panelWidth == 400)
    #expect(l.mapLeft == 472 && l.mapRight == 802)
    #expect(l.card == .panel)
  }

  @Test func aRegularWidthWindowDocksAtAnyWidth() {
    let narrow = ChromeLayout(screen: CGSize(width: 600, height: 900), safe: .init(leading: 0, trailing: 0), regularWidth: true)
    #expect(narrow.docked && narrow.panelWidth == 340 && narrow.card == .panel)
    // A wide iPad window has room for the card over the map.
    let wide = ChromeLayout(screen: CGSize(width: 1194, height: 834), safe: .init(leading: 0, trailing: 0), regularWidth: true)
    #expect(wide.docked && wide.panelWidth == 400)
    #expect(wide.mapLeft == 410 && wide.mapRight == 1184)
    #expect(wide.card == .map && wide.floatCard)
  }

  @Test func thePanelIsHalfTheWindowWithinItsLimits() {
    #expect(ChromeLayout.panelWidth(640) == 340)
    #expect(ChromeLayout.panelWidth(760) == 380)
    #expect(ChromeLayout.panelWidth(1366) == 400)
  }
}

extension ChromeLayoutTests {
  @Test func bookUsesTheActiveFoldAndKeepsControlsClearOfBothMargins() throws {
    let screen = CGSize(width: 951, height: 669)
    let fold = CGRect(x: 466, y: 0, width: 19, height: 669)
    let book = try #require(BookLayout(width: screen.width, division: fold,
                                       margins: .init(top: 0, leading: 10, bottom: 0, trailing: 12)))
    let layout = ChromeLayout(screen: screen, safe: .init(leading: 4, trailing: 8), regularWidth: true, book: book)
    #expect(layout.panelWidth == 432)
    #expect(layout.mapLeft == 497 && layout.mapRight == 933)
    #expect(layout.card == .panel)
    #expect(BookLayout(width: 669, division: CGRect(x: 0, y: 440, width: 669, height: 21), margins: .init()) == nil)
    #expect(BookLayout(width: 540, division: fold, margins: .init()) == nil)
  }

  @Test @MainActor func bookListsChurchAndSharedStationsOnce() throws {
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let stops = rail.bookStations()
    let aligned = rail.aligningStops().stops
    #expect(stops.allSatisfy { aligned.contains($0.platform) })
    #expect(stops.filter { $0.id == "Church" }.count == 1)
    #expect(stops.filter { $0.id == "Powell" }.count == 1)
    #expect(Set(stops.map(\.id)).count == stops.count)
    let filtered = rail.bookStations(hidden: [.metro, .streetcars])
    #expect(filtered.map(\.id) == stops.map(\.id))
    let powell = try #require(filtered.first { $0.id == "Powell" })
    #expect(powell.lines.contains("Blue"))
    #expect(!powell.lines.contains("N"))
    #expect(filtered.first { $0.id == "Church" }?.lines.isEmpty == true)
  }
}
