<p align="center">
  <img src="pages/icon.svg" width="72" height="72" alt="MobiMouse Logo" />
</p>

<h1 align="center">MobiMouse</h1>

<p align="center">
  <strong>Turn your iPhone or Android into a smooth wireless mouse for macOS &amp; Windows — no cables, no USB dongles, no app store.</strong>
</p>

<p align="center">
  <a href="https://mobimouse.pages.dev"><strong>Open Web App (mobimouse.pages.dev)</strong></a> ·
  <a href="#install">Install on Mac &amp; Windows</a> ·
  <a href="mailto:Onkarbagimani@gmail.com">Contact</a>
</p>

<p align="center">
  <img src=".github/mobimouse-banner.jpg" alt="MobiMouse on MacBook and Phone" width="840" />
</p>

---

## Why MobiMouse?

Think about how annoying a traditional wireless mouse is when you travel or move between rooms:
- You have to **carry an extra mouse** in your bag.
- Every time you pack your MacBook or laptop into a sleeve or backpack, you have to **unplug the tiny USB Bluetooth dongle** (or risk snapping it off or losing it), and plug it back in when you sit down.

With **MobiMouse**, your phone is already in your pocket. Put both devices on the same Wi-Fi or your phone's hotspot, open **[mobimouse.pages.dev](https://mobimouse.pages.dev)**, and use your phone flat on a desk or table like a real mouse—or glide on the trackpad.

---

## Features

- **Trackpad & Desk IMU Modes**: Use it like a MacBook trackpad, or switch to **Desk IMU** to slide your phone flat on a table using sensor fusion.
- **Ergonomic Top Layout**: Left Click, Smooth Inertial Scroll Wheel, and Right Click sit at the top where your index and middle fingers naturally rest—with adjustable height, top reach offset, and wheel width for any hand size.
- **Palm Rejection & Game Mode**: Ignores accidental palm touches at the bottom of your screen, hides Android's navigation bar in fullscreen, and keeps your screen awake.
- **Tactile Volume Wheel & Micro-Switch Audio**: Hold-guarded corner **Volume** wheel to control your laptop's volume with mechanical detent clicks, plus synthesized click & scroll sounds (with Mute).
- **Custom Wallpaper**: Set a matte color or upload any photo from your phone as your mouse background.
- **100% Private & Local**: Runs over your local Wi-Fi or hotspot with a fast Rust receiver. Zero data is ever collected. If a network blocks direct device-to-device traffic, MobiMouse can use an encrypted relay (nothing is stored).

---

## Install

### 1. Laptop Receiver (macOS & Windows)
No Rust or developer tools required—downloads the ready-to-run binary and sets up Spotlight / Start Menu + auto-start on login.

- **macOS (Terminal):**
  ```sh
  curl -fsSL https://raw.githubusercontent.com/Opbagya/mobimouse/main/install.sh | sh
  ```
  *(The first time it starts, macOS asks **“MobiMouse” would like to control this Mac** — click **Open System Settings** and switch **MobiMouse** on under Privacy & Security → Accessibility. This is only used to move the cursor; nothing is recorded. After a later update macOS may ask once more — allow it again. The **Test cursor** button in the Connect window tells you instantly whether the laptop accepts movement.)*

- **Windows (PowerShell):**
  ```powershell
  irm https://raw.githubusercontent.com/Opbagya/mobimouse/main/install.ps1 | iex
  ```
  *(Click **Allow access** on Private networks if Windows Defender Firewall prompts.)*

### 2. Phone Web App (iPhone & Android)
1. Open **[https://mobimouse.pages.dev](https://mobimouse.pages.dev)** in **Safari** (iPhone) or **Chrome** (Android).
2. Tap **Share (□↑) → Add to Home Screen** (iPhone) or **⋮ → Add to Home screen / Install app** (Android).
3. Open **MobiMouse** on the laptop, press **Connect Phone**, then point your phone camera at the QR code (or tap **Scan QR** on the phone). That is all — no IP address, no certificate warning, no "trust this laptop" step.

Both devices must be on the same Wi-Fi or the phone's hotspot. If macOS asks whether to allow incoming connections, click **Allow**. Disconnect from either side when you are done.

---

## Contact
Questions or feedback? Email **[Onkarbagimani@gmail.com](mailto:Onkarbagimani@gmail.com)**
