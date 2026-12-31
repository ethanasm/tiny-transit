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
    app.launchArguments = ["-allSF","1","-mapLighting","night","-cityShot","trip","-sfDetailURL","http://localhost:8790"]
    app.launch()
    sleep(16)
    capture("start")
    let size = app.frame.size
    let origin = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
    let track = app.buttons["city-track"].firstMatch
    XCTAssertTrue(track.waitForExistence(timeout: 20), "city-track")
    if !track.isHittable { app.buttons["sheet-grabber"].firstMatch.tap(); sleep(2) }
    capture("before-track")
    track.tap()
    sleep(4)
    capture("walking")
    let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    XCUIDevice.shared.press(.home)
    sleep(12)
    capture("compact")
    let zero = board.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
    let start = zero.withOffset(CGVector(dx: size.width * 0.19, dy: 1))
    let finish = zero.withOffset(CGVector(dx: size.width * 0.19, dy: size.height * 0.88))
    let notice = board.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS[c] %@", "Ready for Apple Intelligence")).firstMatch
    /// Pulls the Lock Screen down over the Home Screen. The first pull on a new simulator can do nothing.
    func pull() {
      let icon = board.icons["Safari"].firstMatch
      for _ in 0..<4 {
        XCUIDevice.shared.press(.home)
        sleep(2)
        start.press(forDuration: 0.08, thenDragTo: finish)
        sleep(4)
        if !icon.isHittable { return }
      }
    }
    /// The Lock Screen with the trip alone: no question about Live Activities, and none of the system's own notices.
    func lock(_ name: String) {
      pull()
      for _ in 0..<3 {
        let allow = ["Always Allow", "Allow"].map { board.buttons[$0].firstMatch }.first { $0.exists && $0.isHittable }
        guard let allow else { break }
        allow.tap()
        sleep(2)
      }
      if notice.exists {
        notice.swipeLeft(velocity: .fast)
        sleep(2)
        for label in ["Clear", "Delete"] where board.buttons[label].firstMatch.exists { board.buttons[label].firstMatch.tap() }
        sleep(2)
        if notice.exists {
          notice.tap()
          sleep(5)
          pull()
        }
      }
      capture(name)
    }
    lock("lock-first")
    // The trip waits for its train until 9:44, so this one can be at 9:41.
    let left = 1_798_566_062 - Date().timeIntervalSince1970
    if left > 0, left < 200 { sleep(UInt32(left)) }
    lock("lock-wait")
    // The same trip once on the train.
    for name in ["lock-ride"] {
      XCUIDevice.shared.press(.home)
      sleep(2)
      app.activate()
      sleep(3)
      let button = app.buttons["city-next"].firstMatch
      if button.exists {
        print("STORE next: \(button.label)")
        button.tap()
      }
      sleep(3)
      capture("app-" + name)
      lock(name)
    }
    XCUIDevice.shared.press(.home)
    sleep(2)
    capture("island")
  }
}
