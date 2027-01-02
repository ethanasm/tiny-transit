import Foundation
import Synchronization
import Testing
@testable import TinyTransit

private final class MemoryShelf: Shelf {
  private let kept = Mutex<[String: Data]>([:])
  func read(_ name: String) -> Data? { kept.withLock { $0[name] } }
  func write(_ name: String, _ data: Data?) -> Bool { kept.withLock { $0[name] = data }; return true }
}

/// Someone signs out just as a pass is written.
private final class SignsOut: Shelf {
  private let shelf = MemoryShelf()
  func read(_ name: String) -> Data? { shelf.read(name) }
  func write(_ name: String, _ data: Data?) -> Bool {
    if name == "pass", data != nil { _ = (shelf.write("key", nil), shelf.write("pass", nil)) }
    return shelf.write(name, data)
  }
}

private let noon = Date(timeIntervalSince1970: 1_798_833_600)  // 2027-01-01 12:00 in San Francisco
private let powell = WidgetStop(id: "1", title: "Work", name: "Powell", x: 1, y: 2)
private let castro = WidgetStop(id: "2", title: "Castro", name: "Castro", x: 3, y: 4)
private let server = URL(string: "https://example.test")!
private let session = WidgetKey(server: server, proof: .session("s1"))

private func store(_ stops: [WidgetStop] = [powell], key: WidgetKey? = session, pass: String? = nil) -> WidgetStore {
  let store = WidgetStore(files: MemoryShelf(), secrets: MemoryShelf())
  store.stops = stops
  store.key = key
  store.pass = pass
  return store
}

private func line(_ name: String = "N", _ minutes: Double..., live: Bool = true, behind: Bool = false) -> StopLine {
  StopLine(line: name, mode: "metro", destination: "Ocean Beach", behind: behind,
           times: minutes.map { .init(at: noon.timeIntervalSince1970 + $0 * 60, live: live) })
}

struct WidgetMomentTests {
  private func board(_ lines: StopLine...) -> StopBoard { StopBoard(stop: powell, updated: noon, lines: lines) }

  @Test func countsDownForFiveMinutesThenShowsClockTimesThenNothing() {
    let moments = board(line("N", 3.5, 20, 60)).moments(from: noon)
    #expect(moments.prefix(5).map { $0.lines[0].departures[0].minutes } == [3, 2, 1, 0, 16])
    #expect(moments.prefix(5).allSatisfy { $0.age == .current })
    #expect(moments[5].date == noon + 300 && moments[5].age == .old)
    #expect(moments[5].lines[0].departures.map(\.minutes) == [nil, nil])
    #expect(!moments[5].lines[0].departures.contains { $0.live })
    // One more when the 20-minute one has left.
    #expect(moments[6].date == noon + 1201 && moments[6].lines[0].departures.count == 1)
    #expect(moments.count == 8 && moments[7].date == noon + StopBoard.lasts)
    #expect(moments[7].age == .expired && moments[7].lines.isEmpty)
  }

  @Test func neverShowsADepartureThatLeftAMinuteAgo() {
    let moments = board(line("N", 10, 10.3, 10.6, 11.4, 30)).moments(from: noon)
    for (moment, next) in zip(moments, moments.dropFirst()) where moment.age != .expired {
      let first = moment.lines.first?.departures.first?.at
      if let first { #expect(next.date.timeIntervalSince(first) <= 62) }
      #expect(next.date > moment.date)
    }
  }

  @Test func timesThatWereBehindAlreadyAreNeverCountedDown() {
    let moment = board(line("N", 5, behind: true), line("J", 4)).moment(at: noon)
    #expect(moment.lines.map(\.line) == ["J", "N"])
    #expect(moment.lines[0].departures[0].minutes == 4 && moment.lines[1].departures[0].minutes == nil)
  }

  @Test func roundsOnlyEstimatesToTheNearestMinute() {
    let shown = board(line("N", 4.7), line("J", 4.8, live: false)).moment(at: noon).lines
    #expect(shown.map { $0.departures[0].minutes } == [4, 5])
  }

  @Test func withoutSignalNothingIsLeftAfterFiveMinutes() {
    let moments = board(line("N", 3.5, 20)).moments(from: noon + 60, reached: false)
    #expect(moments.map(\.age) == [.current, .current, .current, .current, .expired])
    #expect(moments.last?.date == noon + 300 && moments.last?.lines.isEmpty == true)
    #expect(board(line("N", 20)).moments(from: noon + 600, reached: false).map(\.age) == [.expired])
  }

  @Test func anOldAnswerShownLateStartsWhereItIs() {
    #expect(board(line("N", 20)).moments(from: noon + 600).first?.age == .old)
    let late = board(line("N", 90)).moments(from: noon + 3600)
    #expect(late.count == 1 && late[0].age == .expired)
    // The clock was set back.
    #expect(board(line("N", 90)).moment(at: noon - 600).age == .expired)
  }
}

struct DepartureWordsTests {
  private let stop = {
    var stop = WidgetStop(id: "1", title: "16th St Mission", name: "16th St Mission", x: 1, y: 2, lines: ["Yellow"])
    stop.badges = ["Yellow": StopBadge(text: "Y", color: "#ffdd33", textColor: "#101e30")]
    return stop
  }()
  private func yellow(_ minutes: Double..., live: Bool = false, scheduled: Bool? = nil, behind: Bool = false) -> StopLine {
    StopLine(line: "Yellow", mode: "bart", destination: "Antioch", behind: behind,
             times: minutes.map { .init(at: noon.timeIntervalSince1970 + $0 * 60, live: live, scheduled: scheduled) })
  }
  private func words(_ lines: [StopLine], after minutes: Double = 0, reached: Bool = true) -> DepartureWords {
    DepartureWords(stop, StopBoard(stop: stop, updated: noon, lines: lines).moment(at: noon + minutes * 60, reached: reached))
  }

  @Test func saysTheNextOneTheOneAfterAndHowOldItIs() {
    let shown = words([yellow(7, 22)])
    #expect(shown.badge?.text == "Y" && shown.title == "16th St Mission" && shown.time == "~7 min")
    #expect(shown.detail == "Antioch · Then ~22 min" && shown.age == "Just now")
    #expect(shown.spoken == "16th St Mission, Yellow to Antioch, about 7 minutes, then about 22 minutes, Just now")
    let later = words([yellow(7, 22, live: true)], after: 2)
    #expect(later.detail == "Antioch · Then 20 min" && later.age == "2 min ago")
    #expect(words([yellow(0.4, live: true)]).time == "Now")
  }

  @Test func theOneAfterCanBeSignedForSomewhereElse() {
    let short = StopLine(line: "Yellow", mode: "bart", destination: "Pittsburg / Bay Point", behind: false, times: [.init(at: noon.timeIntervalSince1970 + 1020, live: false)])
    let shown = words([yellow(7, 37), short])
    #expect(shown.detail == "Antioch · Then ~17 min to Pittsburg / Bay Point")
    #expect(shown.spoken.contains("then about 17 minutes to Pittsburg / Bay Point"))
  }

  @Test func saysThatTheOneAfterIsFromTheTimetable() {
    var line = yellow(7, 50)
    line.times[1].scheduled = true
    #expect(words([line]).detail == "Antioch · Then 12:50 PM scheduled")
  }

  @Test func oldTimesAreClockTimes() {
    let shown = words([yellow(20, 35)], after: 6)
    #expect(shown.time == "12:20 PM" && shown.detail == "Antioch · Then 12:35 PM" && shown.age == "Updated 12:00 PM")
  }

  @Test func theTimetableIsNeverCountedDown() {
    let shown = words([yellow(20, 35, scheduled: true)])
    #expect(shown.time == "12:20 PM" && shown.detail == "Antioch · Scheduled")
  }

  @Test func saysWhenItsAgencyIsBehind() {
    #expect(words([yellow(20, behind: true)]).age == "Reports are behind")
  }

  @Test func withoutTimesItSaysSo() {
    let lost = words([yellow(20)], after: 11, reached: false)
    #expect(lost.badge?.text == "Y" && lost.time == "—" && lost.detail == "Live times unavailable" && lost.age == "Updated 12:00 PM")
    #expect(DepartureWords(stop, nil).detail == "Live times unavailable")
    #expect(words([]).detail == "No live departures")
  }
}

struct WidgetPaceTests {
  private func wait(_ board: StopBoard?, reached: Bool = true, at now: Date = noon) -> Double {
    WidgetPace.next(after: board, reached: reached, now: now, random: 0.5).timeIntervalSince(now) / 60
  }

  @Test func asksTwiceAnHourAndSoonerWhenTimesRunOut() {
    #expect(wait(StopBoard(stop: powell, updated: noon, lines: [line("N", 5, 50)])) == 30)
    #expect(wait(StopBoard(stop: powell, updated: noon, lines: [line("N", 5, 20)])) == 20)
    #expect(wait(StopBoard(stop: powell, updated: noon, lines: [line("N", 5)])) == 15)
    #expect(wait(StopBoard(stop: powell, updated: noon, lines: [])) == 30)
    #expect(wait(nil, reached: false) == 15)
  }

  @Test func sleepsFromOneToFive() {
    let night = noon + 12.75 * 3600  // 12:45 AM
    #expect(wait(nil, at: night) == 4.25 * 60 + 7.5)
    #expect(wait(nil, at: night - 3600) == 30)
  }

  @Test func asksAboutFortyTimesADay() {
    var now = noon, asked = 0
    while now < noon + 86400 {
      asked += 1
      now = WidgetPace.next(after: nil, reached: true, now: now, random: 0)
    }
    #expect(asked <= 42)
  }
}

/// Answers by route, in order, the last one again and again.
private final class Answers: Sendable {
  private struct State { var answers: [String: [(Int, String)]]; var calls: [String] = [] }
  private let state: Mutex<State>
  private let date: String?
  init(_ answers: [String: [(Int, String)]], date: String? = nil) {
    state = Mutex(State(answers: answers))
    self.date = date
  }
  var calls: [String] { state.withLock { $0.calls } }

  func send(_ request: URLRequest) -> (Data, URLResponse) {
    let route = String(request.url!.path().split(separator: "/").last!)
    let sent = request.value(forHTTPHeaderField: "Authorization") ?? request.httpBody.map { String(decoding: $0, as: UTF8.self) } ?? "nothing"
    let (status, text) = state.withLock { s in
      s.calls.append("\(route) \(sent)")
      guard let list = s.answers[route], let first = list.first else { return (500, "") }
      if list.count > 1 { s.answers[route] = Array(list.dropFirst()) }
      return first
    }
    return (Data(text.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: date.map { ["Date": $0] })!)
  }
}

struct WidgetFeedTests {
  private static let good = "\(Int(noon.timeIntervalSince1970) + 3000).sig", new = "\(Int(noon.timeIntervalSince1970) + 3600).new"
  private static let pass = (200, #"{"pass":"\#(new)"}"#)

  private func feed(_ store: WidgetStore, _ answers: Answers, lines: [StopLine] = [line("N", 5)], during: @escaping @Sendable () -> Void = {},
                    slept: @escaping @Sendable () -> Void = {}, now: @escaping @Sendable () -> Date = { noon }) -> WidgetFeed {
    WidgetFeed(store: store, send: { let answer = answers.send($0); during(); return answer }, read: { _, stops, _ in stops.map { _ in lines } },
               now: now, sleep: { _ in slept() })
  }

  @Test func asksNothingWithoutAStopOrAKey() async {
    let answers = Answers([:])
    #expect(await feed(store([]), answers).answer(for: "1") == .noStop)
    #expect(await feed(store(key: nil), answers).answer(for: "1") == .locked)
    #expect(answers.calls.isEmpty)
  }

  @Test func usesTheAppsPassAndOneAnswerForEveryStop() async {
    let store = store([powell, castro], pass: Self.good), answers = Answers(["sf-vehicles": [(200, "{}")]])
    let feed = feed(store, answers)
    async let first = feed.answer(for: "1"), second = feed.answer(for: "2")
    let boards = await [first, second]
    #expect(boards == [powell, castro].map { .board(StopBoard(stop: $0, updated: noon, lines: [line("N", 5)]), reached: true) })
    #expect(answers.calls == ["sf-vehicles Bearer \(Self.good)"])
  }

  @Test func getsAPassWithWhateverOpenedTheApp() async {
    let answers = Answers(["sf-vehicles": [(200, "{}")], "pass": [Self.pass]])
    let store = store(key: WidgetKey(server: server, proof: .record("signed")), pass: "1.old")
    _ = await feed(store, answers).answer(for: "1")
    #expect(answers.calls == [#"pass {"transaction":"signed"}"#, "sf-vehicles Bearer \(Self.new)"])
    #expect(store.pass == Self.new)
  }

  @Test func aRefusedPassIsReplacedOnce() async {
    let answers = Answers(["sf-vehicles": [(402, ""), (200, "{}")], "pass": [Self.pass]])
    guard case .board(_, reached: true) = await feed(store(pass: Self.good), answers).answer(for: "1") else { Issue.record("no board"); return }
    #expect(answers.calls == ["sf-vehicles Bearer \(Self.good)", "pass Bearer s1", "sf-vehicles Bearer \(Self.new)"])
  }

  @Test(arguments: [401, 402]) func aClearNoLeavesNothingToShowOrAskWith(_ status: Int) async {
    let store = store(), answers = Answers(["pass": [(status, "")]])
    store.boards = [StopBoard(stop: powell, updated: noon - 600, lines: [line("N", 5)])]
    let feed = feed(store, answers)
    #expect(await feed.answer(for: "1") == .locked)
    #expect(store.key == nil && store.pass == nil && store.boards.isEmpty && store.stops == [powell])
    #expect(await feed.answer(for: "1") == .locked)
    #expect(answers.calls.count == 1)
  }

  @Test func troubleKeepsTheLastAnswerWithItsOwnAge() async {
    let store = store(pass: Self.good), answers = Answers(["sf-vehicles": [(503, "")]])
    #expect(await feed(store, answers).answer(for: "1") == .unreachable)
    let old = StopBoard(stop: powell, updated: noon - 600, lines: [line("N", 5)])
    store.boards = [old]
    #expect(await feed(store, answers).answer(for: "1") == .board(old, reached: false))
    #expect(store.key == session)
  }

  @Test func someoneWhoSignsOutMeanwhileLeavesNothingBehind() async {
    let store = store(pass: Self.good), answers = Answers(["sf-vehicles": [(200, "{}")]])
    let feed = feed(store, answers, during: { store.stops = []; store.lock() })
    #expect(await feed.answer(for: "1") == .locked)
    #expect(store.boards.isEmpty && store.pass == nil)
  }

  @Test func signingOutWhileThePassIsKeptLeavesNoPass() async {
    let secrets = SignsOut(), store = WidgetStore(files: MemoryShelf(), secrets: secrets)
    store.stops = [powell]
    store.key = session
    #expect(await feed(store, Answers(["pass": [Self.pass]])).answer(for: "1") == .locked)
    #expect(store.pass == nil && store.key == nil)
  }

  @Test func aStopSavedDuringARequestGetsOneOfItsOwn() async {
    let store = store(pass: Self.good), answers = Answers(["sf-vehicles": [(200, "{}")]]), gate = Mutex(false)
    let feed = WidgetFeed(store: store, send: { request in
      let answer = answers.send(request)
      while !gate.withLock({ $0 }) { await Task.yield() }
      return answer
    }, read: { _, stops, _ in stops.map { _ in [line("N", 5)] } }, now: { noon })
    async let first = feed.answer(for: "1")
    while answers.calls.isEmpty { await Task.yield() }
    store.stops = [powell, castro]
    async let second = feed.answer(for: "2")
    for _ in 0..<1000 { await Task.yield() }
    gate.withLock { $0 = true }
    _ = await first
    #expect(await second == .board(StopBoard(stop: castro, updated: noon, lines: [line("N", 5)]), reached: true))
    #expect(answers.calls.count == 2)
  }

  @Test func aStopThatWasChangedDoesNotShowItsOldTimes() async {
    let store = store(pass: Self.good), answers = Answers(["sf-vehicles": [(503, "")]])
    var narrowed = powell
    narrowed.lines = ["N"]
    store.boards = [StopBoard(stop: powell, updated: noon, lines: [line("J", 5)])]
    store.stops = [narrowed]
    #expect(await feed(store, answers).answer(for: "1") == .unreachable)
  }

  @Test func waitsOnceForPredictionsThatNobodyHadAskedFor() async {
    let store = store(pass: Self.good), answers = Answers(["sf-vehicles": [(200, "{}")]]), slept = Mutex(0)
    _ = await feed(store, answers, lines: [line("N", 5, live: false)], slept: { slept.withLock { $0 += 1 } }).answer(for: "1")
    #expect(slept.withLock { $0 } == 1 && answers.calls.count == 2)
    // Nor do trains that are only in the timetable.
    let night = StopLine(line: "N", mode: "metro", destination: "Ocean Beach", behind: false, times: [.init(at: 1, live: false, scheduled: true)])
    #expect(!WidgetFeed.awaitsPredictions([StopBoard(stop: powell, updated: noon, lines: [night])]))
    // BART never has any.
    let bart = StopLine(line: "Yellow-S", mode: "bart", destination: "SFO", behind: false, times: [.init(at: 1, live: false)])
    #expect(!WidgetFeed.awaitsPredictions([StopBoard(stop: powell, updated: noon, lines: [bart])]))
  }

  @Test func aPhoneWhoseClockIsFastStillCountsRight() async {
    // The phone says 12:03 when it is noon.
    let answers = Answers(["sf-vehicles": [(200, "{}")]], date: "Fri, 01 Jan 2027 20:00:00 GMT")
    let answer = await feed(store(pass: Self.good), answers, now: { noon + 180 }).answer(for: "1")
    guard case .board(let board, _) = answer else { Issue.record("no board"); return }
    #expect(board.moment(at: noon + 180).lines[0].departures[0].minutes == 5)
  }
}

@MainActor
struct WidgetDeskTests {
  private final class Count { var reloads = 0 }
  private let count = Count()
  private func desk(_ store: WidgetStore) -> WidgetDesk { WidgetDesk(store: store) { [count] in count.reloads += 1 } }

  @Test func nothingIsSharedUntilAStopIsSaved() {
    let store = store([], key: nil), desk = desk(store)
    desk.open(session, pass: "p")
    #expect(store.key == nil && store.pass == nil && count.reloads == 0)
    desk.save([powell])
    #expect(store.key == session && store.pass == "p" && count.reloads == 1)
    desk.open(session, pass: "p2")
    #expect(store.pass == "p2" && count.reloads == 1)
    desk.save([])
    #expect(store.key == nil && store.pass == nil && store.stops.isEmpty)
  }

  @Test func aLapseKeepsTheStopsAndSigningOutKeepsNothing() {
    let store = store(pass: "p"), desk = desk(store)
    store.boards = [StopBoard(stop: powell, updated: noon, lines: [])]
    desk.lock()
    #expect(store.key == nil && store.boards.isEmpty && store.stops == [powell] && count.reloads == 1)
    desk.open(session, pass: "p2")
    #expect(store.key == session && count.reloads == 2)
    desk.forget()
    #expect(store.key == nil && store.pass == nil && store.stops.isEmpty && count.reloads == 3)
    desk.save([powell])
    #expect(store.key == nil)
  }

  @Test func someoneElsesTimesGoWhenTheyOpenTheApp() {
    let store = store(pass: "p"), desk = desk(store)
    store.boards = [StopBoard(stop: powell, updated: noon, lines: [])]
    desk.open(WidgetKey(server: server, proof: .session("s2")), pass: "p2")
    #expect(store.boards.isEmpty)
  }

  @Test func theSameWayOutOfAStopIsKeptOnceAndAtMostTen() {
    let store = store([]), desk = desk(store)
    func stop(_ i: Int, _ toward: String = "Ocean Beach", x: Double = 0) -> WidgetStop {
      WidgetStop(id: UUID().uuidString, title: "Stop \(i)", name: "Stop \(i)", x: x, y: 0, lines: ["N"], toward: toward)
    }
    let first = desk.add(stop(0), in: desk.era)
    #expect(first != nil && desk.add(stop(0, x: 5), in: desk.era) == first && desk.stops.count == 1)
    #expect(desk.add(stop(0, "Downtown"), in: desk.era) != nil)
    for i in 1...8 { #expect(desk.add(stop(i), in: desk.era) != nil) }
    #expect(desk.isFull && desk.add(stop(20), in: desk.era) == nil && desk.stops.count == WidgetStore.most)
    if let first { desk.remove(first) }
    #expect(!desk.isFull && desk.add(stop(20), in: desk.era) != nil)
  }

  @Test func stopsFollowTheMapWhenAnUpdateMovesIt() {
    let desk = desk(store([]))
    let kept = desk.add(WidgetStop(id: "1", title: "Castro", name: "Castro", x: 3, y: 4, lines: ["K"]), in: desk.era)
    let moved = CityRail.Stop(name: "Castro", x: 5, y: 6, lines: ["K", "L"]), bus = CityRail.Stop(name: "Castro", x: 3, y: 4, lines: ["24"])
    desk.settle([bus, moved])
    #expect(desk.stops.map { [$0.x, $0.y] } == [[5, 6]] && desk.stops.first?.id == kept?.id)
    let count = count.reloads
    desk.settle([bus, moved])
    desk.settle([])
    #expect(self.count.reloads == count && desk.stops.count == 1)
  }

  /// Across Mission Street at 3rd, where each pole has the 14 one way and no name for it.
  @Test func theOtherWayFromThePoleAcrossTheStreetIsAnotherFavorite() {
    let desk = desk(store([])), era = desk.era
    func pole(_ id: String, _ x: Double, _ y: Double, way: Int) -> WidgetStop {
      WidgetStop(id: id, title: "Mission St & 3rd St", name: "Mission St & 3rd St", x: x, y: y, lines: ["14"], way: way)
    }
    #expect(desk.add(pole("1", 996, 413, way: 1), in: era)?.id == "1")
    #expect(desk.add(pole("2", 1003, 409, way: 0), in: era)?.id == "2")
    #expect(desk.add(pole("3", 997, 413, way: 1), in: era)?.id == "1" && desk.stops.count == 2)
    // Without its own pole on the map, a stop further off isn't it.
    desk.settle([CityRail.Stop(name: "Mission St & 3rd St", x: 1100, y: 409, lines: ["14"])])
    #expect(desk.stops.map(\.x) == [996, 1003])
  }

  @Test func aBusStopBesideTrainsFollowsTheMapToo() {
    let desk = desk(store([]))
    #expect(desk.add(WidgetStop(id: "1", title: "Church", name: "Church St & Duboce Ave", x: 3, y: 4, lines: ["22"]), in: desk.era) != nil)
    desk.settle([CityRail.Stop(name: "Church St & Duboce Ave", x: 300, y: 4, lines: ["J"])])
    #expect(desk.stops.first?.x == 3)
    desk.settle([CityRail.Stop(name: "Church St & Duboce Ave", x: 8, y: 4, lines: ["N"])])
    #expect(desk.stops.first?.x == 8)
  }

  @Test func aStopChosenBeforeSigningOutIsNotKept() {
    let desk = desk(store([])), era = desk.era
    desk.forget()
    #expect(desk.add(powell, in: era) == nil && desk.stops.isEmpty)
  }

  @Test func theNextRiderGetsTheSafeSetting() {
    let store = store(), desk = desk(store)
    #expect(desk.hidesWhenLocked)
    desk.hidesWhenLocked = false
    #expect(!store.hidesWhenLocked && count.reloads == 1)
    desk.forget()
    #expect(store.hidesWhenLocked)
  }

  @Test func onlyTheWidgetsOwnAddressesFindAStop() {
    let desk = desk(store())
    #expect(desk.stop(for: powell.url) == powell)
    for other in ["tinytransit://stop/9", "tinytransit://trip/1", "https://stop/1", "tinytransit://stop"] {
      #expect(desk.stop(for: URL(string: other)!) == nil)
    }
  }
}

struct DepartureScriptTests {
  private func feed() throws -> (text: String, now: Double) {
    let demo = try #require(JSONSerialization.jsonObject(with: Repo.data("web/public/demo/sf.json")) as? [String: Any])
    let frame = try #require((demo["frames"] as? [[String: Any]])?.first)
    let body: [String: Any] = ["vehicles": frame["changed"] as Any, "upcoming": frame["upcoming"] as Any, "stale": ["muni": false, "bart": true]]
    return (String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self), try #require(demo["recordedAt"] as? Double))
  }

  @Test func theScriptInTheAppReadsAStop() throws {
    let (text, now) = try feed()
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let place = try #require(rail.stops.first { $0.name == "Powell" })
    let stop = WidgetStop(id: "1", title: "Powell", name: place.name, x: place.x, y: place.y)
    var narrowed = stop
    narrowed.lines = ["N"]
    let found = try DepartureScript.read(text, [stop, narrowed], now)
    #expect(Set(found[0].map(\.mode)).count > 1 && found[0].allSatisfy { !$0.times.isEmpty && $0.behind == ($0.mode == "bart") })
    #expect(!found[1].isEmpty && found[1].allSatisfy { $0.line == "N" })
    #expect(throws: (any Error).self) { try DepartureScript.read("<html>", [stop], now) }
  }

  @Test func answersForAsManyStopsAsAWidgetMayHave() throws {
    let (text, now) = try feed()
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let names = ["Powell", "Montgomery", "Embarcadero", "Civic Center", "Van Ness", "Church", "Castro", "Forest Hill", "West Portal", "Glen Park"]
    let stops = try names.map { name in
      let place = try #require(rail.stops.first { $0.name == name }, "\(name)")
      return WidgetStop(id: name, title: name, name: place.name, x: place.x, y: place.y)
    }
    #expect(stops.count == WidgetStore.most)
    #expect(try DepartureScript.read(text, stops, now).allSatisfy { !$0.isEmpty })
  }
}
