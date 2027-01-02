// The bottom sheet's heights and where a drag settles. The rules are the website's too.
import Foundation

enum Snap: Sendable, Hashable, CaseIterable {
  case peek, half, full

  /// The next height that is taller, skipping those that a short sheet has in common.
  func next(in snaps: SheetSnaps) -> Snap {
    Self.allCases.first { snaps.height($0) > snaps.height(self) + 1 } ?? .full
  }

  func previous(in snaps: SheetSnaps) -> Snap {
    Self.allCases.last { snaps.height($0) < snaps.height(self) - 1 } ?? .peek
  }
}

struct SheetSnaps: Sendable, Hashable {
  var peek: Double
  var half: Double
  var full: Double

  func height(_ s: Snap) -> Double {
    switch s {
    case .peek: peek
    case .half: half
    case .full: full
    }
  }

  /// A drag on the list makes the sheet taller first. At its tallest, which can be its usual height too, the list scrolls.
  func grows(at s: Snap) -> Bool { height(s) < full - 1 }
}

/// The snap to settle at after a drag: the nearest, or the next one in the direction of a quick
/// flick (velocity in points per millisecond, positive is upward).
func settle(_ h: Double, velocity: Double, _ snaps: SheetSnaps) -> Snap {
  let order: [Snap] = [.peek, .half, .full]
  let nearest = order.reduce(.peek) { abs(snaps.height($1) - h) < abs(snaps.height($0) - h) ? $1 : $0 }
  if abs(velocity) < 0.45 { return nearest }
  if velocity > 0 { return order.first { snaps.height($0) > h + 4 } ?? .full }
  return order.reversed().first { snaps.height($0) < h - 4 } ?? .peek
}

/// The height that a drag of `pulled` points down leaves a sheet at. A short one is enough for the next height, a long one
/// goes on to the nearest, and a flick back takes it back.
func settle(_ now: Snap, pulled: Double, velocity: Double, _ snaps: SheetSnaps) -> Snap {
  guard abs(pulled) >= 35 else { return now }
  let near = settle(snaps.height(now) - pulled, velocity: velocity, snaps)
  guard near == now, abs(velocity) < 0.45 || velocity * pulled < 0 else { return near }
  return pulled > 0 ? now.previous(in: snaps) : now.next(in: snaps)
}

/// A list that a finger pulls down past its top, rather than one that bounces there after a flick.
struct ListPull: Equatable, Sendable {
  /// How far the list is past its top, in points. It follows the finger about half as far.
  var past = 0.0 { didSet { caught = min(caught, past) } }
  /// How far it was when the finger caught it, or less once it has come back since. At its top nothing is left of that.
  private(set) var caught = 0.0
  private(set) var held = false

  var isPull: Bool { held && past - caught > 24 }

  /// The list glides or comes to rest, which can be past its top too, or a finger is on it. A pull counts from where either
  /// left the list. One from rest may tell its first points before its touch, so that doesn't set the mark again.
  mutating func phase(glided: Bool, rests: Bool, held: Bool) {
    if glided || rests { caught = past }
    self.held = held
  }
}

/// What the sheet holds, which decides the height it opens at.
enum SheetKind: Sendable, Equatable {
  /// "Where to?" and what leaves around the rider, or from the place in view on Market Street.
  case home
  /// A station's departures on All SF.
  case station
  /// The ways to make a trip, on All SF and on Market Street.
  case options, results
  /// A trip under way, on All SF and on Market Street. The second is as tall as its contents. The
  /// first is longer, and leaves the train and the way to it in view.
  case trip, follow
  case vehicle

  /// The height it opens at, as a part of the window.
  var middle: Double {
    switch self {
    case .home, .station, .results, .vehicle: 0.54
    case .options: 0.66
    case .trip: 0.58
    case .follow: 1
    }
  }

  /// Whether the button over the map shows beside it. A trip has the map to itself.
  var showsControls: Bool { self == .home || self == .station || self == .vehicle }

  @MainActor init(_ model: AppModel) {
    if model.card != nil {
      self = .vehicle
    } else if model.follow != nil {
      self = .follow
    } else {
      self = model.mode == .trip ? .results : .home
    }
  }
}

/// How the sheet's measured parts and its spacing add up to its heights. MapSheet lays itself out
/// with these same numbers, so the main action stays on screen at each of them.
struct SheetMetrics: Equatable {
  static let grabber = 22.0
  static let edge = 20.0
  static let headerGap = 12.0
  static let bodyTop = 2.0
  static let bodyBottomOverFooter = 4.0
  static let footerTop = 10.0
  /// The tallest sheet stops this far under the top safe area, which leaves the credit and the map menu's button.
  static let topGap = 60.0
  /// The gap with a note or the Lock Screen button at the top of the map: they, a space, and the credit over the sheet.
  static func gap(notes: Double) -> Double { notes > 0 ? max(topGap, notes + 8 + StripChrome.credit) : topGap }
  /// What the lowest height shows of a header that scrolls with the body.
  static let glimpse = 130.0

  let kind: SheetKind
  /// The header, body and footer as they lay out, without the sheet's spacing; 0 when empty.
  var header = 0.0
  var body = 0.0
  var footer = 0.0
  /// The home indicator's.
  var safeBottom = 0.0

  /// Under the last row or the main action.
  var under: Double { max(24, safeBottom) }
  var headerGap: Double { header > 0 ? Self.headerGap : 0 }
  var footerTop: Double { footer > 0 ? Self.footerTop : 0 }
  /// What stays put: the handle and the header, and the pinned footer.
  var top: Double { Self.grabber + header + headerGap }
  var bottom: Double { footer > 0 ? footerTop + footer + under : 0 }
  /// The whole sheet at its content's height.
  var natural: Double { top + Self.bodyTop + body + (footer > 0 ? Self.bodyBottomOverFooter + bottom : under) }

  /// `window` is the window's height, `topLimit` its top safe area, and `notes` the height of what shows at the top of the map.
  func snaps(window: Double, topLimit: Double, notes: Double = 0) -> SheetSnaps {
    let tallest = max(200, window - topLimit - Self.gap(notes: notes))
    let full = min(tallest, natural)
    let peek = min(full, top + (header > 0 ? 0 : Self.glimpse) + max(bottom, under))
    return SheetSnaps(peek: peek, half: min(full, max(peek, window * kind.middle)), full: full)
  }
}

/// Which buttons over the map fit in the map that the sheet leaves open. The map menu always does.
struct ControlsFit: Equatable {
  static let button = 52.0
  /// The location button, plus and minus, and the button for the whole city.
  let locate, zoom, whole: Bool
  let height: Double

  /// `room` is the height of map between the top safe area and the sheet.
  init(room: Double, locate wantsLocate: Bool, zoom wantsZoom: Bool) {
    let button = Self.button, gap = 4.0
    let first = button * 2 + 1
    locate = wantsLocate && room >= first + gap
    let above = locate ? first : button
    let two = above + 10 + button * 2 + 1
    zoom = wantsZoom && room >= two + gap
    whole = zoom && room >= two + button + 1 + gap
    height = whole ? two + button + 1 : zoom ? two : above
  }

  /// The credit beside the buttons keeps only the names that have to show, as the whole line would run into them.
  func shortCredit(room: Double) -> Bool { room - StripChrome.credit - 4 < height }
}

/// What floats in the map that the sheet leaves open.
struct StripChrome: Equatable {
  /// The open map must be this tall for the slider, or the rail while following, so that there is
  /// enough of it to drag under the button over the map.
  static let edgeControlStrip = 250.0
  /// The credit's height with the gap over the sheet.
  static let credit = 38.0

  /// The slider, or the rail while following. Never beside a card: the card is about one vehicle,
  /// which the camera holds in the strip, and the slider would drag the map away from it.
  let edgeControl: Bool
  /// The credit, which stays on the map for as long as there is any to see.
  let credit: Bool

  /// `open` is the height of map between the top safe area and the sheet, less the 14 points over the sheet.
  init(kind: SheetKind, open: Double) {
    edgeControl = kind != .vehicle && open >= Self.edgeControlStrip
    credit = open >= SheetMetrics.topGap - 14
  }
}
