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
    #expect(item("osm")?.text == "© OpenStreetMap contributors")
    #expect(item("osm")?.url == URL(string: "https://www.openstreetmap.org/copyright"))
    #expect(item("bart")?.url == URL(string: "https://www.bart.gov"))
  }

  @Test func namesTheSourceOfTheMapImagery() {
    #expect(item("imagery")?.text.contains("Google Earth") == true)
  }
}
