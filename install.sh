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
  <!-- Background agent: no Dock icon, so macOS never reports it as
       "not responding" for not running an AppKit event loop. Spotlight and
       the Connect window are how you interact with it. -->
  <key>LSUIElement</key><true/>
</dict>
</plist>
EOF
  codesign --force --deep --sign - "$APP_DIR" 2>/dev/null || true
  # Clear any stale TCC entry bound to an older ad-hoc build's CDHash so macOS
  # prompts cleanly for this exact binary instead of showing a zombie ON toggle.
  tccutil reset Accessibility com.mobimouse.receiver >/dev/null 2>&1 || true
  tccutil reset PostEvent com.mobimouse.receiver >/dev/null 2>&1 || true
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_DIR" 2>/dev/null || true
  touch "$APP_DIR"
  mdimport "$APP_DIR" 2>/dev/null || true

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
  <!-- Stay in the desktop session so macOS can show its permission prompt. -->
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <!-- If anything ever goes wrong, restart at most every 10s instead of
       flooding the screen with crash dialogs. -->
  <key>ThrottleInterval</key><integer>10</integer>
</dict>
</plist>
EOF
  launchctl unload "$PLIST_AGENT" 2>/dev/null || true
  launchctl load "$PLIST_AGENT" 2>/dev/null || true

  # Wait for the receiver, then show the MobiMouse desktop homepage.
  i=0
  while [ "$i" -lt 40 ]; do
    if curl -fsS -m 1 "http://127.0.0.1:8787/api/info" >/dev/null 2>&1; then break; fi
    i=$((i + 1))
    sleep 0.25
  done
  open "http://127.0.0.1:8787/" 2>/dev/null || true

  echo ""
  echo "MobiMouse is installed and running."
  echo "Open MobiMouse from Spotlight any time, then click Connect Phone."
  echo "If macOS asks for Accessibility, allow it so the cursor can move."
else
  if ! command -v cargo >/dev/null 2>&1; then
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
    export PATH="$HOME/.cargo/bin:$PATH"
  fi
  cargo install --git https://github.com/Opbagya/mobimouse
  exec "$HOME/.cargo/bin/mobimouse"
fi
