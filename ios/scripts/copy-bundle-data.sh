#!/bin/sh
# Xcode build phase: copies the map tiles and the corridor data into the app bundle, so they are
# not duplicated in git. The map keeps the path the manifest's level templates use ("map/z0/...").
set -eu
REPO="${SRCROOT}/.."
DEST="${TARGET_BUILD_DIR:?}/${UNLOCALIZED_RESOURCES_FOLDER_PATH:?}"
mkdir -p "$DEST/map" "$DEST/Data"
rsync -a --delete "$REPO/web/public/map/" "$DEST/map/"
# Keep an incremental build from retaining a previously bundled alternate style.
if [ -f "$REPO/web/public/lidar/manifest.json" ]; then
  mkdir -p "$DEST/lidar"
  rsync -a --delete "$REPO/web/public/lidar/" "$DEST/lidar/"
elif [ -d "$DEST/lidar" ]; then
  rm -rf "$DEST/lidar"
fi
cp "$REPO/shared/data/static.json" "$DEST/Data/static.json"
cp "$REPO/shared/fixtures/snapshot.recorded.json" "$DEST/Data/snapshot.recorded.json"
cp "$REPO/shared/fixtures/static.sample.json" "$DEST/Data/static.sample.json"
cp "$REPO/shared/fixtures/snapshot.sample.json" "$DEST/Data/snapshot.sample.json"
cp "$REPO/shared/data/market-streets.json" "$DEST/Data/market-streets.json"
cp "$REPO/shared/data/market-stations.json" "$DEST/Data/market-stations.json"
