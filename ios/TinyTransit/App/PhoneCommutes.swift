import Foundation
import Observation

/// The rider's saved commutes on the phone's new home: the one that matters now, and keeping them on this iPhone.
/// The same as web/src/home/commutes.ts.
@MainActor @Observable
final class PhoneCommutes {
  /// What is known of the rider and the feed as a commute is planned.
  struct Known {
    let here: CityPlanner.Place?
    /// The same place in the world.
    let fix: LatLon?
    let vehicles: [CitySnapshot.Vehicle]
    let now: Double
    let hidden: HiddenAgencies
    let stale: Snapshot.Stale?
    /// The reports can't be had any more.
    let down: Bool
  }
  /// Why there is no place for the rider, if there isn't.
  enum Whereabouts { case known, finding, off, outside, ask }
  enum Press { case use, retry, locate, none }
  struct Line: Equatable {
    let title, text: String
    let press: Press
    /// A trip on reports that are still coming in, for the Start button.
    var going: CityPlanner.Trip?

    /// Without the signs that VoiceOver would read out.
    var spoken: String {
      (title + ", " + text).replacing(" → ", with: " then ").replacing(" · ", with: ", ").replacing("~", with: "about ")
    }
  }

  private(set) var list: [Commute] = []
  /// The one on Home, and what was last found out about it.
  private(set) var shown: Commute?
  private(set) var answer: Commute.Now?
  private(set) var failed = false
  /// Its time to leave after, when that was still to come.
  private var later: Double?
  private var text: String?
  private var asks = 0
  /// Counts the riders who have gone, whose open list or form goes too.
  private(set) var cleared = 0
  private let planner: CityPlanner
  private let store: KeyValueStore

  init(planner: CityPlanner, store: KeyValueStore) {
    self.planner = planner
    self.store = store
  }

  /// What this iPhone keeps, which may be something else by the time the planner has read it.
  /// False when it can’t be read.
  @discardableResult func load() async -> Bool {
    while true {
      let text = Commutes.load(store)
      guard text != self.text else { return true }
      guard let next = try? await planner.commutes(in: text) else { return false }
      guard text == Commutes.load(store) else { continue }
      // Another load may have read the same meanwhile.
      if text != self.text { take(next, text) }
      return true
    }
  }

  private func take(_ next: [Commute], _ text: String?) {
    // What is being planned was for the list before.
    asks += 1
    self.text = text
    list = next
    // What was edited or deleted doesn't show as it was while the new one is planned.
    if let shown, !next.contains(shown) { forget() }
    if shown == nil { shown = next.first }
  }

  /// The rider has signed out.
  func clear() {
    take([], Commutes.load(store))
    cleared += 1
  }

  private func forget() {
    shown = nil
    answer = nil
    later = nil
    failed = false
  }

  /// Plans again. With each answer of the feed, where the rider has moved, and when they come back.
  func refresh(_ known: Known) async {
    await load()
    asks += 1
    let own = asks
    let order = (try? await planner.nearestFirst(list, here: known.fix)) ?? list
    for commute in order {
      let same = shown == commute
      let next = try? await planner.now(commute, here: known.here, vehicles: known.vehicles, now: known.now, hidden: known.hidden,
                                        stale: known.stale, down: known.down, before: same ? answer : nil)
      let later = try? await planner.leaveAfter(commute, now: known.now)
      guard own == asks else { return }
      // At the end of this one already, so the next may be of use.
      if next?.state == .there { continue }
      if next != nil || !same { answer = next }
      (shown, failed, self.later) = (commute, next == nil, later ?? nil)
      return
    }
    guard own == asks else { return }
    forget()
  }

  /// What the row over the nearby stops says, or nil without a commute to show. `checking` is until the feed answers.
  func line(at now: Double, checking: Bool, down: Bool, whereabouts: Whereabouts) -> Line? {
    guard let shown else { return nil }
    if checking { return Line(title: shown.name, text: "Checking times…", press: .none) }
    let titled = "\(shown.name) · \(answer?.lines ?? "")"
    if !failed, let answer, answer.state == .trip, let text = answer.times(at: now, later: later.flatMap { $0 > now ? $0 : nil }) {
      // Before its time to leave after, that trip isn't one to set off on yet.
      let going = !down && (later ?? 0) <= now && answer.trip?.rides.isEmpty == false ? answer.trip : nil
      return Line(title: titled, text: down ? "Offline · \(text)" : text, press: .use, going: going)
    }
    if down { return Line(title: shown.name, text: "Offline · Tap to retry", press: .retry) }
    if failed { return Line(title: shown.name, text: "Couldn’t check · Tap to retry", press: .retry) }
    switch answer?.state {
    case .some(.none): return Line(title: shown.name, text: "No trips found right now", press: .use)
    case .locate:
      switch whereabouts {
      case .outside: return Line(title: shown.name, text: "You’re outside San Francisco", press: .use)
      case .off: return Line(title: shown.name, text: "Location is off · Tap to choose a start", press: .use)
      case .ask: return Line(title: shown.name, text: "Tap to use your location", press: .locate)
      case .known, .finding: return Line(title: shown.name, text: "Finding your location…", press: .none)
      }
    default: return Line(title: shown.name, text: "Checking times…", press: .none)
    }
  }

  // MARK: - Keeping them

  /// Nil once it is kept, or why it isn't.
  /// `was` is the commute as the rider opened it, for one that is saved already. It may have gone since, with
  /// a session that ran out, and then it isn't brought back.
  func save(_ commute: Commute, was: Commute? = nil) async -> Commute.Problem? {
    while true {
      guard await load() else { return .storage }
      if let was, !list.contains(was) { return .changed }
      let text = text
      guard let saved = try? await planner.put(commute, in: list) else { return .storage }
      guard text == Commutes.load(store) else { continue }
      guard let next = saved.commutes else { return saved.problem ?? .storage }
      return keep(next)
    }
  }

  func delete(_ was: Commute) async -> Commute.Problem? {
    guard await load() else { return .storage }
    return list.contains(was) ? keep(list.filter { $0.id != was.id }) : .changed
  }

  private func keep(_ next: [Commute]) -> Commute.Problem? {
    guard (try? Commutes.save(store, next)) != nil else { return .storage }
    take(next, Commutes.load(store))
    return nil
  }

  /// A new commute from a trip, named after where it goes. Nil when it goes to the rider, which is no place to keep.
  func draft(from: CityPlanner.Place, to: CityPlanner.Place, like other: Commute?, direct: Bool) async -> Commute? {
    guard case .place(let end) = try? await planner.commuteEnd(to), let start = try? await planner.commuteEnd(from) else { return nil }
    return Commute(id: UUID().uuidString, name: String(end.name.prefix(Commute.longestName)),
                   from: start, to: end, avoid: other?.avoid ?? [], direct: direct || other?.direct == true ? true : nil, after: other?.after)
  }

  func end(of commute: Commute) async -> CityPlanner.Place? { try? await planner.place(of: commute.to) }

  /// The places for the trip search. Nil from the rider's own place while that isn't known.
  func pair(for commute: Commute, here: CityPlanner.Place?) async -> CityJourney.Pair? {
    guard let to = try? await planner.place(of: commute.to) else { return nil }
    switch commute.from {
    case .here: return here.map { CityJourney.Pair(from: $0, to: to) }
    case .place(let spot): return (try? await planner.place(of: spot)).map { CityJourney.Pair(from: $0, to: to) }
    }
  }
}
