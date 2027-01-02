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
  enum Work: Equatable { case check, confirm, revoke(String) }
  /// What is under way, one at a time.
  private(set) var work: Work?
  var busy: Bool { work != nil }
  /// The list was never read, so an empty one doesn't mean that there are none.
  private(set) var unlisted = false
  /// What was typed, which is never more than six digits.
  var code = "" {
    didSet {
      // Also other scripts' digits, as some keyboards and pasted text have.
      let digits = code.compactMap(\.wholeNumberValue).filter { $0 < 10 }.prefix(6).map(String.init).joined()
      if digits != code { code = digits }
    }
  }

  @ObservationIgnored private let access: Access
  /// Whose displays these are: empty while signed in to an account that hasn't been read.
  @ObservationIgnored private var owner: String?
  /// Goes up with each question for the list and each change to it, so a late answer can't undo a newer one.
  @ObservationIgnored private var turn = 0
  /// The display whose confirmation got no answer. It may be connected.
  @ObservationIgnored private var unsure: String?

  init(access: Access) { self.access = access }

  /// Nobody sees what belongs to an account that was left. The note stays, as it may say why.
  func follow(_ account: String?) async {
    if account != owner, account == nil || owner?.isEmpty == false {
      turn += 1
      (displays, waiting, code, unsure, unlisted) = ([], nil, "", nil, false)
    }
    if owner == nil, account != nil { note = nil }
    owner = account
    if account != nil { await load() }
  }

  /// What was known stays when this fails.
  func load() async {
    turn += 1
    let asked = turn, whose = owner
    do {
      let list = try await access.asAccount { try await self.access.api.displays(token: $0) }
      if asked == turn { (displays, unlisted) = (list, false) }
    } catch {
      // Also when the page has already turned to signing in. Someone new isn't told.
      if (error as? HTTPError)?.status == 401, owner == nil || owner == whose { note = Note(text: Self.said(error), failed: true) }
      guard asked == turn, !Task.isCancelled else { return }
      if displays.isEmpty { unlisted = true }
    }
  }

  func check() async {
    guard code.count == 6 else { return note = Note(text: "Type the six digits on your display.", failed: true) }
    let typed = code
    await run(.check) {
      self.waiting = try await self.access.asAccount { try await self.access.api.findDisplay(code: typed, token: $0) }
    }
  }

  func confirm() async {
    guard let waiting else { return }
    await run(.confirm) {
      do {
        try await self.access.asAccount { try await self.access.api.confirmDisplay(waiting.id, token: $0) }
      } catch let error as HTTPError {
        // A code that was refused can't be confirmed again. Without an answer, it can.
        let maybe = error.status == 410 && self.unsure == waiting.id
        (self.waiting, self.code) = (nil, "")
        guard maybe else { throw error }
        self.note = Note(text: "This display may already be connected. Check the list below.")
        return
      } catch {
        self.unsure = waiting.id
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
    await run(.revoke(display.id), Self.saidOfRevoking) {
      try await self.access.asAccount { try await self.access.api.removeDisplay(display.id, token: $0) }
      self.turn += 1
      self.displays.removeAll { $0.id == display.id }
      self.note = Note(text: "Display revoked.")
    }
  }

  private func run(_ work: Work, _ said: (any Error) -> String = DisplayDesk.said, _ ask: () async throws -> Void) async {
    guard !busy else { return }
    (self.work, note) = (work, nil)
    defer { self.work = nil }
    do { try await ask() } catch { note = Note(text: said(error), failed: true) }
  }

  nonisolated static func saidOfRevoking(_ error: any Error) -> String {
    (error as? HTTPError)?.status == 401 ? said(error) : "Couldn’t revoke the display. Check your connection and try again."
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
