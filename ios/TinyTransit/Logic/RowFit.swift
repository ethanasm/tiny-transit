// How much of a result row fits its width. The arrive time and the minutes to board always show;
// "min to board" shortens to "min", then the ride time drops, before anything is cut short.
import Foundation

enum RowFit: Sendable, Hashable {
  /// "Arrive 9:52  7 min ride" and "min to board".
  case full
  /// The unit under the big number shortens to "min".
  case shortUnit
  /// And the ride time is left out (VoiceOver still reads it).
  case noRide
}

/// Widths in points: `space` is what the arrive line and the right-hand column share.
func rowFit(space: Double, arrive: Double, ride: Double, gap: Double, number: Double, unit: Double, shortUnit: Double) -> RowFit {
  if arrive + gap + ride + max(number, unit) <= space { return .full }
  if arrive + gap + ride + max(number, shortUnit) <= space { return .shortUnit }
  return .noRide
}
