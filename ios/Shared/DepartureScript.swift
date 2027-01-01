import Foundation
import JavaScriptCore

/// Runs `stopDepartures` from shared/src/stop-departures.ts, which has the same times as the app's station boards.
/// The script is let go of after each answer, as a widget may use 30 MB at most.
enum DepartureScript {
  private enum Failure: Error { case unavailable }

  /// In the app's own folder, which the widget inside it can read too.
  static func url(in bundle: Bundle = .main) -> URL {
    let inside = bundle.bundleURL.pathExtension == "appex"
    let app = inside ? bundle.bundleURL.deletingLastPathComponent().deletingLastPathComponent() : bundle.bundleURL
    return app.appending(path: "Data/stop-departures.js")
  }

  @Sendable static func read(_ feed: String, _ stops: [WidgetStop], _ now: Double) throws -> [[StopLine]] {
    try read(feed, stops, now, script: url())
  }

  static func read(_ feed: String, _ stops: [WidgetStop], _ now: Double, script: URL) throws -> [[StopLine]] {
    try autoreleasepool {
      guard let context = JSContext() else { throw Failure.unavailable }
      context.evaluateScript(try String(contentsOf: script, encoding: .utf8))
      guard context.exception == nil, let module = context.objectForKeyedSubscript("StopDepartures") else { throw Failure.unavailable }
      return try stops.map { stop in
        var asked: [String: Any] = ["name": stop.name, "x": stop.x, "y": stop.y]
        asked["lines"] = stop.lines
        asked["toward"] = stop.toward
        guard let answer = module.invokeMethod("stopDepartures", withArguments: [feed, asked, now]),
              context.exception == nil, let lines = answer.toArray() else { throw Failure.unavailable }
        return try JSONDecoder().decode([StopLine].self, from: JSONSerialization.data(withJSONObject: lines))
      }
    }
  }
}
