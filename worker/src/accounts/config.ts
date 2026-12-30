// What sign-in needs from the Worker's settings. Everything is optional: until the paid app
// launches none of it is set, and every account route answers as if it did not exist.
import type { Database } from "./d1";

/** The iPhone app, which is also its own client for Sign in with Apple. */
export const BUNDLE_ID = "me.ethanasm.tinytransit";

export interface AccountsEnv {
  /** "off" (the default), "test" or "live". Nothing about accounts or payment runs while it is off. */
  BILLING_MODE?: string;
  /**
   * Who may sign in while BILLING_MODE is "test": email addresses with commas between them, or * for
   * anyone on a developer's own machine. Nobody can until it is set. Live ignores it.
   */
  TEST_PEOPLE?: string;
  ACCOUNTS?: Database;
  /** Encrypts Apple's tokens and the account a sign-in is being added to. At least 32 characters. */
  ACCOUNTS_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  /** The .p8 file, with real or escaped line breaks. */
  APPLE_PRIVATE_KEY?: string;
  APPLE_WEB_CLIENT_ID?: string;
}

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
}

export interface AppleConfig {
  teamId: string;
  keyId: string;
  privateKey: string;
  webClientId: string;
}

export interface AccountsConfig {
  mode: "test" | "live";
  db: Database;
  secret: string;
  google: GoogleConfig | null;
  apple: AppleConfig | null;
  /** Whether someone with this verified address may sign in. */
  welcomes: (email: string | null) => boolean;
}

/** Null while accounts are switched off. Throws when they are switched on but not set up. */
export function accountsConfig(env: AccountsEnv): AccountsConfig | null {
  const mode = env.BILLING_MODE || "off";
  if (mode === "off") return null;
  if (mode !== "test" && mode !== "live") throw new Error("BILLING_MODE must be off, test or live");
  if (!env.ACCOUNTS) throw new Error("ACCOUNTS is not bound");
  if (!env.ACCOUNTS_SECRET || env.ACCOUNTS_SECRET.length < 32) throw new Error("ACCOUNTS_SECRET is missing or too short");
  const google = env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
    : null;
  const apple = env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY && env.APPLE_WEB_CLIENT_ID
    ? { teamId: env.APPLE_TEAM_ID, keyId: env.APPLE_KEY_ID, privateKey: env.APPLE_PRIVATE_KEY, webClientId: env.APPLE_WEB_CLIENT_ID }
    : null;
  const people = new Set((env.TEST_PEOPLE ?? "").toLowerCase().split(",").map((p) => p.trim()).filter(Boolean));
  const welcomes = (email: string | null) => mode === "live" || people.has("*") || (email !== null && people.has(email));
  return { mode, db: env.ACCOUNTS, secret: env.ACCOUNTS_SECRET, google, apple, welcomes };
}
