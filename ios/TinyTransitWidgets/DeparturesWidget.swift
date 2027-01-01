// The departures widget, without a look of its own yet. It is only in Debug builds: in a release, a widget that is in
// the bundle can be added by anyone, so it stays out until its design is approved.
#if DEBUG
import AppIntents
import SwiftUI
import WidgetKit

struct WidgetStopEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Stop"
  static let defaultQuery = WidgetStopQuery()
  let id: String
  let title: String
  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }

  init(_ stop: WidgetStop) { (id, title) = (stop.id, stop.title) }
}

struct WidgetStopQuery: EntityQuery {
  func entities(for ids: [String]) async -> [WidgetStopEntity] { all.filter { ids.contains($0.id) } }
  func suggestedEntities() async -> [WidgetStopEntity] { all }
  func defaultResult() async -> WidgetStopEntity? { all.first }
  private var all: [WidgetStopEntity] { WidgetStore.shared.stops.map(WidgetStopEntity.init) }
}

struct ChooseStop: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Choose a stop"
  @Parameter(title: "Stop") var stop: WidgetStopEntity?
}

/// The button on the widget. iOS asks for a new timeline once this has run.
struct RefreshDepartures: AppIntent {
  static let title: LocalizedStringResource = "Refresh departures"
  static let isDiscoverable = false
  func perform() async -> some IntentResult { .result() }
}

struct DeparturesEntry: TimelineEntry {
  enum Content: Sendable {
    case noStop, locked, unreachable
    case moment(WidgetStop, StopMoment)
  }
  let date: Date
  let content: Content
}

struct DeparturesProvider: AppIntentTimelineProvider {
  /// One for the whole extension, so widgets that iOS updates together share an answer.
  private static let feed = WidgetFeed(read: DepartureScript.read)

  func placeholder(in context: Context) -> DeparturesEntry { DeparturesEntry(date: .now, content: .noStop) }

  /// Only what is already here: the gallery asks for this often.
  func snapshot(for choice: ChooseStop, in context: Context) async -> DeparturesEntry {
    let store = WidgetStore.shared, now = Date.now
    guard let id = choice.stop?.id, let board = store.boards.first(where: { $0.stop.id == id }) else { return DeparturesEntry(date: now, content: .noStop) }
    return DeparturesEntry(date: now, content: .moment(board.stop, board.moment(at: now)))
  }

  func timeline(for choice: ChooseStop, in context: Context) async -> Timeline<DeparturesEntry> {
    let answer = if let id = choice.stop?.id { await Self.feed.answer(for: id) } else { WidgetFeed.Answer.noStop }
    let now = Date.now
    func only(_ content: DeparturesEntry.Content, _ policy: TimelineReloadPolicy) -> Timeline<DeparturesEntry> {
      Timeline(entries: [DeparturesEntry(date: now, content: content)], policy: policy)
    }
    switch answer {
    // The app asks for a new timeline when either changes, so until then nothing is asked of the server.
    case .noStop: return only(.noStop, .never)
    case .locked: return only(.locked, .never)
    case .unreachable: return only(.unreachable, .after(WidgetPace.next(after: nil, reached: false, now: now)))
    case .board(let board, let reached):
      let entries = board.moments(from: now).map { DeparturesEntry(date: $0.date, content: .moment(board.stop, $0)) }
      return Timeline(entries: entries, policy: .after(WidgetPace.next(after: board, reached: reached, now: now)))
    }
  }
}

struct DeparturesWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: WidgetStore.kind, intent: ChooseStop.self, provider: DeparturesProvider()) { entry in
      DeparturesView(entry: entry)
    }
    .configurationDisplayName("Departures (test)")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}

/// Plain words, to check the times by. Gemini's design replaces it.
private struct DeparturesView: View {
  let entry: DeparturesEntry

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      switch entry.content {
      case .noStop: Text("Choose a stop in Tiny Transit.")
      case .locked: Text("Open Tiny Transit to see departures.")
      case .unreachable: Text("Departures unavailable.")
      case .moment(let stop, let moment):
        // Where someone lives or works isn't for a locked screen.
        Text(stop.title).bold().privacySensitive()
        if moment.age == .expired { Text("Departures unavailable.") }
        ForEach(Array(moment.lines.prefix(3).enumerated()), id: \.offset) { _, line in
          HStack {
            Text("\(line.line) \(line.destination)").lineLimit(1)
            Spacer()
            if let first = line.departures.first {
              if let minutes = first.minutes { Text("\(first.live || first.scheduled ? "" : "~")\(minutes) min") } else { Text(first.at, style: .time) }
            }
          }
          .privacySensitive()
        }
        HStack {
          Text("Updated \(moment.updated, style: .time)")
          Button(intent: RefreshDepartures()) { Image(systemName: "arrow.clockwise") }.accessibilityLabel("Refresh")
        }
      }
    }
    .font(.caption)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .containerBackground(.background, for: .widget)
    .widgetURL(link)
  }

  private var link: URL? {
    guard case .moment(let stop, _) = entry.content else { return nil }
    return stop.url
  }
}
#endif
