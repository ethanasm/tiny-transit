#!/usr/bin/env bash
# Stops an app that talks to the wrong server from being uploaded.
#
#   check-server.sh <TinyTransit.app> live|test <version>
#
# A live build must not contain the private test copy's address anywhere. A test build must contain
# it, which also shows that the search works, and must stay below 1.0.0 so that App Store Connect
# can't offer it for the App Store version. AppConfig.swift has both addresses.
set -euo pipefail

app=$1 server=$2 version=$3
live=https://tiny-transit.ethanasm.me
test=https://tiny-transit-test.ethanasm.me
fail() { echo "::error::$1"; exit 1; }
has() { LC_ALL=C grep -rqF "$1" "$app"; }

[ -d "$app" ] || fail "There is no app at $app."
has "$live" || fail "The app doesn't contain $live, so this check can't tell which server it uses."
case "$server" in
  live)
    if has "${test#https://}"; then fail "This build can reach the private test copy, so it must not be uploaded."; fi
    ;;
  test)
    has "$test" || fail "This build was meant for the test copy but doesn't contain $test."
    case "$version" in
      0.*) ;;
      *) fail "Test copy builds stop at 1.0.0, and this one is $version." ;;
    esac
    ;;
  *) fail "The server must be live or test, not '$server'." ;;
esac
echo "Version $version uses the $server server."
