// Accounts, the ways into them and their sessions, in D1.
import { randomToken, sha256 } from "./crypto";
import type { Database, Statement } from "./d1";
import type { Identity, Provider } from "./providers";

const DAY = 86_400;
export const SESSION_SECONDS = 90 * DAY;
/** A session in use is extended at most once a day, so reading the account rarely writes. */
const EXTEND_AFTER = DAY;

export interface Account {
  id: string;
  identities: { provider: Provider; email: string | null }[];
}

/** The second sign-in belongs to an account that can't be joined to this one. */
export class AccountsConflictError extends Error {}

export class AccountStore {
  constructor(private readonly db: Database) {}

  private async userFor(provider: Provider, subject: string): Promise<string | null> {
    return this.db.prepare("SELECT user_id FROM identities WHERE provider = ? AND subject = ?").bind(provider, subject).first<string>("user_id");
  }

  /**
   * The account for someone who has just signed in, made if they are new. Google and Apple giving
   * an email they both vouch for means the same person, so they share an account. Two sign-ins from
   * one provider never do: a work address given to someone new has a new subject there.
   */
  async signIn(who: Identity, sealedAppleToken: string | null, now: number): Promise<{ userId: string; created: boolean }> {
    const known = await this.userFor(who.provider, who.subject);
    const sameEmail = known || !who.trustedEmail
      ? null
      : await this.db.prepare(
        `SELECT user_id FROM identities AS other WHERE trusted_email = ?
         AND NOT EXISTS (SELECT 1 FROM identities WHERE user_id = other.user_id AND provider = ?)
         ORDER BY created_at LIMIT 1`,
      ).bind(who.trustedEmail, who.provider).first<string>("user_id");
    const existing = known ?? sameEmail;
    const userId = existing ?? crypto.randomUUID();
    try {
      await this.db.batch([
        ...(existing ? [] : [this.db.prepare("INSERT INTO users (id, created_at) VALUES (?, ?)").bind(userId, now)]),
        known ? this.updateIdentity(who) : this.addIdentity(who, userId, now),
        ...this.moveTrust(who),
        ...this.keepAppleToken(who, userId, sealedAppleToken),
      ]);
    } catch (err) {
      // Two first sign-ins at once: the other one made the account.
      const other = known ? null : await this.userFor(who.provider, who.subject);
      if (!other) throw err;
      return { userId: other, created: false };
    }
    return { userId, created: !existing };
  }

  /**
   * Adds a second way of signing in to the account in use. If that one already opens another account,
   * the two are joined: the person has just proved that both are theirs. `inUse` says whether an
   * account has anything to lose; two that do are never joined.
   */
  async connect(
    current: string,
    who: Identity,
    sealedAppleToken: string | null,
    now: number,
    inUse: (userId: string) => Promise<boolean>,
  ): Promise<string> {
    const other = await this.userFor(who.provider, who.subject);
    if (!other || other === current) {
      await this.db.batch([
        other ? this.updateIdentity(who) : this.addIdentity(who, current, now),
        ...this.moveTrust(who),
        ...this.keepAppleToken(who, current, sealedAppleToken),
      ]);
      return current;
    }
    const [currentUsed, otherUsed] = [await inUse(current), await inUse(other)];
    if (currentUsed && otherUsed) throw new AccountsConflictError();
    const [keep, drop] = currentUsed ? [current, other] : [other, current];
    await this.db.batch([
      this.db.prepare("UPDATE identities SET user_id = ? WHERE user_id = ?").bind(keep, drop),
      this.db.prepare("UPDATE apple_tokens SET user_id = ? WHERE user_id = ?").bind(keep, drop),
      this.db.prepare("UPDATE sessions SET user_id = ? WHERE user_id = ?").bind(keep, drop),
      this.db.prepare("DELETE FROM users WHERE id = ?").bind(drop),
      this.updateIdentity(who),
      ...this.moveTrust(who),
      ...this.keepAppleToken(who, keep, sealedAppleToken),
    ]);
    return keep;
  }

  private addIdentity(who: Identity, userId: string, now: number): Statement {
    return this.db.prepare("INSERT INTO identities (provider, subject, user_id, email, trusted_email, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(who.provider, who.subject, userId, who.email, who.trustedEmail ?? null, now);
  }

  /** The address to show survives a sign-in without one. The one to match on never outlives the provider's word. */
  private updateIdentity(who: Identity): Statement {
    if (who.trustedEmail === undefined) {
      return this.db.prepare("UPDATE identities SET email = COALESCE(?, email) WHERE provider = ? AND subject = ?").bind(who.email, who.provider, who.subject);
    }
    return this.db.prepare("UPDATE identities SET email = COALESCE(?, email), trusted_email = ? WHERE provider = ? AND subject = ?")
      .bind(who.email, who.trustedEmail, who.provider, who.subject);
  }

  /** A provider has one holder per address: once someone new has it, the last one's no longer counts. */
  private moveTrust(who: Identity): Statement[] {
    if (!who.trustedEmail) return [];
    return [this.db.prepare("UPDATE identities SET trusted_email = NULL WHERE provider = ? AND trusted_email = ? AND subject <> ?")
      .bind(who.provider, who.trustedEmail, who.subject)];
  }

  private keepAppleToken(who: Identity, userId: string, sealed: string | null): Statement[] {
    if (!who.appleToken || !sealed) return [];
    return [this.db.prepare(
      "INSERT INTO apple_tokens (subject, client_id, user_id, token) VALUES (?, ?, ?, ?) ON CONFLICT (subject, client_id) DO UPDATE SET user_id = excluded.user_id, token = excluded.token",
    ).bind(who.subject, who.appleToken.clientId, userId, sealed)];
  }

  async account(userId: string): Promise<Account | null> {
    const { results } = await this.db.prepare("SELECT provider, email FROM identities WHERE user_id = ? ORDER BY created_at, provider")
      .bind(userId).all<{ provider: Provider; email: string | null }>();
    return results.length ? { id: userId, identities: results } : null;
  }

  async appleTokens(userId: string): Promise<{ clientId: string; token: string }[]> {
    const { results } = await this.db.prepare("SELECT client_id AS clientId, token FROM apple_tokens WHERE user_id = ?")
      .bind(userId).all<{ clientId: string; token: string }>();
    return results;
  }

  /** Removes the account and everything hanging from it. */
  async remove(userId: string): Promise<void> {
    await this.db.batch(["apple_tokens", "sessions", "identities"].map((table) => this.db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(userId))
      .concat(this.db.prepare("DELETE FROM users WHERE id = ?").bind(userId)));
  }

  // ---------- sessions ----------

  /** A new session's token. Old sessions are cleared here, so no timer is needed. */
  async startSession(userId: string, now: number): Promise<string> {
    const token = randomToken();
    await this.db.batch([
      this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
      this.db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
        .bind(await sha256(token), userId, now, now + SESSION_SECONDS),
    ]);
    return token;
  }

  /** Whose session this is, and whether it was just extended, so its cookie should be too. */
  async session(token: string, now: number): Promise<{ userId: string; extended: boolean } | null> {
    const hash = await sha256(token);
    const row = await this.sessionRow(hash, now);
    if (!row) return null;
    const extended = row.expires_at < now + SESSION_SECONDS - EXTEND_AFTER;
    if (extended) await this.db.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").bind(now + SESSION_SECONDS, hash).run();
    return { userId: row.user_id, extended };
  }

  /** Whose session has this hash, while it lasts. */
  async sessionRow(hash: string, now: number): Promise<{ user_id: string; expires_at: number } | null> {
    return this.db.prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?").bind(hash, now).first();
  }

  async endSession(hash: string): Promise<void> {
    await this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
  }
}
