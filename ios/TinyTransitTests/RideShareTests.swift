import Foundation
import Testing
@testable import TinyTransit

/// What the website's tests check too, in web/src/home/share.test.ts and web/src/data/ride-link.test.ts.
@Suite("Ride links")
@MainActor
struct RideShareTests {
  private static let start = 1_800_000_000.0

  /// What the Worker was asked, and how it answers.
  @MainActor private final class Worker {
    var made = 0
    var open: Set<String> = []
    var ends: [String] = []
    var error: (any Error)?
    var offline = false
    /// Sharing is switched off.
    var off = false
    var on: Bool? = true
    var asked = 0
    /// Holds the answer to a request for a link until `answer`.
    var holds = false
    private var held: [CheckedContinuation<Void, Never>] = []

    var server: RideShare.Server {
      .init(
        isOn: {
          self.asked += 1
          return self.on
        },
        make: { _ in
          self.made += 1
          let id = "link\(self.made)"
          if self.holds { await withCheckedContinuation { self.held.append($0) } }
          if let error = self.error { throw error }
          self.open.insert(id)
          return RideLink(link: id, key: id, expiresAt: start + 7200)
        },
        end: { key in
          self.ends.append(key)
          if self.offline { throw URLError(.notConnectedToInternet) }
          if self.off { throw HTTPError(status: 404) }
          if self.open.remove(key) == nil { throw HTTPError(status: 410) }
        },
        isOver: { !self.open.contains($0) })
    }

    func answer() {
      held.forEach { $0.resume() }
      held = []
    }
    func settle() async { for _ in 0..<50 { await Task.yield() } }
  }

  private let worker = Worker()
  private let defaults = UserDefaults(suiteName: "RideShareTests.\(UUID().uuidString)")!
  private func share(on ride: String? = "trip muni:1 Powell") -> RideShare {
    let share = RideShare(server: worker.server, site: URL(string: "https://tiny-transit.example")!, defaults: defaults)
    share.moved(to: ride)
    return share
  }
  private static func leg(_ mode: String = "metro", vehicle: String = "muni:1") -> CityPlanner.Leg {
    CityPlanner.Leg(kind: "ride", from: "Embarcadero", to: "Powell", line: "N", mode: mode, destination: "Ocean Beach", vehicleId: vehicle, path: [], minutes: 4, stops: 2, wait: 0, metres: 0)
  }
  private let ride = SharedRide(leg()) { _ in 1 }!
  private func make(_ share: RideShare) async { await share.make(ride) { Self.start } }

  @Test("is for a Muni or BART vehicle that is known")
  func whatIsShared() throws {
    let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(ride)) as? NSDictionary
    #expect(sent == ["vehicle": "muni:1", "line": "N", "stop": "Powell", "direction": 1])
    let bart = try #require(SharedRide(Self.leg("bart", vehicle: "bart:7")) { _ in nil })
    #expect(try JSONSerialization.jsonObject(with: JSONEncoder().encode(bart)) as? NSDictionary == ["vehicle": "bart:7", "line": "N", "stop": "Powell"])
    #expect(SharedRide(Self.leg()) { _ in nil } == nil)
    // Two stops of a bus line have that name, and a third is for the other way.
    let bus = CityPlanner.Leg(kind: "ride", from: "Geary", to: "33rd Ave & Clement St", line: "18", mode: "bus", destination: "Stonestown", vehicleId: "muni:5",
                              path: [.init(x: 0, y: 0), .init(x: 50, y: 50)], minutes: 4, stops: 2, wait: 0, metres: 0)
    let stops = [(0.0, 1), (48, 0), (47, 1), (90, 1)].map { CityBus.Stop(name: bus.to, x: $0.0, y: $0.0, direction: $0.1) }
    #expect(SharedRide(bus, stops: stops) { _ in 1 }?.stopIndex == 2)
    #expect(SharedRide(bus) { _ in 1 }?.stopIndex == nil)
    #expect(SharedRide(Self.leg("train", vehicle: "caltrain:1")) { _ in 1 } == nil)
    #expect(SharedRide(Self.leg(vehicle: "")) { _ in 1 } == nil)
    #expect(SharedRide.id(trip: "a", Self.leg()) == "a muni:1 Powell")
    #expect(SharedRide.id(trip: "a", nil) == nil)
  }

  @Test("makes one link, and offers that one until it is revoked")
  func oneLink() async {
    let share = share()
    await make(share)
    #expect(share.said == "Link ready")
    await make(share)
    #expect(worker.made == 1)
    // Also after the app was closed.
    let again = self.share()
    let link = again.link(at: Self.start)
    #expect(link?.stop == "Powell")
    #expect(link.map { again.address($0.made).absoluteString } == "https://tiny-transit.example/r#link1")
    #expect(again.link(at: Self.start + 7200) == nil)
    await again.revoke(at: Self.start)
    #expect(worker.open.isEmpty)
    #expect(again.ended?.absoluteString == "https://tiny-transit.example/r#link1")
    #expect(again.link(at: Self.start) == nil)
    #expect(self.share().link(at: Self.start) == nil)
  }

  @Test("keeps a link that couldn't be ended, to try again")
  func failedRevoke() async {
    let share = share()
    await make(share)
    worker.offline = true
    await share.revoke(at: Self.start)
    #expect(share.said.contains("couldn’t revoke"))
    #expect(share.ended == nil)
    #expect(share.link(at: Self.start) != nil)
    worker.offline = false
    await share.revoke(at: Self.start)
    #expect(share.ended != nil)
    #expect(worker.open.isEmpty)
  }

  @Test("ends the link with its ride, also one that is still being made")
  func endsWithRide() async {
    let share = share()
    await make(share)
    share.moved(to: "trip muni:2 Civic Center")
    await worker.settle()
    #expect(worker.open.isEmpty)
    worker.holds = true
    let late = Task { await make(share) }
    await worker.settle()
    #expect(share.busy == .making)
    share.moved(to: nil)
    #expect(share.busy == nil)
    worker.answer()
    await late.value
    await worker.settle()
    #expect(worker.ends == ["link1", "link2"])
    #expect(worker.open.isEmpty)
    #expect(share.said.isEmpty)
  }

  @Test("tells the server later when a ride ended without a signal, and makes no second link to it meanwhile")
  func endsLater() async {
    let share = share()
    await make(share)
    worker.offline = true
    share.moved(to: nil)
    await worker.settle()
    share.moved(to: "trip muni:1 Powell")
    #expect(share.link(at: Self.start) == nil)
    await make(share)
    #expect(worker.made == 1)
    #expect(share.said.contains("couldn’t create"))
    worker.offline = false
    // The app was closed in between.
    let again = self.share()
    await again.retry()
    #expect(worker.open.isEmpty)
    await make(again)
    #expect(worker.open == ["link2"])
  }

  @Test("ends every link as the rider signs out, and one that comes after that")
  func signOut() async {
    let share = share()
    await make(share)
    share.forget()
    #expect(share.link(at: Self.start) == nil)
    await worker.settle()
    #expect(worker.open.isEmpty)
    worker.holds = true
    let late = Task { await make(share) }
    await worker.settle()
    share.forget()
    worker.answer()
    await late.value
    await worker.settle()
    #expect(worker.open.isEmpty)
    #expect(share.link(at: Self.start) == nil)
  }

  @Test("stops asking for the end of a link once its time is up")
  func timeIsUp() async {
    let share = share()
    await make(share)
    worker.off = true
    share.moved(to: nil)
    await worker.settle()
    await share.retry(at: Self.start + 7199)
    #expect(worker.ends.count == 2)
    await share.retry(at: Self.start + 7200)
    await share.retry(at: Self.start + 7260)
    #expect(worker.ends.count == 2)
  }

  @Test("knows of an open link, which the account's questions mention")
  func openLinks() async {
    let share = share()
    #expect(!share.hasOpenLinks(at: Self.start))
    await make(share)
    #expect(share.hasOpenLinks(at: Self.start + 7199))
    #expect(!share.hasOpenLinks(at: Self.start + 7200))
    worker.offline = true
    share.moved(to: nil)
    #expect(!share.hasOpenLinks(at: Self.start))
  }

  @Test("ends the links later when the rider signed out without a signal")
  func signOutOffline() async {
    let share = share()
    await make(share)
    worker.offline = true
    share.forget()
    await worker.settle()
    #expect(share.link(at: Self.start) == nil)
    worker.offline = false
    let again = self.share()
    #expect(again.link(at: Self.start) == nil)
    await again.retry(at: Self.start)
    #expect(worker.open.isEmpty)
  }

  @Test("says what went wrong", arguments: [
    (402, "needs Commuter Pro"), (401, "Sign in again"), (409, "isn’t on its way"), (429, "ten open links"), (404, "isn’t available"), (503, "couldn’t create"),
  ])
  func problems(status: Int, words: String) async {
    worker.error = HTTPError(status: status)
    let share = share()
    await make(share)
    #expect(share.said.contains(words))
    #expect(share.busy == nil)
    #expect(share.link(at: Self.start) == nil)
  }

  @Test("offers no link whose ride has ended meanwhile")
  func check() async {
    let share = share()
    await make(share)
    await share.check(at: Self.start)
    #expect(share.link(at: Self.start) != nil)
    worker.open = []
    await share.check(at: Self.start)
    #expect(share.link(at: Self.start) == nil)
  }

  @Test("asks once whether sharing is on, and again after a while when the server didn't say")
  func whetherOn() async {
    let share = share()
    worker.on = nil
    await share.askIfOn(at: Self.start)
    await share.askIfOn(at: Self.start + 30)
    #expect(worker.asked == 1)
    worker.on = false
    await share.askIfOn(at: Self.start + 60)
    await share.askIfOn(at: Self.start + 600)
    #expect(worker.asked == 2)
    #expect(!share.isOn)
    worker.on = true
    await share.askIfOn(at: Self.start + 3660)
    #expect(share.isOn)
  }
}
