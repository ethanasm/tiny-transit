// Records signed the way the App Store signs them, by a certificate chain made on the spot.
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";

const der = (tag: number, ...parts: Uint8Array[]) => {
  const body = Buffer.concat(parts);
  const length = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
};
const oid = (text: string) => {
  const [a, b, ...rest] = text.split(".").map(Number) as [number, number, ...number[]];
  const bytes = [a * 40 + b];
  for (const n of rest) {
    const groups = [n & 127];
    for (let v = n >> 7; v; v >>= 7) groups.unshift((v & 127) | 128);
    bytes.push(...groups);
  }
  return der(0x06, Buffer.from(bytes));
};
const name = (cn: string) => der(0x30, der(0x31, der(0x30, oid("2.5.4.3"), der(0x0c, Buffer.from(cn)))));
const time = (ms: number) => der(0x18, Buffer.from(new Date(ms).toISOString().replace(/[-:T]|\.\d+/g, "")));
const extension = (id: string, value: Uint8Array) => der(0x30, oid(id), der(0x04, value));

export const LEAF_MARK = "1.2.840.113635.100.6.11.1";
export const INTERMEDIATE_MARK = "1.2.840.113635.100.6.2.1";

interface Cert { der: Buffer; key: KeyObject; name: string }

function certificate(o: { name: string; curve?: string; ca: boolean; mark?: string; issuer?: Cert; from?: number; to?: number }): Cert {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: o.curve ?? "P-384" });
  const algorithm = der(0x30, oid("1.2.840.10045.4.3.2"));
  const body = der(0x30,
    der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, Buffer.from([1])), algorithm, name(o.issuer?.name ?? o.name),
    der(0x30, time(o.from ?? Date.UTC(2020, 0)), time(o.to ?? Date.UTC(2060, 0))), name(o.name), publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, der(0x30, extension("2.5.29.19", der(0x30, ...(o.ca ? [der(0x01, Buffer.from([255]))] : []))), ...(o.mark ? [extension(o.mark, der(0x05))] : []))));
  const signature = sign("sha256", body, o.issuer?.key ?? privateKey);
  return { der: der(0x30, body, algorithm, der(0x03, Buffer.from([0]), signature)), key: privateKey, name: o.name };
}

type Change = Partial<Parameters<typeof certificate>[0]>;

/** A signer, and the root to trust. Each part can be made wrong. */
export function appStore(change: { root?: Change; intermediate?: Change; leaf?: Change } = {}) {
  const root = certificate({ name: "Root", ca: true, ...change.root });
  const intermediate = certificate({ name: "Intermediate", ca: true, mark: INTERMEDIATE_MARK, issuer: root, ...change.intermediate });
  const leaf = certificate({ name: "Leaf", curve: "P-256", ca: false, mark: LEAF_MARK, issuer: intermediate, ...change.leaf });
  const x5c = [leaf, intermediate, root].map((c) => c.der.toString("base64"));
  return {
    root: root.der.toString("base64"),
    sign(payload: object, header: object = {}) {
      const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const text = `${part({ alg: "ES256", x5c, ...header })}.${part(payload)}`;
      return `${text}.${sign("sha256", Buffer.from(text), { key: leaf.key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
    },
  };
}
