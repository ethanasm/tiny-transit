import XCTest

/// Leaves a trip every way there is, and says after each whether the app is still running.
final class Repro: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/repro"
  var name_ = ""

  func say(_ s: String) { print("REPRO \(name_): \(s)") }
  func shot(_ n: String) {
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(name_)-\(n).png"))
  }

  @discardableResult func tap(_ label: String, wait: Double = 12) -> Bool {
    let b = app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
    guard b.waitForExistence(timeout: wait) else { say("no button '\(label)'"); shot("missing-\(label.prefix(8))"); return false }
    b.tap()
    return true
  }

  func alive(_ what: String) -> Bool {
    sleep(2)
    let ok = app.state == .runningForeground
    say("\(ok ? "alive" : "CRASHED") after \(what)")
    shot(ok ? "end" : "crashed")
    return ok
  }

  func launch(_ args: [String]) {
    app.terminate()
    app.launchArguments = args
    app.launch()
  }

  func plan(to: String) -> Bool {
    let ask = app.buttons["city-where"]
    guard ask.waitForExistence(timeout: 20) else { say("no search"); shot("nosearch"); return false }
    ask.tap()
    let field = app.textFields["field-to"]
    guard field.waitForExistence(timeout: 10) else { say("no field"); return false }
    field.tap()
    field.typeText(to)
    let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'place-' AND label == %@", to)).firstMatch
    guard row.waitForExistence(timeout: 10) else { say("no result"); shot("noresult"); return false }
    row.tap()
    guard app.buttons["Preview trip →"].waitForExistence(timeout: 20) else { say("no options"); shot("nooptions"); return false }
    return true
  }

  func testLeave() {
    continueAfterFailure = true
    let ways: [(String, [String])] = [
      ("options-back", ["Back"]),
      ("preview-back-back", ["Preview trip →", "Back", "Back"]),
      ("start-topback", ["Preview trip →", "Start", "Back"]),
      ("track-topback", ["Preview trip →", "Track on Lock Screen", "Back"]),
      ("track-stop-back", ["Preview trip →", "Track on Lock Screen", "Stop tracking", "Back"]),
      ("start-next-topback", ["Preview trip →", "Track on Lock Screen", "Next step", "Back"]),
      ("start-finish", ["Preview trip →", "Start", "Next step", "Next step", "Finish"]),
    ]
    for round in 1...3 {
      for (n, steps) in ways {
        name_ = "\(round)-\(n)"
        launch(["-allSF", "1", "-mapLighting", "day"])
        guard plan(to: round == 2 ? "Balboa Park" : "Ferry Building") else { continue }
        sleep(round == 3 ? 17 : 2)  // Round 3 leaves after a refresh.
        for s in steps {
          guard tap(s, wait: 6) else { break }
          if app.state != .runningForeground { say("CRASHED on '\(s)'"); break }
        }
        _ = alive(steps.joined(separator: " > "))
      }
    }
  }

  func testMarket() {
    for round in 1...3 {
      name_ = "market-\(round)"
      launch(["-allSF", "0", "-mapLighting", "day", "-from", "powell", "-to", "castro"])
      let option = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'option-'")).firstMatch
      guard option.waitForExistence(timeout: 30) else { say("no options"); shot("nooptions"); continue }
      option.tap()
      if round == 2 { app.buttons["track"].tap() }
      sleep(3)
      app.buttons["all-options"].tap()
      sleep(1)
      app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Back to departures'")).firstMatch.tap()
      _ = alive("all options > back")
    }
  }
}
