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
