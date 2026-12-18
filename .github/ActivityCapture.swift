import XCTest


final class ActivityCapture: XCTestCase {
  @MainActor func capture(_ name: String) {
    let image = XCUIScreen.main.screenshot().pngRepresentation
    let png = XCTAttachment(data: image, uniformTypeIdentifier: "public.png")
    png.name = "TinyTransit-" + name
    png.lifetime = .keepAlways
    add(png)
  }

  @MainActor func testActivity() {
    let app = XCUIApplication()
    app.launchArguments = ["-fixture","recorded","-allSF","1","-mapLighting","night","-cityShot","preview"]
    app.launch()
    let track = app.buttons["city-track"]
    guard track.waitForExistence(timeout: 24) else {
      capture("no-tracking")
      XCTFail("Could not find tracking button")
      return
    }
    sleep(2)
    capture("preview")
    track.tap()
    sleep(4)
    capture("walking")
    let next = app.buttons["Next step"]
    guard next.waitForExistence(timeout: 5) else {
      XCTFail("Live Activity failed to start")
      return
    }
    next.tap()
    sleep(3)
    capture("riding")
    let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let size = app.frame.size
    XCUIDevice.shared.press(.home)
    sleep(4)
    capture("compact")
    let zero = board.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
    let start = zero.withOffset(CGVector(dx: size.width * 0.19, dy: 1))
    let finish = zero.withOffset(CGVector(dx: size.width * 0.19, dy: size.height * 0.88))
    start.press(forDuration: 0.08, thenDragTo: finish)
    sleep(3)
    for label in ["Allow", "Always Allow"] {
      let allow = board.buttons[label].firstMatch
      if allow.exists, allow.isHittable {
        allow.tap()
        sleep(2)
        break
      }
    }
    capture("notifications")
    XCUIDevice.shared.press(.home)
    sleep(2)
    capture("island")
    zero.withOffset(CGVector(dx: size.width * 0.5, dy: 34)).press(forDuration: 1.3)
    sleep(1)
    capture("expanded")
  }
}
