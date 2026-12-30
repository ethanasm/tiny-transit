import XCTest

final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots"

  func shot(_ n: String) {
    sleep(2)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
    print("SHOTS \(out) \(n): " + app.buttons.allElementsBoundByIndex.map(\.label).filter { $0.contains("Caltrain") }.prefix(6).joined(separator: " | "))
    print("SHOTS text: " + app.staticTexts.allElementsBoundByIndex.prefix(40).map(\.label).joined(separator: " | "))
  }
  func launch() {
    app.terminate()
    app.launchArguments = ["-baseURL", "http://localhost:8787", "-mapLighting", "day", "-allSF", "1"]
    app.launch()
    sleep(14)
  }

  func testBoards() {
    continueAfterFailure = true
    launch()
    shot("1-open")
    app.buttons["Zoom in"].firstMatch.tap()
    sleep(5)
    shot("2-zoom-in")
    launch()
    for _ in 0..<3 { app.buttons["Zoom out"].firstMatch.tap(); sleep(1) }
    sleep(4)
    shot("3-widest")
  }
}
