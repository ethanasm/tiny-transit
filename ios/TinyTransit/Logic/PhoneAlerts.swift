// What the phone's new home says about service, a BART train and a Muni line's spacing. The words and the rules are the
// page's: web/src/home/alerts.ts, service-screen.ts, trains.ts and spacing.ts.
import Foundation

/// A card.
struct PhoneFact: Equatable, Sendable, Identifiable {
  /// "warn" changes a rider's plans, "good" is an agency's word that all is well, and the rest is "neutral".
  enum Kind: Sendable { case warn, good, neutral }
  var id = ""
  let kind: Kind
  var lift = false
  var title: String
  var text: String?
  /// Who says so, and when.
  var source: String
  var url: String?
  /// What it opens, where its own words may be cut short.
  var opens: PhoneWords?

  /// All of it. `place` says where, if the card doesn't.
  func opening(at place: String? = nil, title: String? = nil) -> PhoneFact {
    var fact = self
    fact.opens = PhoneWords(title: title ?? self.title, lines: [text, place, source].compactMap { $0 }, url: url)
    return fact
  }
}

/// Words that open over the rest.
struct PhoneWords: Equatable, Sendable, Identifiable {
  let title: String
  let lines: [String]
  /// Stops in their order, not sentences.
  var calls = false
  var url: String?
  var id: String { title }

  /// Only the web's own addresses: a feed's could be anything.
  var link: URL? {
    guard let link = url.flatMap(URL.init(string:)), ["http", "https"].contains(link.scheme?.lowercased() ?? ""), link.host != nil else { return nil }
    return link
  }
}

/// A screen of cards over an open stop, or over the home.
struct PhoneFacts: Equatable, Sendable {
  static let spacing = "Service spacing"

  let title, status: String
  let facts: [PhoneFact]
  /// It is still being asked for.
  var wait: String?
  /// Under the cards.
  var note: String?
  /// With BART's page about its elevators.
  var elevators = false
}

func agoText(_ seconds: Double) -> String { seconds < 60 ? "\(max(0, Int(seconds)))s ago" : "\(Int(seconds / 60)) min ago" }

extension TransitFeed {
  var agency: String {
    switch self {
    case .muni: "Muni"
    case .bart: "BART"
    case .caltrain: "Caltrain"
    case .regional(let code): RegionalBus(rawValue: code)?.name ?? code
    }
  }
}

/// What to call a line's vehicles. Every line that isn't on rails is a bus.
func vehicleWord(_ mode: String?) -> String {
  switch mode {
  case nil, "bus": "bus"
  case "f": "streetcar"
  case "cable": "cable car"
  default: "train"
  }
}

extension PhoneFact {
  private static func since(_ agency: String, _ time: Double?, _ now: Double) -> String { time.map { "\(agency) · \(agoText(now - $0))" } ?? agency }

  /// `titled` also says which line it is, where it doesn't stand with its line.
  init(_ c: ServiceChange, word: String, now: Double, titled: Bool = false) {
    let at = clockAndHalf(c.at), to = titled && !c.skips ? c.toward.map { " to \($0)" } ?? "" : ""
    let title = c.skips ? "\(at) \(word) skips this stop" : "\(at) \(c.feed == .bart ? "train" : "trip") canceled"
    let text = !c.skips ? "This \(word)\(to) won’t run\(c.feed == .bart ? "" : " at any stop")."
      : c.toward.map { "It continues toward \($0)." } ?? "It doesn’t stop here on this trip."
    self.init(id: c.id, kind: .warn, title: titled ? "\(c.line) · \(title)" : title, text: text, source: Self.since(c.feed.agency, c.time, now))
  }

  init(_ n: PublicService.Notice, agency: String, time: Double?, now: Double) {
    self.init(id: "n-\(n.id)", kind: .warn, title: n.header, text: n.description == n.header ? nil : n.description, source: Self.since(agency, time, now), url: n.url)
  }

  /// `station` names it where the screen doesn't.
  init(_ lift: StationLift, time: Double?, now: Double, station: String? = nil) {
    func title(_ words: String) -> String { station.map { "\($0): \(words.prefix(1).lowercased())\(words.dropFirst())" } ?? words }
    switch lift {
    case .out(let place):
      self.init(kind: .warn, lift: true, title: title("Elevator out of service"),
                text: (place.isEmpty ? "" : "BART lists “\(place)”. ") + "Step-free access here may be affected.", source: Self.since("BART", time, now))
    case .clear:
      self.init(kind: .good, title: title("No elevator outages reported"), text: "Check BART for changes before traveling.", source: Self.since("BART", time, now))
    case .unknown(let last?, _):
      self.init(kind: .neutral, title: title("Elevator status unknown"),
                text: "An elevator here was last reported out. We can’t confirm whether it’s back in service.", source: "BART · Last report \(clockAndHalf(last))")
    case .unknown(nil, let silent):
      self.init(kind: .neutral, title: title("Elevator status unknown"),
                text: silent ? "BART’s elevator feed is unavailable. Check before you travel." : "BART’s report couldn’t be read in full. Check before you travel.",
                source: "BART · No recent report")
    }
  }
}

extension PhoneRow {
  /// A line that has stopped running here while its row was open. It still has its line's way.
  init(gone key: Key, mode: String?) { self.init(key: key, mode: mode ?? "bus", times: []) }

  /// The route's direction.
  var way: Int { routeDirection(line: key.line, mode: mode, arrival: key.direction) }
}

/**
 What stands under each of a stop's rows: its next trip that is called off, and under one of them a notice about its line.
 Under nil is what has no row, or can't be told from the other way's. The rest is on the service screen.
 */
func rowFacts(_ rows: [PhoneRow], changes: [ServiceChange], service: PublicService?, modes: [String: String], stop: String, now: Double) -> [PhoneRow.Key?: [PhoneFact]] {
  var out: [PhoneRow.Key?: [PhoneFact]] = [:]
  for c in changes {
    let fits = rows.filter { $0.key.line == c.line && (c.direction == nil || c.direction == $0.way) }
    let row = fits.first { $0.key.sign == c.toward } ?? fits.first
    guard out[row?.key] == nil else { continue }
    // A Muni trip's last stop isn't what its sign says. With several signs one way, it isn't known which was its own.
    let own = row.map { $0.key.sign == c.toward || (c.feed == .muni && fits.count == 1) } ?? false
    var change = c
    if own { change.toward = row?.key.sign }
    out[row?.key] = [PhoneFact(change, word: vehicleWord(modes[c.line]), now: now, titled: !own).opening(at: stop)]
  }
  guard let service else { return out }
  for row in rows {
    let feed = TransitFeed(line: row.key.line)
    guard let all = service.notices(of: feed) else { continue }
    for notice in all.items {
      let fit = notice.fits(line: row.key.line, direction: row.way, stop: stop)
      guard fit != .no else { continue }
      out[fit == .yes ? row.key : nil, default: []].append(PhoneFact(notice, agency: feed.agency, time: all.time, now: now).opening(at: stop))
      return out
    }
  }
  return out
}

/// For a line with nothing coming, or only the timetable's, when its agency's feed works and this one isn't in it.
func unpredictedFact(_ row: PhoneRow, fresh: PhoneFresh, modes: [String: String]) -> PhoneFact? {
  let feed = TransitFeed(line: row.key.line)
  guard feed == .muni || feed == .bart, let answered = fresh.answered, fresh.isFresh(row.key.line), row.times.first.map({ $0.tone == .scheduled }) ?? true else { return nil }
  return PhoneFact(id: "unpredicted", kind: .neutral, title: "No prediction for this \(vehicleWord(modes[row.key.line]))", text: "Check the posted schedule before boarding.",
                   source: "\(feed.agency) · Checked \(agoText(fresh.now - answered))")
}

// MARK: - Service & accessibility

/// Everything that the agencies say about these lines, at a stop or, without one, at those near the rider.
func serviceFacts(_ service: PublicService?, _ s: ServiceSummary, lines: Set<String>, rows: [PhoneRow], stop: String?, places: ServicePlaces, now: Double) -> PhoneFacts {
  let order = [TransitFeed.muni, .bart, .caltrain], all = Set(lines.map(TransitFeed.init))
  let feeds = order.filter(all.contains) + all.subtracting(order).sorted { $0.agency < $1.agency }
  // Nothing tells us of the others' changes.
  let heard = feeds.isEmpty ? [.muni, .bart] : feeds.filter { $0 == .muni || $0 == .bart }
  var out = s.changes.map { change in
    var change = change
    // One that only skips the stop goes on to what its sign says, if its line has one sign that way.
    let signs = rows.filter { $0.key.line == change.line && $0.way == change.direction }.map(\.key.sign)
    if change.skips, signs.count == 1 { change.toward = signs[0] }
    var fact = PhoneFact(change, word: vehicleWord(places.modes[change.line]), now: now, titled: true)
    if stop == nil { fact.source += " · \(change.stop)" }
    return fact.opening(at: stop)
  }
  if let service {
    for feed in heard {
      let all = service.notices(of: feed)
      for notice in all?.items ?? [] where s.notices.contains(notice) {
        // Only its own stops' names, or this one would read as the one that is closed.
        var fact = PhoneFact(notice, agency: feed.agency, time: all?.time, now: now)
        if let at = notice.onlyAt { fact.source += " · \(at)" }
        out.append(fact.opening())
      }
      if !feeds.isEmpty, !places.toldAll(service, feed, lines: lines) {
        out.append(.init(id: "unknown-\(feed.agency)", kind: .neutral, title: "\(feed.agency) notices unavailable",
                         text: "There may be changes that \(feed.agency) hasn’t been able to tell us.", source: "Check before you travel"))
      }
    }
  }
  if service == nil {
    out.append(.init(id: "none", kind: .neutral, title: "Notices unavailable", text: "The agencies’ notices haven’t loaded. Check before you travel.",
                     source: feeds.isEmpty ? "Muni, BART" : feeds.map(\.agency).joined(separator: ", ")))
  } else if feeds.isEmpty {
    out.append(.init(id: "none", kind: .neutral, title: "No lines to check", text: "Open a stop to see the notices for its lines.", source: "Muni, BART"))
  } else if out.isEmpty, !heard.isEmpty {
    out.append(.init(id: "none", kind: .neutral, title: "No active notices", text: "Agencies don’t report every canceled trip.",
                     source: heard.map(\.agency).joined(separator: " · ")))
  }
  for feed in feeds where !heard.contains(feed) {
    out.append(.init(id: "without-\(feed.agency)", kind: .neutral, title: "\(feed.agency) isn’t included",
                     text: "We don’t have \(feed.agency)’s notices. Check \(feed == .caltrain ? "caltrain.com" : "its website").", source: feed.agency))
  }
  for lift in s.lifts {
    var fact = PhoneFact(lift.is, time: service?.elevators.time, now: now, station: stop == nil ? places.stationName(lift.code) : nil)
    fact.id = "lift-\(lift.code)"
    out.append(fact.opening(at: stop))
  }
  let agencies = feeds.map(\.agency).joined(separator: " and ")
  return PhoneFacts(
    title: stop ?? "Service & accessibility", status: stop == nil ? agencies : agencies.isEmpty ? "Service & accessibility" : "\(agencies) · Service & accessibility",
    facts: out, note: s.lifts.contains { $0.is != .clear } ? "No step-free alternative has been verified." : nil, elevators: !s.lifts.isEmpty)
}

// MARK: - Spacing

/// Muni's vehicles that are late, close together or far apart, by its own predictions. See MuniSpacing in
/// worker/src/muni-spacing.ts.
struct MuniSpacing: Decodable, Sendable, Equatable {
  struct Who: Decodable, Sendable, Equatable { let tripId, vehicleId: String }
  struct Late: Decodable, Sendable, Equatable {
    let line, tripId, vehicleId: String
    let direction: Int
    var stop: String? = nil
    let time, expires, at, seconds: Double
  }
  struct Pair: Decodable, Sendable, Equatable {
    let line: String
    let direction: Int
    var stop: String? = nil
    let time, expires, at, seconds: Double
    let first, second: Who
    let usual: Double
  }
  let time: Double?
  let expires: Double?
  let known: Bool
  /// Lines whose spacing could be judged.
  var judged: [String]? = nil
  let late: [Late]
  let bunches, gaps: [Pair]

  private static func min(_ seconds: Double) -> Int { max(1, jsRound(seconds / 60)) }

  /// What to say of a line now. Each only for as long as its predictions hold: `toward` is what a vehicle's sign says.
  func facts(line: String, word: String, now: Double, toward: (String) -> String?) -> [PhoneFact] {
    func good(_ all: [Pair]) -> [Pair] { all.filter { $0.line == line && $0.expires > now && $0.at > now }.stableSorted { $0.at < $1.at } }
    func at(_ stop: String?) -> String { stop.map { " at \($0)" } ?? "" }
    func to(_ vehicle: String) -> String { toward(vehicle).map { " to \($0)" } ?? "" }
    let gaps = good(self.gaps)
    var taken: [Pair] = []
    var out = late.filter { $0.line == line && $0.expires > now && $0.at > now }.stableSorted { $0.at < $1.at }.map { e in
      PhoneFact(id: "late-\(e.tripId)", kind: .warn, title: "\(line) · \(Self.min(e.seconds)) min late",
                text: "The \(word)\(to(e.vehicleId)) is expected\(at(e.stop)) at \(clockAndHalf(e.at)) instead of \(clockAndHalf(e.at - e.seconds)).",
                source: "Muni · \(agoText(now - e.time))")
    }
    for e in good(bunches) {
      let gap = gaps.first { $0.direction == e.direction && $0.first.tripId == e.second.tripId }
      if let gap { taken.append(gap) }
      let first = Self.min(e.at - now), second = max(first, Self.min(e.at + e.seconds - now))
      let then = gap.map { " · Then a \(Self.min($0.seconds)) min gap" } ?? ""
      out.append(.init(id: "close-\(e.first.tripId)-\(e.second.tripId)", kind: .neutral, title: "\(line) · Close together",
                       text: "Two \(word == "bus" ? "buses" : word + "s")\(to(e.first.vehicleId)) are due\(at(e.stop)) in \(first == second ? "\(first)" : "\(first) and \(second)") min.",
                       source: "\(e.seconds < 60 ? "Less than 1" : "\(Self.min(e.seconds))") min apart\(then) · \(agoText(now - Swift.min(e.time, gap?.time ?? e.time)))"))
    }
    for e in gaps where !taken.contains(e) {
      out.append(.init(id: "gap-\(e.first.tripId)-\(e.second.tripId)", kind: .neutral, title: "\(line) · \(Self.min(e.seconds)) min gap",
                       text: "After the \(word)\(to(e.first.vehicleId)) due\(at(e.stop)) at \(clockAndHalf(e.at)), the next is expected at \(clockAndHalf(e.at + e.seconds)).",
                       source: "Usually about \(Self.min(e.usual)) min · \(agoText(now - e.time))"))
    }
    return out
  }

  /// One of the line's whose time is up may still be so, and only a newer answer can say more.
  func lapsed(line: String, now: Double) -> Bool {
    late.contains { $0.line == line && ($0.expires <= now || $0.at <= now) } || (bunches + gaps).contains { $0.line == line && ($0.expires <= now || $0.at <= now) }
  }
}

/// "Service spacing". An event that is no longer listed may only have gone without news, so nothing here ever says that one is over.
func spacingFacts(_ answer: MuniSpacing?, failed: Bool, line: String, word: String, now: Double, toward: (String) -> String?) -> PhoneFacts {
  let title = PhoneFacts.spacing, status = "Muni · Predicted intervals"
  guard let answer else {
    guard failed else { return PhoneFacts(title: title, status: status, facts: [], wait: "Checking Muni’s predictions…") }
    return PhoneFacts(title: title, status: status, facts: [unavailable(line, nil)])
  }
  let known = answer.known && answer.judged?.contains(line) == true && (answer.expires ?? 0) > now
  var facts = answer.facts(line: line, word: word, now: now, toward: toward)
  let since = answer.time.flatMap { known || !facts.isEmpty ? " · \(agoText(now - $0))" : nil } ?? ""
  if facts.isEmpty {
    facts = !known || answer.lapsed(line: line, now: now) ? [unavailable(line, answer.time)]
      : [.init(id: "none", kind: .neutral, title: "\(line) · Nothing unusual found",
               text: "We found no \(word == "bus" ? "buses" : word + "s") running late or close together. Muni doesn’t report every missing \(word).",
               source: answer.time.map { "Muni · \(agoText(now - $0))" } ?? "Muni")]
  }
  return PhoneFacts(title: title, status: status + since, facts: facts)
}

private func unavailable(_ line: String, _ time: Double?) -> PhoneFact {
  .init(id: "none", kind: .neutral, title: "\(line) · Spacing unavailable", text: "There isn’t enough recent news from Muni. Check again later.",
        source: time.map { "Muni · Last update \(clockAndHalf($0))" } ?? "Muni · No recent report")
}

// MARK: - A BART train

/// BART's cars and delays, and the platforms from its times. See BartTrains in worker/src/bart-details.ts.
struct BartTrains: Decodable, Sendable, Equatable {
  struct Train: Decodable, Sendable, Equatable {
    var cars: Int? = nil
    var delay: Double? = nil
  }
  let time: Double?
  let known: Bool
  let trains: [String: Train]
  var platforms: [String: [String: String]]? = nil

  /// Seconds after which an answer says nothing about now.
  static let lasts = 120.0

  /// What is known of one train at a station. One that can't be told from another has only its platform.
  func train(_ vehicle: String?, at station: String?) -> (train: Train, platform: String?) {
    guard let vehicle, vehicle.hasPrefix("bart:") else { return (.init(), nil) }
    let trip = String(vehicle.dropFirst(5))
    return ((known ? trains[trip] : nil) ?? .init(), station.flatMap { platforms?[trip]?[$0] })
  }

  /// Within a minute it is on time.
  static func lateness(_ delay: Double?) -> String { delay.map { $0 < 60 ? "On time" : "\(jsRound($0 / 60)) min late" } ?? "Unknown" }

  /// The stations in the city to the East Bay, in order. Every train calls at all of them.
  private static let eastward = ["BALB", "GLEN", "24TH", "16TH", "CIVC", "POWL", "MONT", "EMBR"]
  /// Where a train goes on to, as far as the map has it, and the first past it.
  static func ahead(of station: String, direction: Int, sign: String, name: (String) -> String?) -> [String] {
    let order = direction == 0 ? eastward : eastward.reversed()
    guard let i = order.firstIndex(of: station) else { return [] }
    let names = order[(i + 1)...].compactMap(name)
    if let end = names.firstIndex(of: sign) { return Array(names[...end]) }
    return names + [direction == 0 ? "West Oakland" : "Daly City"]
  }
}

/// What one way from a station says about its next train.
struct PhoneTrain: Equatable, Sendable {
  struct Stats: Equatable, Sendable {
    let platform, cars, delay: String
    let late: Bool
    /// How many to draw.
    let count: Int?
    let opens: PhoneWords
  }
  /// "East Bay · Yellow Line"
  let under: String
  /// Nothing when no train is predicted.
  var stats: Stats?
  /// Why something in them isn't known.
  var reason: String?
  /// In place of them.
  var lost: PhoneFact?
  /// "Next stop · Powell", and what it opens.
  var next: String?
  var calls: PhoneWords?

  /// `got` is when the answer came, by the server's clock, and `failed` that the last request got none.
  init(_ row: PhoneRow, at stop: CityRail.Stop, answer: BartTrains?, got: Double, failed: Bool, fresh: Bool, places: ServicePlaces, now: Double) {
    let way = row.way, sign = row.key.sign, code = places.station(stop), recent = answer != nil && now - got < BartTrains.lasts
    under = [way == 0 ? "East Bay" : sign == "Daly City" ? nil : "Toward Daly City", "\(row.key.line) Line"].compactMap { $0 }.joined(separator: " · ")
    if let code {
      let stations = BartTrains.ahead(of: code, direction: way, sign: sign, name: places.stationName)
      if let first = stations.first {
        next = "Next stop · \(first)"
        calls = PhoneWords(title: "Toward \(sign)", lines: [stop.name, "Next · \(first)"] + stations.dropFirst() + (stations.last == sign ? [] : ["Continues to \(sign)"]), calls: true)
      }
    }
    guard fresh, !failed || recent else {
      let last = fresh ? answer?.time : nil
      lost = .init(id: "train", kind: .neutral, title: "Live train details unavailable", text: "Check the station display for your train and platform.",
                   source: last.map { "BART · Last update \(clockAndHalf($0))" } ?? "BART · No recent report")
      return
    }
    guard let first = row.times.first else { return }
    let (train, platform) = (recent ? answer : nil)?.train(row.vehicle, at: code) ?? (.init(), nil)
    func word(_ known: String?) -> String { recent ? known ?? "Unknown" : "…" }
    let late = BartTrains.lateness(train.delay), at = clockAndHalf(first.at)
    let when = switch train.delay {
    case nil: "Expected about \(at). Its delay isn’t known."
    case let delay? where delay < 60: "Expected about \(at), on time."
    case let delay?: "Scheduled about \(clockAndHalf(first.at - delay)). Expected about \(at), \(late)."
    }
    let about = recent ? [platform.map { "Platform \($0), from BART’s live times." } ?? "BART hasn’t said which platform.",
                          train.cars.map { "\($0) cars." } ?? "The train’s length isn’t known.", when]
      : ["BART’s train list hasn’t loaded yet.", "Expected about \(at)."]
    stats = Stats(platform: word(platform), cars: word(train.cars.map(String.init)), delay: word(late), late: (train.delay ?? 0) >= 60, count: train.cars,
                  opens: .init(title: "BART train information", lines: about + (answer?.time.map { ["BART · Updated \(agoText(now - $0))"] } ?? [])))
    guard recent, train.cars == nil else { return }
    reason = train.delay != nil ? "BART hasn’t reported this train’s length."
      : answer?.known == true && now - (answer?.time ?? 0) < BartTrains.lasts * 2 ? "BART’s list doesn’t clearly match this train. Check the station display for train length and delay."
      : "BART’s train list is unavailable. Check the station display for train length and delay."
  }
}
