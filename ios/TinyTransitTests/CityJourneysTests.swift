import Foundation
import JavaScriptCore
import Testing

/// Trips with a bus and a change, which no screen asks for yet, from the planner that ships in the app.
struct CityJourneysTests {
  @Test func bundledPlannerFindsATripWithABusAndATrain() throws {
    let context = try #require(JSContext())
    func load(_ name: String, _ path: String) throws {
      context.setObject(String(decoding: try Repo.data(path), as: UTF8.self), forKeyedSubscript: name as NSString)
    }
    try load("cityNetworkJSON", "shared/data/city-network.json")
    try load("busJSON", "web/public/sf/bus.json")
    try load("timetableJSON", "shared/data/city-timetable.json")
    try load("demoJSON", "web/public/demo/sf.json")
    context.evaluateScript(String(decoding: try Repo.data("shared/data/city-planner.js"), as: UTF8.self))
    let lines = context.evaluateScript("""
      CityPlanner.setBuses(JSON.parse(busJSON).routes);
      CityPlanner.setTimetable(JSON.parse(timetableJSON));
      const demo = JSON.parse(demoJSON);
      const vehicles = demo.frames[0].changed.concat(demo.frames[0].upcoming);
      const place = (name, lat, lon) => ({ ...CityPlanner.locate(lat, lon), name });
      CityPlanner.journeys(place("Glen Park", 37.7331, -122.4338), place("Visitacion Valley", 37.7135, -122.4095), vehicles, demo.recordedAt)
        .map(t => t.legs.filter(l => l.kind === "ride").map(l => l.line).join("/")).join(" ");
      """)?.toString()
    #expect(context.exception == nil)
    #expect(lines?.split(separator: " ").contains("Yellow/8BX") == true)
  }
}
