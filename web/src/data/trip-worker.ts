// The planner on a thread of its own, for trip-search.ts. A search by bus and train can take longer than a frame,
// and here it can't hold up the map.
import { commuteNow, journeys, prepare, type RailTimetable, setBuses, setCancelled, setRailTimetable, setTimetable, timedJourneys, type Timetable } from "@tms/shared/city-planner";
import timetable from "../../../shared/data/city-timetable.json";
import railTimetable from "../../../shared/data/rail-timetable.json";
import type { Answer, Message } from "./trip-search";

/** Milliseconds to get ready for before looking for a question. */
const SPELL = 10;

const scope = globalThis as unknown as { onmessage: (event: MessageEvent<Message>) => void; postMessage: (answer: Answer) => void };
let steps: Iterator<unknown> = prepare();
let due = false;

/** Works ahead while nothing is asked. What is ready stays ready, so starting over skips it. */
function getReady() {
  if (due) return;
  due = true;
  setTimeout(() => {
    due = false;
    const until = performance.now() + SPELL;
    do if (steps.next().done) return;
    while (performance.now() < until);
    getReady();
  });
}

scope.onmessage = ({ data }) => {
  if (data.kind === "buses") {
    setBuses(data.routes);
    steps = prepare(true);
    getReady();
  } else if (data.kind === "cancelled") {
    setCancelled(data.buses);
  } else {
    const { id } = data;
    try {
      scope.postMessage({ id, value: data.kind === "journeys" ? journeys(...data.args) : data.kind === "timed" ? timedJourneys(...data.args) : commuteNow(...data.args) });
    } catch (error) {
      scope.postMessage({ id, error: String(error) });
    }
  }
};

setTimetable(timetable as unknown as Timetable);
setRailTimetable(railTimetable as unknown as RailTimetable);
getReady();
