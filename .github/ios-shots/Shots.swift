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
    shot("1-map")
    for (n, name) in [("2-22nd-street", "22nd Street"), ("3-4th-and-king", "4th & King")] {
      launch()
      let station = app.descendants(matching: .any)["city-station-\(name)"].firstMatch
      guard station.waitForExistence(timeout: 15) else { print("SHOTS missing \(name)"); shot("missing"); continue }
      station.tap()
      sleep(4)
      shot(n)
      let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Caltrain' AND label CONTAINS 'leaves'")).firstMatch
      guard name == "22nd Street", row.exists else { continue }
      row.tap()
      sleep(5)
      shot("4-card")
    }
  }
}
