import XCTest

/// The widget's setup, its preview, and the real widget on the Home Screen. In order, as each needs what the one before saved.
final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  var out: String { ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots" }

  override func setUp() { continueAfterFailure = true }

  func start(_ args: [String] = ["-home", "phone"], night: Bool = false, size: String = "") {
    app.launchArguments = (size.isEmpty ? [] : ["-UIPreferredContentSizeCategoryName", size])
      + ["-baseURL", "http://localhost:8787", "-mapLighting", night ? "night" : "day", "-fixture", "", "-allSF", "1", "-zoomButtons", "0"] + args
    app.launch()
    sleep(9)
    if args.contains("phone"), !one("phone-nearby").waitForExistence(timeout: 20) { say("MISSING phone home"); shot("no-home") }
  }
  func shot(_ n: String) {
    sleep(1)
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
  @discardableResult func tap(_ id: String, _ label: String? = nil) -> Bool { press(one(id, label), "\(id) \(label ?? "")") }
  @discardableResult func press(_ e: XCUIElement, _ name: String) -> Bool {
    if e.waitForExistence(timeout: 8) { e.tap(); sleep(1); return true }
    say("MISSING \(name)"); shot("missing-\(name.filter(\.isLetter))"); return false
  }
  func button(_ name: String) { press(app.buttons[name].firstMatch, name) }

  func audit(_ n: String) {
    var lines: [String] = []
    func walk(_ e: XCUIElementSnapshot, _ depth: Int) {
      if !e.label.isEmpty || !e.identifier.isEmpty {
        let f = e.frame
        lines.append(String(repeating: " ", count: depth) + "[\(e.elementType.rawValue)] \(e.label) | \(e.identifier) | \(Int(f.minX)),\(Int(f.minY)) \(Int(f.width))x\(Int(f.height))")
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

  func open() {
    tap("map-menu")
    app.swipeUp(); sleep(1); shot("menu")
    tap("map-menu-widget"); sleep(2)
  }

  func testA1Setup() {
    start()
    shot("home-first"); open(); shot("setup-empty"); audit("setup")
    let choices = app.descendants(matching: .any).matching(identifier: "widget-choice")
    say("near: " + choices.allElementsBoundByIndex.map(\.label).joined(separator: " | "))
    tap("widget-choice", "Ocean Beach"); sleep(8); shot("preview-bus")
    say("bus face: \(one("widget-face").label)")
    button("Close"); shot("setup-saved")
    tap("widget-find"); sleep(1)
    // A new simulator's keyboard first explains itself.
    let keyboard = app.buttons["Continue"].firstMatch
    if keyboard.waitForExistence(timeout: 4) { keyboard.tap(); sleep(1) }
    app.typeText("16th St Mission"); sleep(1); shot("find")
    say("found: " + app.descendants(matching: .any).matching(identifier: "phone-found").allElementsBoundByIndex.map(\.label).joined(separator: " | "))
    tap("phone-found", "16th St Mission"); sleep(4); shot("ways")
    tap("widget-choice", "Antioch"); sleep(8); shot("preview-medium"); audit("preview")
    say("rail face: \(one("widget-face").label)")
    button("Change size"); shot("preview-small")
    button("Lock"); shot("preview-locked"); button("Unlock")
    button("Close"); shot("setup-two")
    // Without signal, for a stop that was never reached.
    server("down")
    tap("widget-choice"); sleep(8); shot("preview-lost"); say("lost face: \(one("widget-face").label)")
    button("Remove this favorite"); server("up"); shot("setup-removed")
  }

  func testA2HomeScreen() {
    start()
    XCUIDevice.shared.press(.home); sleep(2)
    for (i, name) in ["small", "medium"].enumerated() {
      board.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72)).press(forDuration: 2.5); sleep(1)
      let edit = board.buttons["Edit"].firstMatch
      if edit.waitForExistence(timeout: 5) { edit.tap(); sleep(1) }
      let add = board.buttons["Add Widget"].firstMatch
      guard add.waitForExistence(timeout: 5) else { say("MISSING add widget"); shot("no-add"); dump("no-add"); return }
      add.tap(); sleep(3); shot("gallery-\(name)")
      let search = board.searchFields.firstMatch
      guard search.waitForExistence(timeout: 5) else { say("MISSING gallery search"); dump("no-search"); return }
      search.tap(); search.typeText("Tiny Transit"); sleep(3); shot("gallery-found-\(name)")
      let found = board.cells.containing(NSPredicate(format: "label CONTAINS 'Tiny Transit'")).firstMatch
      let entry = found.exists ? found : board.staticTexts["Tiny Transit"].firstMatch
      guard entry.waitForExistence(timeout: 5) else { say("MISSING Tiny Transit in the gallery"); dump("no-entry"); return }
      entry.tap(); sleep(3)
      for _ in 0..<i { board.swipeLeft(); sleep(1) }
      shot("gallery-size-\(name)")
      let put = board.buttons.matching(NSPredicate(format: "label CONTAINS 'Add Widget'")).firstMatch
      guard put.waitForExistence(timeout: 5) else { say("MISSING put"); dump("no-put"); return }
      put.tap(); sleep(3)
      let done = board.buttons["Done"].firstMatch
      if done.exists { done.tap() } else { XCUIDevice.shared.press(.home) }
      sleep(14); shot("home-\(name)")
    }
    dump("home")
    let widget = board.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Haight' OR label CONTAINS '16th'")).firstMatch
    if widget.waitForExistence(timeout: 5) {
      say("widget: \(widget.label)")
      widget.tap(); sleep(10); shot("opened")
      say("opened: \(one("phone-title").label)")
    } else { say("MISSING widget on the Home Screen") }
  }
  func dump(_ n: String) { try? board.debugDescription.write(toFile: "\(out)/\(n).txt", atomically: true, encoding: .utf8) }

  func testA3NightAndLarge() {
    start(night: true); open(); shot("night-setup")
    start(size: "UICTContentSizeCategoryAccessibilityL"); open(); shot("large-setup")
    app.swipeUp(); shot("large-setup-end")
    tap("widget-saved"); sleep(5); shot("large-preview"); button("Change size"); shot("large-preview-small")
  }

  func testA4Before() {
    start(["-home", ""])
    tap("map-menu"); app.swipeUp(); sleep(1); shot("before-menu")
    say("row without the new home: \(one("map-menu-widget").exists)")
  }
}
