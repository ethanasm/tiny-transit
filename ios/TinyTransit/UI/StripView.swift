import SwiftUI

/// The corridor strip above the result rows: the leading option's line as a straight rail of the
/// stations it serves, the ridden stretch in blue, and each option's vehicle riding it as a token.
/// A tap on a token picks its row, as a preview. Port of the strip in web/src/ui/sheet.ts.
struct StripView: View {
  let strip: StripModel
  let selected: String?
  let pick: (String) -> Void

  private let inset: CGFloat = 14
  private let labelSize: CGFloat = 11.5
  private let railY: CGFloat = 38

  var body: some View {
    GeometryReader { geo in
      let w = geo.size.width - inset * 2
      let x = { (f: Double) in inset + CGFloat(f) * w }
      ZStack(alignment: .topLeading) {
        Capsule().fill(Theme.ink.opacity(0.12)).frame(width: w, height: 4).position(x: inset + w / 2, y: railY)
        if strip.span.count == 2 {
          let a = x(strip.span[0])
          let b = x(strip.span[1])
          Capsule().fill(Theme.blue).frame(width: max(4, b - a), height: 5).position(x: (a + b) / 2, y: railY)
        }
        ForEach(strip.stops) { s in
          pip(s).position(x: x(s.x), y: railY)
        }
        ForEach(labels(width: geo.size.width, x: x), id: \.stop.id) { l in
          Text(l.stop.short)
            .font(.system(size: labelSize, weight: l.key ? .bold : .semibold))
            .foregroundStyle(l.key ? Theme.ink : Theme.muted)
            .fixedSize()
            .position(x: l.centre, y: railY + 20)
        }
        let tokens = tokenLayout(width: geo.size.width, x: x)
        ForEach(tokens, id: \.token.id) { t in
          Button { pick(t.token.tripId) } label: {
            VStack(spacing: 0) {
              BadgeChip(text: t.token.badge, color: t.token.color, textColor: t.token.textColor, size: 12)
                .overlay {
                  if t.token.tripId == selected {
                    RoundedRectangle(cornerRadius: BadgeShape(t.token.badge).radius(25, wide: 6))
                      .strokeBorder(Theme.blue, lineWidth: 2).padding(-3)
                  }
                }
                .opacity(t.token.tone == .faded ? 0.6 : 1)
              Rectangle().fill(Color(hex: t.token.color)).frame(width: 2, height: 6)
            }
            .frame(minWidth: 30, minHeight: 34)
            .contentShape(.rect)
          }
          .buttonStyle(PressScale())
          .position(x: t.centre, y: railY - 20)
          .accessibilityLabel("\(t.token.lineName)\(t.token.beyond ? ", coming from off the line" : "")")
          .accessibilityAddTraits(t.token.tripId == selected ? .isSelected : [])
        }
      }
    }
    .frame(height: 66)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(
      "Where your options are on the line, \(strip.stops.filter { $0.role == .origin || $0.role == .dest }.map(\.name).joined(separator: " to "))")
  }

  @ViewBuilder private func pip(_ s: StripStop) -> some View {
    switch s.role {
    case .origin, .dest:
      Circle().fill(Theme.surface).overlay(Circle().strokeBorder(Theme.blue, lineWidth: 4)).frame(width: 18, height: 18)
    case .inside:
      Circle().fill(Theme.surface).overlay(Circle().strokeBorder(Theme.blue, lineWidth: 3)).frame(width: 13, height: 13)
    case .outside:
      Circle().fill(Theme.surface).overlay(Circle().strokeBorder(Theme.muted.opacity(0.6), lineWidth: 2.5)).frame(width: 12, height: 12)
    }
  }

  private struct PlacedLabel {
    var stop: StripStop
    var centre: CGFloat
    var key: Bool
  }

  /// Station names that would touch a neighbour are hidden, keeping the trip's own ends.
  private func labels(width: CGFloat, x: (Double) -> CGFloat) -> [PlacedLabel] {
    var out: [(PlacedLabel, CGFloat, CGFloat)] = []
    for s in strip.stops where s.labelled {
      let key = s.role == .origin || s.role == .dest
      let w = textWidth(s.short, size: labelSize, weight: key ? .bold : .semibold)
      let c = min(max(x(s.x), w / 2), width - w / 2)
      let item = (PlacedLabel(stop: s, centre: c, key: key), c - w / 2, c + w / 2)
      if let prev = out.last, item.1 < prev.2 + 5 {
        if key && !prev.0.key { out[out.count - 1] = item }
        continue
      }
      out.append(item)
    }
    return out.map(\.0)
  }

  private struct PlacedToken {
    var token: StripModel.Token
    var centre: CGFloat
  }

  /// Tokens are measured and nudged apart edge to edge, so a wide bus token is never covered.
  private func tokenLayout(width: CGFloat, x: (Double) -> CGFloat) -> [PlacedToken] {
    let widths = strip.tokens.map { Double(max(21, textWidth($0.badge, size: 12, weight: .heavy, rounded: true) + 11)) }
    let xs = spread(strip.tokens.map { Double(x($0.x)) }, gap: 6, lo: 0, hi: Double(width), widths: widths)
    return zip(strip.tokens, xs).map { PlacedToken(token: $0, centre: CGFloat($1)) }
  }
}
