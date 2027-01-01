import Foundation
import JavaScriptCore
import Testing

/// Saved commutes, which no screen asks for yet, from the planner that ships in the app.
struct CommutesTests {
  @Test func bundledPlannerSavesACommuteAndSaysWhenToLeave() throws {
    let context = try #require(JSContext())
    context.setObject(String(decoding: try Repo.data("shared/data/city-network.json"), as: UTF8.self), forKeyedSubscript: "cityNetworkJSON" as NSString)
    context.evaluateScript(String(decoding: try Repo.data("shared/data/city-planner.js"), as: UTF8.self))
    let answer = context.evaluateScript("""
      const end = name => CityPlanner.commuteEnd(CityPlanner.search(name)[0]);
      const { commutes } = CityPlanner.putCommute([], { id: "1", name: "Work", from: "here", to: end("Ferry Building"), avoid: [] });
      const [kept] = CityPlanner.readCommutes(JSON.stringify(commutes));
      const train = { id: "first", line: "M", x: 665.21, y: 609.74, angle: 58, time: 1000 };
      const now = CityPlanner.commuteNow(kept, CityPlanner.locate(37.7675, -122.431), [train], 1000);
      [kept.name, now.state, now.trip.legs.find(l => l.kind === "ride").line, now.leaveAt >= 1000 && now.arriveAt > now.leaveAt].join(" ");
      """)?.toString()
    #expect(context.exception == nil)
    #expect(answer == "Work trip M true")
  }
}
