import SwiftUI

/// Data and map credits for the sources bundled in this build.
///
/// The corner line stays on the map because 511's terms (Data Disseminator Agreement, 5.b) want
/// "Powered by 511.org", with a link, next to the data. The rest sit one tap away.
enum Credits {
  struct Item: Identifiable, Sendable {
    let id: String
    /// What the credit covers, as a short label.
    let what: String
    /// The credit as it must read.
    let text: String
    let url: URL?
  }

  static let items = [
    Item(id: "511", what: "Routes, stops and positions", text: "Data provided by 511.org", url: URL(string: "https://511.org")),
    Item(id: "bart", what: "BART arrivals", text: "Real-time data from BART", url: URL(string: "https://www.bart.gov")),
    Item(id: "sfmta", what: "Muni routes and stops", text: "SFMTA", url: URL(string: "https://www.sfmta.com/reports/gtfs-transit-data")),
    Item(id: "caltrain", what: "Peninsula rail", text: "Caltrain", url: URL(string: "https://www.caltrain.com/developer-resources")),
    Item(id: "ggt", what: "Regional bus routes", text: "Golden Gate Transit", url: URL(string: "https://www.goldengate.org/bus/")),
    Item(id: "samtrans", what: "Regional bus routes", text: "SamTrans", url: URL(string: "https://www.samtrans.com/developer")),
    Item(id: "census", what: "Regional boundaries", text: "U.S. Census Bureau", url: URL(string: "https://www.census.gov/geographies/mapping-files.html")),
    Item(id: "terrain", what: "Elevation, from USGS and NOAA", text: "Mapzen Terrain Tiles", url: URL(string: "https://registry.opendata.aws/terrain-tiles/")),
    Item(
      id: "osm", what: "Lanes and stations", text: "© OpenStreetMap contributors",
      url: URL(string: "https://www.openstreetmap.org/copyright")),
    Item(id: "lidar", what: "LiDAR buildings", text: "USGS 3DEP", url: URL(string: "https://www.usgs.gov/3d-elevation-program")),
    Item(id: "city", what: "Streets, parks and parcels", text: "DataSF", url: URL(string: "https://data.sf.gov/")),
    Item(id: "noaa", what: "Aerial imagery (2025)", text: "NOAA National Geodetic Survey",
         url: URL(string: "https://www.fisheries.noaa.gov/inport/item/75476")),
    Item(id: "usda", what: "Aerial imagery (2022)", text: "USDA-FSA Aerial Photography Field Office",
         url: URL(string: "https://www.fisheries.noaa.gov/inport/item/70527")),
    Item(id: "notice", what: "Sources and licenses", text: "Third-party notices",
         url: URL(string: "https://github.com/ethanasm/tiny-transit/blob/main/NOTICE.md")),
  ]

  /// The always-visible credit beside the map.
  static let cornerText = "Powered by 511.org"
  static let cornerURL = URL(string: "https://511.org")!
  /// OpenStreetMap wants its credit readable without a tap on any map drawn from its data.
  static let mapText = "© OpenStreetMap"
  static let mapURL = URL(string: "https://www.openstreetmap.org/copyright")!

  /// The notice that SFMTA's Transit Data License Agreement (section 12) wants, and the disclaimer
  /// that comes with it (section 4). Our copy comes through 511, but the data is SFMTA's. Also in NOTICE.md.
  static let sfmtaNotice = """
    Reproduced with permission granted by the City and County of San Francisco. The information has been provided by means of a nonexclusive, limited, and revocable license granted by the City and County of San Francisco.

    The City and County of San Francisco does not guarantee the accuracy, adequacy, completeness or usefulness of any information. The City and County of San Francisco provides this information "as is," without warranty of any kind, express or implied, including but not limited to warranties of merchantability or fitness for a particular purpose, and assumes no responsibility for anyone's use of the information.
    """

  static let notAffiliated = "Tiny Transit is an independent project, not affiliated with BART, SFMTA, Caltrain, Golden Gate Transit, SamTrans or 511.org."
}

/// The small line over the map: the 511 and OpenStreetMap credits, and Credits for the full list. It
/// is also at the end of a sheet's list, for when the sheet covers the map.
struct CreditsLine: View {
  var floats = true
  /// Only the names that the sources want on the map. The full list is also under the map menu and the account.
  var short = false
  let showAll: () -> Void

  var body: some View {
    if floats {
      line.font(.system(size: 13, weight: .semibold)).padding(.horizontal, 11).frame(height: 28).floating(Capsule())
    } else {
      line.font(.system(size: 13, weight: .medium)).frame(maxWidth: .infinity, minHeight: 44)
    }
  }

  private var line: some View {
    HStack(spacing: 5) {
      Link(destination: Credits.cornerURL) { tall(Text(Credits.cornerText)) }
        .foregroundStyle(Theme.muted)
        .padding(.vertical, -11)
      dot
      Link(destination: Credits.mapURL) { tall(Text(Credits.mapText)) }
        .foregroundStyle(Theme.muted)
        .padding(.vertical, -11)
      if !short {
        dot
        Button(action: showAll) { tall(Text("Credits").fontWeight(.bold)) }
          .foregroundStyle(Theme.text)
          .accessibilityLabel("Data and map credits")
          .padding(.vertical, -11)
      }
    }
    .buttonStyle(.plain)
    .lineLimit(1)
    .minimumScaleFactor(0.8)
  }

  private var dot: some View { Text("·").foregroundStyle(Theme.muted).accessibilityHidden(true) }

  /// The drawn line is 28 points tall: each label takes a 44-point tap target, and the negative
  /// padding at the call site keeps the line from growing.
  private func tall(_ label: Text) -> some View {
    label.padding(.vertical, 11).contentShape(Rectangle())
  }
}

/// The full list, for the account page and the sheet behind the line on the map.
struct CreditsView: View {
  var body: some View {
    Form {
      Section {
        ForEach(Credits.items) { item in
          VStack(alignment: .leading, spacing: 2) {
            Text(item.what)
              .font(.system(size: 12, weight: .semibold))
              .foregroundStyle(Theme.muted)
            if let url = item.url {
              Link(destination: url) {
                HStack(spacing: 4) {
                  Text(item.text)
                  Image(systemName: "arrow.up.right").font(.system(size: 11, weight: .semibold))
                }
              }
              .foregroundStyle(Theme.link)
              .accessibilityHint("Opens \(url.host() ?? "the website") in Safari")
            } else {
              Text(item.text).foregroundStyle(Theme.text)
            }
          }
          .font(.system(size: 15, weight: .medium))
          .padding(.vertical, 2)
        }
      } footer: {
        Text(Credits.notAffiliated)
      }
      Section("Muni routes and stops") {
        Text(Credits.sfmtaNotice)
          .font(.system(size: 13))
          .foregroundStyle(Theme.muted)
          .padding(.vertical, 2)
      }
      Section("Software") {
        Link("RevenueCat SDK, © 2024 RevenueCat, Inc., MIT License", destination: URL(string: "https://github.com/RevenueCat/purchases-ios/blob/main/LICENSE")!)
          .font(.system(size: 13))
      }
    }
    .navigationTitle("Data and map credits")
    .navigationBarTitleDisplayMode(.inline)
  }
}

/// `CreditsView` on its own, opened from the corner line.
struct CreditsSheet: View {
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      CreditsView()
        .toolbar {
          ToolbarItem(placement: .confirmationAction) {
            Button("Done") { dismiss() }
          }
        }
    }
    .presentationDetents([.medium, .large])
  }
}
