import XCTest

final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots"

  func shot(_ n: String) {
    sleep(2)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
    print("SHOTS \(out) \(n): " + app.buttons.allElementsBoundByIndex.prefix(40).map { "\($0.identifier)/\($0.label)" }.joined(separator: " | "))
  }
  func open(_ id: String) -> Bool {
    let b = app.buttons[id].firstMatch
    for _ in 0..<5 {
      if b.exists, b.isHittable { b.tap(); sleep(2); return true }
      app.swipeUp(velocity: .slow)
    }
    print("SHOTS no \(id)")
    return false
  }
  func step(_ name: String) {
    shot(name + "-1-card")
    for side in ["line-behind", "line-ahead"] where open(side) {
      app.swipeUp(velocity: .slow)
      shot(name + "-2-" + side)
      let near = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Near '")).allElementsBoundByIndex.filter(\.isHittable)
      guard let last = near.last else { print("SHOTS nothing listed"); continue }
      last.tap()
      sleep(5)
      shot(name + "-3-stepped")
      return
    }
  }
  func testMarket() {
    continueAfterFailure = true
    app.launchArguments = ["-fixture", "1", "-mapLighting", "day", "-from", "powell"]
    app.launch()
    sleep(12)
    shot("market-0")
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Muni N,' AND label CONTAINS ', live'")).firstMatch
    if row.exists { row.tap(); sleep(4); step("market") } else { print("SHOTS no N row") }
  }
  func testCity() {
    continueAfterFailure = true
    app.launchArguments = ["-baseURL", "http://localhost:8787", "-mapLighting", "day", "-allSF", "1"]
    app.launch()
    sleep(14)
    let station = app.descendants(matching: .any)["city-station-Powell"].firstMatch
    guard station.waitForExistence(timeout: 15) else { shot("city-missing"); return }
    station.tap()
    sleep(4)
    shot("city-0")
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Embarcadero' AND label CONTAINS ' min'")).firstMatch
    if row.exists { row.tap(); sleep(5); step("city") } else { print("SHOTS no row") }
  }
}
