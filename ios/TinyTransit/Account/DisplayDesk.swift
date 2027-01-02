import Foundation
import Observation

/// A screen that shows departures for an account, as Metro Board.
struct Display: Decodable, Sendable, Equatable, Identifiable {
  let id: String
  let kind: String
  let seenAt: Double

  var name: String { Self.name(kind) }
  func lastOn(now: Double) -> String { "Last on \(Self.ago(now - seenAt))" }

  static func name(_ kind: String) -> String {
    switch kind {
    case "tv": "TV browser"
    case "tablet": "Tablet browser"
    case "computer": "Computer browser"
    case "phone": "Phone browser"
    default: "Browser"
    }
  }

  static func ago(_ seconds: Double) -> String {
    let minutes = max(0, Int(seconds)) / 60, hours = minutes / 60, days = hours / 24
    if days > 0 { return days == 1 ? "1 day ago" : "\(days) days ago" }
    if hours > 0 { return hours == 1 ? "1 hour ago" : "\(hours) hours ago" }
    return minutes > 0 ? "\(minutes) min ago" : "\(max(0, Int(seconds)))s ago"
  }
}

/// A screen whose code was typed in, before anyone said yes to it.
struct WaitingDisplay: Decodable, Sendable, Equatable {
  let id: String
  let kind: String
  let startedAt: Double
}

/// Pairs, lists and revokes an account's displays. The server checks everything again.
@MainActor
@Observable
final class DisplayDesk {
  struct Note: Equatable {
    let text: String
    var failed = false
  }

  private(set) var displays: [Display] = []
  private(set) var waiting: WaitingDisplay?
  private(set) var note: Note?
  private(set) var busy = false
  /// What was typed, which is never more than six digits.
  var code = "" {
    didSet {
      let digits = String(code.filter { ("0"..."9").contains($0) }.prefix(6))
      if digits != code { code = digits }
    }
  }

  @ObservationIgnored private let access: Access

  init(access: Access) { self.access = access }

  /// What was known stays when this fails.
  func load() async {
    if let list = try? await access.asAccount({ try await self.access.api.displays(token: $0) }) { displays = list }
  }

  func check() async {
    guard code.count == 6 else { return note = Note(text: "Type the six digits on your display.", failed: true) }
    let typed = code
    await run {
      self.waiting = try await self.access.asAccount { try await self.access.api.findDisplay(code: typed, token: $0) }
    }
  }

  func confirm() async {
    guard let waiting else { return }
    await run {
      do {
        try await self.access.asAccount { try await self.access.api.confirmDisplay(waiting.id, token: $0) }
      } catch let error as HTTPError {
        // A code that was refused can't be confirmed again. Without an answer, it can.
        (self.waiting, self.code) = (nil, "")
        throw error
      }
      (self.waiting, self.code) = (nil, "")
      self.note = Note(text: "Display connected.")
    }
    await load()
  }

  func decline() {
    guard !busy else { return }
    (waiting, code, note) = (nil, "", nil)
  }

  func revoke(_ display: Display) async {
    await run {
      try await self.access.asAccount { try await self.access.api.removeDisplay(display.id, token: $0) }
      self.displays.removeAll { $0.id == display.id }
      self.note = Note(text: "Display revoked.")
    }
  }

  /// One at a time.
  private func run(_ work: () async throws -> Void) async {
    guard !busy else { return }
    (busy, note) = (true, nil)
    defer { busy = false }
    do { try await work() } catch { note = Note(text: Self.said(error), failed: true) }
  }

  nonisolated static func said(_ error: any Error) -> String {
    switch (error as? HTTPError)?.status {
    case 401: "You’re signed out. Sign in again."
    case 402: "A Commuter Pro subscription is needed to connect a display."
    case 404: "Code not recognized. Check the six digits and try again."
    case 409: "You already have as many displays as one account can have. Revoke one first."
    case 410: "Code expired or already used. Get a new code on your display."
    case 429: "Too many tries. Wait 15 minutes, then use a new code."
    case 503: "No more displays can connect right now. Try again later."
    default: "Couldn’t reach Tiny Transit. Check your connection and try again."
    }
  }
}
