import SwiftUI
import WidgetKit

@main
struct TinyTransitWidgetsBundle: WidgetBundle {
  var body: some Widget {
    TripLiveActivity()
    #if DEBUG
    DeparturesWidget()
    #endif
  }
}
