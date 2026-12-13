import { generateKeyPairSync, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe as group, expect, it } from "vitest";
import { describe, table, token } from "../asc-certificates.mjs";

group("asc-certificates", () => {
  it("signs an ES256 token App Store Connect accepts the shape of", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const p8 = privateKey.export({ type: "pkcs8", format: "pem" });
    const jwt = token({ p8, keyId: "KEY123", issuerId: "issuer-1" });
    const [head, body, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(head, "base64url"))).toEqual({ alg: "ES256", kid: "KEY123", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(body, "base64url"));
    expect(claims.iss).toBe("issuer-1");
    expect(claims.aud).toBe("appstoreconnect-v1");
    expect(claims.exp - claims.iat).toBe(600);
    const ok = verify("sha256", Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"));
    expect(ok).toBe(true);
  });

  it("reads the created date from the certificate itself", () => {
    const dir = mkdtempSync(join(tmpdir(), "asc-cert-"));
    const pem = join(dir, "c.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
      "-keyout", join(dir, "k.pem"), "-out", pem, "-days", "365", "-subj", "/CN=test"], { stdio: "ignore" });
    const der = readFileSync(pem, "utf8").replace(/-----[^-]+-----|\s/g, "");
    const row = describe({
      id: "ABC",
      attributes: {
        certificateType: "DEVELOPMENT",
        name: "Created via API",
        displayName: "Created via API",
        expirationDate: "2027-12-13T10:00:00.000+00:00",
        certificateContent: der,
      },
    });
    expect(row).toMatchObject({ type: "DEVELOPMENT", name: "Created via API", expires: "2027-12-13", id: "ABC" });
    expect(row.created).toBe(new Date().toISOString().slice(0, 10));
  });

  it("leaves unknown fields as ? rather than failing", () => {
    expect(describe({ id: "X", attributes: { certificateContent: "not a cert" } })).toEqual({
      type: "?", name: "?", displayName: "?", created: "?", expires: "?", id: "X",
    });
  });

  it("renders a markdown table", () => {
    const out = table([{ type: "DISTRIBUTION", name: "n", displayName: "d", created: "2026-01-01", expires: "2027-01-01", id: "1" }]);
    expect(out.split("\n")).toEqual([
      "| Type | Name | Display name | Created | Expires | ID |",
      "| --- | --- | --- | --- | --- | --- |",
      "| DISTRIBUTION | n | d | 2026-01-01 | 2027-01-01 | 1 |",
    ]);
  });
});
