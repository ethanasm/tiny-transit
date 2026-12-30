import Foundation
import Testing
@testable import TinyTransit

/// The wording is required by the data and art licences; these keep an edit from dropping it.
struct CreditsTests {
  private func item(_ id: String) -> Credits.Item? { Credits.items.first { $0.id == id } }

  @Test func credits511AsItsTermsAsk() {
    #expect(item("511")?.text == "Data provided by 511.org")
    #expect(item("511")?.url == URL(string: "https://511.org"))
    #expect(Credits.cornerText == "Powered by 511.org")
    #expect(Credits.cornerURL == URL(string: "https://511.org"))
  }

  @Test func creditsOpenStreetMapAndLinksBackToBART() {
    #expect(Credits.mapText == "© OpenStreetMap")
    #expect(Credits.mapURL == URL(string: "https://www.openstreetmap.org/copyright"))
    #expect(item("osm")?.text == "© OpenStreetMap contributors")
    #expect(item("osm")?.url == URL(string: "https://www.openstreetmap.org/copyright"))
    #expect(item("bart")?.url == URL(string: "https://www.bart.gov"))
  }

  @Test func givesTheNoticeThatSFMTAsLicenseAsksFor() {
    #expect(Credits.sfmtaNotice.hasPrefix("Reproduced with permission granted by the City and County of San Francisco. The information has been provided by means of a nonexclusive, limited, and revocable license granted by the City and County of San Francisco.\n"))
    #expect(Credits.sfmtaNotice.contains("does not guarantee the accuracy"))
  }

  @Test func creditsTheBundledMap() {
    #expect(item("lidar")?.text == "USGS 3DEP")
    #expect(item("city")?.text == "DataSF")
    #expect(item("city")?.what == "Streets, parks and parcels")
    #expect(item("noaa")?.text == "NOAA National Geodetic Survey")
    #expect(item("noaa")?.url == URL(string: "https://www.fisheries.noaa.gov/inport/item/75476"))
    #expect(item("usda")?.text == "USDA-FSA Aerial Photography Field Office")
    #expect(item("usda")?.url == URL(string: "https://www.fisheries.noaa.gov/inport/item/70527"))
    #expect(item("census")?.text == "U.S. Census Bureau")
    #expect(item("terrain")?.text == "Mapzen Terrain Tiles")
    // Tilezen, which made the elevation tiles, asks for both.
    #expect(item("terrain")?.what == "Elevation, from USGS and NOAA")
    #expect(item("notice")?.url?.lastPathComponent == "NOTICE.md")
    #expect(item("sfmta")?.text == "SFMTA")
    #expect(item("caltrain")?.text == "Caltrain")
    #expect(Set(Credits.items.map(\.id)) == ["511", "bart", "osm", "lidar", "city", "noaa", "usda", "terrain", "sfmta", "caltrain", "ggt", "samtrans", "census", "notice"])
  }
}
