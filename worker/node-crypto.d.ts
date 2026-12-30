// The one part of Node the Worker uses, through nodejs_compat. All of Node's types would clash with
// the Workers types; the tests' tsconfig has the real ones.
declare module "node:crypto" {
  export class X509Certificate {
    constructor(der: Uint8Array);
    readonly ca: boolean;
    readonly issuer: string;
    readonly subject: string;
    readonly validFrom: string;
    readonly validTo: string;
    readonly raw: Uint8Array;
    readonly publicKey: { export(options: { type: "spki"; format: "der" }): Uint8Array };
    verify(key: X509Certificate["publicKey"]): boolean;
  }
}
