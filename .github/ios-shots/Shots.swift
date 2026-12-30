import XCTest

final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  let env = ProcessInfo.processInfo.environment
  var out: String { env["OUT"] ?? "/tmp/shots" }
  var after: Bool { env["AFTER"] == "1" }

  func say(_ s: String) { print("SHOTS \(after ? "after" : "before"): \(s)") }
  func shot(_ n: String) {
    sleep(2)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
  }
  func launch(_ look: String) {
    app.terminate()
    app.launchArguments = ["-baseURL", "http://localhost:8787", "-mapLighting", look, "-allSF", "1"]
    app.launch()
    sleep(14)
  }

  func testOpening() {
    continueAfterFailure = true
    if env["ASK"] == "1" {
      launch("day")
      shot("1-ask")
      return
    }
    if env["ASK"] == "2" {
      launch("day")
      shot("8-buses")
      if after {
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS '38R'")).firstMatch
        say("bus row \(row.exists) \(row.exists ? row.label : "")")
        if row.exists {
          row.tap(); sleep(4); shot("9-bus-board")
          say("board: " + app.buttons.matching(NSPredicate(format: "label CONTAINS 'Muni bus'")).allElementsBoundByIndex.prefix(4).map(\.label).joined(separator: " | "))
          app.buttons["Close stop"].firstMatch.tap(); sleep(2)
        }
        let shut = app.buttons["Close departures near you"].firstMatch
        if shut.exists { shut.tap(); sleep(2) }
      }
      app.buttons["Center on my location"].firstMatch.tap(); sleep(3)
      if after { app.buttons["Close departures near you"].firstMatch.tap(); sleep(2) }
      for _ in 0..<4 where app.buttons["Zoom in"].firstMatch.isEnabled { app.buttons["Zoom in"].firstMatch.tap(); sleep(1) }
      sleep(3); shot("10-street")
      let pole = app.descendants(matching: .any).matching(NSPredicate(format: "label ENDSWITH 'bus stop'")).firstMatch
      say("pole \(pole.exists) \(pole.exists ? "\(pole.label) \(pole.value ?? "")" : "")")
      if after, pole.exists {
        pole.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap(); sleep(4); shot("11-tapped")
      }
      return
    }
    launch("day")
    shot("2-opening")
    guard after else { return }
    let list = app.descendants(matching: .any)["city-nearby"].firstMatch
    say("list \(list.exists) \(list.frame)")
    let rows = app.buttons.matching(NSPredicate(format: "label CONTAINS 'leave '"))
    say("rows \(rows.count): " + rows.allElementsBoundByIndex.prefix(5).map(\.label).joined(separator: " | "))
    if rows.count > 2 {
      rows.element(boundBy: 2).tap()
      sleep(4)
      shot("3-board")
      let close = app.buttons["Close stop"].firstMatch
      if close.exists { close.tap(); sleep(3); shot("4-back") } else { say("no board") }
    }
    let shut = app.buttons["Close departures near you"].firstMatch
    if shut.exists { shut.tap(); sleep(2); shot("5-closed") }
    app.buttons["Center on my location"].firstMatch.tap()
    sleep(3)
    say("back \(list.exists)")
    launch("night")
    shot("6-night")
    XCUIDevice.shared.orientation = .landscapeLeft
    sleep(4)
    shot("7-landscape")
    XCUIDevice.shared.orientation = .portrait
  }
}
