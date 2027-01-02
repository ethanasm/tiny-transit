import Foundation
import Observation

/// The open list of saved commutes, or the form over it. Apart from its views, as an iPad's window can change from one to the other.
@MainActor @Observable
final class PhoneCommutesPage: Identifiable {
  struct Draft {
    /// As it was opened. Nil for a new one.
    let was: Commute?
    var commute: Commute
    var later: Bool
    /// To leave after, when `later`.
    var time: Date
  }

  nonisolated let id = UUID()
  private(set) var draft: Draft?
  private(set) var problem: Commute.Problem?
  private(set) var saving = false
  /// The commute whose form was closed last, where VoiceOver goes on in the list.
  private(set) var last: String?
  /// A trip's own "Save commute" opened the form, so there is no list to go back to.
  private var fromTrip: Bool

  static let calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "America/Los_Angeles") ?? .current
    return calendar
  }()

  init(first: Commute? = nil, now: Date = .now) {
    fromTrip = first != nil
    if let first { open(first, was: nil, now: now) }
  }

  func edit(_ commute: Commute, now: Date = .now) { open(commute, was: commute, now: now) }

  private func open(_ commute: Commute, was: Commute?, now: Date) {
    // Without a time of its own, one to begin from: the next full hour.
    let minutes = commute.after ?? (Self.calendar.component(.hour, from: now) + 1) % 24 * 60
    let time = Self.calendar.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: now) ?? now
    draft = Draft(was: was, commute: commute, later: commute.after != nil, time: time)
    problem = nil
  }

  // MARK: - The form

  // What was wrong may not be any more, once the rider has changed something.
  var name: String {
    get { draft?.commute.name ?? "" }
    set { change { $0.commute.name = String(newValue.prefix(Commute.longestName)) } }
  }
  var direct: Bool {
    get { draft?.commute.direct == true }
    set { change { $0.commute.direct = newValue ? true : nil } }
  }
  var later: Bool {
    get { draft?.later == true }
    set { change { $0.later = newValue } }
  }
  var time: Date {
    get { draft?.time ?? .now }
    set { change { $0.time = newValue } }
  }
  func reverse() {
    guard let back = draft?.commute.reversed else { return }
    change { $0.commute = back }
  }

  private func change(_ edit: (inout Draft) -> Void) {
    guard var draft else { return }
    edit(&draft)
    self.draft = draft
    problem = nil
  }

  /// False when there is nothing to go back to, so all of it closes.
  func back() -> Bool {
    guard draft != nil, !fromTrip else { return false }
    shut()
    return true
  }

  private func shut() {
    last = draft?.commute.id
    (draft, problem, fromTrip) = (nil, nil, false)
  }

  func save(in commutes: PhoneCommutes) async {
    guard let draft else { return }
    var next = draft.commute
    if next.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { next.name = "My trip" }
    let at = Self.calendar.dateComponents([.hour, .minute], from: draft.time)
    next.after = draft.later ? (at.hour ?? 0) * 60 + (at.minute ?? 0) : nil
    await settle { await commutes.save(next, was: draft.was) }
  }

  func delete(in commutes: PhoneCommutes) async {
    guard let was = draft?.was else { return }
    await settle { await commutes.delete(was) }
  }

  /// One at a time, as a second press would find the commute changed by the first.
  private func settle(_ work: () async -> Commute.Problem?) async {
    guard !saving else { return }
    saving = true
    let found = await work()
    saving = false
    if let found { problem = found } else { shut() }
  }
}
