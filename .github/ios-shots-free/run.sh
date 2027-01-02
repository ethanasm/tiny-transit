#!/bin/bash
# Usage: run.sh <checkout of the commit> <out folder> [test names, such as F11Located]. The free map's own pictures and checks, on one iPhone.
# With DEVICE=pad it is an iPad: for G3Pad. Run it after
# ../ios-shots/run.sh, which has the unit tests. Needs jq, and xcodegen or a Shots.xcodeproj beside it. Installs nothing.
set -uo pipefail
repo=$1 out=$2; shift 2; kit=$(cd "$(dirname "$0")" && pwd) work=$(mktemp -d)
mkdir -p "$out"; cp -r "$kit" "$work/kit"
xcodebuild build -project "$repo/ios/TinyTransit.xcodeproj" -scheme TinyTransit -destination "generic/platform=iOS Simulator" \
  -derivedDataPath "$work/app" CODE_SIGNING_ALLOWED=NO > "$out/build.txt" 2>&1 || grep "error:" "$out/build.txt" | sort -u | head -40
app=$work/app/Build/Products/Debug-iphonesimulator/TinyTransit.app
test -d "$app" || { echo "the app didn't build"; exit 1; }
test -d "$work/kit/Shots.xcodeproj" || (cd "$work/kit" && xcodegen) || exit 1
python3 "$work/kit/serve.py" 8787 > "$out/serve.log" 2>&1 & server=$!
runtime=$(xcrun simctl list runtimes -j | jq -r '[.runtimes[] | select(.isAvailable and (.identifier | test("SimRuntime.iOS-")))] | last.identifier')
type=iPhone-16e; [ "${DEVICE:-}" = pad ] && type=$(xcrun simctl list devicetypes -j | jq -r '[.devicetypes[] | select(.name | test("^iPad Air 11"))] | last.identifier | sub(".*\\."; "")')
udid=$(xcrun simctl create free-map "com.apple.CoreSimulator.SimDeviceType.$type" "$runtime") || { kill $server; exit 1; }
xcrun simctl bootstatus "$udid" -b > /dev/null
xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100
xcrun simctl install "$udid" "$app"
xcrun simctl privacy "$udid" grant location me.ethanasm.tinytransit
xcrun simctl location "$udid" set 37.7716,-122.4335
[ $# -gt 0 ] || set -- F1Flow F2Follow F3Station F8Who F10Ends F11Located F12Trip
only=(); for t in "$@"; do only+=("-only-testing:Shots/Shots/test$t"); done
(cd "$work/kit" && TEST_RUNNER_OUT="$out" xcodebuild test -project Shots.xcodeproj -scheme Shots "${only[@]}" -destination "id=$udid" \
  -derivedDataPath "$work/ui" CODE_SIGNING_ALLOWED=NO 2>&1 | tee "$out/log.txt" | grep --line-buffered -E "SHOTS|error:|Test Case")
xcrun simctl shutdown "$udid"; xcrun simctl delete "$udid"
kill $server; rm -rf "$work"
