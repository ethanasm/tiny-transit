import XCTest

final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots"

  override func setUp() { continueAfterFailure = true }

  func launch(_ port: Int, city: Bool) {
    app.terminate()
    app.launchArguments = ["-baseURL", "http://localhost:\(port)", "-allSF", city ? "1" : "0"]
    app.launch()
    sleep(9)
  }
  func shot(_ name: String) {
    sleep(2)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(name).png"))
  }
  func any(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }
  @discardableResult func tap(_ e: XCUIElement, _ what: String) -> Bool {
    guard e.waitForExistence(timeout: 6) else { print("SHOTS missing \(what)"); return false }
    e.tap(); sleep(2); return true
  }
  func labelled(_ text: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
  }

  func testCity() {
    launch(8787, city: true)
    shot("city-overview")
    app.buttons["Fit San Francisco"].firstMatch.tap(); shot("city-fit")
    launch(8787, city: true)
    if tap(labelled("Powell"), "Powell") {
      shot("city-board")
      let row = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] ' minute' OR label CONTAINS[c] ', now'")).firstMatch
      if tap(row, "board row") {
        shot("city-card-from-board")
        if tap(any("vehicle-card-close"), "card close") { shot("city-board-after-close") }
      }
    }
    launch(8787, city: true)
    if tap(any("city-where"), "city-where") {
      shot("city-search")
      for id in ["city-to", "field-to"] where any(id).exists { any(id).tap(); any(id).typeText("Powell"); break }
      sleep(2); shot("city-search-typed")
    }
  }

  func card(_ port: Int, _ dx: Double, _ dy: Double, _ name: String) {
    launch(port, city: true)
    for _ in 0..<4 { app.buttons["Zoom in"].firstMatch.tap(); usleep(400_000) }
    let size = app.frame.size, scale = (size.height - 98) / 1032 * pow(1.65, 4)
    let x = size.width / 2 + dx * scale, y = (size.height - 98) / 2 + dy * scale
    for (ox, oy) in [(0, 0), (0, -16), (0, 16), (16, 0), (-16, 0), (16, -16), (-16, 16), (16, 16), (-16, -16), (0, 32), (0, -32), (32, 0), (-32, 0)] {
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x + Double(ox), dy: y + Double(oy))).tap()
      sleep(1)
      if any("vehicle-card").exists { break }
      if any("city-sheet").exists { labelled("Close stop").tap(); sleep(1) }
    }
    shot(name)
    if any("vehicle-card").exists {
      if any("city-line-stops").exists { any("city-line-stops").tap(); shot(name + "-stops") }
      else if any("city-line-details").exists { any("city-line-details").tap(); shot(name + "-stops") }
    } else { print("SHOTS no card \(name)") }
  }
  func testBusCard() { card(8788, -1, -0.7, "city-card-bus") }
  func testTrainCard() {
    card(8789, -11.6, -15.8, "city-card-train")
    let ride = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'ride-'")).element(boundBy: 1)
    if ride.exists {
      ride.tap(); sleep(3); shot("city-ride-there")
      XCUIDevice.shared.press(.home); sleep(3); app.activate(); sleep(1); shot("city-ride-return")
    }
  }

  func testMarket() {
    launch(8787, city: false)
    shot("market-board")
    if app.buttons["Inbound"].firstMatch.waitForExistence(timeout: 3) { app.buttons["Inbound"].firstMatch.tap(); shot("market-inbound") }
    launch(8787, city: false)
    if tap(any("where"), "where") {
      shot("market-search")
      if any("field-to").exists { any("field-to").tap(); any("field-to").typeText("Dolores") }
      sleep(2); shot("market-search-typed")
      let far = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'place-'")).firstMatch
      if far.exists { far.tap(); sleep(4); shot("market-to-city") }
    }
  }
}
