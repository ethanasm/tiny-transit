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
    wide()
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

  /// All the way out, where the home opened before.
  private func wide() {
    for _ in 1...8 where app.buttons["Zoom out"].exists && app.buttons["Zoom out"].isEnabled { app.buttons["Zoom out"].tap() }
    sleep(1)
  }

  /// It opens around the rider with the buses, and the location button goes back there.
  func testD5Near() {
    start(["-zoomButtons", "1"])
    let dot = place("phone-here"); shot("near-open")
    wide(); shot("near-wide"); say("wide dot \(place("phone-here"))")
    tap("locate"); shot("near-locate"); say("near dot \(dot) after the button \(place("phone-here"))")
    // A view of the rider's own stays through a turn.
    app.buttons["Zoom out"].tap(); sleep(1); let own = place("phone-here")
    XCUIDevice.shared.orientation = .landscapeLeft; sleep(4); XCUIDevice.shared.orientation = .portrait; sleep(4)
    shot("near-turned"); say("own dot \(own) after a turn \(place("phone-here"))")
    // With a stop open, and back.
    tap("phone-stop", "Haight St & Pierce St"); tap("locate"); shot("near-stop-locate"); tap("phone-back")
    say("after a stop \(place("phone-here"))")
  }

  /// The rider's own map stays through a visit to Market Street, a card after it, and a turn.
  func testD6Market() {
    start(["-zoomButtons", "1"])
    app.buttons["Zoom out"].tap(); sleep(1); let own = place("phone-here"); shot("market-0")
    tap("map-menu"); tap("market-street"); sleep(2)
    if one("map-menu-close").exists { tap("map-menu-close") }
    sleep(5); shot("market-1")
    tap("map-menu"); tap("all-sf"); sleep(2)
    if one("map-menu-close").exists { tap("map-menu-close") }
    sleep(6); shot("market-2"); say("own dot \(own) back from Market Street \(place("phone-here"))")
    let car = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'phone-vehicle-' OR identifier BEGINSWITH 'city-vehicle-'")).firstMatch
    if car.exists {
      car.tap(); sleep(3)
      let close = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Close'")).firstMatch
      if close.exists { close.tap(); sleep(2) } else { say("MISSING card close") }
      say("after a card \(place("phone-here"))")
    } else { say("MISSING vehicle") }
    XCUIDevice.shared.orientation = .landscapeLeft; sleep(4); XCUIDevice.shared.orientation = .portrait; sleep(4)
    shot("market-3"); say("after a turn \(place("phone-here"))")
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
  /// The whole city, with every train in view.
  func testA9IdleWide() { idle(["-home", "phone", "-zoomButtons", "1"], out: true) }
  func testB1IdleNow() { idle(["-home", "old"]) }
  private func idle(_ args: [String], out: Bool = false) {
    start(args, wait: 20)
    if out { wide() }
    let options = XCTMeasureOptions()
    options.iterationCount = 3
    measure(metrics: [XCTCPUMetric(application: app), XCTMemoryMetric(application: app)], options: options) { sleep(10) }
  }

  /// The screens that are there now.
  func testB2Before() {
    start(["-home", "old"])
    shot("before-home")
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Ocean Beach'")).firstMatch
    if row.waitForExistence(timeout: 5) { row.tap(); sleep(3); shot("before-stop") } else { say("MISSING before row") }
  }

  // MARK: - What riders get without any argument, and the way back

  private func menu() -> Bool { tap("map-menu") }
  private func flip() {
    guard menu() else { return }
    for _ in 0..<5 where !one("new-home").isHittable { app.swipeUp(); sleep(1) }
    let toggle = app.switches["new-home"].firstMatch
    guard toggle.waitForExistence(timeout: 5) else { say("MISSING new-home switch"); shot("missing-switch"); return }
    shot("menu-\(toggle.value as? String ?? "")")
    toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap(); sleep(1)
    say("switch now \(toggle.value as? String ?? "?")")
    for _ in 0..<5 where !one("map-menu-close").isHittable { app.swipeDown(); sleep(1) }
    tap("map-menu-close"); sleep(8)
  }
  private func old(_ n: String) { shot(n); say("\(n): new \(one("phone-nearby").exists) old \(one("city-nearby").exists) | \(app.staticTexts.allElementsBoundByIndex.prefix(14).map(\.label).joined(separator: " | "))") }

  func testD1Switch() {
    start([])
    old("default-home"); let dot = place("phone-here")
    flip(); old("switched-old")
    flip(); old("switched-new"); say("dot \(dot) \(place("phone-here"))")
    // With a stop open.
    tap("phone-stop", "Haight St & Pierce St"); flip(); old("switched-old-stop")
    flip(); old("switched-new-stop"); tap("phone-back"); old("switched-stop-closed"); say("dot \(place("phone-here"))")
  }

  func testD2Recents() {
    start([])
    tap("phone-search"); shot("search-empty"); app.typeText("coit tower"); sleep(1); shot("search-nothing")
    tap("phone-plan"); sleep(3)
    let to = app.textFields["field-to"].firstMatch
    if to.waitForExistence(timeout: 8) {
      to.tap(); to.typeText("Powell")
      let found = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Powell' AND NOT label CONTAINS 'Arrives' AND NOT label CONTAINS 'min'")).firstMatch
      if found.waitForExistence(timeout: 10) { found.tap() } else { say("MISSING Powell") }
    } else { say("MISSING field-to") }
    sleep(6); shot("planned")
    app.terminate(); start([])
    tap("phone-search"); shot("search-recents")
    if tap("phone-recent", "Powell") { sleep(6); shot("recent-planned"); say("recent: start \(one("city-start").exists)") }
  }

  /// The old home shows on a phone's side, about the rider and with the walk taken off.
  func testD3Side() {
    start([])
    XCUIDevice.shared.orientation = .landscapeLeft; sleep(9); old("side")
    XCUIDevice.shared.orientation = .portrait; sleep(5); old("side-upright")
  }

  /// What the older map has when zoomed in: names, a station's departures, and a vehicle's card with its stops and Follow.
  func testD4Zoomed() {
    start(["-zoomButtons", "1"])
    for _ in 1...3 where app.buttons["Zoom in"].exists { app.buttons["Zoom in"].tap(); sleep(1) }
    shot("zoomed-stations")
    let station = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'city-station-'")).allElementsBoundByIndex.first { $0.isHittable && $0.frame.midY > 130 && $0.frame.midY < 330 }
    if let station { say("station \(station.identifier)"); station.tap(); sleep(5); shot("station-open"); say("open: \(one("phone-title").label)"); tap("phone-back") } else { say("MISSING station") }
    let car = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'phone-vehicle-' OR identifier BEGINSWITH 'city-vehicle-'")).firstMatch
    if car.exists { car.tap() } else {
      for _ in 1...3 { app.buttons["Zoom out"].tap(); sleep(1) }
      let wide = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'phone-vehicle-'")).firstMatch
      if wide.exists { wide.tap() } else { say("MISSING vehicle") }
    }
    sleep(4); shot("vehicle-card"); say("card: \(one("vehicle-card").exists) follow \(one("vehicle-card-follow").exists)")
  }

  /// What today's home does with a press: a vehicle's line lights up in its color and its stops are listed with times, for a
  /// bus, a BART train and a Muni train pressed on the map, at a stop, and from a departure. The list follows the map.
  func testD7Parity() {
    start(["-zoomButtons", "1"])
    press("parity-bus")
    tap("phone-stop", "Haight St & Pierce St"); press("parity-stop"); say("after it: \(one("phone-title").label)")
    for _ in 1...3 where one("phone-back").exists { tap("phone-back") }
    // With the whole city in view the map names its trains for VoiceOver.
    train("parity-bart", bart: true); train("parity-muni", bart: false)
    tap("locate"); sleep(2)
    let a = app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.34))
    a.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.2))); sleep(5)
    shot("parity-moved"); say("moved: \(one("phone-nearby").label)")
    tap("locate"); sleep(3); say("back: \(one("phone-nearby").label)")
  }
  private func train(_ n: String, bart: Bool) {
    app.buttons["Fit San Francisco"].tap(); sleep(3)
    let all = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'phone-vehicle-'")).allElementsBoundByIndex
    guard let it = all.first(where: { $0.label.contains(" line") == bart && $0.isHittable }) else { say("MISSING \(n) among \(all.map(\.label))"); shot(n); return }
    say("\(n) presses \(it.label)"); it.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap(); card(n)
  }
  /// Presses the map, from its middle outward, until a vehicle's card opens.
  private func press(_ n: String) {
    let middle = one("phone-here").exists ? one("phone-here").frame : CGRect(x: app.frame.midX, y: 210, width: 0, height: 0)
    var points: [CGPoint] = []
    for x in stride(from: 20.0, through: app.frame.width - 80, by: 26) { for y in stride(from: 125.0, through: min(app.frame.height * 0.36, 360), by: 26) { points.append(CGPoint(x: x, y: y)) } }
    points.sort { hypot($0.x - middle.midX, $0.y - middle.midY) < hypot($1.x - middle.midX, $1.y - middle.midY) }
    let stop = one("phone-title").exists ? one("phone-title").label : ""
    for (i, p) in points.prefix(90).enumerated() {
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: p.x, dy: p.y)).tap()
      if one("vehicle-card-close").waitForExistence(timeout: 0.6) { say("\(n) after \(i + 1) presses at \(p)"); card(n); return }
      // A station under the finger opens instead.
      if one("phone-title").exists, one("phone-title").label != stop { tap("phone-back") }
    }
    say("MISSING vehicle \(n)"); shot(n)
  }
  private func card(_ n: String) {
    sleep(4); shot(n)
    guard one("line-stops").waitForExistence(timeout: 5) else { say("MISSING line-stops \(n)"); tap("vehicle-card-close"); return }
    // Clear of the button under the list before it is pressed.
    let foot = one("vehicle-card-follow").frame.minY
    for _ in 1...4 where one("line-stops").frame.maxY > foot - 8 { app.swipeUp(velocity: .slow); sleep(1) }
    shot("\(n)-beside"); say("\(n) beside: " + app.descendants(matching: .any).matching(identifier: "line-beside").allElementsBoundByIndex.map(\.label).joined(separator: " | "))
    one("line-stops").tap(); sleep(1); app.swipeUp(velocity: .slow); sleep(1); shot("\(n)-stops")
    say("\(n) stops: " + app.descendants(matching: .any).matching(identifier: "line-stop").allElementsBoundByIndex.prefix(40).map(\.label).joined(separator: " | "))
    for _ in 1...4 where !one("vehicle-card-close").isHittable { app.swipeDown(); sleep(1) }
    tap("vehicle-card-close"); shot("\(n)-closed")
  }

  /// Last: it takes the location away.
  func testE9NoLocation() {
    app.resetAuthorizationStatus(for: .location)
    start([]); shot("no-location-ask")
    let ask = app.buttons["Use my location"].firstMatch
    if ask.exists { ask.tap(); sleep(2) }
    let no = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Don'")).firstMatch
    if no.waitForExistence(timeout: 6) { no.tap(); sleep(3) } else { say("MISSING location question") }
    shot("no-location-home"); say("home stations \(app.descendants(matching: .any).matching(identifier: "home-station").count)")
    tap("phone-search"); app.swipeUp(velocity: .slow); shot("no-location-stations")
    say("stations \(app.descendants(matching: .any).matching(identifier: "phone-station").count)")
    app.swipeDown(); if tap("phone-station") { sleep(5); shot("no-location-station"); say("opened \(one("phone-title").label)") }
  }
}
