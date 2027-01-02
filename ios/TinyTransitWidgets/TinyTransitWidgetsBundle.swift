import SwiftUI
import WidgetKit

@main
struct TinyTransitWidgetsBundle: WidgetBundle {
  var body: some Widget {
    TripLiveActivity()
    DeparturesWidget()
  }
}
