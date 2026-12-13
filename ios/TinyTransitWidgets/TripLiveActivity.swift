import ActivityKit
import SwiftUI
import WidgetKit

struct TripLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TripActivityAttributes.self) { context in
      Text(context.attributes.headsign)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.center) { Text(context.attributes.headsign) }
      } compactLeading: {
        Text(context.attributes.badge)
      } compactTrailing: {
        Text("")
      } minimal: {
        Text(context.attributes.badge)
      }
    }
  }
}
