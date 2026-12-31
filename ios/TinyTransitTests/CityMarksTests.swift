import CoreGraphics
import Foundation
import Testing
@testable import TinyTransit

/// The outlines on the city map. The cases match `sf-marks.test.ts` on the web.
struct CityMarksTests {
  private let modes = ["metro", "bart", "train", "f", "cable", "bus"]

  private func reach(_ mode: String, _ size: CGSize, _ angle: Double) -> Double {
    CityMarks.reach(mode, size, toward: CGPoint(x: sin(angle), y: -cos(angle)))
  }

  @Test func reachesTheEdgeOfEachShapeInEveryDirection() {
    for mode in modes {
      let size = CityMarks.small(mode), w = Double(size.width / 2), h = Double(size.height / 2)
      let outline = CityMarks.outline(mode, size)
      #expect(abs(reach(mode, size, 0) - h) < 0.001)
      #expect(abs(reach(mode, size, .pi) - h) < 0.001)
      #expect(abs(reach(mode, size, .pi / 2) - w) < 0.001)
      for angle in stride(from: 0, to: 2 * Double.pi, by: 0.1) {
        let r = reach(mode, size, angle)
        // The tips of a diamond are rounded off, which this leaves out.
        if mode != "f" { #expect(outline.contains(CGPoint(x: sin(angle) * (r - 0.1), y: -cos(angle) * (r - 0.1)))) }
        #expect(!outline.contains(CGPoint(x: sin(angle) * (r + 0.1), y: -cos(angle) * (r + 0.1))))
      }
    }
  }

  @Test func eachShapeIsAsLargeAsItSays() {
    for mode in modes {
      for size in [CityMarks.small(mode), CityMarks.large(mode, width: 40)] {
        for grown in [0, 2.0] {
          let box = CityMarks.outline(mode, size, grown: grown).boundingBoxOfPath
          // Rounded tips fall short of a diamond's full size.
          let short = mode == "f" ? 6.0 : 0.01
          #expect(box.width <= size.width + 2 * grown + 0.01 && box.width >= size.width + 2 * grown - short)
          #expect(box.height <= size.height + 2 * grown + 0.01 && box.height >= size.height + 2 * grown - short)
          #expect(abs(box.midX) < 0.01 && abs(box.midY) < 0.01)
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
