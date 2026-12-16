import Foundation

/// Reuse Market's arc-length geometry in north-up drawing units. The scene's
/// y axis points south, so negate y when converting to east/north vectors.
struct CityPose: Equatable {
  var x, y, angle: Double

  init(x: Double, y: Double, angle: Double) {
    self.x = x
    self.y = y
    self.angle = angle
  }

  init(_ fix: CitySnapshot.Vehicle) {
    self.init(x: fix.x, y: fix.y, angle: fix.angle)
  }

  var en: EN { EN(e: x, n: -y) }
  var forward: CGPoint { CGPoint(x: sin(angle * .pi / 180), y: -cos(angle * .pi / 180)) }

  func alignment(with tangent: EN) -> Double {
    let heading = forward
    return heading.x * tangent.e - heading.y * tangent.n
  }
}

struct CityMotion {
  let fix: CitySnapshot.Vehicle
  let start: CityPose
  let track: Line?
  let from, to, direction: Double
  let duration, started: Double

  static func lines(_ paths: [[[Double]]]) -> [Line] {
    paths.map { path in
      Line(path.compactMap { pair in pair.count == 2 ? EN(e: pair[0], n: -pair[1]) : nil })
    }.filter { $0.length > 0 }
  }

  init(fix: CitySnapshot.Vehicle, last: CityMotion?, tracks: [Line], clock: Double, now: Double,
       reduceMotion: Bool = false) {
    // A poll may repeat a report for several minutes. Preserve its original
    // animation timeline instead of starting a new one every 15 seconds.
    if let last, !reduceMotion, fix == last.fix {
      self = last
      return
    }
    self.fix = fix
    started = clock
    let end = CityPose(fix)
    let prior = last?.fix.line == fix.line && last?.fix.destination == fix.destination ? last : nil
    var initial = end
    var interval = 0.0
    let cold = prior == nil
    if !reduceMotion && fix.opacity(at: now) == 1 {
      if let prior {
        initial = prior.pose(at: clock) ?? end
        interval = fix.time - prior.fix.time
      } else if let previous = fix.previous {
        initial = CityPose(x: previous.x, y: previous.y, angle: previous.angle)
        interval = fix.time - previous.time
      }
    }
    let distance = hypot(end.x - initial.x, end.y - initial.y)
    let limit = min(700, 4 * max(15, interval) + 5)
    let moving = distance > 0.01 && distance <= limit && (0...300).contains(interval)
    var match: (Line, OnLine, OnLine, Double)?
    var nearest: (Line, OnLine)?
    for line in tracks {
      guard let b = nearestOnLine(line, end.en), b.dist < 3 else { continue }
      if b.dist < (nearest?.1.dist ?? .infinity) { nearest = (line, b) }
      guard moving, let a = nearestOnLine(line, initial.en), a.dist < 3,
            abs(b.s - a.s) <= min(limit, distance * 2 + 4) else { continue }
      // A route may be digitized in either direction. Check both local
      // tangents so a legitimate bend works but a turnback or GPS reversal
      // never tows the train backwards along the old trip.
      let sign = b.s >= a.s ? 1.0 : -1.0
      guard initial.alignment(with: a.t) * sign > 0.1,
            end.alignment(with: b.t) * sign > 0.1 else { continue }
      let cost = a.dist + b.dist
      if cost < (match?.3 ?? .infinity) { match = (line, a, b, cost) }
    }
    // Only bridge a short GPS gap off-route. Large jumps across branches
    // should go straight to the fix instead of cutting across city blocks.
    let heading = EN(e: end.x - initial.x, n: initial.y - end.y)
    let direct = moving && match == nil && distance < 16
      && initial.alignment(with: heading) > distance * 0.1
      && end.alignment(with: heading) > distance * 0.1
    if !direct, match == nil, let (line, b) = nearest { match = (line, b, b, b.dist) }
    let a = match?.1.s ?? 0
    let b = match?.2.s ?? 0
    let length = direct ? distance : abs(b - a)
    let fraction = cold ? min(0.12, 10 / max(1, length)) : 1
    let bart = BadgeShape.bartLabels[fix.line] != nil
    duration = length < 0.01 ? 0 : cold || bart ? 15 : min(90, max(15, interval / 2))
    track = match?.0
    from = b + (a - b) * fraction
    to = b
    start = direct ? CityPose(x: end.x + (initial.x - end.x) * fraction,
                              y: end.y + (initial.y - end.y) * fraction, angle: initial.angle) : end
    if a != b {
      direction = b > a ? 1 : -1
    } else if let tangent = match?.2.t {
      direction = end.alignment(with: tangent) < 0 ? -1 : 1
    } else {
      direction = 1
    }
  }

  func pose(at clock: Double, behind: Double = 0) -> CityPose? {
    let t = duration > 0 ? max(0, min(1, (clock - started) / duration)) : 1
    if let track {
      let s = from + (to - from) * t - direction * behind
      guard s >= 0 && s <= track.length else { return nil }
      let point = pointAt(track, s)
      return CityPose(x: point.p.e, y: -point.p.n,
                      angle: atan2(direction * point.t.e, direction * point.t.n) * 180 / .pi)
    }
    let rotation = (fix.angle - start.angle) * .pi / 180
    let angle = start.angle + t * atan2(sin(rotation), cos(rotation)) * 180 / .pi
    let p = CityPose(x: start.x + (fix.x - start.x) * t, y: start.y + (fix.y - start.y) * t, angle: angle)
    return CityPose(x: p.x - p.forward.x * behind, y: p.y - p.forward.y * behind, angle: angle)
  }
}
