// Sign-in and account routes. While accounts are switched off this answers null for every request,
// so /api/auth/* and /api/account are plain 404s, the same as before they existed.
import { accountsConfig, type AccountsConfig, type AccountsEnv } from "./config";
import { randomToken, seal, sha256, unseal } from "./crypto";
import { appleIdentity, appleSignInUrl, CodeRejectedError, googleIdentity, googleSignInUrl, type Identity, type Provider, revokeAppleToken } from "./providers";
import { AccountsConflictError, AccountStore, SESSION_SECONDS } from "./store";

const SESSION = "__Host-tt-session";
const PENDING = "__Host-tt-sign-in";
/** How long someone has to finish on Google's or Apple's page. */
const PENDING_SECONDS = 600;
const MAX_FORM_BYTES = 16_384;

export interface AccountDeps {
  fetch: typeof fetch;
  now: () => number;
  /** Whether an account has something to lose when two are joined, such as a subscription. */
  inUse: (userId: string) => Promise<boolean>;
}

const defaults: AccountDeps = {
  fetch: (url, init) => fetch(url, init),
  now: () => Math.floor(Date.now() / 1000),
  inUse: async () => false,
};

/** What the browser carries from the start of a sign-in to its end. */
interface Pending {
  provider: Provider;
  state: string;
  nonce: string;
  verifier: string;
  /** The page's query when it started. */
  query: string;
  /** Add this sign-in to the account in use, instead of opening one with it. */
  connect: boolean;
  /**
   * The hash of the session this started from, if any, encrypted. It travels here because Apple's
   * form post comes back without the Lax session cookie.
   */
  session: string | null;
  expiresAt: number;
}

function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

const sessionCookie = (token: string, seconds = SESSION_SECONDS) => `${SESSION}=${token}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
// Apple answers with a form post from its own site, and browsers leave Lax cookies out of those.
const pendingCookie = (value: string, seconds = PENDING_SECONDS) => `${PENDING}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=None`;

const json = (body: unknown, status = 200, cookies: string[] = []) => {
  const headers = new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(JSON.stringify(body), { status, headers });
};

const redirect = (to: string, cookies: string[] = []) => {
  const headers = new Headers({ location: to, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  // 303, so the browser follows Apple's POST with a GET.
  return new Response(null, { status: 303, headers });
};

/** Longer than any trip link, and short enough that the cookie carrying it is never dropped. */
const MAX_RETURN = 600;

/** The page's query, to come back to. The page lives only at /, so nothing else of the address is kept. */
function returnQuery(asked: string | null, origin: string): string {
  try {
    const url = new URL(asked || "/", origin);
    if (url.origin === origin && url.pathname === "/" && url.search.length <= MAX_RETURN) return url.search;
  } catch {
    // Not a URL: go to the plain page.
  }
  return "";
}

function home(query: string, result: string): string {
  const params = new URLSearchParams(query);
  params.set("signin", result);
  return `/?${params}`;
}

const readPending = (request: Request): Pending | null => {
  try {
    return JSON.parse(decodeURIComponent(cookie(request, PENDING) ?? "")) as Pending;
  } catch {
    return null;
  }
};

/** The body as form fields, or null when it is longer than any real one. */
async function readForm(request: Request): Promise<URLSearchParams | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_FORM_BYTES) return null;
  const text = await request.text();
  return text.length > MAX_FORM_BYTES ? null : new URLSearchParams(text);
}

export async function handleAccounts(request: Request, env: AccountsEnv, overrides: Partial<AccountDeps> = {}): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== "/api/account" && !path.startsWith("/api/auth/")) return null;
  let config: AccountsConfig | null;
  try {
    config = accountsConfig(env);
  } catch (err) {
    console.error(JSON.stringify({ event: "accounts_misconfigured", error: err instanceof Error ? err.message : "unknown" }));
    return json({ error: "accounts unavailable" }, 503);
  }
  if (!config) return null;
  const deps = { ...defaults, ...overrides };
  try {
    return await route(request, url, config, deps);
  } catch (err) {
    console.error(JSON.stringify({ event: "accounts_failed", path, error: err instanceof Error ? err.name : "unknown" }));
    return json({ error: "accounts unavailable" }, 503);
  }
}

async function route(request: Request, url: URL, config: AccountsConfig, deps: AccountDeps): Promise<Response> {
  const store = new AccountStore(config.db);
  const now = deps.now();
  const { method } = request;
  const path = url.pathname;

  const start = /^\/api\/auth\/(google|apple)$/.exec(path);
  if (start && method === "GET") return startSignIn(start[1] as Provider, request, url, config, store, now);

  if (path === "/api/auth/callback/google" && method === "GET") return callback("google", url.searchParams, request, url.origin, config, store, deps, now);
  if (path === "/api/auth/callback/apple" && method === "POST") {
    const form = await readForm(request);
    if (!form) return json({ error: "too large" }, 413);
    return callback("apple", form, request, url.origin, config, store, deps, now);
  }

  const token = cookie(request, SESSION);
  const session = token ? await store.session(token, now) : null;
  const providers = [...(config.google ? ["google"] : []), ...(config.apple ? ["apple"] : [])];

  if (path === "/api/account" && method === "GET") {
    const account = session && await store.account(session.userId);
    if (!account) return json({ signedIn: false, providers }, 200, token ? [sessionCookie("", 0)] : []);
    return json({ signedIn: true, providers, identities: account.identities }, 200, session.extended ? [sessionCookie(token!)] : []);
  }

  const changes = (path === "/api/auth/sign-out" && method === "POST") || (path === "/api/account" && method === "DELETE");
  if (!changes) return json({ error: "not found" }, 404);
  // The session cookie is Lax, but other sites under the same domain count as the same site.
  if (request.headers.get("origin") !== url.origin) return json({ error: "wrong origin" }, 403);

  if (path === "/api/auth/sign-out") {
    if (token) await store.endSession(await sha256(token));
    return json({ signedIn: false }, 200, [sessionCookie("", 0), pendingCookie("", 0)]);
  }
  if (!session) return json({ error: "signed out" }, 401);
  await deleteAccount(session.userId, config, store, deps, now);
  return json({ deleted: true }, 200, [sessionCookie("", 0), pendingCookie("", 0)]);
}

const callbackUri = (provider: Provider, origin: string) => `${origin}/api/auth/callback/${provider}`;

async function startSignIn(provider: Provider, request: Request, url: URL, config: AccountsConfig, store: AccountStore, now: number): Promise<Response> {
  const query = returnQuery(url.searchParams.get("return"), url.origin);
  const connect = url.searchParams.get("connect") === "1";
  const token = cookie(request, SESSION);
  const hash = token ? await sha256(token) : null;
  if (connect && !(hash && await store.sessionRow(hash, now))) return redirect(home(query, "expired"));
  const pending: Pending = {
    provider,
    state: randomToken(),
    nonce: randomToken(),
    verifier: randomToken(),
    query,
    connect,
    session: hash && await seal(config.secret, hash),
    expiresAt: now + PENDING_SECONDS,
  };
  const redirectUri = callbackUri(provider, url.origin);
  let to: string;
  if (provider === "google" && config.google) {
    to = googleSignInUrl(config.google, { redirectUri, state: pending.state, nonce: pending.nonce, challenge: await sha256(pending.verifier) });
  } else if (provider === "apple" && config.apple) {
    to = appleSignInUrl(config.apple, { redirectUri, state: pending.state, nonce: pending.nonce });
  } else {
    return json({ error: "not found" }, 404);
  }
  return redirect(to, [pendingCookie(encodeURIComponent(JSON.stringify(pending)))]);
}

/** The end of a sign-in is a page load, so whatever goes wrong the person lands back on the page. */
async function callback(
  provider: Provider, answer: URLSearchParams, request: Request, origin: string,
  config: AccountsConfig, store: AccountStore, deps: AccountDeps, now: number,
): Promise<Response> {
  const pending = readPending(request);
  // Not a sign-in this browser started, or one left open for too long. Its cookie stays, so
  // another site can't cancel a sign-in that is still going on.
  if (!pending || pending.provider !== provider || !pending.state || answer.get("state") !== pending.state || !(pending.expiresAt > now)) {
    return redirect(home("", "expired"));
  }
  let result = "failed";
  const cookies = [pendingCookie("", 0)];
  try {
    const done = await finishSignIn(provider, pending, answer, origin, config, store, deps, now);
    result = done.result;
    if (done.token) cookies.push(sessionCookie(done.token));
  } catch (err) {
    console.error(JSON.stringify({ event: "sign_in_failed", provider, error: err instanceof Error ? err.message : "unknown" }));
  }
  return redirect(home(returnQuery(`/${pending.query}`, origin), result), cookies);
}

async function finishSignIn(
  provider: Provider, pending: Pending, answer: URLSearchParams, origin: string,
  config: AccountsConfig, store: AccountStore, deps: AccountDeps, now: number,
): Promise<{ result: string; token?: string }> {
  const code = answer.get("code");
  if (!code) {
    const error = answer.get("error") ?? "";
    // What Google and Apple say when someone presses Cancel.
    if (error === "access_denied" || error === "user_cancelled_authorize") return { result: "cancelled" };
    throw new Error(`refused: ${error.replace(/[^a-z_]/g, "").slice(0, 40)}`);
  }
  const started = pending.session ? await unseal(config.secret, pending.session) : null;

  let who: Identity;
  try {
    const asked = { code, redirectUri: callbackUri(provider, origin), nonce: pending.nonce, now };
    if (provider === "google" && config.google) who = await googleIdentity(config.google, { ...asked, verifier: pending.verifier }, deps.fetch);
    else if (provider === "apple" && config.apple) who = await appleIdentity(config.apple, asked, deps.fetch);
    else throw new Error("provider is not set up");
  } catch (err) {
    if (err instanceof CodeRejectedError) return { result: "expired" };
    throw err;
  }
  const sealed = who.appleToken ? await seal(config.secret, who.appleToken.token) : null;

  if (pending.connect) {
    // Asked again: they may have signed out while Google's or Apple's page was open.
    const session = started ? await store.sessionRow(started, now) : null;
    if (!session) return { result: "expired" };
    try {
      await store.connect(session.user_id, who, sealed, now, deps.inUse);
      return { result: "connected" };
    } catch (err) {
      if (err instanceof AccountsConflictError) return { result: "two-accounts" };
      throw err;
    }
  }
  const { userId, created } = await store.signIn(who, sealed, now);
  const token = await store.startSession(userId, now);
  // This browser's cookie is about to be replaced, so its old session goes too.
  if (started) await store.endSession(started);
  return { result: created ? "new" : "ok", token };
}

/** Apple is told first, while there is still a token to tell it with. Its answer never stops the deletion. */
async function deleteAccount(userId: string, config: AccountsConfig, store: AccountStore, deps: AccountDeps, now: number): Promise<void> {
  const { apple } = config;
  const tokens = await store.appleTokens(userId);
  const results = await Promise.allSettled(tokens.map(async ({ clientId, token }) => {
    if (!apple) throw new Error("Apple sign-in is not set up");
    await revokeAppleToken(apple, clientId, await unseal(config.secret, token), now, deps.fetch);
  }));
  for (const r of results) {
    if (r.status === "rejected") console.error(JSON.stringify({ event: "apple_revoke_failed", error: r.reason instanceof Error ? r.reason.message : "unknown" }));
  }
  await store.remove(userId);
}
