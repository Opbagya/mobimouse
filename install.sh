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
  <key>LSUIElement</key><false/>
</dict>
</plist>
EOF
  codesign --force --deep --sign - "$APP_DIR" 2>/dev/null || true
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_DIR" 2>/dev/null || true
  touch "$APP_DIR"
  mdimport "$APP_DIR" 2>/dev/null || true
  killall Dock 2>/dev/null || true

  # Enable Auto-Start on Login via LaunchAgent
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST_AGENT" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.mobimouse.receiver</string>
  <key>ProgramArguments</key>
  <array>
    <string>$APP_DIR/Contents/MacOS/mobimouse</string>
    <string>--no-open</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
EOF
  launchctl unload "$PLIST_AGENT" 2>/dev/null || true
  launchctl load "$PLIST_AGENT" 2>/dev/null || true

  echo ""
  echo "MobiMouse installed to Spotlight (/Applications/MobiMouse.app) and set to auto-start on login!"
  exec "$APP_DIR/Contents/MacOS/mobimouse"
else
  if ! command -v cargo >/dev/null 2>&1; then
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
    export PATH="$HOME/.cargo/bin:$PATH"
  fi
  cargo install --git https://github.com/Opbagya/mobimouse
  exec "$HOME/.cargo/bin/mobimouse"
fi
