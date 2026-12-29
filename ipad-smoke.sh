#!/bin/bash
set -euo pipefail
xcodebuild -version
xcrun swiftc -version
arch=$(uname -m)
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
# Confirm the regression in 0.3.1 against the actual SwiftUI SDK.
cat > "$RUNNER_TEMP/Frame031.swift" <<'SWIFT'
import SwiftUI
@MainActor func originalLayout() -> some View {
    ScrollView(.horizontal) { Text("Listik") }.frame(maxWidth: 280, height: 34)
}
SWIFT
xcrun swiftc -typecheck -sdk "$sdk" -target "$arch-apple-ios17.0-simulator" "$RUNNER_TEMP/Frame031.swift" 2> "$RUNNER_TEMP/frame-error.txt" || cat "$RUNNER_TEMP/frame-error.txt"
app="$PWD/Listik.app"
id=app.listik.ipad.preview
mkdir -p "$app"
cat > "$app/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Listik</string>
<key>CFBundleIdentifier</key><string>$id</string>
<key>CFBundleName</key><string>Listik</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>5</string>
<key>CFBundleShortVersionString</key><string>0.3.2</string>
<key>MinimumOSVersion</key><string>17.0</string>
<key>UIDeviceFamily</key><array><integer>2</integer></array>
<key>UILaunchScreen</key><dict/>
<key>UIApplicationSceneManifest</key><dict><key>UIApplicationSupportsMultipleScenes</key><false/></dict>
</dict></plist>
PLIST
src=(Listik.swiftpm/*.swift)
files=()
for f in "${src[@]}"; do
  if [[ "$f" != */Package.swift ]]; then files+=("$f"); fi
done
xcrun swiftc -swift-version 5 -parse-as-library -module-name AppModule -sdk "$sdk" -target "$arch-apple-ios17.0-simulator" "${files[@]}" -o "$app/Listik" 2>&1 | tee build.log
codesign --force --sign - "$app"
xcrun simctl list devices available
device=$(xcrun simctl list devices available -j | python3 -c 'import json,sys
ds=[d for r,items in json.load(sys.stdin)["devices"].items() if "iOS-" in r for d in items if d["name"].startswith("iPad")]
print(max(ds,key=lambda d:("11-inch" in d["name"],"Pro" in d["name"],"M4" in d["name"]))["udid"])')
xcrun simctl bootstatus "$device" -b
xcrun simctl install "$device" "$app"
result=$(xcrun simctl launch "$device" "$id")
echo "$result"
sleep 12
xcrun simctl io "$device" screenshot launch.png
xcrun simctl spawn "$device" log show --last 20s --predicate 'process == "Listik"' > simulator.log || true
kill -0 "${result##* }"
