import XCTest

/// Pictures of the same screens in the old and the new app. TEST_RUNNER_OUT is the folder, TEST_RUNNER_NEW is 1 for the new app.
final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let env = ProcessInfo.processInfo.environment
  var out: String { env["OUT"] ?? "/tmp/shots" }
  var new: Bool { true }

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

  func test1Bart() {
    start(["-allSF", "1"])
    tap(has("Where to?"), "search")
    let to = app.textFields["field-to"].firstMatch
    if to.waitForExistence(timeout: 8) { to.tap(); to.typeText("150 Spear St"); sleep(3); to.typeText("\n") }
    sleep(4); shot("bart-options")
    tap(app.buttons["city-start"].firstMatch, "start"); shot("bart-walk")
    tap(app.buttons["city-next"].firstMatch, "next"); shot("bart-wait")
    tap(app.buttons["city-next"].firstMatch, "next2"); shot("bart-aboard")
  }
}
