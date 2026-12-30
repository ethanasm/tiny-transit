import XCTest

final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots"

  func shot(_ n: String) {
    sleep(3)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
    print("SHOTS \(out) \(n): " + app.staticTexts.allElementsBoundByIndex.prefix(60).map(\.label).joined(separator: " | "))
  }
  func press(_ name: String) {
    let b = app.buttons[name].firstMatch
    if b.waitForExistence(timeout: 15) { b.tap() } else { print("SHOTS missing \(name)"); shot("missing-\(name)") }
  }

  func testTrip() {
    continueAfterFailure = true
    app.launchArguments = ["-baseURL", "http://localhost:8787", "-mapLighting", "day", "-allSF", "1"]
    app.launch()
    sleep(14)
    let ask = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Where to?'")).firstMatch
    if ask.waitForExistence(timeout: 20) { ask.tap() } else { print("SHOTS missing search") }
    let to = app.textFields["field-to"].firstMatch
    if to.waitForExistence(timeout: 15) { to.tap(); to.typeText("150 Spear St"); sleep(3); to.typeText("\n") }
    sleep(5)
    shot("1-options")
    let options = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Arrive'"))
    print("SHOTS \(out) options: \(options.count)")
    let sheet = app.scrollViews.firstMatch
    if sheet.exists { sheet.swipeUp(); shot("1b-options-scrolled") }
    let m = app.buttons.matching(NSPredicate(format: "label CONTAINS 'M Ocean View' AND label CONTAINS 'Arrive'")).firstMatch
    if m.exists, m.isHittable { m.tap() }
    press("Details")
    shot("2-preview")
    press("Start")
    shot("3-walk")
    let track = app.buttons["city-track"].firstMatch
    if track.exists { track.tap(); sleep(3) }
    let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"].firstMatch
    if allow.exists { allow.tap() }
    shot("4-walk-tracked")
    press("I’m at the station")
    shot("5-wait")
    press("I’m on board")
    shot("6-aboard")
  }
}
