import Foundation
import Testing
@testable import TinyTransit

@Suite("Trip updates")
@MainActor
struct TripUpdatesTests {
  /// What the Worker was told, and how it answers.
  @MainActor private final class Worker {
    var puts: [(key: String, body: [String: Any])] = []
    var drops: [String] = []
    var errors: [any Error] = []
    var waits = 0
    var waited: () -> Void = {}
    var offline = false
    var now = 5_007.0

    func updates(_ defaults: UserDefaults) -> TripUpdates {
      TripUpdates(
        defaults: defaults,
        put: { key, body in
          let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any]
          self.puts.append((key, json ?? [:]))
          if !self.errors.isEmpty { throw self.errors.removeFirst() }
        },
        drop: {
          self.drops.append($0)
          if self.offline { throw URLError(.notConnectedToInternet) }
        },
        wait: { await MainActor.run { self.waits += 1; self.waited() } }, now: { self.now })
    }

    func settle() async { for _ in 0..<50 { await Task.yield() } }
  }

  private func defaults(on: Bool = true) -> UserDefaults {
    let name = "TripUpdatesTests.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: name)!
    defaults.set(on, forKey: ActivityPush.key)
    return defaults
  }

  private func trip(step: Int = 0, aboard: Bool = false, vehicle: String = "muni:1", mode: String = "metro", late: Double = 0, home: Double? = nil) -> UpdatedTrip? {
    let walk = CityPlanner.Leg(kind: "walk", from: "12 Secret Street", to: "Church", line: "", mode: "", destination: "", vehicleId: "",
                               path: [.init(x: 123.45, y: 6)], minutes: 3, stops: 0, wait: 0, metres: 230, startAt: 5060, endAt: 5240)
    let ride = CityPlanner.Leg(kind: "ride", from: "Church", to: "Powell", line: "K", mode: mode, destination: "Embarcadero", vehicleId: vehicle,
                               path: [.init(x: 123.45, y: 6)], minutes: 7, stops: 3, wait: -1, metres: 0, startAt: 5300 + late, endAt: 5720 + late,
                               platform: 1, calls: [.init(name: "Powell", at: 5720 + late)])
    var progress = TripProgress()
    (progress.step, progress.aboard) = (step, aboard)
    var clock = ServerClock(monotonic: { 0 }, wall: { 5007 })
    clock.sync(5000)
    var last = walk
    last.endAt = home
    return UpdatedTrip(trip: .init(legs: [walk, ride] + (home == nil ? [] : [last]), minutes: 10, walking: 3, live: true), progress: progress, clock: clock, styles: [:])
  }

  @Test func askForATokenOnlyWithTheRidersYes() {
    for yes in [false, true] {
      let updates = TripUpdates(access: Access(api: AccountAPI(baseURL: URL(string: "https://example.test")!), shop: SampleShop()), defaults: defaults(on: yes))
      #expect(updates.enabled == yes && (updates.pushType != nil) == yes)
    }
  }

  @Test func sendNothingUntilTheRiderWantsThem() async {
    let worker = Worker()
    let updates = worker.updates(defaults(on: false))
    updates.track("a")
    updates.received(Data([1]), for: "a")
    updates.follow(trip())
    await worker.settle()
    #expect(worker.puts.isEmpty && updates.pushType == nil)
  }

  @Test func sayWhereTheTrainsAreAndNotWhereTheRiderLives() async throws {
    let worker = Worker()
    let updates = worker.updates(defaults())
    updates.track("a")
    updates.follow(trip())
    await worker.settle()
    #expect(worker.puts.isEmpty)
    updates.received(Data([0xab, 0x01]), for: "a")
    await worker.settle()
    let (key, body) = try #require(worker.puts.first)
    #expect(key.count == 43 && key.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") })
    #expect(body["token"] as? String == "ab01" && body["skew"] as? Double == 7 && body["step"] as? Int == 0 && body["aboard"] as? Bool == false)
    let text = String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self)
    #expect(text.contains("Powell") && text.contains("muni:1") && !text.contains("Secret") && !text.contains("123.45") && !text.contains("path"))
    #expect(body["transaction"] == nil)
  }

  @Test func sendATripAgainOnlyWhenTheRideChanges() async {
    let worker = Worker()
    let updates = worker.updates(defaults())
    updates.track("a")
    updates.received(Data([1]), for: "a")
    updates.follow(trip())
    await worker.settle()
    // The Worker sees a late train by itself.
    updates.follow(trip(late: 120))
    await worker.settle()
    #expect(worker.puts.count == 1)
    updates.follow(trip(vehicle: "muni:2"))
    await worker.settle()
    updates.follow(trip(step: 1, aboard: true, vehicle: "muni:2"))
    await worker.settle()
    updates.received(Data([2]), for: "a")
    updates.received(Data([3]), for: "another")
    await worker.settle()
    #expect(worker.puts.count == 4 && Set(worker.puts.map(\.key)).count == 1 && worker.puts.last?.body["token"] as? String == "02")
  }

  /// The Worker forgets a trip after three hours, and one that it is told of again would be new to it.
  @Test func stopOnceTheWorkerHasStopped() async {
    let worker = Worker(), defaults = defaults()
    let updates = worker.updates(defaults)
    updates.track("a")
    updates.received(Data([1]), for: "a")
    updates.follow(trip())
    await worker.settle()
    // Just short of three hours.
    worker.now = 15_806
    updates.follow(trip(vehicle: "muni:2"))
    await worker.settle()
    #expect(worker.puts.count == 2)
    worker.now = 15_807
    updates.follow(trip(vehicle: "muni:3"))
    updates.follow(nil)
    updates.follow(trip(vehicle: "muni:3"))
    await worker.settle()
    #expect(worker.puts.count == 2)
    updates.track("b")
    updates.received(Data([1]), for: "b")
    updates.follow(trip())
    await worker.settle()
    #expect(worker.puts.count == 3)
    // Also after the app was closed.
    worker.now = 26_607
    let again = worker.updates(defaults)
    again.track("b")
    again.received(Data([2]), for: "b")
    again.follow(trip())
    await worker.settle()
    #expect(worker.puts.count == 3)
  }

  /// The Worker may have had it, so its three hours may have begun.
  @Test(arguments: [(URLError.Code.networkConnectionLost, 1), (.notConnectedToInternet, 2)])
  func countFromARequestWhoseAnswerWasLost(code: URLError.Code, sent: Int) async {
    let worker = Worker(), defaults = defaults()
    let updates = worker.updates(defaults)
    worker.errors = [URLError(code)]
    updates.track("a")
    updates.received(Data([1]), for: "a")
    worker.waited = { worker.now += 10_800 }
    updates.follow(trip())
    await worker.settle()
    #expect(worker.puts.count == sent)
  }

  @Test func tryAgainWithoutASignalButNotAfterANo() async {
    let worker = Worker()
    let updates = worker.updates(defaults())
    worker.errors = [URLError(.notConnectedToInternet), HTTPError(status: 503), HTTPError(status: 402)]
    updates.track("a")
    updates.received(Data([1]), for: "a")
    updates.follow(trip())
    await worker.settle()
    #expect(worker.puts.count == 3 && worker.waits == 2)
    updates.follow(trip(step: 1))
    await worker.settle()
    #expect(worker.puts.count == 3)
  }

  /// So that the trip doesn't say that updates are on.
  @Test func sayWhenTheWorkerSendsNone() async {
    let worker = Worker()
    let updates = worker.updates(defaults())
    worker.errors = [HTTPError(status: 503)]
    var during = false
    worker.waited = { during = updates.declined }
    updates.track("a")
    updates.received(Data([1]), for: "a")
    updates.follow(trip())
    await worker.settle()
    #expect(during && !updates.declined && worker.puts.count == 2)
    worker.errors = [HTTPError(status: 404)]
    updates.follow(trip(vehicle: "muni:2"))
    await worker.settle()
    #expect(updates.declined)
    updates.track("b")
    #expect(!updates.declined)
    worker.waited = { during = updates.declined }
    worker.errors = [URLError(.notConnectedToInternet)]
    updates.received(Data([1]), for: "b")
    updates.follow(trip())
    await worker.settle()
    #expect(!during && !updates.declined)
  }

  @Test func endWithTheTripEvenIfTheAppWasClosedMeanwhile() async {
    let worker = Worker()
    let defaults = defaults()
    var updates = worker.updates(defaults)
    updates.track("a")
    updates.received(Data([1]), for: "a")
    updates.follow(trip())
    await worker.settle()
    let key = worker.puts[0].key
    // Opened again with the trip still there: the same one to the Worker.
    updates = worker.updates(defaults)
    updates.track("a")
    updates.received(Data([1]), for: "a")
    updates.follow(trip())
    await worker.settle()
    #expect(worker.puts.map(\.key) == [key, key] && worker.drops.isEmpty)
    // And again with it gone.
    updates = worker.updates(defaults)
    updates.track(nil)
    await worker.settle()
    #expect(worker.drops == [key])
    updates.track(nil)
    await worker.settle()
    #expect(worker.drops == [key])
  }

  @Test func sayWhenTheLastWalkTakesLonger() async {
    let worker = Worker()
    let updates = worker.updates(defaults())
    updates.track("a")
    updates.received(Data([1]), for: "a")
    for home in [6000.0, 6030, 6100] {
      updates.follow(trip(step: 2, home: home))
      await worker.settle()
    }
    #expect(worker.puts.count == 2)
  }

  @Test func endWhenTheRiderWantsNoMoreAndOnceThereIsASignal() async {
    let worker = Worker()
    let defaults = defaults()
    let updates = worker.updates(defaults)
    updates.track("a")
    updates.received(Data([1]), for: "a")
    updates.follow(trip())
    await worker.settle()
    worker.offline = true
    defaults.set(false, forKey: ActivityPush.key)
    #expect(updates.owes)
    updates.follow(nil)
    await worker.settle()
    let key = worker.puts[0].key
    #expect(worker.drops == [key] && !updates.owes)
    worker.offline = false
    updates.track(nil)
    await worker.settle()
    updates.track(nil)
    await worker.settle()
    #expect(worker.drops == [key, key] && worker.puts.count == 1)
  }

  @Test func leaveOutTripsByBus() {
    #expect(trip(mode: "bus") == nil && trip() != nil)
    let bus = CityPlanner.Leg(kind: "ride", from: "A", to: "B", line: "22", mode: "bus", destination: "C", vehicleId: "bus:1", path: [], minutes: 5, stops: 2, wait: 0, metres: 0)
    var train = bus
    train.mode = "metro"
    #expect(UpdatedTrip.covers(.init(legs: [train], minutes: 5, walking: 0, live: true)))
    #expect(!UpdatedTrip.covers(.init(legs: [train, bus], minutes: 10, walking: 0, live: true)))
    #expect(!UpdatedTrip.covers(.init(legs: [], minutes: 0, walking: 0, live: true)))
  }
}
