import CoreLocation
import XCTest

/// The last checks before 1.0.0. Pictures of the same screens in the old and the new app. TEST_RUNNER_OUT is the folder, TEST_RUNNER_NEW is 1 for the new app.
final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let env = ProcessInfo.processInfo.environment
  var out: String { env["OUT"] ?? "/tmp/shots" }
  var new: Bool { env["NEW"] == "1" }

  override func setUp() { continueAfterFailure = true }

  var size = ""
  func start(_ args: [String], night: Bool = false, wait: UInt32 = 9) {
    app.launchArguments = (size.isEmpty ? [] : ["-UIPreferredContentSizeCategoryName", size]) + ["-baseURL", "http://localhost:8787", "-mapLighting", night ? "night" : "day"] + (args.contains("-fixture") ? [] : ["-fixture", ""]) + args
    app.launch()
    sleep(wait)
  }
  func shot(_ n: String) {
    sleep(2)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
    print("SHOTS \(n): " + app.buttons.allElementsBoundByIndex.prefix(40).map(\.label).joined(separator: " | "))
  }
  func has(_ words: String...) -> XCUIElement {
    app.buttons.matching(NSCompoundPredicate(andPredicateWithSubpredicates: words.map { NSPredicate(format: "label CONTAINS[c] %@", $0) })).firstMatch
  }
  @discardableResult func tap(_ e: XCUIElement, _ name: String, _ time: Double = 8) -> Bool {
    if e.waitForExistence(timeout: time) { e.tap(); return true }
    print("SHOTS missing \(name)"); shot("missing-\(name)"); return false
  }
  func search(_ words: String) {
    tap(has("Where to?"), "search")
    let to = app.textFields["field-to"].firstMatch
    if to.waitForExistence(timeout: 8) { to.tap(); to.typeText(words); sleep(3) } else { print("SHOTS missing field-to") }
  }

  func at(_ lat: Double, _ lon: Double) { XCUIDevice.shared.location = XCUILocation(location: CLLocation(latitude: lat, longitude: lon)) }
  /// Zooms in about the middle of the map above the sheet.
  func zoom(_ by: CGFloat) { app.pinch(withScale: by, velocity: 1.5); sleep(2) }

  func testC1Map() {
    at(37.7847, -122.4078)
    start(["-allSF", "1"]); shot("map-1")
    zoom(1.7); shot("map-2"); zoom(1.7); shot("map-3"); zoom(2); shot("map-4"); zoom(2); shot("map-5")
  }
  func testC2Night() {
    at(37.7847, -122.4078)
    start(["-allSF", "1"], night: true); shot("night-1"); zoom(2.4); shot("night-2")
  }
  func testC3Lists() {
    at(37.7847, -122.4078)
    start(["-allSF", "1"])
    tap(app.buttons["map-menu"].firstMatch, "map-menu"); shot("menu")
    start(["-allSF", "1"]); search("Powell")
    tap(has("Departures from"), "departures"); sleep(3); shot("station")
    tap(app.buttons["sheet-grabber"].firstMatch, "grabber"); shot("station-tall")
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'min' AND (label CONTAINS 'F ' OR label CONTAINS 'Wharf')")).firstMatch
    if tap(row, "f-row") { sleep(3); shot("streetcar") }
    start(["-allSF", "1"]); search("Fisherman's Wharf"); app.typeText("\n"); sleep(5); shot("options")
    if tap(app.buttons["city-start"].firstMatch, "start") {
      if tap(app.buttons["city-next"].firstMatch, "next") { shot("trip") }
      for _ in 0..<4 where !app.buttons["city-track"].firstMatch.isHittable { app.swipeUp() }
      tap(app.buttons["city-track"].firstMatch, "track")
      XCUIDevice.shared.press(.home); sleep(3); shot("island")
      let lock = NSSelectorFromString("pressLockButton")
      if XCUIDevice.shared.responds(to: lock) { XCUIDevice.shared.perform(lock); sleep(3); XCUIDevice.shared.press(.home); sleep(3) }
      shot("lock")
    }
  }
  func testC4Market() { start(["-allSF", "0", "-fixture", "1"]); shot("market") }
}
