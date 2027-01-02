import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const file = fileURLToPath(new URL("../check-home-sheet.mjs", import.meta.url));
const check = input => spawnSync(process.execPath, [file], { input, encoding: "utf8" });
const log = `Test Case '-[Shots.Shots testH1Home]' started.
2027-01-02T10:43:32Z SHOTS home: handle 363.0 low 754.0 of 844.0
SHOTS home: back 363.0
SHOTS pressed: 291.0
SHOTS pressed again: 754.0
SHOTS home-night: back 363.0
Test Case '-[Shots.Shots testH1Home]' passed (116.055 seconds).
`;

it("accepts a complete Home cycle", () => {
  expect(check(log).status).toBe(0);
});

it("rejects the wrong height even with a passing footer and a later stop that lowered", () => {
  const result = check(log.replace("again: 754", "again: 386") + "SHOTS way pressed: 720.0\n");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Second press landed at 386");
});

it.each([
  ["upload alone", "Uploaded group-shots"],
  ["missing press", log.replace("pressed again", "missing")],
  ["retry", log.replace("passed", "failed") + log],
  ["another assertion failed", log.replace("passed", "failed")],
  ["failed restore", log.replace("back 363", "back 754")],
  ["missed expansion", log.replace("291", "363")],
])("rejects %s", (_, transcript) => {
  expect(check(transcript).status).toBe(1);
});
