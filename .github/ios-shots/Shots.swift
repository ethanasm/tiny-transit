import XCTest

final class Shots: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "me.ethanasm.tinytransit")
  var out: String { ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/shots" }
  func shot(_ n: String) {
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png"))
    print("SHOTS \(n)")
  }
  func testMarket() {
    continueAfterFailure = true
    app.launchArguments = ["-baseURL", "http://localhost:8787", "-mapLighting", "day", "-fixture", "1", "-allSF", "0"]
    app.launch()
    sleep(10); shot("market")
    for i in 1...3 { app.pinch(withScale: 2, velocity: 1.5); sleep(3); shot("market-zoom\(i)") }
  }
}
