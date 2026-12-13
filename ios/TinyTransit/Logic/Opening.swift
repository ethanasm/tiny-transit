// Port of web/src/map/opening.ts. Where the app opens when no starting place has been chosen: on
// the Ferry Building, with the foot of Market above it and the bay below, when the art covers it;
// otherwise on the station whose departures go with the view (Embarcadero, at Market's bay end),
// or failing that the nearest drawn part of the map to the building.
// The sheet stays on that station, which has BART, the Metro and the buses, until the map has been
// moved out of the opening frame, or up Market past the station (inOpeningHold): a small drag to
// look around does not swap the board for the Ferry Building stop's, which is the F line only.
import Foundation

let ferryBuilding = LatLon(lat: 37.7955, lon: -122.3937)
/// Market St at Steuart St, where the street meets the plaza in front of the building.
private let footOfMarket = LatLon(lat: 37.79443, lon: -122.39493)
/// About 120 m out over the bay behind the building, on Market's line.
private let onTheBay = LatLon(lat: 37.79626, lon: -122.39273)
/// The departures shown for the opening view come from the station nearest the building, if one is this near.
private let stationWithinMetres = 800.0

struct Opening: Sendable, Equatable {
  /// Image px to put in the middle of the open screen.
  var centre: Pt
  /// Image px, top to bottom, that the screen should take in; nil to keep the usual zoom.
  var span: Double?
  /// The station whose departures go with this view: Embarcadero, with today's data.
  var station: Place?
  /// Where the middle of the open map can be with the sheet still on the station: the opening frame
  /// (half its span from its centre, up, down and sideways) stretched to take in the station's own
  /// point, so going from the frame towards the station does not pass through another place's
  /// board on the way. Nil when the opening has no frame of its own.
  var hold: ImageRect?
}

/// Whether the middle of the open map is still where the opening's station holds the sheet. An
/// opening with no frame of its own (a map that stops short of the building) is left by any move.
func inOpeningHold(_ o: Opening, _ middle: Pt) -> Bool {
  guard let h = o.hold else { return false }
  return middle.x >= h.x0 && middle.x <= h.x1 && middle.y >= h.y0 && middle.y <= h.y1
}

func openingView(_ m: MapManifest, _ bands: [Band], _ places: [Place]) -> Opening {
  let fb = project(m, ferryBuilding)
  let top = bands[0].y0
  let end = bands[bands.count - 1].y1
  func at(_ y: Double) -> Band {
    bands.first { y >= $0.y0 && y <= $0.y1 } ?? (y < top ? bands[0] : bands[bands.count - 1])
  }
  func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double { max(lo, min(hi, v)) }

  var station: Place?
  var best = stationWithinMetres
  for p in places where p.station {
    let d = metresBetween(ferryBuilding, p)
    if d < best {
      station = p
      best = d
    }
  }

  func isDrawn(_ p: Pt) -> Bool {
    let b = at(p.y)
    return p.y >= top && p.y <= end && p.x >= b.x0 && p.x <= b.x1
  }
  guard isDrawn(fb) else {
    // The sheet lists the station's departures, so show the station: the end of the map is just
    // beyond it. With no station on the map, the nearest drawn point to the building.
    if let station, case let st = project(m, station), isDrawn(st) {
      return Opening(centre: st, span: nil, station: station, hold: nil)
    }
    let y = clamp(fb.y, top, end)
    let b = at(y)
    return Opening(centre: Pt(x: clamp(fb.x, b.x0, b.x1), y: y), span: nil, station: station, hold: nil)
  }
  let ys = [project(m, footOfMarket).y, fb.y, project(m, onTheBay).y].map { clamp($0, top, end) }
  let y0 = ys.min()!
  let y1 = ys.max()!
  let centre = Pt(x: fb.x, y: (y0 + y1) / 2)
  let half = (y1 - y0) / 2
  let st = station.map { project(m, $0) } ?? centre
  let hold = ImageRect(
    x0: min(centre.x - half, st.x), y0: min(centre.y - half, st.y),
    x1: max(centre.x + half, st.x), y1: max(centre.y + half, st.y))
  return Opening(centre: centre, span: y1 - y0, station: station, hold: hold)
}

/// The zoom, in points per image px, at which the opening frame fills `fill` of the open screen,
/// never closer than the usual zoom. On a phone the open screen is the space between the top bar
/// and the sheet at its usual half height, whatever height the sheet has while it is still loading,
/// so the zoom does not change as the departures arrive. Docked, it is the map's height below the
/// top inset. Nil when the opening keeps the usual zoom.
func openingScale(_ o: Opening, height: Double, top: Double, docked: Bool, usual: Double, fill: Double = 0.94) -> Double? {
  guard let span = o.span, span > 0 else { return nil }
  let open = docked ? height - top : max(height * 0.25, height / 2 - top)
  return min(usual, open * fill / span)
}
