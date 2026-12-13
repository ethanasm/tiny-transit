// The car-by-car layout of trainGeom in web/src/vehicles/layer.ts, in full-resolution image px.
import Foundation

struct CarLayout: Sendable, Equatable {
  var sprite: SpriteName
  /// Centre of the car, image px.
  var centre: Pt
  /// Sprite width and height in image px, before rotation.
  var width: Double
  var height: Double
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
}

/// Trailing cars sit straight back from the lead along its direction of travel (the web page does the
/// same until the motion engine lays them along the shape).
func trainLayout(_ p: Placement, mode: Mode, cars: Int, pxPerMetre: Double) -> TrainLayout {
  let look = trainLook(mode: mode, cars: cars, view: p.view, screenAngle: p.screenAngle)
  let k = pxPerMetre / spriteUnitsPerMetre  // image px per sprite unit
  let a = p.screenAngle * Double.pi / 180
  let f = Pt(x: sin(a), y: -cos(a))
  var out: [CarLayout] = []
  var back = 0.0
  for (i, name) in look.cars.enumerated() {
    if i > 0 { back += look.length(look.cars[i - 1]) * k / 2 + look.length(name) * k / 2 - look.overlap * k }
    out.append(
      CarLayout(sprite: name, centre: Pt(x: p.x - f.x * back, y: p.y - f.y * back), width: name.size.width * k, height: name.size.height * k))
  }
  let front = look.length(look.cars[0]) * k / 2
  let length = front + back + look.length(look.cars[look.cars.count - 1]) * k / 2
  let mid = front - length / 2
  return TrainLayout(
    look: look, cars: out, forward: f, front: front, length: length,
    width: look.cars.map { look.breadth($0) * k }.max() ?? 0,
    middle: Pt(x: p.x + f.x * mid, y: p.y + f.y * mid))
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
  let nose = toScreen(Pt(x: lead.x + f.x * t.front, y: lead.y + f.y * t.front))
  let back = t.length - t.front
  let tail = toScreen(Pt(x: lead.x - f.x * back, y: lead.y - f.y * back))
  let reach = max(22, t.width * scale / 2 + 14)
  let leadOnScreen = toScreen(lead)
  let ahead = t.front * scale + 14
  let badge = Pt(x: leadOnScreen.x + f.x * ahead, y: leadOnScreen.y + f.y * ahead)
  let toBadge = hypot(tap.x - badge.x, tap.y - badge.y)
  let toTrain = distToSegment(tap, nose, tail)
  if toTrain > reach && toBadge > 18 { return nil }
  return toBadge <= 18 ? min(toTrain, toBadge) : toTrain
}
