// The Google and Apple halves of sign-in: where to send the browser, and who came back.
import { type AppleConfig, BUNDLE_ID, type GoogleConfig } from "./config";
import { appleClientSecret, fromBase64 } from "./crypto";

export type Provider = "google" | "apple";

export interface Identity {
  provider: Provider;
  subject: string;
  /** Lower case, and only when the provider says it is verified. */
  email: string | null;
  /**
   * The email when it proves who this is, so it can open an account made with the other provider.
   * Google vouches only for its own mailboxes: any other address may have changed hands since it was
   * checked. https://developers.google.com/identity/gsi/web/guides/verify-google-id-token
   * Undefined when the provider sent no address at all, which says nothing about the last one.
   */
  trustedEmail: string | null | undefined;
  /** Apple only, kept to revoke when the account is deleted. */
  appleToken: { clientId: string; token: string } | null;
}

/** The code was refused: expired, already used, or not ours. */
export class CodeRejectedError extends Error {}

const TIMEOUT_MS = 10_000;
const REVOKE_TIMEOUT_MS = 4_000;

export function googleSignInUrl(google: GoogleConfig, o: { redirectUri: string; state: string; nonce: string; challenge: string }): string {
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: google.clientId,
    redirect_uri: o.redirectUri,
    response_type: "code",
    scope: "openid email",
    state: o.state,
    nonce: o.nonce,
    code_challenge: o.challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  })}`;
}

export function appleSignInUrl(apple: AppleConfig, o: { redirectUri: string; state: string; nonce: string }): string {
  return `https://appleid.apple.com/auth/authorize?${new URLSearchParams({
    client_id: apple.webClientId,
    redirect_uri: o.redirectUri,
    response_type: "code",
    // Apple only gives the email to a form post.
    response_mode: "form_post",
    scope: "email",
    state: o.state,
    nonce: o.nonce,
  })}`;
}

/**
 * Trades a one-time code for who signed in. The identity token comes straight from the provider over
 * TLS, in answer to a request only we can make, so its signature needs no separate check (OpenID
 * Connect Core 3.1.3.7).
 */
async function exchange(
  o: { url: string; issuers: string[]; clientId: string; nonce: string; form: Record<string, string>; now: number },
  fetchImpl: typeof fetch,
): Promise<{ subject: string; email: string | null; emailSent: boolean; hosted: boolean; refreshToken: string | null }> {
  const res = await fetchImpl(o.url, { method: "POST", body: new URLSearchParams(o.form), signal: AbortSignal.timeout(TIMEOUT_MS) });
  const body = (await res.json().catch(() => null)) as { id_token?: unknown; refresh_token?: unknown; error?: unknown } | null;
  if (body?.error === "invalid_grant") throw new CodeRejectedError("invalid_grant");
  if (!res.ok || typeof body?.id_token !== "string") throw new Error(`token exchange failed: ${res.status} ${String(body?.error ?? "")}`.trim());
  const claims = JSON.parse(new TextDecoder().decode(fromBase64(body.id_token.split(".")[1] ?? ""))) as Record<string, unknown>;
  if (
    !o.issuers.includes(String(claims.iss)) || claims.aud !== o.clientId || claims.nonce !== o.nonce ||
    typeof claims.sub !== "string" || !claims.sub || typeof claims.exp !== "number" || claims.exp < o.now
  ) {
    throw new Error("token exchange returned unexpected claims");
  }
  // Apple sends email_verified as a boolean or as a string.
  const verified = String(claims.email_verified) === "true";
  return {
    subject: claims.sub,
    email: verified && typeof claims.email === "string" ? claims.email.toLowerCase() : null,
    emailSent: claims.email !== undefined,
    // A Google Workspace address, run by Google for that domain.
    hosted: typeof claims.hd === "string" && claims.hd !== "",
    refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : null,
  };
}

export async function googleIdentity(
  google: GoogleConfig,
  o: { code: string; redirectUri: string; verifier: string; nonce: string; now: number },
  fetchImpl: typeof fetch,
): Promise<Identity> {
  const { subject, email, hosted } = await exchange({
    url: "https://oauth2.googleapis.com/token",
    issuers: ["https://accounts.google.com", "accounts.google.com"],
    clientId: google.clientId,
    nonce: o.nonce,
    now: o.now,
    form: {
      grant_type: "authorization_code",
      code: o.code,
      redirect_uri: o.redirectUri,
      client_id: google.clientId,
      client_secret: google.clientSecret,
      code_verifier: o.verifier,
    },
  }, fetchImpl);
  return { provider: "google", subject, email, trustedEmail: hosted || email?.endsWith("@gmail.com") ? email : null, appleToken: null };
}

export async function appleIdentity(
  apple: AppleConfig,
  /** `redirectUri` is null for a code that the iPhone app got from iOS, which goes by the app's own id. */
  o: { code: string; redirectUri: string | null; nonce: string; now: number },
  fetchImpl: typeof fetch,
): Promise<Identity> {
  const clientId = o.redirectUri === null ? BUNDLE_ID : apple.webClientId;
  const { subject, email, emailSent, refreshToken } = await exchange({
    url: "https://appleid.apple.com/auth/token",
    issuers: ["https://appleid.apple.com"],
    clientId,
    nonce: o.nonce,
    now: o.now,
    form: {
      grant_type: "authorization_code",
      code: o.code,
      ...(o.redirectUri === null ? {} : { redirect_uri: o.redirectUri }),
      client_id: clientId,
      client_secret: await appleClientSecret(apple, clientId, o.now),
    },
  }, fetchImpl);
  return { provider: "apple", subject, email, trustedEmail: emailSent ? email : undefined, appleToken: refreshToken ? { clientId, token: refreshToken } : null };
}

/** Tells Apple the account is gone. Only the client a token was issued to can revoke it. */
export async function revokeAppleToken(apple: AppleConfig, clientId: string, token: string, now: number, fetchImpl: typeof fetch): Promise<void> {
  const res = await fetchImpl("https://appleid.apple.com/auth/revoke", {
    method: "POST",
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: await appleClientSecret(apple, clientId, now),
      token,
      token_type_hint: "refresh_token",
    }),
    signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Apple revoke answered ${res.status}`);
}
