// Records a few minutes of the live All SF feed for the demo people see before they subscribe.
//   npm run record:demo -- [minutes] [https://address]
// It asks the public site, as an open map does, so it needs no 511 token. Best on a weekday
// between 8 and 10 in the morning, when the most lines run.
import { mkdirSync, writeFileSync } from "node:fs";
import { type DemoFrame, type DemoRecording, type FeedVehicle, changes } from "../web/src/data/demo";

const EVERY = 15;
const minutes = Number(process.argv[2] ?? 6);
const site = process.argv[3] ?? "https://tiny-transit.ethanasm.me";
const out = new URL("../web/public/demo/sf.json", import.meta.url);

interface Feed { vehicles: FeedVehicle[]; upcoming?: unknown[]; stale?: Record<string, boolean> }

const frames: DemoFrame[] = [];
let last: FeedVehicle[] = [];
const started = Date.now();
for (let i = 0; i <= (minutes * 60) / EVERY; i++) {
  await new Promise((r) => setTimeout(r, Math.max(0, started + i * EVERY * 1000 - Date.now())));
  const res = await fetch(`${site}/api/sf-vehicles?buses=1`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`the feed answered ${res.status}`);
  const feed = (await res.json()) as Feed;
  if (Object.values(feed.stale ?? {}).some(Boolean)) throw new Error("a feed is behind; try again later");
  frames.push({ at: i * EVERY, ...changes(last, feed.vehicles), upcoming: feed.upcoming ?? [] });
  last = feed.vehicles;
  console.log(`${i * EVERY}s: ${feed.vehicles.length} vehicles, ${frames.at(-1)!.changed.length} changed`);
}
const recording: DemoRecording = { recordedAt: Math.round(started / 1000), seconds: minutes * 60, frames };
mkdirSync(new URL(".", out), { recursive: true });
// A tenth of a map pixel is finer than anyone can see, and a third of the size.
writeFileSync(out, JSON.stringify(recording, (_, v: unknown) => (typeof v === "number" ? Math.round(v * 10) / 10 : v)));
console.log(`wrote ${out.pathname}`);
