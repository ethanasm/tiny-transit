# iPad pictures of the departures widget (temporary, never merged)

From a clean worktree of this branch, on a Mac. `/tmp/kit` is a copy of this folder, `OUT` is where pictures go.

1. Worktree only, never committed: in `ios/TinyTransit/Account/Vault.swift`, put `if !query.isEmpty { return "shots" }` as the first line of `token`'s `get`,
   and give `ios/TinyTransitWidgets/Info.plist` `NSAppTransportSecurity: {NSAllowsLocalNetworking: true}`.
2. Build Debug for the simulator with `CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= TARGETED_DEVICE_FAMILY=1,2`.
3. `python3 /tmp/kit/serve.py 8787 > "$OUT/serve.log" 2>&1 &`
4. On a new simulator: install the app, `simctl privacy <id> grant location me.ethanasm.tinytransit`, `simctl location <id> set 37.7716,-122.4335`, and
   `simctl spawn <id> defaults write me.ethanasm.tinytransit <key> <value>` for `home phone`, `baseURL http://localhost:8787`, `allSF 1`, `mapLighting day`.
5. Run `PadWidgetShots` (one UI test target, in order) with `TEST_RUNNER_OUT` as its folder:
   - iPad Pro 11-inch: `testW1Setup`, `testW2HomeScreen`, `testW3NightAndLarge`
   - iPad mini: `testW1Setup`, `testW2HomeScreen`
