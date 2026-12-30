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

/** The short-lived ES256 token Apple takes as a client secret. */
export async function appleClientSecret(
  apple: { teamId: string; keyId: string; privateKey: string },
  clientId: string,
  now: number,
): Promise<string> {
  const pem = apple.privateKey.replaceAll("\\n", "\n").replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, "");
  const key = await crypto.subtle.importKey("pkcs8", fromBase64(pem), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const part = (value: object) => base64url(encoder.encode(JSON.stringify(value)));
  const body = `${part({ alg: "ES256", kid: apple.keyId })}.${part({
    iss: apple.teamId,
    iat: now,
    exp: now + 600,
    aud: "https://appleid.apple.com",
    sub: clientId,
  })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(body));
  return `${body}.${base64url(signature)}`;
}
