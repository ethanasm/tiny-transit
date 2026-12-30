#!/bin/bash
# usage: shots.sh <udid> <old .app> <new .app> <out folder>
set -u
cd "$(dirname "$0")"; udid=$1; out=$4
python3 serve.py 8787 >/dev/null 2>&1 & server=$!
trap 'kill $server' EXIT
xcrun simctl bootstatus "$udid" -b >/dev/null
xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100
xcodebuild build-for-testing -project Shots.xcodeproj -scheme Shots -destination "id=$udid" -derivedDataPath "$out/dd" CODE_SIGNING_ALLOWED=NO 2>&1 | grep -E "error:|TEST BUILD"
run() { # name app new
  [ -d "$2" ] || return
  mkdir -p "$out/$1"
  xcrun simctl uninstall "$udid" me.ethanasm.tinytransit; xcrun simctl install "$udid" "$2"
  xcrun simctl privacy "$udid" grant location me.ethanasm.tinytransit
  xcrun simctl location "$udid" set 37.7706,-122.4262
  TEST_RUNNER_OUT="$out/$1" TEST_RUNNER_NEW=$3 xcodebuild test-without-building -project Shots.xcodeproj -scheme Shots -destination "id=$udid" -derivedDataPath "$out/dd" ${ONLY:+-only-testing:Shots/Shots/$ONLY} 2>&1 | grep --line-buffered -E "SHOTS|error:|Test Case.*(failed|passed)"
}
run after "$3" 1
run before "$2" 0
xcrun simctl status_bar "$udid" clear
