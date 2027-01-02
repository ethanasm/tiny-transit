import XCTest

/// Saved commutes on the phone's new home. A1 saves one, and the others go on with what it kept, so the order matters. TEST_RUNNER_OUT is the folder.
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

  func list() { tap("phone-search"); tap("phone-saved"); sleep(1) }
  func edit(_ name: String) { app.buttons["Edit \(name)"].firstMatch.tap(); sleep(1) }
  func rename(_ name: String) {
    let field = one("commute-name")
    field.tap(); field.press(forDuration: 1.2)
    if app.menuItems["Select All"].waitForExistence(timeout: 3) { app.menuItems["Select All"].tap() } else { say("MISSING Select All") }
    app.typeText(name + "\n"); sleep(1)
  }
  func press(_ label: String) {
    let b = app.buttons[label].firstMatch
    if b.waitForExistence(timeout: 5) { b.tap(); sleep(2) } else { say("MISSING button \(label)"); shot("missing-\(label)") }
  }

  func testA1Save() {
    start()
    shot("home-none"); say("commute before: \(one("phone-commute").exists)")
    list(); shot("list-empty"); audit("list-empty")
    press("Plan a trip")
    let to = one("field-to")
    if to.waitForExistence(timeout: 8) { to.tap(); app.typeText("Embarcadero") } else { say("MISSING field-to"); shot("no-search") }
    sleep(2); shot("plan-search")
    let place = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'place-' AND label BEGINSWITH 'Embarcadero'")).firstMatch
    if place.waitForExistence(timeout: 8) { place.tap() } else { say("MISSING place") }
    sleep(6); shot("options")
    tap("save-commute"); sleep(2); shot("form-new"); audit("form-new")
    rename("Work"); shot("form-named")
    press("Save commute"); shot("after-save")
    say("title after save \(app.staticTexts["Saved commutes"].exists)")
    press("Close"); shot("after-close")
    start(); sleep(4); shot("home"); audit("home")
    say("row: \(one("phone-commute").label) at \(place("phone-commute")) stops at \(place("phone-stop"))")
    tap("phone-nearby"); shot("home-tall")
    start(); tap("phone-commute"); sleep(5); shot("row-opens-trip")
  }


  func testA2Edit() {
    start(); list(); shot("list"); audit("list")
    edit("Work"); shot("form-edit"); audit("form-edit")
    let later = app.switches.element(boundBy: 1)
    if later.exists { later.switches.firstMatch.exists ? later.switches.firstMatch.tap() : later.tap(); sleep(1) } else { say("MISSING switch") }
    shot("form-later")
    press("Save commute"); edit("Work"); shot("form-later-kept")
    press("Delete commute"); shot("delete"); press("Cancel")
    rename(" "); press("Save commute"); shot("unnamed")
  }

  func testA3Large() {
    start(size: "UICTContentSizeCategoryAccessibilityL")
    sleep(4); shot("large-home"); list(); shot("large-list")
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Edit'")).firstMatch.tap(); sleep(1); shot("large-form")
    app.swipeUp(); shot("large-form-end")
  }

  func testA4Night() {
    start(night: true)
    sleep(4); shot("night-home"); list(); shot("night-list")
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Edit'")).firstMatch.tap(); sleep(1); shot("night-form")
  }

  func testA5Offline() {
    start(); sleep(4); say("live: \(one("phone-commute").label)")
    server("down"); sleep(75); shot("offline"); say("offline: \(one("phone-commute").label)")
    server("up"); sleep(20); say("back: \(one("phone-commute").label)")
  }

  /// Last, as it deletes the one that the others show.
  func testA6Delete() {
    start(); list()
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Edit'")).firstMatch.tap(); sleep(1)
    press("Delete commute")
    app.alerts.buttons["Delete commute"].firstMatch.tap(); sleep(2); shot("deleted")
    press("Close"); sleep(2); say("commute after delete: \(one("phone-commute").exists)"); shot("home-after-delete")
  }
}
