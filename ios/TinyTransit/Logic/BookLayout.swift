import SwiftUI

/// The system reserves the fold only while it divides the window. A wide
/// phone, a flat Duo and a horizontal tabletop fold keep their usual layouts.
struct BookLayout: Equatable {
  let panelEnd: CGFloat
  let mapStart: CGFloat

  /// The new home's page beside the map, with no fold between them.
  init(page: CGFloat) { (panelEnd, mapStart) = (page, page) }

  init?(width: CGFloat, division: CGRect, margins: EdgeInsets) {
    let left = division.minX - margins.leading
    let right = division.maxX + margins.trailing
    guard division.height > division.width, left >= 320, width - right >= 320 else { return nil }
    panelEnd = left
    mapStart = right
  }

  @MainActor static func read(_ geometry: GeometryProxy) -> Self? {
    #if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) {
      for region in geometry.reservedRegions(kind: .division) {
        let inset = geometry.safeAreaInsets.leading
        if let pages = Self(width: geometry.size.width + inset, division: region.frame.offsetBy(dx: inset, dy: 0),
                            margins: region.margins) { return pages }
      }
    }
    #endif
    return nil
  }
}
