import Foundation
import Observation

/// A trip that is being planned on the phone's new home: where from and to, when, the ways to go and one of them. The
/// website has the same in web/src/home/plan.ts.
@MainActor @Observable
final class PhonePlanning {
  typealias Place = CityPlanner.Place
  typealias Trip = CityPlanner.Trip

  enum Page: Equatable, Sendable { case plan, time, trips, trip }
  struct Ask: Equatable, Sendable {
    /// "My location" is wherever the rider is at the time.
    var from, to: Place?
    var time: TripTime?
    var kind = TripKind.all
    /// The saved commute that they are the ends of. Its trips go by its preferences, as on its row on the home.
    var commute: Commute?
    /// Its time to leave after, in Unix seconds. A time that the rider chose comes before it.
    var after: Double?

    /// That time, while it is still to come.
    func later(than now: Double) -> Double? { time == nil ? after.flatMap { $0 > now ? $0 : nil } : nil }
  }
  struct Found: Equatable {
    let ask: Ask
    let trips: [Trip]
    let missing: [String]
    let hidden: HiddenAgencies
    /// Where it was asked from and to, as the rider may have gone on.
    let from, to: Place
    /// Server time.
    let at: Double

    func isAbout(_ a: Place, _ b: Place) -> Bool { hypot(from.x - a.x, from.y - a.y) < 1 && hypot(to.x - b.x, to.y - b.y) < 1 }
  }
  /// One way to go, as it was last found.
  struct Open: Equatable {
    let ask: Ask
    var trip: Trip
    var at: Double
    /// It can't be made any more.
    var gone = false
  }
  /// What a search goes by, as it was when it began.
  struct World {
    let vehicles: [CitySnapshot.Vehicle]
    let now: Double
    let stale: Snapshot.Stale?
    let hidden: HiddenAgencies
    let off: [CalledOff]
    let here: Place?
  }

  /// Seconds after which an answer is too old to show.
  static let old = 90.0
  /// Seconds ahead from which live times say nothing, so that a trip then is looked for less often.
  static let far = 2 * 3600.0
  /// Seconds that a trip at a chosen time can move by and still be the same one.
  static let moved = 300.0
  /// Seconds before it starts from which a trip at a chosen time can be started.
  static let soon = 1800.0

  private struct Step: Equatable {
    let page: Page
    /// What was pressed on the page before, which gets the focus back.
    let origin: String
  }
  private var steps: [Step] = []
  var page: Page? { steps.last?.page }
  /// What to focus on the page that the rider has just come back to.
  private(set) var returned: String?
  var isFirst: Bool { steps.count < 2 }

  private(set) var ask = Ask()
  /// The time as the editor has it.
  var draft = TripTimeDraft(nil, now: 0)
  /// Why there is nothing to look for yet.
  private(set) var hint = ""
  private(set) var found: Found?
  private(set) var failed: Ask?
  private(set) var open: Open?
  /// The rider asked for trips before the phone knew where it is.
  private(set) var waiting = false
  /// Whose trips are left out now.
  private(set) var hidden: HiddenAgencies = []
  /// The search is open for one of its ends, and not for another trip.
  var choosing = false
  /// They have chosen the start themselves, or taken it out.
  private var startChosen = false
  /// A commute waits for the place that it starts from. Also once the phone has found where it is.
  private var needsStart = false

  // MARK: - Around the pages

  func begin(here: Place?) {
    ask = Ask(from: here)
    (hint, waiting, startChosen, needsStart, found, failed, open, returned) = ("", false, false, false, nil, nil, nil, nil)
    steps = [Step(page: .plan, origin: "")]
  }

  /// A saved commute's trips, or where it starts when that isn't known: then `pair` is nil.
  func begin(_ commute: Commute, to: Place, pair: CityJourney.Pair?, after: Double?) {
    begin(here: nil)
    ask = Ask(from: pair?.from, to: to, commute: commute, after: after)
    if pair == nil { needsStart = true } else { (steps, startChosen) = ([Step(page: .trips, origin: "")], true) }
  }

  func close() {
    steps = []
    (found, failed, open, waiting, hint) = (nil, nil, nil, false, "")
  }

  private func go(_ page: Page, from origin: String) {
    returned = nil
    steps.append(Step(page: page, origin: origin))
  }

  func back() {
    guard steps.count > 1, let step = steps.popLast() else { return close() }
    returned = step.origin
  }

  /// Back to where the trip's ends are chosen.
  func edit() {
    steps.removeAll { $0.page != .plan }
    returned = nil
    if steps.isEmpty { steps = [Step(page: .plan, origin: "")] }
  }

  // MARK: - What to look for

  func set(from: Place, to: Place) {
    // Where the rider is stays the same end as they move.
    func same(_ a: Place, _ b: Place?) -> Bool { a == b || (a.isLocation && b?.isLocation == true) }
    // A commute that had no start yet has all it needs now.
    let complete = needsStart && page == .plan && same(to, ask.to)
    // Between other places it isn't that commute any more.
    if !same(to, ask.to) || !(complete || same(from, ask.from)) { (ask.commute, ask.after) = (nil, nil) }
    (ask.from, ask.to, hint, waiting, startChosen, needsStart) = (from, to, "", false, true, false)
    if complete { go(.trips, from: "find") }
  }

  func swap() {
    (ask.from, ask.to, hint, waiting, startChosen, needsStart) = (ask.to, ask.from, "", false, true, false)
  }

  func show(_ kind: TripKind) { ask.kind = kind }

  /// The phone has found where it is, or can't.
  func located(_ here: Place?, problem: String?, now: Double) {
    if page != nil, !startChosen, ask.from == nil, let here { ask.from = here }
    guard waiting, page == .plan else { return }
    if here != nil { find(here: here, problem: nil, now: now) } else if let problem { (hint, waiting) = (problem, false) }
  }

  /// The ways to go. Without the phone's place when that is an end, once it is known.
  func find(here: Place?, problem: String?, now: Double) {
    (hint, waiting) = ("", false)
    guard let from = ask.from, let to = ask.to else { return hint = ask.from == nil ? "Choose where to start." : "Choose where to go." }
    if [from, to].contains(where: \.isLocation), here == nil {
      (hint, waiting) = (problem ?? "Finding your location…", problem == nil)
      return
    }
    guard let (a, b) = ends(ask, here: here), hypot(a.x - b.x, a.y - b.y) >= 1 else { return hint = "Choose two different places." }
    needsStart = false
    if page != .trips { go(.trips, from: "find") }
  }

  private func ends(_ ask: Ask, here: Place?) -> (Place, Place)? {
    func place(_ end: Place?) -> Place? { end?.isLocation == true ? here : end }
    guard let from = place(ask.from), let to = place(ask.to) else { return nil }
    return (from, to)
  }

  // MARK: - When

  func openTime(from origin: String, now: Double) {
    // The rider has gone on, so a place that comes now takes them nowhere.
    (hint, waiting) = ("", false)
    draft = TripTimeDraft(ask.time, now: now)
    go(.time, from: origin)
  }

  /// Takes the time in the editor. On the first page with both ends, the trips are what the rider wants next.
  func applyTime(here: Place?, problem: String?, now: Double) {
    guard draft.problem(now: now) == nil else { return }
    (ask.time, ask.after) = (draft.time(now: now), nil)
    back()
    // A trip for another time is another trip.
    if page == .trip { steps.removeLast() }
    if page == .plan, ask.from != nil, ask.to != nil { find(here: here, problem: problem, now: now) }
  }

  func leaveNow() {
    (ask.time, ask.after) = (nil, nil)
    if page == .trip { steps.removeLast() }
    returned = nil
  }

  // MARK: - The answers

  /// The trips to list, or nil while there is no answer that counts.
  func trips(now: Double) -> Found? {
    guard let found, found.ask == ask, found.hidden == hidden, now - found.at < Self.old, !passed(now: now) else { return nil }
    return found
  }

  /// An answer for a deadline that has passed says nothing any more.
  func passed(now: Double) -> Bool { ask.time.map { $0.at < now } ?? false }

  func choose(_ trip: Trip, origin: String) {
    guard let found else { return }
    open = Open(ask: ask, trip: trip, at: found.at)
    go(.trip, from: origin)
  }

  /// The trip on screen.
  var shown: Trip? { page == .trip ? open?.trip : nil }

  /// Its times come from before the answers stopped.
  func isOld(_ open: Open, now: Double) -> Bool { now - open.at > Self.old }

  /// Whether the open trip can begin: soon, and with a vehicle on its way for each train and the first bus.
  func canStart(_ open: Open, now: Double) -> Bool {
    guard !open.gone, !isOld(open, now: now), ask.later(than: now) == nil else { return false }
    guard ask.time != nil else { return true }
    let rides = open.trip.rides
    return open.trip.sets < now + Self.soon && !rides.isEmpty && rides.enumerated().allSatisfy { i, ride in !ride.vehicleId.isEmpty || (ride.mode == "bus" && i > 0) }
  }

  /// Both ends of the open trip as they are now.
  func pair(here: Place?) -> CityJourney.Pair? { ends(ask, here: here).map { .init(from: $0.0, to: $0.1) } }

  /// Starts over, where there was no answer or nothing in it.
  func retry() { (found, failed) = (nil, nil) }

  /// Looks again. The feed, the time and the rider's place change the answer.
  func refresh(_ planner: CityPlanner, _ world: World) async {
    if hidden != world.hidden { hidden = world.hidden }
    guard page == .trips || page == .trip, let (from, to) = ends(ask, here: world.here), !passed(now: world.now) else { return }
    let ask = ask, now = world.now
    // The timetable of another day is no different a few seconds later.
    if let time = ask.time, time.at > now + Self.far * 2, failed != ask, let found, found.ask == ask, found.hidden == world.hidden, found.isAbout(from, to), now - found.at < Self.old / 2 { return }
    var answer: CityPlanner.Timed?
    let avoid = ask.commute?.avoid ?? []
    if let time = ask.time {
      answer = try? await planner.timedJourneys(from: from, to: to, time: time, vehicles: world.vehicles, now: now, kind: ask.kind, hidden: world.hidden, avoid: avoid, stale: world.stale, off: world.off)
    } else {
      let trips = try? await planner.journeys(from: from, to: to, vehicles: world.vehicles, now: now, kind: ask.kind, hidden: world.hidden, avoid: avoid, stale: world.stale, keeping: shown, after: ask.later(than: now))
      answer = trips.map { .init(trips: $0, missing: []) }
    }
    if ask.commute?.direct == true { answer = answer.map { .init(trips: CityPlanner.directFirst($0.trips), missing: $0.missing) } }
    // The rider has gone on to something else, or a newer question is being asked.
    guard !Task.isCancelled, ask == self.ask, hidden == world.hidden else { return }
    guard let answer else { return failed = ask }
    failed = nil
    found = Found(ask: ask, trips: answer.trips, missing: answer.missing, hidden: world.hidden, from: from, to: to, at: now)
    guard let open, open.ask == ask else { return }
    if let trip = matching(answer.trips, open.trip) { self.open = Open(ask: ask, trip: trip, at: now) } else { self.open?.gone = true }
  }

  /// The same one. At a chosen time its route can be there more than once.
  private func matching(_ trips: [Trip], _ open: Trip) -> Trip? {
    let same = trips.filter { $0.route == open.route }
    guard ask.time != nil else { return same.first }
    return same.filter { abs($0.sets - open.sets) <= Self.moved }.min { abs($0.sets - open.sets) < abs($1.sets - open.sets) }
  }

  // MARK: - Where there are no trips to show

  enum Empty: Equatable {
    case finding
    case offline
    /// Where the phone is can't be known.
    case lost(String)
    case passed(String)
    case untimed(String)
    case none(String)
  }

  func empty(here: Place?, problem: String?, now: Double) -> Empty {
    if [ask.from, ask.to].contains(where: { $0?.isLocation == true }), here == nil { return problem.map(Empty.lost) ?? .finding }
    if let time = ask.time, time.at < now { return .passed("\(time.said) has passed.") }
    guard let found = trips(now: now) else { return failed == ask ? .offline : .finding }
    guard let time = ask.time else { return .none("No \(ask.kind == .direct ? "direct trips" : ask.kind == .mixed ? "trips by bus and rail" : "trips") between these places \(ask.later(than: now) == nil ? "right now" : "then").") }
    let gaps = PlanWords.gaps(found.missing)
    if !gaps.isEmpty { return .untimed("There is no \(gaps) timetable for this time yet, so these trips can’t be checked. Try another date or route.") }
    return .none("No trips \(time.mode == .leave ? "leave in the 75 minutes before this time" : "get there by this time"). Try another time\(ask.kind == .all ? "" : " or all routes").")
  }
}
