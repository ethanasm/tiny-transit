// The card's line on either map: its stops, and the vehicles either side of the card's own.
// Same design as CardLine in web/src/ui/vehicle-card.ts.

struct LineAlong: Sendable, Equatable {
  struct Near: Sendable, Equatable, Identifiable {
    let id: String
    let title: String
    /// The stop it is closest to.
    let stop: String?
  }
  /// The way back to the vehicle whose card was opened first.
  struct Back: Sendable, Equatable {
    let id: String
    let text: String
    /// "2 ahead", or "" when it is on another run.
    let place: String
  }

  var stops: [String]
  /// False when the direction is unknown, so the stops are in no particular order.
  var ordered: Bool
  /// Only the stops on Market Street's map are listed.
  var onMap = false
  /// Nearest first.
  var ahead: [Near]
  var behind: [Near]
  var back: Back?

  /// `opened` is nil once that vehicle has gone.
  static func back(to opened: String?, from id: String, kind: String, ahead: [Near], behind: [Near]) -> Back? {
    guard let opened, opened != id else { return nil }
    let place = if let i = ahead.firstIndex(where: { $0.id == opened }) { "\(i + 1) ahead" }
      else if let i = behind.firstIndex(where: { $0.id == opened }) { "\(i + 1) behind" }
      else { "" }
    return Back(id: opened, text: "Back to the \(kind) you opened", place: place)
  }
}
