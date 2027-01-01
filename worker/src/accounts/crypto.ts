// Random tokens, hashes and the encryption for what is kept or carried sealed, on the Web Crypto API.
const encoder = new TextEncoder();

export function base64url(bytes: Uint8Array | ArrayBuffer): string {
  let text = "";
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** 256 random bits. */
export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export const sha256 = async (text: string) => base64url(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

async function sealKey(secret: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode("tiny-transit accounts") },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function seal(secret: string, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealKey(secret), encoder.encode(text));
  return `${base64url(iv)}.${base64url(sealed)}`;
}

export async function unseal(secret: string, sealed: string): Promise<string> {
  const [iv, body] = sealed.split(".");
  const opened = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv ?? "") }, await sealKey(secret), fromBase64(body ?? ""));
  return new TextDecoder().decode(opened);
}

/** An ES256 token signed with one of the keys from Apple's developer account (the .p8 file, with real or escaped line breaks). */
export async function appleToken({ keyId, privateKey }: { keyId: string; privateKey: string }, claims: object): Promise<string> {
  const pem = privateKey.replaceAll("\\n", "\n").replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, "");
  const key = await crypto.subtle.importKey("pkcs8", fromBase64(pem), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const part = (value: object) => base64url(encoder.encode(JSON.stringify(value)));
  const body = `${part({ alg: "ES256", kid: keyId })}.${part(claims)}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(body));
  return `${body}.${base64url(signature)}`;
}

/** The short-lived token Apple takes as a client secret. */
export const appleClientSecret = (apple: { teamId: string; keyId: string; privateKey: string }, clientId: string, now: number): Promise<string> =>
  appleToken(apple, { iss: apple.teamId, iat: now, exp: now + 600, aud: "https://appleid.apple.com", sub: clientId });

const hmacKey = (secret: string) => crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

/** A keyed hash. `use` keeps one purpose's hashes from standing in for another's. */
export async function mac(secret: string, use: string, text: string): Promise<string> {
  return base64url(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(`${use}\n${text}`)));
}

/** Compared inside Web Crypto, in constant time. */
export async function macMatches(secret: string, use: string, text: string, given: string): Promise<boolean> {
  return signatureMatches(secret, `${use}\n${text}`, () => fromBase64(given));
}

/** A webhook's hex HMAC-SHA256, as Stripe and RevenueCat send it. */
export async function hexMacMatches(secret: string, text: string, given: string): Promise<boolean> {
  return signatureMatches(secret, text, () => {
    if (!/^[0-9a-f]{64}$/i.test(given)) throw new Error("not a signature");
    return Uint8Array.from(given.match(/../g)!, (pair) => parseInt(pair, 16));
  });
}

async function signatureMatches(secret: string, text: string, read: () => Uint8Array<ArrayBuffer>): Promise<boolean> {
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = read();
  } catch {
    return false;
  }
  return crypto.subtle.verify("HMAC", await hmacKey(secret), signature, encoder.encode(text));
}
