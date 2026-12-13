import Testing
@testable import TinyTransit

@Suite("Result row fit")
struct RowFitTests {
  private func fit(_ space: Double) -> RowFit {
    rowFit(space: space, arrive: 100, ride: 68, gap: 8, number: 18, unit: 76, shortUnit: 24)
  }

  @Test func shortensTheUnitThenDropsTheRide() {
    #expect(fit(260) == .full)
    #expect(fit(252) == .full)
    #expect(fit(251) == .shortUnit)
    #expect(fit(200) == .shortUnit)
    #expect(fit(199) == .noRide)
    #expect(fit(120) == .noRide)
  }
}
