import { X509Certificate, generateKeyPairSync, verify } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe as group, expect, it } from "vitest";
import { describe, main, table, token } from "../asc-certificates.mjs";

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
    // From the certificate, not today's date, so the test can't fail across midnight UTC.
    const notBefore = new X509Certificate(readFileSync(pem)).validFrom;
    expect(row.created).toBe(new Date(notBefore).toISOString().slice(0, 10));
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

  group("main", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const p8 = privateKey.export({ type: "pkcs8", format: "pem" });
    const env = { ASC_API_KEY_P8: p8, ASC_API_KEY_ID: "KEY123", ASC_API_KEY_ISSUER_ID: "issuer-1" };
    const cert = (id, type) => ({ id, attributes: { certificateType: type, name: `n-${id}`, displayName: "d" } });
    const ok = (body) => ({ ok: true, json: async () => body });
    const capture = () => {
      const lines = [];
      return { lines, out: (t) => lines.push(t), err: (t) => lines.push(t) };
    };

    it("refuses to run without all three secrets", async () => {
      const c = capture();
      const fetchImpl = () => { throw new Error("must not fetch"); };
      expect(await main({ env: { ASC_API_KEY_ID: "x" }, fetchImpl, ...c })).toBe(1);
      expect(c.lines.join("\n")).toMatch(/must all be set/);
    });

    it("follows pagination, counts by type and writes the run summary", async () => {
      const dir = mkdtempSync(join(tmpdir(), "asc-sum-"));
      const summary = join(dir, "summary.md");
      const urls = [];
      const fetchImpl = async (url, init) => {
        urls.push(url);
        expect(init.headers.Authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
        return url.includes("cursor=2")
          ? ok({ data: [cert("B", "DISTRIBUTION")], links: {} })
          : ok({ data: [cert("A", "DEVELOPMENT"), cert("C", "DEVELOPMENT")], links: { next: "https://api.appstoreconnect.apple.com/v1/certificates?cursor=2" } });
      };
      const c = capture();
      expect(await main({ env: { ...env, GITHUB_STEP_SUMMARY: summary }, fetchImpl, ...c })).toBe(0);
      expect(urls).toHaveLength(2);
      const text = c.lines.join("\n");
      expect(text).toContain("### Signing certificates (3)");
      expect(text).toContain("DEVELOPMENT: 2, DISTRIBUTION: 1");
      expect(readFileSync(summary, "utf8")).toBe(`${c.lines[0]}`);
      expect(text).not.toContain("PRIVATE KEY");
      expect(text).not.toContain("Bearer");
    });

    it("fails on an API error without printing the key or token", async () => {
      const fetchImpl = async () => ({ ok: false, status: 401, text: async () => "NOT_AUTHORIZED" });
      const c = capture();
      expect(await main({ env, fetchImpl, ...c })).toBe(1);
      const text = c.lines.join("\n");
      expect(text).toContain("401");
      expect(text).not.toContain("PRIVATE KEY");
      expect(text).not.toContain("Bearer");
    });
  });
});
