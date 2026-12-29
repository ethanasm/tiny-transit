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
    let powell = app.buttons.matching(NSPredicate(format: "label == 'Powell' OR label BEGINSWITH 'Powell,' OR label BEGINSWITH 'Powell station'")).firstMatch
    if !powell.exists { print("SHOTS labels", app.buttons.matching(NSPredicate(format: "label CONTAINS 'Powell'")).allElementsBoundByIndex.map(\.label)) }
    if tap(powell, "Powell") {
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

  /// The opening view, a few times over, as launch timing varies.
  func testOpening() {
    for i in 1...5 { launch(8787, city: false); shot("market-open-\(i)") }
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
