import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GOLDEN_DIR, buildGolden, serialise } from "./golden";

describe("golden files for the iOS app", () => {
  for (const [name, data] of Object.entries(buildGolden())) {
    it(`${name} matches the TypeScript (run npm run golden if not)`, () => {
      const file = new URL(name, GOLDEN_DIR);
      expect(existsSync(file), `shared/fixtures/golden/${name} is missing: run npm run golden`).toBe(true);
      const onDisk = readFileSync(file, "utf8");
      expect(onDisk === serialise(data), `shared/fixtures/golden/${name} is stale: run npm run golden`).toBe(true);
    });
  }
});
