#!/usr/bin/env node
// Bumps the iPhone app version: MARKETING_VERSION in
// ios/TinyTransit.xcodeproj/project.pbxproj, the single source of truth for the
// version TestFlight shows. Every build configuration (app, widget extension,
// tests) carries the same value; the script refuses to run if they disagree.
// The same scheme as Showbook's and Vacation Price Tracker's
// scripts/bump-mobile-version.mjs (Showbook decision D25), ported from an Expo
// app.config.ts to an Xcode project.
//
//   node scripts/bump-mobile-version.mjs --type patch|minor|major [--floor X.Y.Z]
//   node scripts/bump-mobile-version.mjs --print
//
// --type:  the bump to apply. While the major version is 0 (the beta line),
//          `major` is mapped to `minor`: the 1.0.0 jump is a deliberate manual
//          act, never an automated one.
// --floor: base the bump on max(file version, floor). The release workflow
//          passes the highest `mobile-v*` tag here so a queued run whose
//          checkout predates the previous run's bump commit can't re-issue an
//          already-used version.
// --print: print the current version and exit without writing.
//
// Prints the resulting version to stdout (and nothing else), so callers can do
// NEW=$(node scripts/bump-mobile-version.mjs --type patch).
//
// BUMP_MOBILE_PROJECT_PATH overrides the project file (the tests use it).

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_PATH =
  process.env.BUMP_MOBILE_PROJECT_PATH ||
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "ios/TinyTransit.xcodeproj/project.pbxproj",
  );

// One `MARKETING_VERSION = 0.1.0;` line per build configuration.
const VERSION_RE = /(\n\s*MARKETING_VERSION = )([^;\n]+)(;)/g;

function fail(msg) {
  console.error(`[bump-mobile-version] ${msg}`);
  process.exit(1);
}

function parseVersion(s) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (!m) fail(`not a MAJOR.MINOR.PATCH version: '${s}'`);
  return m.slice(1).map(Number);
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

const args = process.argv.slice(2);
function flagValue(name) {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

const source = readFileSync(PROJECT_PATH, "utf8");
const found = [...source.matchAll(VERSION_RE)].map((m) => m[2].trim().replace(/^"(.*)"$/, "$1"));
if (found.length === 0) {
  fail(`no MARKETING_VERSION in ${PROJECT_PATH}: update VERSION_RE if the project format changed`);
}
const distinct = [...new Set(found)];
if (distinct.length !== 1) {
  fail(
    `MARKETING_VERSION differs between build configurations (${distinct.join(", ")}); ` +
      `the app and the widget extension must match, so set them all to one version first`,
  );
}
const current = parseVersion(distinct[0]);

if (args.includes("--print")) {
  console.log(current.join("."));
  process.exit(0);
}

const type = flagValue("--type");
if (!["patch", "minor", "major"].includes(type ?? "")) {
  fail(`--type must be patch, minor, or major (got '${type}')`);
}

const floorArg = flagValue("--floor");
let base = current;
if (floorArg) {
  const floor = parseVersion(floorArg);
  if (compareVersions(floor, base) > 0) base = floor;
}

// Pre-1.0 (the beta line): breaking changes bump minor, not major.
const effectiveType = type === "major" && base[0] === 0 ? "minor" : type;

const next =
  effectiveType === "major"
    ? [base[0] + 1, 0, 0]
    : effectiveType === "minor"
      ? [base[0], base[1] + 1, 0]
      : [base[0], base[1], base[2] + 1];

const nextStr = next.join(".");
writeFileSync(PROJECT_PATH, source.replace(VERSION_RE, `$1${nextStr}$3`), "utf8");
console.log(nextStr);
