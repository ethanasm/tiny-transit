import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(new URL("../public/design.css", import.meta.url), "utf8");
/** The custom properties of the rule that starts with `selector`. */
const values = (selector: string) =>
  Object.fromEntries([...css.slice(css.indexOf(`${selector} {`)).split("}")[0]!.matchAll(/(--[\w-]+): ([^;]+);/g)].map((m) => [m[1], m[2]]));

it("has the same night for the map's clock and for the system's setting", () => {
  const night = values("body[data-night], .night");
  expect(Object.keys(night).length).toBeGreaterThan(10);
  expect(values(".auto-night")).toEqual(night);
});

it("has a day value for every night one", () => {
  expect(Object.keys(values(":root, .day"))).toEqual(expect.arrayContaining(Object.keys(values("body[data-night], .night"))));
});
