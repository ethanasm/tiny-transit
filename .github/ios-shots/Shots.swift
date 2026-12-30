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
  /// Puts the timetable at `s` seconds. The first M calls at Church at 560.
  func at(_ s: Int) {
    let done = expectation(description: "at")
    URLSession.shared.dataTask(with: URL(string: "http://localhost:8787/at?s=\(s)")!) { _, _, e in
      if let e { print("SHOTS at:", e) }
      done.fulfill()
    }.resume()
    wait(for: [done], timeout: 10)
  }
  func button(_ label: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch }
  @discardableResult func tap(_ b: XCUIElement, _ what: String) -> Bool {
    guard b.waitForExistence(timeout: 15) else { say("missing \(what)"); shot("missing-\(what.prefix(8))"); return false }
    b.tap()
    return true
  }
  func stage(_ n: String) {
    let e = app.descendants(matching: .any)["city-stage"].firstMatch
    if after { say("\(n): \(e.exists ? e.label : "no stage")") }
  }
  func allow() {
    for label in ["Allow", "Always Allow"] {
      let b = board.buttons[label].firstMatch
      if b.exists, b.isHittable { b.tap(); sleep(2) }
    }
  }
  /// The notification centre shows the activity as the Lock Screen does.
  func lockScreen(_ names: String, pause: UInt32 = 0) {
    let size = board.frame.size
    let zero = board.coordinate(withNormalizedOffset: .zero)
    zero.withOffset(CGVector(dx: size.width * 0.19, dy: 1)).press(forDuration: 0.08, thenDragTo: zero.withOffset(CGVector(dx: size.width * 0.19, dy: size.height * 0.88)))
    sleep(4)
    allow()
    shot(names)
    if pause > 0 { sleep(pause); shot(names + "-later") }
    XCUIDevice.shared.press(.home)
    sleep(2)
  }
  func island(_ name: String) {
    app.activate()
    sleep(4)
    XCUIDevice.shared.press(.home)
    sleep(6)
    shot(name + "-compact")
    let zero = board.coordinate(withNormalizedOffset: .zero)
    zero.withOffset(CGVector(dx: board.frame.width * 0.5, dy: 34)).press(forDuration: 1.3)
    sleep(3)
    shot(name + "-expanded")
    XCUIDevice.shared.press(.home)
    sleep(2)
  }

  func testTrip() {
    continueAfterFailure = true
    at(0)
    app.launchArguments = ["-allSF", "1", "-baseURL", "http://localhost:8787", "-mapLighting", "day"]
    app.launch()
    guard tap(app.buttons["city-where"], "search"), tap(app.textFields["field-to"], "field") else { return }
    app.textFields["field-to"].typeText("Ferry Building")
    guard tap(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'place-' AND label == 'Ferry Building'")).firstMatch, "result") else { return }
    let details = after ? "Details" : "Preview trip →"
    guard button(details).waitForExistence(timeout: 30) else { shot("missing-options"); return }
    at(0)
    sleep(17)
    shot("1-options")
    tap(button(details), "details")
    shot("2-details")
    tap(button("Track on Lock Screen"), "track")
    sleep(2)
    allow()
    stage("started")
    shot("3-started")
    // The first look at the Lock Screen asks to allow Live Activities.
    lockScreen("5-lock-asks")
    lockScreen("5-lock")
    island("4-island")

    app.activate()
    sleep(3)
    tap(button(after ? "I’m at the station" : "Next step"), "at the station")
    at(480)
    sleep(18)
    stage("waiting")
    shot("6-platform")
    if after {
      // Leave the app 25 s before the train goes, and see the Lock Screen move on without it.
      at(530)
      sleep(17)
      XCUIDevice.shared.press(.home)
      sleep(1)
      lockScreen("7-lock-train", pause: 150)
      app.activate()
      sleep(20)
      stage("train gone")
    }
    at(700)
    sleep(18)
    stage("aboard")
    shot("8-aboard")
    at(1340)
    sleep(18)
    stage("nearly there")
    shot("9-get-off")
    if after {
      XCUIDevice.shared.press(.home)
      sleep(1)
      lockScreen("10-lock-aboard")
      app.activate()
      tap(button("I got off"), "got off")
      stage("last walk")
      shot("11-last-walk")
    }
    say("running \(app.state == .runningForeground)")
  }
}
