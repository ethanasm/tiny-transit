import CoreLocation
import XCTest

/// The last checks before 1.0.0. Pictures of the same screens in the old and the new app. TEST_RUNNER_OUT is the folder, TEST_RUNNER_NEW is 1 for the new app.
final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let env = ProcessInfo.processInfo.environment
  var out: String { env["OUT"] ?? "/tmp/shots" }
  var new: Bool { env["NEW"] == "1" }

  override func setUp() { continueAfterFailure = true }

  var size = ""
  func start(_ args: [String], night: Bool = false, wait: UInt32 = 9) {
    app.launchArguments = (size.isEmpty ? [] : ["-UIPreferredContentSizeCategoryName", size]) + (size.isEmpty ? [] : ["-UIPreferredContentSizeCategoryName", size]) + ["-baseURL", "http://localhost:8787", "-mapLighting", night ? "night" : "day"] + (args.contains("-fixture") ? [] : ["-fixture", ""]) + args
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
  func options(_ words: String = "150 Spear St") {
    search(words)
    let to = app.textFields["field-to"].firstMatch
    if to.exists { to.typeText("\n") }
    sleep(5)
  }

  func at(_ lat: Double, _ lon: Double) { XCUIDevice.shared.location = XCUILocation(location: CLLocation(latitude: lat, longitude: lon)) }
  /// Zooms in about the middle of the map above the sheet.
  func zoom(_ by: CGFloat) { app.pinch(withScale: by, velocity: 1.5); sleep(2) }

  func zoomedOut(_ n: String, night: Bool) {
    at(37.7847, -122.4078)
    start(["-allSF", "1", "-zoomButtons", "1"], night: night); shot("\(n)-1")
    for i in 2...4 { if tap(app.buttons["Zoom out"].firstMatch, "zoom-out") { sleep(2); shot("\(n)-\(i)") } }
    if tap(app.buttons["Fit San Francisco"].firstMatch, "fit") { sleep(2); shot("\(n)-fit") }
  }
  func testC1Map() { zoomedOut("map", night: false) }
  func testC2Night() { zoomedOut("night", night: true) }
  func testC3Lists() {
    at(37.7847, -122.4078)
    start(["-allSF", "1"])
    tap(app.buttons["map-menu"].firstMatch, "map-menu"); shot("menu")
    start(["-allSF", "1"]); search("Powell")
    tap(has("Departures from"), "departures"); sleep(3); shot("station")
    tap(app.buttons["sheet-grabber"].firstMatch, "grabber"); shot("station-tall")
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'min' AND (label CONTAINS 'F ' OR label CONTAINS 'Wharf')")).firstMatch
    if tap(row, "f-row") { sleep(3); shot("streetcar") }
    start(["-allSF", "1"]); search("Fisherman's Wharf"); app.typeText("\n"); sleep(5); shot("options")
    if tap(app.buttons["city-start"].firstMatch, "start") {
      if tap(app.buttons["city-next"].firstMatch, "next") { shot("trip") }
      for _ in 0..<4 where !app.buttons["city-track"].firstMatch.isHittable { app.swipeUp() }
      tap(app.buttons["city-track"].firstMatch, "track")
      XCUIDevice.shared.press(.home); sleep(3); shot("island")
      let lock = NSSelectorFromString("pressLockButton")
      if XCUIDevice.shared.responds(to: lock) { XCUIDevice.shared.perform(lock); sleep(3); XCUIDevice.shared.press(.home); sleep(3) }
      shot("lock")
    }
  }
  func testC4Market() { start(["-allSF", "0", "-fixture", "1"]); shot("market") }

  func testD1Larger() {
    size = "UICTContentSizeCategoryXXXL"; at(37.7706, -122.4262)
    start(["-allSF", "1"]); search("Church"); shot("xxxl-search")
    start(["-paywall", "plans"]); shot("xxxl-plans")
    start(["-fixture", "1", "-from", "powell", "-to", "embarcadero"]); shot("xxxl-market-trip")
  }
  func testD6LargestTrip() {
    size = "UICTContentSizeCategoryAccessibilityXXXL"; at(37.7706, -122.4262)
    start(["-allSF", "1"]); options(); shot("big-options")
    let go = app.buttons["city-start"].firstMatch
    for _ in 0..<5 where !go.isHittable { app.swipeUp(velocity: .slow); sleep(1) }
    guard go.isHittable else { return shot("big-stuck") }
    go.tap(); shot("big-walk"); app.swipeUp(); shot("big-walk-2")
    if tap(app.buttons["city-next"].firstMatch, "next") { shot("big-wait"); app.swipeUp(); shot("big-wait-2") }
    if tap(app.buttons["city-next"].firstMatch, "next2") { shot("big-aboard") }
  }
  func testD7LargestPay() {
    size = "UICTContentSizeCategoryAccessibilityXXXL"
    for page in ["welcome", "plans", "failed"] { start(["-paywall", page]); shot("big-pay-\(page)") }
  }
  func testD8LockTrip() {
    at(37.7847, -122.4078)
    start(["-allSF", "1"]); search("Fisherman's Wharf"); app.typeText("\n"); sleep(5)
    tap(app.buttons["city-start"].firstMatch, "start"); tap(app.buttons["city-next"].firstMatch, "next")
    for _ in 0..<4 where !app.buttons["city-track"].firstMatch.isHittable { app.swipeUp() }
    tap(app.buttons["city-track"].firstMatch, "track")
    XCUIDevice.shared.press(.home); sleep(3)
    let lock = NSSelectorFromString("pressLockButton")
    if XCUIDevice.shared.responds(to: lock) { XCUIDevice.shared.perform(lock); sleep(3); XCUIDevice.shared.press(.home); sleep(3) }
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/lock-size.png"))
  }
  func testD2Offline() {
    server("down"); start(["-allSF", "0"], wait: 6); shot("off-market"); server("up")
  }
  func testD3Lock() {
    at(37.7706, -122.4262); start(["-allSF", "1"]); options()
    tap(app.buttons["city-start"].firstMatch, "start")
    for _ in 0..<4 where !app.buttons["city-track"].firstMatch.isHittable { app.swipeUp() }
    tap(app.buttons["city-track"].firstMatch, "track")
    XCUIDevice.shared.press(.home); sleep(3)
    let lock = NSSelectorFromString("pressLockButton")
    if XCUIDevice.shared.responds(to: lock) { XCUIDevice.shared.perform(lock); sleep(3); XCUIDevice.shared.press(.home); sleep(3) }
    shot("lock-walk")
  }
  func testD4Audit() {
    at(37.7706, -122.4262)
    start(["-allSF", "1"]); options(); audit("options")
    tap(app.buttons["city-start"].firstMatch, "start"); sleep(2); audit("walk")
    tap(app.buttons["city-next"].firstMatch, "next"); sleep(2); audit("wait")
    tap(app.buttons["city-next"].firstMatch, "next2"); sleep(2); audit("aboard")
  }
  func testD5Audit() {
    for page in ["welcome", "plans", "failed"] { start(["-paywall", page]); audit("pay-\(page)") }
    start(["-fixture", "1", "-from", "powell", "-to", "embarcadero"]); audit("market-trip")
  }
}
