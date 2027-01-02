#!/bin/bash
# Usage: run.sh <checkout of the commit> <out folder> [first|rest]. "first" is the unit tests and the iPhone 16e, "rest" the others. Needs jq, and xcodegen or a Shots.xcodeproj beside it. Installs nothing.
set -uo pipefail
repo=$1 out=$2 part=${3:-all} kit=$(cd "$(dirname "$0")" && pwd) work=$(mktemp -d)
mkdir -p "$out"; cp -r "$kit" "$work/kit"
phone=$(xcrun simctl list devices available -j | jq -r '[.devices[][] | select(.name | test("^iPhone 1[6-8]"))][0].name')
# What CI runs: the app's build and its unit tests.
verb=test; [ "$part" = rest ] && verb=build
xcodebuild $verb -project "$repo/ios/TinyTransit.xcodeproj" -scheme TinyTransit -destination "platform=iOS Simulator,name=$phone" \
  -derivedDataPath "$work/app" CODE_SIGNING_ALLOWED=NO > "$out/unit.txt" 2>&1 || { grep -E "error:|failed|✘" "$out/unit.txt" | sort -u | head -60; }
grep -E "Test run with|TEST (SUCC|FAIL)" "$out/unit.txt"
app=$work/app/Build/Products/Debug-iphonesimulator/TinyTransit.app
test -d "$app" || { echo "the app didn't build"; exit 1; }
# The iPad layout, for pictures only: the project itself stays iPhone-only.
[ "$part" = first ] || xcodebuild build -project "$repo/ios/TinyTransit.xcodeproj" -scheme TinyTransit -destination "generic/platform=iOS Simulator" TARGETED_DEVICE_FAMILY="1,2" \
  -derivedDataPath "$work/wide" CODE_SIGNING_ALLOWED=NO > "$out/wide.txt" 2>&1 || grep "error:" "$out/wide.txt" | sort -u | head
# A Mac without xcodegen brings its own Shots.xcodeproj, next to this file.
test -d "$work/kit/Shots.xcodeproj" || (cd "$work/kit" && xcodegen) || exit 1
python3 "$work/kit/serve.py" 8787 > "$out/serve.log" 2>&1 & server=$!
runtime=$(xcrun simctl list runtimes -j | jq -r '[.runtimes[] | select(.isAvailable and (.identifier | test("SimRuntime.iOS-")))] | last.identifier')
pad=$(xcrun simctl list devicetypes -j | jq -r '[.devicetypes[] | select(.name | test("^iPad Air 11"))] | last.identifier | sub(".*\\."; "")')
for device in "phone390 iPhone-16e C1Plan C2Time C3Empty C4Looks" "small iPhone-SE-3rd-generation C2Time" "pad $pad C5Wide"; do
  set -- $device; name=$1 type=$2; shift 2
  case $part-$name in first-small|first-pad|rest-phone390) continue;; esac
  mkdir -p "$out/$name"
  udid=$(xcrun simctl create "plan-$name" "com.apple.CoreSimulator.SimDeviceType.$type" "$runtime") || { echo "no simulator $type"; continue; }
  xcrun simctl bootstatus "$udid" -b > /dev/null
  xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100
  [ "$name" = pad ] && build=$work/wide || build=$work/app
  xcrun simctl install "$udid" "$build/Build/Products/Debug-iphonesimulator/TinyTransit.app"
  xcrun simctl privacy "$udid" grant location me.ethanasm.tinytransit
  xcrun simctl location "$udid" set 37.7716,-122.4335
  only=(); for t in "$@"; do only+=("-only-testing:Shots/Shots/test$t"); done
  family=(); [ "$name" = pad ] && family=(TARGETED_DEVICE_FAMILY="1,2")
  (cd "$work/kit" && TEST_RUNNER_OUT="$out/$name" xcodebuild test -project Shots.xcodeproj -scheme Shots "${only[@]}" -destination "id=$udid" \
    -derivedDataPath "$work/ui" ${family[@]+"${family[@]}"} CODE_SIGNING_ALLOWED=NO 2>&1 | tee "$out/$name/log.txt" | grep --line-buffered -E "SHOTS|error:|Test Case")
  xcrun simctl shutdown "$udid"; xcrun simctl delete "$udid"
done
kill $server; rm -rf "$work"
