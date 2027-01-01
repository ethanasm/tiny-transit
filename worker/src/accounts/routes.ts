// Sign-in and account routes. While accounts are switched off this answers null for every request,
// so /api/auth/* and /api/account are plain 404s, the same as before they existed.
import type { Log } from "../axiom";
import { accountsConfig, type AccountsConfig, type AccountsEnv } from "./config";
import { randomToken, seal, sha256, unseal } from "./crypto";
import { bearer, cookie, json, passCookie, PENDING, PENDING_SECONDS, pendingCookie, readText, reason, redirect, routeName, SESSION, sessionCookie } from "./http";
import { appleIdentity, appleSignInUrl, CodeRejectedError, googleIdentity, googleSignInUrl, type Identity, type Provider, revokeAppleToken } from "./providers";
import { AccountStore } from "./store";

/** Errors a provider can send back. Anyone can write another in the address, so no other is logged. */
const OAUTH_ERRORS = new Set(["invalid_request", "unauthorized_client", "unsupported_response_type", "invalid_scope", "server_error", "temporarily_unavailable", "interaction_required", "login_required", "consent_required"]);
const MAX_FORM_BYTES = 16_384;

/**
 * Where Google's sign-in ends on iPhone. iOS hands this address to the app that opened the page, and
 * only to one that the site names in web/public/.well-known/apple-app-site-association. With a scheme
 * of its own instead, any app could open the page, look like this one and keep the session.
 */
const APP_PAGE = "/signed-in";
/** Starts the state of a sign-in from the app, so that even one that took too long goes back there. */
const APP_STATE = "app.";
/** The app trades its code in at once. */
const APP_CODE_SECONDS = 60;
/** SHA-256 in base64url: what the app sends first, and proves it knows the source of at the end. */
const CHALLENGE = /^[\w-]{43}$/;

export interface AccountDeps {
  fetch: typeof fetch;
  now: () => number;
  /** Takes no email, name, account id or anything else about a person. */
  log: Log;
  /** What else to say about an account: what it pays for. */
  describe: (userId: string) => Promise<object>;
  /** What payment has to say to any visitor, signed in or not. */
  offer: (request: Request) => object;
  /** Whether this account never has to pay, such as the maintainer's own. */
  isFree: (userId: string) => Promise<boolean>;
  /** Whether it is an account for trying things out, whose sign-ins aren't counted. */
  isTester: (userId: string) => Promise<boolean>;
  /** Ends what an account pays for. Throwing keeps the account, so it can be tried again. */
  beforeDelete: (userId: string) => Promise<void>;
  /** Called once the account is gone. */
  afterDelete: (userId: string) => Promise<void>;
}

const defaults: AccountDeps = {
  fetch: (url, init) => fetch(url, init),
  now: () => Math.floor(Date.now() / 1000),
  log: (line) => console.error(line),
  describe: async () => ({}),
  isFree: async () => false,
  isTester: async () => false,
  offer: () => ({}),
  beforeDelete: async () => {},
  afterDelete: async () => {},
};

/** What the browser carries from the start of a sign-in to its end. */
interface Pending {
  provider: Provider;
  state: string;
  nonce: string;
  verifier: string;
  /** The page's query when it started. */
  query: string;
  /** Set when the iPhone app started it: the challenge its code is locked to. */
  app: string | null;
  /**
   * The hash of the session this started from, if any, encrypted. It travels here because Apple's
   * form post comes back without the Lax session cookie.
   */
  session: string | null;
  expiresAt: number;
}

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

export async function handleAccounts(request: Request, env: AccountsEnv, overrides: Partial<AccountDeps> = {}): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== "/api/account" && !path.startsWith("/api/auth/")) return null;
  const deps = { ...defaults, ...overrides };
  let config: AccountsConfig | null;
  try {
    config = accountsConfig(env);
  } catch (err) {
    deps.log(JSON.stringify({ event: "accounts_misconfigured", error: reason(err) }));
    return json({ error: "accounts unavailable" }, 503);
  }
  if (!config) return null;
  try {
    return await route(request, url, config, deps);
  } catch (err) {
    deps.log(JSON.stringify({ event: "accounts_failed", path: routeName(path), error: reason(err) }));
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
    const form = await readText(request, MAX_FORM_BYTES);
    if (form === null) return json({ error: "too large" }, 413);
    return callback("apple", new URLSearchParams(form), request, url.origin, config, store, deps, now);
  }

  if ((path === "/api/auth/app/google" || path === "/api/auth/app/apple") && method === "POST") return appSignIn(path, request, config, store, deps, now);

  const app = bearer(request);
  const token = app ?? cookie(request, SESSION);
  const session = token ? await store.session(token, now) : null;
  const providers = [...(config.google ? ["google"] : []), ...(config.apple ? ["apple"] : [])];

  if (path === "/api/account" && method === "GET") {
    const account = session && await store.account(session.userId);
    if (!account) return json({ signedIn: false, providers, ...deps.offer(request) }, 200, token && !app ? [sessionCookie("", 0)] : []);
    // The app names the account to RevenueCat, so that what it sells is recorded under it.
    const id = app ? { id: account.id } : {};
    return json({ signedIn: true, ...id, providers, identities: account.identities, ...deps.offer(request), ...(await deps.describe(session.userId)) }, 200, session.extended && !app ? [sessionCookie(token!)] : []);
  }

  const changes = (path === "/api/auth/sign-out" && method === "POST") || (path === "/api/account" && method === "DELETE");
  if (!changes) return json({ error: "not found" }, 404);
  // The session cookie is Lax, but other sites under the same domain count as the same site.
  // No other site can make a browser send the app's header.
  if (!app && request.headers.get("origin") !== url.origin) return json({ error: "wrong origin" }, 403);

  const forget = app ? [] : [sessionCookie("", 0), pendingCookie("", 0), passCookie("", 0)];
  if (path === "/api/auth/sign-out") {
    if (token) await store.endSession(await sha256(token));
    return json({ signedIn: false }, 200, forget);
  }
  if (!session) return json({ error: "signed out" }, 401);
  await deps.beforeDelete(session.userId);
  await deleteAccount(session.userId, config, store, deps, now);
  await deps.afterDelete(session.userId);
  return json({ deleted: true }, 200, forget);
}

const callbackUri = (provider: Provider, origin: string) => `${origin}/api/auth/callback/${provider}`;

async function startSignIn(provider: Provider, request: Request, url: URL, config: AccountsConfig, store: AccountStore, now: number): Promise<Response> {
  const query = returnQuery(url.searchParams.get("return"), url.origin);
  const app = url.searchParams.get("app");
  // iOS signs in with Apple itself, so only Google needs a page.
  if (app !== null && (provider !== "google" || !CHALLENGE.test(app))) return json({ error: "bad request" }, 400);
  const token = cookie(request, SESSION);
  const hash = token ? await sha256(token) : null;
  const pending: Pending = {
    provider,
    state: (app === null ? "" : APP_STATE) + randomToken(),
    nonce: randomToken(),
    verifier: randomToken(),
    query,
    app,
    // The app's page shares Safari's cookies, and whoever is signed in there stays signed in.
    session: app === null && hash ? await seal(config.secret, hash) : null,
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
    return redirect(answer.get("state")?.startsWith(APP_STATE) ? `${APP_PAGE}?error=expired` : home("", "expired"));
  }
  let result = "failed";
  const cookies = [pendingCookie("", 0)];
  try {
    const done = await finishSignIn(provider, pending, answer, origin, config, store, deps, now);
    if (done.appCode) return redirect(`${APP_PAGE}?${new URLSearchParams({ code: done.appCode })}`, cookies);
    result = done.result;
    if (done.token) cookies.push(sessionCookie(done.token), passCookie("", 0));
  } catch (err) {
    deps.log(JSON.stringify({ event: "sign_in_failed", provider, error: reason(err) }));
  }
  if (pending.app) return redirect(`${APP_PAGE}?${new URLSearchParams({ error: result })}`, cookies);
  return redirect(home(returnQuery(`/${pending.query}`, origin), result), cookies);
}

async function finishSignIn(
  provider: Provider, pending: Pending, answer: URLSearchParams, origin: string,
  config: AccountsConfig, store: AccountStore, deps: AccountDeps, now: number,
): Promise<{ result: string; token?: string; appCode?: string }> {
  const code = answer.get("code");
  if (!code) {
    const error = answer.get("error") ?? "";
    // What Google and Apple say when someone presses Cancel.
    if (error === "access_denied" || error === "user_cancelled_authorize") return { result: "cancelled" };
    throw new Error(`refused: ${OAUTH_ERRORS.has(error) ? error : "other"}`);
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
  if (!config.welcomes(who)) {
    listProblem(config, deps);
    // On the live site before it opens, that is nothing to look into.
    deps.log(JSON.stringify(config.open ? { event: "sign_in_failed", provider, error: "not on the test list" } : { event: "sign_in_turned_away", provider }));
    return { result: "uninvited" };
  }
  const sealed = who.appleToken ? await seal(config.secret, who.appleToken.token) : null;

  const { userId, created } = await store.signIn(who, sealed, now);
  if (pending.app) return { result: "ok", appCode: await seal(config.secret, JSON.stringify({ app: pending.app, userId, expiresAt: now + APP_CODE_SECONDS })) };
  const token = await store.startSession(userId, now);
  // This browser's cookie is about to be replaced, so its old session goes too.
  if (started) await store.endSession(started);
  await noteSignIn(userId, provider, "web", deps);
  return { result: created ? "new" : "ok", token };
}

/**
 * Counts a finished sign-in. It says nothing about who it was, except whether they never pay, so that the
 * maintainer's own can be left out. Never add an account, email or session here, and never match these lines to
 * accounts, not even by time: the privacy policy says they name nobody. Apple's privacy answers still call them
 * linked, because their time could be matched to a session.
 * Sign-ins by the maintainer's test accounts aren't logged at all. It never throws: nobody is kept out because a sign-in couldn't be counted.
 */
async function noteSignIn(userId: string, provider: Provider, platform: "web" | "app", deps: AccountDeps): Promise<void> {
  if (await deps.isTester(userId).catch(() => false)) return;
  const free = await deps.isFree(userId).catch(() => null);
  deps.log(JSON.stringify({ event: "auth.signin", provider, platform, ...(free === null ? {} : { free }) }));
}

/**
 * The end of a sign-in on iPhone: a code for a session, which the app keeps in its keychain. Apple's
 * code comes from iOS, and Google's from the page above, which ends in this app alone. Either works
 * only with the verifier that the app made for it, so a code that somebody else sees is no use to them.
 */
async function appSignIn(path: string, request: Request, config: AccountsConfig, store: AccountStore, deps: AccountDeps, now: number): Promise<Response> {
  const text = await readText(request, MAX_FORM_BYTES);
  if (text === null) return json({ error: "too large" }, 413);
  let body: Record<string, unknown>;
  try {
    body = Object(JSON.parse(text)) as Record<string, unknown>;
  } catch {
    return json({ error: "bad request" }, 400);
  }
  const { code, verifier } = body;
  if (typeof code !== "string" || !code || typeof verifier !== "string" || !verifier) return json({ error: "bad request" }, 400);
  const challenge = await sha256(verifier);
  let userId: string;
  if (path === "/api/auth/app/google") {
    const known = await appCodeUser(code, challenge, config, now);
    if (!known || !(await store.account(known))) return json({ error: "expired" }, 401);
    userId = known;
  } else {
    if (!config.apple) return json({ error: "not found" }, 404);
    let who: Identity;
    try {
      who = await appleIdentity(config.apple, { code, redirectUri: null, nonce: challenge, now }, deps.fetch);
    } catch (err) {
      if (err instanceof CodeRejectedError) return json({ error: "expired" }, 401);
      throw err;
    }
    if (!config.welcomes(who)) {
      listProblem(config, deps);
      return json({ error: "not on the list" }, 403);
    }
    ({ userId } = await store.signIn(who, who.appleToken && await seal(config.secret, who.appleToken.token), now));
  }
  const token = await store.startSession(userId, now);
  await noteSignIn(userId, path === "/api/auth/app/google" ? "google" : "apple", "app", deps);
  return json({ token });
}

/** A list that can't be read turns everyone away, which would otherwise look like strangers trying. */
function listProblem(config: AccountsConfig, deps: { log: Log }): void {
  if (!config.freePeople) deps.log(JSON.stringify({ event: "free_people_misconfigured" }));
  if (!config.signInPeople) deps.log(JSON.stringify({ event: "sign_in_people_misconfigured" }));
}

/** Whose sign-in a code from the page is for, or null when it isn't one, isn't this app's or is too old. */
async function appCodeUser(code: string, challenge: string, config: AccountsConfig, now: number): Promise<string | null> {
  try {
    const { app, userId, expiresAt } = JSON.parse(await unseal(config.secret, code)) as Record<string, unknown>;
    return app === challenge && typeof userId === "string" && typeof expiresAt === "number" && expiresAt > now ? userId : null;
  } catch {
    return null;
  }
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
    if (r.status === "rejected") deps.log(JSON.stringify({ event: "apple_revoke_failed", error: reason(r.reason) }));
  }
  await store.remove(userId);
}
