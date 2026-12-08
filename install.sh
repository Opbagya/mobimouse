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
  # Sign with a *stable* local identity, not an ad-hoc signature.
  #
  # macOS remembers Accessibility per code signature. Ad-hoc signatures change
  # on every build, so every update forced users to allow MobiMouse again. A
  # self-signed certificate gives a fixed designated requirement (bundle id +
  # certificate), so a single approval survives updates. The certificate never
  # leaves this Mac and is only trusted by the copy of MobiMouse it signs.
  SIGN_DIR="$HOME/.mobimouse-signing"
  SIGN_KEYCHAIN="$HOME/Library/Keychains/mobimouse-signing.keychain-db"
  SIGN_ID="MobiMouse Local Signing"
  SIGN_PASS="mobimouse-local"

  if ! security find-identity -p codesigning "$SIGN_KEYCHAIN" 2>/dev/null | grep -q "$SIGN_ID"; then
    echo "Creating a local signing identity (one time only)..."
    mkdir -p "$SIGN_DIR"
    cat > "$SIGN_DIR/mm.cnf" << 'CNF'
[req]
distinguished_name = dn
x509_extensions = v3
prompt = no
[dn]
CN = MobiMouse Local Signing
[v3]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
CNF
    openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
      -keyout "$SIGN_DIR/key.pem" -out "$SIGN_DIR/cert.pem" \
      -config "$SIGN_DIR/mm.cnf" >/dev/null 2>&1
    # libressl (stock macOS) and openssl need different PKCS#12 flags.
    openssl pkcs12 -export -legacy -inkey "$SIGN_DIR/key.pem" -in "$SIGN_DIR/cert.pem" \
      -out "$SIGN_DIR/id.p12" -passout pass:"$SIGN_PASS" -name "$SIGN_ID" >/dev/null 2>&1 \
    || openssl pkcs12 -export -inkey "$SIGN_DIR/key.pem" -in "$SIGN_DIR/cert.pem" \
      -out "$SIGN_DIR/id.p12" -passout pass:"$SIGN_PASS" -name "$SIGN_ID" \
      -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 >/dev/null 2>&1
    security create-keychain -p "$SIGN_PASS" "$SIGN_KEYCHAIN" >/dev/null 2>&1 || true
    security set-keychain-settings "$SIGN_KEYCHAIN" >/dev/null 2>&1 || true
    security unlock-keychain -p "$SIGN_PASS" "$SIGN_KEYCHAIN" >/dev/null 2>&1 || true
    security import "$SIGN_DIR/id.p12" -k "$SIGN_KEYCHAIN" -P "$SIGN_PASS" \
      -T /usr/bin/codesign -A >/dev/null 2>&1 || true
    security set-key-partition-list -S apple-tool:,apple: -s -k "$SIGN_PASS" \
      "$SIGN_KEYCHAIN" >/dev/null 2>&1 || true
    # Append our keychain to the user search list without breaking paths with spaces.
    set --
    while IFS= read -r kc_line; do
      kc_line="$(printf '%s' "$kc_line" | sed 's/^[[:space:]]*"\{0,1\}//; s/"\{0,1\}[[:space:]]*$//')"
      [ -n "$kc_line" ] && set -- "$@" "$kc_line"
    done <<EOF_KC
$(security list-keychains -d user 2>/dev/null)
EOF_KC
    security list-keychains -d user -s "$@" "$SIGN_KEYCHAIN" >/dev/null 2>&1 || true
    rm -f "$SIGN_DIR/key.pem" "$SIGN_DIR/id.p12"
  fi

  if security find-identity -p codesigning "$SIGN_KEYCHAIN" 2>/dev/null | grep -q "$SIGN_ID"; then
    security unlock-keychain -p "$SIGN_PASS" "$SIGN_KEYCHAIN" >/dev/null 2>&1 || true
    codesign --force --deep --sign "$SIGN_ID" --keychain "$SIGN_KEYCHAIN" \
      --identifier com.mobimouse.receiver "$APP_DIR" >/dev/null 2>&1 \
      || codesign --force --deep --sign - --identifier com.mobimouse.receiver "$APP_DIR" 2>/dev/null || true
  else
    codesign --force --deep --sign - --identifier com.mobimouse.receiver "$APP_DIR" 2>/dev/null || true
  fi

  # Only clear the old TCC record when upgrading from a build that used the
  # per-build ad-hoc signature, so existing users do not have to allow again.
  case "$OLD_DR" in
    *"certificate leaf"*) ;;
    *)
      tccutil reset Accessibility com.mobimouse.receiver >/dev/null 2>&1 || true
      tccutil reset PostEvent com.mobimouse.receiver >/dev/null 2>&1 || true
      ;;
  esac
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
