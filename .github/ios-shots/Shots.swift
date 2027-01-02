import XCTest

/// The phone's new home, a stop both ways and one way from it. TEST_RUNNER_OUT is the folder.
final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  var out: String { ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots" }

  override func setUp() { continueAfterFailure = true }

  func start(_ args: [String] = ["-home", "phone"], night: Bool = false, size: String = "", wait: UInt32 = 9) {
    app.launchArguments = (size.isEmpty ? [] : ["-UIPreferredContentSizeCategoryName", size])
      + ["-baseURL", "http://localhost:8787", "-mapLighting", night ? "night" : "day", "-fixture", "", "-allSF", "1", "-zoomButtons", "0"] + args
    app.launch()
    sleep(wait)
    if args.contains("phone"), !one("phone-nearby").waitForExistence(timeout: 15) { say("MISSING phone home"); shot("no-home") }
  }
  func shot(_ n: String) {
    sleep(2)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
  }
  func say(_ words: String) { print("SHOTS \(words)") }
  func server(_ word: String) {
    let done = expectation(description: word)
    URLSession.shared.dataTask(with: URL(string: "http://localhost:8787/\(word)")!) { _, _, _ in done.fulfill() }.resume()
    wait(for: [done], timeout: 10)
  }
  func one(_ id: String, _ label: String? = nil) -> XCUIElement {
    let all = app.descendants(matching: .any).matching(identifier: id)
    return label.map { all.matching(NSPredicate(format: "label CONTAINS %@", $0)).firstMatch } ?? all.firstMatch
  }
  @discardableResult func tap(_ id: String, _ label: String? = nil) -> Bool {
    let e = one(id, label)
    if e.waitForExistence(timeout: 8) { e.tap(); sleep(1); return true }
    say("MISSING \(id) \(label ?? "")"); shot("missing-\(id)"); return false
  }
  func place(_ id: String, _ label: String? = nil) -> String {
    let e = one(id, label)
    return e.exists ? "\(e.frame)" : "none"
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

  let pierce = "Haight St & Pierce St"
  func back() { tap("phone-back") }
  func station() {
    tap("phone-search"); app.typeText("16th street"); sleep(1); tap("phone-found", "16th"); sleep(2)
  }

  /// Every screen, in and back. Called on an iPad both ways up too.
  func walk(_ p: String, full: Bool = true) {
    shot(p + "home")
    tap("phone-notices"); shot(p + "home-service")
    say("home service: \(one("phone-over-title").label)"); back()
    tap("phone-stop", pierce); sleep(3); shot(p + "both"); if full { audit(p + "both") }
    tap("phone-notices"); shot(p + "service"); if full { audit(p + "service") }
    back()
    say("after service: \(one("phone-title").label) way \(one("phone-way").isHittable)")
    tap("phone-way", "Ocean Beach"); sleep(1); shot(p + "detail")
    if full { app.swipeUp(); sleep(1); shot(p + "detail-end") }
    for _ in 0..<4 where !one("phone-spacing").isHittable { app.swipeUp(); sleep(1) }
    tap("phone-spacing"); sleep(2); shot(p + "spacing"); if full { audit(p + "spacing") }
    back(); back(); back()
    say("home again: \(one("phone-nearby").isHittable)")
    station(); shot(p + "station"); if full { audit(p + "station") }
    tap("phone-way", "Antioch"); sleep(2); shot(p + "train"); if full { audit(p + "train") }
    if full {
      tap("phone-train"); shot(p + "train-words"); app.buttons["Done"].firstMatch.tap(); sleep(1)
      app.swipeUp(); sleep(1); shot(p + "train-end")
      let next = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Next stop'")).firstMatch
      if next.exists { next.tap(); sleep(1); shot(p + "train-calls"); app.buttons["Done"].firstMatch.tap(); sleep(1) } else { say("MISSING next stop") }
    }
    tap("phone-notices"); shot(p + "elevator"); if full { app.swipeUp(); sleep(1); shot(p + "elevator-end") }
  }

  func testA1Walk() {
    start(); walk("")
  }
  func testA2Words() {
    start()
    tap("phone-stop", pierce); sleep(3)
    tap("phone-fact", "canceled"); shot("fact-words"); app.buttons["Done"].firstMatch.tap(); sleep(1)
    say("after words: \(one("phone-title").exists)")
    tap("phone-notices"); tap("phone-fact", "stop moved"); shot("notice-words"); app.buttons["Done"].firstMatch.tap(); sleep(1)
    // The pin goes back too, and a lost signal says how old it all is.
    tap("phone-pin"); sleep(1); say("pin closes it: \(!one("phone-over-title").exists)")
    tap("phone-way", "Ocean Beach"); tap("phone-spacing"); server("down"); sleep(75); shot("spacing-offline"); server("up")
  }
  func testA3Large() { start(size: "UICTContentSizeCategoryAccessibilityL"); walk("large-") }
  func testA4Night() { start(night: true); walk("night-", full: false) }
  func testP1Tall() { XCUIDevice.shared.orientation = .portrait; start(); walk("tall-", full: false) }
  func testP2Side() { XCUIDevice.shared.orientation = .landscapeLeft; start(); walk("side-", full: false) }
}
