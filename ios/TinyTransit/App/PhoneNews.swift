import Foundation
import Observation

/// What the phone's new home asks the server for beside the vehicles. Each answer stays until a newer one, and says how old it is.
@MainActor @Observable
final class PhoneNews {
  private(set) var service: PublicService?
  private(set) var spacing: MuniSpacing?
  /// Whether the last request got no answer.
  private(set) var spacingFailed = false
  private(set) var trains: BartTrains?
  /// By the server's clock.
  private(set) var trainsAt = 0.0
  private(set) var trainsFailed = false

  /// What the open screen needs besides the agencies' notices.
  enum Need: Equatable { case none, trains, spacing }

  func followService(_ source: LiveSource) async {
    await every(60) { if let next = try? await source.loadService() { self.service = next } }
  }

  /// Until the screen that needs it has closed.
  func follow(_ need: Need, _ source: LiveSource, now: @escaping @MainActor () -> Double) async {
    switch need {
    case .none: break
    case .trains:
      // An earlier failure says nothing of this one.
      trainsFailed = false
      await every(30) {
        let next = try? await source.loadTrains()
        guard !Task.isCancelled else { return }
        self.trainsFailed = next == nil
        if let next { (self.trains, self.trainsAt) = (next, now()) }
      }
    case .spacing:
      // An older answer may be of a feed that has gone quiet since.
      (spacing, spacingFailed) = (nil, false)
      await every(30) {
        let next = try? await source.loadSpacing()
        guard !Task.isCancelled else { return }
        self.spacingFailed = next == nil
        if let next { self.spacing = next }
      }
    }
  }

  private func every(_ seconds: Double, _ ask: @MainActor () async -> Void) async {
    while !Task.isCancelled {
      await ask()
      try? await Task.sleep(for: .seconds(seconds))
    }
  }
}
