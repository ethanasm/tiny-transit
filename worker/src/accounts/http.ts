// Cookies and answers shared by the account and payment routes.
import { SESSION_SECONDS } from "./store";

export const SESSION = "__Host-tt-session";
export const PENDING = "__Host-tt-sign-in";
/** Opens the live data for an hour; see billing/pass.ts. */
export const PASS = "__Host-tt-pass";
/** How long someone has to finish on Google's or Apple's page. */
export const PENDING_SECONDS = 600;

export function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/** What the iPhone app sends where a browser sends a cookie: its session, or a pass for the live data. */
export const bearer = (request: Request): string | null => /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;

export const sessionCookie = (token: string, seconds = SESSION_SECONDS) => `${SESSION}=${token}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
// Apple answers with a form post from its own site, and browsers leave Lax cookies out of those.
export const pendingCookie = (value: string, seconds = PENDING_SECONDS) => `${PENDING}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=None`;

export const json = (body: unknown, status = 200, cookies: string[] = []) => {
  const headers = new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(JSON.stringify(body), { status, headers });
};

export const redirect = (to: string, cookies: string[] = []) => {
  const headers = new Headers({ location: to, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  // 303, so the browser follows Apple's POST with a GET.
  return new Response(null, { status: 303, headers });
};

export const passCookie = (pass: string, seconds: number) => `${PASS}=${pass}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;

/** What to log about a failure. Only our own words: a parser's message can quote what it was given. */
export const reason = (err: unknown) => (!(err instanceof Error) ? "unknown" : err.name === "Error" ? err.message.slice(0, 200) : err.name);

const ROUTES = /^\/api\/(account|pass|snapshot|sf-vehicles|auth\/(google|apple|sign-out|app\/(google|apple)|callback\/(google|apple))|billing\/(checkout|portal|refresh|return|withdraw|webhooks\/(stripe|revenuecat)))$/;
/** The path to log, unless it is one that somebody typed. */
export const routeName = (path: string) => (ROUTES.test(path) ? path : "unmatched");

/** The body, or null when it is longer than any real one. */
export async function readText(request: Request, max: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > max) return null;
  const text = await request.text();
  return text.length > max ? null : text;
}
