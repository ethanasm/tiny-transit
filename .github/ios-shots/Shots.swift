import XCTest

/// The last checks before 1.0.0. Pictures of the same screens in the old and the new app. TEST_RUNNER_OUT is the folder, TEST_RUNNER_NEW is 1 for the new app.
final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let env = ProcessInfo.processInfo.environment
  var out: String { env["OUT"] ?? "/tmp/shots" }
  var new: Bool { true }

  override func setUp() { continueAfterFailure = true }

  var size = ""
  func start(_ args: [String], night: Bool = false, wait: UInt32 = 9) {
    app.launchArguments = (size.isEmpty ? [] : ["-UIPreferredContentSizeCategoryName", size]) + ["-baseURL", "http://localhost:8787", "-mapLighting", night ? "night" : "day"] + (args.contains("-fixture") ? [] : ["-fixture", ""]) + args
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

  func server(_ word: String) {
    let done = expectation(description: word)
    URLSession.shared.dataTask(with: URL(string: "http://localhost:8787/\(word)")!) { _, _, _ in done.fulfill() }.resume()
    wait(for: [done], timeout: 10)
  }
  /// What VoiceOver can reach, in the tree's order, and Apple's own accessibility audit.
  func audit(_ n: String) {
    var lines: [String] = []
    func walk(_ e: XCUIElementSnapshot, _ depth: Int) {
      if !e.label.isEmpty || !e.identifier.isEmpty || e.value != nil {
        let f = e.frame
        lines.append(String(repeating: " ", count: depth) + "[\(e.elementType.rawValue)] \(e.label) | \(e.value.map { "\($0)" } ?? "") | \(e.identifier) | \(Int(f.minX)),\(Int(f.minY)) \(Int(f.width))x\(Int(f.height))")
      }
      e.children.forEach { walk($0, depth + 1) }
    }
    if let root = try? app.snapshot() { walk(root, 0) }
    lines.append("--- audit")
    do {
      try app.performAccessibilityAudit { issue in
        lines.append("\(issue.auditType.rawValue) \(issue.compactDescription) :: \(issue.element?.label ?? "-") \(issue.element.map { "\($0.frame)" } ?? "")")
        return true
      }
    } catch { lines.append("audit failed: \(error)") }
    try? lines.joined(separator: "\n").write(toFile: "\(out)/\(n).txt", atomically: true, encoding: .utf8)
  }
  func more(_ n: String) { app.swipeUp(); shot(n + "-2"); app.swipeUp(); shot(n + "-3") }
  func options(_ words: String = "150 Spear St") {
    search(words)
    let to = app.textFields["field-to"].firstMatch
    if to.exists { to.typeText("\n") }
    sleep(5)
  }

  func large(_ tag: String) {
    start(["-allSF", "1"]); shot("\(tag)-home"); more("\(tag)-home")
    start(["-allSF", "1"]); tap(app.buttons["map-menu"].firstMatch, "map-menu"); shot("\(tag)-menu"); more("\(tag)-menu")
    start(["-allSF", "1"]); tap(app.buttons["account"].firstMatch, "account"); shot("\(tag)-account"); more("\(tag)-account")
    start(["-allSF", "1"]); search("Church"); shot("\(tag)-search")
    tap(has("Departures from"), "departures"); sleep(3); shot("\(tag)-station"); more("\(tag)-station")
    start(["-allSF", "1"]); options(); shot("\(tag)-options"); more("\(tag)-options")
    app.swipeDown(); app.swipeDown()
    tap(app.buttons["city-start"].firstMatch, "start"); shot("\(tag)-walk"); more("\(tag)-walk")
    tap(app.buttons["city-next"].firstMatch, "next"); shot("\(tag)-wait")
    tap(app.buttons["city-next"].firstMatch, "next2"); shot("\(tag)-aboard")
    for page in ["welcome", "plans", "account", "failed"] { start(["-paywall", page]); shot("\(tag)-pay-\(page)"); app.swipeUp(); shot("\(tag)-pay-\(page)-2") }
    start(["-allSF", "0", "-fixture", "1"]); shot("\(tag)-market")
    start(["-fixture", "1", "-from", "powell", "-to", "embarcadero"]); shot("\(tag)-market-trip")
  }
  let ax = "UICTContentSizeCategoryAccessibilityXXXL"
  func testL1Search() {
    size = ax; start(["-allSF", "1"]); shot("big-home"); search("Church"); shot("big-search")
    app.swipeUp(); shot("big-search-2")
    start(["-allSF", "1"]); tap(app.buttons["map-menu"].firstMatch, "map-menu"); app.swipeUp(); shot("big-menu")
  }
  func testL2Trip() {
    size = ax; start(["-allSF", "1"]); options(); shot("big-options"); more("big-options")
    app.swipeDown(); app.swipeDown(); app.swipeDown()
    tap(app.buttons["city-start"].firstMatch, "start"); shot("big-walk"); more("big-walk")
    tap(app.buttons["city-next"].firstMatch, "next"); shot("big-wait"); app.swipeUp(); shot("big-wait-2")
    tap(app.buttons["city-next"].firstMatch, "next2"); shot("big-aboard"); app.swipeUp(); shot("big-aboard-2")
  }
  func testL3Pay() {
    size = ax
    for page in ["welcome", "plans", "account", "failed"] { start(["-paywall", page]); shot("big-pay-\(page)"); app.swipeUp(); shot("big-pay-\(page)-2") }
  }
  func testL4Market() {
    size = ax; start(["-allSF", "0", "-fixture", "1"]); shot("big-market")
    start(["-fixture", "1", "-from", "powell", "-to", "embarcadero"]); shot("big-market-trip"); more("big-market-trip")
  }
  func testL5Normal() {
    start(["-allSF", "1"]); shot("std-home"); search("Church"); shot("std-search")
    start(["-allSF", "1"]); options(); tap(app.buttons["city-start"].firstMatch, "start"); app.swipeUp(); shot("std-walk")
    start(["-paywall", "plans"]); shot("std-plans")
    start(["-fixture", "1", "-from", "powell", "-to", "embarcadero"]); shot("std-market-trip")
  }
}
