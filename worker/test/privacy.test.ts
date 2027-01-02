import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { DISPLAY_SECONDS } from "../src/board";
import { LINK_SECONDS } from "../src/share";
import { TRIP_SECONDS } from "../src/trip-push";

// The policy is a plain file, so nothing else notices when a limit moves away from what it promises. web/src/legal.test.ts has the rest.
it("the privacy policy says how long shared rides, trip updates and paired screens are kept", () => {
  const policy = readFileSync(new URL("../../web/public/privacy.html", import.meta.url), "utf8"), words = ["no", "one", "two", "three", "four"];
  expect(policy).toContain(`or after ${words[LINK_SECONDS / 3600]} hours. We delete`);
  // What ran out is deleted once an hour.
  expect(policy).toContain(`within about ${words[LINK_SECONDS / 3600 + 1]} hours of when you made the link`);
  expect(policy).toContain(`after ${words[TRIP_SECONDS / 3600]} hours at most`);
  expect(policy).toContain(`or ${DISPLAY_SECONDS / 86_400} days after the screen was last on`);
});
