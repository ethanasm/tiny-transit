// The bottom sheet's heights and where a drag settles. Port of settle() and the snap sizes in
// web/src/ui/sheet.ts.
import Foundation

enum Snap: Sendable, Hashable, CaseIterable {
  case peek, half, full
}

struct SheetSnaps: Sendable, Hashable {
  var peek: Double
  var half: Double
  var full: Double

  init(peek: Double, half: Double, full: Double) {
    self.peek = peek
    self.half = half
    self.full = full
  }

  /// Peek shows the heading and the first row; half is half the screen; full stops `topLimit`
  /// from the top, under the top bar. None is taller than the content.
  init(peek: Double, screen: Double, topLimit: Double, natural: Double) {
    let full = max(peek, screen - topLimit - 10)
    self.peek = min(natural, full, peek)
    half = min(natural, full, max(self.peek, screen * 0.5))
    self.full = min(full, natural)
  }

  func height(_ s: Snap) -> Double {
    switch s {
    case .peek: peek
    case .half: half
    case .full: full
    }
  }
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
