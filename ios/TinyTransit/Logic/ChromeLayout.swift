// Where the planner goes for a window: a bottom sheet over the map, or a docked side panel with
// the vehicle card in the panel or floating over the map. The page's breakpoint is 960 px; the
// app's is 640 points, so landscape phones and the iPhone Duo's inner screen dock while the Duo's
// folded screen (382 points inside its sensor bar) and portrait phones keep the sheet.
import Foundation

struct ChromeLayout: Sendable, Equatable {
  /// The window's safe area at the sides, in points: the docked panel and the map's edges sit
  /// inside it. (The top and bottom only place chrome, which ContentView does.)
  struct Insets: Sendable, Equatable {
    var leading: Double
    var trailing: Double
  }

  enum CardPlace: Sendable, Equatable {
    /// In the bottom sheet, in place of the planner.
    case sheet
    /// In the docked panel, in place of the planner.
    case panel
    /// Floating over the map beside the docked panel.
    case map
  }

  /// At this window width and wider the planner docks beside the map.
  static let dockWidth = 640.0
  /// Between the docked panel, the floating card and the window's safe edges.
  static let margin = 10.0
  /// The floating card's width.
  static let cardWidth = 360.0
  /// The map beside the panel must be this wide to float the card: the card, the slider beside
  /// it and the gaps.
  static let floatCardMap = 460.0

  let docked: Bool
  /// The docked panel's width; 0 with the sheet.
  let panelWidth: Double
  /// The open map's left and right edges: beside the panel when docked, the safe area otherwise.
  let mapLeft: Double
  let mapRight: Double
  let card: CardPlace

  var floatCard: Bool { card == .map }

  init(screen: CGSize, safe: Insets, regularWidth: Bool, book: BookLayout? = nil) {
    let width = Double(screen.width)
    docked = regularWidth || width >= Self.dockWidth
    if let book {
      panelWidth = book.panelEnd - safe.leading - 2 * Self.margin
      mapLeft = book.mapStart
      mapRight = width - safe.trailing - Self.margin
      card = .panel
    } else if docked {
      panelWidth = Self.panelWidth(width)
      mapLeft = safe.leading + Self.margin + panelWidth
      mapRight = width - safe.trailing - Self.margin
      card = mapRight - mapLeft >= Self.floatCardMap ? .map : .panel
    } else {
      panelWidth = 0
      mapLeft = safe.leading
      mapRight = width - safe.trailing
      card = .sheet
    }
  }

  /// Half the window, at least 340 points so result rows keep their ride time, at most the
  /// page's 400.
  static func panelWidth(_ width: Double) -> Double { min(400, max(340, width * 0.5)) }
}
