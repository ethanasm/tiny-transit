// Sends the Worker's log lines to Axiom, in the shape Showbook and Vacation Price Tracker use, so one
// dashboard and one set of alerts cover all of them. Lines still go to the console, which Cloudflare
// keeps for seven days. Without AXIOM_TOKEN (local dev, tests) the console is the only place.

export interface AxiomEnv {
  /** Can only write logs. A Worker secret, set with `wrangler secret put`. */
  AXIOM_TOKEN?: string;
  AXIOM_DATASET?: string;
}

export type Log = (line: string) => void;

interface LogDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Keeps the Worker alive until the line is sent, without holding up the answer. */
  waitUntil: (sent: Promise<unknown>) => void;
}

const SEND_TIMEOUT_MS = 5_000;
/** One feed failing now and then is normal, and the last good data is still shown. */
const WARNINGS = new Set(["feed_error"]);

type Level = "info" | "warn" | "error";

function levelOf(event: string): Level {
  if (WARNINGS.has(event)) return "warn";
  return /_(error|failed|misconfigured)$/.test(event) ? "error" : "info";
}

/** Common fields are columns. The rest go in one map field, because Axiom limits a dataset's columns. */
export function axiomRow(line: string, now: Date): Record<string, unknown> {
  const { event, status, duration_ms, error, ...fields } = JSON.parse(line) as Record<string, unknown> & { event: string };
  return {
    _time: now.toISOString(),
    service: "tiny-transit",
    env: "production",
    level: levelOf(event),
    event,
    msg: event,
    ...(status === undefined ? {} : { status }),
    ...(duration_ms === undefined ? {} : { duration_ms }),
    ...(error === undefined ? {} : { err: { message: error } }),
    ...(Object.keys(fields).length ? { fields } : {}),
  };
}

/** Takes one line of JSON with an `event`. It never throws, so logging can't break an answer. */
export function createLog(env: AxiomEnv, deps: LogDeps): Log {
  const { AXIOM_TOKEN: token, AXIOM_DATASET: dataset } = env;
  return (line) => {
    try {
      const row = axiomRow(line, new Date());
      // One line per request would bury the rest in Cloudflare, which counts requests itself.
      if (row.event !== "http.request") (row.level === "error" ? console.error : console.log)(line);
      if (!token || !dataset) return;
      deps.waitUntil(send(deps.fetch, token, dataset, row));
    } catch (err) {
      console.error(JSON.stringify({ event: "log_failed", error: err instanceof Error ? err.name : "unknown" }));
    }
  };
}

async function send(fetch: LogDeps["fetch"], token: string, dataset: string, row: unknown): Promise<void> {
  try {
    const res = await fetch(`https://api.axiom.co/v1/datasets/${encodeURIComponent(dataset)}/ingest`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify([row]),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    await res.body?.cancel();
    if (!res.ok) console.error(JSON.stringify({ event: "axiom_send_failed", status: res.status }));
  } catch (err) {
    console.error(JSON.stringify({ event: "axiom_send_failed", error: err instanceof Error ? err.name : "unknown" }));
  }
}
