#!/usr/bin/env node
// Lists the team's signing certificates through the App Store Connect API, read-only, for
// .github/workflows/testflight.yml (dispatch it with list_certificates). Prints each
// certificate's type, name, created and expiry dates and ID: never the key or a token.
//
// Env: ASC_API_KEY_P8 (the .p8 contents), ASC_API_KEY_ID, ASC_API_KEY_ISSUER_ID.

import { X509Certificate, createPrivateKey, sign } from "node:crypto";
import { appendFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://api.appstoreconnect.apple.com/v1/certificates";

export function token({ p8, keyId, issuerId }) {
  const b64url = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: "ES256", kid: keyId, typ: "JWT" });
  const body = b64url({ iss: issuerId, iat: now, exp: now + 600, aud: "appstoreconnect-v1" });
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), {
    key: createPrivateKey(p8),
    dsaEncoding: "ieee-p1363",
  });
  return `${head}.${body}.${sig.toString("base64url")}`;
}

function day(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "?" : d.toISOString().slice(0, 10);
}

export function describe(cert) {
  const a = cert.attributes ?? {};
  let created = "?";
  if (a.certificateContent) {
    try {
      created = day(new X509Certificate(Buffer.from(a.certificateContent, "base64")).validFrom);
    } catch {
      // Leave it unknown rather than fail the listing.
    }
  }
  return {
    type: a.certificateType ?? "?",
    name: a.name ?? "?",
    displayName: a.displayName ?? "?",
    created,
    expires: a.expirationDate ? day(a.expirationDate) : "?",
    id: cert.id,
  };
}

export function table(rows) {
  const lines = [
    "| Type | Name | Display name | Created | Expires | ID |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map((r) => `| ${r.type} | ${r.name} | ${r.displayName} | ${r.created} | ${r.expires} | ${r.id} |`),
  ];
  return lines.join("\n");
}

// Returns the exit code. env, fetch and output are injectable for the tests.
export async function main({
  env = process.env,
  fetchImpl = globalThis.fetch,
  out = (text) => console.log(text),
  err = (text) => console.error(text),
} = {}) {
  const p8 = env.ASC_API_KEY_P8;
  const keyId = env.ASC_API_KEY_ID;
  const issuerId = env.ASC_API_KEY_ISSUER_ID;
  if (!p8 || !keyId || !issuerId) {
    err("ASC_API_KEY_P8, ASC_API_KEY_ID and ASC_API_KEY_ISSUER_ID must all be set.");
    return 1;
  }
  const auth = `Bearer ${token({ p8, keyId, issuerId })}`;
  const rows = [];
  let url = `${API}?limit=200`;
  while (url) {
    const res = await fetchImpl(url, { headers: { Authorization: auth } });
    if (!res.ok) {
      // Apple's error body names the problem and never echoes the token.
      err(`App Store Connect answered ${res.status}: ${await res.text()}`);
      return 1;
    }
    const page = await res.json();
    rows.push(...page.data.map(describe));
    url = page.links?.next ?? null;
  }
  rows.sort((x, y) => x.type.localeCompare(y.type) || x.created.localeCompare(y.created));

  const counts = Object.entries(
    rows.reduce((acc, r) => ({ ...acc, [r.type]: (acc[r.type] ?? 0) + 1 }), {}),
  )
    .map(([t, n]) => `${t}: ${n}`)
    .join(", ");
  const text = `### Signing certificates (${rows.length})\n\n${counts || "none"}\n\n${table(rows)}\n`;
  out(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  return 0;
}

// Run only when executed directly. Compare real paths, so spaces and symlinks still match.
const invoked = process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href;
if (invoked === import.meta.url) {
  process.exitCode = await main();
}
