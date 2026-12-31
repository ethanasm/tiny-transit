import { generateKeyPairSync, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AccountsEnv, accountsConfig, BUNDLE_ID } from "../src/accounts/config";
import { appleClientSecret, seal, sha256, unseal } from "../src/accounts/crypto";
import { type AccountDeps, handleAccounts } from "../src/accounts/routes";
import { SESSION_SECONDS } from "../src/accounts/store";
import { testD1 } from "./d1";

const ORIGIN = "https://tiny-transit.example";
const NOW = 1_800_000_000;
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A browser with a cookie jar, and Google and Apple played by `who`. */
function browser(env: AccountsEnv, more: Partial<AccountDeps> = {}) {
  const jar = new Map<string, { value: string; sameSite: string }>();
  const calls: { url: string; form: URLSearchParams }[] = [];
  const state = { now: NOW, who: { sub: "g1", email: "a@gmail.com", email_verified: true as unknown, hd: undefined as string | undefined }, claims: {} as object, nonce: "", tokenError: "", revokeStatus: 200 };
  const fakeFetch = (async (input: string, init: RequestInit) => {
    const url = String(input);
    const form = new URLSearchParams(String(init.body));
    calls.push({ url, form });
    if (url.endsWith("/auth/revoke")) return new Response("", { status: state.revokeStatus });
    if (state.tokenError) return Response.json({ error: state.tokenError }, { status: 400 });
    const apple = url.includes("apple");
    const claims = {
      iss: apple ? "https://appleid.apple.com" : "https://accounts.google.com",
      aud: form.get("client_id"), exp: state.now + 600, nonce: state.nonce, ...state.who, ...state.claims,
    };
    return Response.json({ id_token: `x.${b64(claims)}.y`, ...(apple ? { refresh_token: `refresh-${state.who.sub}` } : {}) });
  }) as unknown as typeof fetch;

  async function send(path: string, init: RequestInit = {}, crossSitePost = false): Promise<Response> {
    const headers = new Headers(init.headers);
    const cookies = [...jar].filter(([, c]) => !crossSitePost || c.sameSite === "None").map(([k, c]) => `${k}=${c.value}`);
    if (cookies.length) headers.set("cookie", cookies.join("; "));
    const res = await handleAccounts(new Request(`${ORIGIN}${path}`, { ...init, headers }), env, {
      fetch: fakeFetch, now: () => state.now, ...more,
    });
    if (!res) return new Response("not handled", { status: 404, headers: { "x-unhandled": "1" } });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split("; ");
      const at = pair!.indexOf("=");
      if (attrs.includes("Max-Age=0")) jar.delete(pair!.slice(0, at));
      else jar.set(pair!.slice(0, at), { value: pair!.slice(at + 1), sameSite: attrs.find((a) => a.startsWith("SameSite="))!.slice(9) });
    }
    return res;
  }
  async function signIn(provider: "google" | "apple", query = "", answer: Record<string, string> = {}) {
    const start = await send(`/api/auth/${provider}${query}`);
    const to = new URL(start.headers.get("location")!, ORIGIN);
    if (to.origin === ORIGIN) return to.pathname + to.search;
    state.nonce = to.searchParams.get("nonce")!;
    const fields = new URLSearchParams({ code: "abc", state: to.searchParams.get("state")!, ...answer });
    if (answer.error) fields.delete("code");
    const back = provider === "google"
      ? await send(`/api/auth/callback/google?${fields}`)
      : await send("/api/auth/callback/apple", { method: "POST", body: fields, headers: { origin: "https://appleid.apple.com" } }, true);
    expect(back.status).toBe(303);
    return back.headers.get("location");
  }
  const account = async () => (await send("/api/account")).json() as Promise<{ signedIn: boolean; providers: string[]; identities?: { provider: string; email: string | null }[] }>;
  return { send, signIn, account, jar, calls, state };
}

let d1: ReturnType<typeof testD1>;
let env: AccountsEnv;
const count = (table: string) => (d1.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

beforeEach(() => {
  d1 = testD1();
  env = {
    BILLING_MODE: "test", TEST_PEOPLE: "*", ACCOUNTS: d1.db, ACCOUNTS_SECRET: "s".repeat(32),
    GOOGLE_CLIENT_ID: "google-client", GOOGLE_CLIENT_SECRET: "google-secret",
    APPLE_TEAM_ID: "TEAM", APPLE_KEY_ID: "KEY", APPLE_PRIVATE_KEY: pem, APPLE_WEB_CLIENT_ID: "me.example.web",
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("switched off", () => {
  it("leaves every route alone, whatever else is set", async () => {
    for (const mode of [undefined, "", "off"]) {
      for (const path of ["/api/account", "/api/auth/google", "/api/auth/callback/apple"]) {
        expect(await handleAccounts(new Request(ORIGIN + path), { ...env, BILLING_MODE: mode })).toBeNull();
      }
    }
  });
  it("never takes the live data routes", async () => {
    for (const path of ["/api/snapshot", "/api/static", "/api/sf-vehicles", "/api/accounts", "/"]) {
      expect(await handleAccounts(new Request(ORIGIN + path), env)).toBeNull();
    }
  });
  it("answers 503, and not as if it were off, when it is on but not set up", async () => {
    expect((await handleAccounts(new Request(`${ORIGIN}/api/account`), { BILLING_MODE: "live" }))!.status).toBe(503);
    expect(() => accountsConfig({ ...env, BILLING_MODE: "on" })).toThrow();
    expect(() => accountsConfig({ ...env, ACCOUNTS_SECRET: "short" })).toThrow();
  });
});

describe("signing in", () => {
  it("makes an account with Google, then finds it again", async () => {
    const b = browser(env);
    expect((await b.account()).signedIn).toBe(false);
    expect(await b.signIn("google", "?return=/%3Ffrom%3Dcastro")).toBe("/?from=castro&signin=new");
    expect(await b.account()).toEqual({ signedIn: true, providers: ["google", "apple"], identities: [{ provider: "google", email: "a@gmail.com" }] });
    expect(b.calls[0]!.form.get("code_verifier")).toBeTruthy();
    const other = browser(env);
    expect(await other.signIn("google")).toBe("/?signin=ok");
    expect(count("users")).toBe(1);
  });

  it("signs in with Apple's cross-site post and keeps its token encrypted", async () => {
    const b = browser(env);
    b.state.who = { ...b.state.who, sub: "a1", email: "hidden@privaterelay.appleid.com", email_verified: "true" };
    expect(await b.signIn("apple")).toBe("/?signin=new");
    expect((await b.account()).signedIn).toBe(true);
    const { token } = d1.sqlite.prepare("SELECT token FROM apple_tokens").get() as { token: string };
    expect(token).not.toContain("refresh");
    expect(await unseal(env.ACCOUNTS_SECRET!, token)).toBe("refresh-a1");
  });

  it("shares one account between Google and Apple when both verify the same email", async () => {
    await browser(env).signIn("google");
    const b = browser(env);
    b.state.who = { ...b.state.who, sub: "a1", email: "A@Gmail.com", email_verified: "true" };
    expect(await b.signIn("apple")).toBe("/?signin=ok");
    expect((await b.account()).identities).toHaveLength(2);
    expect(count("users")).toBe(1);
  });

  it("never joins on an email nobody verified", async () => {
    await browser(env).signIn("google");
    const b = browser(env);
    b.state.who = { ...b.state.who, sub: "a1", email: "a@gmail.com", email_verified: "false" };
    expect(await b.signIn("apple")).toBe("/?signin=new");
    expect(count("users")).toBe(2);
  });

  it("refuses an answer this browser didn't ask for", async () => {
    const b = browser(env);
    expect(await b.signIn("google", "", { state: "forged" })).toBe("/?signin=expired");
    const res = await b.send("/api/auth/callback/google?code=abc&state=");
    expect(res.headers.get("location")).toBe("/?signin=expired");
    expect(b.calls).toHaveLength(0);
    expect(count("users")).toBe(0);
    // Neither cancelled the sign-in that was going on.
    expect(b.jar.has("__Host-tt-sign-in")).toBe(true);
  });

  it("trusts Google's word on an address only for its own mailboxes", async () => {
    const apple = browser(env);
    apple.state.who = { ...apple.state.who, sub: "a1", email: "me@work.example", email_verified: "true" };
    await apple.signIn("apple");
    const b = browser(env);
    b.state.who = { ...b.state.who, email: "me@work.example" };
    expect(await b.signIn("google")).toBe("/?signin=new");
    const c = browser(env);
    c.state.who = { ...c.state.who, sub: "g2", email: "me@work.example", hd: "work.example" };
    expect(await c.signIn("google")).toBe("/?signin=ok");
  });

  it.each([false, true])("never opens an account for a new holder of the same work address (Apple connected: %s)", async (withApple) => {
    const b = browser(env);
    b.state.who = { ...b.state.who, email: "me@work.example", hd: "work.example" };
    await b.signIn("google");
    if (withApple) {
      const a = browser(env);
      a.state.who = { ...a.state.who, sub: "a1", email: "me@work.example" };
      expect(await a.signIn("apple")).toBe("/?signin=ok");
    }
    const next = browser(env);
    next.state.who = { ...next.state.who, sub: "g2", email: "me@work.example", hd: "work.example" };
    expect(await next.signIn("google")).toBe("/?signin=new");
    expect((await next.account()).identities).toHaveLength(1);
    // Their Apple sign-in then finds their own account, not the older one.
    const phone = browser(env);
    phone.state.who = { ...phone.state.who, sub: "a2", email: "me@work.example" };
    expect(await phone.signIn("apple")).toBe("/?signin=ok");
    expect((await next.account()).identities).toHaveLength(2);
  });

  it("keeps matching after Apple leaves the address out", async () => {
    const a = browser(env);
    a.state.who = { ...a.state.who, sub: "a1" };
    await a.signIn("apple");
    a.state.claims = { email: undefined, email_verified: undefined };
    await a.signIn("apple");
    expect(await browser(env).signIn("google")).toBe("/?signin=ok");
  });

  it("stops matching on an address once its provider stops vouching for it", async () => {
    const b = browser(env);
    await b.signIn("google");
    b.state.who = { ...b.state.who, email_verified: false };
    await b.signIn("google");
    expect((await b.account()).identities![0]!.email).toBe("a@gmail.com");
    const c = browser(env);
    c.state.who = { ...c.state.who, sub: "a1", email_verified: "true" };
    expect(await c.signIn("apple")).toBe("/?signin=new");
  });

  it("goes back to the page when the database fails", async () => {
    const b = browser({ ...env, ACCOUNTS: { ...d1.db, batch: async () => { throw new Error("down"); } } });
    expect(await b.signIn("google", "?return=/?from=castro")).toBe("/?from=castro&signin=failed");
  });

  it("leaves one session behind when someone signs in again", async () => {
    const b = browser(env);
    await b.signIn("google");
    await b.signIn("google");
    expect(count("sessions")).toBe(1);
  });

  it.each([{ aud: "someone-else" }, { iss: "https://evil.example" }, { nonce: "old" }, { exp: NOW - 1 }, { sub: "" }])("refuses a token with %o", async (claims) => {
    const b = browser(env);
    b.state.claims = claims;
    expect(await b.signIn("google")).toBe("/?signin=failed");
    expect(count("users")).toBe(0);
  });

  it("says when a sign-in was cancelled or its code had expired", async () => {
    const b = browser(env);
    expect(await b.signIn("apple", "", { error: "user_cancelled_authorize" })).toBe("/?signin=cancelled");
    expect(await b.signIn("google", "", { error: "server_error" })).toBe("/?signin=failed");
    b.state.tokenError = "invalid_grant";
    expect(await b.signIn("google")).toBe("/?signin=expired");
  });

  it.each(["https://evil.example/", "//evil.example", "/\\evil.example", "/api/auth/google", "javascript:alert(1)", "/.//a.example//evil.example/x", "/.//tiny-transit.example//a.example//evil.example/x", `/?x=${"y".repeat(700)}`])("never sends anyone on to %s", async (to) => {
    expect(await browser(env).signIn("google", `?return=${encodeURIComponent(to)}`)).toBe("/?signin=new");
  });
});

describe("test mode's list of people", () => {
  it("lets in only the addresses on it, and nobody without one", async () => {
    env.TEST_PEOPLE = "someone@example.com, A@gmail.com";
    expect(await browser(env).signIn("google")).toBe("/?signin=new");
    for (const [list, who] of [[env.TEST_PEOPLE, { email: "b@gmail.com" }], [env.TEST_PEOPLE, { email_verified: false }], ["", {}], [undefined, {}]] as const) {
      const b = browser({ ...env, TEST_PEOPLE: list });
      b.state.who = { ...b.state.who, sub: "x", ...who };
      expect(await b.signIn("google")).toBe("/?signin=uninvited");
      b.state.nonce = await sha256("v");
      expect((await b.send("/api/auth/app/apple", { method: "POST", body: JSON.stringify({ code: "c", verifier: "v" }) })).status).toBe(403);
    }
    expect(count("users")).toBe(1);
  });
  it("means nothing in live", async () => {
    const live = { ...env, BILLING_MODE: "live" };
    expect(await browser({ ...live, TEST_PEOPLE: "*" }).signIn("google")).toBe("/?signin=uninvited");
    expect(await browser({ ...live, SITE_OPEN: "on", TEST_PEOPLE: "" }).signIn("google")).toBe("/?signin=new");
  });
});

describe("the live website before it opens", () => {
  beforeEach(() => {
    env.BILLING_MODE = "live";
    env.FREE_PEOPLE = "a@Gmail.com, someone@example.com";
  });
  it("lets in only the people on the list, with an address the provider vouches for", async () => {
    expect(await browser(env).signIn("google")).toBe("/?signin=new");
    const apple = browser(env);
    apple.state.who = { ...apple.state.who, sub: "a1", email: "Someone@example.com", email_verified: "true" };
    expect(await apple.signIn("apple")).toBe("/?signin=new");
    const strangers: [("google" | "apple"), object][] = [
      ["google", { email: "b@gmail.com" }], ["google", { email_verified: false }],
      // Google verified it once, but another company runs the mailbox.
      ["google", { email: "someone@example.com" }],
      ["apple", { email: "x@privaterelay.appleid.com" }], ["apple", { email_verified: "false" }],
    ];
    const lines = vi.mocked(console.error);
    for (const [provider, who] of strangers) {
      const b = browser(env);
      b.state.who = { ...b.state.who, sub: "x", ...who };
      expect(await b.signIn(provider), JSON.stringify(who)).toBe("/?signin=uninvited");
      expect((await b.account()).signedIn).toBe(false);
      expect(lines.mock.lastCall![0]).toBe(JSON.stringify({ event: "sign_in_turned_away", provider }));
    }
    const b = browser(env);
    b.state.who = { ...b.state.who, sub: "x", email: "b@gmail.com" };
    b.state.nonce = await sha256("v");
    expect((await b.send("/api/auth/app/apple", { method: "POST", body: JSON.stringify({ code: "c", verifier: "v" }) })).status).toBe(403);
    expect(count("users")).toBe(2);
  });
  it("lets nobody in when the list is missing or broken", async () => {
    for (const list of [undefined, "", " ", "*", ",", "a@gmail.com b@gmail.com", "a@gmail.com;b@gmail.com", "a@gmail.com,", '"a@gmail.com"']) {
      expect(await browser({ ...env, FREE_PEOPLE: list }).signIn("google"), String(list)).toBe("/?signin=uninvited");
      const said = vi.mocked(console.error).mock.calls.splice(0).some(([line]) => String(line).includes("free_people_misconfigured"));
      expect(said, String(list)).toBe(!!list?.trim());
    }
    expect(count("users")).toBe(0);
  });
  it("lets in the people on the list for signing in too, and nobody when that one is broken", async () => {
    env.FREE_PEOPLE = "someone@example.com";
    expect(await browser({ ...env, SIGN_IN_PEOPLE: "other@example.com, A@gmail.com" }).signIn("google")).toBe("/?signin=new");
    for (const list of [undefined, "other@example.com", "a@gmail.com b@gmail.com", "*"]) {
      vi.mocked(console.error).mockClear();
      expect(await browser({ ...env, SIGN_IN_PEOPLE: list }).signIn("google"), String(list)).toBe("/?signin=uninvited");
      const said = vi.mocked(console.error).mock.calls.join();
      expect(said.includes("sign_in_people_misconfigured"), String(list)).toBe(!!list && !list.startsWith("other"));
      expect(said).not.toContain("gmail.com");
    }
  });
  it("opens to everyone only when the setting says on", async () => {
    env.FREE_PEOPLE = undefined;
    for (const setting of ["", "off", "true", "1"]) expect(await browser({ ...env, SITE_OPEN: setting }).signIn("google")).toBe("/?signin=uninvited");
    expect(await browser({ ...env, SITE_OPEN: "on" }).signIn("google")).toBe("/?signin=new");
  });
});

describe("counting sign-ins", () => {
  const signIns = () => vi.mocked(console.error).mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>).filter((l) => l.event === "auth.signin");

  it("logs each finished one on the website, and nothing about who it was", async () => {
    const b = browser(env);
    await b.signIn("google");
    await b.signIn("apple");
    expect(signIns()).toEqual([
      { event: "auth.signin", provider: "google", platform: "web", free: false },
      { event: "auth.signin", provider: "apple", platform: "web", free: false },
    ]);
  });

  it("goes on without 'free' when nobody can say", async () => {
    const b = browser(env, { isFree: async () => { throw new Error("no database"); } });
    expect(await b.signIn("google")).toBe("/?signin=new");
    expect(signIns()).toEqual([{ event: "auth.signin", provider: "google", platform: "web" }]);
  });

  it("leaves out test accounts, and counts someone when it can't tell", async () => {
    const tester = browser(env, { isTester: async () => true });
    expect(await tester.signIn("google")).toBe("/?signin=new");
    expect(signIns()).toEqual([]);
    const unsure = browser(env, { isTester: async () => { throw new Error("no database"); } });
    expect(await unsure.signIn("google")).toBe("/?signin=ok");
    expect(signIns()).toHaveLength(1);
  });

  it("logs none for one that was cancelled or refused", async () => {
    const b = browser(env);
    await b.signIn("google", "", { error: "access_denied" });
    b.state.tokenError = "invalid_grant";
    await b.signIn("google");
    expect(signIns()).toEqual([]);
  });
});

describe("a second way to sign in", () => {
  it("can't be added by hand: another one that nothing matches opens its own account", async () => {
    const b = browser(env);
    await b.signIn("google");
    b.state.who = { sub: "a1", email: "hidden@privaterelay.appleid.com", email_verified: "true", hd: undefined };
    expect(await b.signIn("apple", "?connect=1")).toBe("/?signin=new");
    expect((await b.account()).identities?.map((i) => i.provider)).toEqual(["apple"]);
    expect(count("users")).toBe(2);
  });
});

describe("sessions", () => {
  it("last 90 days from the last visit, and only a hash is stored", async () => {
    const b = browser(env);
    await b.signIn("google");
    const token = b.jar.get("__Host-tt-session")!.value;
    expect(JSON.stringify(d1.sqlite.prepare("SELECT * FROM sessions").all())).not.toContain(token);
    b.state.now += SESSION_SECONDS - 10;
    expect((await b.account()).signedIn).toBe(true);
    b.state.now += SESSION_SECONDS - 10;
    expect((await b.account()).signedIn).toBe(true);
    b.state.now += SESSION_SECONDS;
    expect((await b.account()).signedIn).toBe(false);
    expect(b.jar.has("__Host-tt-session")).toBe(false);
  });
  it("end on sign-out, for that browser only", async () => {
    const b = browser(env);
    const c = browser(env);
    await b.signIn("google");
    await c.signIn("google");
    expect((await b.send("/api/auth/sign-out", { method: "POST", headers: { origin: ORIGIN } })).status).toBe(200);
    expect((await b.account()).signedIn).toBe(false);
    expect((await c.account()).signedIn).toBe(true);
  });
});

describe("deleting an account", () => {
  it("revokes Apple's token and leaves nothing behind", async () => {
    const b = browser(env);
    b.state.who = { ...b.state.who, sub: "a1", email: "a@example.com", email_verified: "true" };
    await b.signIn("apple");
    expect((await b.send("/api/account", { method: "DELETE", headers: { origin: ORIGIN } })).status).toBe(200);
    const revoke = b.calls.find((c) => c.url.endsWith("/auth/revoke"))!;
    expect(revoke.form.get("token")).toBe("refresh-a1");
    for (const table of ["users", "identities", "sessions", "apple_tokens"]) expect(count(table)).toBe(0);
  });
  it("still deletes when Apple doesn't answer", async () => {
    const b = browser(env);
    b.state.who = { ...b.state.who, sub: "a1", email: "a@example.com", email_verified: "true" };
    await b.signIn("apple");
    b.state.revokeStatus = 500;
    expect((await b.send("/api/account", { method: "DELETE", headers: { origin: ORIGIN } })).status).toBe(200);
    expect(count("users")).toBe(0);
  });
  it("refuses other sites and signed-out browsers", async () => {
    const b = browser(env);
    await b.signIn("google");
    for (const headers of [new Headers(), new Headers({ origin: "https://garden.example" })]) {
      expect((await b.send("/api/account", { method: "DELETE", headers })).status).toBe(403);
    }
    expect((await browser(env).send("/api/account", { method: "DELETE", headers: { origin: ORIGIN } })).status).toBe(401);
    expect(count("users")).toBe(1);
  });
});

describe("the iPhone app", () => {
  const VERIFIER = "a".repeat(43);
  const app = (token: string, init: RequestInit = {}) => ({ ...init, headers: { authorization: `Bearer ${token}` } });
  const trade = (b: ReturnType<typeof browser>, provider: "google" | "apple", body: object) =>
    b.send(`/api/auth/app/${provider}`, { method: "POST", body: JSON.stringify(body) });
  const tokenOf = async (res: Response) => ((await res.json()) as { token: string }).token;
  /** Google's page, and what it hands the app at the end. */
  async function page(b: ReturnType<typeof browser>, answer: Record<string, string> = {}) {
    const to = new URL((await b.signIn("google", `?app=${await sha256(VERIFIER)}`, answer))!, ORIGIN);
    expect(to.origin + to.pathname).toBe(`${ORIGIN}/signed-in`);
    return to.searchParams;
  }
  async function appleToken(b: ReturnType<typeof browser>) {
    b.state.who = { ...b.state.who, sub: "a1", email: "a@gmail.com", email_verified: "true" };
    b.state.nonce = await sha256(VERIFIER);
    return tokenOf(await trade(b, "apple", { code: "ios", verifier: VERIFIER }));
  }

  it("signs in with Google through a page, without signing the browser in", async () => {
    const b = browser(env);
    const code = (await page(b)).get("code")!;
    expect([...b.jar.keys()]).toEqual([]);
    expect(count("sessions")).toBe(0);
    const res = await trade(b, "google", { code, verifier: VERIFIER });
    expect(res.headers.getSetCookie()).toEqual([]);
    const account = await b.send("/api/account", app(await tokenOf(res)));
    const { id } = d1.sqlite.prepare("SELECT id FROM users").get() as { id: string };
    expect(await account.json()).toMatchObject({ signedIn: true, id, identities: [{ provider: "google", email: "a@gmail.com" }] });
  });

  it("counts a sign-in once, when the app has its session", async () => {
    const lines = () => vi.mocked(console.error).mock.calls.map(([line]) => String(line)).filter((l) => l.includes("auth.signin"));
    const b = browser(env);
    const code = (await page(b)).get("code")!;
    expect(lines()).toEqual([]);
    await trade(b, "google", { code, verifier: VERIFIER });
    await appleToken(b);
    const tester = browser(env, { isTester: async () => true });
    await trade(tester, "google", { code: (await page(tester)).get("code")!, verifier: VERIFIER });
    await appleToken(tester);
    expect(lines()).toEqual(["google", "apple"].map((provider) => JSON.stringify({ event: "auth.signin", provider, platform: "app", free: false })));
  });

  it("leaves whoever is signed in on the browser signed in", async () => {
    const b = browser(env);
    await b.signIn("google");
    b.state.who = { ...b.state.who, sub: "g2", email: "b@gmail.com" };
    await page(b);
    expect((await b.account()).identities).toEqual([{ provider: "google", email: "a@gmail.com" }]);
  });

  it("trades a code only for its own verifier, and only for a minute", async () => {
    const b = browser(env);
    const code = (await page(b)).get("code")!;
    expect((await trade(b, "google", { code, verifier: "b".repeat(43) })).status).toBe(401);
    expect((await trade(b, "google", { code: await seal(env.ACCOUNTS_SECRET!, "hash"), verifier: VERIFIER })).status).toBe(401);
    expect((await trade(b, "google", { code: "nonsense", verifier: VERIFIER })).status).toBe(401);
    b.state.now += 60;
    expect((await trade(b, "google", { code, verifier: VERIFIER })).status).toBe(401);
    expect(count("sessions")).toBe(0);
  });

  it("won't trade a code for an account that has since been deleted", async () => {
    const b = browser(env);
    const code = (await page(b)).get("code")!;
    await b.send("/api/account", app(await tokenOf(await trade(b, "google", { code, verifier: VERIFIER })), { method: "DELETE" }));
    expect((await trade(b, "google", { code, verifier: VERIFIER })).status).toBe(401);
  });

  it("tells the app when the page was cancelled or failed", async () => {
    const b = browser(env);
    expect((await page(b, { error: "access_denied" })).get("error")).toBe("cancelled");
    b.state.tokenError = "invalid_grant";
    expect((await page(b)).get("error")).toBe("expired");
    b.state.tokenError = "server_error";
    expect((await page(b)).get("error")).toBe("failed");
  });

  it("goes back to the app even when the page was left open for too long", async () => {
    const b = browser(env);
    const start = await b.send(`/api/auth/google?app=${await sha256(VERIFIER)}`);
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const back = () => b.send(`/api/auth/callback/google?${new URLSearchParams({ code: "abc", state })}`);
    b.state.now += 600;
    expect((await back()).headers.get("location")).toBe("/signed-in?error=expired");
    b.jar.clear();
    expect((await back()).headers.get("location")).toBe("/signed-in?error=expired");
  });

  it("ends in an app that the site names, and no other", () => {
    const file = readFileSync(new URL("../../web/public/.well-known/apple-app-site-association", import.meta.url), "utf8");
    expect(JSON.parse(file)).toEqual({ webcredentials: { apps: [`RWT3WVHZ4F.${BUNDLE_ID}`] } });
  });

  it("refuses a page for Apple, or without a real challenge", async () => {
    const b = browser(env);
    expect((await b.send(`/api/auth/apple?app=${await sha256(VERIFIER)}`)).status).toBe(400);
    for (const challenge of ["", "short", "!".repeat(43)]) expect((await b.send(`/api/auth/google?app=${challenge}`)).status).toBe(400);
  });

  it("signs in with the code iOS gets from Apple, as the app and not the website", async () => {
    const b = browser(env);
    const token = await appleToken(b);
    expect(b.calls[0]!.form.get("client_id")).toBe("me.ethanasm.tinytransit");
    expect(b.calls[0]!.form.has("redirect_uri")).toBe(false);
    expect((await (await b.send("/api/account", app(token))).json())).toMatchObject({ signedIn: true, identities: [{ provider: "apple" }] });
    // The same person as on the website.
    b.state.who = { ...b.state.who, sub: "g1", email_verified: true };
    expect(await b.signIn("google")).toBe("/?signin=ok");
  });

  it("refuses Apple's code when it is old, or made for another verifier", async () => {
    const b = browser(env);
    b.state.nonce = await sha256("another");
    expect((await trade(b, "apple", { code: "ios", verifier: VERIFIER })).status).toBe(503);
    b.state.tokenError = "invalid_grant";
    expect((await trade(b, "apple", { code: "ios", verifier: VERIFIER })).status).toBe(401);
    expect(count("users")).toBe(0);
  });

  it("answers 400 to anything else, and logs nothing that was sent", async () => {
    const b = browser(env);
    for (const body of ["", "{", "null", "[]", JSON.stringify({ code: "x" }), JSON.stringify({ code: 1, verifier: "x" })]) {
      expect((await b.send("/api/auth/app/google", { method: "POST", body })).status, body).toBe(400);
    }
    expect((await b.send("/api/auth/app/google", { method: "POST", body: "x".repeat(20_000) })).status).toBe(413);
    expect((await b.send("/api/auth/app/google")).status).toBe(404);
  });

  it("goes by its header and never the cookies", async () => {
    const b = browser(env);
    const token = await appleToken(b);
    await b.signIn("google", "", {});
    const before = [...b.jar.keys()];
    expect(await (await b.send("/api/account", app("wrong"))).json()).toEqual({ signedIn: false, providers: ["google", "apple"] });
    expect((await b.send("/api/account", app("wrong", { method: "DELETE" }))).status).toBe(401);
    // Signing out ends the app's session alone.
    const out = await b.send("/api/auth/sign-out", app(token, { method: "POST" }));
    expect(out.status).toBe(200);
    expect([...b.jar.keys()]).toEqual(before);
    expect(await (await b.send("/api/account", app(token))).json()).toMatchObject({ signedIn: false });
    expect((await b.account()).signedIn).toBe(true);
  });

  it("extends its session without a cookie, and deletes the account with Apple told as the app", async () => {
    const b = browser(env);
    const token = await appleToken(b);
    b.state.now += 2 * 86_400;
    const res = await b.send("/api/account", app(token));
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(d1.sqlite.prepare("SELECT expires_at FROM sessions").get()).toEqual({ expires_at: b.state.now + SESSION_SECONDS });
    expect((await b.send("/api/account", app(token, { method: "DELETE" }))).status).toBe(200);
    expect(b.calls.at(-1)!.url).toContain("/auth/revoke");
    expect(b.calls.at(-1)!.form.get("client_id")).toBe("me.ethanasm.tinytransit");
    expect(count("users")).toBe(0);
  });
});

describe("crypto", () => {
  it("signs a client secret Apple can check", async () => {
    const apple = { teamId: "TEAM", keyId: "KEY", privateKey: pem.replaceAll("\n", "\\n") };
    const [head, body, signature] = (await appleClientSecret(apple, "me.example.web", NOW)).split(".");
    expect(JSON.parse(Buffer.from(body!, "base64url").toString())).toMatchObject({ iss: "TEAM", sub: "me.example.web", exp: NOW + 600 });
    expect(verify("sha256", Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))).toBe(true);
  });
  it("can't open what another secret sealed", async () => {
    const sealed = await seal("a".repeat(32), "token");
    await expect(unseal("b".repeat(32), sealed)).rejects.toThrow();
  });
});
