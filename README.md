# MobiMouse

Turn your iPhone or Android phone into a smooth, ultra-low-latency wireless mouse for **macOS** and **Windows** — no app store needed.

## Install & Run on Laptop
- **macOS (Terminal)**:
  ```sh
  curl -fsSL https://raw.githubusercontent.com/Opbagya/mobimouse/main/install.sh | sh
  ```
- **Windows (PowerShell)**:
  ```powershell
  irm https://raw.githubusercontent.com/Opbagya/mobimouse/main/install.ps1 | iex
  ```

## Features
- **One Unified Website** (`pages/` on Cloudflare Pages): Minimal Setup Hub on desktop + full Mouse Surface on mobile.
- **Trackpad & Desk IMU Modes**: 1:1 smooth touch cursor or phone-on-desk accelerometer/gyroscope sensor fusion.
- **Custom Wallpaper**: Matte color presets or upload any photo from your device with adjustable dimming.
- **Hand-Size Ergonomics**: Adjustable Left/Right button height, bottom offset, and smooth inertial scroll wheel width.
- **Palm Rejection & Game Mode**: Rejects palm touches, hides Android navigation bar (`navigationUI: 'hide'`), keeps screen awake, and guards corner settings with a 400ms hold.
- **Tactile Audio**: Zero-latency Web Audio micro-switch click and scroll wheel sounds (with mute).
