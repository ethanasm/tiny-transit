import Foundation
import SpriteKit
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

  @Test func hidingAnAgencyPersistsAcrossMapsAndClearsItsCardWithoutChangingTheFeed() async throws {
    let defaults = freshDefaults()
    let m = try await model(launch: [:], defaults: defaults)
    await m.store.tick()
    m.refresh()
    let scene = try #require(m.scene)
    let before = scene.movedVehicles
    let vehicle = try #require(before.values.first { $0.agency == .muni })
    let total = m.store.snapshot.vehicles.count
    #expect(m.hiddenAgencies.isEmpty)
    m.tapVehicle(vehicle.id)
    #expect(m.card?.vehicleId == vehicle.id)
    m.hiddenAgencies = [.muni, .samTrans]
    #expect(m.card == nil)
    #expect(m.selectedVehicleId == nil)
    #expect(!scene.following)
    #expect(scene.movedVehicles.values.allSatisfy { $0.agency == .bart })
    #expect(m.store.snapshot.vehicles.count == total)
    m.tapVehicle(vehicle.id)
    #expect(m.card == nil)

    let restored = try await model(launch: [:], defaults: defaults)
    #expect(restored.hiddenAgencies == [.muni, .samTrans])
    #expect(restored.scene?.hiddenAgencies == m.hiddenAgencies)
    m.hiddenAgencies = .all
    #expect(scene.drawnVehicles.isEmpty)
    m.hiddenAgencies = []
    #expect(scene.movedVehicles[vehicle.id] != nil)
  }

  @Test func regionalBusesOnMarketAreTappableAndSeparateFromMuniAndTripPlanning() async throws {
    let m = try await model(launch: [:], defaults: freshDefaults())
    await m.store.tick()
    m.refresh()
    let scene = try #require(m.scene)
    let count = m.store.snapshot.vehicles.count
    let now = m.store.serverNow
    func report(_ id: String, _ line: String, _ x: Double, _ time: Double) -> MarketBus {
      let p = unproject(scene.manifest, Pt(x: x, y: 4_000))
      return MarketBus(id: id, line: line, destination: "Northbound", time: time, lat: p.lat, lon: p.lon, bearing: 45)
    }
    let gg = report("ggt:1", "GG:101", 10_000, now)
    let sm = report("samtrans:1", "SM:292", 11_000, now)
    m.hiddenAgencies = [.muni, .bart]
    scene.takeMarketBuses([gg, sm, report("ggt:2", "GG:101", 2_000, now),
                           report("samtrans:3", "SM:292", 11_000, now - 650),
                           report("muni:4", "GG:101", 11_000, now)])
    #expect(Set(scene.drawnVehicles.keys) == Set([gg.id, sm.id]))
    #expect(scene.movedVehicles.isEmpty)
    #expect(m.store.snapshot.vehicles.count == count)
    let onScreen = scene.cam.toScreen(Pt(x: 10_000, y: 4_000))
    scene.tap(at: CGPoint(x: onScreen.x, y: onScreen.y))
    #expect(m.card?.title == "Golden Gate Transit 101")
    #expect(m.card?.regionalIcon == "gg_icon")
    #expect(m.card?.stops.isEmpty == true)
    #expect(scene.following)
    m.hiddenAgencies.insert(.goldenGate)
    #expect(m.card == nil)
    #expect(m.selectedVehicleId == nil)
    #expect(!scene.following)
    #expect(scene.drawnVehicles[gg.id] == nil)
    #expect(scene.drawnVehicles[sm.id] != nil)
    m.tapVehicle(sm.id)
    #expect(m.card?.title == "SamTrans 292")
    scene.takeMarketBuses([])
    m.refresh()
    #expect(m.card == nil)
    #expect(!scene.following)
  }

  @Test func aCardListsItsLineAndLeadsBackToTheVehicleOpenedFirst() async throws {
    let m = try await model(launch: [:], defaults: freshDefaults())
    await m.store.tick()
    m.refresh()
    let planner = CityPlanner()
    let trains = m.store.snapshot.vehicles.filter { $0.line == "N" && $0.direction == .inbound }
    let first = try #require(trains.first)
    m.tapVehicle(first.id)
    await m.loadLine(from: planner)
    let line = try #require(m.cardLine)
    #expect(line.onMap && line.ordered && line.back == nil)
    #expect(line.stops.first == "Duboce Park" && line.stops.last == "4th & King")
    let next = try #require((line.behind + line.ahead).last)
    m.tapVehicle(next.id, stepping: true)
    #expect(m.cardLine == nil, "not the line of the card before")
    await m.loadLine(from: planner)
    #expect(m.cardLine?.back?.id == first.id)
    #expect(m.cardLine?.back?.text == "Back to the train you opened")
    m.tapVehicle(first.id, stepping: true)
    await m.loadLine(from: planner)
    #expect(m.cardLine?.back == nil)
    m.closeCard()
    #expect(m.cardLine == nil)
  }

  @Test func hiddenMuniBusesPersistOnTheMapAndStationBoardWithoutHidingRail() async throws {
    let defaults = freshDefaults()
    let m = try await model(launch: [:], defaults: defaults)
    await m.store.tick()
    m.refresh()
    let scene = try #require(m.scene)
    let before = scene.movedVehicles.values
    let bus = try #require(before.first { $0.agency == .muni && m.line($0.agency, $0.line)?.mode == .bus })
    let rail = try #require(before.first { $0.agency == .muni && m.line($0.agency, $0.line)?.mode == .metro })
    let board = m.departureRows
    let visible = board.filter { m.line($0.agency, $0.line)?.mode != .bus }
    #expect(visible.count < board.count)
    m.hiddenAgencies = [.buses]
    #expect(scene.movedVehicles[bus.id] == nil)
    #expect(scene.movedVehicles[rail.id] != nil)
    #expect(m.departureRows.map(\.id) == visible.map(\.id))
    let restored = try await model(launch: [:], defaults: defaults)
    #expect(restored.hiddenAgencies == [.buses])
  }

  @Test func hidingStreetcarsRemovesVanNessDeparturesAndPickerBadgesUntilRestored() async throws {
    let m = try await model(launch: ["from": "van-ness"], defaults: freshDefaults())
    await m.store.tick()
    m.refresh()
    let here = try #require(m.here)
    let data = try #require(m.store.staticData)
    #expect(here.id == "van-ness")
    #expect(m.departureRows.contains { $0.line == "F" })
    #expect(placeBadges(here, lines: data.lines).contains { $0.text == "F" })
    m.hiddenAgencies = [.streetcars]
    #expect(!m.departureRows.isEmpty)
    #expect(!m.departureRows.contains { $0.line == "F" })
    #expect(!placeBadges(here, lines: data.lines, hidden: m.hiddenAgencies).contains { $0.text == "F" })
    #expect(m.store.snapshot.trips.contains { $0.line == "F" })
    m.hiddenAgencies = []
    #expect(m.departureRows.contains { $0.line == "F" })
  }

  @Test func theChosenDirectionHoldsFromPlaceToPlaceUntilATripIsPlanned() async throws {
    let m = try await model(launch: ["from": "powell"], defaults: freshDefaults())
    await m.store.tick()
    m.refresh()
    #expect(m.boardDirections.map(\.name) == ["Inbound", "Outbound"])
    #expect(m.shownDirection == nil && m.shownDepartures == m.departureRows)
    m.chooseDirection(.outbound)
    m.refresh()
    #expect(m.here?.id == "powell")
    #expect(!m.shownDepartures.isEmpty && m.shownDepartures.count < m.departureRows.count)
    #expect(m.shownDepartures.allSatisfy { $0.direction == .outbound })

    let castro = try #require(m.place("castro"))
    m.setTrip(from: castro, to: nil)
    #expect(m.here?.id == "castro")
    #expect(m.shownDirection?.name == "West Portal")
    #expect(m.shownDepartures.allSatisfy { $0.direction == .outbound })

    let powell = try #require(m.place("powell"))
    m.setTrip(from: castro, to: powell)
    #expect(m.boardDirection == nil && m.boardDirections.isEmpty)
    m.backToDepartures()
    #expect(m.boardDirections.count == 2 && m.shownDepartures == m.departureRows)
  }

  @Test func departuresInTheSearchLeaveTheTripForThatStationsBoard() async throws {
    let m = try await model(launch: ["from": "powell", "to": "embarcadero"], defaults: freshDefaults())
    await m.store.tick()
    m.refresh()
    let castro = try #require(m.place("castro"))
    m.showDepartures(at: castro)
    #expect(m.mode == .ask && m.here?.id == "castro" && !m.departureRows.isEmpty)
    #expect(m.recents.isEmpty, "looking at a board is not a trip")
  }

  @Test func bothMapsShareOneListOfRecentPlaces() async throws {
    let d = freshDefaults()
    let hall = CityPlanner.Place(name: "City Hall", detail: "1 Dr Carlton B Goodlett Pl", x: 866.9, y: 462.6)
    d.set(try JSONEncoder().encode([hall]), forKey: Recents.cityKey)
    d.set("[\"church\"]", forKey: Recents.marketKey)
    let m = try await model(launch: [:], defaults: d)
    #expect(m.recents.map(\.name) == ["City Hall", "Church"])
    let powell = try #require(m.place("powell"))
    let castro = try #require(m.place("castro"))
    m.setTrip(from: powell, to: castro)
    m.remember([SearchPlace(hall)])
    #expect(m.recents.map(\.name) == ["City Hall", "Castro", "Powell", "Church"])
    let next = try await model(launch: [:], defaults: d)
    #expect(next.recents == m.recents)
  }

  @Test func signingOutForgetsTheRecentPlacesAndTheLastTrip() async throws {
    let d = freshDefaults()
    let m = try await model(launch: [:], defaults: d)
    m.setTrip(from: try #require(m.place("powell")), to: try #require(m.place("castro")))
    // Kept by an older version, and not read yet.
    d.set("[\"church\"]", forKey: Recents.marketKey)
    Commutes.save(d, "[]")
    #expect(!m.recents.isEmpty && Commutes.load(d) == "[]")
    let ended = try #require(m.access.ended)
    ended()
    #expect(m.recents.isEmpty && m.forgotten == 1)
    #expect(Commutes.load(d) == nil)
    #expect(m.origin == nil && m.dest == nil && m.mode == .ask)
    #expect(m.here?.id != "powell")
    // What is done next saves nothing of theirs.
    m.backToDepartures()
    #expect(d.string(forKey: AppModel.savedFromKey) == nil && d.string(forKey: AppModel.savedToKey) == nil)
    let next = try await model(launch: [:], defaults: d)
    #expect(next.recents.isEmpty)
    #expect(next.dest == nil)
  }

  @Test func serviceFiltersApplyBeforeRankingAndLeaveActiveRidesIntact() async throws {
    let m = try await model(launch: ["from": "powell", "to": "embarcadero"], defaults: freshDefaults())
    await m.store.tick()
    m.refresh()
    let firstEight = Set(m.options.map(\.tripId))
    m.hiddenAgencies = [.bart, .metro, .streetcars, .cableCars]
    #expect(m.options.contains { !firstEight.contains($0.tripId) })
    #expect(m.resultRows.allSatisfy { $0.mode == .bus })
    let ride = try #require(m.options.first)
    m.take(ride.tripId)
    m.hiddenAgencies = .all
    #expect(m.options.isEmpty && m.resultRows.isEmpty && m.strip == nil)
    #expect(m.followed?.option.tripId == ride.tripId)
    #expect(m.follow != nil)
    #expect(rideMinutes(m.menuSnapshot, originId: "powell", now: m.store.serverNow).isEmpty)
    let powell = try #require(m.place("powell"))
    let data = try #require(m.store.staticData)
    #expect(placeBadges(powell, lines: data.lines, hidden: .all).isEmpty)
    m.leaveFollow()
    #expect(m.selectedTripId == nil)
    m.hiddenAgencies = []
    #expect(!m.options.isEmpty)
  }

  @Test func endingARideGoesStraightBackToDepartures() async throws {
    let m = try await model(launch: ["from": "powell", "to": "embarcadero"], defaults: freshDefaults())
    await m.store.tick()
    m.refresh()
    m.take(try #require(m.options.first).tripId)
    #expect(m.mode == .follow)
    m.endRide()
    #expect(m.mode == .ask && m.followed == nil && m.follow == nil && m.dest == nil)
    #expect(m.selectedTripId == nil && m.selectedVehicleId == nil)
    #expect(m.here?.id == "powell" && !m.departureRows.isEmpty)
  }

  /// A ride on the Lock Screen, without asking iOS for an activity.
  private func lockScreen(_ m: AppModel, tripId: String, from: String = "powell", to: String = "embarcadero",
                          city: TripActivityAttributes.CityTrip? = nil) {
    let attributes = TripActivityAttributes(
      tripId: tripId, badge: "N", lineName: "N", badgeColor: .neutral, badgeTextColor: .white, headsign: "",
      originId: from, originName: from, destinationId: to, destinationName: to, vehicleKind: "train")
    let state = TripActivityAttributes.ContentState(
      boardAt: .now, arriveAt: .now.addingTimeInterval(3600), vehicleLabel: "", status: "live", whereText: "", city: city)
    m.activities.pretendToTrack(attributes, state: state)
  }

  @Test func leavingATripTakesItsRideOffTheLockScreen() async throws {
    let ways: [@MainActor (AppModel) -> Void] = [{ $0.endRide() }, { $0.leaveFollow(); $0.backToDepartures() }]
    for leave in ways {
      let m = try await model(launch: ["from": "powell", "to": "embarcadero"], defaults: freshDefaults())
      await m.store.tick()
      m.refresh()
      let ride = try #require(m.options.first)
      m.take(ride.tripId)
      lockScreen(m, tripId: ride.tripId)
      m.refresh()
      #expect(m.trackingTripId == ride.tripId)
      leave(m)
      #expect(m.trackingTripId == nil && m.mode == .ask)
    }
  }

  @Test func leavingATripKeepsAnotherRideOnTheLockScreen() async throws {
    let stage = TripActivityAttributes.CityStage(
      badge: "N", background: .neutral, foreground: .white, kicker: "", title: "", detail: "", until: .now.addingTimeInterval(600), unit: "", leg: 0)
    let city = TripActivityAttributes.CityTrip(
      now: stage, next: nil, turn: .now.addingTimeInterval(600), legs: [10], later: "", destination: "Castro")
    let ways: [@MainActor (AppModel) -> Void] = [{ $0.endRide() }, { $0.leaveFollow(); $0.backToDepartures() }]
    for leave in ways {
      for allSF in [false, true] {
        let m = try await model(launch: ["from": "powell", "to": "embarcadero"], defaults: freshDefaults())
        await m.store.tick()
        m.refresh()
        m.take(try #require(m.options.first).tripId)
        // From an earlier Market Street trip, or planned on All SF, which has no Market Street places.
        lockScreen(m, tripId: "another", from: allSF ? "" : "embarcadero", to: allSF ? "" : "powell", city: allSF ? city : nil)
        leave(m)
        #expect(m.trackingTripId == "another" && m.mode == .ask)
      }
    }
  }

  @Test func marketViewKeepsThePlannerAndSliderInsideTheContinuousCorridor() async throws {
    let m = try await model(launch: [:], defaults: freshDefaults())
    let scene = try #require(m.scene)
    let corridor = try #require(m.corridor)
    let market = ImageRect(x0: 7872, y0: 260, x1: 12800, y1: 25200)
    #expect(scene.cam.drawn == [market])
    #expect(scene.cam.bands == [market])
    #expect(scene.opening.station?.id == "embarcadero")
    let ferry = project(scene.manifest, ferryBuilding)
    let castro = project(scene.manifest, try #require(m.place("castro")))
    let king = try #require(m.place("4th-king")) // still a trip endpoint
    let point = project(scene.manifest, king)
    #expect(!isDrawn(scene.cam.drawn, point))
    let area = drawnArea(scene.cam.drawn, width: scene.manifest.width, height: scene.manifest.height)
    #expect(drawnDepth(area, point) < 0)
    var camera = scene.cam
    camera.setInsets(.init(top: 110, bottom: 422), keepMiddle: false)
    camera.zoom(by: 10, at: camera.openMiddle)
    let slider = try #require(reachableRange(corridor, camera))
    for place in [ferry, castro] {
      #expect(drawnDepth(area, place) > 100)
      let s = corridor.track.locate(place).s
      #expect(slider.lo <= s && s <= slider.hi)
    }
    camera.centre(on: point)
    #expect(isDrawn(camera.drawn, camera.toImage(camera.openMiddle)))
    #expect(camera.visibleRect.x0 >= market.x0 - 0.001)
    #expect(camera.visibleRect.x1 <= market.x1 + 0.001)
  }

  @Test func theSliderStartsAtCastroWithASeparateChurchMarkEvenAtMinimumZoom() async throws {
    let m = try await model(launch: [:], defaults: freshDefaults())
    let scene = try #require(m.scene)
    let corridor = try #require(m.corridor)
    let church = try #require(corridor.stations.first { $0.id == "church" })
    let castro = project(scene.manifest, try #require(m.place("castro")))
    scene.setInsets(top: 110, bottom: 140) // the phone sheet at peek
    scene.zoom(by: 0.01, at: CGPoint(x: 195, y: 407))
    let range = try #require(sliderRange(corridor, scene.cam))
    let mark = fractionOf(range, church.s)
    #expect(mark > 0 && mark < 1)
    #expect(stepStation(corridor.stations, range, range.lo, 1) == church.s)
    scene.centreAlong(corridor.track.pointAt(sAtFraction(range, mark)))
    m.refresh()
    #expect(m.here?.id == "church")
    #expect(abs(cameraS(corridor, scene.cam, range) - church.s) < 1)

    scene.centreAlong(corridor.track.pointAt(range.lo))
    m.refresh()
    #expect(m.here?.id == "castro")
    #expect(sliderRange(corridor, scene.cam) == range)
    // Keep Castro centred as the departure sheet settles. Zoom back out
    // when there is room, without changing the user's own close zoom.
    for bottom in [140.0, 420.0] {
      scene.setInsets(top: 110, bottom: bottom)
      let c = scene.cam
      #expect(abs(c.toScreen(castro).x - c.openMiddle.x) < 1)
      #expect(abs(c.toScreen(castro).y - c.openMiddle.y) < 1)
      #expect(c.visibleRect.y0 >= c.bands[0].y0 - 0.001)
    }
    scene.centreAlong(corridor.track.pointAt(church.s))
    #expect(scene.cam.scale == scene.cam.minScale)
    // In landscape the side panel can limit centring before the top edge does.
    var docked = scene.cam
    docked.resize(width: 844, height: 390)
    docked.setInsets(.init(top: 0, bottom: 0, left: 410), keepMiddle: false)
    let wide = try #require(sliderRange(corridor, docked))
    #expect(wide.hi > church.s)
    docked.centreAlong(corridor.track.pointAt(wide.lo))
    #expect(abs(docked.toScreen(castro).x - docked.openMiddle.x) < 1)
    #expect(abs(docked.toScreen(castro).y - docked.openMiddle.y) < 1)

    scene.zoom(by: 10, at: CGPoint(x: 195, y: 267))
    let close = scene.cam.scale
    let zoomed = try #require(sliderRange(corridor, scene.cam))
    scene.centreAlong(corridor.track.pointAt(zoomed.lo))
    #expect(scene.cam.scale == close)
    #expect(abs(scene.cam.toScreen(castro).y - scene.cam.openMiddle.y) < 1)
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
    // The place in view is the opening's station, and the map goes to it.
    #expect(m.origin?.id == "embarcadero")
    let scene = try #require(m.scene)
    #expect(abs(scene.cam.scale - MapScene.placeZoom) < 1e-9)
    scene.setInsets(top: 110, bottom: 300)
    let middle = scene.cam.toImage(scene.cam.openMiddle)
    let station = project(scene.manifest, try #require(m.place("embarcadero")))
    #expect(hypot(middle.x - station.x, middle.y - station.y) < 2)
  }

  @Test func toTheOpeningsOwnStationAloneIsNoTrip() async throws {
    // As the page's goTo: from Embarcadero to Embarcadero is nothing, and the app stays on the opening.
    let m = try await model(launch: ["to": "embarcadero"], defaults: freshDefaults())
    #expect(m.origin == nil && m.dest == nil)
    #expect(m.here?.id == "embarcadero")
    let scene = try #require(m.scene)
    #expect(scene.cam.scale < MapScene.placeZoom * 0.5, "still the opening frame")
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

  /// The sheet settles over several layout passes as the app opens: the map takes the last at its
  /// next frame, and the opening is where it would be had the sheet been there from the start.
  @Test func theMapTakesTheSettledSheetAtTheNextFrame() async throws {
    let settled = MapCover(insets: .init(top: 110, bottom: 422), docked: false)
    let scene = try #require(try await model(launch: [:], defaults: freshDefaults()).scene)
    scene.cover = MapCover(insets: .init(top: 0, bottom: 0), docked: false)
    scene.update(0)
    scene.cover = MapCover(insets: .init(top: 110, bottom: 0), docked: false)
    scene.cover = settled
    scene.update(1.0 / 60)
    let other = try #require(try await model(launch: [:], defaults: freshDefaults()).scene)
    other.setInsets(top: 110, bottom: 422)
    #expect(scene.cam.insets == settled.insets)
    #expect(scene.cam == other.cam)
    // A docked panel is passed on too.
    scene.cover = MapCover(insets: .init(top: 0, bottom: 0, left: 410), docked: true)
    scene.update(2.0 / 60)
    other.setInsets(top: 0, bottom: 0, left: 410, docked: true)
    #expect(scene.cam == other.cam)
  }

  /// With no trip, frame Embarcadero and the Ferry Building above Embarcadero's board.
  @Test func opensOnEmbarcaderoAndTheFerryBuilding() async throws {
    let m = try await model(launch: [:], defaults: freshDefaults())
    let scene = try #require(m.scene)
    scene.setInsets(top: 110, bottom: 300)
    #expect(m.origin == nil)
    #expect(m.here?.id == "embarcadero")
    let span = try #require(scene.opening.span)
    let cam = scene.cam
    // The frame fits above the sheet at half height, unless that is further out than the camera
    // goes (Market's width filling the screen).
    let fit = (844 / 2 - 110 - Opening.creditsHeight) * 0.94 / span
    #expect(abs(cam.scale - max(fit, cam.minScale)) < 1e-9)
    #expect(cam.scale < MapScene.placeZoom * 0.5)
    // The map's bottom edge can limit centring while the sheet is loading.
    // Once the departures arrive, refit the centre without changing the zoom.
    scene.setInsets(top: 110, bottom: 420)
    #expect(abs(scene.cam.scale - cam.scale) < 1e-9)
    #expect(abs(scene.cam.toScreen(scene.opening.centre).y - scene.cam.openMiddle.y + Opening.creditsHeight / 2) < 1)
    let station = project(scene.manifest, try #require(scene.opening.station))
    let ferry = project(scene.manifest, ferryBuilding)
    let height = scene.cam.height - scene.cam.insets.top - scene.cam.insets.bottom - Opening.creditsHeight
    let st = scene.cam.toScreen(station)
    let fb = scene.cam.toScreen(ferry)
    #expect((0.36...0.40).contains((st.y - scene.cam.insets.top) / height))
    #expect((0.82...0.95).contains((fb.y - scene.cam.insets.top) / height))
    #expect(abs(st.x - scene.cam.openMiddle.x) < 50 && abs(fb.x - scene.cam.openMiddle.x) < 50)
  }

  @Test func theBoardStaysOnEmbarcaderoUntilTheMapLeavesTheOpeningFrame() async throws {
    let m = try await model(launch: [:], defaults: freshDefaults())
    let scene = try #require(m.scene)
    scene.setInsets(top: 110, bottom: 300)
    // A small look around the Ferry Building: still Embarcadero's board.
    scene.pan(by: 20, -20)
    m.refresh()
    #expect(m.here?.id == "embarcadero")
    #expect(scene.inOpeningHoldNow)
    // Up Market, past the station: the place in view takes over.
    scene.pan(by: 0, 900)
    #expect(!scene.inOpeningHoldNow)
    m.refresh()
    #expect(m.here != nil && m.here?.id != "embarcadero")
  }

  @Test func zoomingInByHandToLookCloselyLetsTheBoardGo() async throws {
    let m = try await model(launch: [:], defaults: freshDefaults())
    let scene = try #require(m.scene)
    scene.setInsets(top: 110, bottom: 300)
    scene.zoom(by: 2, at: CGPoint(x: 195, y: 270))
    m.refresh()
    #expect(m.here?.id == "embarcadero", "still inside the frame and no closer than the usual zoom")
    scene.zoom(by: MapScene.placeZoom * 1.5 / scene.cam.scale, at: CGPoint(x: 195, y: 270))
    m.refresh()
    // With the wider framing Embarcadero may still be the nearest station.
    #expect(!m.openingHold)
    scene.pan(by: 0, 1800)
    m.refresh()
    #expect(m.here != nil && m.here?.id != "embarcadero")
  }

  @Test func goingToAPlaceLeavesTheOpeningAtTheUsualZoom() async throws {
    let m = try await model(launch: [:], defaults: freshDefaults())
    let scene = try #require(m.scene)
    scene.setInsets(top: 110, bottom: 300)
    #expect(scene.cam.scale < MapScene.placeZoom)
    let powell = try #require(m.place("powell"))
    m.setTrip(from: powell, to: nil)
    #expect(abs(scene.cam.scale - MapScene.placeZoom) < 1e-9)
    // The opening is not fitted again as the sheet changes.
    scene.setInsets(top: 110, bottom: 420)
    #expect(abs(scene.cam.scale - MapScene.placeZoom) < 1e-9)
    #expect(m.here?.id == "powell")
  }

  @Test func tappingAVehicleAtTheOpeningGoesToTheUsualZoomAndLetsTheBoardGoOnTheNextMove() async throws {
    let m = try await model(launch: [:], defaults: freshDefaults())
    let scene = try #require(m.scene)
    scene.setInsets(top: 110, bottom: 300)
    // The store has no snapshot until it polls; any vehicle id from the recording will do.
    let id = try #require(try Repo.fixture("recorded").snapshot.vehicles.first?.id)
    #expect(m.openingHold)
    m.tapVehicle(id)
    #expect(abs(scene.cam.scale - MapScene.placeZoom) < 1e-9)
    // Out of the opening: the next move by hand lets the board follow the map, inside the frame or not.
    #expect(!m.openingHold)
    m.closeCard()
    m.refresh()
    #expect(m.here?.id == "embarcadero", "the board stays until the map is moved")
    // Up Market, past the station, as far in image px as the hold test goes.
    scene.pan(by: 0, 900 * MapScene.placeZoom / 0.2425)
    m.refresh()
    #expect(m.here != nil && m.here?.id != "embarcadero")
  }

  @Test func dockedTheFrameFitsTheMapsHeightBelowTheTopInset() async throws {
    let m = try await model(launch: [:], defaults: freshDefaults())
    let scene = try #require(m.scene)
    let span = try #require(scene.opening.span)
    scene.setInsets(top: 110, bottom: 0)
    let phone = scene.cam.scale
    // The same insets, docked: the change of layout alone fits the frame again.
    scene.setInsets(top: 110, bottom: 0, docked: true)
    let docked = scene.cam.scale
    #expect(abs(docked - max(min(MapScene.placeZoom, (844 - 110) * 0.94 / span), scene.cam.minScale)) < 1e-9)
    #expect(docked > phone)
  }

  /// Below the image the scene's background would show through the glass sheet; at the opening,
  /// on the bay at the foot of the art, the image's last row carries on down instead.
  @Test func theOpeningHasArtUnderTheSheetToTheBottomOfTheScreen() async throws {
    let m = try await model(launch: [:], defaults: freshDefaults())
    let scene = try #require(m.scene)
    scene.setInsets(top: 110, bottom: 422)
    let cam = scene.cam
    #expect(cam.toScreen(Pt(x: 0, y: scene.manifest.height)).y < 844, "the image ends above the screen's foot")
    var skirts: [SKNode] = []
    scene.enumerateChildNodes(withName: "//skirt") { n, _ in skirts.append(n) }
    #expect(!skirts.isEmpty)
    let bottom = cam.toScreen(Pt(x: 0, y: scene.manifest.height + MapScene.skirtDepth)).y
    #expect(bottom > 844)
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
