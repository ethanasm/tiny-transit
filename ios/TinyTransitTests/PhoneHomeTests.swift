import CoreGraphics
import Foundation
import JavaScriptCore
import Testing
@testable import TinyTransit

/// The phone's home, a stop both ways and one way from it.
struct PhoneHomeTests {
  private let now = 1_798_648_263.0
  private let size = CGSize(width: 390, height: 844)
  private let pierce = CityRail.Stop(name: "Haight St & Pierce St", x: 744, y: 517, lines: ["7"])
  private let fillmore = CityRail.Stop(name: "Fillmore St & Haight St", x: 752, y: 516, lines: ["22"])

  private func arrival(_ line: String, _ minutes: Int, to sign: String = "Ocean Beach", direction: Int = 1, mode: String = "bus",
                       predicted: Bool = true, scheduled: Bool = false, id: String? = nil) -> CityPlanner.Arrival {
    .init(id: scheduled ? "" : id ?? "\(line)-\(minutes)", line: line, mode: mode, destination: sign, minutes: minutes, direction: direction,
          at: now + Double(minutes) * 60, predicted: predicted, scheduled: scheduled ? true : nil)
  }

  private func vehicles(_ line: String, age: Double) throws -> [CitySnapshot.Vehicle] {
    let json = #"{"vehicles":[{"id":"a","line":"\#(line)","x":700,"y":500,"angle":0,"time":\#(now - age),"bus":true}]}"#
    return try JSONDecoder().decode(CitySnapshot.self, from: Data(json.utf8)).vehicles
  }

  private func fresh(_ line: String = "7", age: Double = 18, answered: Double? = 5, stale: Snapshot.Stale? = nil) throws -> PhoneFresh {
    PhoneFresh(try vehicles(line, age: age), now: now, answered: answered.map { now - $0 }, stale: stale)
  }

  // MARK: - Times

  @Test func liveThenTheTimetable() throws {
    let rows = phoneRows([arrival("7", 7), arrival("7", 34)], planned: [arrival("7", 43, scheduled: true)], fresh: try fresh())
    let row = try #require(rows.first)
    #expect(rows.count == 1)
    #expect(row.first?.text == "7 min")
    #expect(row.note == "Then 34 min")
    #expect(row.listed.map(\.right) == ["7 min", "34 min", "Scheduled"])
    #expect(row.spokenTimes == "7 minutes, then 34 minutes")
    #expect(row.times.first?.id == "7-7")
  }

  @Test func theHomeSaysWhenToLeave() throws {
    func row(_ a: CityPlanner.Arrival...) throws -> PhoneRow { try #require(phoneRows(a, planned: [], fresh: try fresh(), limit: 2).first) }
    func leave(_ minutes: Int, _ a: CityPlanner.Arrival, x: Double = 0) -> PhoneRow.Leave? {
      .init(.init(leave: minutes, times: [a]), at: .init(name: "A", x: x, y: 0, walk: 5, lines: []))
    }
    let first = arrival("7", 7), next = arrival("7", 34), third = arrival("7", 50)
    #expect(try row(first, next).note(leave(2, first)) == "Leave in 2 min · then 34 min")
    #expect(try row(first).note(leave(0, first)) == "Leave now")
    #expect(try row(first, next).note(leave(29, next)) == "Then 34 min · leave in 29 min")
    #expect(try row(first, next, third).note(leave(45, third)) == "Then 34 min, 50 min · leave in 45 min")
    #expect(try row(first, next).spokenTimes(leave(2, first)) == "7 minutes, then 34 minutes, leave in 2 minutes for the one in 7 minutes")
    // Nothing for a walk that is too late for all of them, or a trip that is hours off.
    #expect(try row(first, next).note(nil) == "Then 34 min")
    #expect(leave(90, next) == nil)
    let stops = phoneStops([.init(name: "A", x: 0, y: 0, walk: 5, lines: [.init(leave: 7, times: [first, next])])], planned: [], leaves: [try #require(leave(9, first, x: 50)), try #require(leave(2, first))], fresh: try fresh())
    let stop = try #require(stops.first), shown = try #require(stop.rows.first)
    #expect(stop.leave(shown)?.minutes == 2)
  }

  @Test func aroundAnotherPlaceTheWalksAreTheRiders() throws {
    let near = arrival("7", 7), next = arrival("7", 70), other = arrival("22", 90, to: "Marina"), yellow = arrival("Yellow", 8, to: "Antioch", direction: 0, mode: "bart")
    let stop = CityPlanner.NearbyStop(name: "A", x: 0, y: 0, walk: 1, lines: [.init(leave: 7, times: [near, next]), .init(leave: 90, times: [other])])
    let leaves = phoneLeaves([near, next, other, yellow], ready: [25.5, 25.5, 25.5, nil], at: stop, fresh: try fresh())
    // The first is missed from there, the 22 is over an hour off, and nobody knows a way to the last.
    #expect(leaves.map(\.arrival.id) == ["7-70"] && leaves.first?.minutes == 44)
    let all = phoneStops([stop, stop], planned: [], leaves: leaves, walks: [65, nil], fresh: try fresh())
    #expect(all.map(\.walk) == [65, nil] && all.map(\.spokenWalk) == [", 1 hour 5 minute walk", ""])
    #expect(phoneStops([stop], planned: [], walks: [], fresh: try fresh()).map(\.walk) == [nil])
    #expect(phoneStops([stop], planned: [], fresh: try fresh()).map(\.walk) == [1])
    #expect([0, 12, 60, 65].map { walkTime($0) } == ["0 min", "12 min", "1 hr", "1 hr 5 min"])
  }

  private func row(_ times: [CityPlanner.Arrival]) throws -> PhoneRow { try #require(phoneRows(times, planned: [], fresh: try fresh(), limit: 2).first) }

  @Test func aRiderFarAwayLeavesForALaterBus() throws {
    let often = [2, 9, 16, 23, 30, 37, 44].map { arrival("38R", $0, to: "Transit Center") }, planned = [20, 50].map { arrival("7", $0, scheduled: true) }, next = clockAndHalf(now + 50 * 60)
    let stop = CityPlanner.NearbyStop(name: "A", x: 0, y: 0, walk: 1, lines: [.init(leave: 2, times: Array(often.prefix(3)))])
    let all = often + planned
    func notes(_ fresh: PhoneFresh) throws -> [String] {
      let leaves = phoneLeaves(all, ready: all.map { _ in 35 }, at: stop, fresh: fresh)
      let shown = try #require(phoneStops([stop], planned: [planned], leaves: leaves, walks: [35], fresh: fresh).first)
      return shown.rows.map { $0.note(shown.leave($0)) }
    }
    #expect(try notes(try fresh()) == ["Scheduled · \(next) · leave in 15 min", "Then 9 min, 37 min · leave in 2 min"])
    // With old reports the timetable's still counts.
    #expect(try notes(try fresh(age: 4000)) == ["Scheduled · \(next) · leave in 15 min", "No prediction"])
    // Timetable times have no id, so each is told by when it is.
    let three = [20, 50, 58].map { arrival("7", $0, scheduled: true) }
    let last = try #require(phoneLeaves(three, ready: [52, 52, 52], at: stop, fresh: try fresh()).first)
    #expect(try row(three).note(last) == "Scheduled · \(clockAndHalf(three[2].at)) · leave in 6 min")
    #expect(try row([arrival("7", 7)] + three).note(last) == "\(clockTime(three[0].at)) scheduled, \(clockAndHalf(three[2].at)) · leave in 6 min")
    #expect(try row(Array(three.suffix(1))).note(last) == "Scheduled · leave in 6 min")
    #expect(try row(three).spokenTimes(last).hasSuffix("leave in 6 minutes for the one scheduled at \(clockAndHalf(three[2].at))"))
  }

  @Test func aScheduledTimeIsAClockNeverMinutes() throws {
    let rows = phoneRows([arrival("7", 19)], planned: [arrival("7", 34, scheduled: true)], fresh: try fresh())
    #expect(rows.first?.note == "\(clockTime(now + 34 * 60)) scheduled")
    let only = phoneRows([], planned: [arrival("7", 34, scheduled: true)], fresh: try fresh())
    #expect(only.first?.first?.clock == true)
    #expect(only.first?.first?.text == clockAndHalf(now + 34 * 60))
    #expect(only.first?.note == "Scheduled")
    #expect(only.first?.times.first?.id == "")
  }

  @Test func bartIsAnEstimate() throws {
    let rows = phoneRows([arrival("Yellow", 6, to: "Antioch", direction: 0, mode: "bart")], planned: [], fresh: try fresh("Yellow"))
    #expect(rows.first?.first?.text == "~6 min")
    #expect(rows.first?.note == "Estimated")
    #expect(try fresh("Yellow").status(rows) == .estimated(age: 18))
  }

  @Test func oldTimesAreLeftOutAndSaidToBeOld() throws {
    for fresh in [try fresh(age: 18, answered: 61), try fresh(age: 4000), try fresh(answered: nil), try fresh(stale: .init(muni: true, bart: false))] {
      let rows = phoneRows([arrival("7", 7)], planned: [arrival("7", 20, scheduled: true)], fresh: fresh)
      #expect(rows.first?.times.map(\.tone) == [.scheduled])
      guard case .old(let last) = fresh.status(rows) else { Issue.record("\(fresh.status(rows))"); continue }
      #expect(last != nil)
    }
  }

  @Test func anotherAgencysBusSaysNothingAboutMuni() throws {
    let both = try vehicles("7", age: 230) + vehicles("GG:130", age: 5)
    let fresh = PhoneFresh(both, now: now, answered: now - 5, stale: nil)
    #expect(!fresh.isFresh("7") && fresh.isFresh("GG:130") && !fresh.isFresh("SM:292"))
    let recent = PhoneFresh(try vehicles("7", age: 70) + vehicles("GG:130", age: 5), now: now, answered: now - 5, stale: nil)
    #expect(recent.status(phoneRows([arrival("7", 7)], planned: [], fresh: recent)) == .live(age: 70))
  }

  @Test func withoutReportsMunisLinesStayForTheTimetable() {
    func stop(_ name: String, _ walk: Int, _ lines: String..., x: Double = 0) -> CityPlanner.NearbyStop {
      .init(name: name, x: x, y: 0, walk: walk, lines: lines.map { .init(leave: 0, times: [arrival($0, 3, mode: $0 == "N" ? "metro" : "bus")]) })
    }
    func list(_ stops: [CityPlanner.NearbyStop]) -> [String] {
      stops.map { $0.name + ": " + $0.lines.flatMap(\.times).map(\.line).joined(separator: " ") }
    }
    let haight = stop("Haight", 1, "7"), fillmore = stop("Fillmore", 3, "22")
    #expect(list(keeping([haight, fillmore], with: [stop("Church", 2, "Blue")])) == ["Haight: 7", "Church: Blue", "Fillmore: 22"])
    #expect(list(keeping([haight], with: [haight])) == ["Haight: 7"])
    // A station that Muni shares with BART keeps its place in the list, and only Muni's old lines.
    let before = stop("Powell", 4, "N", "Yellow", "Caltrain"), after = stop("Powell", 4, "Yellow", x: 3)
    let kept = keeping([before], with: [after])
    #expect(list(kept) == ["Powell: Yellow N"] && kept.first?.x == 3)
    #expect(keeping(kept, with: [after]) == kept)
    #expect(list(keeping([before], with: [])) == ["Powell: N"])
    #expect(list(keeping([haight, before], with: [], hidden: .buses)) == ["Powell: N"])
  }

  @Test func aKeptListEndsWhereTheRiderLeavesIt() {
    let made = CityPlanner.Place(name: "My location", detail: "", x: 0, y: 0)
    let steps = stride(from: 2.0, through: 12, by: 2).map { CityPlanner.Place(name: "My location", detail: "", x: $0, y: 0) }
    #expect(steps.map { stillNear(made, $0) } == [true, true, true, true, false, false])
  }

  @Test func aFreshFeedWithNothingComingWasChecked() throws {
    let rows = phoneRows([], planned: [arrival("7", 20, scheduled: true)], fresh: try fresh())
    #expect(try fresh().status(rows) == .quiet(checked: 5))
    #expect(try fresh().status(phoneRows([arrival("7", 7)], planned: [], fresh: try fresh())) == .live(age: 18))
  }

  @Test func rowsKeepTheirOrderAsTimesChange() throws {
    func order(_ a: Int, _ b: Int) throws -> [String] {
      phoneRows([arrival("7", a), arrival("7", b, to: "Transit Center", direction: 0), arrival("22", 3, to: "Bay Street")], planned: [], fresh: try fresh())
        .map { $0.key.line + $0.key.sign }
    }
    #expect(try order(7, 19) == order(19, 7))
    #expect(try order(7, 19) == ["7Ocean Beach", "7Transit Center", "22Bay Street"])
  }

  // MARK: - Going in and back

  @Test func bothWaysThenOneThenBackRestoresEachView() {
    var home = CityCamera(), stop = CityCamera()
    home.resize(size)
    stop.resize(size)
    stop.zoom(3)
    let key = PhoneRow.Key(line: "7", sign: "Ocean Beach", direction: 1)
    var flow = PhoneFlow()
    flow.openBoth(pierce, from: "stop a", camera: home)
    flow.openDetail(key, from: "way 7", camera: stop)
    #expect(flow.screen == .detail(key) && flow.before == .both)
    #expect(flow.back() == stop && flow.screen == .both && flow.returned == "way 7")
    #expect(flow.back() == home && flow.isHome && flow.returned == "stop a")
    #expect(flow.back() == nil)
  }

  @Test func aRowAtHomeGoesStraightToOneWayAndBackHome() {
    let key = PhoneRow.Key(line: "7", sign: "Ocean Beach", direction: 1)
    var flow = PhoneFlow(), home = CityCamera()
    home.resize(size)
    flow.openDetail(key, from: "row", camera: home)
    #expect(flow.before == .home)
    // The pin shows both ways, and closing that is home again.
    flow.openBoth(pierce, from: "map", camera: CityCamera())
    #expect(flow.screen == .both)
    #expect(flow.close() == home && flow.isHome && flow.returned == "row")
  }

  @Test func anotherStopStillClosesToHome() {
    var flow = PhoneFlow(), home = CityCamera()
    home.resize(size)
    flow.openBoth(pierce, from: "a", camera: home)
    flow.openDetail(.init(line: "7", sign: "x", direction: 0), from: "b", camera: CityCamera())
    flow.openBoth(fillmore, from: "map", camera: CityCamera())
    #expect(flow.stop == fillmore && flow.before == .otherStop)
    #expect(flow.close() == home && flow.stop == nil)
  }

  @Test func backFromAnotherStopIsTheOneBefore() {
    let key = PhoneRow.Key(line: "7", sign: "Ocean Beach", direction: 1)
    var flow = PhoneFlow(), near = CityCamera()
    near.resize(size)
    near.zoom(3)
    flow.openBoth(pierce, from: "a", camera: CityCamera())
    flow.openDetail(key, from: "b", camera: CityCamera())
    flow.openBoth(fillmore, from: "other", camera: near)
    #expect(flow.back() == near)
    #expect(flow.screen == .detail(key) && flow.stop == pierce && flow.returned == "other" && flow.before == .both)
  }

  @Test func afterTenMinutesHomeOpensAgain() {
    var flow = PhoneFlow(), near = CityCamera(), whole = CityCamera()
    near.resize(size)
    near.zoom(4)
    whole.resize(size)
    whole.cover(PhoneLayout(screen: size, safeTop: 59).map)
    flow.openBoth(pierce, from: "a", camera: near)
    #expect(flow.homeCamera == near)
    flow.forget(home: whole)
    #expect(flow.close() == whole && flow.homeCamera == nil)
  }

  @Test func homeIsUntouchedUntilTheRiderMovesItsMap() {
    let layout = PhoneLayout(screen: size, safeTop: 59)
    var flow = PhoneFlow(), opened = CityCamera()
    opened.resize(size)
    opened.open(layout.map, at: .init(x: 743, y: 540), in: layout.uncovered(over: layout.home))
    var moved = opened
    moved.pan(CGPoint(x: 40, y: 0))
    #expect(flow.homeIs(nil, now: moved) && flow.homeIs(opened, now: nil) && flow.homeIs(opened, now: opened) && !flow.homeIs(opened, now: moved))
    // What is done to an open stop's map says nothing about home's.
    flow.openBoth(pierce, from: "a", camera: opened)
    #expect(flow.homeIs(opened, now: moved))
    #expect(flow.close() == opened)
    flow.openBoth(pierce, from: "a", camera: moved)
    #expect(!flow.homeIs(opened, now: opened))
    // A sheet of another height leaves the map its room. A trip's sheet and another window don't.
    var next = opened
    next.keepCover(PhoneLayout(screen: size, safeTop: 59).map)
    #expect(next == opened && next.hasRoom(of: moved))
    next.keepCover(layout.tripMap(over: 400))
    #expect(!next.hasRoom(of: opened))
    next = opened
    next.resize(CGSize(width: 844, height: 390))
    #expect(!next.hasRoom(of: opened))
  }

  @Test func aPullTakesTheSheetToTheNextHeight() {
    let snaps = SheetSnaps(peek: 110, half: 440, full: 760)
    // Less than that is a slip of the finger.
    #expect(settle(.half, pulled: 30, velocity: 0, snaps) == .half)
    #expect(settle(.half, pulled: 40, velocity: 0, snaps) == .peek && settle(.half, pulled: -40, velocity: 0, snaps) == .full)
    #expect(settle(.peek, pulled: -40, velocity: 0, snaps) == .half && settle(.full, pulled: 40, velocity: 0, snaps) == .half)
    // A long one goes past the height between.
    #expect(settle(.full, pulled: 600, velocity: 0, snaps) == .peek && settle(.peek, pulled: -600, velocity: 0, snaps) == .full)
    #expect(settle(.half, pulled: 60, velocity: -2, snaps) == .peek)
    // Flicked back, it stays.
    #expect(settle(.half, pulled: 60, velocity: 2, snaps) == .half)
    #expect(settle(.peek, pulled: 40, velocity: -1, snaps) == .peek && settle(.full, pulled: -40, velocity: 1, snaps) == .full)
    // An open stop has one height and the strip.
    let stop = SheetSnaps(peek: 110, half: 440, full: 440)
    #expect(settle(.half, pulled: 40, velocity: 0, stop) == .peek && settle(.peek, pulled: -300, velocity: 0, stop) == .half)
  }

  @Test func aLoweredSheetGivesTheMapItsRoom() {
    for size in [size, CGSize(width: 375, height: 667), CGSize(width: 430, height: 932), CGSize(width: 820, height: 1180)] {
      let layout = PhoneLayout(screen: size, safeTop: size.height < 700 ? 20 : 59), end = size.height - 110
      for fills in [true, false] {
        let low = layout.lowered(layout.map, over: 110, fills: fills)
        #expect(low != layout.map && low.isSame(as: layout.map) && layout.map.isSame(as: low))
        if size.width <= 500 { #expect(!low.isSame(as: layout.tripMap(over: 400))) }
        // At the whole city, where it opens without a rider, a little closer, and around a rider, the sheet goes down and up
        // and the map is where it was.
        for scale in [0, -1, 0.6, 3] {
          var camera = CityCamera()
          camera.resize(size)
          camera.open(layout.map, at: nil, in: layout.uncovered(over: layout.home))
          if scale == 0 { camera.fit() } else if scale > 0 { camera.zoom(scale / camera.scale) }
          let was = camera.screen(743, 540), before = camera.scale
          camera.keepCover(low)
          // A trip's stays as far out. Home's and a stop's come no closer than it takes to fill the room.
          if fills {
            #expect(camera.screen(0, CityCamera.extent.height).y > end - 1 && camera.screen(0, 0).y < low.area.minY + 1)
            #expect(camera.scale == before || abs(CityCamera.extent.height * camera.scale - (end - low.area.minY)) < 1)
          } else {
            #expect(camera.scale == before && abs(camera.screen(743, 540).x - was.x) < 0.01 && camera.screen(743, 540).y > was.y - 0.01)
          }
          // The strip's height is measured again.
          camera.keepCover(layout.lowered(layout.map, over: 118, fills: fills))
          camera.keepCover(layout.map)
          let back = camera.screen(743, 540)
          #expect(camera.scale == before && abs(back.x - was.x) < 0.01 && abs(back.y - was.y) < 0.01, "\(size) \(scale)")
        }
        // Closer in, the art's end stays at the strip or under it.
        var near = CityCamera()
        near.resize(size)
        near.open(layout.map, at: .init(x: 743, y: 540), in: layout.uncovered(over: layout.home))
        near.keepCover(low)
        near.pan(CGPoint(x: 0, y: -10000))
        #expect(abs(near.screen(743, CityCamera.extent.height).y - end) < 1)
        // The rider can still zoom out to the whole city, which then starts at the top.
        near.zoom(0.001)
        #expect(near.isWhole && abs(near.screen(0, 0).y - low.area.minY) < 1)
      }
    }
  }

  @Test func aMapThatCameCloserOverALoweredSheetGoesBack() {
    let layout = PhoneLayout(screen: size, safeTop: 59), room = layout.uncovered(over: layout.home)
    let low = layout.lowered(layout.map, over: 110, fills: true), other = layout.lowered(layout.map, over: 118, fills: true)
    for scale in [0.284, 0.5] {
      var up = CityCamera()
      up.resize(size)
      up.cover(layout.map)
      up.zoom(scale / up.scale)
      var down = up
      down.keepCover(low)
      // What the list is about is where it was, until the rider moves the map.
      let middle = CGPoint(x: room.midX, y: room.midY), was = up.world(middle), now = down.raised.world(middle)
      #expect(down.scale > up.scale && abs(now.x - was.x) < 0.01 && abs(now.y - was.y) < 0.01 && down.raised.isWhole == up.isWhole)
      var moved = down
      moved.pan(CGPoint(x: -30, y: 0))
      #expect(moved.raised == moved)
      // A stop at the side that it took out of view comes back into it, and the map still goes back.
      let open = layout.open(over: 110)
      down.keepInView(.init(x: 309, y: 540), in: open)
      #expect(open.insetBy(dx: -1, dy: -1).contains(down.screen(309, 540)))
      down.keepCover(layout.map)
      #expect(down.scale == up.scale && down.centre == up.centre)
      // Zoomed out again by the rider, it stays so when the strip has another height, twice too.
      moved.zoom(0.001)
      for next in [other, low] { moved.keepCover(next) }
      #expect(moved.isWhole)
    }
    // Opened over the strip, it goes back to where it opens.
    var opened = CityCamera(), usual = CityCamera()
    opened.resize(size)
    usual.resize(size)
    opened.open(low, at: nil, in: room)
    usual.open(layout.map, at: nil, in: room)
    #expect(opened.scale > usual.scale)
    opened.keepCover(layout.map)
    #expect(opened.scale == usual.scale && opened.centre == usual.centre)
  }

  @Test func onlyAFingersOwnPullLowersTheSheet() {
    var pull = ListPull()
    // From rest, whichever of the two is told first.
    pull.phase(glided: false, rests: false, held: false)
    pull.phase(glided: false, rests: false, held: true)
    pull.past = 20
    #expect(!pull.isPull)
    pull.past = 25
    #expect(pull.isPull)
    pull = ListPull()
    pull.past = 30
    #expect(!pull.isPull)
    pull.phase(glided: false, rests: false, held: true)
    #expect(pull.isPull)
    // Let go, it glides back.
    pull.phase(glided: false, rests: true, held: false)
    #expect(!pull.isPull)
    // Caught in its bounce, it takes as long a pull from there.
    pull.phase(glided: true, rests: false, held: false)
    pull.past = 40
    pull.phase(glided: true, rests: false, held: true)
    pull.past = 52
    #expect(!pull.isPull)
    pull.past = 70
    #expect(pull.isPull)
    // And again after another catch.
    pull.phase(glided: false, rests: true, held: false)
    pull.phase(glided: true, rests: false, held: true)
    #expect(!pull.isPull)
    // Back at its top, the next pull is like any other, whatever was told of the touches between.
    pull.past = 0
    pull.past = 30
    #expect(pull.isPull)
    // iOS can call the list at rest past its top, before the finger.
    for past in [23.0, 24, 51, 73] {
      pull = ListPull()
      pull.past = past
      pull.phase(glided: true, rests: true, held: false)
      pull.phase(glided: false, rests: false, held: false)
      pull.phase(glided: false, rests: false, held: true)
      pull.past = past + 10
      #expect(!pull.isPull)
      pull.past = past + 30
      #expect(pull.isPull)
    }
  }

  @Test func aListScrollsInItsTallestSheet() {
    #expect(SheetSnaps(peek: 110, half: 440, full: 760).grows(at: .half) && !SheetSnaps(peek: 110, half: 440, full: 760).grows(at: .full))
    // A small phone's home with a commute is as tall as it gets, and so is an open stop.
    let small = SheetSnaps(peek: 110, half: 436, full: 436)
    #expect(!small.grows(at: .half) && small.grows(at: .peek))
  }

  @Test func aStopClosedOrOpenedByOtherSheetsIsFollowed() {
    var flow = PhoneFlow(), home = CityCamera()
    home.resize(size)
    // Closed while the phone was on its side.
    flow.openBoth(pierce, from: "a", camera: home)
    flow.openDetail(.init(line: "7", sign: "x", direction: 0), from: "b", camera: CityCamera())
    #expect(flow.follow(nil, camera: CityCamera()) == home && flow.isHome && flow.stop == nil)
    #expect(flow.follow(nil, camera: CityCamera()) == nil && flow.isHome)
    // Opened there, and closed here.
    #expect(flow.follow(fillmore, camera: home) == nil && flow.screen == .both && flow.stop == fillmore && flow.before == .home)
    #expect(flow.close() == home)
    // The same stop stays as it was.
    let key = PhoneRow.Key(line: "7", sign: "Ocean Beach", direction: 1)
    flow.openDetail(key, at: pierce, from: "row", camera: home)
    #expect(flow.follow(pierce, camera: CityCamera()) == nil && flow.screen == .detail(key))
  }

  // MARK: - The map

  @Test(arguments: [CGSize(width: 375, height: 667), CGSize(width: 390, height: 844), CGSize(width: 834, height: 1194), CGSize(width: 1194, height: 834)])
  func itOpensAroundTheRiderWithTheBuses(_ size: CGSize) {
    let layout = PhoneLayout(screen: size, safeTop: size.height < 700 ? 20 : 59)
    let seen = layout.uncovered(over: layout.home)
    var camera = CityCamera()
    camera.resize(CGSize(width: layout.map.area.width, height: size.height))
    camera.open(layout.map, at: .init(x: 743, y: 540), in: seen)
    let rider = camera.screen(743, 540)
    #expect(abs(rider.x - seen.midX) < 1 && abs(rider.y - seen.midY) < 1)
    #expect(camera.scale == 3 && camera.showBuses && camera.cover == layout.map)
    // At the city's southern edge they are still clear of the sheet.
    camera.open(layout.map, at: .init(x: 1000, y: 994), in: seen)
    #expect(seen.contains(camera.screen(1000, 994)))
    // Until they are found it is downtown, as on the older home, and not the whole city.
    camera.open(layout.map, at: nil, in: seen)
    let downtown = camera.screen(880, 520)
    #expect(abs(downtown.x - seen.midX) < 1 && abs(downtown.y - seen.midY) < 1)
    #expect(!camera.showBuses && camera.scale > camera.least)
  }

  /// Upright, so that the home that opens there isn't taken for a view of everything.
  @Test(arguments: [CGSize(width: 375, height: 667), CGSize(width: 390, height: 844), CGSize(width: 430, height: 932), CGSize(width: 440, height: 956),
                    CGSize(width: 1024, height: 1366)])
  func downtownIsNotTheWholeCity(screen: CGSize) {
    let layout = PhoneLayout(screen: screen, safeTop: 47)
    var camera = CityCamera()
    camera.resize(screen)
    camera.open(layout.map, at: nil, in: layout.uncovered(over: layout.home))
    #expect(!camera.isWhole)
  }

  @Test func theWholeCityHasAButtonWhereThereIsRoom() {
    let room = { (width: Double, height: Double, top: Double) in PhoneLayout(screen: CGSize(width: width, height: height), safeTop: top).hasRoomForWhole }
    #expect(room(390, 844, 47) && room(393, 852, 59) && room(440, 956, 62))
    #expect(!room(375, 667, 20))
  }

  @Test func theWholeCityCoversTheScreenWithoutEdges() {
    let layout = PhoneLayout(screen: size, safeTop: 59)
    var camera = CityCamera()
    camera.resize(size)
    camera.cover(layout.map)
    #expect(camera.isOverview && camera.isWhole)
    #expect(camera.screen(0, 0).x <= 0.5 && camera.screen(0, 0).y <= layout.map.area.minY + 0.5)
    #expect(camera.screen(CityCamera.extent.width, 0).x >= 389.5)
    // Haight & Pierce is over the sheet and under the search.
    let whole = camera
    camera.zoom(4, at: CGPoint(x: 190, y: 230))
    #expect(!camera.isOverview)
    camera.zoom(0.01)
    #expect(abs(camera.scale - whole.scale) < 1e-9)
    #expect(abs(camera.screen(700, 500).y - whole.screen(700, 500).y) < 0.5)
  }

  @Test(arguments: [CGSize(width: 375, height: 667), CGSize(width: 390, height: 844), CGSize(width: 834, height: 1194)])
  func zoomingAllTheWayOutDoesNotJump(_ size: CGSize) {
    let layout = PhoneLayout(screen: size, safeTop: size.height < 700 ? 20 : 59)
    var camera = CityCamera()
    camera.resize(CGSize(width: layout.map.area.width, height: size.height))
    camera.cover(layout.map)
    camera.zoom(2)
    camera.pan(CGPoint(x: 0, y: -2000))
    var last = camera.screen(0, CityCamera.extent.height).y, steps = 0
    while camera.scale > camera.least {
      camera.zoom(0.99)
      let bottom = camera.screen(0, CityCamera.extent.height).y
      #expect(abs(bottom - last) < 8)
      (last, steps) = (bottom, steps + 1)
    }
    #expect(steps > 50)
  }

  @Test func aPinchKeepsItsPlaceBothWays() {
    let layout = PhoneLayout(screen: size, safeTop: 59)
    var camera = CityCamera()
    camera.resize(size)
    camera.cover(layout.map)
    let finger = CGPoint(x: 190, y: 230)
    let held = camera.world(finger)
    var names = 1.0, stations = 0.0
    while camera.scale < 3 {
      camera.zoom(1.01, at: finger)
      #expect(hypot(camera.screen(held.x, held.y).x - finger.x, camera.screen(held.x, held.y).y - finger.y) < 1)
      // Nothing comes or goes at once, and the two sets never show together.
      #expect(abs(camera.overviewNames - names) < 0.1 && abs(camera.stationNames - stations) < 0.1)
      (names, stations) = (camera.overviewNames, camera.stationNames)
      #expect(names == 0 || stations == 0)
    }
    #expect(names == 0 && stations == 1)
    while camera.scale > camera.least {
      camera.zoom(0.99, at: finger)
      #expect(hypot(camera.screen(held.x, held.y).x - finger.x, camera.screen(held.x, held.y).y - finger.y) < 1)
    }
  }

  @Test(arguments: stride(from: 0.0, to: 360, by: 15).map { $0 })
  func aVehicleAtThePinStandsBesideIt(_ angle: Double) {
    let pin = CGPoint(x: 200, y: 200), turn = angle * .pi / 180
    let item = CityMarkers.Item(centre: pin, forward: CGPoint(x: sin(turn), y: -cos(turn)), isBus: false,
                                full: CGRect(x: 185, y: 185, width: 30, height: 30), small: CityMarks.smallBox("f"))
    let taken = CGRect(x: 184, y: 184, width: 32, height: 32)
    let placed = CityMarkers.place([item], bounds: CGRect(x: 0, y: 0, width: 400, height: 400), blocked: [taken]) { _ in true }
    #expect(placed.first.map { !$0.frame.intersects(taken) } == true)
  }

  @Test(arguments: [CGSize(width: 375, height: 667), CGSize(width: 390, height: 844), CGSize(width: 440, height: 956)])
  func theControlsAndTheMapFitEveryPhone(_ size: CGSize) {
    let layout = PhoneLayout(screen: size, safeTop: size.height < 700 ? 20 : 59)
    #expect(layout.controls.maxY < size.height - layout.home)
    #expect(layout.home <= layout.tallest)
    #expect(layout.open(over: layout.tallest).height > 40)
  }

  @Test func theDesignsPlacesAtTheDesignsSize() {
    let layout = PhoneLayout(screen: size, safeTop: 59)
    #expect(layout.controls.minY == 128)
    #expect(layout.home == 479)
    #expect(layout.least == 466 && layout.tallest == 574)
  }

  @Test func theIPadsPlacesAtTheDesignsSize() {
    let tall = PhoneLayout(screen: CGSize(width: 834, height: 1194), safeTop: 24)
    #expect(tall.form == .tall && tall.home == 515 && tall.stop(content: 2000) == tall.home)
    #expect(tall.controls == CGRect(x: 760, y: 24, width: 50, height: 100))
    #expect(abs(tall.map.area.minY - 37) < 1)
    let side = PhoneLayout(screen: CGSize(width: 1194, height: 834), safeTop: 24)
    #expect(tall.commutes.rounded() == 552 && side.commutes == 834)
    #expect(side.form == .side && side.page == 338 && side.home == 834)
    #expect(side.controls.minX == 782 && side.zoom?.maxY == 810)
    #expect(abs(side.map.area.minY - 127) < 1)
    // A phone on its side and a low window keep the older screens.
    #expect(!PhoneLayout.fits(CGSize(width: 844, height: 390)) && !PhoneLayout.fits(CGSize(width: 1194, height: 600)))
  }

  @Test func turningAnIPadKeepsTheWholeCityOrTheStop() {
    let sizes = [CGSize(width: 834, height: 1194), CGSize(width: 1194, height: 834)]
    let layouts = sizes.map { PhoneLayout(screen: $0, safeTop: 24) }
    func turn(_ camera: inout CityCamera, _ i: Int) {
      camera.resize(CGSize(width: layouts[i].map.area.width, height: sizes[i].height))
      camera.keepCover(layouts[i].map)
    }
    var whole = CityCamera(), near = CityCamera()
    turn(&whole, 0)
    let first = whole
    turn(&whole, 1)
    #expect(whole.scale == whole.least && abs(whole.screen(0, 0).y - 127) < 1)
    #expect(whole.screen(1500, 0).x >= layouts[1].map.area.width)
    turn(&whole, 0)
    #expect(whole == first)
    turn(&near, 0)
    near.zoom(6, at: near.screen(700, 517))
    let scale = near.scale
    turn(&near, 1)
    turn(&near, 0)
    #expect(near.scale == scale)
  }

  @Test func markersLeaveRoomAndStayWithTheirVehicle() {
    let area = CGRect(x: 0, y: 0, width: 390, height: 300)
    let all = [(id: "n1", line: "N", at: CGPoint(x: 100, y: 100)), (id: "n2", line: "N", at: CGPoint(x: 200, y: 100)),
               (id: "l1", line: "L", at: CGPoint(x: 105, y: 110)), (id: "j1", line: "J", at: CGPoint(x: 500, y: 100))]
    let first = PhoneMarks.pick(all, order: PhoneMarks.order, keeping: [], avoiding: [CGPoint(x: 200, y: 120)], in: area)
    #expect(first == ["n1"])
    #expect(PhoneMarks.pick(all, order: PhoneMarks.order, keeping: ["n2"], avoiding: [], in: area).contains("n2"))
  }

  @Test func theBusOnTheMapGoesToBothEnds() throws {
    let bus = try JSONDecoder().decode(CityBus.self, from: Repo.data("web/public/sf/bus.json"))
    let rail = try JSONDecoder().decode(CityRail.self, from: Repo.data("web/public/sf/rail.json"))
    let rows = [PhoneRow(key: .init(line: "7", sign: "Ocean Beach", direction: 1), mode: "bus", times: []),
                PhoneRow(key: .init(line: "7", sign: "Transit Center", direction: 0), mode: "bus", times: [])]
    let route = try #require(phoneRoutes(rows, rail: rail, bus: bus) { _ in "#005b95" }.first)
    #expect(route.paths.count == 2 && route.ends.count == 2)
    let west = try #require(route.ends.first { $0.name == "Ocean Beach" }), east = try #require(route.ends.first { $0.name == "Transit Center" })
    #expect(west.at.x < 200 && east.at.x > 900)
    let stop = try #require(bus.corners(beside: rail).first { $0.name == "Haight St & Pierce St" })
    #expect(bus.heading("7", direction: 1, at: stop).map(PhoneWay.init(angle:)) == .west)
    #expect(bus.heading("7", direction: 0, at: stop).map(PhoneWay.init(angle:)) == .east)
    // A metro line the same way round.
    let metro = phoneRoutes([PhoneRow(key: .init(line: "N", sign: "Ocean Beach", direction: 1), mode: "metro", times: [])], rail: rail, bus: bus) { _ in "#005b95" }
    let end = try #require(metro.first?.ends.first)
    #expect(end.at.x < 300)
    #expect((metro.first?.stops.count ?? 0) > 10)
  }

  /// The stop's board has one angle each way, which was the J's here.
  @Test func eachRailLineHasItsOwnWay() throws {
    let rail = try JSONDecoder().decode(CityRail.self, from: Repo.data("web/public/sf/rail.json"))
    func way(_ line: String, _ mode: String, _ direction: Int, at name: String) throws -> PhoneWay? {
      let stop = try #require(rail.stops.first { $0.name.hasPrefix(name) && $0.lines.contains(line) })
      return rail.heading(line, mode: mode, direction: direction, at: stop).map(PhoneWay.init(angle:))
    }
    #expect(try way("N", "metro", 1, at: "Duboce Park") == .west)
    #expect(try way("N", "metro", 0, at: "Duboce Park") == .east)
    // BART's directions are the feed's own: 1 is to Daly City, which the track leaves Balboa Park for southward.
    #expect(try way("Yellow", "bart", 1, at: "Balboa Park") == .south)
    #expect(try way("Yellow", "bart", 0, at: "Balboa Park") == .north)
    let far = CityRail.Stop(name: "x", x: 300, y: 100, lines: [])
    #expect(rail.heading("N", mode: "metro", direction: 1, at: far) == nil)
  }

  @Test func aLineWhoseNearestStopIsntListedIsStillLive() throws {
    let stop = CityPlanner.NearbyStop(name: "Market St & 1st St", x: 0, y: 0, walk: 3, lines: [])
    let planned = [[arrival("5R", 30, to: "Transit Center", scheduled: true)]]
    #expect(unlisted([stop, stop], planned: planned + planned) == [["5R:1"], []])
    let rows = phoneStops([stop], planned: planned, live: [[arrival("5R", 4, to: "Transit Center")]], fresh: try fresh("5R")).first?.rows
    #expect(rows?.count == 1 && rows?.first?.first?.text == "4 min")
  }

  @Test func theTimetablesBacktickIsTheSameDestination() throws {
    let rows = phoneRows([arrival("28", 4, to: "Fisherman's Wharf")], planned: [arrival("28", 20, to: "Fisherman`s Wharf", scheduled: true)], fresh: try fresh("28"))
    #expect(rows.map(\.key.sign) == ["Fisherman's Wharf"] && rows.first?.times.count == 2)
  }

  // MARK: - Search

  @Test func theSearchFindsStopsAndLines() throws {
    let bus = try JSONDecoder().decode(CityBus.self, from: Repo.data("web/public/sf/bus.json"))
    let rail = try JSONDecoder().decode(CityRail.self, from: Repo.data("web/public/sf/rail.json"))
    let finder = PhoneFinder(rail.stops + bus.corners(beside: rail))
    let here = CityPlanner.Point(x: 745, y: 480)
    let found = finder.find("haight pierce", near: here)
    #expect(found.map(\.stop.name) == ["Haight St & Pierce St"])
    #expect(finder.find("Haight & Pierce", near: here) == found)
    #expect(finder.find("22", near: here).allSatisfy { $0.stop.lines.contains("22") })
    #expect(finder.find("zzz", near: here).isEmpty && finder.find(" ", near: here).isEmpty)
  }

  // MARK: - The timetable in the app's own planner

  @Test func bundledPlannerListsTheTimetablesBuses() throws {
    let context = try #require(JSContext())
    for (name, path) in [("cityNetworkJSON", "shared/data/city-network.json"), ("busJSON", "web/public/sf/bus.json"),
                         ("timetableJSON", "shared/data/city-timetable.json"), ("demoJSON", "web/public/demo/sf.json")] {
      context.setObject(String(decoding: try Repo.data(path), as: UTF8.self), forKeyedSubscript: name as NSString)
    }
    context.evaluateScript(String(decoding: try Repo.data("shared/data/city-planner.js"), as: UTF8.self))
    let answer = context.evaluateScript("""
      CityPlanner.setBuses(JSON.parse(busJSON).routes);
      CityPlanner.setTimetable(JSON.parse(timetableJSON));
      const demo = JSON.parse(demoJSON);
      const vehicles = demo.frames[0].changed.concat(demo.frames[0].upcoming).filter(v => v.bus);
      const stop = JSON.parse(busJSON).routes.find(r => r.line === "7").stops.find(s => s.name === "Haight St & Pierce St");
      JSON.stringify(CityPlanner.timetabled([stop], vehicles, demo.recordedAt));
      """)?.toString()
    #expect(context.exception == nil)
    let planned = try JSONDecoder().decode([[CityPlanner.Arrival]].self, from: Data(try #require(answer).utf8))
    let first = try #require(planned.first)
    #expect(Set(first.map(\.line)).isSuperset(of: ["7"]))
    #expect(first.allSatisfy { $0.tone == .scheduled && $0.id.isEmpty && $0.at > now })
  }
}
