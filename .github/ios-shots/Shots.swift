import XCTest

final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots"

  func shot(_ n: String) {
    sleep(2)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
    print("SHOTS \(out) \(n)")
  }
  func start() {
    continueAfterFailure = true
    app.launchArguments = ["-baseURL", "http://localhost:8787", "-mapLighting", "day", "-allSF", "1"]
    app.launch()
    sleep(15)
  }
  func testNearby() {
    start()
    shot("nearby-1")
    app.swipeUp(velocity: .slow)
    shot("nearby-2")
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Antioch' AND label CONTAINS ' min'")).firstMatch
    guard row.waitForExistence(timeout: 10) else { return print("SHOTS no Antioch row") }
    row.tap()
    sleep(4)
    shot("board-1")
  }
  func testCredits() {
    start()
    let credits = app.buttons["Data and map credits"].firstMatch
    guard credits.waitForExistence(timeout: 10) else { return shot("credits-missing") }
    credits.tap()
    sleep(3)
    for _ in 0..<5 { app.swipeUp(velocity: .fast) }
    shot("credits")
  }
}
