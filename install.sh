#!/usr/bin/env sh
set -e

if ! command -v cargo >/dev/null 2>&1; then
  echo "Installing Rust toolchain..."
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
  export PATH="$HOME/.cargo/bin:$PATH"
fi

echo "Installing MobiMouse..."
cargo install --git https://github.com/Opbagya/mobimouse
echo ""
echo "Starting MobiMouse..."
exec "$HOME/.cargo/bin/mobimouse"
