// Trips by bus and train, and saved commutes, worked out away from the page's own thread so that the map keeps
// moving. The iPhone app has its planner on an actor, for the same reason.
import type { BusRoute, CancelledBuses, commuteNow, journeys, timedJourneys } from "@tms/shared/city-planner";

type Questions = { journeys: typeof journeys; commuteNow: typeof commuteNow; timed: typeof timedJourneys };
type Value = ReturnType<Questions[keyof Questions]>;
type Question = { id: number } & ({ kind: "journeys"; args: Parameters<typeof journeys> } | { kind: "commuteNow"; args: Parameters<typeof commuteNow> } | { kind: "timed"; args: Parameters<typeof timedJourneys> });
export type Message = Question | { kind: "buses"; routes: readonly BusRoute[] } | { kind: "cancelled"; buses: CancelledBuses | null | undefined };
export type Answer = { id: number; value: Value } | { id: number; error: string };

type Asked = { lane: string; question: Question; resolve: (value: Value | undefined) => void; reject: (error: Error) => void };

const start = () => new Worker(new URL("./trip-worker.ts", import.meta.url), { type: "module" });

/** One for the page. It starts its thread, which loads the streets and the timetable, when first given something. */
export function tripSearch(spawn: () => Worker = start) {
  let worker: Worker | undefined;
  let routes: readonly BusRoute[] | undefined, cancelled: CancelledBuses | null | undefined;
  let count = 0;
  /** What the thread is on. A search can't be broken off, so the rest wait here, where they can still be dropped. */
  let running: Asked | undefined;
  let waiting: Asked[] = [];

  function open(): Worker {
    if (worker) return worker;
    const opened = worker = spawn();
    opened.onmessage = ({ data }: MessageEvent<Answer>) => {
      if (worker !== opened || data.id !== running?.question.id) return;
      const { resolve, reject } = running;
      running = undefined;
      if ("error" in data) reject(new Error(data.error));
      else resolve(data.value);
      next();
    };
    // It couldn't be loaded, or broke. The next question starts another.
    opened.onerror = opened.onmessageerror = () => {
      if (worker === opened) close(new Error("The trip search stopped"));
    };
    if (routes) opened.postMessage({ kind: "buses", routes } satisfies Message);
    if (cancelled) opened.postMessage({ kind: "cancelled", buses: cancelled } satisfies Message);
    return opened;
  }

  function next() {
    if (running) return;
    const asked = waiting.shift();
    if (!asked) return;
    let thread: Worker;
    try {
      thread = open();
    } catch (error) {
      asked.reject(error as Error);
      return close(error as Error);
    }
    try {
      thread.postMessage(asked.question);
      running = asked;
    } catch (error) {
      // Something in it can't be sent, which says nothing about the others.
      asked.reject(error as Error);
      next();
    }
  }

  function close(error?: Error) {
    const left = running ? [running, ...waiting] : waiting;
    worker?.terminate();
    worker = running = undefined;
    waiting = [];
    for (const { resolve, reject } of left) error ? reject(error) : resolve(undefined);
  }

  return {
    setBuses(given: readonly BusRoute[]) {
      routes = given;
      if (worker) return worker.postMessage({ kind: "buses", routes } satisfies Message);
      try {
        open();
      } catch (error) {
        // The first question tries again, and says so.
        close(error as Error);
      }
    },
    /** As with each answer of the feed, null when it names none. */
    setCancelled(buses: CancelledBuses | null | undefined) {
      cancelled = buses;
      worker?.postMessage({ kind: "cancelled", buses } satisfies Message);
    },
    /**
     * Asks the planner. A later question in the same lane takes the place of this one, which then gives undefined at
     * once: an old answer never follows a newer question. Rejects when the search can't be loaded or fails.
     */
    ask<K extends keyof Questions>(lane: string, kind: K, ...args: Parameters<Questions[K]>): Promise<ReturnType<Questions[K]> | undefined> {
      for (const old of waiting) if (old.lane === lane) old.resolve(undefined);
      waiting = waiting.filter(old => old.lane !== lane);
      // Its answer still has to come before the thread is free.
      if (running?.lane === lane) running.resolve(undefined);
      return new Promise((resolve, reject) => {
        const question = { id: ++count, kind, args } as unknown as Question;
        waiting.push({ lane, question, resolve: resolve as Asked["resolve"], reject });
        next();
      });
    },
    /** Ends the thread and frees its memory. What was asked gives undefined. */
    stop: () => close(),
  };
}
