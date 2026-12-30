// Checks a purchase record signed by the App Store. Someone who subscribes on iPhone and never signs
// in has no account to look up, so the app sends the record Apple gave it.
import { X509Certificate } from "node:crypto";
import { BUNDLE_ID } from "../accounts/config";
import { fromBase64 } from "../accounts/crypto";
import { isOurProduct } from "./config";

/** Apple Root CA - G3, https://www.apple.com/certificateauthority/ */
export const APPLE_ROOT = "MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA==";
/** Object identifiers, in DER, that Apple puts only in the certificates it signs App Store records with. */
const LEAF_MARK = [0x06, 0x0a, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x63, 0x64, 0x06, 0x0b, 0x01];
const INTERMEDIATE_MARK = [0x06, 0x0a, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x63, 0x64, 0x06, 0x02, 0x01];
/** Allowed difference between Apple's clock and ours. */
const SKEW_MS = 300_000;
const MAX_LENGTH = 20_000;

export interface AppleSubscription {
  originalTransactionId: string;
  accessUntil: number;
}

const has = (raw: Uint8Array, mark: number[]) => {
  for (let i = 0; i + mark.length <= raw.length; i++) if (mark.every((byte, j) => raw[i + j] === byte)) return true;
  return false;
};

const json = (part: string | undefined) => JSON.parse(new TextDecoder().decode(fromBase64(part ?? ""))) as Record<string, unknown>;

/** The contents of a record the App Store signed. Throws when it didn't. */
export async function readSigned(jws: string, nowMs: number, root = APPLE_ROOT): Promise<Record<string, unknown>> {
  if (jws.length > MAX_LENGTH) throw new Error("too long");
  const [head, body, signature, ...rest] = jws.split(".");
  if (!head || !body || !signature || rest.length) throw new Error("not a signed record");
  const { alg, x5c } = json(head);
  if (alg !== "ES256" || !Array.isArray(x5c) || x5c.length !== 3 || !x5c.every((c) => typeof c === "string")) throw new Error("unexpected header");
  const leaf = new X509Certificate(fromBase64(x5c[0] as string));
  const intermediate = new X509Certificate(fromBase64(x5c[1] as string));
  // The root is ours, never the one that came with the record.
  const trusted = new X509Certificate(fromBase64(root));
  if (
    !intermediate.ca || intermediate.issuer !== trusted.subject || !intermediate.verify(trusted.publicKey) || !has(new Uint8Array(intermediate.raw), INTERMEDIATE_MARK) ||
    leaf.ca || leaf.issuer !== intermediate.subject || !leaf.verify(intermediate.publicKey) || !has(new Uint8Array(leaf.raw), LEAF_MARK)
  ) {
    throw new Error("not signed by the App Store");
  }
  const key = await crypto.subtle.importKey("spki", new Uint8Array(leaf.publicKey.export({ type: "spki", format: "der" })), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromBase64(signature), new TextEncoder().encode(`${head}.${body}`)))) throw new Error("bad signature");
  const payload = json(body);
  // A record is checked as of when it was signed: Apple's signing certificates are replaced while old records are still good.
  const signedAt = payload.signedDate;
  if (typeof signedAt !== "number" || signedAt > nowMs + SKEW_MS) throw new Error("bad date");
  for (const cert of [leaf, intermediate, trusted]) {
    if (signedAt < Date.parse(cert.validFrom) || signedAt > Date.parse(cert.validTo)) throw new Error("certificate out of date");
  }
  return payload;
}

/**
 * The subscription a transaction record proves, or null when it proves none now. `renewal` is the
 * matching renewal record, which carries Apple's grace period after a failed payment.
 */
export async function appleSubscription(transaction: string, renewal: string | null, now: number, root = APPLE_ROOT): Promise<AppleSubscription | null> {
  const t = await readSigned(transaction, now * 1000, root);
  // "Xcode" and "LocalTesting" records are signed on the developer's Mac and prove nothing.
  if (t.environment !== "Production" && t.environment !== "Sandbox") return null;
  if (t.bundleId !== BUNDLE_ID || typeof t.productId !== "string" || !isOurProduct(t.productId)) return null;
  if (typeof t.originalTransactionId !== "string" || typeof t.expiresDate !== "number" || t.revocationDate) return null;
  let until = t.expiresDate;
  if (renewal) {
    const r = await readSigned(renewal, now * 1000, root);
    if (r.originalTransactionId === t.originalTransactionId && r.environment === t.environment && typeof r.gracePeriodExpiresDate === "number") {
      until = Math.max(until, r.gracePeriodExpiresDate);
    }
  }
  const accessUntil = Math.floor(until / 1000);
  return accessUntil > now ? { originalTransactionId: t.originalTransactionId, accessUntil } : null;
}
