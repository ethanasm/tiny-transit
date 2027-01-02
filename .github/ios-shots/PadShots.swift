import XCTest

/// The phone's new home, a stop both ways and one way from it. TEST_RUNNER_OUT is the folder.
final class PadShots: XCTestCase {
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

  private var pierce: String { "Haight St & Pierce St" }
  private func turn(_ to: UIDeviceOrientation) { XCUIDevice.shared.orientation = to; sleep(3) }

  private func flow(_ n: String) {
    start(); sleep(2)
    shot(n + "-home"); audit(n + "-home")
    let dot = place("phone-here")
    tap("phone-stop", pierce); shot(n + "-both"); audit(n + "-both")
    say("\(n) page \(place("phone-title")) others \(app.descendants(matching: .any).matching(identifier: "phone-other").allElementsBoundByIndex.map(\.label))")
    tap("phone-way", "Ocean Beach"); shot(n + "-ocean-beach"); audit(n + "-ocean-beach")
    // Another stop, and back to the one before it.
    tap("phone-other"); shot(n + "-other"); say("\(n) other \(one("phone-title").label) back \(one("phone-back").label)")
    tap("phone-back"); say("\(n) back to \(one("phone-title").label), \(one("phone-back").label)")
    tap("phone-back"); tap("phone-back"); shot(n + "-back")
    say("\(n) dot before \(dot) after \(place("phone-here"))")
  }
  func testP1Tall() { turn(.portrait); flow("portrait") }
  func testP2Side() { turn(.landscapeLeft); flow("landscape") }

  func testP3Turn() {
    turn(.portrait); start()
    let dot = place("phone-here")
    tap("phone-stop", pierce); tap("phone-way", "Ocean Beach"); shot("turn-1")
    turn(.landscapeLeft); shot("turn-2"); audit("turned"); say("turned: \(one("phone-title").label) way back \(one("phone-back").label)")
    tap("phone-back"); shot("turn-3"); say("both after turning: \(one("phone-way").exists)")
    turn(.portrait); shot("turn-4")
    tap("phone-back"); shot("turn-5"); say("dot before \(dot) after \(place("phone-here"))")
    // A vehicle's card beside the map, and back.
    turn(.landscapeLeft)
    let was = place("phone-here")
    let car = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'phone-vehicle-'")).firstMatch
    if car.waitForExistence(timeout: 5) {
      car.tap(); sleep(3); shot("card")
      let close = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Close'")).firstMatch
      if close.exists { close.tap(); sleep(2) } else { say("MISSING card close") }
      shot("card-back"); say("card dot before \(was) after \(place("phone-here"))")
    } else { say("MISSING vehicle") }
    app.buttons["Zoom in"].tap(); app.buttons["Zoom in"].tap(); sleep(1); shot("zoomed")
    tap("phone-search"); shot("search")
  }

  func testP4Large() {
    for (n, way) in [("portrait", UIDeviceOrientation.portrait), ("landscape", .landscapeLeft)] {
      turn(way); start(size: "UICTContentSizeCategoryAccessibilityL")
      shot("large-\(n)-home")
      tap("phone-stop", pierce); shot("large-\(n)-both")
      tap("phone-way", "Ocean Beach"); shot("large-\(n)-ocean-beach")
    }
  }

  func testP5Night() {
    turn(.portrait); start(night: true); shot("night-portrait")
    turn(.landscapeLeft); shot("night-landscape")
  }
  /// The screens that are there now, were the app on the iPad.
  func testP6Before() {
    turn(.portrait); start(["-home", "old"]); shot("before-portrait")
    turn(.landscapeLeft); shot("before-landscape")
  }
}
// 3
