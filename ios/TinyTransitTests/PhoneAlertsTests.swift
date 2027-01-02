import Foundation
import Testing
@testable import TinyTransit

/// Notices, called-off trips, elevators, a BART train and a line's spacing: the page's rules, from web/src/home/alerts.test.ts.
struct PhoneAlertsTests {
  /// 9:30 AM in San Francisco.
  private let now = 1_798_651_800.0
  private let m = 60.0
  private let pierce = CityRail.Stop(name: "Haight St & Pierce St", x: 40, y: 5, lines: ["7"])
  private let powell = CityRail.Stop(name: "Powell", x: 50, y: 0, lines: ["N"])
  private let calls: [CityBus.Stop] = [("Transit Center", 90.0, 0), ("Haight St & Pierce St", 40, 0), ("Ocean Beach", 0, 0), ("Ocean Beach", 0, 1),
                                       ("Haight St & Pierce St", 41, 1), ("Transit Center", 90, 1)].map { .init(name: $0.0, x: $0.1, y: 5, direction: $0.2) }
  private var places: ServicePlaces {
    ServicePlaces(
      rail: CityRail(routes: [.init(line: "Yellow", mode: "bart", color: "", paths: []), .init(line: "N", mode: "metro", color: "", paths: [])],
                     stops: [.init(name: "Powell", x: 52, y: 0, lines: ["Yellow"], bart: "POWL"), powell], labels: []),
      bus: CityBus(routes: [.init(line: "7", name: "", paths: [], stops: calls), .init(line: "GG:101", name: "", paths: [], stops: calls)]))
  }

  private func service(trips: String = "", trains: String = "", muni: [String] = [], known: Bool = true, elevators: (text: String, stations: [String], known: Bool) = ("All elevators are in service.", [], true)) throws -> PublicService {
    func text(_ value: some Encodable) throws -> String { String(decoding: try JSONEncoder().encode(value), as: UTF8.self) }
    let json = """
      {"generatedAt":\(now),"notices":{"muni":{"time":\(now - 8),"known":\(known),"items":[\(muni.joined(separator: ","))]},"bart":{"time":\(now - 16),"known":true,"items":[]}},
       "elevators":{"time":\(now - 38),"known":\(elevators.known),"text":\(try text(elevators.text)),"stations":\(try text(elevators.stations))}
       \(trips.isEmpty ? "" : ",\"trips\":{\(trips)}")\(trains.isEmpty ? "" : ",\"trains\":{\(trains)}")}
      """
    return try JSONDecoder().decode(PublicService.self, from: Data(json.utf8))
  }
  private func run(_ id: String, _ line: String, _ direction: Int, _ more: String = "") -> String {
    #"{"tripId":"\#(id)","line":"\#(line)","direction":\#(direction),"serviceDay":"20261230"\#(more)}"#
  }
  /// Packed as the server does: seconds to the first stop, then the steps to the next ones in tens.
  private func due(_ first: Int, _ times: Double...) -> String {
    let steps = zip(times.dropFirst(), times).map { String(Int(($0 - $1) / 10)) }
    return ",\"due\":[" + ([String(ServicePlaces.key(calls)), String(first), String(times[0])] + steps).joined(separator: ",") + "]"
  }
  private func notice(_ id: String, _ about: String) -> String { #"{"id":"\#(id)","header":"\#(id)","about":[\#(about)]}"# }
  private func row(_ line: String, _ mode: String, _ sign: String, _ direction: Int, times: [CityPlanner.Arrival] = []) -> PhoneRow {
    PhoneRow(key: .init(line: line, sign: sign, direction: direction), mode: mode, times: times)
  }

  // MARK: - Trips that are called off

  @Test func theKeyIsTheServers() throws {
    let bus = try JSONDecoder().decode(CityBus.self, from: Repo.data("web/public/sf/bus.json"))
    let seven = try #require(bus.routes.first { $0.line == "7" }?.stops)
    // From stopsKey in shared/src/city-bus-times.ts, on the same file.
    #expect(ServicePlaces.key(seven) == 11156)
  }

  @Test func findsThoseDueHereInTheNextHour() throws {
    let off = try service(trips: "\"time\":\(now - 12),\"known\":true,\"cancelled\":[" + [
      run("a", "7", 0, due(0, now, now + 18 * m, now + 40 * m)), run("b", "7", 1, due(3, now - 30 * m, now - 3 * m, now + 20 * m)),
      run("c", "7", 0, due(0, now + 60 * m, now + 70 * m)), run("d", "7", 0, ",\"due\":[1,1,\(now + 5 * m)]"), run("e", "7", 0),
      run("n", "N", 0, ",\"stops\":{\"Powell\":\(now + 5 * m),\"Ocean Beach\":\(now + 50 * m)}"),
    ].joined(separator: ",") + "]")
    let here = places.changes(off, at: pierce, now: now)
    #expect(here == [.init(id: "a:20261230", feed: .muni, line: "7", direction: 0, at: now + 18 * m, skips: false, toward: "Ocean Beach", time: now - 12, stop: pierce.name)])
    #expect(places.changes(off, at: powell, now: now).map(\.toward) == ["Ocean Beach"])
    #expect(places.changes(off, at: .init(name: pierce.name, x: 400, y: 5, lines: []), now: now).isEmpty)
    let fact = PhoneFact(try #require(here.first), word: "bus", now: now)
    #expect(fact.title == "9:48 AM trip canceled" && fact.text == "This bus won’t run at any stop." && fact.source == "Muni · 12s ago")
  }

  @Test func tellsASkippedStopFromATripThatWontRun() throws {
    let skips = try service(trips: "\"known\":true,\"skipping\":[" + run("s", "7", 0, ",\"stops\":[{\"stop\":\"\(pierce.name)\",\"index\":1,\"at\":\(now + 18 * m)}]") + "]")
    let fact = PhoneFact(try #require(places.changes(skips, at: pierce, now: now).first), word: "bus", now: now)
    #expect(fact.title == "9:48 AM bus skips this stop" && fact.text == "It continues toward Ocean Beach.")
  }

  /// The server can have a newer list of a route's stops than an app that was installed before it.
  @Test func aTripThatCantBeReadIsNotAllClear() throws {
    func told(_ trips: String, _ lines: Set<String> = ["7"]) throws -> [String] {
      let s = try service(trips: "\"known\":true,\(trips)")
      let sum = places.summary(s, stops: [pierce], lines: lines, now: now)
      #expect(sum.clear == serviceFacts(s, sum, lines: lines, rows: [], stop: pierce.name, places: places, now: now).facts.contains { $0.title == "No active notices" })
      return serviceFacts(s, sum, lines: lines, rows: [], stop: pierce.name, places: places, now: now).facts.map(\.title)
    }
    let other = run("d", "7", 0, ",\"due\":[1,1,\(now + 5 * m)]")
    #expect(try told("\"cancelled\":[\(other)]") == ["Muni notices unavailable"])
    #expect(try told("\"cancelled\":[\(other)]", ["22"]) == ["No active notices"])
    #expect(try told("\"cancelled\":[\(run("a", "7", 0, due(0, now + 90 * m, now + 95 * m)))]") == ["No active notices"])
    func skip(_ stop: String, _ index: Int) -> String { "\"skipping\":[" + run("s", "7", 0, ",\"stops\":[{\"stop\":\"\(stop)\",\"index\":\(index),\"at\":\(now + 18 * m)}]") + "]" }
    #expect(try told(skip("Ocean Beach", 2)) == ["No active notices"])
    #expect(try told(skip("A new stop", 1)) == ["Muni notices unavailable"])
    #expect(try told(skip(pierce.name, 9)) == ["7 · 9:48 AM bus skips this stop", "Muni notices unavailable"])
  }

  /// The web's "finds a cancelled bus at a stop off its line's usual way".
  @Test func findsOneOffTheLinesUsualWay() throws {
    let mine = calls + [CityBus.Stop(name: "Branch & 1st", x: 20, y: 9, direction: 0, variant: true)]
    let places = ServicePlaces(rail: CityRail(routes: [], stops: [], labels: []), bus: CityBus(routes: [.init(line: "7", name: "", paths: [], stops: mine)]))
    let stop = CityRail.Stop(name: "Branch & 1st", x: 20, y: 9, lines: ["7"]), key = ServicePlaces.key(mine)
    func found(_ more: String) throws -> (at: [Double], told: Bool) {
      let s = try service(trips: "\"known\":true,\"cancelled\":[" + run("a", "7", 0, more) + "]")
      return (places.changes(s, at: stop, now: now).map(\.at), places.toldAll(s, .muni, lines: ["7"]))
    }
    let branch = ",\"branch\":[{\"index\":6,\"at\":\(now + 9 * m)}]"
    // Nothing tells whether it goes by this list.
    #expect(try found(branch) == ([], false))
    #expect(try found(",\"due\":[\(key),0,\(now)]" + branch) == ([now + 9 * m], true))
    // Packed for another list, or for a place that isn't off the usual way here.
    #expect(try found(",\"due\":[1,0,\(now)]" + branch) == ([], false))
    #expect(try found(",\"due\":[\(key),0,\(now)],\"branch\":[{\"index\":1,\"at\":\(now + 9 * m)}]") == ([], true))
  }

  @Test func aLineThatHasGoneFromTheBoardKeepsItsWay() throws {
    let gone = PhoneRow(gone: .init(line: "Yellow", sign: "Antioch", direction: 0), mode: places.modes["Yellow"])
    let s = try service(trains: "\"time\":\(now - 14),\"known\":true,\"cancelled\":[{\"station\":\"POWL\",\"sign\":\"Antioch\",\"line\":\"Yellow\",\"direction\":0,\"time\":\(now + 15 * m)}]")
    #expect(train(gone, answer).under == "East Bay · Yellow Line" && train(gone, answer).stats == nil)
    #expect(rowFacts([gone], changes: places.changes(s, at: powell, now: now), service: s, modes: places.modes, stop: "Powell", now: now)[gone.key]?.first?.title == "9:45 AM train canceled")
    // The board's directions are the other way around for a bus.
    #expect(PhoneRow(gone: .init(line: "7", sign: "Ocean Beach", direction: 1), mode: nil).way == 0)
  }

  @Test func bartsAreForItsStationOnly() throws {
    func train(_ station: String, _ at: Double) -> String { #"{"station":"\#(station)","sign":"Antioch","line":"Yellow","direction":0,"time":\#(at)}"# }
    let s = try service(trains: "\"time\":\(now - 14),\"known\":true,\"cancelled\":[\(train("POWL", now + 15 * m)),\(train("MONT", now + 15 * m)),\(train("POWL", now + 90 * m))]")
    let facts = places.changes(s, at: powell, now: now).map { PhoneFact($0, word: "train", now: now, titled: true) }
    #expect(facts.map(\.title) == ["Yellow · 9:45 AM train canceled"] && facts.first?.text == "This train to Antioch won’t run.")
    #expect(places.changes(s, at: pierce, now: now).isEmpty)
  }

  @Test func eachIsUnderItsRowOnceWithOneNotice() throws {
    let s = try service(trips: "\"time\":\(now - 12),\"known\":true,\"cancelled\":[" + run("a", "7", 0, due(0, now, now + 18 * m, now + 40 * m)) + "]",
                        muni: [notice("elsewhere", #"{"line":"7","stopId":"1"}"#), notice("first", #"{"line":"7"}"#), notice("second", #"{"line":"7"}"#)])
    let changes = places.changes(s, at: pierce, now: now)
    let east = row("7", "bus", "Transit Center", 0), west = row("7", "bus", "Ocean Beach", 1)
    func facts(_ rows: [PhoneRow], _ service: PublicService?) -> [PhoneRow.Key?: [PhoneFact]] {
      rowFacts(rows, changes: changes, service: service, modes: [:], stop: pierce.name, now: now)
    }
    let all = facts([east, west], s)
    #expect(all[west.key]?.map(\.id) == ["a:20261230"] && all[east.key]?.map(\.id) == ["n-first"] && all[nil] == nil)
    #expect(facts([], s)[nil]?.map(\.title) == ["7 · 9:48 AM trip canceled"])
    // The sign says it another way than the last stop's name, and with two signs it isn't known which was its own.
    #expect(facts([row("7", "bus", "48th Ave", 1)], nil)[PhoneRow.Key(line: "7", sign: "48th Ave", direction: 1)]?.first?.title == "9:48 AM trip canceled")
    let two = facts([row("7", "bus", "Ortega", 1), row("7", "bus", "Divisadero", 1)], nil)
    #expect(two[PhoneRow.Key(line: "7", sign: "Ortega", direction: 1)]?.first?.text == "This bus to Ocean Beach won’t run at any stop.")
  }

  @Test func aNoticeForOneSideOfTheStreetStaysFromTheOtherWaysRow() throws {
    let east = row("7", "bus", "Transit Center", 0), west = row("7", "bus", "Ocean Beach", 1)
    func under(_ about: String) throws -> [PhoneRow.Key?] {
      Array(rowFacts([east, west], changes: [], service: try service(muni: [notice("a", about)]), modes: [:], stop: pierce.name, now: now).keys)
    }
    let here = #""line":"7","stopId":"1","stop":"Haight St & Pierce St""#
    #expect(try under("{\(here),\"direction\":0}") == [west.key])
    #expect(try under("{\(here),\"direction\":1}") == [east.key])
    #expect(try under("{\(here)}") == [nil])
    #expect(try under(#"{"line":"7"}"#) == [east.key])
  }

  // MARK: - Elevators

  private let out = "There are 3 elevators out of service at this time: COLM: Station - SF/East Bay/SFO Airport; POWL: Station - Richmond/Bay Point; PITT: Station - SF/East Bay"

  @Test func aStationIsOnlyClearWhenBARTsWholeListWasRead() {
    func lift(_ text: String, _ stations: [String], _ code: String) -> StationLift {
      PublicService.Elevators(time: now - 38, known: true, text: text, stations: stations).lift(at: code)
    }
    #expect(lift(out, ["COLM", "POWL", "PITT"], "POWL") == .out(where: "Station - Richmond/Bay Point"))
    #expect(lift(out, ["COLM", "POWL", "PITT"], "16TH") == .clear)
    #expect(lift("All elevators are in service.", [], "16TH") == .clear)
    for text in ["", "Elevator news", out.replacingOccurrences(of: "3", with: "4"), out.replacingOccurrences(of: "There are 3 elevators", with: "Some"), "Not all elevators are in service"] {
      #expect(lift(text, [], "16TH") == .unknown(last: nil, silent: false), "\(text)")
    }
  }

  @Test func silenceIsNotARepair() {
    let lift = PublicService.Elevators(time: now - 38, known: false, text: out, stations: ["POWL"])
    let fact = PhoneFact(lift.lift(at: "POWL"), time: lift.time, now: now)
    #expect(fact.kind == .neutral && fact.title == "Elevator status unknown" && fact.source == "BART · Last report 9:29 AM")
    #expect(PhoneFact(lift.lift(at: "16TH"), time: lift.time, now: now).source == "BART · No recent report")
    #expect(PhoneFact(.out(where: ""), time: now, now: now, station: "Powell").title == "Powell: elevator out of service")
  }

  // MARK: - The count, and what isn't known

  private func text(_ s: PublicService?, stops: [CityRail.Stop] = [], _ lines: Set<String>, at time: Double? = nil) -> String {
    places.summary(s?.current(at: time ?? now), stops: stops, lines: lines, now: time ?? now).text
  }

  @Test func countsWhatIsAboutTheseLinesAndStations() throws {
    #expect(text(try service(muni: [notice("a", #"{"line":"7"}"#), notice("b", #"{"line":"N"}"#), notice("c", "")]), ["7"]) == "2 active notices")
    let down = try service(elevators: ("There is 1 elevator out of service at this time: POWL: Street", ["POWL"], true))
    #expect(text(down, stops: [powell], ["7", "Yellow"]) == "1 active notice")
    #expect(text(down, stops: [pierce], ["7"]) == "No active notices")
  }

  @Test func onlyEveryAgencysWordIsClear() throws {
    let all = try service()
    #expect(text(all, ["7"]) == "No active notices")
    for words in [text(nil, ["7"]), text(try service(known: false), ["7"]), text(all, ["7", "Caltrain"]), text(all, []),
                  text(try service(elevators: ("", [], false)), stops: [powell], ["Yellow"]), text(all, stops: [powell], ["7", "Yellow"], at: now + 300)] { #expect(words == "Notices unavailable") }
    #expect(text(all, stops: [powell], ["7", "Yellow"], at: now + 299) == "No active notices")
    // What was wrong still is, as far as anyone has said.
    #expect(text(try service(muni: [notice("a", #"{"line":"7"}"#)]), ["7"], at: now + 7200) == "1 active notice")
  }

  @Test func aTripCalledOffWithoutATimeLeavesItUnknown() throws {
    #expect(text(try service(trips: "\"known\":false"), ["7"]) == "Notices unavailable")
    #expect(text(try service(trips: "\"known\":true,\"cancelled\":[\(run("x", "7", 0))]"), ["7"]) == "Notices unavailable")
    #expect(text(try service(trips: "\"known\":true,\"cancelled\":[\(run("x", "22", 0))]"), ["7"]) == "No active notices")
    #expect(text(try service(trains: "\"time\":null,\"known\":false,\"cancelled\":[]"), ["Yellow"]) == "Notices unavailable")
  }

  @Test func aStopsLinesAreTheMapsToo() {
    #expect(places.lines(at: powell) == ["Yellow", "N"])
    #expect(places.lines(at: pierce) == ["7"])
  }

  @Test func theServiceScreenNeverSaysThatNothingIsCanceled() throws {
    let s = try service()
    let screen = serviceFacts(s, places.summary(s, stops: [powell], lines: ["N", "Yellow"], now: now), lines: ["N", "Yellow"], rows: [], stop: "Powell", places: places, now: now)
    #expect(screen.facts.map(\.title) == ["No active notices", "No elevator outages reported"])
    #expect(screen.facts.first?.text == "Agencies don’t report every canceled trip." && screen.facts.first?.kind == .neutral)
    #expect(screen.status == "Muni and BART · Service & accessibility" && screen.elevators && screen.note == nil)
    // Without a location there is no line yet, but a notice about all of them counts.
    let wide = try service(muni: [notice("all", ""), notice("one", #"{"line":"7"}"#)])
    let nowhere = serviceFacts(wide, places.summary(wide, stops: [], lines: [], now: now), lines: [], rows: [], stop: nil, places: places, now: now)
    #expect(nowhere.facts.map(\.title) == ["all", "No lines to check"])
    let bus = serviceFacts(s, places.summary(s, stops: [], lines: ["GG:130"], now: now), lines: ["GG:130"], rows: [], stop: "Stop", places: places, now: now)
    #expect(bus.facts.map(\.title) == ["Golden Gate Transit isn’t included"])
    let none = serviceFacts(nil, .unknown, lines: ["7", "Caltrain"], rows: [], stop: nil, places: places, now: now)
    #expect(none.facts.map(\.title) == ["Notices unavailable", "Caltrain isn’t included"] && none.status == "Muni and Caltrain")
  }

  @Test func aNoticeSaysWhichStopsItIsFor() {
    func at(_ stops: String?...) -> String? { PublicService.Notice(id: "", header: "", about: stops.map { .init(line: "7", stop: $0) }).onlyAt }
    #expect([at("A", "A"), at("A", "B"), at("A", nil), at(), at("A", "B", "C")] == ["A", "A and B", nil, nil, "A and 2 more stops"])
  }

  @Test func onlyWebAddressesAreLinks() {
    func link(_ url: String?) -> URL? { PhoneWords(title: "", lines: [], url: url).link }
    #expect(link("javascript:alert(1)") == nil && link(nil) == nil && link("tel:911") == nil && link("https://www.sfmta.com/a") != nil)
  }

  // MARK: - A BART train

  private let answer = BartTrains(time: 1_798_651_790, known: true, trains: ["1": .init(cars: 10, delay: 190)], platforms: ["1": ["POWL": "2"], "2": ["POWL": "1"]])
  private func yellow(_ id: String, minutes: Int = 6) -> PhoneRow {
    row("Yellow", "bart", "Antioch", 0, times: [.init(id: id, line: "Yellow", mode: "bart", destination: "Antioch", minutes: minutes, direction: 0, at: now + Double(minutes) * 60, predicted: true)])
  }
  private func train(_ row: PhoneRow, _ answer: BartTrains?, got: Double = 0, failed: Bool = false, fresh: Bool = true) -> PhoneTrain {
    PhoneTrain(row, at: powell, answer: answer, got: now - got, failed: failed, fresh: fresh, places: places, now: now)
  }

  @Test func aTrainHasItsCarsAndDelayOnlyIfItWasToldFromTheOthers() {
    let known = train(yellow("bart:1"), answer)
    #expect(known.stats?.platform == "2" && known.stats?.cars == "10" && known.stats?.delay == "3 min late" && known.stats?.late == true && known.reason == nil)
    #expect(known.stats?.opens.lines == ["Platform 2, from BART’s live times.", "10 cars.", "Scheduled about 9:32 AM. Expected about 9:36 AM, 3 min late.", "BART · Updated 10s ago"])
    let other = train(yellow("bart:2"), answer)
    #expect(other.stats?.platform == "1" && other.stats?.cars == "Unknown" && other.stats?.delay == "Unknown")
    #expect(other.reason?.hasPrefix("BART’s list doesn’t clearly match") == true)
    #expect(known.under == "East Bay · Yellow Line")
  }

  @Test func anOldAnswerSaysNothingOfATrain() {
    let waiting = train(yellow("bart:1"), answer, got: 120)
    #expect(waiting.stats?.cars == "…" && waiting.stats?.late == false && waiting.reason == nil)
    #expect(train(yellow("bart:1"), answer, got: 120, failed: true).lost?.source == "BART · Last update 9:29 AM")
    #expect(train(yellow("bart:1"), answer, fresh: false).lost?.source == "BART · No recent report")
    #expect(train(row("Yellow", "bart", "Antioch", 0), answer).stats == nil)
  }

  @Test func aTrainIsLateFromAMinuteOn() {
    #expect([nil, 0, 59, 60, 190].map(BartTrains.lateness) == ["Unknown", "On time", "On time", "1 min late", "3 min late"])
  }

  @Test func aTrainGoesOnToTheNextStationsAndOutOfTheCity() {
    func ahead(_ code: String, _ way: Int, _ sign: String) -> [String] { BartTrains.ahead(of: code, direction: way, sign: sign) { $0 } }
    #expect(ahead("16TH", 0, "Antioch") == ["CIVC", "POWL", "MONT", "EMBR", "West Oakland"])
    #expect(ahead("GLEN", 1, "Millbrae") == ["BALB", "Daly City"])
    #expect(ahead("16TH", 0, "MONT") == ["CIVC", "POWL", "MONT"])
    #expect(ahead("COLM", 0, "Antioch").isEmpty)
  }

  // MARK: - Spacing

  private func pair(_ a: String, _ b: String, _ at: Double, _ seconds: Double, expires: Double = 300) -> MuniSpacing.Pair {
    .init(line: "7", direction: 0, stop: pierce.name, time: now - 18, expires: now + expires, at: now + at * m, seconds: seconds, first: .init(tripId: a, vehicleId: "muni:\(a)"),
          second: .init(tripId: b, vehicleId: "muni:\(b)"), usual: 12 * m)
  }
  private func late(_ id: String, _ line: String, _ at: Double) -> MuniSpacing.Late {
    .init(line: line, tripId: id, vehicleId: "muni:\(id)", direction: 0, stop: pierce.name, time: now - 18, expires: now + 300, at: now + at * m, seconds: 5 * m)
  }
  private var spacing: MuniSpacing {
    MuniSpacing(time: now - 18, expires: now + 300, known: true, judged: ["7"], late: [late("9", "7", 20), late("8", "22", 1)], bunches: [pair("1", "2", 7, 2 * m)],
                gaps: [pair("2", "3", 9, 25 * m), pair("3", "4", 34, 30 * m)])
  }
  private func screen(_ answer: MuniSpacing?, failed: Bool = false, line: String = "7", at time: Double = 0) -> PhoneFacts {
    spacingFacts(answer, failed: failed, line: line, word: "bus", now: now + time) { $0 == "muni:1" ? "Ocean Beach" : nil }
  }

  @Test func saysWhatIsLateCloseTogetherAndFarApartEachOnce() {
    let facts = screen(spacing).facts
    #expect(facts.map(\.title) == ["7 · 5 min late", "7 · Close together", "7 · 30 min gap"])
    #expect(facts.map(\.text) == ["The bus is expected at Haight St & Pierce St at 9:50 AM instead of 9:45 AM.",
                                 "Two buses to Ocean Beach are due at Haight St & Pierce St in 7 and 9 min.",
                                 "After the bus due at Haight St & Pierce St at 10:04 AM, the next is expected at 10:34 AM."])
    #expect(facts.map(\.source) == ["Muni · 18s ago", "2 min apart · Then a 25 min gap · 18s ago", "Usually about 12 min · 18s ago"])
  }

  @Test func neverSaysThatAnEventIsOver() {
    // Its time is up, but it may still be so.
    #expect(screen(spacing, at: 300).facts.map(\.title) == ["7 · Spacing unavailable"])
    #expect(screen(spacing, line: "22").facts.map(\.title) == ["22 · 5 min late"])
    #expect(screen(spacing, line: "N").facts.map(\.title) == ["N · Spacing unavailable"])
    #expect(screen(nil, failed: true).facts.first?.source == "Muni · No recent report")
    #expect(screen(nil).facts.isEmpty && screen(nil).wait != nil)
    let quiet = MuniSpacing(time: now - 18, expires: now + 300, known: true, judged: ["7"], late: [], bunches: [], gaps: [])
    #expect(screen(quiet).facts.first?.title == "7 · Nothing unusual found")
    #expect(screen(quiet).facts.first?.text?.hasSuffix("Muni doesn’t report every missing bus.") == true)
  }
}
