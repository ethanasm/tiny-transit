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

describe("testflight.yml: choosing the version", () => {
  const PROJECT = "ios/TinyTransit.xcodeproj/project.pbxproj";
  const BUMP = stepScript("Bump the version");
  const versions = (...list) => list.map((v) => `\n\t\tMARKETING_VERSION = ${v};`).join("") + "\n";
  let remote;

  /** Runs the release job's bump step for `sha`, as a CI-triggered run, and returns the version it ships. */
  function ship(sha = "main", env = {}) {
    git("push", "-q", "--tags", "origin", "main");
    git("checkout", "-q", "--detach", sha);
    const output = join(dir, ".git", "output");
    writeFileSync(output, "");
    execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", BUMP], {
      cwd: dir,
      stdio: "pipe",
      env: {
        ...process.env,
        BUMP_INPUT: "auto",
        DRY_RUN: "false",
        PROJECT,
        GITHUB_EVENT_NAME: "workflow_run",
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: join(dir, ".git", "summary"),
        RUNNER_TEMP: join(dir, ".git"),
        ...env,
      },
    });
    const out = readFileSync(output, "utf8");
    const version = /^version=(.*)$/m.exec(out)?.[1];
    if (version) {
      // The tag is on the remote and names the commit that gets built.
      const tagged = git("ls-remote", "origin", `refs/tags/mobile-v${version}`).split("\t")[0];
      expect(tagged).toBe(/^sha=(.*)$/m.exec(out)[1]);
    }
    git("checkout", "-q", "-B", "main", "origin/main");
    return version;
  }

  beforeEach(() => {
    remote = mkdtempSync(join(tmpdir(), "testflight-remote-"));
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    git("remote", "add", "origin", remote);
    commit("scripts/bump-mobile-version.mjs", readFileSync(join(ROOT, "scripts/bump-mobile-version.mjs"), "utf8"));
    commit(PROJECT, versions("0.10.0", "0.10.0"));
    git("tag", "mobile-v0.10.0");
  });
  afterEach(() => rmSync(remote, { recursive: true, force: true }));

  it("bumps for an app change that a later merge releases, and only once", () => {
    commit("ios/App.swift", "changed");
    commit("tools/check.ts");
    expect(ship()).toBe("0.10.1");
    commit("tools/other.ts");
    expect(release()).toBe("release=false");
  });

  it("ships a hand-set version as-is when a later merge triggers the release", () => {
    commit(PROJECT, versions("1.0.0", "1.0.0"));
    commit("tools/check.ts");
    expect(ship()).toBe("1.0.0");
  });

  it("ships a hand-set version as-is when an earlier merge's run gets there first", () => {
    commit("ios/App.swift", "changed");
    const earlier = git("rev-parse", "HEAD");
    commit(PROJECT, versions("1.0.0", "1.0.0"));
    expect(ship(earlier)).toBe("1.0.0");
    expect(release()).toBe("release=false");
  });

  it("still bumps when a new target adds version lines without changing the version", () => {
    commit(PROJECT, versions("0.10.0", "0.10.0", "0.10.0"));
    expect(ship()).toBe("0.10.1");
  });

  it("bumps from the last tag when the version was lowered", () => {
    commit(PROJECT, versions("0.9.0", "0.9.0"));
    expect(ship()).toBe("0.10.1");
  });
});

describe("the App Group", () => {
  const ios = (path) => readFileSync(new URL(`../../ios/${path}`, import.meta.url), "utf8");
  const group = ios("Shared/WidgetStore.swift").match(/static let group = "([^"]+)"/)[1];

  it.each(["TinyTransit", "TinyTransitWidgets"])("is the one in %s's entitlements, which Xcode signs it with", (target) => {
    expect(ios(`${target}.entitlements`)).toContain(`<string>${group}</string>`);
    expect(ios("TinyTransit.xcodeproj/project.pbxproj").match(new RegExp(`CODE_SIGN_ENTITLEMENTS = ${target}\\.entitlements;`, "g"))).toHaveLength(2);
  });
});
