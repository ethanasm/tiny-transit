// What sign-in needs from the Worker's settings. Everything is optional: until the paid app
// launches none of it is set, and every account route answers as if it did not exist.
import type { Database } from "./d1";
import type { Identity } from "./providers";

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
  /**
   * "on" opens the live website to everyone: anyone can sign in and buy. Until then it shows a page that
   * says so, only FREE_PEOPLE and SIGN_IN_PEOPLE can sign in, and nobody can buy there. It means nothing in "test".
   */
  SITE_OPEN?: string;
  /**
   * Set to "off", it stops new subscriptions on the website after it has opened. Anything but "on" does,
   * so a typo can't keep selling. Subscribers still sign in, watch,
   * fix a payment, cancel and get refunds. Apple's sales are stopped in App Store Connect.
   */
  WEB_SALES?: string;
  /**
   * People who use it for free: email addresses with commas between them. A secret, because the
   * addresses are private. It counts only for an address its owner has proved: Gmail or Google Workspace
   * with Google, or the real address shared with Apple. One part that isn't an address makes the whole
   * list count for nobody.
   */
  FREE_PEOPLE?: string;
  /**
   * People who can sign in before the website opens and pay like anyone else, to try subscribing on
   * iPhone. Written as FREE_PEOPLE is, and a secret for the same reason. Once open it
   * lets nobody in, but still keeps their sign-ins out of the count, so leave it set.
   */
  SIGN_IN_PEOPLE?: string;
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
  /** Whether the website is open to everyone. */
  open: boolean;
  /** Lower-case addresses, or null when the list is set and can't be read. */
  freePeople: ReadonlySet<string> | null;
  /** The same, for people who can sign in early but get nothing free. Empty once the website is open. */
  signInPeople: ReadonlySet<string> | null;
  /** The same list, also once the website is open. Their sign-ins aren't counted. */
  testers: ReadonlySet<string> | null;
  /** Whether the website sells new subscriptions. */
  selling: boolean;
  /** Whether this person may sign in. */
  welcomes: (who: Pick<Identity, "email" | "trustedEmail">) => boolean;
}

const ADDRESS = /^[^\s@,;<>"']+@[^\s@,;<>"'.]+(?:\.[^\s@,;<>"'.]+)+$/;
function readPeople(list = ""): ReadonlySet<string> | null {
  if (!list.trim()) return new Set();
  const people = list.toLowerCase().split(",").map((p) => p.trim());
  return people.every((p) => ADDRESS.test(p)) ? new Set(people) : null;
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
  const open = mode === "test" || env.SITE_OPEN === "on";
  const freePeople = readPeople(env.FREE_PEOPLE);
  const testers = readPeople(env.SIGN_IN_PEOPLE);
  const signInPeople = open ? new Set<string>() : testers;
  const welcomes = ({ email, trustedEmail }: Pick<Identity, "email" | "trustedEmail">) => mode === "test"
    ? people.has("*") || (email !== null && people.has(email))
    : open || (!!trustedEmail && [freePeople, signInPeople].some((list) => list?.has(trustedEmail.toLowerCase())));
  return { mode, db: env.ACCOUNTS, secret: env.ACCOUNTS_SECRET, google, apple, open, selling: open && (env.WEB_SALES || "on") === "on", freePeople, signInPeople, testers, welcomes };
}
