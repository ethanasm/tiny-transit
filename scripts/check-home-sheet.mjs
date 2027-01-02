// node scripts/check-home-sheet.mjs < log.txt
// The screenshot kit from #328 uploads images even when testH1Home fails.
// Read one device's xcodebuild transcript, never the upload job's exit code.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const lines = readFileSync(0, "utf8").split(/\r?\n/);
const home = /Test Case '-\[Shots\.Shots testH1Home\]' (\w+)/;
const cases = lines.flatMap((line, i) => home.test(line) ? [i] : []);
assert.equal(cases.length, 2, "Expected one complete testH1Home. Check for a missing test, truncation or retries.");
const [start, end] = cases;
assert.match(lines[start], /\]'.* started\./);
const steps = lines.slice(start + 1, end).filter(line => /SHOTS (home: |pressed)/.test(line));
const point = "(\\d+(?:\\.\\d+)?)";
function measure(index, pattern) {
  const match = steps[index]?.match(new RegExp("SHOTS " + pattern + "\\s*$"));
  assert.ok(match, "Missing or out-of-order measurement: " + pattern);
  return match.slice(1).map(Number);
}

assert.equal(steps.length, 4, "Expected pull, restore and two presses");
const [usual, low, height] = measure(0, `home: handle ${point} low ${point} of ${point}`);
const [back] = measure(1, "home: back " + point);
const [tall] = measure(2, "pressed: " + point);
const [second] = measure(3, "pressed again: " + point);
const threshold = height * 0.75;
console.log({ usual, low, back, tall, second, height });
assert.ok(usual < threshold && low > threshold && low < height, "List pull did not lower Home");
assert.ok(Math.abs(back - usual) <= 4, "Header drag did not restore Home");
assert.ok(tall > 0 && tall < back - 50, "First press did not expand Home");
assert.ok(second > threshold && second < height, `Second press landed at ${second}, expected below the ${threshold} pt line`);
assert.match(lines[end], /\]' passed /, "XCTest did not pass testH1Home");
