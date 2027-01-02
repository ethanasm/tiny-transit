import XCTest

/// Metro Board's screens under Account. TEST_RUNNER_OUT is the folder. Needs serve.py on port 8787.
final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  var out: String { ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots" }

  override func setUp() { continueAfterFailure = true }

  func say(_ words: String) { print("SHOTS \(words)") }
  func shot(_ n: String) {
    sleep(1)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
  }
  func server(_ word: String) {
    let done = expectation(description: word)
    URLSession.shared.dataTask(with: URL(string: "http://localhost:8787/\(word)")!) { _, _, _ in done.fulfill() }.resume()
    wait(for: [done], timeout: 10)
  }
  @discardableResult func tap(_ name: String) -> Bool {
    let e = app.buttons[name].firstMatch
    guard e.waitForExistence(timeout: 10) else { say("MISSING \(name)"); shot("missing-\(name.replacingOccurrences(of: " ", with: "-"))"); return false }
    for _ in 0..<6 where !e.isHittable { app.swipeUp(velocity: .slow) }
    e.tap()
    return true
  }
  func sees(_ words: String) {
    let found = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.waitForExistence(timeout: 10)
    say("\(found ? "sees" : "MISSING") \(words)")
    XCTAssert(found, words)
  }
  func account(_ args: [String] = []) {
    app.launchArguments = ["-baseURL", "http://localhost:8787", "-pictureSession", "picture", "-fixture", "1", "-allSF", "1"] + args
    app.launch()
    tap("Account")
    sees("rider@example.com")
  }
  func type(_ code: String) {
    let field = app.textFields["display-code"].firstMatch
    guard field.waitForExistence(timeout: 8) else { return say("MISSING display-code") }
    field.tap()
    field.typeText(code)
  }
  func audit(_ n: String) {
    var lines: [String] = []
    do {
      try app.performAccessibilityAudit { issue in
        lines.append("\(issue.compactDescription) :: \(issue.element?.label ?? "-") \(issue.element.map { "\($0.frame)" } ?? "")")
        return true
      }
    } catch { lines.append("audit failed: \(error)") }
    lines.forEach { say("AUDIT \(n) \($0)") }
  }

  func testA1Flow() {
    server("reset"); server("off"); account(); shot("account-before")
    XCTAssertFalse(app.buttons["Pair a display"].exists)
    server("reset"); account(); shot("account-after")
    tap("Pair a display"); sees("Your displays"); shot("pair"); audit("pair")
    type("111111"); tap("Check code"); sees("Code not recognized"); shot("wrong")
    let field = app.textFields["display-code"].firstMatch
    field.tap(); field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6)); field.typeText("482917"); shot("typing")
    tap("Check code"); sees("Share departure times"); shot("confirm"); audit("confirm")
    tap("Confirm pairing"); sees("Display connected."); shot("connected")
    let revoke = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Revoke display'")).firstMatch
    for _ in 0..<4 where !revoke.isHittable { app.swipeUp(velocity: .slow) }
    revoke.tap(); sees("Display revoked."); shot("revoked")
  }
  func testA2Night() {
    XCUIDevice.shared.appearance = .dark
    server("reset"); account(); tap("Pair a display"); sees("Your displays"); shot("night-pair")
    type("482917"); tap("Check code"); sees("Share departure times"); shot("night-confirm")
    XCUIDevice.shared.appearance = .light
  }
  func testA3Large() {
    server("reset"); server("none")
    account(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
    tap("Pair a display"); shot("large-pair")
    type("482917"); tap("Check code"); sleep(2); shot("large-confirm"); app.swipeUp(); shot("large-confirm-2")
  }
}
