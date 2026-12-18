// The car-by-car layout of trainGeom in web/src/vehicles/layer.ts, in full-resolution image px.
import Foundation

struct CarLayout: Sendable, Equatable {
  var sprite: SpriteName
  /// Centre of the car, image px.
  var centre: Pt
  /// Sprite width and height in image px, before rotation.
  var width: Double
  var height: Double
  /// Degrees to turn this car from the lead's direction, clockwise on screen: its own stretch of a curve.
  var turn: Double = 0
}

struct TrainLayout: Sendable, Equatable {
  var look: TrainLook
  var cars: [CarLayout]
  /// Unit vector of travel on screen (y down).
  var forward: Pt
  /// Image px from the lead car's centre to its front end.
  var front: Double
  /// Whole train length and greatest width, image px.
  var length: Double
  var width: Double
  /// Middle of the train, image px.
  var middle: Pt
  /// The rear end of the last car, image px.
  var tail: Pt
  /// Nose, each car's centre, tail, image px: the line a tap is measured against (spine in layer.ts).
  var spine: [Pt]
}

/// The difference b - a between two angles in degrees, -180 to 180.
private func turnBetween(_ a: Double, _ b: Double) -> Double {
  let d = (b - a).truncatingRemainder(dividingBy: 360)
  return (d + 540).truncatingRemainder(dividingBy: 360) - 180
}

/// On a track (`track` and the lead's place `s` along it, from the fleet) each car sits one car
/// length behind the one ahead along the track, turned its own way on a curve. With no track the
/// trailing cars sit straight back from the lead along its direction of travel.
func trainLayout(_ p: Placement, mode: Mode, cars: Int, pxPerMetre: Double, track: Track? = nil, s: Double? = nil,
                 regional: RegionalBus? = nil) -> TrainLayout {
  let look = trainLook(mode: mode, cars: cars, view: p.view, screenAngle: p.screenAngle, regional: regional)
  let k = pxPerMetre / spriteUnitsPerMetre  // image px per sprite unit
  func lenOf(_ n: SpriteName) -> Double { look.length(n) * k }
  var out: [CarLayout] = []
  var leadAngle = p.screenAngle
  if let track, let s {
    let poses = carPositions(track, leadS: s, cars: look.cars.count, carLengthPx: look.cars.map { lenOf($0) - look.overlap * k })
    leadAngle = poses[0].angle
    for (i, name) in look.cars.enumerated() {
      out.append(
        CarLayout(
          sprite: name, centre: Pt(x: poses[i].x, y: poses[i].y), width: name.size.width * k, height: name.size.height * k,
          turn: turnBetween(p.screenAngle, poses[i].angle)))
    }
  } else {
    let a = p.screenAngle * Double.pi / 180
    let f = Pt(x: sin(a), y: -cos(a))
    var back = 0.0
    for (i, name) in look.cars.enumerated() {
      if i > 0 { back += lenOf(look.cars[i - 1]) / 2 + lenOf(name) / 2 - look.overlap * k }
      out.append(
        CarLayout(sprite: name, centre: Pt(x: p.x - f.x * back, y: p.y - f.y * back), width: name.size.width * k, height: name.size.height * k))
    }
  }
  let a = leadAngle * Double.pi / 180
  let f = Pt(x: sin(a), y: -cos(a))
  let first = out[0].centre
  let last = out[out.count - 1].centre
  let front = lenOf(look.cars[0]) / 2
  let rear = lenOf(look.cars[look.cars.count - 1]) / 2
  let nose = Pt(x: first.x + f.x * front, y: first.y + f.y * front)
  // The rear of the last car, along that car's own direction: on a curve it is not the lead's.
  let b = (p.screenAngle + out[out.count - 1].turn) * Double.pi / 180
  let tail = Pt(x: last.x - sin(b) * rear, y: last.y + cos(b) * rear)
  // Nose to lead centre, lead to last car's centre, its rear: on a curve a chord, as on the page.
  return TrainLayout(
    look: look, cars: out, forward: f, front: front, length: front + hypot(first.x - last.x, first.y - last.y) + rear,
    width: look.cars.map { look.breadth($0) * k }.max() ?? 0,
    middle: Pt(x: (nose.x + tail.x) / 2, y: (nose.y + tail.y) / 2), tail: tail, spine: [nose] + out.map(\.centre) + [tail])
}

private func distToSegment(_ p: Pt, _ a: Pt, _ b: Pt) -> Double {
  let dx = b.x - a.x
  let dy = b.y - a.y
  let len2 = dx * dx + dy * dy
  let t = len2 == 0 ? 0 : min(1, max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
  return hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/// Screen px from a tap to a train, nose to tail, or to its badge; nil when the tap is beyond a
/// fingertip of both. `lead` is the lead car's centre in image px. Same rule as hitVehicle in
/// web/src/vehicles/layer.ts, so the back of a 5-car BART train is as tappable as the front.
func tapDistance(_ t: TrainLayout, lead: Pt, scale: Double, toScreen: (Pt) -> Pt, tap: Pt) -> Double? {
  let f = t.forward
  let reach = max(22, t.width * scale / 2 + 14)
  let leadOnScreen = toScreen(lead)
  let ahead = t.front * scale + 14
  let badge = Pt(x: leadOnScreen.x + f.x * ahead, y: leadOnScreen.y + f.y * ahead)
  let toBadge = hypot(tap.x - badge.x, tap.y - badge.y)
  let spine = t.spine.map(toScreen)
  var toTrain = Double.infinity
  for i in spine.indices.dropFirst() { toTrain = min(toTrain, distToSegment(tap, spine[i - 1], spine[i])) }
  if toTrain > reach && toBadge > 18 { return nil }
  return toBadge <= 18 ? min(toTrain, toBadge) : toTrain
}
