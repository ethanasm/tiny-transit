// Where the sheet goes for a window: on the bottom edge, or as a panel beside the map in a window
// that is wider than it is tall. The rules are the website's too.
import Foundation

struct ChromeLayout: Sendable, Equatable {
  /// The window's safe area at the sides, in points.
  struct Insets: Sendable, Equatable {
    var leading: Double
    var trailing: Double
  }

  /// A window lower than this is a phone on its side.
  static let low = 500.0
  /// The widest the sheet gets on the bottom edge.
  static let widestSheet = 480.0

  let docked: Bool
  /// The panel's left edge, width, corners and gap to the window's edges.
  let panelLeft: Double
  let panelWidth: Double
  let corner: Double
  let margin: Double
  /// The sheet's width in a window that is wider than one needs; nil for the full width.
  let sheetWidth: Double?
  /// The open map's left and right edges.
  let mapLeft: Double
  let mapRight: Double

  init(screen: CGSize, safe: Insets, book: BookLayout? = nil) {
    let width = Double(screen.width)
    mapRight = width - safe.trailing
    if let book {
      // The leading page is the panel, with no map behind it.
      (docked, panelLeft, corner, margin) = (true, safe.leading, 0, 0)
      panelWidth = book.panelEnd - safe.leading
      sheetWidth = nil
      mapLeft = book.mapStart
    } else if width > screen.height, width >= 640 {
      let isLow = screen.height < Self.low
      (docked, corner, margin) = (true, 24, isLow ? 12 : 16)
      panelLeft = safe.leading + margin
      panelWidth = isLow ? 360 : 390
      sheetWidth = nil
      mapLeft = panelLeft + panelWidth
    } else {
      (docked, panelLeft, panelWidth, corner, margin) = (false, 0, 0, 30, 0)
      sheetWidth = width >= 600 ? Self.widestSheet : nil
      mapLeft = safe.leading
    }
  }
}
