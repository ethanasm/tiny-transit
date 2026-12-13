// Port of shared/src/project.ts. Flat-earth maths, fine over a few kilometres.
import Foundation

/// Full-resolution image px, x right, y down.
struct Pt: Sendable, Hashable {
  var x: Double
  var y: Double
}

/// Ground metres east and north of an origin.
struct EN: Sendable, Hashable {
  var e: Double
  var n: Double
}

private let mPerDegLat = 110_540.0
private let mPerDegLon = 111_320.0

func toMetres(_ origin: some Located, _ p: some Located) -> EN {
  EN(
    e: (p.lon - origin.lon) * mPerDegLon * cos((origin.lat * Double.pi) / 180),
    n: (p.lat - origin.lat) * mPerDegLat)
}

func fromMetres(_ origin: some Located, _ e: Double, _ n: Double) -> LatLon {
  LatLon(
    lat: origin.lat + n / mPerDegLat,
    lon: origin.lon + e / (mPerDegLon * cos((origin.lat * Double.pi) / 180)))
}

/// Ground position to full-resolution image px.
func project(_ m: MapManifest, _ p: some Located) -> Pt {
  enToPx(m, toMetres(m.origin, p))
}

/// Ground metres from the manifest origin to full-resolution image px.
func enToPx(_ m: MapManifest, _ p: EN) -> Pt {
  let g = m.georef
  return Pt(x: g[0] * p.e + g[1] * p.n + g[2], y: g[3] * p.e + g[4] * p.n + g[5])
}

/// Full-resolution image px to ground position.
func unproject(_ m: MapManifest, _ pt: Pt) -> LatLon {
  let g = m.georef
  let det = g[0] * g[4] - g[1] * g[3]
  let dx = pt.x - g[2]
  let dy = pt.y - g[5]
  return fromMetres(m.origin, (g[4] * dx - g[1] * dy) / det, (g[0] * dy - g[3] * dx) / det)
}

/// Distance in metres between two points.
func metresBetween(_ a: some Located, _ b: some Located) -> Double {
  let m = toMetres(a, b)
  return hypot(m.e, m.n)
}
