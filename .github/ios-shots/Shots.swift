import XCTest

/// The new home's account and offer. TEST_RUNNER_OUT is the folder.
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

  private let offer = ["-home", "phone", "-shop", "sample", "-desk", "offer"]
  private func press(_ label: String) {
    let e = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
    for _ in 0..<4 where e.exists && !e.isHittable { app.swipeUp(velocity: .slow) }
    if e.waitForExistence(timeout: 8) { e.tap(); sleep(1) } else { say("MISSING \(label)"); shot("missing-\(label)") }
  }

  func testC1Guest() {
    server("guest"); start()
    tap("account"); shot("guest"); audit("guest")
    press("Sign in"); shot("login"); audit("login")
    press("Back"); press("Privacy & settings"); press("Clear recent searches"); shot("settings")
    press("Back"); press("Help & support"); shot("help")
    press("Open the map"); shot("home-again"); say("home again \(one("phone-nearby").isHittable) account \(one("phone-account").exists)")
  }
  func testC2Member() {
    server("member"); start()
    tap("account"); shot("account"); audit("account")
    press("Link web and iOS"); shot("link"); press("Back")
    press("Commuter Pro"); shot("manage"); audit("manage"); press("Back")
    press("Sign out"); shot("out"); press("Keep account")
    press("Delete account"); shot("delete"); audit("delete"); press("Keep account")
    // A stop pressed on the map closes the account.
    tap("phone-here"); shot("stop"); say("stop over account: \(one("phone-title").label) account \(one("phone-account").exists)")
    server("failing"); start(); tap("account"); press("Commuter Pro"); shot("failing")
  }
  func testC3Offer() {
    server("guest"); start(offer); shot("offer"); audit("offer")
    press("Monthly"); shot("offer-monthly")
    press("Start free trial"); shot("cancelled")
    press("Try again"); sleep(1); say("plans again \(app.buttons["Monthly, $1.99/month"].isSelected)")
    press("Sign in"); shot("offer-signin")
    press("Close"); shot("offer-closed"); say("home after offer \(one("phone-nearby").isHittable)")
  }
  func testC4Large() {
    let size = "UICTContentSizeCategoryAccessibilityL"
    server("member"); start(size: size); tap("account"); shot("large-account"); app.swipeUp(); shot("large-account-end")
    server("guest"); start(offer, size: size); shot("large-offer"); app.swipeUp(); shot("large-offer-end")
  }
  func testC5Night() {
    server("member"); start(night: true); tap("account"); shot("night-account"); press("Delete account"); shot("night-delete")
    server("guest"); start(offer, night: true); shot("night-offer")
  }
  func testC6Wide() {
    for (turn, name) in [(UIDeviceOrientation.portrait, "tall"), (.landscapeLeft, "side")] {
      XCUIDevice.shared.orientation = turn
      server("member"); start(); tap("account"); shot("\(name)-account"); press("Commuter Pro"); shot("\(name)-manage")
      server("guest"); start(offer); shot("\(name)-offer")
    }
  }
}
