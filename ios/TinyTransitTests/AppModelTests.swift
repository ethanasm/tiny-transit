import Foundation
import Testing
@testable import TinyTransit

/// The trip the app opens on: `-from` and `-to` launch arguments, else the last trip.
@MainActor
@Suite("Opening trip")
struct AppModelTests {
  /// A model on the recorded fixture with its own defaults, as if launched with `launch`.
  private func model(launch: [String: String], defaults: UserDefaults) async throws -> AppModel {
    let f = try Repo.fixture("recorded")
    let store = TransitStore(source: FixtureSource(staticData: f.staticData, replay: FixtureReplay(raw: f.snapshot)))
    await store.loadStatic()
    let m = AppModel(store: store, defaults: defaults, launch: launch)
    m.refresh()
    return m
  }

  private func freshDefaults() -> UserDefaults {
    let name = "tt-tests-\(UUID().uuidString)"
    let d = UserDefaults(suiteName: name)!
    d.removePersistentDomain(forName: name)
    return d
  }

  @Test func theMapIsGivenTheSnapshotToMoveItsVehiclesBy() async throws {
    let f = try Repo.fixture("recorded")
    let store = TransitStore(source: FixtureSource(staticData: f.staticData, replay: FixtureReplay(raw: f.snapshot)))
    await store.loadStatic()
    let m = AppModel(store: store, defaults: freshDefaults(), launch: [:])
    m.refresh()
    let scene = try #require(m.scene)
    #expect(scene.drawnVehicles.isEmpty, "no snapshot yet")
    await store.tick()
    m.refresh()
    #expect(scene.drawnVehicles.count > 20)
  }

  @Test func aRebuiltMapIsGivenTheSnapshotInHand() async throws {
    // Changing a setting rebuilds the map. The new one must be given the snapshot the store already
    // has, not wait for the next poll with no vehicles on it.
    let f = try Repo.fixture("recorded")
    let store = TransitStore(source: FixtureSource(staticData: f.staticData, replay: FixtureReplay(raw: f.snapshot)))
    await store.loadStatic()
    await store.tick()
    let m = AppModel(store: store, defaults: freshDefaults(), launch: [:])
    m.refresh()
    #expect(try #require(m.scene).drawnVehicles.count > 20)
    m.resetMap()
    m.refresh()
    #expect(try #require(m.scene).drawnVehicles.count > 20)
  }

  @Test func launchArgumentsChooseTheTrip() async throws {
    let m = try await model(launch: ["from": "powell", "to": "castro"], defaults: freshDefaults())
    #expect(m.origin?.id == "powell" && m.dest?.id == "castro")
  }

  @Test func toAloneIsATripFromThePlaceInView() async throws {
    // As on main, -to on its own preselects the destination.
    let m = try await model(launch: ["to": "castro"], defaults: freshDefaults())
    #expect(m.dest?.id == "castro")
    #expect(m.origin != nil && m.origin?.id != "castro")
  }

  @Test func theLastTripComesBackWithoutArguments() async throws {
    let d = freshDefaults()
    let first = try await model(launch: [:], defaults: d)
    let church = try #require(first.place("church"))
    let embarcadero = try #require(first.place("embarcadero"))
    first.setTrip(from: church, to: embarcadero)
    #expect(d.string(forKey: AppModel.savedFromKey) == "church")
    #expect(d.string(forKey: "from") == nil, "the trip must not be saved under the launch argument keys")
    let next = try await model(launch: [:], defaults: d)
    #expect(next.origin?.id == "church" && next.dest?.id == "embarcadero")
  }

  @Test func reloadingTheMapKeepsTheTripChosenSinceLaunch() async throws {
    // Changing a setting rebuilds the map. It used to reread the launch arguments and put the
    // launch trip back over the one the user had picked.
    let m = try await model(launch: ["from": "powell", "to": "castro"], defaults: freshDefaults())
    let church = try #require(m.place("church"))
    let embarcadero = try #require(m.place("embarcadero"))
    m.setTrip(from: church, to: embarcadero)
    m.resetMap()
    m.refresh()
    #expect(m.origin?.id == "church" && m.dest?.id == "embarcadero")
  }
}
