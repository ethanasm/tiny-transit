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

  func testA1Flow() {
    start()
    shot("home"); audit("home")
    let pierce = "Haight St & Pierce St"
    let dot = place("phone-here")
    tap("phone-stop", pierce); shot("both"); audit("both")
    tap("phone-way", "Ocean Beach"); shot("detail"); audit("detail")
    tap("phone-back"); shot("back-to-both")
    say("back to both: \(one("phone-title").label) way \(one("phone-way").exists)")
    tap("phone-back"); shot("back-to-home")
    say("camera dot before \(dot) after \(place("phone-here"))")
    // The list keeps its place, and a row goes straight to one way.
    tap("phone-nearby"); shot("home-tall")
    let rows = app.descendants(matching: .any).matching(identifier: "phone-row")
    say("rows: " + rows.allElementsBoundByIndex.map(\.label).joined(separator: " | "))
    app.swipeUp(velocity: .slow); sleep(1)
    let third = rows.allElementsBoundByIndex.first { $0.isHittable && $0.frame.minY > 420 }
    if let third {
      let (label, before) = (third.label, third.frame)
      third.tap(); sleep(1); shot("row-detail")
      tap("phone-back"); shot("row-back")
      say("scroll \(label) before \(before) after \(place("phone-row", label))")
    }
  }

  func testA2Map() {
    start(["-home", "phone", "-zoomButtons", "1"])
    shot("zoom-0")
    if app.buttons["Zoom in"].exists { app.buttons["Zoom in"].tap(); app.buttons["Zoom in"].tap(); sleep(1) }
    shot("zoom-1")
    let dot = place("phone-here")
    tap("phone-stop", "Haight St & Pierce St"); shot("zoom-both")
    if app.buttons["Zoom out"].exists { app.buttons["Zoom out"].tap(); sleep(1) }
    tap("phone-back"); shot("zoom-back")
    say("zoomed camera dot before \(dot) after \(place("phone-here"))")
    tap("locate"); shot("zoom-locate")
    // The dot and the pin on the map.
    tap("phone-here"); shot("map-dot")
    tap("phone-way", "Ocean Beach")
    tap("phone-pin"); shot("map-pin")
    tap("phone-back")
    // A vehicle's card, and back.
    let car = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'phone-vehicle-'")).firstMatch
    if car.waitForExistence(timeout: 5) {
      let was = place("phone-here")
      car.tap(); sleep(3); shot("card")
      let close = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Close'")).firstMatch
      if close.exists { close.tap(); sleep(2) } else { say("MISSING card close") }
      shot("card-back")
      say("after a card dot before \(was) after \(place("phone-here"))")
    } else { say("MISSING vehicle") }
  }

  /// Every step in and back out, at home and with a stop open, with the map pushed up before the last one.
  func testC1Zoom() {
    start(["-home", "phone", "-zoomButtons", "1"])
    let dot = place("phone-here")
    shot("step-0")
    for n in 1...6 where app.buttons["Zoom in"].exists { app.buttons["Zoom in"].tap(); shot("step-\(n)") }
    for _ in 1...5 where app.buttons["Zoom out"].exists { app.buttons["Zoom out"].tap() }
    let a = app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.36))
    a.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.2)))
    shot("step-pushed")
    for _ in 1...3 where app.buttons["Zoom out"].exists { app.buttons["Zoom out"].tap() }
    shot("step-out"); say("all the way out: dot before \(dot) after \(place("phone-here"))")
    tap("phone-stop", "Haight St & Pierce St"); shot("stop-step-0")
    for n in 1...4 where app.buttons["Zoom in"].exists { app.buttons["Zoom in"].tap(); shot("stop-step-\(n)") }
    tap("phone-back"); say("stop back: dot \(place("phone-here"))")
  }

  func testA3Search() {
    start()
    tap("phone-search"); shot("search")
    app.typeText("haight pierce"); sleep(1); shot("search-found")
    tap("phone-found"); sleep(1); shot("search-opened")
    tap("phone-back")
    tap("phone-notices"); shot("notices")
  }

  func testA4Large() {
    start(size: "UICTContentSizeCategoryAccessibilityL")
    shot("large-home")
    tap("phone-stop", "Haight St & Pierce St"); shot("large-both")
    app.swipeUp(); shot("large-both-end"); app.swipeDown(velocity: .slow)
    tap("phone-way", "Ocean Beach"); shot("large-detail")
    app.swipeUp(); shot("large-detail-end")
  }

  func testA5Night() {
    start(night: true)
    shot("night-home")
    tap("phone-stop", "Haight St & Pierce St"); shot("night-both")
    tap("phone-way", "Ocean Beach"); shot("night-detail")
  }

  func testA6Old() {
    start()
    server("down"); sleep(75)
    shot("offline-home"); audit("offline-home"); say("offline: \(one("phone-status").label)")
    say("offline stop \(place("phone-stop", "Haight St & Pierce St"))")
    for n in 1...3 where !one("phone-way").exists {
      tap("phone-stop", "Haight St & Pierce St"); say("offline tap \(n): open \(one("phone-way").exists) title \(one("phone-title").exists)")
    }
    shot("offline-both")
    tap("phone-back"); sleep(90); shot("offline-long"); say("offline longer: rows \(app.descendants(matching: .any).matching(identifier: "phone-row").count)")
    server("up"); sleep(20)
    shot("offline-recovered"); say("recovered: \(one("phone-status").label)")
    server("stale"); sleep(18); shot("stale-both"); server("up")
  }

  /// Closed on its side, where the other sheets are, and opened there.
  func testB3Turn() {
    start()
    let dot = place("phone-here")
    tap("phone-stop", "Haight St & Pierce St")
    XCUIDevice.shared.orientation = .landscapeLeft; sleep(3); shot("side-open")
    let close = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Close' OR label BEGINSWITH 'Back'")).firstMatch
    say("side close \(close.exists ? close.label : "none")")
    if close.exists { close.tap(); sleep(2) }
    shot("side-closed")
    XCUIDevice.shared.orientation = .portrait; sleep(3); shot("side-back")
    say("turned back: home \(one("phone-nearby").exists) stop \(one("phone-back").exists) dot \(dot) \(place("phone-here"))")
    tap("phone-stop", "Haight St & Pierce St"); tap("phone-way", "Ocean Beach")
    XCUIDevice.shared.orientation = .landscapeLeft; sleep(3); XCUIDevice.shared.orientation = .portrait; sleep(3); shot("side-kept")
    say("kept: \(one("phone-back").exists ? one("phone-back").label : "none")")
    tap("phone-back"); tap("phone-back"); say("home after: \(one("phone-nearby").exists) dot \(place("phone-here"))")
  }

  func testA7Locked() {
    server("locked")
    start()
    shot("locked"); say("locked: phone home \(one("phone-nearby").exists)")
    server("open"); start(); server("up")
  }

  /// Simulator numbers, for comparing with the screen that is there now.
  func testA8Speed() {
    start()
    let options = XCTMeasureOptions()
    options.iterationCount = 5
    measure(metrics: [XCTClockMetric(), XCTCPUMetric(application: app), XCTMemoryMetric(application: app)], options: options) {
      one("phone-stop", "Haight St & Pierce St").tap()
      _ = one("phone-way", "Ocean Beach").waitForExistence(timeout: 5)
      one("phone-way", "Ocean Beach").tap()
      _ = one("phone-back").waitForExistence(timeout: 5)
      one("phone-back").tap()
      one("phone-back").tap()
      _ = one("phone-row").waitForExistence(timeout: 5)
    }
  }
  func testA9Idle() { idle(["-home", "phone"]) }
  func testB1IdleNow() { idle([]) }
  private func idle(_ args: [String]) {
    start(args, wait: 20)
    let options = XCTMeasureOptions()
    options.iterationCount = 3
    measure(metrics: [XCTCPUMetric(application: app), XCTMemoryMetric(application: app)], options: options) { sleep(10) }
  }

  /// The screens that are there now.
  func testB2Before() {
    start([])
    shot("before-home")
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Ocean Beach'")).firstMatch
    if row.waitForExistence(timeout: 5) { row.tap(); sleep(3); shot("before-stop") } else { say("MISSING before row") }
  }
}
