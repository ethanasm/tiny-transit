import XCTest

/// The phone's new home, a stop both ways and one way from it. TEST_RUNNER_OUT is the folder.
final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  var out: String { ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots" }

  override func setUp() { continueAfterFailure = true }

  func start(_ args: [String] = ["-home", "phone"], night: Bool = false, size: String = "", timed: Bool = true, wait: UInt32 = 9) {
    app.launchArguments = (size.isEmpty ? [] : ["-UIPreferredContentSizeCategoryName", size])
      + ["-baseURL", "http://localhost:8787", "-mapLighting", night ? "night" : "day", "-fixture", "", "-allSF", "1", "-zoomButtons", "0", "-tripTimes", timed ? "1" : "0"] + args
    app.launch()
    sleep(wait)
    if args.contains("phone"), !args.contains("-phoneTrip"), !one("phone-nearby").waitForExistence(timeout: 15) { say("MISSING phone home"); shot("no-home") }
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
  func ride(_ step: Int = 0, aboard: Bool = false, off: Bool = false, night: Bool = false, size: String = "", push: Bool = true) {
    start(["-home", "phone"] + (push ? ["-tripUpdatesShown", "1"] : []) + kept { ($0["step"], $0["aboard"], $0["sure"], $0["off"]) = (step, aboard, aboard, off) }, night: night, size: size)
    if !one("phone-trip").waitForExistence(timeout: 12) { say("MISSING trip sheet"); shot("no-trip") }
  }
  func words() { say("fact: \(one("phone-fact").label) | \(app.buttons.allElementsBoundByIndex.prefix(30).map(\.label).joined(separator: " | "))") }
  func lock(_ n: String) {
    XCUIDevice.shared.press(.home); sleep(3); shot("\(n)-island")
    let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    board.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.03)).press(forDuration: 1.5); shot("\(n)-expanded")
    XCUIDevice.shared.press(.home); sleep(1)
    let lock = NSSelectorFromString("pressLockButton")
    if XCUIDevice.shared.responds(to: lock) { XCUIDevice.shared.perform(lock); sleep(3); XCUIDevice.shared.press(.home); sleep(3) }
    shot("\(n)-lock")
  }
  func open() { XCUIDevice.shared.press(.home); sleep(1); app.activate(); sleep(4) }

  /// Every part of the trip, from the walk to its end.
  func testA1Trip() {
    ride(); shot("depart"); audit("depart"); words()
    tap("phone-onward", "on board"); shot("aboard"); words()
    sleep(1); tap("phone-onward", "At my stop"); shot("transfer"); words()
    sleep(1); tap("phone-onward", "on board"); shot("aboard-2"); words()
    tap("phone-back"); shot("aside"); say("return: \(one("phone-return").label)")
    tap("phone-return"); shot("returned")
    tap("phone-stop-trip"); shot("stop-question")
    app.alerts.buttons["Stop trip"].firstMatch.tap(); sleep(2); shot("stopped")
    ride(2, aboard: true, off: true); shot("off"); words()
    tap("phone-onward"); shot("finished"); audit("finished"); tap("phone-trip-done"); shot("finished-home")
  }
  /// The question, both answers, and the Lock Screen.
  func testA2Updates() {
    ride(); tap("phone-updates"); shot("question"); audit("question")
    app.alerts.buttons["Continue without updates"].firstMatch.tap(); sleep(1); shot("refused"); words()
    tap("phone-updates"); app.alerts.buttons["Allow updates"].firstMatch.tap(); sleep(2)
    let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"].firstMatch
    if allow.waitForExistence(timeout: 2) { allow.tap() }
    shot("allowed"); words()
    lock("walk"); open()
    tap("phone-onward", "on board"); sleep(1); lock("aboard"); open()
    tap("phone-updates"); shot("turn-off"); app.alerts.buttons["Turn off updates"].firstMatch.tap(); sleep(1); shot("turned-off")
  }
  /// A connection that can't be made, one the reports don't confirm, and a train that has gone.
  func testA3Changes() {
    ride(1, aboard: true); server("late"); sleep(20); shot("late"); words()
    if tap("phone-connection") { shot("change"); audit("change"); tap("phone-see"); shot("change-next"); tap("phone-use"); shot("changed"); words() }
    server("gone"); ride(1); _ = one("phone-own").waitForExistence(timeout: 90); shot("gone"); words()
    if tap("phone-own") { shot("own"); tap("phone-see"); shot("own-next"); tap("phone-use"); shot("own-used") }
    server("up")
  }
  func testA4Offline() {
    ride(1, aboard: true); server("down"); sleep(75); shot("offline"); words(); audit("offline")
    tap("phone-reconnect"); shot("reconnecting"); sleep(6); shot("still-offline"); words()
    server("up"); sleep(20); shot("recovered"); words(); say("status \(one("phone-status").label)")
  }
  func testA5Looks() {
    ride(night: true); shot("night"); tap("phone-updates"); app.alerts.buttons["Allow updates"].firstMatch.tap(); sleep(2)
    lock("night"); open(); app.terminate()
    ride(size: "UICTContentSizeCategoryAccessibilityL"); shot("large"); app.swipeUp(); shot("large-end")
    ride(push: false); shot("without-question"); words()
  }
  /// Planned in the app: the question comes after Start, and another trip asks first.
  func testA6Planned() {
    start(["-home", "phone", "-tripUpdatesShown", "1"])
    plan("Glen Park"); shot("options")
    if tap("city-start") { sleep(1); shot("started") }
    let no = app.alerts.buttons["Continue without updates"].firstMatch
    if no.waitForExistence(timeout: 3) { no.tap() } else { say("MISSING question after start") }
    sleep(1); shot("planned"); words()
    tap("phone-back"); plan("Powell"); shot("replace")
  }
  /// What was there is taken out, and the first place found is picked.
  func type(_ to: String, in field: XCUIElement) {
    field.tap()
    let old = (field.value as? String ?? "").count
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: min(old, 40)) + to)
    // Not a row of the nearby list behind it, which can begin with the same name.
    let found = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND NOT label CONTAINS 'Arrives' AND NOT label CONTAINS 'min'", to)).firstMatch
    if found.waitForExistence(timeout: 10) { found.tap() } else { say("MISSING match \(to)"); shot("missing-match") }
    sleep(6)
  }
  func plan(_ to: String) {
    tap("phone-search"); tap("phone-plan"); sleep(3)
    let field = app.textFields["field-to"].firstMatch
    if field.exists { type(to, in: field) } else { say("MISSING field") }
  }
  // MARK: - Planning

  /// From the search bar to the first page, with the place to go to picked there.
  func planning(_ to: String?) {
    tap("phone-search"); tap("phone-plan")
    if !one("phone-planning").waitForExistence(timeout: 8) { say("MISSING planning"); shot("no-planning") }
    guard let to else { return }
    tap("phone-to"); sleep(2)
    let field = app.textFields["field-to"].firstMatch
    if field.waitForExistence(timeout: 5) { type(to, in: field) } else { say("MISSING field-to"); shot("missing-field") }
  }
  func found(_ n: String) {
    if !one("phone-choice").waitForExistence(timeout: 20) { say("MISSING trips for \(n)") }
    shot(n); say("\(n): " + app.buttons.matching(identifier: "phone-choice").allElementsBoundByIndex.prefix(10).map(\.label).joined(separator: " || "))
  }
  /// The first trip that says `words`, or the first of all.
  func choose(_ words: String? = nil) {
    let some = words.map { one("phone-choice", $0) }
    if let some, some.waitForExistence(timeout: 3) { some.tap(); sleep(1) } else { if let words { say("no trip with \(words)") }; tap("phone-choice") }
  }
  /// To a place and back, leaving now, with the trip on the map, and started.
  func testC1Plan() {
    start(timed: false); planning(nil); shot("plan-empty"); audit("plan-empty")
    tap("phone-find"); shot("plan-hint")
    planned("Ferry Building")
    shot("plan"); tap("phone-find"); found("trips"); audit("trips")
    choose("1 transfer"); shot("trip-change"); audit("trip-change")
    if tap("phone-change") { shot("change-told"); app.alerts.buttons["OK"].firstMatch.tap() }
    if tap("phone-leg") { shot("leg-told"); app.alerts.buttons["OK"].firstMatch.tap() }
    app.buttons["Back"].firstMatch.tap(); sleep(1); shot("trips-back")
    choose("No transfers"); shot("trip-direct")
    if tap("phone-save-commute") { shot("save-commute"); app.buttons.matching(NSPredicate(format: "label == %@", "Save commute")).allElementsBoundByIndex.last { $0.isHittable }?.tap(); sleep(2); shot("commute-saved") }
    if app.buttons["Close"].firstMatch.exists { app.buttons["Close"].firstMatch.tap(); sleep(1); shot("trip-after-saving") }
    if tap("phone-start") { sleep(3); shot("started") }
    tap("phone-back"); shot("home-after")
    // Another one over the trip under way asks first.
    planning("Powell"); tap("phone-find"); found("trips-powell"); choose()
    if tap("phone-start") { shot("replace"); app.alerts.buttons["Start this trip"].firstMatch.tap(); sleep(3); shot("replaced") }
  }
  /// On the page that is open.
  func planned(_ to: String) {
    tap("phone-to"); sleep(2)
    let field = app.textFields["field-to"].firstMatch
    if field.waitForExistence(timeout: 5) { type(to, in: field) } else { say("MISSING field-to"); shot("missing-field") }
  }
  /// For another time: the editor, trips by the timetable, and the steps of one.
  func testC2Time() {
    start(); planning("Ferry Building")
    tap("phone-time"); shot("time-now"); tap("phone-mode-arrive"); shot("time-arrive"); audit("time-arrive")
    app.buttons["Next day"].firstMatch.tap(); sleep(1); shot("time-tomorrow"); say("day: \(one("phone-day").label) \(one("phone-day").value ?? "")")
    tap("phone-time-apply"); found("timed-trips"); choose("1 transfer"); shot("timed-trip"); audit("timed-trip")
    app.swipeUp(); shot("timed-trip-end")
    if tap("phone-check") { shot("timed-check"); app.alerts.buttons["OK"].firstMatch.tap() }
    app.buttons["Back"].firstMatch.tap(); sleep(1)
    tap("phone-time"); tap("phone-mode-leave")
    app.buttons["Previous day"].firstMatch.tap(); sleep(1)
    // An hour that is over.
    let wheel = app.pickerWheels.element(boundBy: 2)
    if wheel.exists { wheel.adjust(toPickerWheelValue: "AM"); app.pickerWheels.element(boundBy: 0).adjust(toPickerWheelValue: "12") }
    sleep(1); shot("time-passed"); tap("phone-time-cancel"); shot("after-cancel")
  }
  /// Direct only, the other way round, and no answer.
  func testC3Empty() {
    start(); planning("Ferry Building"); tap("phone-find"); found("all")
    tap("phone-kind"); shot("kinds"); app.buttons["Direct only"].firstMatch.tap(); sleep(3); found("direct")
    tap("phone-kind"); app.buttons["Bus + rail"].firstMatch.tap(); sleep(3); found("mixed")
    tap("phone-turn"); sleep(3); found("turned")
    // A stop on the map or in the search comes over it, and closing that comes back.
    server("down"); sleep(110); shot("offline"); server("up")
  }
  func testC4Looks() {
    start(night: true); planning("Ferry Building"); shot("night-plan"); tap("phone-time"); tap("phone-mode-arrive"); shot("night-time"); tap("phone-time-cancel")
    tap("phone-find"); found("night-trips"); choose("1 transfer"); shot("night-trip")
    start(size: "UICTContentSizeCategoryAccessibilityL"); planning("Ferry Building"); shot("large-plan")
    tap("phone-time"); tap("phone-mode-arrive"); shot("large-time"); app.swipeUp(); shot("large-time-end"); tap("phone-time-cancel")
    tap("phone-find"); found("large-trips"); choose("1 transfer"); shot("large-trip"); app.swipeUp(); shot("large-trip-end")
  }
  /// The iPad's layouts, both ways up.
  func testC5Wide() {
    XCUIDevice.shared.orientation = .portrait
    for way in ["tall", "wide"] {
      if way == "wide" { XCUIDevice.shared.orientation = .landscapeLeft; sleep(2) }
      start(); planning("Ferry Building"); shot("\(way)-plan"); tap("phone-time"); tap("phone-mode-arrive"); shot("\(way)-time"); tap("phone-time-cancel")
      tap("phone-find"); found("\(way)-trips"); choose("1 transfer"); shot("\(way)-trip")
    }
  }

  /// What everybody has now.
  func testB1Before() {
    start(["-allSF", "1"])
    let where_ = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'Where to?'")).firstMatch
    if where_.waitForExistence(timeout: 8) { where_.tap() } else { say("MISSING where to") }
    let to = app.textFields["field-to"].firstMatch
    if to.waitForExistence(timeout: 8) { type("Balboa Park", in: to) }
    shot("before-options")
    if tap("city-start") {
      shot("before-trip")
      for _ in 0..<4 where !one("city-track").isHittable { app.swipeUp() }
      tap("city-track"); lock("before"); 
    }
  }
}
