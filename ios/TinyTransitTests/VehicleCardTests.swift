import Foundation
import Testing
@testable import TinyTransit

// Ports of web/src/ui/vehicle-card.test.ts and the hitVehicle cases in web/src/vehicles/layer.test.ts.
private let now = 1_797_128_400.0
private let f = LineInfo(agency: .muni, line: "F", name: "F Market & Wharves", mode: .streetcar, color: "#b49a36", textColor: "#000000", cars: 1)
private let yellow = LineInfo(agency: .bart, line: "Yellow", name: "Yellow Line", mode: .bart, color: "#ffd200", textColor: "#000000", cars: 5)

private func info(
  vehicleId: String = "muni:1061", agency: Agency = .muni, line: String = "F", headsign: String = "Fisherman's Wharf", label: String = "1061",
  cars: Int = 1, source: VehicleSource = .gps, fixTime: Double = now - 14, tripId: String? = "t1",
  nextStops: [NextStop]? = nil, moreStops: Int = 0, lastOnMap: String? = "Embarcadero"
) -> VehicleInfo {
  VehicleInfo(
    vehicleId: vehicleId, agency: agency, line: line, headsign: headsign, direction: .inbound, label: label, cars: cars, source: source,
    fixTime: fixTime, tripId: tripId,
    nextStops: nextStops ?? [
      NextStop(placeId: "market-4th", placeName: "Market & 4th", stopId: "muni:a", at: now + 30),
      NextStop(placeId: "montgomery", placeName: "Montgomery", stopId: "muni:b", at: now + 300),
    ],
    moreStops: moreStops, lastOnMap: lastOnMap)
}

private func model(
  _ i: VehicleInfo = info(), line: LineInfo? = f, fresh: Freshness = .live, reporting: Bool = true, options: [TripOption] = []
) -> VehicleCardModel {
  cardModel(
    info: i, line: line, fresh: fresh, reporting: reporting, whereText: "On the street, between Powell and Montgomery", now: now,
    options: options, rideable: { $0 != "market-4th" }, following: true)
}

@Suite("Vehicle card")
struct VehicleCardTests {
  @Test func namesTheLineDestinationDirectionAndNumber() {
    let m = model()
    #expect(m.title == "F Market & Wharves")
    #expect(m.subtitle == "To Fisherman's Wharf · inbound · streetcar 1061")
    #expect(m.badge == "F")
    #expect(m.statusText == "Live · position 15 s ago")
  }

  @Test func listsStopsAndWhichCanBeRidden() {
    let m = model()
    #expect(m.stops.map(\.name) == ["Market & 4th", "Montgomery"])
    #expect(m.stops.map(\.minutes) == ["now", "5 min"])
    #expect(m.stops.map(\.rideable) == [false, true])
    #expect(m.footer == "Leaves the map after Embarcadero")
  }

  @Test func explainsAnEstimatedBartTrain() {
    let m = model(
      info(vehicleId: "bart:1968323", agency: .bart, line: "Yellow", headsign: "Antioch", label: "", cars: 5, source: .estimated, fixTime: now - 20),
      line: yellow, fresh: .estimated)
    #expect(m.title == "Yellow Line")
    #expect(m.badge == "Y")
    #expect(m.subtitle == "To Antioch · inbound · 5 cars")
    #expect(m.statusText == "Estimated · updated 20 s ago")
    #expect(m.statusNote.contains("dashed outline marks an estimated position"))
    #expect(m.stops.allSatisfy { $0.clock.hasPrefix("~") })
  }

  @Test func fadedAndGone() {
    #expect(model(info(fixTime: now - 250), fresh: .faded).statusText == "Last seen 4 min ago")
    let gone = model(reporting: false)
    #expect(gone.status == .gone && gone.statusText == "No longer reporting")
    #expect(gone.stops.isEmpty && !gone.following && gone.whereText.isEmpty)
  }

  @Test func saysWhyThereAreNoStops() {
    #expect(model(info(tripId: nil, nextStops: [], lastOnMap: nil)).noStops == "No stop predictions for this one right now.")
    #expect(model(info(nextStops: [])).noStops.contains("on its way out"))
    #expect(model(info(moreStops: 3)).footer == "3 more stops on the map, to Embarcadero")
  }

  @Test func showsYourRideButNeverForAnAssignedOption() {
    let o = TripOption(
      tripId: "t1", agency: .muni, line: "F", headsign: "Fisherman's Wharf", vehicleId: "muni:1061", vehicleLabel: "1061",
      boardStopId: "muni:a", boardStopName: "Market & 4th", boardAt: now + 150, alightStopId: "muni:b", arriveAt: now + 600, status: .live)
    let yours = model(options: [o]).yours
    #expect(yours?.tripId == "t1")
    #expect(yours?.text.hasPrefix("Board at Market & 4th in 2 min, arrive ") == true)
    var assigned = o
    assigned.status = .assigned
    #expect(model(options: [assigned]).yours == nil)
  }

  @Test func ageAndClock() {
    #expect(ageText(0) == "5 s ago")
    #expect(ageText(14) == "15 s ago")
    #expect(ageText(59) == "55 s ago")
    #expect(ageText(61) == "1 min ago")
    #expect(clockTime(1_797_097_260) == "9:41")  // 17:41 UTC
  }
}

@Suite("Tapping a train")
struct TapTests {
  // A train heading straight up the screen, lead car at (700, 900) image px, camera scale 0.5.
  private let scale = 0.5
  private func toScreen(_ p: Pt) -> Pt { Pt(x: p.x * scale, y: p.y * scale) }
  private func train(cars: Int) -> (TrainLayout, Pt) {
    let p = Placement(x: 700, y: 900, screenAngle: 0, view: .tail, level: .bart, lane: 0)
    return (trainLayout(p, mode: .bart, cars: cars, pxPerMetre: 7.3), p.point)
  }

  @Test func hitsTheLastCarOfAFiveCarTrain() throws {
    let (t, lead) = train(cars: 5)
    let s = toScreen(lead)
    let tail = Pt(x: s.x, y: s.y + 110)  // trailing cars run down the screen behind a train heading up
    #expect(hypot(tail.x - s.x, tail.y - s.y) > 36)  // the old point test missed here
    #expect(tapDistance(t, lead: lead, scale: scale, toScreen: toScreen, tap: tail) != nil)
  }

  @Test func missesBesideTheTrain() {
    let (t, lead) = train(cars: 5)
    let s = toScreen(lead)
    #expect(tapDistance(t, lead: lead, scale: scale, toScreen: toScreen, tap: Pt(x: s.x + 60, y: s.y + 60)) == nil)
  }

  @Test func givesAOneCarTrainAFingertip() {
    let (t, lead) = train(cars: 1)
    let s = toScreen(lead)
    #expect(tapDistance(t, lead: lead, scale: scale, toScreen: toScreen, tap: Pt(x: s.x + 18, y: s.y)) != nil)
  }
}

@Test func aVehicleOutsideTheCorridorSaysHowFarAwayItIs() throws {
  let staticData = try Repo.recordedStatic
  let geo = MapGeometry(manifest: try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json"), staticData: staticData)
  let castro = try #require(staticData.places.first { $0.id == "castro" })
  let stop = try #require(castro.stops.first { $0.level == .metro })
  let westPortal = Vehicle(
    id: "muni:1", agency: .muni, line: "M", headsign: "", label: "1", direction: .inbound, bearing: nil, cars: 2, source: .gps,
    fixTime: now, tripId: "t", lat: 37.7411, lon: -122.4657)
  #expect(beyondCorridor(westPortal, staticData))
  let text = describeVehicle(westPortal, next: NextStop(placeId: castro.id, placeName: "Castro", stopId: stop.id, at: now), geometry: geo)
  #expect(text.wholeMatch(of: #/Off the top of the map, 3\.\d km from Castro/#) != nil, "\(text)")
  #expect(shortWhere(text, stopsAway: nil).wholeMatch(of: #/3\.\d km away/#) != nil)
  let outside = cardModel(
    info: info(), line: f, fresh: .live, reporting: true, whereText: text, now: now, options: [], rideable: { _ in true }, following: false, beyond: true)
  #expect(outside.stopsTitle == "Stops on the map" && model().stopsTitle == "Next stops")
}
