#!/bin/bash
# Usage: run.sh <checkout of the commit> <out folder>. Needs jq, and xcodegen or a Shots.xcodeproj beside it. Installs nothing.
set -uo pipefail
repo=$1 out=$2 kit=$(cd "$(dirname "$0")" && pwd) work=$(mktemp -d)
mkdir -p "$out"; cp -r "$kit" "$work/kit"
phone=$(xcrun simctl list devices available -j | jq -r '[.devices[][] | select(.name | test("^iPhone 1[6-8]"))][0].name')
# What CI runs: the app's build and its unit tests.
xcodebuild test -project "$repo/ios/TinyTransit.xcodeproj" -scheme TinyTransit -destination "platform=iOS Simulator,name=$phone" \
  -derivedDataPath "$work/app" CODE_SIGNING_ALLOWED=NO > "$out/unit.txt" 2>&1 || { grep -E "error:|failed|✘" "$out/unit.txt" | sort -u | head -60; }
app=$work/app/Build/Products/Debug-iphonesimulator/TinyTransit.app
test -d "$app" || { echo "the app didn't build"; exit 1; }
# A Mac without xcodegen brings its own Shots.xcodeproj, next to this file.
test -d "$work/kit/Shots.xcodeproj" || (cd "$work/kit" && xcodegen) || exit 1
python3 "$work/kit/serve.py" 8787 > "$out/serve.log" 2>&1 & server=$!
runtime=$(xcrun simctl list runtimes -j | jq -r '[.runtimes[] | select(.isAvailable and (.identifier | test("SimRuntime.iOS-")))] | last.identifier')
for device in "phone390 iPhone-16e" "small iPhone-SE-3rd-generation"; do
  set -- $device; mkdir -p "$out/$1"
  udid=$(xcrun simctl create "commutes-$1" "com.apple.CoreSimulator.SimDeviceType.$2" "$runtime") || { echo "no simulator $2"; continue; }
  xcrun simctl bootstatus "$udid" -b > /dev/null
  xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100
  xcrun simctl install "$udid" "$app"
  xcrun simctl privacy "$udid" grant location me.ethanasm.tinytransit
  xcrun simctl location "$udid" set 37.7716,-122.4335
  only=(-only-testing:Shots/Shots/testA1Save); [ "$1" = phone390 ] && only=()
  (cd "$work/kit" && TEST_RUNNER_OUT="$out/$1" xcodebuild test -project Shots.xcodeproj -scheme Shots ${only[@]+"${only[@]}"} -destination "id=$udid" \
    -derivedDataPath "$work/ui" CODE_SIGNING_ALLOWED=NO 2>&1 | tee "$out/$1/log.txt" | grep --line-buffered -E "SHOTS|error:|Test Case")
  xcrun simctl shutdown "$udid"; xcrun simctl delete "$udid"
done
kill $server; rm -rf "$work"
