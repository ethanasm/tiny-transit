// Swift mirror of shared/src/contract.ts, the frozen data contract between the Worker and the
// clients. Field names match the JSON exactly. Times are unix seconds (Double, as JSON numbers are),
// angles are degrees clockwise from north.
//
// Fields the TypeScript types as `T | null` are Swift optionals that always encode, writing null,
// so a decode and re-encode keeps every key (ContractTests checks this on every fixture).

import Foundation

enum Agency: String, Codable, Sendable, Hashable { case muni, bart }

/// Where a stop, track or vehicle sits: on the street, in the Muni Metro tunnel, or in the BART tunnel.
enum Level: String, Codable, Sendable, Hashable { case street, metro, bart }

/// Inbound is toward Embarcadero.
enum Direction: String, Codable, Sendable, Hashable { case inbound, outbound }

enum Mode: String, Codable, Sendable, Hashable { case metro, streetcar, bus, cablecar, bart }

/// Anything with a ground position.
protocol Located {
  var lat: Double { get }
  var lon: Double { get }
}

struct LatLon: Codable, Sendable, Hashable, Located {
  var lat: Double
  var lon: Double
}

// MARK: - Static corridor data

struct Stop: Codable, Sendable, Hashable, Located, Identifiable {
  var id: String  // agency-prefixed GTFS stop id, "muni:16995", "bart:POWL"
  var agency: Agency
  var name: String
  var level: Level
  var lines: [String]
  var lat: Double
  var lon: Double
}

/// What the user picks as origin or destination. A station groups every platform and nearby surface stop.
struct Place: Codable, Sendable, Hashable, Located, Identifiable {
  var id: String
  var name: String
  var station: Bool
  var stops: [Stop]
  var lat: Double
  var lon: Double
}

/// A shape vertex, written in JSON as `[lat, lon]`.
struct ShapePoint: Codable, Sendable, Hashable, Located {
  var lat: Double
  var lon: Double

  init(lat: Double, lon: Double) {
    self.lat = lat
    self.lon = lon
  }

  init(from decoder: any Decoder) throws {
    var c = try decoder.unkeyedContainer()
    lat = try c.decode(Double.self)
    lon = try c.decode(Double.self)
  }

  func encode(to encoder: any Encoder) throws {
    var c = encoder.unkeyedContainer()
    try c.encode(lat)
    try c.encode(lon)
  }
}

/// One stretch of one line in one direction at one level, in travel order.
struct Shape: Codable, Sendable, Hashable, Identifiable {
  var id: String
  var agency: Agency
  var line: String
  var direction: Direction
  var level: Level
  var seq: Int
  var points: [ShapePoint]
}

struct LineInfo: Codable, Sendable, Hashable {
  var agency: Agency
  var line: String  // badge text: "N", "F", "5R", "Yellow"
  var name: String  // "N Judah", "Yellow Line"
  var mode: Mode
  var color: String  // badge background, #rrggbb
  var textColor: String
  var cars: Int
}

struct Bounds: Codable, Sendable, Hashable {
  var south: Double
  var west: Double
  var north: Double
  var east: Double
}

struct StaticData: Codable, Sendable, Hashable {
  struct GeneratedFrom: Codable, Sendable, Hashable {
    var muni: String
    var bart: String
  }

  var generatedFrom: GeneratedFrom
  var bounds: Bounds
  var places: [Place]
  var shapes: [Shape]
  var lines: [LineInfo]
}

// MARK: - Live data

enum VehicleSource: String, Codable, Sendable, Hashable {
  /// A reported position.
  case gps
  /// Computed from predictions, never shown as live.
  case estimated
}

struct Vehicle: Codable, Sendable, Hashable, Located, Identifiable {
  var id: String  // "muni:<vehicle id>" or "bart:<trip id>"
  var agency: Agency
  var line: String
  var headsign: String  // "" when unknown
  var label: String  // number painted on the vehicle, "" when unknown
  var direction: Direction?
  var bearing: Double?
  var cars: Int
  var source: VehicleSource
  var fixTime: Double
  var tripId: String?
  var lat: Double
  var lon: Double

  private enum CodingKeys: String, CodingKey {
    case id, agency, line, headsign, label, direction, bearing, cars, source, fixTime, tripId, lat, lon
  }

  init(
    id: String, agency: Agency, line: String, headsign: String, label: String, direction: Direction?,
    bearing: Double?, cars: Int, source: VehicleSource, fixTime: Double, tripId: String?, lat: Double, lon: Double
  ) {
    self.id = id
    self.agency = agency
    self.line = line
    self.headsign = headsign
    self.label = label
    self.direction = direction
    self.bearing = bearing
    self.cars = cars
    self.source = source
    self.fixTime = fixTime
    self.tripId = tripId
    self.lat = lat
    self.lon = lon
  }

  init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    agency = try c.decode(Agency.self, forKey: .agency)
    line = try c.decode(String.self, forKey: .line)
    headsign = try c.decode(String.self, forKey: .headsign)
    label = try c.decode(String.self, forKey: .label)
    direction = try c.decode(Direction?.self, forKey: .direction)
    bearing = try c.decode(Double?.self, forKey: .bearing)
    cars = try c.decode(Int.self, forKey: .cars)
    source = try c.decode(VehicleSource.self, forKey: .source)
    fixTime = try c.decode(Double.self, forKey: .fixTime)
    tripId = try c.decode(String?.self, forKey: .tripId)
    lat = try c.decode(Double.self, forKey: .lat)
    lon = try c.decode(Double.self, forKey: .lon)
  }

  func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(id, forKey: .id)
    try c.encode(agency, forKey: .agency)
    try c.encode(line, forKey: .line)
    try c.encode(headsign, forKey: .headsign)
    try c.encode(label, forKey: .label)
    try c.encode(direction, forKey: .direction)
    try c.encode(bearing, forKey: .bearing)
    try c.encode(cars, forKey: .cars)
    try c.encode(source, forKey: .source)
    try c.encode(fixTime, forKey: .fixTime)
    try c.encode(tripId, forKey: .tripId)
    try c.encode(lat, forKey: .lat)
    try c.encode(lon, forKey: .lon)
  }
}

struct TripStop: Codable, Sendable, Hashable {
  var stopId: String
  var placeId: String
  var arrive: Double
  var depart: Double
}

/// One vehicle run through the corridor, with predicted times at corridor stops only.
struct TripPrediction: Codable, Sendable, Hashable {
  var tripId: String
  var agency: Agency
  var line: String
  var headsign: String
  var direction: Direction?
  var vehicleId: String?
  var vehicleOnTrip: Bool
  var stops: [TripStop]

  private enum CodingKeys: String, CodingKey {
    case tripId, agency, line, headsign, direction, vehicleId, vehicleOnTrip, stops
  }

  init(
    tripId: String, agency: Agency, line: String, headsign: String, direction: Direction?, vehicleId: String?,
    vehicleOnTrip: Bool, stops: [TripStop]
  ) {
    self.tripId = tripId
    self.agency = agency
    self.line = line
    self.headsign = headsign
    self.direction = direction
    self.vehicleId = vehicleId
    self.vehicleOnTrip = vehicleOnTrip
    self.stops = stops
  }

  init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    tripId = try c.decode(String.self, forKey: .tripId)
    agency = try c.decode(Agency.self, forKey: .agency)
    line = try c.decode(String.self, forKey: .line)
    headsign = try c.decode(String.self, forKey: .headsign)
    direction = try c.decode(Direction?.self, forKey: .direction)
    vehicleId = try c.decode(String?.self, forKey: .vehicleId)
    vehicleOnTrip = try c.decode(Bool.self, forKey: .vehicleOnTrip)
    stops = try c.decode([TripStop].self, forKey: .stops)
  }

  func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(tripId, forKey: .tripId)
    try c.encode(agency, forKey: .agency)
    try c.encode(line, forKey: .line)
    try c.encode(headsign, forKey: .headsign)
    try c.encode(direction, forKey: .direction)
    try c.encode(vehicleId, forKey: .vehicleId)
    try c.encode(vehicleOnTrip, forKey: .vehicleOnTrip)
    try c.encode(stops, forKey: .stops)
  }
}

/// A list that leaves out the entries it can't read, such as a vehicle of an agency this version
/// doesn't know, and keeps the rest. When it can read none of them the reply itself is wrong.
struct Readable<Element: Decodable>: Decodable {
  let elements: [Element]

  private struct Entry: Decodable {
    let element: Element?
    let error: (any Error)?

    init(from decoder: any Decoder) {
      do {
        element = try Element(from: decoder)
        error = nil
      } catch {
        element = nil
        self.error = error
      }
    }
  }

  init(from decoder: any Decoder) throws {
    let entries = try decoder.singleValueContainer().decode([Entry].self)
    elements = entries.compactMap(\.element)
    if elements.isEmpty, let error = entries.first?.error { throw error }
  }
}

struct Snapshot: Codable, Sendable, Hashable {
  struct Stale: Codable, Sendable, Hashable {
    var muni: Bool
    var bart: Bool
  }

  struct FetchedAt: Codable, Sendable, Hashable {
    var muniPositions: Double?
    var muniTrips: Double?
    var bart: Double?

    private enum CodingKeys: String, CodingKey { case muniPositions, muniTrips, bart }

    init(muniPositions: Double?, muniTrips: Double?, bart: Double?) {
      self.muniPositions = muniPositions
      self.muniTrips = muniTrips
      self.bart = bart
    }

    init(from decoder: any Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      muniPositions = try c.decode(Double?.self, forKey: .muniPositions)
      muniTrips = try c.decode(Double?.self, forKey: .muniTrips)
      bart = try c.decode(Double?.self, forKey: .bart)
    }

    func encode(to encoder: any Encoder) throws {
      var c = encoder.container(keyedBy: CodingKeys.self)
      try c.encode(muniPositions, forKey: .muniPositions)
      try c.encode(muniTrips, forKey: .muniTrips)
      try c.encode(bart, forKey: .bart)
    }
  }

  var generatedAt: Double  // server clock
  var vehicles: [Vehicle]
  var trips: [TripPrediction]
  var stale: Stale
  var fetchedAt: FetchedAt

  private enum CodingKeys: String, CodingKey { case generatedAt, vehicles, trips, stale, fetchedAt }

  init(generatedAt: Double, vehicles: [Vehicle], trips: [TripPrediction], stale: Stale, fetchedAt: FetchedAt) {
    self.generatedAt = generatedAt
    self.vehicles = vehicles
    self.trips = trips
    self.stale = stale
    self.fetchedAt = fetchedAt
  }

  init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    generatedAt = try c.decode(Double.self, forKey: .generatedAt)
    vehicles = try c.decode(Readable<Vehicle>.self, forKey: .vehicles).elements
    trips = try c.decode(Readable<TripPrediction>.self, forKey: .trips).elements
    stale = try c.decode(Stale.self, forKey: .stale)
    fetchedAt = try c.decode(FetchedAt.self, forKey: .fetchedAt)
  }

  static let empty = Snapshot(
    generatedAt: 0, vehicles: [], trips: [], stale: Stale(muni: false, bart: false),
    fetchedAt: FetchedAt(muniPositions: nil, muniTrips: nil, bart: nil))
}

// MARK: - Trip options

enum TripStatus: String, Codable, Sendable, Hashable {
  /// GPS vehicle on this trip.
  case live
  /// BART: positions come from predictions.
  case estimated
  /// No vehicle reporting on this trip yet.
  case assigned
}

struct TripOption: Codable, Sendable, Hashable, Identifiable {
  var tripId: String
  var agency: Agency
  var line: String
  var headsign: String
  var vehicleId: String?
  var vehicleLabel: String
  var boardStopId: String
  var boardStopName: String
  var boardAt: Double
  var alightStopId: String
  var arriveAt: Double
  var status: TripStatus

  var id: String { tripId }

  private enum CodingKeys: String, CodingKey {
    case tripId, agency, line, headsign, vehicleId, vehicleLabel, boardStopId, boardStopName, boardAt, alightStopId,
      arriveAt, status
  }

  init(
    tripId: String, agency: Agency, line: String, headsign: String, vehicleId: String?, vehicleLabel: String,
    boardStopId: String, boardStopName: String, boardAt: Double, alightStopId: String, arriveAt: Double,
    status: TripStatus
  ) {
    self.tripId = tripId
    self.agency = agency
    self.line = line
    self.headsign = headsign
    self.vehicleId = vehicleId
    self.vehicleLabel = vehicleLabel
    self.boardStopId = boardStopId
    self.boardStopName = boardStopName
    self.boardAt = boardAt
    self.alightStopId = alightStopId
    self.arriveAt = arriveAt
    self.status = status
  }

  init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    tripId = try c.decode(String.self, forKey: .tripId)
    agency = try c.decode(Agency.self, forKey: .agency)
    line = try c.decode(String.self, forKey: .line)
    headsign = try c.decode(String.self, forKey: .headsign)
    vehicleId = try c.decode(String?.self, forKey: .vehicleId)
    vehicleLabel = try c.decode(String.self, forKey: .vehicleLabel)
    boardStopId = try c.decode(String.self, forKey: .boardStopId)
    boardStopName = try c.decode(String.self, forKey: .boardStopName)
    boardAt = try c.decode(Double.self, forKey: .boardAt)
    alightStopId = try c.decode(String.self, forKey: .alightStopId)
    arriveAt = try c.decode(Double.self, forKey: .arriveAt)
    status = try c.decode(TripStatus.self, forKey: .status)
  }

  func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(tripId, forKey: .tripId)
    try c.encode(agency, forKey: .agency)
    try c.encode(line, forKey: .line)
    try c.encode(headsign, forKey: .headsign)
    try c.encode(vehicleId, forKey: .vehicleId)
    try c.encode(vehicleLabel, forKey: .vehicleLabel)
    try c.encode(boardStopId, forKey: .boardStopId)
    try c.encode(boardStopName, forKey: .boardStopName)
    try c.encode(boardAt, forKey: .boardAt)
    try c.encode(alightStopId, forKey: .alightStopId)
    try c.encode(arriveAt, forKey: .arriveAt)
    try c.encode(status, forKey: .status)
  }
}

// MARK: - Map art

struct MapLevel: Codable, Sendable, Hashable {
  var scale: Double  // image px of this level per full-resolution px
  var cols: Int
  var rows: Int
  var path: String  // template with {col} and {row}, relative to the site root
}

/// The illustrated map. Full-resolution image px (x right, y down) from ground metres:
/// x = g[0]*E + g[1]*N + g[2], y = g[3]*E + g[4]*N + g[5], E and N east and north of `origin`.
struct MapManifest: Codable, Sendable, Hashable {
  var width: Double
  var height: Double
  var tileSize: Double
  var levels: [MapLevel]  // largest scale first
  var origin: LatLon
  var georef: [Double]
  var pxPerMetre: Double
  var note: String?
}
