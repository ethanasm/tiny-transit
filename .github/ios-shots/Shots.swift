import XCTest

/// Pictures of the same screens in the old and the new app. TEST_RUNNER_OUT is the folder, TEST_RUNNER_NEW is 1 for the new app.
final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let env = ProcessInfo.processInfo.environment
  var out: String { env["OUT"] ?? "/tmp/shots" }
  var new: Bool { env["NEW"] == "1" }

  override func setUp() { continueAfterFailure = true }

  func start(_ args: [String], night: Bool = false, wait: UInt32 = 9) {
    app.launchArguments = ["-baseURL", "http://localhost:8787", "-mapLighting", night ? "night" : "day"] + (args.contains("-fixture") ? [] : ["-fixture", ""]) + args
    app.launch()
    sleep(wait)
  }
  func shot(_ n: String) {
    sleep(2)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
    print("SHOTS \(n): " + app.buttons.allElementsBoundByIndex.prefix(40).map(\.label).joined(separator: " | "))
  }
  func has(_ words: String...) -> XCUIElement {
    app.buttons.matching(NSCompoundPredicate(andPredicateWithSubpredicates: words.map { NSPredicate(format: "label CONTAINS[c] %@", $0) })).firstMatch
  }
  @discardableResult func tap(_ e: XCUIElement, _ name: String, _ time: Double = 8) -> Bool {
    if e.waitForExistence(timeout: time) { e.tap(); return true }
    print("SHOTS missing \(name)"); shot("missing-\(name)"); return false
  }
  func search(_ words: String) {
    tap(has("Where to?"), "search")
    let to = app.textFields["field-to"].firstMatch
    if to.waitForExistence(timeout: 8) { to.tap(); to.typeText(words); sleep(3) } else { print("SHOTS missing field-to") }
  }

  func test1Home() {
    start(["-allSF", "1"]); shot("home")
    if new {
      tap(app.buttons["sheet-grabber"].firstMatch, "grabber"); shot("home-tall")
      tap(app.buttons["map-menu"].firstMatch, "map-menu"); shot("map-menu")
    } else {
      tap(app.buttons["settings"].exists ? app.buttons["settings"].firstMatch : has("Settings"), "settings"); shot("account")
    }
  }
  func test2Trip() {
    start(["-allSF", "1"])
    tap(has("Where to?"), "search"); shot("search")
    let to = app.textFields["field-to"].firstMatch
    if to.waitForExistence(timeout: 8) { to.tap(); to.typeText("150 Spear St"); sleep(3); to.typeText("\n") }
    sleep(4); shot("options")
    if new { tap(app.buttons["city-start"].firstMatch, "start") } else { tap(app.buttons["Details"].firstMatch, "details"); tap(app.buttons["Start"].firstMatch, "start-old") }
    shot("trip-walk")
    if new { tap(app.buttons["city-next"].firstMatch, "next") } else { tap(app.buttons["I’m at the station"].firstMatch, "next-old") }
    shot("trip-wait")
    if new { tap(app.buttons["city-next"].firstMatch, "next2") } else { tap(app.buttons["I’m on board"].firstMatch, "next2-old") }
    shot("trip-aboard")
  }
  func test3Station() {
    start(["-allSF", "1"])
    search("Church")
    tap(has("Departures from"), "departures"); sleep(3); shot("station")
    tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'min' AND NOT label CONTAINS 'Where'")).firstMatch, "row"); sleep(3); shot("vehicle")
  }
  func test4Account() {
    if new { start(["-allSF", "1"]); tap(app.buttons["account"].firstMatch, "account"); shot("account") }
    start(["-paywall", "account"]); shot("account-paid")
  }
  func test5Paywall() {
    start(["-paywall", new ? "welcome" : "map"]); shot("welcome")
    if new { tap(app.buttons["See the demo"].firstMatch, "demo"); shot("demo") }
    start(["-paywall", "plans"]); shot("plans")
    start(["-paywall", "failed"]); shot("failed")
  }
  func test6Night() {
    start(["-allSF", "1"], night: true); shot("home-night")
    if new { tap(app.buttons["map-menu"].firstMatch, "map-menu"); shot("map-menu-night"); start(["-allSF", "1"], night: true) }
    search("150 Spear St")
    let to = app.textFields["field-to"].firstMatch
    if to.exists { to.typeText("\n"); sleep(4); shot("options-night") }
  }
  func test7Market() {
    start(["-allSF", "0", "-fixture", "1"]); shot("market")
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'min' AND NOT label CONTAINS 'Where'")).firstMatch
    tap(row, "market-row"); shot("market-vehicle")
    start(["-fixture", "1", "-from", "powell", "-to", "embarcadero"]); shot("market-trip")
    let option = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'option-'")).firstMatch
    tap(option, "option"); shot("market-follow")
  }
  func test8Side() {
    XCUIDevice.shared.orientation = .landscapeLeft
    start(["-allSF", "1"]); shot("side-home")
    start(["-allSF", "0", "-fixture", "1"]); shot("side-market")
    start(["-paywall", new ? "welcome" : "map"]); shot("side-welcome")
    XCUIDevice.shared.orientation = .portrait
  }
}
