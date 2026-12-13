import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "bump-mobile-version.mjs");
const REAL_PROJECT = join(HERE, "..", "..", "ios/TinyTransit.xcodeproj/project.pbxproj");
const VERSION_LINE = /MARKETING_VERSION = ([^;]+);/g;

/** Runs `fn` on a temp copy of the real project file with every MARKETING_VERSION set to `version`. */
function withProject(version, fn) {
  const dir = mkdtempSync(join(tmpdir(), "bump-"));
  const path = join(dir, "project.pbxproj");
  const source = readFileSync(REAL_PROJECT, "utf8");
  writeFileSync(
    path,
    typeof version === "function" ? version(source) : source.replace(VERSION_LINE, `MARKETING_VERSION = ${version};`),
  );
  try {
    return fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function bump(path, args) {
  return execFileSync("node", [SCRIPT, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, BUMP_MOBILE_PROJECT_PATH: path },
  }).trim();
}

const versionsIn = (path) => [...readFileSync(path, "utf8").matchAll(VERSION_LINE)].map((m) => m[1]);

describe("bump-mobile-version", () => {
  it("reads 0.1.0 from the committed project, the same in every configuration", () => {
    const versions = versionsIn(REAL_PROJECT);
    expect(versions.length).toBeGreaterThanOrEqual(4);
    expect(new Set(versions)).toEqual(new Set([execFileSync("node", [SCRIPT, "--print"], { encoding: "utf8" }).trim()]));
  });

  it("--print returns the current version without writing", () => {
    withProject("0.3.2", (path) => {
      const before = readFileSync(path, "utf8");
      expect(bump(path, ["--print"])).toBe("0.3.2");
      expect(readFileSync(path, "utf8")).toBe(before);
    });
  });

  it("patch bump rewrites every configuration and touches nothing else", () => {
    withProject("0.3.2", (path) => {
      const before = readFileSync(path, "utf8");
      expect(bump(path, ["--type", "patch"])).toBe("0.3.3");
      const versions = versionsIn(path);
      expect(versions.every((v) => v === "0.3.3")).toBe(true);
      expect(readFileSync(path, "utf8")).toBe(before.replace(VERSION_LINE, "MARKETING_VERSION = 0.3.3;"));
    });
  });

  it("minor bump increments minor and zeroes patch", () => {
    withProject("0.3.2", (path) => expect(bump(path, ["--type", "minor"])).toBe("0.4.0"));
  });

  it("major bump maps to minor while pre-1.0", () => {
    withProject("0.3.2", (path) => expect(bump(path, ["--type", "major"])).toBe("0.4.0"));
  });

  it("major bump increments major once at or above 1.0", () => {
    withProject("1.4.2", (path) => expect(bump(path, ["--type", "major"])).toBe("2.0.0"));
  });

  it("--floor raises the base when the tag is ahead of the file", () => {
    withProject("0.3.2", (path) => expect(bump(path, ["--type", "patch", "--floor", "0.5.0"])).toBe("0.5.1"));
  });

  it("--floor below the file version is ignored", () => {
    withProject("0.3.2", (path) => expect(bump(path, ["--type", "patch", "--floor", "0.1.0"])).toBe("0.3.3"));
  });

  it("rejects an invalid --type", () => {
    withProject("0.3.2", (path) => expect(() => bump(path, ["--type", "bogus"])).toThrow());
  });

  it("rejects a two-part version such as 0.1", () => {
    withProject("0.1", (path) => expect(() => bump(path, ["--print"])).toThrow(/MAJOR\.MINOR\.PATCH/));
  });

  it("refuses when the app and the widget disagree", () => {
    let first = true;
    const mixed = (source) =>
      source.replace(VERSION_LINE, () => {
        const line = `MARKETING_VERSION = ${first ? "0.2.0" : "0.1.0"};`;
        first = false;
        return line;
      });
    withProject(mixed, (path) => {
      const before = readFileSync(path, "utf8");
      expect(() => bump(path, ["--type", "patch"])).toThrow(/differs between build configurations/);
      expect(readFileSync(path, "utf8")).toBe(before);
    });
  });
});
