import CoreGraphics
import Foundation
import Testing
@testable import TinyTransit

/// The outlines on the city map. The cases match `sf-marks.test.ts` on the web.
struct CityMarksTests {
  private let modes = ["metro", "bart", "train", "f", "cable", "bus"]

  @Test func reachesTheEdgeOfEachShapeInEveryDirection() {
    for mode in modes {
      let size = CityMarks.small(mode), w = Double(size.width / 2), h = Double(size.height / 2)
      let outline = CityMarks.outline(mode, size)
      // Rounding takes the points off a diamond.
      if mode != "f" {
        #expect(abs(CityMarks.reach(mode, size, 0) - h) < 0.001)
        #expect(abs(CityMarks.reach(mode, size, .pi) - h) < 0.001)
        #expect(abs(CityMarks.reach(mode, size, .pi / 2) - w) < 0.001)
      }
      for angle in stride(from: 0, to: 2 * Double.pi, by: 0.1) {
        let r = CityMarks.reach(mode, size, angle)
        #expect(outline.contains(CGPoint(x: sin(angle) * (r - 0.1), y: -cos(angle) * (r - 0.1))))
        #expect(!outline.contains(CGPoint(x: sin(angle) * (r + 0.1), y: -cos(angle) * (r + 0.1))))
      }
    }
  }

  @Test func eachShapeIsAsLargeAsItSays() {
    for mode in modes {
      for size in [CityMarks.small(mode), CityMarks.large(mode, width: 40)] {
        for grown in [0, 2.0] {
          let box = CityMarks.outline(mode, size, grown: grown).boundingBoxOfPath
          // Rounding takes the same off a diamond's points at any size.
          let cut = mode == "f" ? 2 * 0.14 * size.height * (2.squareRoot() - 1) : 0
          #expect(abs(box.width - (size.width + 2 * grown - cut)) < 0.05)
          #expect(abs(box.height - (size.height + 2 * grown - cut)) < 0.05)
          #expect(abs(box.midX) < 0.01 && abs(box.midY) < 0.01)
        }
      }
    }
  }

  @Test func theArrowheadIsClearOfTheMarkerWhicheverWayItPoints() {
    for (mode, width) in [("metro", 0.0), ("bart", 0), ("f", 0), ("cable", 0), ("train", 40), ("bus", 57)] {
      let size = CityMarks.large(mode, width: width)
      for degrees in stride(from: 0.0, to: 360, by: 5) {
        let angle = degrees * .pi / 180, base = CityMarks.base(mode, size, angle)
        let ahead = base - CityMarks.reach(mode, size, angle)
        #expect(ahead > 3.999 && ahead < 15)
        for side in [-4.0, 4] {
          #expect(hypot(side, base) > CityMarks.reach(mode, size, angle + atan2(side, base)) + 2.999)
        }
      }
    }
  }

  @Test func streetcarsAndCableCarsHaveShapesOfTheirOwn() {
    // A diamond leaves its corners empty. A dome is round above and square below.
    let corner = CGPoint(x: 7, y: 7), above = CGPoint(x: 7, y: -7), square = CGSize(width: 16, height: 16)
    #expect(!CityMarks.outline("f", square).contains(corner))
    #expect(CityMarks.outline("cable", square).contains(corner) && !CityMarks.outline("cable", square).contains(above))
    #expect(CityMarks.outline("bart", square).contains(corner) && CityMarks.outline("bart", square).contains(above))
  }
}
