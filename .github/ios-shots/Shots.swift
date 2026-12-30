import XCTest

final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots"
  let after = ProcessInfo.processInfo.environment["AFTER"] == "1"

  func say(_ s: String) { print("SHOTS \(after ? "after" : "before"): \(s)") }
  func shot(_ n: String) {
    sleep(2)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
  }
  func server(_ mode: String, _ s: Int = 0) {
    let done = expectation(description: "set")
    URLSession.shared.dataTask(with: URL(string: "http://localhost:8787/set?mode=\(mode)&s=\(s)")!) { _, _, e in
      if let e { print("SHOTS set:", e) }
      done.fulfill()
    }.resume()
    wait(for: [done], timeout: 10)
  }
  func launch(_ extra: [String]) {
    app.terminate()
    app.launchArguments = ["-baseURL", "http://localhost:8787", "-mapLighting", "day"] + extra
    app.launch()
    sleep(12)
  }
  @discardableResult func tap(_ b: XCUIElement, _ what: String) -> Bool {
    guard b.waitForExistence(timeout: 15) else { say("missing \(what)"); shot("missing-\(what)"); return false }
    b.tap()
    return true
  }
  func allow() {
    for label in ["Allow", "Always Allow"] {
      let b = board.buttons[label].firstMatch
      if b.exists, b.isHittable { b.tap(); sleep(2) }
    }
  }
  /// The notification centre shows the activity as the Lock Screen does.
  func lockScreen(_ name: String) {
    let size = board.frame.size, zero = board.coordinate(withNormalizedOffset: .zero)
    zero.withOffset(CGVector(dx: size.width * 0.19, dy: 1)).press(forDuration: 0.08, thenDragTo: zero.withOffset(CGVector(dx: size.width * 0.19, dy: size.height * 0.88)))
    sleep(4)
    allow()
    shot(name)
    XCUIDevice.shared.press(.home)
    sleep(2)
  }
  func away() {
    XCUIDevice.shared.press(.home)
    sleep(2)
    app.activate()
    sleep(8)
  }
  var station: XCUIElement { app.descendants(matching: .any)["city-station-Castro"].firstMatch }
  func words(_ n: String) { say("\(n): " + app.staticTexts.allElementsBoundByIndex.prefix(40).map(\.label).joined(separator: " | ")) }

  func testMap() {
    continueAfterFailure = true
    server("ok")
    launch(["-allSF", "1"])
    shot("1-map")
    server("down")
    away()
    shot("2-map-back-without-signal")
    launch(["-allSF", "1"])
    tap(station, "station")
    sleep(3)
    shot("3-station-without-signal")
    words("station")
    server("bad")
    launch(["-allSF", "1"])
    shot("4-one-bad-vehicle")
    server("behind")
    launch(["-allSF", "1"])
    shot("5-muni-behind")
  }

  func testNight() {
    continueAfterFailure = true
    server("night")
    launch(["-allSF", "1"])
    guard tap(app.buttons["city-where"], "search"), tap(app.textFields["field-to"], "field-to") else { return }
    app.textFields["field-to"].typeText("West Portal")
    tap(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'place-' AND label BEGINSWITH 'West Portal'")).firstMatch, "result")
    sleep(12)
    shot("6-night")
    words("night")
  }

  func testRide() {
    continueAfterFailure = true
    server("ok", 20)
    launch(["-from", "powell", "-to", "embarcadero", "-allSF", "0"])
    guard tap(app.buttons["option-12135312_M31"].firstMatch, "option") else { return words("options") }
    guard tap(app.buttons["track"].firstMatch, "track") else { return words("ride") }
    sleep(2)
    allow()
    shot("7-tracking")
    lockScreen("8-lock-asks")
    lockScreen("8-lock-waiting")
    app.activate()
    sleep(3)
    // The train leaves at 117.
    server("ok", 135)
    sleep(20)
    let label = app.buttons["track"].firstMatch.exists ? app.buttons["track"].firstMatch.label : "none"
    say("button aboard: \(label)")
    shot("9-aboard")
    lockScreen("10-lock-aboard")
    app.activate()
    sleep(3)
    server("ok", 420)
    sleep(20)
    lockScreen("11-lock-arrived")
    say("running \(app.state == .runningForeground)")
  }
}
