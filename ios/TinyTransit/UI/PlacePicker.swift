import SwiftUI

/// A full-height list of places. Choosing the origin moves on to the destination.
struct PlacePicker: View {
  enum Step: String, Identifiable {
    case from, to
    var id: String { rawValue }
  }

  let model: AppModel
  @State var step: Step
  @Environment(\.dismiss) private var dismiss

  init(model: AppModel, step: Step) {
    self.model = model
    _step = State(initialValue: step == .to && model.origin == nil ? .from : step)
  }

  var body: some View {
    NavigationStack {
      List {
        if step == .to, let from = model.origin {
          Text("From \(from.name)").font(.footnote).foregroundStyle(Theme.muted)
        }
        ForEach(model.places.filter { step == .from || $0.id != model.origin?.id }) { place in
          Button {
            choose(place)
          } label: {
            HStack {
              Text(place.name).fontWeight(place.station ? .semibold : .regular)
              Spacer()
              if current?.id == place.id { Image(systemName: "checkmark").foregroundStyle(Theme.blue) }
            }
            .contentShape(Rectangle())
          }
          .foregroundStyle(current?.id == place.id ? Theme.blue : Theme.text)
          .accessibilityIdentifier("place-\(place.id)")
        }
      }
      .listStyle(.plain)
      .navigationTitle(step == .from ? "Where are you starting?" : "Where to?")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
      }
    }
  }

  private var current: Place? { step == .from ? model.origin : model.dest }

  private func choose(_ place: Place) {
    if step == .from {
      model.origin = place
      if model.dest?.id == place.id { model.dest = nil }
      if model.dest == nil {
        step = .to
        return
      }
    } else {
      model.dest = place
    }
    dismiss()
  }
}
