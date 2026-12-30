// The live data's gate, as the page sees it. While the paid app is switched off the server never
// answers 402, and none of this does anything.
const listeners = new Set<() => void>();
const passed = new Set<() => void>();
let closed = false;
let renewing: Promise<boolean> | undefined;

/** Thrown in place of live data for someone without a subscription. */
export class ClosedError extends Error {}

export const isClosed = () => closed;

/** Runs when the server turns this browser away, or at once if it already has. */
export function whenClosed(run: () => void): void {
  if (closed) run();
  else listeners.add(run);
}

/** Runs the first time the server gives this browser a pass, which it does only for someone with access. */
export function whenPassed(run: () => void): void {
  passed.add(run);
}

/**
 * Whether someone who was turned away would now see live data, having paid in another tab or on
 * iPhone. It tries the data itself, so a browser that drops our cookie ("no cookie") isn't sent
 * round in circles. Throws when the server is in trouble, which says nothing about the person.
 */
export async function wouldOpen(): Promise<"yes" | "no" | "no cookie"> {
  if (!(await renew())) return "no";
  const res = await fetch("/api/snapshot", { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  if (res.status === 402) return "no cookie";
  if (!res.ok) throw new Error(`snapshot: HTTP ${res.status}`);
  return "yes";
}

function close(): never {
  if (!closed) {
    closed = true;
    for (const run of listeners) run();
    listeners.clear();
  }
  throw new ClosedError();
}

/** Asks for a new pass, once however many requests need it. False means there is no subscription. */
function renew(): Promise<boolean> {
  renewing ??= fetch("/api/pass", { method: "POST", signal: AbortSignal.timeout(20_000) })
    .then((res) => {
      if (res.ok) {
        for (const run of passed) run();
        passed.clear();
        return true;
      }
      if (res.status === 401 || res.status === 402) return false;
      // The server is in trouble, which says nothing about the person.
      throw new Error(`pass: HTTP ${res.status}`);
    })
    .finally(() => {
      renewing = undefined;
    });
  return renewing;
}

/** `fetch` for live data. A pass lasts an hour, so a 402 is first met by asking for another. */
export async function liveFetch(url: string, init?: RequestInit): Promise<Response> {
  if (closed) throw new ClosedError();
  const res = await fetch(url, init);
  if (res.status !== 402) return res;
  if (!(await renew())) close();
  const again = await fetch(url, init);
  // Given a pass and still turned away: this browser doesn't keep our cookie.
  if (again.status === 402) close();
  return again;
}
