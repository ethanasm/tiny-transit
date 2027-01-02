// The departures widget. It is only in Debug builds: in a release, a widget that is in the bundle can be added by
// anyone, so it stays out until it has been tried on a phone and the new home is out.
#if DEBUG
import AppIntents
import SwiftUI
import WidgetKit

struct WidgetStopEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Stop"
  static let defaultQuery = WidgetStopQuery()
  let id: String
  let title: String
  let detail: String
  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)", subtitle: "\(detail)") }

  init(_ stop: WidgetStop) { (id, title, detail) = (stop.id, stop.title, stop.detail ?? "") }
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

struct DeparturesEntry: TimelineEntry {
  let date: Date
  let content: DeparturesContent
  /// Here, as the face is drawn without asking for anything.
  let hidesWhenLocked: Bool
}

struct DeparturesProvider: AppIntentTimelineProvider {
  /// One for the whole extension, so widgets that iOS updates together share an answer.
  private static let feed = WidgetFeed(read: DepartureScript.read)

  func placeholder(in context: Context) -> DeparturesEntry { DeparturesEntry(date: .now, content: .noStop, hidesWhenLocked: true) }

  /// Only what is already here: the gallery asks for this often.
  func snapshot(for choice: ChooseStop, in context: Context) async -> DeparturesEntry {
    let store = WidgetStore.shared, now = Date.now, hides = store.hidesWhenLocked
    guard let id = choice.stop?.id, let board = store.boards.first(where: { $0.stop.id == id }) else { return DeparturesEntry(date: now, content: .noStop, hidesWhenLocked: hides) }
    return DeparturesEntry(date: now, content: .moment(board.stop, board.moment(at: now)), hidesWhenLocked: hides)
  }

  func timeline(for choice: ChooseStop, in context: Context) async -> Timeline<DeparturesEntry> {
    let answer = if let id = choice.stop?.id { await Self.feed.answer(for: id) } else { WidgetFeed.Answer.noStop }
    let now = Date.now, hides = WidgetStore.shared.hidesWhenLocked
    func only(_ content: DeparturesContent, _ policy: TimelineReloadPolicy) -> Timeline<DeparturesEntry> {
      Timeline(entries: [DeparturesEntry(date: now, content: content, hidesWhenLocked: hides)], policy: policy)
    }
    switch answer {
    // The app asks for a new timeline when either changes, so until then nothing is asked of the server.
    case .noStop: return only(.noStop, .never)
    case .locked: return only(.locked, .never)
    case .unreachable: return only(WidgetStore.shared.stops.first { $0.id == choice.stop?.id }.map(DeparturesContent.unreachable) ?? .noStop, .after(WidgetPace.next(after: nil, reached: false, now: now)))
    case .board(let board, let reached):
      let entries = board.moments(from: now, reached: reached).map { DeparturesEntry(date: $0.date, content: .moment(board.stop, $0), hidesWhenLocked: hides) }
      return Timeline(entries: entries, policy: .after(WidgetPace.next(after: board, reached: reached, now: now)))
    }
  }
}

struct DeparturesWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: WidgetStore.kind, intent: ChooseStop.self, provider: DeparturesProvider()) { entry in
      DeparturesView(entry: entry)
    }
    .configurationDisplayName("Departures")
    .description("The next one from a stop that you choose in Tiny Transit.")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}

private struct DeparturesView: View {
  let entry: DeparturesEntry
  @Environment(\.widgetFamily) private var family
  @Environment(\.redactionReasons) private var redaction

  var body: some View {
    DeparturesFace(content: entry.content, small: family == .systemSmall, hidden: entry.hidesWhenLocked && redaction.contains(.privacy),
                   sensitive: entry.hidesWhenLocked)
      .containerBackground(DeparturesFace.paper, for: .widget)
      .widgetURL(link)
  }

  private var link: URL? {
    switch entry.content {
    case .noStop: WidgetStop.setup
    case .locked: nil
    case .unreachable(let stop), .moment(let stop, _): stop.url
    }
  }
}
#endif
