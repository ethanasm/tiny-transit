import { expect, it } from "vitest";
import type { MapManifest } from "@tms/shared";
import manifest from "@tms/shared/fixtures/manifest.sample.json";
import { aligned } from "./style";

it("only accepts a separate tile tree aligned to the same projected map", () => {
  const base = manifest as unknown as MapManifest;
  const art = structuredClone(base);
  for (const level of art.levels) level.path = level.path.replace("map/", "lidar/");
  expect(aligned(art, base)).toBe(true);
  expect(aligned(base, base)).toBe(false);
  expect(aligned({ ...art, levels: [] }, base)).toBe(false);
  expect(aligned({ ...art, width: art.width + 1 }, base)).toBe(false);
  expect(aligned({ ...art, origin: { ...art.origin, lat: 0 } }, base)).toBe(false);
  expect(aligned({ ...art, georef: [...art.georef.slice(0, 5), 123] as MapManifest["georef"] }, base)).toBe(false);
  art.levels[0]!.scale /= 2;
  expect(aligned(art, base)).toBe(false);
});
