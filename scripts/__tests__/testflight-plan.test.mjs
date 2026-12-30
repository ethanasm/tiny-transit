import { execFileSync, spawnSync } from "node:child_process";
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
        TEST_COPY: "false",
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
    if (version && env.TEST_COPY !== "true") {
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

  describe("for the test copy", () => {
    const testCopy = { TEST_COPY: "true", GITHUB_EVENT_NAME: "workflow_dispatch" };

    it("builds the committed version, with no bump and no tag", () => {
      commit(PROJECT, versions("0.11.0", "0.11.0"));
      const before = git("rev-parse", "HEAD");
      expect(ship("main", testCopy)).toBe("0.11.0");
      expect(git("ls-remote", "origin", "refs/heads/main").split("\t")[0]).toBe(before);
      expect(git("ls-remote", "origin", "refs/tags/mobile-v0.11.0")).toBe("");
    });

    it("refuses from 1.0.0 on", () => {
      commit(PROJECT, versions("1.0.0", "1.0.0"));
      expect(() => ship("main", testCopy)).toThrow();
    });
  });
});

describe("testflight.yml: which server the app uses", () => {
  const CHECK = join(ROOT, "ios/scripts/check-server.sh");
  const CONFIG = readFileSync(join(ROOT, "ios/TinyTransit/Data/AppConfig.swift"), "utf8");
  const PROJECT = readFileSync(join(ROOT, "ios/TinyTransit.xcodeproj/project.pbxproj"), "utf8");
  const LIVE = /static let defaultBaseURL = URL\(string: "([^"]+)"/.exec(CONFIG)[1];
  const TEST = /#elseif TEST_COPY\n(?: *\/\/\/.*\n)* *static let baseURL = URL\(string: "([^"]+)"/.exec(CONFIG)[1];

  /** Runs the check on a made-up app whose binary holds these addresses. */
  function check(addresses, server, version) {
    const app = join(dir, "TinyTransit.app");
    mkdirSync(join(app, "Frameworks"), { recursive: true });
    writeFileSync(join(app, "TinyTransit"), Buffer.concat([Buffer.from([0xcf, 0xfa, 0, 0xff]), Buffer.from(addresses.join("\0")), Buffer.from([0, 0xfe])]));
    return spawnSync("bash", [CHECK, app, server, version], { encoding: "utf8" });
  }

  it("lets a normal build through", () => {
    expect(check([LIVE], "live", "1.0.0").status).toBe(0);
  });

  it("refuses 1.0.0, or any normal build, that could reach the test copy", () => {
    for (const version of ["1.0.0", "0.56.0"]) {
      const { status, stdout } = check([LIVE, TEST], "live", version);
      expect(status).toBe(1);
      expect(stdout).toContain("must not be uploaded");
    }
  });

  it("refuses when it can't find any address, so a changed address can't switch the check off", () => {
    expect(check([], "live", "1.0.0").status).toBe(1);
  });

  it("takes a test build below 1.0.0 only, and only if it uses the test copy", () => {
    expect(check([LIVE, TEST], "test", "0.56.0").status).toBe(0);
    expect(check([LIVE], "test", "0.56.0").status).toBe(1);
    expect(check([LIVE, TEST], "test", "1.0.0").status).toBe(1);
    expect(check([LIVE, TEST], "", "0.56.0").status).toBe(1);
  });

  it("checks every upload, after the archive and before the key is written", () => {
    const at = (text) => {
      expect(WORKFLOW.split(text)).toHaveLength(2);
      return WORKFLOW.indexOf(text);
    };
    const step = at("      - name: Check which server the app uses\n");
    expect(step).toBeGreaterThan(at("      - name: Archive\n"));
    expect(step).toBeLessThan(at("      - name: Write the App Store Connect key\n"));
    // No condition on it, and nothing that lets a failure pass.
    expect(WORKFLOW.slice(step).split("\n").slice(1, 3).join("\n")).toMatch(/^ {8}run: ios\/scripts\/check-server\.sh .*"\$SERVER" "\$VERSION"\n$/);
  });

  it("turns the test copy on only from the workflow's own choice", () => {
    expect(PROJECT).not.toContain("TEST_COPY");
    expect(PROJECT).not.toMatch(/TINY_TRANSIT_BUILD =/);
    expect(WORKFLOW.match(/TINY_TRANSIT_BUILD=TEST_COPY/g)).toHaveLength(1);
    expect(WORKFLOW).toContain("SERVER: ${{ inputs.test_copy && 'test' || 'live' }}");
  });
});
