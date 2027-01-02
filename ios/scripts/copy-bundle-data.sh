#!/bin/sh
# Xcode build phase: copies the map tiles and the corridor data into the app bundle, so they are
# not duplicated in git. The map keeps the paths in its manifest.
set -eu
REPO="${SRCROOT}/.."
DEST="${TARGET_BUILD_DIR:?}/${UNLOCALIZED_RESOURCES_FOLDER_PATH:?}"
mkdir -p "$DEST/Data"
/usr/bin/python3 "$SRCROOT/scripts/copy-release-map.py" "$REPO/web/public/lidar" "$DEST"
cp "$REPO/shared/data/static.json" "$DEST/Data/static.json"
# Replay data is for local development and simulator screenshots only.
if [ "${CONFIGURATION:-}" = Debug ] || [ "${PLATFORM_NAME:-}" = iphonesimulator ]; then
  cp "$REPO/shared/fixtures/snapshot.recorded.json" "$DEST/Data/snapshot.recorded.json"
  cp "$REPO/shared/fixtures/static.sample.json" "$DEST/Data/static.sample.json"
  cp "$REPO/shared/fixtures/snapshot.sample.json" "$DEST/Data/snapshot.sample.json"
else
  rm -f "$DEST/Data/snapshot.recorded.json" "$DEST/Data/static.sample.json" "$DEST/Data/snapshot.sample.json"
fi
cp "$REPO/shared/data/market-streets.json" "$DEST/Data/market-streets.json"
cp "$REPO/shared/data/market-stations.json" "$DEST/Data/market-stations.json"
cp "$REPO/shared/data/city-stations.json" "$DEST/Data/city-stations.json"
cp "$REPO/shared/data/city-planner.js" "$DEST/Data/city-planner.js"
cp "$REPO/shared/data/city-timetable.json" "$DEST/Data/city-timetable.json"
cp "$REPO/shared/data/rail-timetable.json" "$DEST/Data/rail-timetable.json"
cp "$REPO/shared/data/stop-departures.js" "$DEST/Data/stop-departures.js"
cp "$REPO/shared/data/city-network.json" "$DEST/Data/city-network.json"
