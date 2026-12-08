#!/usr/bin/env sh
set -e

INSTALL_DIR="$HOME/.local/bin"
BIN_PATH="$INSTALL_DIR/mobimouse"
APP_DIR="/Applications/MobiMouse.app"
PLIST_AGENT="$HOME/Library/LaunchAgents/com.mobimouse.receiver.plist"

mkdir -p "$INSTALL_DIR"

OS="$(uname -s)"
ARCH="$(uname -m)"

if [ "$OS" = "Darwin" ]; then
  if [ "$ARCH" = "arm64" ]; then
    ASSET="mobimouse-macos-arm64"
  else
    ASSET="mobimouse-macos-x86_64"
  fi
  URL="https://github.com/Opbagya/mobimouse/releases/download/latest/$ASSET"

  echo "Downloading MobiMouse..."
  if curl -fsSL "$URL" -o "$BIN_PATH" 2>/dev/null; then
    chmod +x "$BIN_PATH"
  else
    echo "Pre-built binary not ready yet, building from source..."
    if ! command -v cargo >/dev/null 2>&1; then
      curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
      export PATH="$HOME/.cargo/bin:$PATH"
    fi
    cargo install --git https://github.com/Opbagya/mobimouse
    cp "$HOME/.cargo/bin/mobimouse" "$BIN_PATH"
  fi

  # Create Spotlight .app bundle (no quarantine flag since downloaded via curl)
  mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"
  cp "$BIN_PATH" "$APP_DIR/Contents/MacOS/mobimouse"
  chmod +x "$APP_DIR/Contents/MacOS/mobimouse"

  curl -fsSL "https://raw.githubusercontent.com/Opbagya/mobimouse/main/assets/icon.icns" -o "$APP_DIR/Contents/Resources/icon.icns" 2>/dev/null || true

  cat > "$APP_DIR/Contents/Info.plist" << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>MobiMouse</string>
  <key>CFBundleDisplayName</key><string>MobiMouse</string>
  <key>CFBundleIdentifier</key><string>com.mobimouse.receiver</string>
  <key>CFBundleVersion</key><string>0.1.0</string>
  <key>CFBundleExecutable</key><string>mobimouse</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
EOF
  # Remember how the previous copy was signed before we replace it.
  OLD_DR="$(codesign -d -r- "$APP_DIR" 2>/dev/null | tail -n 1)"
  # Sign with an identifier-based requirement instead of a build hash. Ad-hoc
  # signatures change with every compile, which made macOS forget the
  # Accessibility permission after each update; this keeps it stable.
  codesign --force --deep --sign - --identifier com.mobimouse.receiver \
    --requirements '=designated => identifier "com.mobimouse.receiver"' "$APP_DIR" 2>/dev/null \
    || codesign --force --deep --sign - "$APP_DIR" 2>/dev/null || true
  # Only clear the old TCC record when upgrading from a build that used the
  # per-build hash, so existing users do not have to allow again.
  if [ "$OLD_DR" != 'designated => identifier "com.mobimouse.receiver"' ]; then
    tccutil reset Accessibility com.mobimouse.receiver >/dev/null 2>&1 || true
    tccutil reset PostEvent com.mobimouse.receiver >/dev/null 2>&1 || true
  fi
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_DIR" 2>/dev/null || true
  touch "$APP_DIR"
  mdimport "$APP_DIR" 2>/dev/null || true

  # Remove any old background LaunchAgent so closing MobiMouse's window quits it cleanly.
  launchctl unload "$PLIST_AGENT" 2>/dev/null || true
  rm -f "$PLIST_AGENT"

  open -a "$APP_DIR" 2>/dev/null || true

  echo ""
  echo "MobiMouse is installed."
  echo "Open MobiMouse from Spotlight any time — closing its window quits it completely."
  echo "If macOS asks for Accessibility, allow it so the cursor can move."
else
  if ! command -v cargo >/dev/null 2>&1; then
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
    export PATH="$HOME/.cargo/bin:$PATH"
  fi
  cargo install --git https://github.com/Opbagya/mobimouse
  exec "$HOME/.cargo/bin/mobimouse"
fi
