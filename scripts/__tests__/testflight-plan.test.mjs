import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOW = readFileSync(join(ROOT, ".github/workflows/testflight.yml"), "utf8");
const COPY_SCRIPT = readFileSync(join(ROOT, "ios/scripts/copy-bundle-data.sh"), "utf8");

/** The bash of the named workflow step's `run: |` block. */
function stepScript(name) {
  const step = WORKFLOW.split(`      - name: ${name}\n`)[1];
  const body = step.split("        run: |\n")[1].split("\n");
  const end = body.findIndex((line) => line !== "" && !line.startsWith("          "));
  return body.slice(0, end).map((line) => line.slice(10)).join("\n");
}

const DETECT = stepScript("Detect app changes");

let dir;
const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

function commit(path, text = path) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
  git("add", "-A");
  git("commit", "-q", "-m", `change ${path}`);
}

/** Runs the plan step on the checked-out commit and returns its `release` output. */
function release(event = "workflow_run") {
  const output = join(dir, ".git", "output");
  writeFileSync(output, "");
  execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", DETECT], {
    cwd: dir,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: event,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: join(dir, ".git", "summary"),
    },
  });
  return readFileSync(output, "utf8").trim();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "testflight-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "test");
  git("config", "user.email", "test@example.com");
  git("config", "commit.gpgsign", "false");
  commit("ios/App.swift", "released");
  git("tag", "mobile-v0.9.0");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("testflight.yml: deciding whether to release", () => {
  it("releases an app change whose own CI run was replaced by a later merge's", () => {
    commit("ios/App.swift", "changed");
    commit("tools/check.ts");
    expect(release()).toBe("release=true");
  });

  it("does not release when only other files changed since the last tag", () => {
    commit("tools/check.ts");
    commit("web/src/main.ts");
    expect(release()).toBe("release=false");
  });

  it("does not release a commit that is already in a newer release", () => {
    commit("ios/App.swift", "changed");
    const late = git("rev-parse", "HEAD");
    commit("ios/App.swift", "changed again");
    git("tag", "mobile-v0.10.0"); // the highest by version, not by text
    git("checkout", "-q", late);
    expect(release()).toBe("release=false");
  });

  it("releases when there is no tag yet, and always when run by hand", () => {
    expect(release("workflow_dispatch")).toBe("release=true");
    git("tag", "-d", "mobile-v0.9.0");
    expect(release()).toBe("release=true");
  });

  const bundled = [...COPY_SCRIPT.matchAll(/\$REPO\/(shared\/[^"]+)"/g)].map((m) => m[1]);
  it("finds the bundled files in copy-bundle-data.sh", () => {
    expect(bundled).toContain("shared/data/city-planner.js");
  });
  it.each(bundled)("releases when only %s changed", (path) => {
    commit(path);
    expect(release()).toBe("release=true");
  });
});

describe("testflight.yml: a version set by hand", () => {
  // The release job's own check, run up to the point where it has picked a bump.
  const PROJECT = "ios/TinyTransit.xcodeproj/project.pbxproj";
  const check = stepScript("Bump the version").match(/^if \[ "\$bump" != none \] &&[\s\S]*?^fi$/m)[0];
  const bump = () =>
    execFileSync(
      "bash",
      ["--noprofile", "--norc", "-euo", "pipefail", "-c", `last_tag=mobile-v0.10.0; bump=auto\n${check}\necho "$bump"`],
      { cwd: dir, encoding: "utf8", env: { ...process.env, PROJECT } },
    )
      .trim()
      .split("\n")
      .pop();

  beforeEach(() => {
    commit(PROJECT, "\t\tMARKETING_VERSION = 0.10.0;\n");
    git("tag", "mobile-v0.10.0");
  });

  it("ships as-is even when a later merge triggers the release", () => {
    commit(PROJECT, "\t\tMARKETING_VERSION = 1.0.0;\n");
    commit("tools/check.ts");
    expect(bump()).toBe("none");
  });

  it("leaves the automatic bump alone when nobody edited the version", () => {
    commit("ios/App.swift", "changed");
    expect(bump()).toBe("auto");
  });
});
