// Writes shared/fixtures/golden/*.json from the TypeScript logic. Run with `npm run golden`
// after changing trip options, projection, freshness, placement or the motion engine, then run the
// iOS tests.
import { mkdirSync, writeFileSync } from "node:fs";
import { GOLDEN_DIR, buildGolden, serialise } from "./golden";

mkdirSync(GOLDEN_DIR, { recursive: true });
for (const [name, data] of Object.entries(buildGolden())) {
  writeFileSync(new URL(name, GOLDEN_DIR), serialise(data));
  console.log(`wrote shared/fixtures/golden/${name}`);
}
