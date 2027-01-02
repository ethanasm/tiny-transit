// What the setup of the departures widget offers, and what a tap on the widget opens.
import Foundation

/// One line one way from a stop, for a widget.
struct WidgetChoice: Identifiable, Equatable, Sendable {
  let stop: CityRail.Stop
  let key: PhoneRow.Key
  var id: String { "\(stop.name) \(Int(stop.x)) \(Int(stop.y)) \(key.line) \(key.direction) \(key.sign)" }
}

/// Every line each way that leaves a stop, by its reports and the timetable. `board` is the planner's for everything
/// that is listed, also the trains that aren't on the map yet.
func widgetChoices(at stop: CityRail.Stop, board: CityPlanner.Board, planned: [CityPlanner.Arrival], fresh: PhoneFresh) -> [WidgetChoice] {
  func leaves(_ a: CityPlanner.Arrival) -> Bool { !endsHere(a.destination, stop: stop.name) }
  return phoneRows(board.arrivals.filter(leaves), planned: planned.filter(leaves), fresh: fresh).map { WidgetChoice(stop: stop, key: $0.key) }
}

extension WidgetStop {
  /// Whether a line one way is what this is about. Its trains can be signed for different ends.
  func isAbout(_ key: PhoneRow.Key) -> Bool { lines?.contains(key.line) != false && (way == nil || way == key.direction) }

  func isAt(_ stop: CityRail.Stop) -> Bool { name == stop.name && hypot(x - stop.x, y - stop.y) < WidgetStop.near }

  /// What to open of a stop's rows: the one that leaves first.
  func row(of rows: [PhoneRow]) -> PhoneRow? {
    rows.filter { isAbout($0.key) }.min { ($0.times.first?.at ?? .infinity) < ($1.times.first?.at ?? .infinity) }
  }
}
