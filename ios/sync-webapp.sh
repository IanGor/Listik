#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="$ROOT/ios/ListikPencil.swiftpm/Sources/Resources/WebApp"

rm -rf "$TARGET"
mkdir -p "$TARGET"
cp -R "$ROOT/dist/." "$TARGET/"

echo "Synced dist/ -> $TARGET"
