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
    app.launchArguments = ["-allSF","1","-mapLighting","night","-cityShot","preview","-sfDetailURL","http://localhost:8790"]
    app.launch()
    sleep(16)
    capture("preview")
    let size = app.frame.size
    let origin = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
    func tap(_ label: String) {
      let button = app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
      XCTAssertTrue(button.waitForExistence(timeout: 10), label)
      button.tap()
    }
    tap("Track on Lock Screen")
    sleep(4)
    capture("walking")
    let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    XCUIDevice.shared.press(.home)
    sleep(12)
    capture("compact")
    let zero = board.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
    let start = zero.withOffset(CGVector(dx: size.width * 0.19, dy: 1))
    let finish = zero.withOffset(CGVector(dx: size.width * 0.19, dy: size.height * 0.88))
    start.press(forDuration: 0.08, thenDragTo: finish)
    sleep(8)
    capture("prompt")
    for label in ["Allow", "Always Allow"] {
      let allow = board.buttons[label].firstMatch
      if allow.exists, allow.isHittable {
        allow.tap()
        sleep(2)
        break
      }
    }
    // A new simulator has a notice of its own there.
    let notice = board.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS[c] %@", "Ready for Apple Intelligence")).firstMatch
    if notice.exists {
      notice.swipeLeft(velocity: .fast)
      sleep(2)
      for label in ["Clear", "Delete"] where board.buttons[label].firstMatch.exists { board.buttons[label].firstMatch.tap() }
      sleep(2)
      capture("cleared")
      if notice.exists {
        notice.tap()
        sleep(5)
        XCUIDevice.shared.press(.home)
        sleep(2)
        start.press(forDuration: 0.08, thenDragTo: finish)
        sleep(4)
      }
    }
    capture("lock-walk")
    // The same trip once on the train.
    for (label, name) in [("I’m at the station", "lock-platform"), ("I’m on board", "lock-ride")] {
      XCUIDevice.shared.press(.home)
      sleep(2)
      app.activate()
      sleep(3)
      // The trip can have moved on by itself.
      let button = app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
      if button.exists { button.tap() }
      sleep(3)
      capture("app-" + name)
      XCUIDevice.shared.press(.home)
      sleep(2)
      start.press(forDuration: 0.08, thenDragTo: finish)
      sleep(4)
      capture(name)
    }
    XCUIDevice.shared.press(.home)
    sleep(2)
    capture("island")
  }
}
