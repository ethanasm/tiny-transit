import { expect, it } from "vitest";
import type { BusRoute, Place } from "@tms/shared/city-planner";
import { type Answer, type Message, tripSearch } from "./trip-search";

class FakeWorker {
  got: Message[] = [];
  ended = false;
  onmessage?: (event: { data: Answer }) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  postMessage(message: Message) {
    // As a browser does with what it can't copy.
    this.got.push(structuredClone(message));
  }
  terminate() { this.ended = true; }
  get questions() { return this.got.flatMap(m => "id" in m ? [m] : []); }
  /** Answers a question with the name of where it goes, as if that were its trips. */
  answer(question = this.questions.at(-1)!) { this.onmessage!({ data: { id: question.id, value: [name(question)] as never } }); }
}
const name = (question: Message) => "args" in question ? (question.args[1] as Place).name : "";

function setUp() {
  const workers: FakeWorker[] = [];
  const search = tripSearch(() => {
    workers.push(new FakeWorker());
    return workers.at(-1) as unknown as Worker;
  });
  const to = (name: string, lane = "trip") => search.ask(lane, "journeys", { name: "Here", detail: "", x: 0, y: 0 }, { name, detail: "", x: 9, y: 9 }, [], 0);
  return { workers, search, to };
}

it("answers only the last of several quick questions, and never asks those in between", async () => {
  const { workers, to } = setUp();
  const asked = ["Castro", "Powell", "Church", "Glen Park"].map(name => to(name));
  // The first three are given up at once, while the thread still works on the first.
  expect(await Promise.all(asked.slice(0, 3))).toEqual([undefined, undefined, undefined]);
  const worker = workers[0]!;
  expect(worker.questions.map(name)).toEqual(["Castro"]);
  worker.answer();
  expect(worker.questions.map(name)).toEqual(["Castro", "Glen Park"]);
  worker.answer();
  expect(await asked[3]).toEqual(["Glen Park"]);
});

it("keeps questions of other lanes, one at a time", async () => {
  const { workers, to } = setUp();
  const asked = [to("Castro"), to("Work", "commute 1"), to("Home", "commute 2")];
  for (const _ of asked) workers[0]!.answer();
  expect(await Promise.all(asked)).toEqual([["Castro"], ["Work"], ["Home"]]);
});

it("takes no answer but the one to the question it is on", async () => {
  const { workers, to } = setUp();
  const first = to("Castro"), second = to("Powell"), worker = workers[0]!, [old] = worker.questions;
  worker.answer(old);
  worker.answer(old);
  worker.answer();
  expect([await first, await second]).toEqual([undefined, ["Powell"]]);
});

it("passes on what went wrong with one question, and goes on", async () => {
  const { workers, to } = setUp();
  const first = to("Castro"), second = to("Home", "commute"), worker = workers[0]!;
  worker.onmessage!({ data: { id: worker.questions[0]!.id, error: "No way" } });
  await expect(first).rejects.toThrow("No way");
  worker.answer();
  expect(await second).toEqual(["Home"]);
  expect(workers).toHaveLength(1);
});

it("hands new buses and cancelled trips to a thread that has started, which buses do", () => {
  const { workers, search } = setUp();
  const routes = [{ line: "49" }] as BusRoute[], more = [{ line: "7" }] as BusRoute[], cancelled = { expires: 1, trips: [] };
  search.setCancelled(cancelled);
  expect(workers).toHaveLength(0);
  search.setBuses(routes);
  search.setBuses(more);
  search.setCancelled(null);
  expect(workers).toHaveLength(1);
  expect(workers[0]!.got).toEqual([{ kind: "buses", routes }, { kind: "cancelled", buses: cancelled }, { kind: "buses", routes: more }, { kind: "cancelled", buses: null }]);
});

it("rejects only the question that can't be sent", async () => {
  const { workers, search, to } = setUp();
  const first = to("Castro"), bad = search.ask("other", "journeys", { name: "", detail: "", x: 0, y: 0, no: () => {} } as Place, { name: "", detail: "", x: 9, y: 9 }, [], 0);
  const last = to("Home", "commute"), worker = workers[0]!;
  worker.answer();
  await expect(bad).rejects.toThrow("could not be cloned");
  worker.answer();
  expect(await Promise.all([first, last])).toEqual([["Castro"], ["Home"]]);
  expect(workers).toHaveLength(1);
});

for (const broke of ["onerror", "onmessageerror"] as const) it(`starts again after its thread broke (${broke}), with the same buses and cancelled trips`, async () => {
  const { workers, search, to } = setUp();
  const routes = [{ line: "49" }] as BusRoute[], cancelled = { expires: 1, trips: [] };
  search.setBuses(routes);
  search.setCancelled(cancelled);
  const asked = [to("Castro"), to("Home", "commute")];
  workers[0]![broke]!();
  for (const question of asked) await expect(question).rejects.toThrow("stopped");
  expect(workers[0]!.ended).toBe(true);
  const again = to("Castro");
  expect(workers[1]!.got.slice(0, 2)).toEqual([{ kind: "buses", routes }, { kind: "cancelled", buses: cancelled }]);
  // The old thread has nothing more to say.
  workers[0]!.onerror!();
  workers[1]!.answer();
  expect(await again).toEqual(["Castro"]);
});

it("rejects where there can be no such thread", async () => {
  const search = tripSearch(() => { throw new Error("Not allowed"); });
  search.setBuses([]);
  await expect(search.ask("trip", "journeys", { name: "", detail: "", x: 0, y: 0 }, { name: "", detail: "", x: 9, y: 9 }, [], 0)).rejects.toThrow("Not allowed");
});

it("gives up what was asked when it is stopped", async () => {
  const { workers, search, to } = setUp();
  const asked = [to("Castro"), to("Home", "commute")];
  search.stop();
  expect(await Promise.all(asked)).toEqual([undefined, undefined]);
  expect(workers[0]!.ended).toBe(true);
  const again = to("Powell");
  workers[1]!.answer();
  expect(await again).toEqual(["Powell"]);
});
