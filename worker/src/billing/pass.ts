// A pass opens the live data for an hour. It is signed and holds only its end time, so checking one
// on every request, twice every 15 seconds for each open map, needs no database.
import { mac, macMatches } from "../accounts/crypto";

export const PASS_SECONDS = 3_600;

/** Never longer than the access it stands for. */
export async function makePass(secret: string, accessUntil: number, now: number): Promise<{ pass: string; expiresAt: number }> {
  const expiresAt = Math.min(now + PASS_SECONDS, accessUntil);
  return { pass: `${expiresAt}.${await mac(secret, "pass", String(expiresAt))}`, expiresAt };
}

export async function passIsGood(secret: string, pass: string, now: number): Promise<boolean> {
  const [until, signature, ...rest] = pass.split(".");
  if (!until || !signature || rest.length || !/^\d{1,12}$/.test(until) || Number(until) <= now) return false;
  return macMatches(secret, "pass", until, signature);
}
