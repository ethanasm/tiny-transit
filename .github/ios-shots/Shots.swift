import XCTest

final class Shots: XCTestCase {
  func testPlans() {
    let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
    let out = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots"
    for look in [XCUIDevice.Appearance.light, .dark] {
      XCUIDevice.shared.appearance = look
      app.launchArguments = ["-paywall", "plans"]
      app.launch()
      let buy = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Start free trial'")).firstMatch
      XCTAssert(buy.waitForExistence(timeout: 60))
      // The sample shop answers as Apple does when a purchase is cancelled.
      buy.tap()
      sleep(3)
      try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)-\(look == .dark ? "dark" : "light").png"))
    }
  }
}
