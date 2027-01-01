// Sends the Worker's log lines to Axiom, in the shape Showbook and Vacation Price Tracker use. All the
// apps share one dataset, apps-prod, and its `app` column says whose line it is. Lines still go to the
// console, except those in QUIET, and Cloudflare keeps them for seven days. Without AXIOM_TOKEN (local
// dev, tests) the console is the only place.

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
/** An agency's outage, which nobody here can fix. The BART estimate errors are ours: that feed was read. */
const WARNINGS = new Set(["feed_error"]);
/**
 * Each needs a person. Someone paid twice, paid for something we don't know, paid from where we don't
 * sell, got a part of a payment back, or has to be told something that no email could tell them. Or nobody can buy, for want of a country.
 */
const ERRORS = new Set(["duplicate_subscription", "unknown_product", "sold_outside", "refund_left_alone", "withdrawal_not_emailed", "notice_not_emailed", "reminders_off", "no_visitor_country"]);

type Level = "info" | "warn" | "error";

function levelOf({ event, feed, status, error }: Record<string, unknown> & { event: string }): Level {
  // Our 511 token is missing or refused. BART needs none, and answers 403 now and then.
  if (event === "feed_error" && feed !== "bart" && feed !== "bartAlerts" && (status === 401 || status === 403 || error === "API_511_TOKEN is not set")) return "error";
  if (WARNINGS.has(event)) return "warn";
  return ERRORS.has(event) || /_(error|failed|misconfigured)$/.test(event) ? "error" : "info";
}

/** Common fields are columns. The rest go in one map field, because Axiom limits a dataset's columns. */
export function axiomRow(line: string, now: Date): Record<string, unknown> {
  const entry = JSON.parse(line) as Record<string, unknown> & { event: string };
  const { event, status, duration_ms, error, ...fields } = entry;
  return {
    _time: now.toISOString(),
    app: "tiny-transit",
    service: "tiny-transit",
    env: "production",
    level: levelOf(entry),
    event,
    msg: event,
    ...(status === undefined ? {} : { status }),
    ...(duration_ms === undefined ? {} : { duration_ms }),
    ...(error === undefined ? {} : { err: { message: error } }),
    ...(Object.keys(fields).length ? { fields } : {}),
  };
}

/**
 * What only Axiom gets. One line per request would bury the rest in Cloudflare, which counts requests itself,
 * and Cloudflare keeps the request next to a line, which could say whose sign-in it was.
 */
const QUIET = new Set<unknown>(["http.request", "auth.signin"]);

/** Takes one line of JSON with an `event`. It never throws, so logging can't break an answer. */
export function createLog(env: AxiomEnv, deps: LogDeps): Log {
  const { AXIOM_TOKEN: token, AXIOM_DATASET: dataset } = env;
  return (line) => {
    try {
      const row = axiomRow(line, new Date());
      if (!QUIET.has(row.event)) (row.level === "error" ? console.error : console.log)(line);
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
