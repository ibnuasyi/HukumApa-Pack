#!/bin/bash
# Susun HukumApa.app dari hasil `cargo build --release` untuk macOS tanpa tauri-cli.
# Pakai: bungkus_mac.sh <berkas program> <folder keluaran>
set -euo pipefail
akar=$(cd "$(dirname "$0")/.." && pwd)
app="$2/HukumApa.app/Contents"
versi=$(sed -n 's/^version = "\(.*\)"/\1/p' "$akar/src-tauri/Cargo.toml" | head -1)
mkdir -p "$app/MacOS" "$app/Resources"
install -m 755 "$1" "$app/MacOS/HukumApa"
cp "$akar/src-tauri/icons/icon.icns" "$app/Resources/"
cp -R "$akar/src-tauri/paket" "$app/Resources/"
cat > "$app/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>HukumApa</string>
<key>CFBundleDisplayName</key><string>HukumApa</string>
<key>CFBundleIdentifier</key><string>id.hukumapa.perpustakaan</string>
<key>CFBundleExecutable</key><string>HukumApa</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$versi</string>
<key>CFBundleVersion</key><string>$versi</string>
<key>CFBundleDevelopmentRegion</key><string>id</string>
<key>LSMinimumSystemVersion</key><string>11.0</string>
<key>LSApplicationCategoryType</key><string>public.app-category.reference</string>
<key>NSHumanReadableCopyright</key><string>© 2026 KP-Alternatif, AKL Aby, ibnuasyi, dan Novalino</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
P
