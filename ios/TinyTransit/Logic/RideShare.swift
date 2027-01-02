// "Watch My Train": one link to the ride that a trip under way is on, to make, copy, look at and end. The server is in
// worker/src/share.ts, switched off, and the website's own in web/src/home/share.ts. A link opens /r#<link> there.
import Foundation
import Observation

/// What to share: a vehicle on its way to a stop, as the map has them. `direction` is for Muni.
struct SharedRide: Encodable, Equatable, Sendable {
  let vehicle, line, stop: String
  var direction: Int? = nil
  /// Which of a bus line's stops, as two of them can have one name.
  var stopIndex: Int? = nil

  /// None while no vehicle is known for the ride, or for Caltrain, whose trips the server doesn't keep.
  init?(_ ride: CityPlanner.Leg?, stops: [CityBus.Stop] = [], direction: (String) -> Int?) {
    guard let ride, !ride.walking, !ride.vehicleId.isEmpty, ride.mode != "train" else { return nil }
    (vehicle, line, stop) = (ride.vehicleId, ride.line, ride.to)
    guard ride.mode != "bart" else { return }
    guard let way = direction(ride.vehicleId) else { return nil }
    self.direction = way
    guard ride.mode == "bus", let end = ride.path.last else { return }
    func far(_ i: Int) -> Double { hypot(stops[i].x - end.x, stops[i].y - end.y) }
    stopIndex = stops.indices.filter { stops[$0].name == ride.to && stops[$0].direction == way }.min { far($0) < far($1) }
  }

  /// What tells a trip's ride from any other, for as long as its vehicle is known.
  static func id(trip: String, _ ride: CityPlanner.Leg?) -> String? {
    guard let ride, !ride.walking, !ride.vehicleId.isEmpty else { return nil }
    return "\(trip) \(ride.vehicleId) \(ride.to)"
  }
}

/// A link as the server makes it. The key ends it, and is for nobody else.
struct RideLink: Codable, Equatable, Sendable {
  let link, key: String
  let expiresAt: Double
}

@MainActor
@Observable
final class RideShare {
  struct Server {
    /// Whether sharing is on. Nil when it doesn't say.
    let isOn: () async -> Bool?
    let make: (SharedRide) async throws -> RideLink
    let end: (_ key: String) async throws -> Void
    /// Whether that link's ride is over.
    let isOver: (_ link: String) async -> Bool
  }

  /// A link that this phone made.
  struct Kept: Codable, Equatable {
    let made: RideLink
    let stop, ride: String
    /// The ride is over, or the rider left it, and the server has yet to hear of it.
    var over = false
  }

  enum Busy { case making, ending }

  private(set) var busy: Busy?
  /// What the last press came to, which is read out.
  private(set) var said = ""
  private(set) var isOn = false
  /// The address of the link that the rider has just ended.
  var ended: URL?

  private var kept: [Kept] { didSet { save() } }
  /// The ride that the trip is on, if there is one.
  private var ride: String?
  /// Goes up when what is under way no longer matters: the ride is another, or the rider has signed out.
  @ObservationIgnored private var round = 0
  @ObservationIgnored private var telling = false
  @ObservationIgnored private var askAt = -Double.infinity
  @ObservationIgnored private let server: Server
  @ObservationIgnored private let defaults: UserDefaults
  @ObservationIgnored private let site: URL

  private static let key = "sharedRides"
  /// Seconds until the server is asked again whether sharing is on, when it didn't say.
  private static let again = 60.0
  /// The same once it has said that sharing is off.
  private static let later = 3600.0

  init(server: Server, site: URL, defaults: UserDefaults = .standard) {
    (self.server, self.site, self.defaults) = (server, site, defaults)
    kept = defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode([Kept].self, from: $0) } ?? []
  }

  private func save() {
    if kept.isEmpty { defaults.removeObject(forKey: Self.key) } else if let data = try? JSONEncoder().encode(kept) { defaults.set(data, forKey: Self.key) }
  }

  /// The open link to the trip's ride, also while there is no word of its vehicle.
  func link(at now: Double) -> Kept? { ride.flatMap { ride in kept.first { $0.ride == ride && !$0.over && $0.made.expiresAt > now } } }

  /// Said before the account leaves this phone, as the links go with it.
  func hasOpenLinks(at now: Double) -> Bool { kept.contains { !$0.over && $0.made.expiresAt > now } }

  /// What comes after the # stays in the browser, so it is never in an address that the server keeps.
  func address(_ link: RideLink) -> URL { URL(string: site.appending(path: "r").absoluteString + "#" + link.link)! }

  /// Asked only once there is a trip. While sharing is switched off, no rider hears of it.
  func askIfOn(at now: Double) async {
    guard !isOn, now >= askAt else { return }
    askAt = now + Self.again
    guard let answer = await server.isOn() else { return }
    (isOn, askAt) = (answer, now + Self.later)
  }

  func opened() { said = "" }

  /// The trip is on this ride now, or on none. The links to any other end.
  func moved(to next: String?) {
    if next != ride {
      ride = next
      (busy, said) = (nil, "")
      round += 1
    }
    end { $0.ride != next }
  }

  /// The rider has signed out. Only what ends the links is kept, until the server has heard.
  func forget() {
    round += 1
    (busy, said, ended) = (nil, "", nil)
    kept = kept.map { Kept(made: $0.made, stop: "", ride: "", over: true) }
    Task { await retry() }
  }

  /// The links go from the sheet at once, and for good when the server has heard.
  private func end(_ which: (Kept) -> Bool) {
    guard kept.contains(where: which) else { return }
    kept = kept.map { link in
      var link = link
      link.over = link.over || which(link)
      return link
    }
    Task { await retry() }
  }

  /// Tells the server of what it has yet to hear, as after a time without a signal. A link whose time is up has ended by itself.
  func retry(at now: Double? = nil) async {
    if let now, kept.contains(where: { $0.made.expiresAt <= now }) { kept.removeAll { $0.made.expiresAt <= now } }
    guard !telling else { return }
    telling = true
    defer { telling = false }
    // One that is over meanwhile has its turn too.
    var tried: Set<String> = []
    while let next = kept.first(where: { $0.over && !tried.contains($0.made.key) }) {
      tried.insert(next.made.key)
      if await hasEnded(next.made.key) { kept.removeAll { $0.made.key == next.made.key } }
    }
  }

  private func hasEnded(_ key: String) async -> Bool {
    do { try await server.end(key) } catch let error as HTTPError where error.status == 410 {
      // It had ended already.
    } catch { return false }
    return true
  }

  func make(_ shared: SharedRide, at now: @escaping () -> Double) async {
    guard busy == nil, let ride, link(at: now()) == nil else { return }
    let asked = round
    (busy, said) = (.making, "")
    var problem: String?
    // One for this ride that the server has yet to hear the end of could still be followed.
    for old in kept where old.ride == ride && old.over {
      guard await hasEnded(old.made.key) else {
        if asked == round { (busy, said) = (nil, Self.words(for: URLError(.notConnectedToInternet))) }
        return
      }
      kept.removeAll { $0.made.key == old.made.key }
    }
    guard asked == round else { return }
    do {
      let made = try await server.make(shared)
      guard asked == round else {
        // Made for a ride that is over, or for someone who has left. Nobody has seen it, and it is kept until it has ended.
        kept.append(Kept(made: made, stop: "", ride: "", over: true))
        return await retry()
      }
      kept = kept.filter { $0.over || $0.made.expiresAt > now() } + [Kept(made: made, stop: shared.stop, ride: ride)]
    } catch { problem = Self.words(for: error) }
    guard asked == round else { return }
    (busy, said) = (nil, problem ?? "Link ready")
  }

  /// Keeps the link until the server has heard, so that the rider can try again.
  func revoke(at now: Double) async {
    guard busy == nil, let link = link(at: now) else { return }
    let asked = round
    (busy, said) = (.ending, "")
    let done = await hasEnded(link.made.key)
    if done { kept.removeAll { $0.made.key == link.made.key } }
    guard asked == round else { return }
    busy = nil
    if done { ended = address(link.made) } else { said = "We couldn’t revoke the link. Check your connection, then try again." }
  }

  /// Asked for while the sheet is open: a link whose ride has ended meanwhile isn't offered again.
  func check(at now: Double) async {
    guard let link = link(at: now), await server.isOver(link.made.link) else { return }
    kept.removeAll { $0.made.key == link.made.key }
  }

  func copied() { said = "Link copied" }

  private static func words(for error: any Error) -> String {
    if error is SubscriptionNeeded { return "Sharing a ride needs Commuter Pro." }
    return switch (error as? HTTPError)?.status {
    case 401: "Sign in again to share a ride."
    case 402: "Sharing a ride needs Commuter Pro."
    case 409: "This vehicle isn’t on its way to your stop any more."
    case 429: "You have ten open links. End one, or wait until its ride is over."
    case .some(400..<500): "Sharing isn’t available right now."
    default: "We couldn’t create the link. Check your connection, then try again."
    }
  }
}
