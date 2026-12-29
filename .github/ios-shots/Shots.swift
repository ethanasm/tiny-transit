import XCTest

final class Shots: XCTestCase {
  let views: [(String, Double, Double, Double)] = [
    ("powell", 958.06, 421.35, 14),
    ("balboa", 633.87, 900.49, 28),
    ("castro", 729.84, 588.52, 16),
    ("wportal", 487.10, 743.73, 16),
    ("16th", 857.26, 572.38, 14),
    ("china", 950.00, 342.25, 16),
  ]

  func testCity() {
    continueAfterFailure = true
    let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
    let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots"
    for (name, x, y, scale) in views {
      app.terminate()
      app.launchArguments = ["-baseURL", "http://localhost:8787", "-allSF", "1", "-mapLighting", "day", "-shotX", "\(x)", "-shotY", "\(y)", "-shotScale", "\(scale)"]
      app.launch()
      sleep(12)
      try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(name).png"))
    }
  }

  /// The opening view with no trip saved, many times over, as launch timing varies.
  func testOpening() {
    continueAfterFailure = true
    let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
    let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots"
    for i in 1...40 {
      app.terminate()
      app.launchArguments = ["-baseURL", "http://localhost:8787", "-allSF", "0", "-tripFrom", "none", "-tripTo", "none"]
      app.launch()
      sleep(8)
      try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/open-\(i).png"))
    }
  }
}
