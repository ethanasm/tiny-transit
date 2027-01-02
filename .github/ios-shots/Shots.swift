import XCTest

/// The phone's new home, a stop both ways and one way from it. TEST_RUNNER_OUT is the folder.
final class Shots: XCTestCase {
  /// More to launch with.
  var extra: [String] = []
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  var out: String { ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots" }

  override func setUp() { continueAfterFailure = true }

  func start(_ args: [String] = ["-home", "phone"], night: Bool = false, size: String = "", wait: UInt32 = 9) {
    app.launchArguments = (size.isEmpty ? [] : ["-UIPreferredContentSizeCategoryName", size])
      + ["-baseURL", "http://localhost:8787", "-mapLighting", night ? "night" : "day", "-fixture", "", "-allSF", "1", "-zoomButtons", "0"] + extra + args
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

  // MARK: - iPad, upright and on its side

  private func turn(_ to: UIDeviceOrientation) { XCUIDevice.shared.orientation = to; sleep(3) }

  private func pad(_ n: String) {
    ride(); shot("\(n)-depart"); audit("\(n)-depart"); words()
    tap("phone-onward", "on board"); shot("\(n)-aboard")
    sleep(1); tap("phone-onward", "At my stop"); shot("\(n)-transfer"); words()
    ride(2, aboard: true, off: true); tap("phone-onward"); shot("\(n)-finished")
    ride(1, aboard: true); server("late"); sleep(20); shot("\(n)-late")
    if tap("phone-connection") { shot("\(n)-change"); tap("phone-see"); shot("\(n)-change-next") }
    server("up")
  }
  func testC1PadTall() { turn(.portrait); pad("tall") }
  func testC2PadSide() { turn(.landscapeLeft); pad("side") }
  /// A trip keeps its place as the iPad turns, and its Lock Screen card.
  func testC3PadTurn() {
    turn(.portrait); ride(); tap("phone-onward", "on board"); turn(.landscapeLeft); shot("turned-side"); words()
    turn(.portrait); shot("turned-back"); words()
    ride(size: "UICTContentSizeCategoryAccessibilityL"); shot("large-tall"); turn(.landscapeLeft); shot("large-side"); turn(.portrait)
    ride(night: true); shot("night-tall"); tap("phone-updates"); app.alerts.buttons["Allow updates"].firstMatch.tap(); sleep(2)
    lock("pad")
  }

  // MARK: - Watch My Train. The app needs subscriber.patch, and an iPad the device family "1,2".

  private func said(_ n: String) { say("\(n): \(one("phone-said").exists ? one("phone-said").label : "nothing") | \(one("phone-trip-title").label)") }
  /// Starts without the links of an earlier test.
  private func clean() { extra = ["-sharedRides", "<>"] }
  /// In the sheet, which an iPad doesn't have in the middle.
  private func up() {
    let at = { self.app.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: $0)) }
    at(0.85).press(forDuration: 0.05, thenDragTo: at(0.6)); sleep(1)
  }
  /// To the row, which is asked for once the trip is there and can be under the fold.
  private func share() {
    _ = one("phone-share").waitForExistence(timeout: 15)
    for _ in 0..<3 where !one("phone-share").isHittable { up() }
    tap("phone-share")
  }
  /// A link from nothing to ended, with an end that fails first.
  private func sharing(_ n: String) {
    clean(); server("share-on"); ride(); _ = one("phone-share").waitForExistence(timeout: 15)
    shot("\(n)-row"); audit("\(n)-row"); share(); shot("\(n)-create"); audit("\(n)-create")
    tap("phone-link"); _ = one("phone-copy").waitForExistence(timeout: 10); shot("\(n)-ready"); said("\(n) ready"); audit("\(n)-ready")
    tap("phone-copy"); shot("\(n)-copied"); said("\(n) copied")
    server("share-stuck"); tap("phone-revoke"); sleep(2); shot("\(n)-stuck"); said("\(n) stuck")
    server("share-on"); tap("phone-revoke"); sleep(2); shot("\(n)-revoked")
    if app.alerts["Link revoked"].exists { app.alerts.buttons["Done"].firstMatch.tap() } else { say("MISSING revoked alert") }
    sleep(1); shot("\(n)-again"); said("\(n) again")
  }
  func testD1Share() { sharing("share") }
  func testD2ShareLimits() {
    clean(); server("share-full"); ride(); share(); tap("phone-link"); sleep(1); shot("share-full"); said("full")
    // No word of the ride's vehicle.
    server("share-on"); start(["-home", "phone", "-tripUpdatesShown", "1"] + kept { trip in
      guard var plan = trip["trip"] as? [String: Any], var legs = plan["legs"] as? [[String: Any]] else { return }
      legs = legs.map { var leg = $0; leg["vehicleId"] = ""; leg["later"] = nil; return leg }
      plan["legs"] = legs; trip["trip"] = plan
    })
    share(); shot("share-no-vehicle"); say("no vehicle: create \(one("phone-link").exists)")
    // The link stays when the app starts again on the same ride.
    ride(1, aboard: true); share(); tap("phone-link"); sleep(1); extra = []; ride(1, aboard: true); share(); shot("share-kept"); say("kept: \(one("phone-copy").exists)")
  }
  func testD3ShareOff() {
    clean(); server("share-off"); ride(); sleep(4); say("off: row \(one("phone-share").exists)"); shot("share-off"); server("share-on")
  }
  func testD4ShareLooks() {
    clean(); server("share-on"); ride(night: true); share(); tap("phone-link"); sleep(1); shot("share-night")
    ride(size: "UICTContentSizeCategoryAccessibilityL"); share(); shot("share-large"); up(); shot("share-large-end")
  }
  func testE1PadShareTall() { turn(.portrait); sharing("tall-share") }
  func testE2PadShareSide() { turn(.landscapeLeft); sharing("side-share"); turn(.portrait) }
  /// The sheet and its link stay as the iPad turns.
  func testE3PadShareTurn() {
    clean(); server("share-on"); turn(.portrait); ride(); share(); tap("phone-link"); sleep(1); turn(.landscapeLeft); shot("share-turned-side"); say("turned: \(one("phone-copy").exists)")
    turn(.portrait); shot("share-turned-back"); say("turned back: \(one("phone-copy").exists)")
    ride(size: "UICTContentSizeCategoryAccessibilityL"); share(); shot("share-large-tall"); turn(.landscapeLeft); shot("share-large-side"); turn(.portrait)
  }

  // MARK: - Pair a display, which needs subscriber.patch too.

  private func press(_ label: String) {
    let e = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
    for _ in 0..<4 where e.exists && !e.isHittable { up() }
    if e.waitForExistence(timeout: 8) { e.tap(); sleep(1) } else { say("MISSING \(label)"); shot("missing-\(label)") }
  }
  private func code() {
    let field = one("display-code")
    if field.waitForExistence(timeout: 8) { field.tap(); field.typeText("482915"); sleep(1) } else { say("MISSING display-code"); shot("missing-display-code") }
  }
  private func pairing(_ n: String, turned: Bool = false) {
    server("member"); start(); tap("account"); shot("\(n)-account"); press("Pair a display"); shot("\(n)-code"); audit("\(n)-code")
    code(); press("Check code"); sleep(1); shot("\(n)-confirm"); audit("\(n)-confirm")
    if turned {
      turn(.landscapeLeft); shot("\(n)-confirm-turned"); say("turned: confirm \(app.buttons["Confirm pairing"].exists)")
      turn(.portrait); shot("\(n)-confirm-back"); say("turned back: confirm \(app.buttons["Confirm pairing"].exists)")
    }
    press("Confirm pairing"); sleep(1); shot("\(n)-connected"); sleep(21); shot("\(n)-list"); audit("\(n)-list")
    press("Done"); shot("\(n)-done"); server("nobody")
  }
  func testF1Pair() { pairing("pair", turned: true) }
  func testF2PadPair() { turn(.portrait); pairing("tall-pair"); turn(.landscapeLeft); pairing("side-pair"); turn(.portrait) }
}
