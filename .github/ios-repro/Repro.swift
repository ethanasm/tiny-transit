import XCTest

final class Repro: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/repro"
  let after = ProcessInfo.processInfo.environment["AFTER"] == "1"

  func say(_ s: String) { print("REPRO \(after ? "after" : "before"): \(s)") }
  func shot(_ n: String) {
    sleep(2)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
  }
  func button(_ label: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch }
  @discardableResult func tap(_ b: XCUIElement, _ what: String) -> Bool {
    guard b.waitForExistence(timeout: 15) else { say("missing \(what)"); shot("missing-\(what.prefix(6))"); return false }
    b.tap()
    return true
  }
  func plan(_ args: [String]) -> Bool {
    app.terminate()
    app.launchArguments = ["-allSF", "1"] + args
    app.launch()
    guard tap(app.buttons["city-where"], "search"), tap(app.textFields["field-to"], "field") else { return false }
    app.textFields["field-to"].typeText("Ferry Building")
    guard tap(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'place-' AND label == 'Ferry Building'")).firstMatch, "result") else { return false }
    return button("Preview trip →").waitForExistence(timeout: 20)
  }

  func testShots() {
    continueAfterFailure = true
    for light in ["day", "night"] {
      guard plan(["-fixture", "1", "-mapLighting", light]) else { say("no plan"); continue }
      shot("\(light)-1-options")
      tap(button("Preview trip →"), "preview")
      shot("\(light)-2-preview")
      tap(button("Start"), "start")
      shot("\(light)-3-active")
    }
    app.terminate()
    app.launchArguments = ["-allSF", "0", "-fixture", "1", "-mapLighting", "day", "-from", "powell", "-to", "castro"]
    app.launch()
    if tap(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'option-'")).firstMatch, "option") {
      shot("market-following")
      if after {
        tap(app.buttons["end-ride"], "end-ride")
        say("market end: running \(app.state == .runningForeground), departures \(app.buttons["where"].waitForExistence(timeout: 8))")
      }
    }
  }

  /// With live vehicles, as Ethan had.
  func testLeave() {
    continueAfterFailure = true
    let ways: [[String]] = [[], ["Preview trip →"], ["Preview trip →", "Start"], ["Preview trip →", "Track on Lock Screen"],
                            ["Preview trip →", "Track on Lock Screen", "Next step"]]
    for steps in ways {
      guard plan(["-mapLighting", "day"]) else { say("no plan"); continue }
      for s in steps { tap(button(s), s) }
      if after { tap(app.buttons["city-end"], "end") } else {
        tap(button("Back"), "Back")
        if steps == ["Preview trip →"] { tap(button("Back"), "Back") }
      }
      sleep(2)
      say("\(steps) then leave: running \(app.state == .runningForeground), search \(app.buttons["city-where"].waitForExistence(timeout: 8))")
    }
  }
}
