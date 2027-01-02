// The time that a trip is for: now, to leave by, or to be there by. Days and clock times are San Francisco's, wherever the
// phone is. The website has the same in web/src/home/when.ts.
import Foundation

/// A time that the rider chose, counted from door to door.
struct TripTime: Codable, Equatable, Sendable {
  enum Mode: String, Codable, Sendable { case leave, arrive }
  let mode: Mode
  /// Unix seconds.
  let at: Double

  /// "Arrive at 5:43 PM".
  var said: String { "\(mode == .leave ? "Leave by" : "Arrive at") \(riderClock(at))" }
}

/// Which of the ways to go are listed.
enum TripKind: String, CaseIterable, Sendable {
  case all, direct, mixed
  var name: String { switch self { case .all: "All routes"; case .direct: "Direct only"; case .mixed: "Bus + rail" } }
}

/// What the rider has chosen so far in the editor.
struct TripTimeDraft: Equatable, Sendable {
  enum Mode: String, CaseIterable, Sendable {
    case now, leave, arrive
    var name: String { switch self { case .now: "Leave now"; case .leave: "Leave by"; case .arrive: "Arrive at" } }
  }
  var mode: Mode
  var at: Date

  /// The time that is set, or the next quarter of an hour that is some way off.
  init(_ time: TripTime?, now: Double) {
    mode = time.map { $0.mode == .leave ? .leave : .arrive } ?? .now
    at = Date(timeIntervalSince1970: time?.at ?? ((now + 900) / 900).rounded(.up) * 900)
  }

  /// The pickers keep the seconds of the date that they were given.
  private var minute: Double { (at.timeIntervalSince1970 / 60).rounded(.down) * 60 }

  /// Why it can't be searched for.
  func problem(now: Double) -> String? {
    guard mode != .now else { return nil }
    if CityTime.isTwice(minute) { return "The clocks show this time twice on that day. Choose another." }
    return minute < now ? "That time has passed in San Francisco. Choose a later time or date." : nil
  }

  /// None for now, or for one with a problem.
  func time(now: Double) -> TripTime? {
    guard mode != .now, problem(now: now) == nil else { return nil }
    return TripTime(mode: mode == .leave ? .leave : .arrive, at: minute)
  }

  mutating func move(days: Int, now: Double) {
    let next = CityTime.calendar.date(byAdding: .day, value: days, to: at) ?? at
    // Not before today, which has nothing to offer.
    if CityTime.calendar.startOfDay(for: next) >= CityTime.calendar.startOfDay(for: Date(timeIntervalSince1970: now)) { at = next }
  }

  func canGoBack(now: Double) -> Bool {
    CityTime.calendar.startOfDay(for: at) > CityTime.calendar.startOfDay(for: Date(timeIntervalSince1970: now))
  }
}

/// San Francisco's calendar.
enum CityTime {
  static let zone = TimeZone(identifier: "America/Los_Angeles")!
  static let calendar: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    return calendar
  }()

  /// In the hour that autumn repeats.
  static func isTwice(_ at: Double) -> Bool {
    func wall(_ t: Double) -> Double { t + Double(zone.secondsFromGMT(for: Date(timeIntervalSince1970: t))) }
    return wall(at) == wall(at + 3600) || wall(at) == wall(at - 3600)
  }

  static func sameDay(_ a: Double, _ b: Double) -> Bool {
    calendar.isDate(Date(timeIntervalSince1970: a), inSameDayAs: Date(timeIntervalSince1970: b))
  }

  private static func words(_ at: Double, _ format: String) -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = zone
    f.dateFormat = format
    return f.string(from: Date(timeIntervalSince1970: at))
  }

  /// "Today", "Tomorrow" or "Wed, Jan 13", with the year when it is another one.
  static func day(_ at: Double, now: Double) -> String {
    if sameDay(at, now) { return "Today" }
    let today = Date(timeIntervalSince1970: now)
    if let next = calendar.date(byAdding: .day, value: 1, to: today), sameDay(at, next.timeIntervalSince1970) { return "Tomorrow" }
    let year = { calendar.component(.year, from: $0) as Int }
    return words(at, year(today) == year(Date(timeIntervalSince1970: at)) ? "EEE, MMM d" : "EEE, MMM d, yyyy")
  }

  /// "Jan 13".
  static func short(_ at: Double) -> String { words(at, "MMM d") }
}

/// "9:48 AM", or "09:48" on a phone that is set to a 24-hour clock.
func riderClock(_ at: Double, twelve: Bool = riderHasTwelveHours) -> String {
  if twelve { return clockAndHalf(at) }
  let parts = CityTime.calendar.dateComponents([.hour, .minute], from: Date(timeIntervalSince1970: at))
  return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
}

/// The phone's own setting, which its pickers go by as well.
var riderHasTwelveHours: Bool { DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: .current)?.contains("a") ?? true }
