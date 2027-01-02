import Foundation
import JavaScriptCore
import Testing
@testable import TinyTransit

/// Saved commutes, which only the phone's new home shows, from the planner that ships in the app.
struct CommutesTests {
  @Test func bundledPlannerSavesACommuteAndSaysWhenToLeave() throws {
    let context = try #require(JSContext())
    context.setObject(String(decoding: try Repo.data("shared/data/city-network.json"), as: UTF8.self), forKeyedSubscript: "cityNetworkJSON" as NSString)
    context.evaluateScript(String(decoding: try Repo.data("shared/data/city-planner.js"), as: UTF8.self))
    let answer = context.evaluateScript("""
      const end = name => CityPlanner.commuteEnd(CityPlanner.search(name)[0]);
      const { commutes } = CityPlanner.putCommute([], { id: "1", name: "Work", from: "here", to: end("Ferry Building"), avoid: [] });
      const [kept] = CityPlanner.readCommutes(JSON.stringify(commutes));
      const train = { id: "first", line: "M", x: 665.21, y: 609.74, angle: 58, time: 1000 };
      const now = CityPlanner.commuteNow(kept, CityPlanner.locate(37.7675, -122.431), [train], 1000);
      [kept.name, now.state, now.trip.legs.find(l => l.kind === "ride").line, now.leaveAt >= 1000 && now.arriveAt > now.leaveAt].join(" ");
      """)?.toString()
    #expect(context.exception == nil)
    #expect(answer == "Work trip M true")
  }

  private let castro = Commute.Spot(name: "Castro", detail: "Station", lat: 37.7627, lon: -122.4352)
  private let ferry = Commute.Spot(name: "Ferry Building", detail: "Landmark", lat: 37.7955, lon: -122.3937)

  @Test func savesAndReadsCommutesThroughThePlanner() async throws {
    let planner = CityPlanner()
    let work = Commute(id: "1", name: " Work ", from: .place(castro), to: ferry, direct: true, after: 17 * 60 + 30)
    let saved = try await planner.put(work, in: [])
    let commutes = try #require(saved.commutes)
    #expect(commutes.first?.name == "Work" && commutes.first?.direct == true && commutes.first?.after == 1050)
    let store = try #require(UserDefaults(suiteName: "commutes \(UUID().uuidString)"))
    try Commutes.save(store, commutes)
    #expect(try await planner.commutes(in: Commutes.load(store)) == commutes)
    #expect(try await planner.put(Commute(id: "2", name: "", from: .here, to: ferry), in: commutes).problem == .name)
    #expect(try await planner.put(Commute(id: "2", name: "Round", from: .place(ferry), to: ferry), in: commutes).problem == .same)
    let home = Commute(id: "3", name: "Home", from: .place(ferry), to: castro)
    let order = try await planner.nearestFirst(commutes + [home], here: LatLon(lat: ferry.lat, lon: ferry.lon))
    #expect(order.map(\.id) == ["3", "1"])
    #expect(home.reversed?.from == .place(castro) && Commute(id: "4", name: "A", from: .here, to: ferry).reversed == nil)
  }

  @Test @MainActor func keepsNothingThatHasGoneSinceItWasOpened() async throws {
    let store = try #require(UserDefaults(suiteName: "commutes \(UUID().uuidString)"))
    let commutes = PhoneCommutes(planner: CityPlanner(), store: store)
    let work = Commute(id: "1", name: "Work", from: .place(castro), to: ferry)
    var office = work
    office.name = "Office"
    #expect(await commutes.save(work) == nil)
    #expect(await commutes.save(office, was: work) == nil)
    #expect(await commutes.delete(work) == .changed)
    #expect(commutes.list == [office] && commutes.shown == office)
    // As a session that runs out does.
    Commutes.clear(store)
    #expect(await commutes.save(work, was: office) == .changed)
    #expect(commutes.list.isEmpty && commutes.shown == nil)
    #expect(Commutes.load(store) == nil)
  }

  @Test func saysWhenToLeaveAndKeepsItWithoutASignal() async throws {
    let planner = CityPlanner()
    let here = try #require(try await planner.locate(LatLon(lat: 37.7675, lon: -122.431)))
    let train = CitySnapshot.Vehicle(id: "first", destination: "Embarcadero", mode: "metro", line: "M", x: 665.21, y: 609.74, angle: 58, time: 1000)
    let work = Commute(id: "1", name: "Work", from: .here, to: ferry, avoid: ["bus"])
    let now = try await planner.now(work, here: here, vehicles: [train], now: 1000)
    #expect(now.state == .trip && now.lines == "M" && now.times(at: 1000, later: nil)?.hasPrefix("Board ") == true)
    // The signal is gone, and so is every report. What was known stands until the train has left.
    let board = try #require(now.trip?.rides.first?.startAt)
    let down = try await planner.now(work, here: here, vehicles: [], now: 1010, down: true, before: now)
    #expect(down.trip?.rides.first?.vehicleId == "first" && down.confidence?.leave == .estimated)
    #expect(now.times(at: board + 1, later: nil) == nil)
    #expect(try await planner.now(work, here: nil, vehicles: [train], now: 1000).state == .locate)
  }

  // MARK: - Home's row

  /// Two minutes' walk from Church, where it is about to call on its way downtown.
  private let train = CitySnapshot.Vehicle(id: "first", destination: "Embarcadero", mode: "metro", line: "M", x: 665.21, y: 609.74, angle: 58, time: 1000)
  private let church = LatLon(lat: 37.7675, lon: -122.431)

  @MainActor private func keeping(_ all: Commute...) async throws -> PhoneCommutes {
    let store = try #require(UserDefaults(suiteName: "commutes \(UUID().uuidString)"))
    let commutes = PhoneCommutes(planner: CityPlanner(), store: store)
    for commute in all.reversed() { #expect(await commutes.save(commute) == nil) }
    return commutes
  }

  private func knowing(_ fix: LatLon?, hidden: HiddenAgencies = []) async throws -> PhoneCommutes.Known {
    var here: CityPlanner.Place?
    if let fix { here = try await CityPlanner().locate(fix) }
    return .init(here: here, fix: fix, vehicles: [train], now: 1000, hidden: hidden, stale: nil, down: false)
  }

  @Test @MainActor func showsTheNearestThatTheRiderIsNotAtAlready() async throws {
    let work = Commute(id: "1", name: "Work", from: .here, to: ferry), home = Commute(id: "2", name: "Home", from: .place(ferry), to: castro)
    let commutes = try await keeping(work, home)
    await commutes.refresh(try await knowing(LatLon(lat: ferry.lat, lon: ferry.lon)))
    #expect(commutes.shown == home)
    // One that was deleted while it was planned doesn't come back.
    let asked = try await knowing(church)
    async let planned: Void = commutes.refresh(asked)
    #expect(await commutes.delete(home) == nil)
    await planned
    #expect(commutes.list == [work] && commutes.shown != home)
  }

  @Test @MainActor func saysWhyThereIsNoTime() async throws {
    let commutes = try await keeping(Commute(id: "1", name: "Work", from: .here, to: ferry))
    await commutes.refresh(try await knowing(nil))
    func line(_ whereabouts: PhoneCommutes.Whereabouts, checking: Bool = false, down: Bool = false) -> PhoneCommutes.Line? {
      commutes.line(at: 1000, checking: checking, down: down, whereabouts: whereabouts)
    }
    #expect(line(.outside)?.text == "You’re outside San Francisco")
    #expect(line(.off)?.press == .use && line(.ask)?.press == .locate)
    #expect(line(.finding)?.press == PhoneCommutes.Press.none && line(.known, checking: true)?.press == PhoneCommutes.Press.none)
    #expect(line(.known, down: true)?.press == .retry)
    await commutes.refresh(try await knowing(church))
    let now = try #require(line(.known))
    #expect(now.title == "Work · M" && now.going != nil && now.press == .use)
    #expect(!now.spoken.contains("·") && !now.spoken.contains("~"))
    #expect(line(.known, down: true)?.going == nil)
    // One for later is shown, but not for setting off on now.
    let evening = try await keeping(Commute(id: "1", name: "Work", from: .here, to: ferry, after: 23 * 60))
    await evening.refresh(try await knowing(church))
    #expect(evening.line(at: 1000, checking: false, down: false, whereabouts: .known)?.going == nil)
  }

  @Test @MainActor func opensTheTripThatItsRowShows() async throws {
    let work = Commute(id: "1", name: "Work", from: .here, to: ferry, direct: true)
    let commutes = try await keeping(work), known = try await knowing(church)
    await commutes.refresh(known)
    let pair = try #require(await commutes.pair(for: work, here: known.here))
    #expect(await commutes.pair(for: work, here: nil) == nil)
    let planning = PhonePlanning()
    planning.begin(work, to: pair.to, pair: pair, after: nil)
    #expect(planning.page == .trips && planning.isFirst)
    await planning.refresh(CityPlanner(), world(known))
    let trips = try #require(planning.trips(now: known.now)).trips, first = try #require(trips.first), shown = try #require(commutes.answer?.trip)
    #expect(first.legs.map(\.line) == shown.legs.map(\.line) && first.rides.first?.vehicleId == shown.rides.first?.vehicleId)
    // Those without a transfer are first.
    let transfers = trips.map { $0.rides.count > 1 }
    #expect(transfers == transfers.filter { !$0 } + transfers.filter { $0 })
    planning.choose(first, origin: "")
    #expect(planning.canStart(try #require(planning.open), now: known.now))
    // Between other places it is an ordinary search.
    planning.set(from: pair.from, to: pair.from)
    #expect(planning.ask.commute == nil)
    // A start chosen for the commute's end keeps to it, and its trips are next.
    planning.begin(work, to: pair.to, pair: nil, after: nil)
    #expect(planning.page == .plan && planning.ask.from == nil)
    planning.set(from: pair.from, to: pair.to)
    #expect(planning.page == .trips && planning.ask.commute == work)
  }

  private func world(_ known: PhoneCommutes.Known, at now: Double? = nil) -> PhonePlanning.World {
    .init(vehicles: known.vehicles, now: now ?? known.now, stale: known.stale, hidden: known.hidden, off: [], here: known.here)
  }

  @Test @MainActor func startsNothingBeforeItsTimeToLeaveAfter() async throws {
    // The clock at 1000 is 4:16 in the afternoon, and the trips are for 5:00.
    let work = Commute(id: "1", name: "Work", from: .here, to: ferry, after: 17 * 60)
    let known = try await knowing(church), planner = CityPlanner(), planning = PhonePlanning()
    let commutes = try await keeping(work)
    await commutes.refresh(known)
    let pair = try #require(await commutes.pair(for: work, here: known.here)), after = try #require(try await planner.leaveAfter(work, now: known.now))
    planning.begin(work, to: pair.to, pair: pair, after: after)
    await planning.refresh(planner, world(known))
    let first = try #require(planning.trips(now: known.now)?.trips.first)
    #expect(after == 3600 && first.sets >= after && first.route == commutes.answer?.trip?.route)
    planning.choose(first, origin: "")
    let open = try #require(planning.open)
    #expect(planning.ask.later(than: known.now) == after && !planning.canStart(open, now: known.now))
    // Once it has come, they can.
    await planning.refresh(planner, world(known, at: after))
    #expect(planning.ask.later(than: after) == nil)
    // Leaving now instead is the rider's choice.
    planning.leaveNow()
    #expect(planning.page == .trips && planning.ask.later(than: known.now) == nil && planning.ask.commute == work)
  }

  @Test @MainActor func keepsToItsPreferencesFromAStartChosenLate() async throws {
    let work = Commute(id: "1", name: "Work", from: .here, to: ferry, avoid: ["metro"], after: 17 * 60)
    let known = try await knowing(church), here = try #require(known.here), planning = PhonePlanning(), planner = CityPlanner()
    let to = try #require(await PhoneCommutes(planner: planner, store: UserDefaults.standard).end(of: work))
    let moved = CityPlanner.Place(name: here.name, detail: "", x: here.x + 9, y: here.y), other = CityPlanner.Place(name: "Elsewhere", detail: "", x: here.x + 20, y: here.y)
    // The phone is found while the search is open.
    for start in [here, moved, other] {
      planning.begin(work, to: to, pair: nil, after: 3600)
      planning.located(here, problem: nil, now: 1000)
      #expect(planning.page == .plan && planning.ask.from == here)
      planning.set(from: start, to: to)
      #expect(planning.page == .trips && planning.ask.commute == work && planning.ask.after == 3600)
    }
    // With the search left, and the trips found from where the phone is, it has its start.
    planning.begin(work, to: to, pair: nil, after: 3600)
    planning.located(here, problem: nil, now: 1000)
    planning.find(here: here, problem: nil, now: 1000)
    #expect(planning.page == .trips && planning.ask.commute == work)
    planning.edit()
    planning.set(from: other, to: to)
    #expect(planning.page == .plan && planning.ask.commute == nil)
    // Later on, where the rider is now is no other start, and another place is.
    planning.begin(work, to: to, pair: .init(from: here, to: to), after: 3600)
    planning.edit()
    planning.set(from: moved, to: to)
    #expect(planning.page == .plan && planning.ask.commute == work)
    planning.set(from: other, to: to)
    #expect(planning.page == .plan && planning.ask.commute == nil && planning.ask.after == nil)
  }

  @Test @MainActor func leavesOutWhatTheCommuteAvoids() async throws {
    let known = try await knowing(church), here = try #require(known.here), planner = CityPlanner()
    try await planner.setRailTimetable()
    let any = Commute(id: "1", name: "Work", from: .here, to: ferry)
    let without = Commute(id: "1", name: "Work", from: .here, to: ferry, avoid: ["metro"])
    let to = try #require(await PhoneCommutes(planner: planner, store: UserDefaults.standard).end(of: any))
    // Tuesday, January 5, 2027, 9:00 AM.
    let time = TripTime(mode: .leave, at: 1_799_168_400)
    for timed in [false, true] {
      let now = timed ? time.at - 3600 : known.now
      func metro(_ commute: Commute) async throws -> Bool {
        let planning = PhonePlanning()
        planning.begin(commute, to: to, pair: .init(from: here, to: to), after: nil)
        if timed {
          planning.openTime(from: "time", now: now)
          planning.draft = TripTimeDraft(time, now: now)
          planning.applyTime(here: here, problem: nil, now: now)
        }
        #expect(planning.page == .trips && planning.ask.commute == commute)
        await planning.refresh(planner, .init(vehicles: timed ? [] : known.vehicles, now: now, stale: nil, hidden: [], off: [], here: here))
        return try #require(planning.trips(now: now)).trips.contains { $0.rides.contains { $0.mode == "metro" } }
      }
      let usual = try await metro(any), avoided = try await metro(without)
      #expect(usual && !avoided, "\(timed ? "timed" : "now")")
    }
  }

  @Test @MainActor func leavesOutWhatTheRiderHasHidden() async throws {
    let commutes = try await keeping(Commute(id: "1", name: "Work", from: .here, to: ferry))
    await commutes.refresh(try await knowing(church, hidden: .all))
    #expect(commutes.answer?.trip?.rides.isEmpty ?? true)
  }

  @Test @MainActor func signingOutTakesThemOffTheScreen() async throws {
    let store = try #require(UserDefaults(suiteName: "commutes \(UUID().uuidString)"))
    let commutes = PhoneCommutes(planner: CityPlanner(), store: store)
    #expect(await commutes.save(Commute(id: "1", name: "Work", from: .place(castro), to: ferry)) == nil)
    Commutes.clear(store)
    commutes.clear()
    #expect(commutes.list.isEmpty && commutes.shown == nil && commutes.cleared == 1)
    await commutes.load()
    #expect(commutes.list.isEmpty)
  }

  // MARK: - The list and the form

  @Test @MainActor func backGoesToTheListOnceThereIsOne() async throws {
    let commutes = try await keeping()
    let page = PhoneCommutesPage(first: Commute(id: "1", name: "Work", from: .place(castro), to: ferry))
    #expect(!page.back() && page.draft != nil)
    page.name = String(repeating: "a", count: Commute.longestName + 5)
    #expect(page.name.count == Commute.longestName)
    page.name = "  "
    page.direct = true
    await page.save(in: commutes)
    let saved = try #require(commutes.list.first)
    #expect(page.draft == nil && page.last == "1" && saved.name == "My trip" && saved.direct == true && saved.after == nil)
    page.edit(saved)
    #expect(page.back() && page.draft == nil)
    page.edit(saved)
    page.reverse()
    await page.save(in: commutes)
    #expect(commutes.list.first?.to == castro)
  }

  @Test @MainActor func keepsTheTimeToLeaveAfter() async throws {
    let commutes = try await keeping()
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "America/Los_Angeles"))
    let morning = try #require(calendar.date(from: DateComponents(year: 2027, month: 1, day: 4, hour: 8, minute: 20)))
    let page = PhoneCommutesPage(first: Commute(id: "1", name: "Work", from: .place(castro), to: ferry), now: morning)
    page.later = true
    await page.save(in: commutes)
    #expect(commutes.list.first?.after == 9 * 60)
    page.edit(try #require(commutes.list.first), now: morning)
    page.time = morning
    await page.save(in: commutes)
    #expect(commutes.list.first?.after == 8 * 60 + 20)
  }

  @Test @MainActor func saysWhatIsWrongUntilItIsChanged() async throws {
    let work = Commute(id: "1", name: "Work", from: .place(castro), to: ferry)
    let commutes = try await keeping(work)
    let page = PhoneCommutesPage()
    page.edit(work)
    #expect(await commutes.delete(work) == nil)
    await page.save(in: commutes)
    #expect(page.problem == .changed && page.draft != nil && !page.saving)
    page.name = "Office"
    #expect(page.problem == nil)
  }
}
