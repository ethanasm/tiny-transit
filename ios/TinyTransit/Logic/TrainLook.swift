// Port of trainLook and the sprite sizes in web/src/vehicles/sprites.ts.
import Foundation

enum SpriteName: String, Sendable, CaseIterable {
  case lrv, lrvTail = "lrv_tail", bartLead = "bart_lead", bartMid = "bart_mid", bus, busRear = "bus_rear", busSide = "bus_side",
    pcc, pccRear = "pcc_rear", cable

  /// Size in sprite units, from each SVG's viewBox.
  var size: (width: Double, height: Double) {
    switch self {
    case .lrv, .lrvTail: (60, 382)
    case .bartLead: (70, 362)
    case .bartMid: (70, 313)
    case .bus, .busRear: (60, 222)
    case .busSide: (250, 92)
    case .pcc, .pccRear: (59, 253)
    case .cable: (59, 170)
    }
  }
}

/// Sprites are drawn at 20 units per metre across the screen.
let spriteUnitsPerMetre = 20.0

struct TrainLook: Sendable, Equatable {
  /// Sprite per car, lead car first.
  var cars: [SpriteName]
  /// Sprite units each car overlaps the one ahead of it, along the train.
  var overlap: Double
  /// Rotation in degrees (clockwise on screen) so the sprites point along the direction of travel.
  var rotate: Double
  /// Mirror the sprites left to right (side views travelling left).
  var mirror: Bool
  /// A side sprite: its length along the direction of travel is its width, not its height.
  var side: Bool

  func length(_ s: SpriteName) -> Double { side ? s.size.width : s.size.height }
  func breadth(_ s: SpriteName) -> Double { side ? s.size.height : s.size.width }
}

/// Which sprites make up a vehicle seen from the map's camera. Every sprite shows its end face at the
/// bottom, the end nearer the camera: front sprites travel down the screen, tail sprites up it.
func trainLook(mode: Mode, cars: Int, view: VehicleView, screenAngle: Double) -> TrainLook {
  let n = max(1, cars)
  let down = screenAngle > 90 && screenAngle < 270
  if mode == .bus && (view == .sideLeft || view == .sideRight) {
    let left = view == .sideLeft
    return TrainLook(cars: [.busSide], overlap: 0, rotate: screenAngle - (left ? 270 : 90), mirror: left, side: true)
  }
  let rotate = down ? screenAngle - 180 : screenAngle
  switch mode {
  case .bart:
    // The car nearest the camera shows a cab face: the lead going down, the last car going up.
    let mids = Array(repeating: SpriteName.bartMid, count: n - 1)
    return TrainLook(cars: down ? [.bartLead] + mids : mids + [.bartLead], overlap: 3, rotate: rotate, mirror: false, side: false)
  case .metro:
    return TrainLook(cars: Array(repeating: down ? .lrv : .lrvTail, count: n), overlap: 41, rotate: rotate, mirror: false, side: false)
  case .cablecar:
    // The top-down cable car always has its nose at the bottom.
    return TrainLook(cars: [.cable], overlap: 0, rotate: screenAngle - 180, mirror: false, side: false)
  case .streetcar:
    return TrainLook(cars: Array(repeating: down ? .pcc : .pccRear, count: n), overlap: 0, rotate: rotate, mirror: false, side: false)
  case .bus:
    return TrainLook(cars: Array(repeating: down ? .bus : .busRear, count: n), overlap: 0, rotate: rotate, mirror: false, side: false)
  }
}
