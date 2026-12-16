#!/bin/sh
# Xcode build phase: copies the map tiles and the corridor data into the app bundle, so they are
# not duplicated in git. The map keeps the paths in its manifest.
set -eu
REPO="${SRCROOT}/.."
DEST="${TARGET_BUILD_DIR:?}/${UNLOCALIZED_RESOURCES_FOLDER_PATH:?}"
mkdir -p "$DEST/Data"
if [ "${CONFIGURATION:-}" = Debug ]; then
  rsync -a --delete "$REPO/web/public/map/" "$DEST/map/"
  if [ -f "$REPO/web/public/lidar/manifest.json" ]; then
    rsync -a --delete "$REPO/web/public/lidar/" "$DEST/lidar/"
  elif [ -d "$DEST/lidar" ]; then
    rm -rf "$DEST/lidar"
  fi
else
  # Release (including TestFlight) has no Classic tiles, masks or fallbacks.
  /usr/bin/python3 "$SRCROOT/scripts/copy-release-map.py" "$REPO/web/public/lidar" "$DEST"
fi
cp "$REPO/shared/data/static.json" "$DEST/Data/static.json"
cp "$REPO/shared/fixtures/snapshot.recorded.json" "$DEST/Data/snapshot.recorded.json"
cp "$REPO/shared/fixtures/static.sample.json" "$DEST/Data/static.sample.json"
cp "$REPO/shared/fixtures/snapshot.sample.json" "$DEST/Data/snapshot.sample.json"
cp "$REPO/shared/data/market-streets.json" "$DEST/Data/market-streets.json"
cp "$REPO/shared/data/market-stations.json" "$DEST/Data/market-stations.json"
