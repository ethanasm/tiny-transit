import SwiftUI

/// Data and map credits. Their wording lives here and nowhere else in the app: when the Google
/// Earth art is replaced, change the `imagery` entry and nothing more. The web page keeps the same
/// list in `web/src/ui/credits.ts`.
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

  static let items: [Item] = [
    Item(id: "511", what: "Muni and schedules", text: "Data provided by 511.org", url: URL(string: "https://511.org")),
    Item(id: "bart", what: "BART arrivals", text: "Real-time data from BART", url: URL(string: "https://www.bart.gov")),
    Item(
      id: "osm", what: "Street lanes", text: "© OpenStreetMap contributors",
      url: URL(string: "https://www.openstreetmap.org/copyright")),
    Item(id: "imagery", what: "Map imagery", text: "Derived from Google Earth", url: nil),
  ]

  /// The always-visible credit beside the map.
  static let cornerText = "Powered by 511.org"
  static let cornerURL = URL(string: "https://511.org")!

  static let notAffiliated = "Tiny Transit is an independent project, not affiliated with BART, SFMTA or 511.org."
}

/// The small line in the map's bottom-left corner: the 511 credit, and Credits for the full list.
struct CreditsLine: View {
  let showAll: () -> Void

  var body: some View {
    HStack(spacing: 5) {
      Link(destination: Credits.cornerURL) { tall(Text(Credits.cornerText)) }
        .foregroundStyle(Theme.muted)
        .padding(.vertical, -11)
      Text("·").foregroundStyle(Color(red: 0xa3 / 255, green: 0xa9 / 255, blue: 0xb5 / 255))
        .accessibilityHidden(true)
      Button(action: showAll) { tall(Text("Credits").fontWeight(.bold)) }
        .foregroundStyle(Theme.text)
        .accessibilityLabel("Data and map credits")
        .padding(.vertical, -11)
    }
    .buttonStyle(.plain)
    .font(.system(size: 10.5, weight: .semibold))
    .lineLimit(1)
    .padding(.horizontal, 9)
    .frame(height: 22)
    .background(.white.opacity(0.86), in: Capsule())
    .shadow(color: .black.opacity(0.22), radius: 2, y: 1)
  }

  /// The drawn line is 22 points tall: each label takes a 44-point tap target, and the negative
  /// padding at the call site keeps the line from growing.
  private func tall(_ label: Text) -> some View {
    label.padding(.vertical, 11).contentShape(Rectangle())
  }
}

/// The full list, for the Settings screen and the sheet behind the corner line.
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
              .foregroundStyle(Theme.blue)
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
