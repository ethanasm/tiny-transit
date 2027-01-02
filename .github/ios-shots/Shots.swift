import XCTest

/// The phone's new home, a stop both ways and one way from it. TEST_RUNNER_OUT is the folder.
final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  var out: String { ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots" }

  override func setUp() { continueAfterFailure = true }

  func start(_ args: [String] = ["-home", "free"], night: Bool = false, size: String = "", zoom: Bool = false, wait: UInt32 = 9) {
    app.launchArguments = (size.isEmpty ? [] : ["-UIPreferredContentSizeCategoryName", size])
      + ["-baseURL", "http://localhost:8787", "-mapLighting", night ? "night" : "day", "-fixture", "", "-allSF", "1", "-zoomButtons", zoom ? "1" : "0"] + args
    app.launch()
    sleep(wait)
    if args.contains("free"), !one("free-title").waitForExistence(timeout: 15) { say("MISSING phone home"); shot("no-home") }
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

  func title() -> String { one("free-title").label }
  func row(_ label: String) { tap("free-choice", label) }
  func search(_ words: String) { tap("phone-search"); app.typeText(words); sleep(1) }

  func testF1Flow() {
    start()
    shot("home"); audit("home")
    search("haight pierce"); shot("search"); audit("search")
    row("Haight St & Pierce St"); shot("stop"); audit("stop")
    say("stop: \(title()) | \(one("free-under").label)")
    tap("free-way"); shot("way")
    tap("phone-pin"); shot("way-to-both")
    tap("free-offer"); sleep(2); shot("offer")
    app.swipeDown(velocity: .fast); sleep(1)
    let close = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Close' OR label == 'Not now' OR label == 'Done'")).firstMatch
    if close.exists, close.isHittable { close.tap(); sleep(1) }
    shot("offer-closed"); say("after the offer: \(title())")
  }
  func testF2Follow() {
    start()
    search("f market"); shot("search-line")
    tap("free-choice"); shot("vehicle"); audit("vehicle")
    say("vehicle: \(title()) | \(one("free-under").label)")
    tap("free-follow"); sleep(2); shot("follow")
    tap("free-follow"); sleep(1); shot("unfollowed")
    tap("free-follow"); server("quiet"); sleep(20); shot("lost")
    say("lost: \(one("free-under").label) retry \(one("free-retry").exists)")
    server("up"); sleep(18)
    tap("free-choice"); shot("next-stop"); say("next: \(title())")
  }
  func testF3Station() {
    start()
    search("embarcadero"); row("Embarcadero"); shot("station"); audit("station")
    row("Muni Metro"); shot("group"); say("group: \(title()) | \(one("free-under").label)")
    let back = app.buttons["Back"]
    if back.exists { back.tap(); sleep(1) } else { say("MISSING back") }
    shot("station-back")
    search("zzzz"); shot("search-none")
  }
  func testF4Near() {
    start()
    tap("free-choice", "Use my location"); sleep(4); shot("near"); say("near: \(title())")
    tap("free-choice"); shot("near-stop")
  }
  /// On a phone that refuses its location.
  func testF5Denied() {
    start()
    tap("free-choice", "Use my location"); sleep(2); shot("denied"); audit("denied"); say("denied: \(title())")
    row("Choose a point on the map"); shot("point")
    tap("free-point"); sleep(1); shot("point-used"); say("point: \(title())")
  }
  func testF6Large() {
    start(size: "UICTContentSizeCategoryAccessibilityL")
    shot("large-home")
    search("embarcadero"); row("Embarcadero"); shot("large-station")
    app.swipeUp(); shot("large-station-end")
  }
  func testF7Night() {
    start(night: true)
    shot("night-home")
    search("haight pierce"); row("Haight St & Pierce St"); shot("night-stop")
  }
  /// A subscriber has the home with times, and someone without a pass the free map, or the paywall where the server has none.
  func testF8Who() {
    start(["-home", "phone"]); shot("subscriber"); say("subscriber: phone \(one("phone-nearby").exists) free \(one("free-title").exists)")
    server("locked"); start(["-home", "phone"]); shot("lapsed"); say("lapsed: free \(one("free-title").exists)")
    server("closed"); start(["-home", "phone"]); shot("closed"); say("closed: free \(one("free-title").exists)")
    server("locked"); start([]); shot("before"); say("no flag: free \(one("free-title").exists)")
    server("open"); start([]); server("up")
  }
  func testF9Turn() {
    for (name, way) in [("portrait", UIDeviceOrientation.portrait), ("landscape", .landscapeLeft)] {
      XCUIDevice.shared.orientation = way
      start(); shot("\(name)-home")
      search("embarcadero"); shot("\(name)-search"); row("Embarcadero"); shot("\(name)-station")
      search("f market"); tap("free-choice"); tap("free-follow"); sleep(1); shot("\(name)-follow")
    }
    XCUIDevice.shared.orientation = .portrait
  }
  /// A subscription that ends with a stop open: the paywall can show for a moment, and the stop is still open on the free map.
  func testF10Ends() {
    server("up"); start(["-home", "phone"])
    tap("phone-row"); shot("ends-before"); say("before: \(one("phone-sheet").exists)")
    server("locked"); sleep(25); shot("ends-after"); say("after: \(title()) pin \(one("phone-pin").exists)"); XCTAssertTrue(one("free-title").exists && title() != "Explore San Francisco")
    drag(); drag(); shot("ends-moved")
    tap("locate"); sleep(3); shot("ends-locate")
    server("open"); start([]); server("up")
  }
  /// The map, from well above any sheet and left of its buttons. A swipe on the app itself lands on the sheet.
  func drag() {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.3)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.3)))
    sleep(2)
  }
  /// The location button goes from a point chosen by hand to the rider.
  func testF11Located() {
    start()
    tap("phone-search"); tap("free-choice", "Use a map point"); shot("point-before"); drag(); drag(); shot("point-moved")
    tap("free-point"); sleep(2); shot("chosen"); say("chosen: \(title())")
    tap("locate"); sleep(3); shot("located")
  }
  /// A kept trip, moved to now, as `-phoneTrip <hex>`: UserDefaults reads that as data.
  func kept(_ change: (inout [String: Any]) -> Void = { _ in }) -> [String] {
    let done = expectation(description: "trip"); var raw = Data()
    URLSession.shared.dataTask(with: URL(string: "http://localhost:8787/trip")!) { d, _, _ in raw = d ?? Data(); done.fulfill() }.resume()
    wait(for: [done], timeout: 10)
    guard var trip = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] else { say("MISSING trip"); return [] }
    change(&trip)
    let data = try! JSONSerialization.data(withJSONObject: trip)
    return ["-phoneTrip", "<" + data.map { String(format: "%02x", $0) }.joined() + ">"]
  }
  /// A subscription that ends on a trip, by way of the paywall: the free map has no trip, and answers taps.
  func testF12Trip() {
    server("closed"); start(["-home", "phone"]); say("closed: free \(one("free-title").exists)")
    server("open"); start([]); server("up")
    start(["-home", "phone"] + kept()); say("trip: \(one("phone-trip").exists)"); shot("trip-before")
    server("locked"); sleep(30); shot("trip-after"); say("after: \(title()) trip \(one("phone-trip").exists)")
    XCTAssertTrue(one("free-title").exists); XCTAssertFalse(one("phone-trip").exists)
    search("haight pierce"); row("Haight St & Pierce St"); shot("trip-stop"); XCTAssertTrue(title().contains("Haight"))
    server("open"); start([]); server("up")
  }

  // MARK: - The home's follow-up

  /// The home a few miles from the rider: their own walks, and when to leave. Then the same in large text.
  func testG1Moved() {
    for (n, size) in [("moved", ""), ("moved-large", "UICTContentSizeCategoryAccessibilityL")] {
      start(["-home", "phone"], size: size); shot("\(n)-before")
      for _ in 0..<5 { drag() }
      sleep(8); shot(n); say("\(n): " + app.buttons.matching(identifier: "phone-row").allElementsBoundByIndex.prefix(8).map(\.label).joined(separator: " || "))
      say("\(n) stops: " + app.buttons.matching(NSPredicate(format: "label CONTAINS 'walk'")).allElementsBoundByIndex.prefix(8).map(\.label).joined(separator: " || "))
      if n == "moved" { audit(n) } else { app.swipeUp(); shot("\(n)-end") }
    }
  }
  /// Where VoiceOver's box is on the vehicles that are drawn: each picture is between two readings of the boxes.
  func testG2Boxes() {
    start(["-home", "phone"], zoom: true)
    let less = app.buttons["Zoom out"].firstMatch
    if less.waitForExistence(timeout: 5) { for _ in 0..<8 where less.isEnabled { less.tap(); usleep(500_000) } } else { say("MISSING Zoom out") }
    for i in 0..<3 {
      let all = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'phone-vehicle-'")).allElementsBoundByIndex.prefix(4)
      let read = { all.filter(\.exists).map { "\($0.identifier) \($0.frame)" }.joined(separator: " | ") }
      say("boxes \(i) before: \(read())")
      try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/boxes-\(i).png"))
      say("boxes \(i) after: \(read())"); sleep(5)
    }
  }
  /// iPad: a line's card with the whole city in view, by day and by night.
  func testG3Pad() {
    XCUIDevice.shared.orientation = .landscapeLeft; sleep(2)
    for night in [false, true] {
      start(["-home", "phone"], night: night, zoom: true)
      tap("phone-row")
      let less = app.buttons["Zoom out"].firstMatch
      if less.waitForExistence(timeout: 5) { for _ in 0..<8 where less.isEnabled { less.tap(); usleep(500_000) } } else { say("MISSING Zoom out") }
      sleep(2); shot(night ? "pad-line-night" : "pad-line")
    }
  }

  // MARK: - The sheet pulled down

  var handle: XCUIElement { app.descendants(matching: .any).matching(identifier: "sheet-grabber").allElementsBoundByIndex.first { $0.exists && $0.isHittable } ?? one("sheet-grabber") }
  func pull(from y: Double, by: Double) {
    let at = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width * 0.4, dy: y))
    at.press(forDuration: 0.05, thenDragTo: at.withOffset(CGVector(dx: 0, dy: by))); sleep(1)
  }
  /// By its list, and up again by its heading, with a picture of each. The map should be as before.
  func lowered(_ n: String, list: Double = 200) {
    guard handle.waitForExistence(timeout: 20) else { say("MISSING handle \(n)"); shot("no-handle-\(n)"); return XCTFail("no handle") }
    let usual = handle.frame.midY, height = app.frame.height
    shot("\(n)-usual"); pull(from: usual + list, by: 130)
    let low = handle.frame.midY; shot("\(n)-low"); say("\(n): handle \(usual) low \(low) of \(height)")
    XCTAssertGreaterThan(low, height * 0.75, n)
    pull(from: low + 30, by: -130)
    let back = handle.frame.midY; shot("\(n)-back"); say("\(n): back \(back)")
    XCTAssertEqual(back, usual, accuracy: 4, n)
  }
  func testH1Home() {
    start(["-home", "phone"]); lowered("home"); audit("home-back")
    let usual = handle.frame.midY
    handle.tap(); sleep(1); say("pressed: \(handle.frame.midY)"); XCTAssertLessThan(handle.frame.midY, usual - 50)
    handle.tap(); sleep(1); say("pressed again: \(handle.frame.midY)"); XCTAssertGreaterThan(handle.frame.midY, app.frame.height * 0.75); shot("home-pressed-low")
    handle.tap(); sleep(1)
    start(["-home", "phone"], night: true); lowered("home-night")
  }
  func testH2Stop() {
    start(["-home", "phone"]); tap("phone-stop"); lowered("stop", list: 150)
    for (i, y) in [110.0, 190, 250].enumerated() { lowered("stop-\(i)", list: y) }
    tap("phone-way"); for (i, y) in [110.0, 150, 190, 250].enumerated() { lowered("way-\(i)", list: y) }
    // By the handle itself, which is a button too.
    let usual = handle.frame.midY
    pull(from: usual, by: 130); say("by the handle: \(usual) low \(handle.frame.midY)"); XCTAssertGreaterThan(handle.frame.midY, app.frame.height * 0.75)
    pull(from: handle.frame.midY, by: -130); say("and back: \(handle.frame.midY)"); XCTAssertEqual(handle.frame.midY, usual, accuracy: 4)
    handle.tap(); sleep(1); say("way pressed: \(handle.frame.midY)"); XCTAssertGreaterThan(handle.frame.midY, app.frame.height * 0.75)
    handle.tap(); sleep(1); say("way pressed again: \(handle.frame.midY)"); XCTAssertEqual(handle.frame.midY, usual, accuracy: 4)
  }
  func testH3Plan() {
    start(["-home", "phone"]); tap("phone-search"); tap("phone-plan"); sleep(2); lowered("plan", list: 90)
  }
  func testH4Trip() {
    start(["-home", "phone"] + kept()); _ = one("phone-trip").waitForExistence(timeout: 12); lowered("trip", list: 150)
  }
  func testH5Free() {
    start(); lowered("free")
    search("haight pierce"); row("Haight St & Pierce St"); lowered("free-stop", list: 110)
  }
  func testH6Pad() {
    XCUIDevice.shared.orientation = .portrait; sleep(2)
    start(["-home", "phone"]); lowered("pad-home"); tap("phone-stop"); lowered("pad-stop", list: 150); lowered("pad-stop-1", list: 220)
  }
}
