import XCTest

final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots"

  func shot(_ n: String) {
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
    print("SHOTS \(out) \(n): " + app.staticTexts.allElementsBoundByIndex.prefix(12).map(\.label).joined(separator: " | "))
  }
  func drag(_ dx: Double, _ dy: Double) {
    let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.42))
    from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: dx, dy: dy)), withVelocity: .slow, thenHoldForDuration: 0.1)
  }

  func testLook() {
    continueAfterFailure = true
    app.launchArguments = ["-baseURL", "http://localhost:8787", "-mapLighting", "night", "-allSF", "1"]
    app.launch()
    sleep(20)
    shot("1-start")
    for _ in 0..<3 { drag(-10, -120) }
    sleep(4)
    shot("2-moved")
    let back = app.buttons["Back to my location"].firstMatch
    guard back.waitForExistence(timeout: 5) else { print("SHOTS no way back"); return }
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'arrives in'")).firstMatch
    if row.exists {
      row.tap()
      sleep(4)
      shot("3-board")
      let close = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Close'")).firstMatch
      if close.exists { close.tap() } else { print("SHOTS close? " + app.buttons.allElementsBoundByIndex.map(\.label).joined(separator: " | ")) }
      sleep(4)
      shot("4-closed")
    }
    app.buttons["Zoom in"].firstMatch.tap()
    sleep(3)
    shot("5-zoomed")
    if back.exists { back.tap() }
    sleep(4)
    shot("6-back")
  }
}
