import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Poll } from "./poll";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A server whose answers come when the test says so. */
function server() {
  const asked: { resolve: (text: string) => void; reject: (error: Error) => void }[] = [], got: (string | undefined)[] = [];
  const poll = new Poll(() => new Promise<string>((resolve, reject) => void asked.push({ resolve, reject })), 1000, (answer) => got.push(answer));
  const answer = async (i: number, text?: string) => {
    if (text === undefined) asked[i]!.reject(new Error("no answer"));
    else asked[i]!.resolve(text);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { asked, got, poll, answer };
}

it("asks again some time after each answer, and after none", async () => {
  const { asked, got, poll, answer } = server();
  poll.start();
  await vi.advanceTimersByTimeAsync(5000);
  expect(asked).toHaveLength(1);
  await answer(0, "a");
  await vi.advanceTimersByTimeAsync(999);
  expect(asked).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  await answer(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(asked).toHaveLength(3);
  expect(got).toEqual(["a", undefined]);
});

it("keeps only the latest request's answer, and has one round of asking", async () => {
  const { asked, got, poll, answer } = server();
  poll.start();
  poll.stop();
  poll.start();
  await answer(1, "new");
  await answer(0, "old");
  expect(got).toEqual(["new"]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(asked).toHaveLength(3);
});

it("stops, and takes the answer that was on its way", async () => {
  const { asked, got, poll, answer } = server();
  poll.start();
  poll.stop();
  await answer(0, "late");
  await vi.advanceTimersByTimeAsync(5000);
  expect(got).toEqual(["late"]);
  expect(asked).toHaveLength(1);
});

it("takes nothing more once it has ended", async () => {
  const { got, poll, answer } = server();
  poll.start();
  poll.end();
  await answer(0, "late");
  expect(got).toEqual([]);
});

it("goes on after an answer that can't be used", async () => {
  let asked = 0;
  const poll = new Poll(async () => ++asked, 1000, (n) => {
    if (n === 1) throw new Error("unusable");
  });
  const failed = new Promise((done) => process.once("unhandledRejection", done));
  poll.start();
  await vi.advanceTimersByTimeAsync(1000);
  expect(asked).toBe(2);
  expect(await failed).toMatchObject({ message: "unusable" });
  poll.stop();
});

it("doesn't ask anew while it is still needed, and can wait before the first", async () => {
  const { asked, poll } = server();
  poll.start(500);
  poll.keep(true);
  expect(asked).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(500);
  poll.keep(true);
  expect(asked).toHaveLength(1);
  poll.keep(false);
  poll.keep(true);
  expect(asked).toHaveLength(2);
});
