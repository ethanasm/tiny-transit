import CoreLocation
import Foundation
import Observation

/// The same filter drives the station sheet and the map. A supported station
/// with no approaches shows an empty map of vehicles until the next report.
@MainActor @Observable
final class CityJourney {
  typealias Place = CityPlanner.Place
  typealias Trip = CityPlanner.Trip

  enum Phase { case browse, choices, preview, active }
  struct Pair: Equatable {
    let from, to: Place
  }

  let planner = CityPlanner()
  let location = CityLocation()
  /// For the phone's new home.
  @ObservationIgnored private(set) lazy var commutes = PhoneCommutes(planner: planner, store: UserDefaults.standard)
  /// The end the search is open for, on either map.
  var picker: PickerStep?
  /// Where a trip should go that still needs a start, for the search to open with.
  var wanted: SearchPlace? {
    didSet { wantedBy = nil }
  }
  /// The saved commute that `wanted` is the end of.
  var wantedBy: Commute?
  /// The saved commute that the trips are for. They go by its preferences, and have buses too.
  private(set) var commute: Commute?
  /// Its time to leave after, as the trips were planned.
  private(set) var after: Double?
  /// Names the trip in hand, for its Live Activity.
  private(set) var id = UUID().uuidString
  /// Market Street's places on this map, once `locateCorridor` has run.
  private(set) var corridor: [String: CityPlanner.Point] = [:]
  var phase = Phase.browse {
    didSet {
      if phase != .choices { notice = nil }
      if phase == .active {
        missingSince = nil  // A trip in progress keeps its train's last times instead.
        if oldValue != .active {
          progress = TripProgress()
          arrivedAt = nil
          (off, aside, changes, calledOff) = (false, false, [:], [])
          keep()
        }
      } else if oldValue == .active {
        KeptTrip.forget(defaults)
      }
    }
  }

  // MARK: - The phone's new home

  /// Nothing about a trip under way changes until the rider says so, and it is kept for when the app is opened again.
  var asks = false {
    didSet { if asks != oldValue { changes = [:] } }
  }
  /// The rider has closed the sheet of a trip that goes on.
  var aside = false
  /// They have got off the last ride, with nowhere left to walk.
  private(set) var off = false
  private var changes: [TripChange.Of: TripChange] = [:]
  /// What the agencies say of a ride, and when a vehicle is where a ride on it starts.
  @ObservationIgnored var said: (CityPlanner.Leg, Double) -> RideSaid? = { _, _ in nil }
  @ObservationIgnored var due: (CityPlanner.Leg, CitySnapshot.Vehicle) -> Double? = { _, _ in nil }
  /// The rides of the trip that they have called off.
  private(set) var calledOff: [TripOff] = []
  /// The trip came back by itself: when the app was opened, or when its reports did. Server time.
  private(set) var restoredAt: Double?
  private var wasLost = false
  /// What the rider asked for with this trip still under way.
  var replacing: (pair: Pair, riding: String?, commute: Commute?, trip: Trip?)?
  /// Counts those, as the next one can come before the map has shown the question.
  private(set) var replacements = 0
  /// The trip that the rider is planning, beside one that is under way.
  let planning = PhonePlanning()
  private let defaults: UserDefaults

  init(defaults: UserDefaults = .standard) { self.defaults = defaults }

  /// The trip on screen, rather than one that goes on behind the map.
  var shownPair: Pair? { aside ? nil : pair }

  func change(_ of: TripChange.Of, now: Double) -> TripChange? { changes[of].flatMap { off ? nil : $0.current(progress, now: now) } }
  func off(_ step: Int) -> TripOff? { selected.flatMap { TripOff.at(step, $0, progress, calledOff) } }
  /// What of the trip is called off, in words.
  var offWords: String? {
    guard !off, let selected else { return nil }
    if let i = TripOff.first(selected, progress, calledOff) { return PhoneTrip.off(selected.legs[i], skips: off(i)?.skips) }
    return skipsExit.flatMap { stop in PhoneTrip.ride(selected, progress).map { "This \(PhoneTrip.noun($0)) skips \(stop)" } }
  }
  /// Where the rider means to get off, when the one that they are on skips it.
  var skipsExit: String? { off ? nil : selected.flatMap { TripOff.exit($0, progress, calledOff) } }
  /// The same for the Lock Screen.
  var warning: CityActivity.Warning? {
    guard let words = offWords, let selected else { return nil }
    if skipsExit != nil { return .init(first: words, second: "Ask the driver for the closest stop") }
    guard let i = TripOff.first(selected, progress, calledOff), selected.legs[progress.step..<i].allSatisfy(\.walking) else {
      return .init(first: nil, second: "Connecting \(words)")
    }
    return .init(first: words, second: "Open Tiny Transit for another", waits: true)
  }

  /// The reports that the trip is followed by are too old to go by.
  func isLost(_ fresh: PhoneFresh) -> Bool {
    guard feed != .waiting, !off, let selected, let ride = PhoneTrip.ride(selected, progress), ride.scheduled != true else { return false }
    return !fresh.isFresh(ride.line)
  }

  /// Does what the rider's button said. False once there is nothing left to do but finish.
  func press(_ does: PhoneTrip.Does, now: Double) -> Bool {
    guard let trip = selected else { return false }
    switch does {
    case .finish: return false
    case .board: selected = progress.board(in: trip, now: now)
    case .exit:
      if progress.step + 1 < trip.legs.count { selected = progress.done(in: trip, now: now) } else { off = true }
    }
    keep()
    return true
  }

  /// The rider takes the other vehicle.
  func accept(_ of: TripChange.Of, now: Double) {
    guard let change = change(of, now: now), let trip = change.trip else { return }
    selected = trip
    progress.changed(change.step)
    // The one that they take isn't the one that was called off, also when the timetable has both at the same minute.
    calledOff.removeAll { $0.step == change.step }
    changes = [:]
    keep()
  }

  /// Another trip takes the place of the one under way only once the rider has said so.
  func ask(_ pair: Pair, riding: String? = nil, commute: Commute? = nil) {
    guard asks, phase == .active else { return plan(pair, riding: riding, commute: commute) }
    replacing = (pair, riding, commute ?? (wanted?.city == pair.to ? wantedBy : nil), nil)
    replacements += 1
  }

  /// Gives up the trips on screen. One that goes on behind the map is still the rider's.
  func close() {
    if !aside { plan(nil) }
  }

  /// A planned trip takes its place the same way.
  func replace(by trip: Trip, _ pair: Pair) {
    replacing = (pair, nil, nil, trip)
    replacements += 1
  }

  /// A planned trip begins, in place of the one in hand.
  func begin(_ trip: Trip, _ pair: Pair, now: Double) {
    take(trip, on: pair)
    estimatedAt = now
    phase = .active
  }

  private func keep() {
    guard asks, phase == .active, let pair, let selected else { return }
    KeptTrip(id: id, from: pair.from, to: pair.to, trip: selected, step: progress.step, aboard: progress.aboard, sure: progress.sure, off: off, calledOff: calledOff.isEmpty ? nil : calledOff).save(defaults)
  }

  func forgetKept() { KeptTrip.forget(defaults) }

  /// Takes up the trip that was under way when the app was closed.
  func restore(now: Double) {
    guard asks, pair == nil, let kept = KeptTrip.read(defaults, now: now) else { return }
    resetBoard()
    pair = Pair(from: kept.from, to: kept.to)
    trips = [kept.trip]
    selected = kept.trip
    phase = .active
    id = kept.id
    progress = TripProgress(step: kept.step, aboard: kept.aboard, sure: kept.sure)
    (off, calledOff) = (kept.off, kept.calledOff ?? [])
    restoredAt = now
    keep()
  }

  /// What the planner found for the trip, but on the rider's own vehicles.
  private func keepingOwn(_ trip: Trip, latest: Trip, from before: TripProgress, vehicles: [CitySnapshot.Vehicle], now: Double, here: Place?, off: Set<Int>) async -> (Trip, [TripChange.Of: TripChange]) {
    let fresh = PhoneFresh(vehicles, now: now, answered: reportedAt, stale: stale)
    let (own, connection) = await TripChange.keepingOwn(trip, latest: latest, step: before.step, now: now, off: off, said: { said($0, now) }) { leg in
      fresh.isFresh(leg.line) && vehicles.contains { $0.key == leg.vehicleId }
    } alone: { [planner] leg in
      try? await planner.follow(Trip(legs: [leg], minutes: leg.minutes, walking: 0, live: true), step: 0, aboard: false, vehicles: vehicles, now: now, here: nil).legs.first
    } go: { [planner] other in
      try? await planner.follow(other, step: before.step, aboard: before.aboard, vehicles: vehicles, now: now, here: here)
    }
    var changes: [TripChange.Of: TripChange] = [:]
    if var connection, connection.off, own.legs[before.step..<connection.step].allSatisfy(\.walking) {
      connection.arrive = nil
      return (own, [.own: connection])
    }
    changes[.connection] = connection
    if before.canMiss(in: own, now: now), let ride = PhoneTrip.ride(own, before), now - (ride.startAt ?? now) <= TripChange.leftBehind,
       let (next, step) = before.afterMissing(own, now: now) {
      let trip = (try? await planner.follow(next, step: before.step, aboard: false, vehicles: vehicles, now: now, here: here)) ?? next
      changes[.own] = TripChange(step: step, missed: ride.live && fresh.isFresh(ride.line), trip: trip)
    }
    return (own, changes)
  }

  /// A trip that came back says so for a moment.
  func saysRestored(at now: Double) -> Bool { restoredAt.map { now - $0 < 60 } ?? false }
  private(set) var pair: Pair?
  private(set) var trips: [Trip] = []
  var selected: Trip?
  /// How far along the trip the rider is, once it has started.
  private(set) var progress = TripProgress()
  var step: Int { progress.step }
  var displayedTrip: Trip? {
    guard !aside else { return nil }
    guard let selected, phase == .active, selected.legs.indices.contains(step) else { return selected }
    var leg = selected.legs[step]
    // On board there is nothing to wait for.
    if progress.aboard { leg.train = nil }
    // On the way to a train, that train and the way it comes are what matters.
    let next = leg.walking && step + 1 < selected.legs.count ? selected.legs[step + 1] : nil
    return Trip(legs: [leg] + (next.map { [$0.coming] } ?? []), minutes: leg.minutes, walking: leg.walking ? leg.minutes : 0, live: !leg.vehicleId.isEmpty)
  }
  private(set) var estimatedAt = 0.0
  /// When the trip in progress was first known to have arrived.
  private var arrivedAt: Double?
  /// When the feed last answered.
  private(set) var reportedAt: Double?
  private(set) var board: CityPlanner.Board?
  /// What leaves around the rider, or the place they moved the map to. Nil until it has been worked out.
  private(set) var nearby: [CityPlanner.NearbyStop]?
  /// The place that `nearby` is about, when it isn't where the rider is.
  private(set) var nearbyPlace: Place?
  private(set) var look = CityLook()
  /// The phone's home and a stop opened from it also have the timetable's buses.
  private(set) var timetable = false
  /// Whether `nearby` counts to each departure, as the phone's home does, and not to when the rider has to set off.
  private var nearbyDepartures = false
  /// Where `nearby` was made, also while lines from then are kept in it.
  private var nearbyFrom: Place?
  /// The timetable's buses at each stop of `nearby`, and at the open stop.
  private(set) var nearbyPlanned: [[CityPlanner.Arrival]] = []
  /// What is coming at each of them on lines that only its timetable had.
  private(set) var nearbyMore: [[CityPlanner.Arrival]] = []
  private(set) var boardPlanned: [CityPlanner.Arrival] = []
  /// The rider's walk to each of them when they are around another place. Nil when they are the rider's own.
  private(set) var nearbyWalks: [Int?]?
  /// When to set off for the lines of `nearby`, from where the rider is.
  private(set) var nearbyLeaves: [PhoneRow.Leave] = []

  func useTimetable() async {
    try? await planner.setTimetable()
    try? await planner.setRailTimetable()
    timetable = true
  }

  /// Without Muni's reports, or with old ones, what would run.
  private func planned(_ stops: [(name: String, x: Double, y: Double)], vehicles: [CitySnapshot.Vehicle], now: Double) async -> [[CityPlanner.Arrival]] {
    guard timetable, !stops.isEmpty, !hiddenAgencies.contains(.buses) else { return [] }
    let known = PhoneFresh(vehicles, now: now, answered: reportedAt, stale: stale).isFresh("N")
    return (try? await planner.timetabled(stops, vehicles: known ? vehicles : [], now: now)) ?? []
  }
  var direction: Int?
  /// The direction to choose, by name, once the board loads.
  private var returning: String?
  /// The train whose card asked for this trip. The preview stays on it until the trip starts or
  /// other trips are asked for.
  private(set) var riding: String?
  private var ridingDirection: Int?
  /// When that train was first missing from the reports, and how long to wait for it. The
  /// Worker asks for Muni's positions every 150 s, so this allows for two bad answers in a row.
  private var missingSince: Double?
  private static let rideGrace = 330.0
  /// How the last poll of the vehicles went.
  enum Feed {
    case live, lost
    /// Not answered yet since the app was away, so the last reports still stand.
    case waiting
    /// Recorded data, which has no reports here.
    case off
  }
  private(set) var feed = Feed.live
  /// Which agencies' data was behind in the last answer, or nil when it didn't say.
  private(set) var stale: Snapshot.Stale?
  private var fed: Bool { feed == .live }
  /// Why the options replaced a ride on one train.
  private(set) var notice: String?
  /// Trains go there, but none is reporting now.
  private(set) var closed = false
  var directionName: String? {
    guard let direction, let board, board.directions.indices.contains(direction) else { return nil }
    return board.directions[direction].name
  }
  var failed = false
  var loading = false

  private(set) var hiddenAgencies: HiddenAgencies = []

  func applyFilters(_ hidden: HiddenAgencies) {
    guard hidden != hiddenAgencies else { return }
    let changed = hidden.hiddenModes != hiddenAgencies.hiddenModes
    hiddenAgencies = hidden
    guard changed, phase != .active else { return }
    // Remove hidden rows immediately, while the planner recalculates the
    // directions and best routes. Keep an unaffected preview and direction.
    if let board {
      self.board = CityPlanner.Board(directions: board.directions,
                                     arrivals: board.arrivals.filter { !hidden.hidesMode($0.mode) })
    }
    if pair != nil {
      trips.removeAll { trip in trip.rides.contains { hidden.hidesMode($0.mode) } }
      if let selected, selected.rides.contains(where: { hidden.hidesMode($0.mode) }) {
        self.selected = nil
        riding = nil
        phase = .choices
      }
      loading = trips.isEmpty
    }
  }

  var arrivals: [CityPlanner.Arrival] { board?.arrivals(toward: direction) ?? [] }

  func visibleVehicles(_ vehicles: [CitySnapshot.Vehicle]) -> [CitySnapshot.Vehicle] {
    if let trip = displayedTrip {
      let ids = trip.vehicleIDs
      return vehicles.filter { ids.contains($0.key) }
    }
    guard board != nil else { return vehicles }
    let ids = Set(arrivals.map(\.id))
    return vehicles.filter { ids.contains($0.key) }
  }

  /// The last list stands while the feed has yet to answer, unless the rider has no place on the map or it counts to
  /// something else. With `departures` it also has what the rider can't reach any more.
  func refreshNearby(vehicles: [CitySnapshot.Vehicle], now: Double, departures: Bool = false) async {
    let looking = look.place
    guard looking != nil || location.place != nil else {
      nearby = nil
      return
    }
    // Opening the app again somewhere else, wait a little for a new position before trusting the old one.
    guard let here = looking ?? location.current ?? (nearby != nil || !location.locating ? location.place : nil) else { return }
    guard feed != .waiting else {
      if departures != nearbyDepartures { nearby = nil }
      return
    }
    let hidden = hiddenAgencies
    var next = try? await planner.nearby(here, vehicles: vehicles, now: now, hidden: hidden, looking: looking != nil || departures)
    var from = here
    if departures, nearbyDepartures, let last = nearby, let made = nearbyFrom, stillNear(made, here),
       !PhoneFresh(vehicles, now: now, answered: reportedAt, stale: stale).isFresh("N") {
      let kept = keeping(last, with: next ?? [], hidden: hidden)
      if kept != next { from = made }
      next = kept
    }
    let planned = !departures ? [] : await self.planned((next ?? []).map { ($0.name, $0.x, $0.y) }, vehicles: vehicles, now: now)
    var more: [[CityPlanner.Arrival]] = []
    for (stop, ways) in zip(next ?? [], unlisted(next ?? [], planned: planned)) {
      let here = CityRail.Stop(name: stop.name, x: stop.x, y: stop.y, lines: [])
      let board = ways.isEmpty ? nil : try? await planner.board(here, vehicles: vehicles, now: now, hidden: hidden)
      more.append(board?.arrivals.filter { ways.contains(wayID($0)) && !endsHere($0.destination, stop: stop.name) } ?? [])
    }
    var leaves: [PhoneRow.Leave] = [], walks: [Int?]?
    if departures, looking == nil {
      let own = (try? await planner.nearby(here, vehicles: vehicles, now: now, hidden: hidden)) ?? []
      leaves = own.flatMap { stop in stop.lines.compactMap { PhoneRow.Leave($0, at: stop) } }
    } else if departures {
      walks = []
    }
    if departures, looking != nil, let rider = location.current ?? location.place {
      let fresh = PhoneFresh(vehicles, now: now, answered: reportedAt, stale: stale)
      var around: [(stop: CityPlanner.NearbyStop, arrivals: [CityPlanner.Arrival])] = []
      for (i, stop) in (next ?? []).enumerated() {
        // The list has the next few of each line, which are often gone by the time that the rider is there.
        let here = CityRail.Stop(name: stop.name, x: stop.x, y: stop.y, lines: [])
        let board = (try? await planner.board(here, vehicles: vehicles, now: now, hidden: hidden))?.arrivals ?? []
        let live = (stop.lines.flatMap(\.times) + board).filter { !endsHere($0.destination, stop: stop.name) }
        around.append((stop, live + (planned.indices.contains(i) ? planned[i] : [])))
      }
      let reach = (try? await planner.reach(from: rider, to: around)) ?? []
      walks = reach.map(\.walk)
      leaves = zip(around, reach).flatMap { phoneLeaves($0.arrivals, ready: $1.ready, at: $0.stop, fresh: fresh) }
    }
    guard !Task.isCancelled, hidden == hiddenAgencies, looking == look.place else { return }
    nearby = next ?? []
    nearbyLeaves = leaves
    nearbyWalks = walks
    nearbyDepartures = departures
    nearbyFrom = from
    nearbyPlanned = planned
    nearbyMore = more
    nearbyPlace = looking
  }

  /// The app has been away too long for the last list to stand.
  func forgetNearby() {
    nearby = nil
    nearbyPlanned = []
    nearbyMore = []
    nearbyLeaves = []
    nearbyWalks = nil
    look = CityLook()
  }

  /// The map has come to rest with `middle` in the middle, at `scale` points to a map unit.
  func mapRested(at middle: CityPlanner.Point, scale: Double) async {
    guard !look.isSettled(at: middle) else {
      if look.settled == nil { look.settle(at: middle) }
      return
    }
    guard !CityLook.onRider(middle, rider: location.place?.point, scale: scale) else { return look.look(at: nil, middle: middle) }
    let place = try? await planner.place(at: middle)
    guard !Task.isCancelled, let place else { return }
    look.look(at: place, middle: middle)
  }

  /// The map was moved for the rider: to where they are, or for something else than to look around.
  func mapMoved(to middle: CityPlanner.Point?) { look.settle(at: middle) }

  /// The map goes to where the rider is.
  func lookAtRider(middle: CityPlanner.Point) { look.look(at: nil, middle: middle) }

  /// The name of a way out of a stop, as its board has it.
  func directionName(_ direction: Int, at stop: CityRail.Stop, vehicles: [CitySnapshot.Vehicle], now: Double) async -> String? {
    let ways = (try? await planner.board(stop, vehicles: vehicles, now: now, hidden: hiddenAgencies))?.directions ?? []
    return ways.indices.contains(direction) ? ways[direction].name : nil
  }

  func resetBoard(returningTo name: String? = nil) {
    board = nil
    boardPlanned = []
    direction = nil
    returning = name
    failed = false
    loading = false
  }

  /// The feed failed, or starts over after the app was away. A ride waits for its next answer,
  /// however long the signal is out.
  func feedLost(_ feed: Feed = .lost) {
    self.feed = feed
    if feed == .off { stale = nil }  // Recorded data is never behind.
    missingSince = nil
  }

  func feedArrived(stale: Snapshot.Stale? = nil, at now: Double? = nil) {
    feed = .live
    reportedAt = now ?? reportedAt
    self.stale = stale
  }

  /// Whether a trip's estimate is too old to be called live, while its train or the feed is waited for.
  func updating(at now: Double) -> Bool {
    // Planned without the feed, a trip is as old as the reports that it is from.
    let reported = feed == .lost ? min(estimatedAt, reportedAt ?? estimatedAt) : estimatedAt
    return selected != nil && now - reported > 60
  }

  /// Notes when the trip has arrived: by current reports, or with the rider at the end of the walk.
  private func noteArrival(at now: Double) {
    guard let selected, step + 1 == selected.legs.count, let leg = selected.legs.last, let end = leg.over else {
      arrivedAt = nil
      return
    }
    // Only a train that is reporting is known to have arrived. A walk goes by the clock.
    let known = leg.walking || (progress.aboard && leg.tracked)
    // Without a position, a short walk only says what the plan was, and the train may still be on its way.
    if (leg.walking && progress.located && leg.metres < TripProgress.arrived) || (fed && !updating(at: now) && known && end <= now) {
      arrivedAt = arrivedAt ?? now
    } else if end > now {
      arrivedAt = nil
    }
  }

  /// Whether the Lock Screen can let go of the trip. Without a known arrival, it does so by itself later.
  func isOver(at now: Double) -> Bool { arrivedAt.map { now - $0 >= CityActivity.grace } ?? false }

  /// Without the feed, the trips whose train has yet to leave.
  private func pending(hidden: HiddenAgencies, now: Double) -> [Trip] {
    guard feed == .lost else { return [] }
    return (trips.isEmpty ? selected.map { [$0] } ?? [] : trips).filter { trip in
      guard let ride = trip.rides.first, ride.tracked, let at = ride.startAt else { return false }
      return at > now && !trip.rides.contains { hidden.hidesMode($0.mode) }
    }
  }

  /// What the rider has to do next, once the trip has started.
  func stage(at now: Double, badge: (CityPlanner.Leg) -> String) -> TripStage? {
    guard phase == .active, let selected else { return nil }
    return TripStage.of(selected, progress, now: now, fresh: !updating(at: now), badge: badge)
  }

  /// The rider says that this part of the trip is done.
  func stepDone(at now: Double) {
    guard let selected else { return }
    self.selected = progress.done(in: selected, now: now)
  }

  /// Back a part, or to the preview from the first.
  func stepBack() {
    guard let selected, progress.step > 0 || progress.aboard else {
      phase = .preview
      return
    }
    // Not off the last ride after all: they are still on it.
    if off { off = false } else { progress.back(in: selected) }
    // What was asked about the step is out of date.
    changes = [:]
    keep()
  }

  /// Whether there is a later train for a rider whose train may have left without them.
  func canMiss(at now: Double) -> Bool { selected.map { progress.canMiss(in: $0, now: now) } ?? false }

  func missedIt(at now: Double) {
    guard var trip = selected, progress.missed(in: &trip, now: now) else { return }
    selected = trip
  }

  /// Bring the trip in progress up to date, and move on along it.
  private func followTrip(vehicles: [CitySnapshot.Vehicle], now: Double) async {
    guard let trip = selected else { return }
    let (id, before) = (self.id, progress)
    var from = before
    // A trip planned from somewhere else starts there, not where the phone is.
    let starts = pair?.from.isLocation == true || before.step > 0
    let here = starts ? location.current : nil
    var next = trip, asked = trip
    var measured: CityPlanner.Point?
    var off = Set<Int>()
    if asks {
      let fresh = PhoneFresh(vehicles, now: now, answered: reportedAt, stale: stale)
      calledOff = TripOff.marked(trip, before, calledOff, now: now, said: { said($0, now) }) { ride in
        fresh.isFresh(ride.line) ? vehicles.first { $0.key == ride.vehicleId }.flatMap { due(ride, $0) } : nil
      }
      off = Set(trip.legs.indices.filter { TripOff.at($0, trip, before, calledOff) != nil })
      for i in off { asked.legs[i] = trip.legs[i].unseen }
      if off.contains(before.step) { from.stillWaits() }
    }
    if fed, !vehicles.isEmpty {
      // Nor is another that is called off offered in its place. Each round leaves at least one more of them out.
      var out = Set(calledOff.filter { $0.riding != true }.map(\.vehicleId)).subtracting([""])
      while true {
        let around = out.isEmpty ? vehicles : vehicles.filter { !out.contains($0.key) }
        guard let (followed, then) = await latest(asked, from, vehicles: around, now: now, here: here) else { break }
        // The rider may have ended the trip or pressed a button meanwhile.
        guard !Task.isCancelled, phase == .active, id == self.id, before == progress, trip == selected else { return }
        next = followed
        var changes = self.changes
        if asks {
          (next, changes) = await keepingOwn(trip, latest: followed, from: then, vehicles: around, now: now, here: here, off: off)
          guard !Task.isCancelled, phase == .active, id == self.id, before == progress, trip == selected else { return }
          let more = ([next] + changes.values.compactMap(\.trip)).flatMap(\.rides).filter { ride in
            !ride.vehicleId.isEmpty && !trip.vehicleIDs.contains(ride.vehicleId) && !out.contains(ride.vehicleId) && said(ride, now)?.isOff == true
          }
          if !more.isEmpty {
            out.formUnion(more.map(\.vehicleId))
            continue
          }
        }
        (self.changes, from) = (changes, then)
        measured = here?.point
        // A train that has dropped out of the reports keeps its last times, which soon stop being live.
        let train = followed.legs.dropFirst(before.step).first { !$0.walking }?.vehicleId ?? ""
        if train.isEmpty || vehicles.contains(where: { $0.key == train && now - $0.time < liveSeconds($0.line) }) { estimatedAt = now }
        break
      }
    } else if asks {
      heard(in: trip, off: off.min())
    }
    progress = from
    selected = progress.advance(next, now: now, here: measured, locating: starts && location.locating, asks: asks, off: off)
    noteArrival(at: now)
    if fed { (restoredAt, wasLost) = (wasLost ? now : restoredAt, false) } else if feed == .lost { wasLost = true }
    keep()
  }

  /// The trip by the latest reports, and where the rider is on it: still waiting for a bus from the timetable that turns up late.
  private func latest(_ trip: Trip, _ before: TripProgress, vehicles: [CitySnapshot.Vehicle], now: Double, here: Place?) async -> (Trip, TripProgress)? {
    func follow(_ aboard: Bool) async -> Trip? { try? await planner.follow(trip, step: before.step, aboard: aboard, vehicles: vehicles, now: now, here: here) }
    guard asks, before.mayWait(in: trip) else { return await follow(before.aboard).map { ($0, before) } }
    guard let waiting = await follow(false) else { return nil }
    guard TripChange.turnedUp(trip.legs[before.step], waiting.legs[before.step], now: now) else { return (await follow(true) ?? trip, before) }
    var then = before
    then.stillWaits()
    return (waiting, then)
  }

  /// Without reports there is nothing to offer, but what an agency has called off still is.
  private func heard(in trip: Trip, off step: Int?) {
    let before = changes.values.first { $0.off && $0.step == step }
    changes = changes.filter { !$0.value.off }
    guard let step else { return }
    let own = trip.legs[progress.step..<step].allSatisfy(\.walking)
    // Theirs comes before any change further on.
    if own { changes = [:] }
    changes[own ? .own : .connection] = TripChange(step: step, arrive: own ? nil : trip.legs[step - 1].endAt, missed: true, off: true, trip: before?.trip)
  }

  /// From the preview back to every way there.
  func showOptions() {
    if riding != nil {
      riding = nil
      missingSince = nil
      trips = []
      loading = true
    }
    phase = .choices
  }

  /// `riding` is the train to ride, from its next stop.
  func plan(_ next: Pair?, riding: String? = nil, commute: Commute? = nil) {
    self.commute = commute ?? (next != nil && wanted?.city == next?.to ? wantedBy : nil)
    after = nil
    resetBoard()
    self.riding = riding
    ridingDirection = nil
    notice = nil
    missingSince = nil
    id = UUID().uuidString
    trips = []
    selected = nil
    progress = TripProgress()
    (off, aside, changes, calledOff, restoredAt, wasLost) = (false, false, [:], [], nil, false)
    KeptTrip.forget(defaults)
    // A commute, or a trip from elsewhere, takes the place of the one being planned.
    if next != nil { planning.close() }
    pair = next
    phase = next == nil ? .browse : .choices
    loading = next != nil
  }

  /// A trip that was found elsewhere, ready to start.
  func take(_ trip: Trip, on pair: Pair, for commute: Commute? = nil) {
    plan(pair, commute: commute)
    (trips, selected, loading) = ([trip], trip, false)
  }

  /// Where the phone is, in the city. False when a newer fix has overtaken this one.
  func locate() async -> Bool {
    guard let fix = location.fix else { return false }
    let place = try? await planner.locate(fix)
    guard !Task.isCancelled, location.fix == fix else { return false }
    location.place = place
    location.message = place == nil ? "You’re outside San Francisco. Choose a starting point in the city." : nil
    return true
  }

  func locateCorridor(_ places: [TinyTransit.Place]) async {
    guard corridor.count != places.count, let points = try? await planner.locate(places) else { return }
    corridor = points
  }

  /// Where a place from the search is on this map. A corridor place goes by its coordinates, under its own name.
  func cityPlace(_ place: SearchPlace, among places: [TinyTransit.Place]) async -> Place? {
    if let city = place.city { return city }
    await locateCorridor(places)
    guard let id = place.corridor, let point = corridor[id] else { return nil }
    return Place(name: place.name, detail: "Station", x: point.x, y: point.y)
  }

  func refresh(stop: CityRail.Stop?, vehicles: [CitySnapshot.Vehicle], now: Double) async {
    if phase == .active {
      await followTrip(vehicles: vehicles, now: now)
      if aside, let stop {
        do { try await loadBoard(stop, vehicles: vehicles, now: now) } catch { failed = !Task.isCancelled }
        loading = false
      }
      return
    }
    let hidden = hiddenAgencies
    do {
      // A mode hidden after the trip started takes its ride with it.
      if self.riding != nil, let selected, selected.rides.contains(where: { hidden.hidesRailMode($0.mode) }) {
        self.riding = nil
        self.selected = nil
      }
      // A new ride has nothing to keep yet, so it is planned from the last report.
      if self.riding != nil, !fed, selected != nil { return }
      // Back from a moment away, keep what the rider was looking at until the feed answers.
      if feed == .waiting, (selected != nil && !trips.isEmpty) || (pair == nil && board?.arrivals.isEmpty == false) { return }
      let riding = self.riding
      var lost: String?
      if let pair {
        if let riding {
          var ride = CityPlanner.Ride()
          if let train = vehicles.first(where: { $0.key == riding }) {
            ride = try await planner.ride(train, to: pair.to, direction: ridingDirection, now: now)
          }
          guard !Task.isCancelled, hidden == hiddenAgencies, pair == self.pair, riding == self.riding, phase != .active else { return }
          if let trip = ride.trip, let leg = trip.legs.first, let start = leg.path.first {
            // The train has moved on since its card was open, so board where it calls next.
            self.pair = Pair(from: Place(name: leg.from, detail: "Station", x: start.x, y: start.y), to: pair.to)
            trips = [trip]
            selected = trip
            phase = .preview
            estimatedAt = now
            missingSince = nil
            ridingDirection = ride.direction
            failed = false
            loading = false
            return
          }
          // One bad report is not the end of the ride. Keep the last estimate meanwhile.
          if ride.next == nil, selected != nil {
            let since = missingSince ?? now
            missingSince = since
            if now - since < Self.rideGrace { return }
          }
          lost = ride.next == pair.to.name ? "That train’s next stop is \(pair.to.name)."
            : "That train can no longer take you to \(pair.to.name)."
        }
        // The route on screen stays while it runs, even when boarding elsewhere is now a little better.
        // Not a ride that was given up just now.
        let previewed = riding == nil && phase == .preview ? selected : nil
        let kept = riding == nil ? pending(hidden: hidden, now: now) : []
        let commute = self.commute
        let planned = if let commute {
          try await planner.trips(for: commute, from: pair.from, to: pair.to, vehicles: vehicles, now: now, hidden: hidden,
                                  stale: fed ? stale : nil, keeping: previewed)
        } else {
          try await planner.trips(from: pair.from, to: pair.to, vehicles: vehicles, now: now, hidden: hidden,
                                  stale: fed ? stale : nil, keeping: previewed)
        }
        let after: Double? = if let commute { try await planner.leaveAfter(commute, now: now) } else { nil }
        // In place of the same routes, whose known times would become a guess.
        let options = kept.filter { old in !planned.contains { $0.follows(old) } }
          + planned.map { new in kept.first { $0.follows(new) } ?? new }
        // Without any reports the planner lists what would run. Only an agency known to be reporting has lines left out.
        let closed = options.isEmpty
          ? try await !planner.trips(from: pair.from, to: pair.to, vehicles: [], now: now, hidden: hidden).isEmpty : false
        guard !Task.isCancelled, hidden == hiddenAgencies, pair == self.pair, riding == self.riding, commute == self.commute, phase != .active else { return }
        // A preview opened or closed meanwhile: plan again for what is on screen now.
        guard previewed == (riding == nil && phase == .preview ? selected : nil) else {
          return await refresh(stop: stop, vehicles: vehicles, now: now)
        }
        self.closed = closed
        self.after = after
        let current = selected.flatMap { previous in
          options.first { $0.vehicleIDs == previous.vehicleIDs && $0.follows(previous) }
            ?? options.first { $0.follows(previous) }
        }
        trips = options
        // A ride given up opens on the best way now, not on the line whose train was lost.
        let gaveUp = riding != nil
        if gaveUp {
          self.riding = nil
          missingSince = nil
          phase = .choices
          notice = lost
        } else if current == nil {
          phase = .choices
        }
        selected = gaveUp ? trips.first : current ?? trips.first
        estimatedAt = now
      } else if let stop {
        try await loadBoard(stop, vehicles: vehicles, now: now)
      }
      failed = false
    } catch {
      guard !Task.isCancelled, hidden == hiddenAgencies, phase != .active else { return }
      failed = true
      direction = nil
      board = nil
      trips = []
      selected = nil
      if pair != nil { phase = .choices }
    }
    loading = false
  }

  private func loadBoard(_ stop: CityRail.Stop, vehicles: [CitySnapshot.Vehicle], now: Double) async throws {
    let hidden = hiddenAgencies
    if board == nil { loading = true }
    let next = try await planner.board(stop, vehicles: vehicles, now: now, hidden: hidden)
    let planned = await self.planned([(stop.name, stop.x, stop.y)], vehicles: vehicles, now: now).first ?? []
    guard !Task.isCancelled, hidden == hiddenAgencies, shownPair == nil else { return }
    let name = directionName ?? returning
    returning = nil
    direction = name.flatMap { name in next.directions.firstIndex { $0.name == name } }
    // The board says who is leaving, so a run that ends here is on neither it nor the map.
    board = CityPlanner.Board(directions: next.directions, arrivals: next.arrivals.filter { !endsHere($0.destination, stop: stop.name) })
    boardPlanned = planned.filter { !endsHere($0.destination, stop: stop.name) }
  }
}

/// Only observe location in the foreground, while All SF or the search is open. No request
/// for access until the rider asks to locate themselves or plan a trip.
@MainActor @Observable
final class CityLocation: NSObject, @preconcurrency CLLocationManagerDelegate {
  @ObservationIgnored private lazy var manager: CLLocationManager = {
    let manager = CLLocationManager()
    manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
    manager.distanceFilter = 20
    manager.delegate = self
    return manager
  }()
  private var active = false
  private(set) var fix: LatLon?
  var place: CityPlanner.Place? { didSet { old = false } }
  /// The last fix is from before the app was away.
  private var old = false
  /// Where the phone is now, rather than where it last was.
  var current: CityPlanner.Place? { active && !old ? place : nil }
  /// Back in the app and about to find out where the phone is, for as long as that should take.
  var locating: Bool { active && old && Date.now.timeIntervalSince(since) < 20 }
  private var since = Date.distantPast
  /// Whether the system would ask the rider before giving a position. Nil until it has said.
  private(set) var undecided: Bool?
  var message: String?
  /// The rider said no, or location is off for the whole phone.
  private(set) var denied = false
  /// The system couldn't find the phone before it ever had, and keeps trying.
  private(set) var unfound = false
  var recenter = false

  func setActive(_ enabled: Bool) {
    if enabled, !active {
      since = .now
      forgetFailure()
    }
    active = enabled
    if enabled {
      locationManagerDidChangeAuthorization(manager)
    } else {
      old = true
      manager.stopUpdatingLocation()
    }
  }

  func request(center: Bool) {
    recenter = center
    if manager.authorizationStatus == .notDetermined {
      manager.requestWhenInUseAuthorization()
    } else {
      locationManagerDidChangeAuthorization(manager)
    }
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    undecided = manager.authorizationStatus == .notDetermined
    denied = [.denied, .restricted].contains(manager.authorizationStatus)
    guard active else { return }
    switch manager.authorizationStatus {
    case .authorizedAlways, .authorizedWhenInUse:
      // What was said while location was off is over.
      if fix == nil, !unfound { message = nil }
      manager.startUpdatingLocation()
    case .notDetermined: forgetFailure()
    default:
      manager.stopUpdatingLocation()
      unfound = false
      fix = nil
      place = nil
      message = "Location is off. Enter a starting point or choose a station below."
    }
  }

  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    guard active, let last = locations.last, last.horizontalAccuracy >= 0,
          abs(last.timestamp.timeIntervalSinceNow) < 120 else { return }
    let next = LatLon(lat: last.coordinate.latitude, lon: last.coordinate.longitude)
    // The phone hasn't moved while the app was away, so nothing will look its place up again. A
    // position saved from before then says nothing.
    if next == fix, place != nil, last.timestamp >= since { old = false }
    forgetFailure()
    fix = next
  }

  /// A new search, or a position, makes an earlier failure to find the phone old news.
  private func forgetFailure() {
    guard unfound else { return }
    unfound = false
    message = nil
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    // The system keeps trying after any other error, such as no signal in a tunnel. Until it has a
    // position the rider is most likely still where they last were.
    let denied = (error as? CLError)?.code == .denied
    guard active, denied || fix == nil else { return }
    unfound = !denied
    if denied { self.denied = true }
    fix = nil
    place = nil
    message = "Couldn’t find your location. Choose a starting point in San Francisco."
  }
}
