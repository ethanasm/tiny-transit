// Small string helpers the planner logic shares, as the page's TypeScript has them.
import Foundation

// clockTime and ageText live in VehicleCardModel.swift.

/// JavaScript's Math.round: halves go up.
func jsRound(_ v: Double) -> Int { Int((v + 0.5).rounded(.down)) }

/// Runs of white space as one space, trimmed.
func tidy(_ s: String) -> String {
  s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
}

/// Lower case, everything but ASCII letters and digits as single spaces, trimmed: for matching names.
func foldName(_ s: String) -> String {
  var out = ""
  var gap = false
  for ch in s.lowercased().unicodeScalars {
    if ("a"..."z").contains(ch) || ("0"..."9").contains(ch) {
      if gap && !out.isEmpty { out.append(" ") }
      gap = false
      out.unicodeScalars.append(ch)
    } else {
      gap = true
    }
  }
  return out
}

func plural(_ n: Int, _ one: String, _ many: String? = nil) -> String {
  "\(n) \(n == 1 ? one : many ?? "\(one)s")"
}

/// String order as JavaScript's localeCompare gives it for the names and ids in the data.
func jsLocaleLess(_ a: String, _ b: String) -> Bool {
  a.compare(b, locale: Locale(identifier: "en_US")) == .orderedAscending
}

extension Sequence {
  /// A stable sort, as Array.prototype.sort is: ties keep their order.
  func stableSorted(by less: (Element, Element) -> Bool) -> [Element] {
    enumerated().sorted { a, b in
      if less(a.element, b.element) { return true }
      if less(b.element, a.element) { return false }
      return a.offset < b.offset
    }.map(\.element)
  }
}
