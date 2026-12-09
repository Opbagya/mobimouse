import { MouseSound } from '/sound.js';
import { DeskSensorFusion } from '/desk-fusion.js';

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  // A new build takes over on the next background refresh; reload once so the
  // phone never keeps running an old copy of the app after an update.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    if (sessionStorage.getItem('mm_sw_reloaded') === '1') return;
    try { sessionStorage.setItem('mm_sw_reloaded', '1'); } catch {}
    location.reload();
  });
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

const sound = new MouseSound();
const fusion = new DeskSensorFusion();

const params = new URLSearchParams(location.search);
const DEBUG = params.has('debug');
const dbg = (...a) => { if (DEBUG) console.log('[mm]', Math.round(performance.now()), ...a); };
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: fullscreen)').matches || window.navigator.standalone === true;
const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.matchMedia('(pointer: coarse)').matches;
const isAndroid = /Android/i.test(navigator.userAgent);

let sessionToken = params.get('s') || localStorage.getItem('mobimouse_session') || '';
let targetHost = params.get('host') || localStorage.getItem('smartmouse_host') || '';
if (!targetHost && location.port === '8787') targetHost = location.hostname;
if (!targetHost && location.port === '8788') targetHost = location.hostname;

const DEFAULT_SETTINGS = {
  tracking_mode: 'desk',
  sensitivity: 1.4,
  scroll_speed: 1.0,
  natural_scroll: true,
  button_height_pct: 42,
  button_offset_px: 0,
  scroll_width_pct: 18,
  palm_rejection_px: 40,
  sound_enabled: true,
  sound_volume: 0.7,
  settings_hold_guard: true,
  haptics_enabled: true,
  desk_sensitivity: 32000,
  desk_threshold_acc: 0.14,
  desk_threshold_rot: 0.08,
  invert_x: false,
  invert_y: false,
  desktop_theme: 'light',
  phone_theme: 'dark',
  fusion_v: 64,
};

let settings = { ...DEFAULT_SETTINGS };
let phoneLandscape = false;
try {
  phoneLandscape = localStorage.getItem('mobimouse_landscape') === '1';
} catch {}

try {
  const saved = localStorage.getItem('smartmouse_settings');
  if (saved) {
    const parsed = JSON.parse(saved);
    settings = { ...DEFAULT_SETTINGS, ...parsed };
    if (!parsed.fusion_v || parsed.fusion_v < 64) {
      settings.desk_sensitivity = DEFAULT_SETTINGS.desk_sensitivity;
      settings.desk_threshold_acc = DEFAULT_SETTINGS.desk_threshold_acc;
      settings.desk_threshold_rot = DEFAULT_SETTINGS.desk_threshold_rot;
      if (!parsed.fusion_v || parsed.fusion_v < 52) {
        settings.button_offset_px = DEFAULT_SETTINGS.button_offset_px;
        settings.natural_scroll = true;
      }
      settings.fusion_v = DEFAULT_SETTINGS.fusion_v;
      localStorage.setItem('smartmouse_settings', JSON.stringify(settings));
    }
  }
} catch {}

// ── DOM ──
const hubView = document.getElementById('hubView');
const mouseView = document.getElementById('mouseView');
const settingsSheet = document.getElementById('settingsSheet');

const hubBackBtn = document.getElementById('hubBackBtn');
const desktopThemeBtn = document.getElementById('desktopThemeBtn');
const themeColorMeta = document.getElementById('themeColorMeta');
const desktopQrBtn = document.getElementById('desktopQrBtn');
const hubConnectQrBtn = document.getElementById('hubConnectQrBtn');
const desktopQrModal = document.getElementById('desktopQrModal');
const closeDesktopQrBtn = document.getElementById('closeDesktopQrBtn');
const desktopQrBody = document.getElementById('desktopQrBody');
const installPwaBtn = document.getElementById('installPwaBtn');
const installCmd = document.getElementById('installCmd');
const copyCmdBtn = document.getElementById('copyCmdBtn');
const osNote = document.getElementById('osNote');
const hubSettingsBtn = document.getElementById('hubSettingsBtn');

const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');
const latencyText = document.getElementById('latencyText');
const phoneConnectCard = document.getElementById('phoneConnectCard');
const pinCard = document.getElementById('pinCard');
const pinInput = document.getElementById('pinInput');
const pinError = document.getElementById('pinError');
const pinSubmitBtn = document.getElementById('pinSubmitBtn');
const pinCancelBtn = document.getElementById('pinCancelBtn');
const phoneHostInput = document.getElementById('phoneHostInput');
const phoneConnectBtn = document.getElementById('phoneConnectBtn');
const disconnectBtn = document.getElementById('disconnectBtn');
const qrScanBtn = document.getElementById('qrScanBtn');
const qrCamWrap = document.getElementById('qrCamWrap');
const qrVideo = document.getElementById('qrVideo');
const qrCloseBtn = document.getElementById('qrCloseBtn');
const scanHint = document.getElementById('scanHint');
const backToHubBtn = document.getElementById('backToHubBtn');
const deskActions = document.getElementById('deskActions');
const trackpadHint = document.getElementById('trackpadHint');
const calibrateBtn = document.getElementById('calibrateBtn');
const sensorLiveDebug = document.getElementById('sensorLiveDebug');
const sensorAlert = document.getElementById('sensorAlert');
const sensorAlertText = document.getElementById('sensorAlertText');
const allowSensorsBtn = document.getElementById('allowSensorsBtn');
const sensorChromeBtn = document.getElementById('sensorChromeBtn');
const openChromeLink = document.getElementById('openChromeLink');
const switchTrackpadBtn = document.getElementById('switchTrackpadBtn');
const homePermBanner = document.getElementById('homePermBanner');
const homePermBtn = document.getElementById('homePermBtn');
const homeTestBtn = document.getElementById('homeTestBtn');
const homeTestMsg = document.getElementById('homeTestMsg');

const leftBtn = document.getElementById('leftBtn');
const rightBtn = document.getElementById('rightBtn');
const scrollWheel = document.getElementById('scrollWheel');
const wheelTrack = document.getElementById('wheelTrack');
const gameModeBtn = document.getElementById('gameModeBtn');
const gameModeLabel = document.getElementById('gameModeLabel');
const settingsTrigger = document.getElementById('settingsTrigger');
const holdRing = document.getElementById('holdRing');
const settingsBackBtn = document.getElementById('settingsBackBtn');
const closeSettingsBtn = document.getElementById('closeSettingsBtn');
const switchViewBtn = document.getElementById('switchViewBtn');

const rotateTrigger = document.getElementById('rotateTrigger');
const volumeTrigger = document.getElementById('volumeTrigger');
const volHoldRing = document.getElementById('volHoldRing');
const volumePopover = document.getElementById('volumePopover');
const volCloseBtn = document.getElementById('volCloseBtn');
const volPctLabel = document.getElementById('volPctLabel');
const volKnob = document.getElementById('volKnob');
const volCap = document.getElementById('volCap');
const volMuteBtn = document.getElementById('volMuteBtn');

// Settings inputs
const desktopThemeGroup = document.getElementById('desktopThemeGroup');
const phoneThemeGroup = document.getElementById('phoneThemeGroup');
const desktopThemeButtons = document.querySelectorAll('#desktopThemeSeg .seg-btn');
const phoneThemeButtons = document.querySelectorAll('#phoneThemeSeg .seg-btn');
const modeButtons = document.querySelectorAll('#modeSegmented .seg-btn');
const sSensitivity = document.getElementById('sSensitivity');
const vSensitivity = document.getElementById('vSensitivity');
const sScrollSpeed = document.getElementById('sScrollSpeed');
const vScrollSpeed = document.getElementById('vScrollSpeed');
const sNaturalScroll = document.getElementById('sNaturalScroll');
const sInvertX = document.getElementById('sInvertX');
const sInvertY = document.getElementById('sInvertY');
const sBtnHeight = document.getElementById('sBtnHeight');
const vBtnHeight = document.getElementById('vBtnHeight');
const sBtnOffset = document.getElementById('sBtnOffset');
const vBtnOffset = document.getElementById('vBtnOffset');
const sScrollWidth = document.getElementById('sScrollWidth');
const vScrollWidth = document.getElementById('vScrollWidth');
const sPalm = document.getElementById('sPalm');
const vPalm = document.getElementById('vPalm');
const sSoundEnabled = document.getElementById('sSoundEnabled');
const sSoundVol = document.getElementById('sSoundVol');
const vSoundVol = document.getElementById('vSoundVol');
const sHoldGuard = document.getElementById('sHoldGuard');
const sHaptics = document.getElementById('sHaptics');
const resetDefaultsBtn = document.getElementById('resetDefaultsBtn');
const resetDefaultsNote = document.getElementById('resetDefaultsNote');

// ── View & History Navigation ──
let cameFromMouse = false;

function updateThemeColorMeta() {
  if (!themeColorMeta) return;
  const inPhone = !mouseView.classList.contains('hidden');
  if (inPhone) {
    themeColorMeta.content = settings.phone_theme === 'light' ? '#F7F7F4' : '#14161A';
  } else {
    themeColorMeta.content = settings.desktop_theme === 'dark' ? '#111315' : '#F7F7F4';
  }
}

function showMouseView() {
  cameFromMouse = false;
  document.documentElement.dataset.view = 'mouse';
  document.documentElement.dataset.phoneTheme = settings.phone_theme === 'light' ? 'light' : 'dark';
  hubBackBtn.classList.add('hidden');
  hubView.classList.add('hidden');
  mouseView.classList.remove('hidden');
  switchViewBtn.textContent = 'Setup guide';
  updateThemeColorMeta();
}

function showHubView(fromMouse = false) {
  cameFromMouse = fromMouse;
  document.documentElement.dataset.view = 'hub';
  hubBackBtn.classList.toggle('hidden', !fromMouse);
  mouseView.classList.add('hidden');
  hubView.classList.remove('hidden');
  switchViewBtn.textContent = 'Mouse mode';
  updateThemeColorMeta();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function syncSettingsAppearance() {
  const s = typeof draftSettings !== 'undefined' && draftSettings ? draftSettings : settings;
  const inMobile = isMobile || !mouseView.classList.contains('hidden');
  if (desktopThemeGroup) desktopThemeGroup.classList.toggle('hidden', inMobile);
  if (phoneThemeGroup) phoneThemeGroup.classList.toggle('hidden', !inMobile);
  const sheetTheme = inMobile ? (s.phone_theme === 'light' ? 'light' : 'dark') : (s.desktop_theme === 'dark' ? 'dark' : 'light');
  settingsSheet.dataset.sheetTheme = sheetTheme;
}

let sheetGuardUntil = 0;

function openSettings() {
  if (!settingsSheet.classList.contains('hidden')) return;
  if (volumePopover) volumePopover.classList.add('hidden');
  draftSettings = null;
  markDraftDirty(false);
  settingsSheet.classList.remove('previewing');
  syncSettingsAppearance();
  sheetGuardUntil = performance.now() + 340;
  settingsSheet.classList.remove('hidden');
  if (settingsSheet.scrollTop) settingsSheet.scrollTop = 0;
  try {
    if (history.state?.view !== 'settings') {
      history.pushState({ view: 'settings' }, '');
    }
  } catch {}
}

function closeSettings(fromPopstate = false) {
  if (settingsSheet.classList.contains('hidden')) return;
  discardDraft();
  settingsSheet.classList.add('hidden');
  try {
    if (!fromPopstate && history.state?.view === 'settings') {
      history.replaceState(null, '');
    }
  } catch {}
}

settingsSheet.addEventListener('click', (e) => {
  if (performance.now() < sheetGuardUntil) {
    e.preventDefault();
    e.stopPropagation();
  }
}, true);

if (params.get('mode') === 'mouse' || params.get('host') || isStandalone || isMobile) {
  showMouseView();
} else {
  showHubView(false);
}

backToHubBtn.addEventListener('click', () => {
  showHubView(true);
  try { history.pushState({ view: 'hub' }, ''); } catch {}
});
hubBackBtn.addEventListener('click', showMouseView);
hubSettingsBtn.addEventListener('click', openSettings);
settingsBackBtn.addEventListener('click', () => closeSettings(false));
switchViewBtn.addEventListener('click', () => {
  closeSettings(false);
  if (mouseView.classList.contains('hidden')) showMouseView();
  else {
    showHubView(true);
    try { history.pushState({ view: 'hub' }, ''); } catch {}
  }
});

// ── PWA Install Prompt (Android/Chrome) ──
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  installPwaBtn.classList.remove('hidden');
});

installPwaBtn.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  installPwaBtn.classList.add('hidden');
});

// ── OS Install Tabs on Hub ──
document.querySelectorAll('[data-os]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-os]').forEach((b) => b.classList.toggle('active', b === btn));
    if (btn.dataset.os === 'win') {
      installCmd.textContent = 'irm https://raw.githubusercontent.com/Opbagya/mobimouse/main/install.ps1 | iex';
      osNote.innerHTML = 'On Windows, click <strong>Allow access</strong> if Windows Firewall asks.';
    } else {
      installCmd.textContent = 'curl -fsSL https://raw.githubusercontent.com/Opbagya/mobimouse/main/install.sh | sh';
      osNote.innerHTML = 'On Mac, allow <strong>MobiMouse</strong> under System Settings &gt; Privacy &amp; Security &gt; Accessibility.';
    }
  });
});

const BROWSER_COMPAT_HTML = `
  <div class="browser-note">
    <strong>Using Brave?</strong> Brave is a good privacy browser, and by default it blocks your phone's accelerometer and motion sensors. Open <strong>mobimouse.pages.dev</strong> in <strong>Chrome</strong> (Android) or <strong>Safari</strong> (iPhone), then save it to your home screen as an app shortcut for daily use.
  </div>
`;

function updateHomePermBanner(info) {
  if (!homePermBanner || !info || info.os !== 'macos') return;
  const ok = info.accessibility_ok !== false;
  homePermBanner.classList.toggle('hidden', ok);
}

{
  const localToken = typeof window.__LOCAL_TOKEN__ === 'string' ? window.__LOCAL_TOKEN__ : '';
  if (localToken && homePermBanner && !isMobile) {
    let homePermPoll = null;
    const stopPermPoll = () => {
      if (homePermPoll) {
        clearInterval(homePermPoll);
        homePermPoll = null;
      }
    };
    const startPermPoll = () => {
      if (homePermPoll) return;
      homePermPoll = setInterval(checkLocalPerm, 2000);
    };
    const handlePermInfo = (d) => {
      if (!d) return;
      updateHomePermBanner(d);
      if (d.restarting) {
        stopPermPoll();
        if (homeTestMsg) homeTestMsg.textContent = 'Permission detected, refreshing MobiMouse cleanly...';
        setTimeout(() => location.reload(), 1800);
        return;
      }
      if (d.os === 'macos' && d.accessibility_ok === false) {
        startPermPoll();
      } else {
        stopPermPoll();
      }
    };
    const checkLocalPerm = () => {
      fetch('/api/info', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then(handlePermInfo)
        .catch(() => {});
    };
    checkLocalPerm();
    if (homePermBtn) {
      homePermBtn.addEventListener('click', () => {
        fetch(`/api/access?s=${encodeURIComponent(localToken)}`, { method: 'POST' })
          .then((r) => (r.ok ? r.json() : null))
          .then(handlePermInfo)
          .catch(() => {});
        startPermPoll();
      });
    }
    if (homeTestBtn) {
      homeTestBtn.addEventListener('click', async () => {
        homeTestMsg.textContent = 'Testing cursor move...';
        try {
          const r = await fetch(`/api/selftest?s=${encodeURIComponent(localToken)}`, { method: 'POST' });
          const d = await r.json();
          updateHomePermBanner(d);
          if (d.restarting) {
            homeTestMsg.textContent = 'Permission detected, refreshing MobiMouse cleanly...';
            setTimeout(() => location.reload(), 1800);
          } else if (d.accessibility_ok) {
            homeTestMsg.textContent = 'Sent a small test move to the right.';
          } else {
            homeTestMsg.textContent = 'Still waiting for Accessibility toggle (try toggling MobiMouse off and back on once).';
          }
        } catch {
          homeTestMsg.textContent = 'Could not reach local receiver.';
        }
      });
    }
  }
}

async function openDesktopQrModal() {
  desktopQrModal.classList.remove('hidden');
  desktopQrBody.innerHTML = '<p style="font-size:13px;color:var(--text-muted);margin:8px 0;">Looking for MobiMouse on this computer...</p>';

  const localToken = typeof window.__LOCAL_TOKEN__ === 'string' ? window.__LOCAL_TOKEN__ : '';
  if (localToken) {
    try {
      const [infoRes, pinRes] = await Promise.all([
        fetch('/api/info', { cache: 'no-store' }),
        fetch(`/api/pin?s=${encodeURIComponent(localToken)}`, { cache: 'no-store' }),
      ]);
      if (!infoRes.ok || !pinRes.ok) throw new Error();
      const info = await infoRes.json();
      const pinData = await pinRes.json();
      const live = info.connected_phones > 0;
      const isMac = info.os === 'macos';
      const permOk = info.accessibility_ok !== false;

      desktopQrBody.innerHTML = `
        <p style="font-size:13px;color:var(--text-muted);margin:4px 0 12px;line-height:1.45;">
          Open <strong>mobimouse.pages.dev</strong> in Chrome or Safari on your phone, tap <strong>Scan QR</strong>, then enter this passcode.
        </p>
        <div style="background:#FFFFFF;border:1px solid var(--border);border-radius:14px;padding:10px;display:inline-block;">
          <img src="/api/qr.svg?s=${encodeURIComponent(localToken)}" width="152" height="152" style="display:block;" alt="QR Code" />
        </div>
        <div>
          <div class="desktop-pin-box">
            <div class="desktop-pin-label">Desktop passcode</div>
            <div class="desktop-pin-code" id="modalPinCode">${pinData.pin || '----'}</div>
          </div>
          <p style="font-size:12px;color:var(--text-muted);margin:6px 0 10px;">Only shown on this screen so nobody else can control your laptop.</p>
        </div>
        <div id="modalConnBanner" style="margin-top:4px;padding:9px 12px;border-radius:10px;${live
          ? 'background:rgba(18,128,72,0.10);border:1px solid rgba(18,128,72,0.30);color:#128048;font-weight:600;'
          : 'background:var(--bg);border:1px solid var(--border);color:var(--text-muted);'}font-size:13px;">${live
          ? `${info.connected_phones} phone connected`
          : 'Waiting for phone scan...'}</div>
        <button type="button" class="btn btn-danger ${live ? '' : 'hidden'}" id="modalDisconnectBtn" style="width:100%;margin-top:10px;">Disconnect phone</button>
        ${isMac ? `
          <div id="modalPermBanner" class="${permOk ? 'hidden' : ''}" style="margin-top:12px;padding:12px;border-radius:12px;background:#FFF9F2;border:1px solid rgba(201,63,15,0.30);text-align:left;">
            <div style="font-size:13px;font-weight:600;color:var(--text);margin-bottom:4px;">Allow cursor control on Mac</div>
            <div style="font-size:12px;color:var(--text-muted);line-height:1.45;margin-bottom:8px;">Turn on <strong>MobiMouse</strong> under System Settings &gt; Privacy &amp; Security &gt; Accessibility. If it already looks on, switch it off and back on once.</div>
            <button type="button" class="btn btn-accent btn-sm" id="modalPermBtn" style="width:100%;">Open Accessibility Settings</button>
          </div>
          <div style="margin-top:10px;display:flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm" id="modalTestCursorBtn">Test cursor</button>
            <span style="font-family:var(--font-mono);font-size:12px;color:var(--text-muted);">IP: ${info.lan_ip}</span>
          </div>
          <div id="modalTestMsg" style="margin-top:6px;font-size:12px;color:var(--text-muted);"></div>
        ` : `<div style="margin-top:10px;font-family:var(--font-mono);font-size:12px;color:var(--text-muted);">Laptop IP: ${info.lan_ip}</div>`}
        ${BROWSER_COMPAT_HTML}
      `;

      const modalDisc = document.getElementById('modalDisconnectBtn');
      modalDisc.addEventListener('click', () => {
        fetch(`/api/disconnect?s=${encodeURIComponent(localToken)}`, { method: 'POST' }).catch(() => {});
      });

      const modalPermBtn = document.getElementById('modalPermBtn');
      if (modalPermBtn) {
        modalPermBtn.addEventListener('click', () => {
          fetch(`/api/access?s=${encodeURIComponent(localToken)}`, { method: 'POST' })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d && d.restarting) {
                const msg = document.getElementById('modalTestMsg');
                if (msg) msg.textContent = 'Permission detected, refreshing MobiMouse cleanly...';
                setTimeout(() => location.reload(), 1800);
              }
            })
            .catch(() => {});
        });
      }

      const modalTestBtn = document.getElementById('modalTestCursorBtn');
      if (modalTestBtn) {
        modalTestBtn.addEventListener('click', async () => {
          const msg = document.getElementById('modalTestMsg');
          msg.textContent = 'Testing cursor move...';
          try {
            const r = await fetch(`/api/selftest?s=${encodeURIComponent(localToken)}`, { method: 'POST' });
            const d = await r.json();
            const pb = document.getElementById('modalPermBanner');
            if (pb) pb.classList.toggle('hidden', d.accessibility_ok !== false);
            updateHomePermBanner(d);
            if (d.restarting) {
              msg.textContent = 'Permission detected, refreshing MobiMouse cleanly...';
              setTimeout(() => location.reload(), 1800);
            } else if (d.accessibility_ok) {
              msg.textContent = 'Sent a small cursor jump to the right.';
            } else {
              msg.textContent = 'Still waiting for Accessibility toggle in System Settings.';
            }
          } catch {
            msg.textContent = 'Could not reach local receiver.';
          }
        });
      }

      const pollModal = setInterval(async () => {
        if (desktopQrModal.classList.contains('hidden')) { clearInterval(pollModal); return; }
        try {
          const r = await fetch('/api/info', { cache: 'no-store' });
          const d = await r.json();
          if (d.restarting) {
            clearInterval(pollModal);
            const msg = document.getElementById('modalTestMsg');
            if (msg) msg.textContent = 'Permission detected, refreshing MobiMouse cleanly...';
            setTimeout(() => location.reload(), 1800);
            return;
          }
          const b = document.getElementById('modalConnBanner');
          const discBtn = document.getElementById('modalDisconnectBtn');
          const pb = document.getElementById('modalPermBanner');
          if (!b) { clearInterval(pollModal); return; }
          if (pb) pb.classList.toggle('hidden', d.accessibility_ok !== false);
          updateHomePermBanner(d);
          if (d.connected_phones > 0) {
            b.style.cssText = 'margin-top:4px;padding:9px 12px;border-radius:10px;background:rgba(18,128,72,0.10);border:1px solid rgba(18,128,72,0.30);color:#128048;font-weight:600;font-size:13px;';
            b.textContent = `${d.connected_phones} phone connected. You can minimize this window.`;
            if (discBtn) discBtn.classList.remove('hidden');
          } else {
            b.style.cssText = 'margin-top:4px;padding:9px 12px;border-radius:10px;background:var(--bg);border:1px solid var(--border);color:var(--text-muted);font-size:13px;';
            b.textContent = 'Waiting for phone scan...';
            if (discBtn) discBtn.classList.add('hidden');
          }
        } catch {}
      }, 1400);
      return;
    } catch {}
  }

  try {
    const res = await fetch('http://127.0.0.1:8787/api/info', { mode: 'cors' });
    if (!res.ok) throw new Error();
    const info = await res.json();
    const live = info.connected_phones > 0;
    desktopQrBody.innerHTML = `
      <p style="font-size:13px;color:var(--text-muted);margin:6px 0 12px;line-height:1.5;">Your QR code and 4-digit desktop passcode are inside the <strong>MobiMouse</strong> app window on this computer.</p>
      <div id="modalConnBanner" style="margin-top:4px;padding:9px 12px;border-radius:10px;${live
        ? 'background:rgba(18,128,72,0.10);border:1px solid rgba(18,128,72,0.30);color:#128048;font-weight:600;'
        : 'background:var(--bg);border:1px solid var(--border);color:var(--text-muted);'}font-size:13px;">${live
        ? 'Phone connected. You can close this window.'
        : 'Waiting for phone scan...'}</div>
      <button type="button" class="btn btn-accent" id="openLocalBtn" style="width:100%;margin-top:12px;">Open MobiMouse QR &amp; passcode</button>
      ${BROWSER_COMPAT_HTML}
    `;
    document.getElementById('openLocalBtn').addEventListener('click', () => {
      window.open('http://127.0.0.1:8787/#connect', '_blank', 'noopener');
    });
    const pollModal = setInterval(async () => {
      if (desktopQrModal.classList.contains('hidden')) { clearInterval(pollModal); return; }
      try {
        const r = await fetch('http://127.0.0.1:8787/api/info', { mode: 'cors' });
        const d = await r.json();
        const b = document.getElementById('modalConnBanner');
        if (!b) { clearInterval(pollModal); return; }
        if (d.connected_phones > 0) {
          b.style.cssText = 'margin-top:4px;padding:9px 12px;border-radius:10px;background:rgba(18,128,72,0.10);border:1px solid rgba(18,128,72,0.30);color:#128048;font-weight:600;font-size:13px;';
          b.textContent = 'Phone connected. You can close this window.';
        } else {
          b.style.cssText = 'margin-top:4px;padding:9px 12px;border-radius:10px;background:var(--bg);border:1px solid var(--border);color:var(--text-muted);font-size:13px;';
          b.textContent = 'Waiting for phone scan...';
        }
      } catch {}
    }, 1500);
  } catch {
    desktopQrBody.innerHTML = `
      <p style="font-size:13px;color:var(--text-muted);margin:6px 0 12px;line-height:1.5;">Open the <strong>MobiMouse</strong> app on your computer from Spotlight or the Start Menu and click <strong>Connect phone</strong>.</p>
      <button type="button" class="btn btn-accent" id="openLocalBtn" style="width:100%;">Open MobiMouse app</button>
      ${BROWSER_COMPAT_HTML}
    `;
    const openLocalBtn = document.getElementById('openLocalBtn');
    if (openLocalBtn) {
      openLocalBtn.addEventListener('click', () => {
        window.open('http://127.0.0.1:8787/#connect', '_blank', 'noopener');
      });
    }
  }
}

if (!isMobile && (location.pathname === '/connect' || location.hash === '#connect')) {
  openDesktopQrModal();
}

desktopQrBtn.addEventListener('click', openDesktopQrModal);
hubConnectQrBtn.addEventListener('click', openDesktopQrModal);

closeDesktopQrBtn.addEventListener('click', () => desktopQrModal.classList.add('hidden'));
desktopQrModal.addEventListener('click', (e) => {
  if (e.target === desktopQrModal) desktopQrModal.classList.add('hidden');
});

copyCmdBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(installCmd.textContent).then(() => {
    copyCmdBtn.textContent = 'Copied';
    setTimeout(() => (copyCmdBtn.textContent = 'Copy'), 1500);
  });
});

// ── Transport: WebRTC DataChannel over Wi-Fi (signaling via Worker) ──
let ws = null;              // direct LAN WebSocket fallback (manual mode only)
let rtcPc = null;
let rtcDc = null;
let sigWs = null;           // signaling WebSocket
let relayMode = false;       // true when input is relayed over the signal socket
let relayPreferred = false;  // relay already worked in this session
let relayTimer = null;
let reconnectTimer = null;
let connectTimer = null;
let pendingCandidates = [];
let closingOnPurpose = false;
let manualDisconnect = false;
let reconnectAttempts = 0;
let wasLive = false;
let signalHeartbeat = null;
let authUnlocked = false;
let pendingPin = '';
let lastSignalTs = Date.now();
let lastDcPongTs = Date.now();
let wakeProbeTimer = null;
let iceDropTimer = null;

function getSavedPin(sid) {
  try { return sid ? (sessionStorage.getItem('mm_pin_' + sid) || '') : ''; } catch { return ''; }
}
function saveVerifiedPin(sid, pin) {
  try { if (sid && pin) sessionStorage.setItem('mm_pin_' + sid, pin); } catch {}
}
function clearVerifiedPin(sid) {
  try { if (sid) sessionStorage.removeItem('mm_pin_' + sid); } catch {}
}

const SIGNAL_WS = 'wss://mobimouse-signal.onkars.workers.dev/ws';

const moveBuf = new ArrayBuffer(9);
const moveView = new DataView(moveBuf);
const btnBuf = new ArrayBuffer(3);
const btnView = new DataView(btnBuf);
const scrollBuf = new ArrayBuffer(5);
const scrollView = new DataView(scrollBuf);

function isTransportOpen() {
  return (rtcDc && rtcDc.readyState === 'open')
    || (relayMode && sigWs && sigWs.readyState === WebSocket.OPEN)
    || (ws && ws.readyState === WebSocket.OPEN);
}

function sendRaw(buf) {
  if (relayMode && sigWs && sigWs.readyState === WebSocket.OPEN) {
    sigWs.send(buf);
  } else if (rtcDc && rtcDc.readyState === 'open') {
    rtcDc.send(buf);
  } else if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(buf);
  }
}

function sendControl(obj) {
  const txt = JSON.stringify(obj);
  if (relayMode && sigWs && sigWs.readyState === WebSocket.OPEN) {
    sigWs.send(txt);
  } else if (rtcDc && rtcDc.readyState === 'open') {
    rtcDc.send(txt);
  } else if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(txt);
  }
}

function sendMove(dx, dy) {
  if (!isTransportOpen()) return;
  if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return;
  moveView.setUint8(0, 0x01);
  moveView.setFloat32(1, dx, true);
  moveView.setFloat32(5, dy, true);
  sendRaw(moveBuf);
}

function sendButton(btnIndex, action) {
  if (!isTransportOpen()) return;
  btnView.setUint8(0, 0x02);
  btnView.setUint8(1, btnIndex);
  btnView.setUint8(2, action);
  sendRaw(btnBuf);
}

function sendScroll(delta) {
  if (!isTransportOpen()) return;
  if (Math.abs(delta) < 0.005) return;
  scrollView.setUint8(0, 0x03);
  scrollView.setFloat32(1, delta, true);
  sendRaw(scrollBuf);
}

const volBuf = new ArrayBuffer(2);
const volView = new DataView(volBuf);
function sendVolume(dir) {
  if (!isTransportOpen()) return;
  volView.setUint8(0, 0x04);
  volView.setInt8(1, dir);
  sendRaw(volBuf);
}

function sendVolumeSet(pct) {
  if (!isTransportOpen()) return;
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  volView.setUint8(0, 0x05);
  volView.setUint8(1, clamped);
  sendRaw(volBuf);
}

function handleIncomingText(txt) {
  try {
    const msg = JSON.parse(txt);
    if (DEBUG) {
      window.__mmMsgs = window.__mmMsgs || [];
      window.__mmMsgs.push(msg.type === 'text_focus' ? `${msg.type}:${msg.focused}` : msg.type);
      if (window.__mmMsgs.length > 60) window.__mmMsgs.shift();
    }
    if (msg.type === 'auth_required') {
      authUnlocked = false;
      const saved = getSavedPin(sessionToken);
      if (saved && saved.length === 4) {
        pendingPin = saved;
        sendControl({ type: 'auth', pin: saved });
        return;
      }
      phoneConnectCard.classList.add('hidden');
      pinCard.classList.remove('hidden');
      pinError.classList.add('hidden');
      pinError.textContent = '';
      pinInput.value = '';
      setStatus('linking', 'Passcode', '--ms');
      setTimeout(() => { try { pinInput.focus(); } catch {} }, 80);
    } else if (msg.type === 'auth_ok') {
      authUnlocked = true;
      lastDcPongTs = Date.now();
      clearTimeout(relayTimer);
      relayTimer = null;
      if (pendingPin) saveVerifiedPin(sessionToken, pendingPin);
      pendingPin = '';
      pinCard.classList.add('hidden');
      phoneConnectCard.classList.add('hidden');
      pinError.classList.add('hidden');
      disconnectBtn.classList.remove('hidden');
      setStatus('live', relayMode ? 'Live · relay' : 'Live', '--ms');
      applySettingsToUI();
      sendControl({ type: 'get_settings' });
      if (settings.tracking_mode === 'desk') enableDeskSensors();
    } else if (msg.type === 'auth_fail') {
      authUnlocked = false;
      pendingPin = '';
      clearVerifiedPin(sessionToken);
      if (msg.locked) {
        manualDisconnect = true;
        closeAllTransports();
        localStorage.removeItem('mobimouse_session');
        sessionToken = '';
        pinCard.classList.add('hidden');
        markOffline('Too many wrong passcodes. Check your computer screen and scan the QR again.');
      } else {
        pinCard.classList.remove('hidden');
        pinError.textContent = `Wrong passcode${msg.attempts_left !== undefined ? ` (${msg.attempts_left} tries left)` : ''}. Check your computer screen.`;
        pinError.classList.remove('hidden');
        pinInput.value = '';
        try { pinInput.focus(); } catch {}
      }
    } else if (msg.type === 'settings' && msg.settings) {
      if (!authUnlocked) {
        authUnlocked = true;
        pinCard.classList.add('hidden');
        phoneConnectCard.classList.add('hidden');
        disconnectBtn.classList.remove('hidden');
        setStatus('live', relayMode ? 'Live · relay' : 'Live', '--ms');
      }
      // Preserve phone-calibrated fusion & layout defaults when connecting to desktop
      const preserved = {
        desk_sensitivity: settings.desk_sensitivity,
        desk_threshold_acc: settings.desk_threshold_acc,
        desk_threshold_rot: settings.desk_threshold_rot,
        button_offset_px: settings.button_offset_px,
        natural_scroll: settings.natural_scroll,
        fusion_v: settings.fusion_v,
      };
      settings = { ...settings, ...msg.settings, ...preserved };
      applySettingsToUI();
    } else if (msg.type === 'volume_state' && typeof msg.volume === 'number') {
      if (volPtrId === null) {
        syncVolumeDial(msg.volume, !!msg.muted);
      }
    } else if (msg.type === 'text_focus') {
      handleTextFocus(!!msg.focused);
    } else if (msg.type === 'desk_test') {
      handleDeskTestMessage(msg);
    } else if (msg.type === 'pong' || msg.type === 'rpong') {
      lastDcPongTs = Date.now();
      if (typeof msg.t === 'number') {
        const rtt = Math.max(1, Math.round(performance.now() - msg.t));
        latencyText.textContent = `${rtt}ms`;
      }
    }
  } catch {}
}

function submitPinCode() {
  const clean = (pinInput.value || '').replace(/\D/g, '').slice(0, 4);
  pinInput.value = clean;
  if (clean.length < 4) {
    pinError.textContent = 'Enter all 4 digits shown on your computer screen.';
    pinError.classList.remove('hidden');
    return;
  }
  pinError.classList.add('hidden');
  pendingPin = clean;
  sendControl({ type: 'auth', pin: clean });
}

if (pinSubmitBtn) pinSubmitBtn.addEventListener('click', submitPinCode);
if (pinInput) {
  pinInput.addEventListener('input', () => {
    pinInput.value = pinInput.value.replace(/\D/g, '').slice(0, 4);
    if (pinInput.value.length === 4) submitPinCode();
  });
  pinInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitPinCode();
  });
}
if (pinCancelBtn) {
  pinCancelBtn.addEventListener('click', () => {
    manualDisconnect = true;
    relayPreferred = false;
    authUnlocked = false;
    pendingPin = '';
    clearVerifiedPin(sessionToken);
    closeAllTransports();
    localStorage.removeItem('mobimouse_session');
    sessionToken = '';
    pinCard.classList.add('hidden');
    markOffline('Cancelled. Scan the QR code on your computer to connect.');
  });
}

// iOS does not resize the layout viewport for the keyboard, so measure the
// visual viewport and lift the passcode sheet by whatever the keyboard covers.
(function syncKeyboardInset() {
  const vv = window.visualViewport;
  if (!vv) return;
  const apply = () => {
    const inset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
    document.documentElement.style.setProperty('--kb-inset', inset + 'px');
  };
  vv.addEventListener('resize', apply);
  vv.addEventListener('scroll', apply);
  apply();
})();

function setStatus(state, text, latency) {
  statusDot.className = state === 'live' ? 'dot connected' : state === 'linking' ? 'dot' : 'dot error';
  statusText.textContent = text;
  if (latency !== undefined) {
    latencyText.textContent = state === 'live' && latency !== '--ms' ? latency : '';
  }
  if (mouseView) {
    mouseView.dataset.conn = state;
    if (state === 'live') {
      mouseView.dataset.deck = 'shown';
    } else if (state === 'offline') {
      mouseView.dataset.deck = 'hidden';
    } else if (state === 'linking' && !wasLive && !authUnlocked) {
      mouseView.dataset.deck = 'hidden';
    }
    if (typeof applyRotationUI === 'function') applyRotationUI();
  }
}

function markOffline(hint) {
  clearTimeout(connectTimer);
  authUnlocked = false;
  hideTypeBar();
  if (deskTestActive) stopDeskTest();
  setStatus('offline', 'Offline', '--ms');
  disconnectBtn.classList.add('hidden');
  pinCard.classList.add('hidden');
  phoneConnectCard.classList.remove('hidden');
  applySettingsToUI();
  if (hint) showConnectHint(hint);
}

// The laptop went away (sleep, Wi-Fi blip, app restart) or phone woke from sleep.
// Try to reconnect quietly with exponential backoff while keeping mouse view ready,
// so the user never has to re-scan or lose calibration on brief screen locks.
function scheduleReconnect() {
  if (manualDisconnect || !sessionToken) return;
  const limit = wasLive ? 6 : 2;
  if (reconnectAttempts >= limit) {
    reconnectAttempts = 0;
    wasLive = false;
    clearVerifiedPin(sessionToken);
    localStorage.removeItem('mobimouse_session');
    sessionToken = '';
    markOffline('Laptop not found. Open MobiMouse on your computer and scan the new QR.');
    return;
  }
  const delays = [500, 1000, 1800, 2800, 4000, 5000];
  const wait = delays[Math.min(reconnectAttempts, delays.length - 1)];
  reconnectAttempts += 1;
  setStatus('linking', reconnectAttempts === 1 ? 'Reconnecting' : `Reconnecting (${reconnectAttempts}/${limit})`, '--ms');
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    if (!manualDisconnect && sessionToken && !isTransportOpen()) connectWebRTC(sessionToken);
  }, wait);
}

function closeAllTransports() {
  closingOnPurpose = true;
  relayMode = false;
  clearTimeout(relayTimer);
  relayTimer = null;
  clearTimeout(reconnectTimer);
  clearTimeout(connectTimer);
  clearTimeout(wakeProbeTimer);
  clearTimeout(iceDropTimer);
  clearInterval(signalHeartbeat);
  signalHeartbeat = null;
  pendingCandidates = [];
  if (rtcDc) { try { rtcDc.close(); } catch {} rtcDc = null; }
  if (rtcPc) { try { rtcPc.close(); } catch {} rtcPc = null; }
  if (sigWs) { try { sigWs.close(); } catch {} sigWs = null; }
  if (ws) { ws.onclose = null; try { ws.close(); } catch {} ws = null; }
  closingOnPurpose = false;
}

function showConnectHint(text) {
  let el = document.getElementById('connectHint');
  if (!el) {
    el = document.createElement('p');
    el.id = 'connectHint';
    el.style.cssText = 'margin:8px 0 0;font-size:12px;line-height:1.45;color:var(--text-muted);text-align:center;';
    phoneConnectCard.appendChild(el);
  }
  el.textContent = text;
}

function clearConnectHint() {
  const el = document.getElementById('connectHint');
  if (el) el.remove();
}

// Last-resort path when a direct DataChannel cannot be opened (router client
// isolation, different subnets, strict carrier NAT). Input then rides the
// same encrypted signaling socket the handshake uses. It is slower than a
// direct link but it keeps the mouse working; no data is stored.
function enterRelay(reason) {
  if (manualDisconnect || !sessionToken) return false;
  const s = sigWs;
  if (!s || s.readyState !== WebSocket.OPEN) return false;
  if (relayMode) return true;
  dbg('switch to relay: ', reason);
  clearTimeout(connectTimer);
  clearTimeout(iceDropTimer);
  closingOnPurpose = true;
  if (rtcDc) { try { rtcDc.close(); } catch {} rtcDc = null; }
  if (rtcPc) { try { rtcPc.close(); } catch {} rtcPc = null; }
  closingOnPurpose = false;
  relayMode = true;
  relayPreferred = true;
  authUnlocked = false;
  wasLive = true;
  reconnectAttempts = 0;
  setStatus('linking', 'Connecting', '--ms');
  phoneConnectCard.classList.add('hidden');
  try { s.send(JSON.stringify({ type: 'hello', role: 'phone' })); } catch { return false; }
  const saved = getSavedPin(sessionToken);
  if (saved) { try { s.send(JSON.stringify({ type: 'auth', pin: saved })); } catch {} }
  clearTimeout(relayTimer);
  relayTimer = setTimeout(() => {
    if (relayMode && !authUnlocked && pinCard.classList.contains('hidden')) {
      closeAllTransports();
      markOffline('Laptop not found. Open MobiMouse on your computer and scan the new QR code.');
    }
  }, 7000);
  return true;
}

function connectWebRTC(sid) {
  if (!sid) return;
  closingOnPurpose = true;
  closeAllTransports();
  closingOnPurpose = false;
  relayMode = false;

  sessionToken = sid;
  localStorage.setItem('mobimouse_session', sid);
  clearConnectHint();
  setStatus('linking', 'Linking', '--ms');

  const wsUrl = `${SIGNAL_WS}?s=${encodeURIComponent(sid)}&role=phone`;
  let socket;
  try {
    socket = new WebSocket(wsUrl);
  } catch {
    markOffline('Could not reach the connection service. Check your internet connection.');
    return;
  }
  sigWs = socket;

  let pc = null;
  let answerSet = false;
  let offered = false;
  let peerReady = false;

  const hardFail = (hint) => {
    dbg('hardFail called', hint);
    if (rtcPc && rtcPc !== pc) return;
    closingOnPurpose = true;
    markOffline(hint);
    try { if (pc) pc.close(); } catch {}
    if (rtcPc === pc) { rtcPc = null; rtcDc = null; }
    try { socket.close(); } catch {}
    closingOnPurpose = false;
  };

  const softDrop = (reason) => {
    dbg('softDrop', reason);
    if (closingOnPurpose || manualDisconnect) return;
    if (rtcPc && rtcPc !== pc) return;

    // Direct link failed. Try the relayed path while the signaling socket is
    // still open; this is what makes the phone work on networks where the two
    // devices cannot reach each other directly.
    const canRetryDirect = wasLive && sessionToken && reconnectAttempts < 2;
    if (peerReady && !canRetryDirect && enterRelay(reason)) return;

    closingOnPurpose = true;
    clearTimeout(connectTimer);
    clearTimeout(iceDropTimer);
    clearInterval(heartbeat);
    if (signalHeartbeat === heartbeat) signalHeartbeat = null;
    try { if (pc) pc.close(); } catch {}
    if (rtcPc === pc) { rtcPc = null; rtcDc = null; }
    try { socket.close(); } catch {}
    if (sigWs === socket) sigWs = null;
    closingOnPurpose = false;
    authUnlocked = false;
    if (canRetryDirect) {
      scheduleReconnect();
    } else if (wasLive && sessionToken) {
      scheduleReconnect();
    } else {
      hardFail(reason);
    }
  };

  function ensurePeer() {
    if (pc) return pc;
    pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
    });
    rtcPc = pc;
    const dc = pc.createDataChannel('mobimouse', { ordered: false, maxRetransmits: 0 });
    dc.binaryType = 'arraybuffer';
    rtcDc = dc;

    dc.onopen = () => {
      dbg('datachannel open');
      clearTimeout(connectTimer);
      clearTimeout(iceDropTimer);
      clearTimeout(wakeProbeTimer);
      clearConnectHint();
      manualDisconnect = false;
      reconnectAttempts = 0;
      wasLive = true;
      lastDcPongTs = Date.now();
      authUnlocked = false;
      setStatus('linking', 'Passcode', '--ms');
      phoneConnectCard.classList.add('hidden');
      sendControl({ type: 'hello', role: 'phone' });
    };

    dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') handleIncomingText(ev.data);
    };

    dc.onclose = () => {
      if (!closingOnPurpose) softDrop('Connection closed.');
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'candidate', candidate: ev.candidate.toJSON() }));
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (!pc) return;
      const st = pc.iceConnectionState;
      dbg('ice state', st);
      if (st === 'connected' || st === 'completed') {
        clearTimeout(iceDropTimer);
      } else if (st === 'disconnected') {
        clearTimeout(iceDropTimer);
        iceDropTimer = setTimeout(() => {
          if (pc && (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed')) {
            softDrop('Connection interrupted.');
          }
        }, 1200);
      } else if (st === 'failed') {
        softDrop('Could not reach your laptop. Trying again.');
      }
    };

    pc.onconnectionstatechange = () => {
      if (!pc) return;
      dbg('pc', pc.connectionState, 'ice', pc.iceConnectionState);
      if (pc.connectionState === 'failed') {
        softDrop('Could not reach your laptop. Make sure both devices are on the same Wi-Fi and scan again.');
      }
    };

    return pc;
  }

  async function sendOffer() {
    if (offered) return;
    offered = true;
    try {
      const peer = ensurePeer();
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      dbg('offer sent, cands in sdp:', (offer.sdp.match(/a=candidate/g) || []).length);
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'offer', sdp: offer.sdp }));
      }
    } catch {
      softDrop('Could not start the connection. Tap Scan and try again.');
    }
  }

  function restartOffer() {
    if (answerSet || (rtcDc && rtcDc.readyState === 'open')) return;
    offered = false;
    answerSet = false;
    if (pc) { try { pc.close(); } catch {} pc = null; rtcPc = null; rtcDc = null; }
    pendingCandidates = [];
    sendOffer();
  }

  if (DEBUG) window.__mm = () => ({ pc, dc: rtcDc && rtcDc.readyState, ice: pc && pc.iceConnectionState });

  lastSignalTs = Date.now();
  const heartbeat = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    // Ignore timer pauses while phone screen is locked/backgrounded; wake probe checks liveness on resume
    if (document.visibilityState === 'hidden') return;
    if (Date.now() - lastSignalTs > 10500) {
      clearInterval(heartbeat);
      if (!manualDisconnect) softDrop('Connection timed out.');
      return;
    }
    try { socket.send(JSON.stringify({ type: 'ping' })); } catch {}
  }, 3000);
  signalHeartbeat = heartbeat;

  socket.onopen = () => {
    dbg('signal open');
    lastSignalTs = Date.now();
    setStatus('linking', 'Linking', '--ms');
  };

  socket.onmessage = async (ev) => {
    lastSignalTs = Date.now();
    dbg('signal <-', (() => { try { return JSON.parse(ev.data).type; } catch { return '?'; } })());
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }

    if (msg.type === 'room') {
      dbg('room, peer:', msg.peer);
      peerReady = !!msg.peer;
      if (peerReady) {
        clearConnectHint();
        if (relayPreferred) enterRelay('resuming relayed session');
        else sendOffer();
      } else {
        if (!wasLive) {
          showConnectHint('Looking for your laptop… open MobiMouse on it if it is not running.');
        }
        clearTimeout(connectTimer);
        const waitMs = wasLive ? 3500 : 5000;
        connectTimer = setTimeout(() => {
          if (!isTransportOpen()) softDrop('Laptop not found. Open MobiMouse on your computer and scan the new QR.');
        }, waitMs);
      }
    } else if (msg.type === 'peer-joined') {
      dbg('peer joined');
      peerReady = true;
      clearConnectHint();
      if (relayPreferred) enterRelay('resuming relayed session');
      else if (offered) restartOffer(); else sendOffer();
    } else if (msg.type === 'answer' && pc && msg.sdp) {
      try {
        await pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
        answerSet = true;
        dbg('answer set, cands:', (msg.sdp.match(/a=candidate/g) || []).length);
        for (const c of pendingCandidates) {
          try { await pc.addIceCandidate(c); } catch {}
        }
        pendingCandidates = [];
      } catch {
        softDrop('Connection handshake failed. Scan the QR code again.');
      }
    } else if (msg.type === 'candidate' && msg.candidate) {
      if (pc && answerSet) {
        try { await pc.addIceCandidate(msg.candidate); } catch {}
      } else {
        pendingCandidates.push(msg.candidate);
      }
    } else if (msg.type === 'disconnect') {
      manualDisconnect = true;
      reconnectAttempts = 0;
      wasLive = false;
      clearTimeout(reconnectTimer);
      clearVerifiedPin(sessionToken);
      localStorage.removeItem('mobimouse_session');
      sessionToken = '';
      hardFail('Disconnected from laptop. Scan the QR code to reconnect.');
    } else if (msg.type === 'peer-left' || msg.type === 'bye') {
      dbg('peer-left/bye');
      softDrop('Laptop disconnected. Trying to reconnect…');
    } else if (relayMode) {
      // Data-plane messages arriving over the relayed socket.
      handleIncomingText(ev.data);
    }
  };

  socket.onerror = () => {
    if (!isTransportOpen()) softDrop('Could not reach the connection service.');
  };

  socket.onclose = () => {
    clearInterval(heartbeat);
    if (signalHeartbeat === heartbeat) signalHeartbeat = null;
    if (closingOnPurpose || manualDisconnect) return;
    if (relayMode) {
      // The relayed link is gone; start over on the signaling socket.
      relayMode = false;
      scheduleReconnect();
      return;
    }
    // The signaling socket is only used to set the call up. Once the
    // peer-to-peer channel is open it carries the input by itself, so a
    // dropped relay socket must not put a working mouse into "Reconnecting".
    // If the data channel really dies, its own onclose rebuilds everything.
    if (isTransportOpen()) {
      dbg('signal closed while datachannel open; keeping current state');
      if (authUnlocked) setStatus('live', 'Live');
      return;
    }
    scheduleReconnect();
  };

  clearTimeout(connectTimer);
  setTimeout(() => {
    if (socket.readyState === WebSocket.OPEN && !offered) sendOffer();
  }, 1200);
  connectTimer = setTimeout(() => {
    if (!isTransportOpen()) {
      softDrop('Laptop not found. Open MobiMouse on your computer and scan the new QR.');
    }
  }, 7000);
}

// Direct LAN WebSocket (only used from Settings → Manual connection, or when
// the page itself is served by the laptop on http://<ip>:8787).
function connectToHost(host) {
  if (!host) {
    phoneConnectCard.classList.remove('hidden');
    return;
  }
  targetHost = host.replace(/^https?:\/\//, '').split(':')[0].split('/')[0].trim();
  localStorage.setItem('smartmouse_host', targetHost);
  phoneHostInput.value = targetHost;

  relayPreferred = false;
  closeAllTransports();
  const useSecure = location.protocol === 'https:';
  const port = useSecure ? 8788 : 8787;
  const proto = useSecure ? 'wss:' : 'ws:';

  setStatus('linking', 'Linking', '--ms');

  // The laptop only accepts a paired client on /ws, so carry the session
  // token from the QR link (or the stored one) when we have it.
  const wsQuery = sessionToken ? `?s=${encodeURIComponent(sessionToken)}` : '';
  ws = new WebSocket(`${proto}//${targetHost}:${port}/ws${wsQuery}`);
  ws.binaryType = 'arraybuffer';

  ws.onopen = () => {
    authUnlocked = false;
    setStatus('linking', 'Passcode', '--ms');
    phoneConnectCard.classList.add('hidden');
    sendControl({ type: 'hello', role: 'phone' });
  };

  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') handleIncomingText(ev.data);
  };

  ws.onclose = () => {
    setStatus('offline', 'Offline', '--ms');
    disconnectBtn.classList.add('hidden');
    phoneConnectCard.classList.remove('hidden');
    reconnectTimer = setTimeout(() => connectToHost(targetHost), 2000);
  };

  ws.onerror = () => ws.close();
}

phoneConnectBtn.addEventListener('click', () => {
  closeSettings();
  connectToHost(phoneHostInput.value);
});

// When a phone locks/sleeps and turns back on, sockets or ICE channels often stay
// marked "open" even though the network path is dead. Reset silence timers, send an
// active ping probe, and rebuild WebRTC cleanly if live transport does not answer fast.
function verifyOrRestoreConnection() {
  if (!sessionToken || manualDisconnect) return;
  lastSignalTs = Date.now();
  const s = sigWs;
  const sigOpen = s && s.readyState === WebSocket.OPEN;
  if (sigOpen && isTransportOpen()) {
    const probeSentAt = Date.now();
    try { s.send(JSON.stringify({ type: 'ping' })); } catch {}
    sendControl({ type: relayMode ? 'rp' : 'ping', t: performance.now() });
    clearTimeout(wakeProbeTimer);
    wakeProbeTimer = setTimeout(() => {
      if (manualDisconnect || !sessionToken) return;
      const aliveDc = lastDcPongTs >= probeSentAt && isTransportOpen();
      const aliveSig = lastSignalTs >= probeSentAt && sigWs && sigWs.readyState === WebSocket.OPEN;
      if (!aliveDc || !aliveSig) {
        reconnectAttempts = 0;
        clearTimeout(reconnectTimer);
        connectWebRTC(sessionToken);
      }
    }, 1500);
    return;
  }
  if (s && s.readyState === WebSocket.CONNECTING) return;
  reconnectAttempts = 0;
  clearTimeout(reconnectTimer);
  connectWebRTC(sessionToken);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    fusion.onWake(0.35);
    lastMotionTs = 0;
    if (authUnlocked && settings.tracking_mode === 'desk') keepScreenAwake();
    verifyOrRestoreConnection();
  }
});
window.addEventListener('pageshow', () => {
  if (document.visibilityState === 'visible') verifyOrRestoreConnection();
});
window.addEventListener('online', () => {
  if (document.visibilityState === 'visible') verifyOrRestoreConnection();
});

disconnectBtn.addEventListener('click', () => {
  manualDisconnect = true;
  relayPreferred = false;
  reconnectAttempts = 0;
  wasLive = false;
  authUnlocked = false;
  pendingPin = '';
  clearVerifiedPin(sessionToken);
  closeAllTransports();
  localStorage.removeItem('mobimouse_session');
  sessionToken = '';
  setStatus('offline', 'Offline', '--ms');
  disconnectBtn.classList.add('hidden');
  pinCard.classList.add('hidden');
  phoneConnectCard.classList.remove('hidden');
  showConnectHint('Disconnected. Scan the QR on your computer to reconnect.');
  closeSettings();
});

// ── In-App Fullscreen QR Scanner (BarcodeDetector + jsQR for iOS) ──
let qrStream = null;
let qrTimer = null;

function stopQrCam() {
  clearInterval(qrTimer);
  qrTimer = null;
  if (qrStream) {
    qrStream.getTracks().forEach((t) => t.stop());
    qrStream = null;
  }
  try { qrVideo.pause(); } catch {}
  qrVideo.srcObject = null;
  qrCamWrap.classList.add('hidden');
}

function handleScannedValue(raw) {
  let url;
  try { url = new URL(raw, location.origin); } catch { return false; }
  let sid = url.searchParams.get('s') || '';
  const h = url.searchParams.get('host') || '';
  // Accept plain tokens and legacy receiver URLs too.
  if (!sid && /^[A-Za-z0-9]{6,32}$/.test(raw.trim())) sid = raw.trim();
  if (!sid && h && url.port === '8787') {
    // Local receiver page: its own URL contains the token under ?s=
    sid = url.searchParams.get('token') || '';
  }
  if (sid) {
    stopQrCam();
    manualDisconnect = false;
    relayPreferred = false;
    reconnectAttempts = 0;
    wasLive = false;
    connectWebRTC(sid);
    return true;
  }
  if (h) {
    stopQrCam();
    connectToHost(h);
    return true;
  }
  return false;
}

qrCloseBtn.addEventListener('click', stopQrCam);

// The QR decoder is ~250 KB and is only needed when the user opens the
// scanner, so it is loaded on demand instead of slowing down every connect.
let jsQrLoading = null;
function loadJsQR() {
  if (typeof window.jsQR === 'function') return Promise.resolve(true);
  if (jsQrLoading) return jsQrLoading;
  jsQrLoading = new Promise((resolve) => {
    const el = document.createElement('script');
    el.src = '/jsQR.js';
    el.onload = () => resolve(typeof window.jsQR === 'function');
    el.onerror = () => resolve(false);
    document.head.appendChild(el);
  });
  return jsQrLoading;
}

async function startQrScanner() {
  clearConnectHint();
  scanHint.classList.add('hidden');
  const hasNative = 'BarcodeDetector' in window;
  let hasJsQr = typeof window.jsQR === 'function';
  if (!navigator.mediaDevices?.getUserMedia) {
    scanHint.classList.remove('hidden');
    return;
  }
  if (!hasNative && !hasJsQr) {
    hasJsQr = await loadJsQR();
  }
  if (!hasNative && !hasJsQr) {
    scanHint.classList.remove('hidden');
    return;
  }
  try {
    qrStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
    qrVideo.srcObject = qrStream;
    qrVideo.setAttribute('playsinline', 'true');
    qrCamWrap.classList.remove('hidden');
    await qrVideo.play();

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const detector = hasNative ? new BarcodeDetector({ formats: ['qr_code'] }) : null;

    const scanOnce = async () => {
      if (!qrStream) return;
      try {
        if (detector) {
          const codes = await detector.detect(qrVideo);
          if (codes.length && codes[0].rawValue) handleScannedValue(codes[0].rawValue);
          return;
        }
        if (!hasJsQr || !qrVideo.videoWidth) return;
        const w = Math.min(640, qrVideo.videoWidth);
        const h = Math.round((qrVideo.videoHeight / qrVideo.videoWidth) * w);
        canvas.width = w;
        canvas.height = h;
        ctx.drawImage(qrVideo, 0, 0, w, h);
        const image = ctx.getImageData(0, 0, w, h);
        const code = window.jsQR(image.data, w, h, { inversionAttempts: 'dontInvert' });
        if (code && code.data) handleScannedValue(code.data);
      } catch {}
    };

    qrTimer = setInterval(scanOnce, 220);
    scanOnce();
  } catch {
    scanHint.classList.remove('hidden');
  }
}

qrScanBtn.addEventListener('click', startQrScanner);
const settingsScanBtn = document.getElementById('settingsScanBtn');
if (settingsScanBtn) {
  settingsScanBtn.addEventListener('click', () => {
    closeSettings();
    startQrScanner();
  });
}

if (sessionToken && isMobile) {
  // Reconnecting to a session this phone has used before? Try quietly, but
  // never leave a blank screen: show the connect card if it is not live soon.
  if (getSavedPin(sessionToken)) {
    setTimeout(() => {
      if (!authUnlocked && !isTransportOpen()) phoneConnectCard.classList.remove('hidden');
    }, 1200);
  } else {
    phoneConnectCard.classList.remove('hidden');
  }
  connectWebRTC(sessionToken);
} else if (targetHost && (location.port === '8787' || location.port === '8788')) {
  connectToHost(targetHost);
} else {
  phoneConnectCard.classList.remove('hidden');
}

setInterval(() => {
  if (isTransportOpen()) {
    if (document.visibilityState === 'visible' && authUnlocked && Date.now() - lastDcPongTs > 7000) {
      reconnectAttempts = 0;
      clearTimeout(reconnectTimer);
      if (sessionToken && !manualDisconnect) connectWebRTC(sessionToken);
      return;
    }
    sendControl({ type: relayMode ? 'rp' : 'ping', t: performance.now() });
  }
}, 2000);

// ── Palm Rejection & Haptics ──
function isPalm(e) {
  const thresh = settings.palm_rejection_px;
  if (!thresh || thresh <= 0) return false;
  if (e.pointerType === 'touch') {
    if ((e.width || 0) > thresh || (e.height || 0) > thresh) return true;
  }
  return false;
}

function haptic(ms = 12) {
  if (settings.haptics_enabled && navigator.vibrate) navigator.vibrate(ms);
}

// ── Phone Orientation Toggle (Vertical <-> Horizontal) ──
function isCssRotated() {
  return phoneLandscape && mouseView && mouseView.dataset.deck === 'shown' && window.innerHeight > window.innerWidth;
}

function applyRotationUI() {
  if (!mouseView) return;
  const cssRot = isCssRotated();
  mouseView.dataset.rot = cssRot ? 'landscape-css' : (phoneLandscape ? 'landscape' : 'portrait');
  if (rotateTrigger) rotateTrigger.classList.toggle('active', phoneLandscape);
}

async function togglePhoneOrientation() {
  sound.unlock();
  phoneLandscape = !phoneLandscape;
  try { localStorage.setItem('mobimouse_landscape', phoneLandscape ? '1' : '0'); } catch {}
  try {
    if (phoneLandscape) {
      if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock('landscape');
      }
    } else if (screen.orientation && screen.orientation.unlock) {
      screen.orientation.unlock();
    }
  } catch {}
  applyRotationUI();
  haptic(14);
}

if (rotateTrigger) {
  rotateTrigger.addEventListener('pointerdown', (e) => e.stopPropagation());
  rotateTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePhoneOrientation();
  });
}
window.addEventListener('resize', applyRotationUI);
window.addEventListener('orientationchange', applyRotationUI);

// ── Trackpad Surface (Full-Screen MacBook-Style Gestures) ──
const activePointers = new Map();
let tapStartTime = 0;
let tapMoved = false;
let tapTotalDist = 0;
let maxPointersInGesture = 0;
let lastSingleTapTs = 0;
let lastSingleTapX = 0;
let lastSingleTapY = 0;
let tapDragCandidate = false;
let tapDragging = false;

const TRACKPAD_UI_IGNORE = '.button-cluster, .top-bar, .corner-btn, .volume-popover, .desk-actions, .connect-card, .settings-sheet';

// ── macOS-style trackpad acceleration ──
// Gain is derived from how fast the finger is moving (px per ms), not from the
// size of a single pointer event. Event size depends on the phone's touch
// sample rate, so the old per-event curve made a fast flick feel slow on a
// 120 Hz screen and twitchy on a slow one. Slow drags stay near 1:1 for
// precision; a fast swipe ramps to ~5x so a short flick crosses the screen.
const TP_GAIN_REF = 0.45; // 450 px/s — middle of the curve
let tpSpeed = 0; // smoothed finger speed, px/ms

function trackpadGain(speedPxPerMs, sensitivity) {
  const sens = Number.isFinite(sensitivity) && sensitivity > 0 ? sensitivity : 1.4;
  const v = Math.max(0, Number.isFinite(speedPxPerMs) ? speedPxPerMs : 0);
  const curve = 0.72 + 2.1 * Math.pow(v / TP_GAIN_REF, 0.78);
  return Math.max(0.4, Math.min(5.8, (curve * sens) / 1.4));
}

mouseView.addEventListener('pointerdown', (e) => {
  if (!authUnlocked) return;
  if (settings.tracking_mode === 'desk') {
    if (!e.target.closest(TRACKPAD_UI_IGNORE) || isPalm(e)) {
      fusion.suppressMotion(160, true);
    }
    return;
  }
  if (e.target.closest(TRACKPAD_UI_IGNORE)) return;
  if (isPalm(e)) return;
  sound.unlock();
  mouseView.setPointerCapture(e.pointerId);
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: 0 });
  if (activePointers.size === 1) {
    tpSpeed = 0;
    const now = performance.now();
    tapStartTime = now;
    tapMoved = false;
    tapTotalDist = 0;
    maxPointersInGesture = 1;
    // Double-tap-and-drag: if a 2nd single-finger touch lands quickly near the last tap,
    // dragging holds the left mouse button down to draw selection boxes or drag windows.
    tapDragCandidate = (now - lastSingleTapTs) < 280 && Math.hypot(e.clientX - lastSingleTapX, e.clientY - lastSingleTapY) < 36;
    tapDragging = false;
  } else {
    tapDragCandidate = false;
    if (tapDragging) {
      tapDragging = false;
      sendButton(0, 0);
    }
    maxPointersInGesture = Math.max(maxPointersInGesture, activePointers.size);
  }
});

mouseView.addEventListener('pointermove', (e) => {
  if (!authUnlocked || settings.tracking_mode === 'desk') return;
  const prev = activePointers.get(e.pointerId);
  if (!prev || isPalm(e)) return;

  // Coalesced events carry the points the browser merged into this frame, so a
  // fast swipe keeps its true path instead of one big jump per frame.
  const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
  const points = coalesced && coalesced.length ? coalesced : [e];

  let dx = 0;
  let dy = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    dx += p.clientX - prev.x;
    dy += p.clientY - prev.y;
    prev.x = p.clientX;
    prev.y = p.clientY;
  }
  const stepDist = Math.hypot(dx, dy);
  tapTotalDist += stepDist;
  if (tapTotalDist > 5) tapMoved = true;

  const now = (typeof e.timeStamp === 'number' && e.timeStamp > 0) ? e.timeStamp : performance.now();
  if (prev.t && now > prev.t) {
    const dt = Math.min(64, Math.max(3, now - prev.t));
    const inst = stepDist / dt;
    const alpha = 1 - Math.exp(-dt / 35);
    tpSpeed += (inst - tpSpeed) * alpha;
  }
  prev.t = now;
  if (stepDist <= 0) return;

  // Map touch deltas cleanly when phone is in software 90-deg landscape mode.
  if (isCssRotated()) {
    const tmp = dx;
    dx = dy;
    dy = -tmp;
  }

  if (activePointers.size === 2) {
    if (tapTotalDist > 10) {
      const dir = settings.natural_scroll ? -1 : 1;
      sendScroll((dy / 16) * settings.scroll_speed * dir);
    }
    return;
  }

  if (activePointers.size === 1) {
    if (tapDragCandidate && !tapDragging && tapTotalDist > 6) {
      tapDragging = true;
      sendButton(0, 1);
      haptic(10);
    }
    const gain = trackpadGain(tpSpeed, settings.sensitivity);
    const sx = dx * gain * (settings.invert_x ? -1 : 1);
    const sy = dy * gain * (settings.invert_y ? -1 : 1);
    sendMove(sx, sy);
  }
});

function handleSurfaceEnd(e) {
  if (!activePointers.has(e.pointerId)) return;
  activePointers.delete(e.pointerId);

  if (activePointers.size === 0) {
    tpSpeed = 0;
    if (tapDragging) {
      tapDragging = false;
      tapDragCandidate = false;
      sendButton(0, 0);
      sound.playClick(false);
      return;
    }

    const elapsed = performance.now() - tapStartTime;
    if (maxPointersInGesture === 1 && !tapMoved && elapsed < 240) {
      lastSurfaceTapTs = performance.now();
      sendButton(0, 2);
      sound.playClick(true);
      haptic(10);
      if (tapDragCandidate) {
        // Completed a crisp double-tap click; reset so a 3rd tap doesn't stick.
        lastSingleTapTs = 0;
      } else {
        lastSingleTapTs = performance.now();
        lastSingleTapX = e.clientX;
        lastSingleTapY = e.clientY;
      }
    } else if (maxPointersInGesture === 2 && tapTotalDist < 18 && elapsed < 280) {
      // Two-finger tap -> right-click context menu ("the box").
      sendButton(1, 2);
      sound.playClick(true);
      haptic(14);
      lastSingleTapTs = 0;
    }
    tapDragCandidate = false;
  }
}

mouseView.addEventListener('pointerup', handleSurfaceEnd);
mouseView.addEventListener('pointercancel', handleSurfaceEnd);

// ── Trackpad keyboard → Mac ──
// When a tap lands in a text box on the computer, the desktop app broadcasts
// text_focus. We then raise the phone's own keyboard (Google/SwiftKey/Safari)
// so it follows the phone orientation, and forward every keystroke to the Mac.
const typeBar = document.getElementById('typeBar');
const typeSink = document.getElementById('typeSink');
const typeCloseBtn = document.getElementById('typeCloseBtn');
const typeOpenBtn = document.getElementById('typeOpenBtn');
let typeBarOpen = false;
let typeComposing = false;
let typeSinkFocused = false;
let lastSurfaceTapTs = 0;

function handleTextFocus(focused) {
  if (!authUnlocked || settings.tracking_mode !== 'trackpad') {
    hideTypeBar();
    return;
  }
  if (focused) showTypeBar();
  else hideTypeBar();
}

function showTypeBar() {
  if (!typeBar || !authUnlocked || settings.tracking_mode !== 'trackpad') return;
  if (settingsSheet && !settingsSheet.classList.contains('hidden')) return;
  if (!typeBarOpen) {
    typeBarOpen = true;
    typeBar.classList.remove('hidden');
    syncTypeBarPosition();
    // Phones only show their on-screen keyboard when focus happens inside a real
    // touch. The Mac reports the text field a few milliseconds after our tap, so
    // try to spend that same touch's activation — and if the browser refuses,
    // the bar stays up and a single tap on it opens the keyboard.
    const recentTouch = performance.now() - lastSurfaceTapTs < 1200;
    if (recentTouch) focusTypeSink();
  }
  if (!typeSinkFocused) {
    typeBar.classList.add('waiting');
  }
}

function focusTypeSink() {
  try {
    typeSink.focus({ preventScroll: true });
  } catch {
    try { typeSink.focus(); } catch {}
  }
}

function hideTypeBar() {
  if (!typeBar) return;
  typeBarOpen = false;
  typeBar.classList.add('hidden');
  typeBar.classList.remove('waiting');
  typeSink.value = '';
  try { typeSink.blur(); } catch {}
}

// Keep the bar sitting on top of the on-screen keyboard (iOS shrinks the visual
// viewport instead of the layout viewport, so a plain fixed element ends up
// hidden behind the keys).
function syncTypeBarPosition() {
  if (!typeBar) return;
  const vv = window.visualViewport;
  if (!vv) return;
  const gap = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
  typeBar.style.bottom = `calc(${Math.round(gap)}px + max(10px, env(safe-area-inset-bottom)))`;
}

if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncTypeBarPosition);
  window.visualViewport.addEventListener('scroll', syncTypeBarPosition);
}

if (DEBUG) window.__mmTextFocus = handleTextFocus;
if (DEBUG) {
  window.__mmDbg = () => ({
    ws: ws ? ws.readyState : null,
    sig: sigWs ? sigWs.readyState : null,
    relay: relayPreferred,
    relayMode,
    dc: rtcDc ? rtcDc.readyState : null,
    pc: rtcPc ? rtcPc.connectionState : null,
    lastTap: lastSurfaceTapTs,
    barOpen: typeBarOpen,
    focused: typeSinkFocused,
    mode: settings.tracking_mode,
    auth: authUnlocked,
  });
}

function flushTypeText() {
  const text = typeSink.value;
  if (!text) return;
  sendControl({ type: 'key_text', text });
  typeSink.value = '';
}

if (typeSink) {
  typeSink.addEventListener('focus', () => {
    typeSinkFocused = true;
    typeBar.classList.remove('waiting');
    syncTypeBarPosition();
  });
  typeSink.addEventListener('blur', () => {
    typeSinkFocused = false;
    if (typeBarOpen) typeBar.classList.add('waiting');
  });
  typeSink.addEventListener('compositionstart', () => { typeComposing = true; });
  typeSink.addEventListener('compositionend', () => {
    typeComposing = false;
    flushTypeText();
  });
  typeSink.addEventListener('input', (e) => {
    if (typeComposing) return;
    const it = e.inputType || '';
    if (it === 'deleteContentBackward') {
      sendControl({ type: 'key_special', key: 'backspace' });
      typeSink.value = '';
      return;
    }
    if (it === 'insertLineBreak' || it === 'insertParagraph') {
      sendControl({ type: 'key_special', key: 'enter' });
      typeSink.value = '';
      return;
    }
    flushTypeText();
  });
  typeSink.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendControl({ type: 'key_special', key: 'enter' });
    } else if (e.key === 'Tab') {
      e.preventDefault();
      sendControl({ type: 'key_special', key: 'tab' });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      sendControl({ type: 'key_special', key: 'escape' });
    }
  });
}

if (typeCloseBtn) {
  typeCloseBtn.addEventListener('click', (e) => {
    e.preventDefault();
    hideTypeBar();
    haptic(8);
  });
}
if (typeBar) {
  // Any tap on the bar itself is a real user gesture — use it to open the
  // keyboard even when the browser refused the automatic focus.
  typeBar.addEventListener('pointerdown', (e) => {
    if (e.target.closest('#typeCloseBtn')) return;
    if (!typeSinkFocused) focusTypeSink();
  });
}
if (typeOpenBtn) {
  typeOpenBtn.addEventListener('click', (e) => {
    e.preventDefault();
    sound.unlock();
    showTypeBar();
  });
}

// ── Left & Right Buttons ──
function bindMouseButton(el, btnIndex) {
  let activeId = null;
  el.addEventListener('pointerdown', (e) => {
    if (isPalm(e)) return;
    e.stopPropagation();
    sound.unlock();
    activeId = e.pointerId;
    el.setPointerCapture(e.pointerId);
    el.classList.add('pressed');
    if (settings.tracking_mode === 'desk') fusion.suppressMotion(85);
    sendButton(btnIndex, 1);
    sound.playClick(true);
    haptic(14);
  });
  const release = (e) => {
    if (activeId !== e.pointerId) return;
    activeId = null;
    el.classList.remove('pressed');
    if (settings.tracking_mode === 'desk') fusion.suppressMotion(75);
    sendButton(btnIndex, 0);
    sound.playClick(false);
  };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
}

bindMouseButton(leftBtn, 0);
bindMouseButton(rightBtn, 1);

// ── Smooth Inertial Scroll Wheel ──
let wheelPointerId = null;
let wheelLastY = 0;
let wheelLastTime = 0;
let wheelVelocity = 0;
let wheelVisualOffset = 0;
let wheelSoundAccum = 0;
let wheelRaf = null;

function stepWheelInertia() {
  if (Math.abs(wheelVelocity) < 0.02) {
    wheelVelocity = 0;
    wheelRaf = null;
    return;
  }
  const dir = settings.natural_scroll ? -1 : 1;
  sendScroll((wheelVelocity * 0.08) * settings.scroll_speed * dir);
  wheelVisualOffset = (wheelVisualOffset + wheelVelocity * 0.9) % 24;
  wheelTrack.style.setProperty('--wheel-offset', `${wheelVisualOffset}px`);

  wheelSoundAccum += Math.abs(wheelVelocity);
  if (wheelSoundAccum >= 14) {
    wheelSoundAccum = 0;
    sound.playScrollTick();
  }
  wheelVelocity *= 0.91;
  wheelRaf = requestAnimationFrame(stepWheelInertia);
}

scrollWheel.addEventListener('pointerdown', (e) => {
  if (isPalm(e)) return;
  e.stopPropagation();
  sound.unlock();
  wheelPointerId = e.pointerId;
  scrollWheel.setPointerCapture(e.pointerId);
  wheelLastY = e.clientY;
  wheelLastTime = performance.now();
  wheelVelocity = 0;
  if (wheelRaf) {
    cancelAnimationFrame(wheelRaf);
    wheelRaf = null;
  }
});

scrollWheel.addEventListener('pointermove', (e) => {
  if (wheelPointerId !== e.pointerId || isPalm(e)) return;
  const now = performance.now();
  const dy = e.clientY - wheelLastY;
  const dt = Math.max(4, now - wheelLastTime);
  wheelLastY = e.clientY;
  wheelLastTime = now;

  const dir = settings.natural_scroll ? -1 : 1;
  sendScroll((dy / 14) * settings.scroll_speed * dir);
  wheelVelocity = (dy / dt) * 16;
  wheelVisualOffset = (wheelVisualOffset + dy) % 24;
  wheelTrack.style.setProperty('--wheel-offset', `${wheelVisualOffset}px`);

  wheelSoundAccum += Math.abs(dy);
  if (wheelSoundAccum >= 18) {
    wheelSoundAccum = 0;
    sound.playScrollTick();
    haptic(6);
  }
});

const releaseWheel = (e) => {
  if (wheelPointerId !== e.pointerId) return;
  wheelPointerId = null;
  if (Math.abs(wheelVelocity) > 0.6 && !wheelRaf) {
    wheelRaf = requestAnimationFrame(stepWheelInertia);
  }
};
scrollWheel.addEventListener('pointerup', releaseWheel);
scrollWheel.addEventListener('pointercancel', releaseWheel);

// ── Table / Desk Sensor Fusion Mode ──
let motionListenerActive = false;
let motionEventCount = 0;
let motionSentCount = 0;
let sensorCheckTimer = null;
let lastMotionTs = 0;

function chromeIntentUrl() {
  return `intent://${location.host}${location.pathname}${location.search}#Intent;scheme=https;package=com.android.chrome;end`;
}

if (openChromeLink && isAndroid) {
  openChromeLink.href = chromeIntentUrl();
  if (navigator.brave && typeof navigator.brave.isBrave === 'function') {
    navigator.brave.isBrave().then((isB) => {
      if (isB) openChromeLink.classList.remove('hidden');
    }).catch(() => {});
  }
}

function scheduleSensorHealthCheck() {
  clearTimeout(sensorCheckTimer);
  if (settings.tracking_mode !== 'desk') {
    sensorAlert.classList.add('hidden');
    return;
  }
  sensorCheckTimer = setTimeout(() => {
    if (settings.tracking_mode === 'desk' && motionEventCount === 0 && isTransportOpen()) {
      const needsIosTap = typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function';
      sensorAlertText.textContent = needsIosTap
        ? 'Tap Allow sensors so moving your phone on the desk moves the cursor.'
        : 'Motion sensors are blocked in this browser. Open MobiMouse in Chrome or Safari and install to your home screen, or use touch mode.';
      allowSensorsBtn.classList.toggle('hidden', !needsIosTap);
      if (sensorChromeBtn && isAndroid && !needsIosTap) {
        sensorChromeBtn.href = chromeIntentUrl();
        sensorChromeBtn.classList.remove('hidden');
      }
      // Calibrating is meaningless until the sensors actually deliver data.
      if (calibrateBtn) calibrateBtn.classList.add('hidden');
      sensorAlert.classList.remove('hidden');
    }
  }, 1400);
}

function onDeviceMotion(e) {
  if (!authUnlocked || settings.tracking_mode !== 'desk') return;
  const accGrav = e.accelerationIncludingGravity;
  const linAcc = e.acceleration;
  const rot = e.rotationRate;
  if ((!accGrav || accGrav.x == null) && (!linAcc || linAcc.x == null)) return;

  const accObj = accGrav && accGrav.x != null
    ? { x: accGrav.x, y: accGrav.y, z: accGrav.z ?? 9.81 }
    : { x: linAcc.x || 0, y: linAcc.y || 0, z: 9.81 };
  const linObj = linAcc && linAcc.x != null ? { x: linAcc.x, y: linAcc.y, z: linAcc.z || 0 } : null;

  // Ignore spoofed all-zero readings (e.g. Brave fingerprinting protection)
  const hasRealSignal =
    Math.abs(accObj.x) > 0.001 ||
    Math.abs(accObj.y) > 0.001 ||
    (accGrav && accGrav.z != null && Math.abs(accGrav.z) > 0.5) ||
    (linObj && (Math.abs(linObj.x) > 0.001 || Math.abs(linObj.y) > 0.001)) ||
    (rot && rot.alpha != null && Math.abs(rot.alpha) > 0.001);
  if (!hasRealSignal) return;

  motionEventCount++;
  if (motionEventCount === 1) {
    sensorAlert.classList.add('hidden');
    if (calibrateBtn) calibrateBtn.classList.remove('hidden');
  }

  const now = performance.now();
  const rawDt = lastMotionTs ? (now - lastMotionTs) / 1000 : 0.016;
  const dt = rawDt > 0.12 ? rawDt : Math.max(0.004, Math.min(0.05, rawDt));
  lastMotionTs = now;

  // W3C / WebKit / Chromium DeviceMotionEvent.rotationRate maps:
  // alpha = X axis (pitch), beta = Y axis (roll), gamma = Z axis (flat-table yaw).
  const toRad = Math.PI / 180;
  const rotObj = rot
    ? {
        x: rot.alpha != null ? rot.alpha * toRad : 0,
        y: rot.beta != null ? rot.beta * toRad : 0,
        z: rot.gamma != null ? rot.gamma * toRad : 0,
      }
    : { x: 0, y: 0, z: 0 };

  const res = fusion.process(dt, accObj, rotObj, linObj);
  if (res.active) {
    if (Math.abs(res.dx) > 0.01 || Math.abs(res.dy) > 0.01) {
      const scale = settings.sensitivity / 1.4;
      let sx;
      let sy;
      if (isCssRotated()) {
        sx = res.dy * scale;
        sy = res.dx * scale;
      } else {
        sx = res.dx * scale;
        sy = res.dy * scale;
      }
      sendMove(sx, sy);
      if (deskTestActive) deskTestFeed(sx, sy);
      motionSentCount++;
    }
  }
  if (DEBUG && motionEventCount % 6 === 0 && sensorLiveDebug) {
    sensorLiveDebug.classList.remove('hidden');
    sensorLiveDebug.textContent = `Events:${motionEventCount} [${res.source || ''}] Dyn:${(res.dyn || 0).toFixed(2)} Spr:${(res.spread || 0).toFixed(2)} ${res.active ? 'ACTIVE' : 'idle'} Sent:${motionSentCount}`;
  }
}

function onDeviceOrientation(e) {
  if (settings.tracking_mode !== 'desk') return;
  if (e.beta == null || e.gamma == null) return;
  fusion.updateOrientation(e.alpha, e.beta, e.gamma);
}

// ── Guided direction check ──
// The desktop can ask the phone to run this: it slides the phone in known
// directions and compares the movement it sends with the direction asked for.
// Everything is measured live while each prompt is on screen, then reported
// back so an inverted axis can be fixed without guessing.
const deskTestEl = document.getElementById('deskTest');
const deskTestStepEl = document.getElementById('deskTestStep');
const deskTestArrowEl = document.getElementById('deskTestArrow');
const deskTestTitleEl = document.getElementById('deskTestTitle');
const deskTestDetailEl = document.getElementById('deskTestDetail');
const deskTestLiveEl = document.getElementById('deskTestLive');
const deskTestProgressEl = document.getElementById('deskTestProgress');
const deskTestCloseBtn = document.getElementById('deskTestClose');

const DESK_TEST_STEPS = [
  { key: 'right', title: 'RIGHT', arrow: '\u2192', vx: 1, vy: 0 },
  { key: 'left', title: 'LEFT', arrow: '\u2190', vx: -1, vy: 0 },
  { key: 'forward', title: 'FORWARD', arrow: '\u2191', vx: 0, vy: -1 },
  { key: 'back', title: 'BACK', arrow: '\u2193', vx: 0, vy: 1 },
  { key: 'ne', title: 'UP-RIGHT', arrow: '\u2197', vx: 0.70711, vy: -0.70711 },
  { key: 'sw', title: 'DOWN-LEFT', arrow: '\u2199', vx: -0.70711, vy: 0.70711 },
];

let deskTestActive = false;
let deskTestIndex = 0;
let deskTestPhase = 'idle';
let deskTestSumX = 0;
let deskTestSumY = 0;
let deskTestLastMoveTs = 0;
let deskTestSegStart = 0;
let deskTestLastLiveTs = 0;
let deskTestResults = [];
let deskTestTimer = null;
let deskTestAdvanceTimer = null;

function deskTestGlyph(vx, vy) {
  const ang = Math.atan2(-vy, vx);
  const dirs = ['\u2192', '\u2197', '\u2191', '\u2196', '\u2190', '\u2199', '\u2193', '\u2198'];
  const idx = Math.round(((ang < 0 ? ang + Math.PI * 2 : ang) / (Math.PI / 4))) % 8;
  return dirs[idx];
}

function deskTestFeed(sx, sy) {
  if (!deskTestActive) return;
  if (deskTestPhase !== 'wait' && deskTestPhase !== 'move') return;
  const mag = Math.hypot(sx, sy);
  if (!(mag > 0.01)) return;
  deskTestSumX += sx;
  deskTestSumY += sy;
  deskTestLastMoveTs = performance.now();
  if (deskTestPhase === 'wait') {
    deskTestPhase = 'move';
    deskTestArrowEl.classList.add('moving');
  }
  const total = Math.hypot(deskTestSumX, deskTestSumY);
  deskTestProgressEl.style.width = `${Math.min(100, (total / 220) * 100)}%`;
  const now = performance.now();
  if (now - deskTestLastLiveTs > 120) {
    deskTestLastLiveTs = now;
    deskTestLiveEl.className = 'desk-test-live';
    deskTestLiveEl.textContent = `Cursor moved ${Math.round(total)} px ${deskTestGlyph(deskTestSumX, deskTestSumY)}`;
    sendControl({
      type: 'desk_test',
      action: 'live',
      index: deskTestIndex,
      key: DESK_TEST_STEPS[deskTestIndex].key,
      dx: Math.round(sx * 100) / 100,
      dy: Math.round(sy * 100) / 100,
      sumX: Math.round(deskTestSumX),
      sumY: Math.round(deskTestSumY),
    });
  }
}

function deskTestShowStep() {
  const step = DESK_TEST_STEPS[deskTestIndex];
  deskTestSumX = 0;
  deskTestSumY = 0;
  deskTestLastMoveTs = 0;
  deskTestSegStart = performance.now();
  deskTestPhase = 'wait';
  deskTestStepEl.textContent = `Step ${deskTestIndex + 1} of ${DESK_TEST_STEPS.length}`;
  deskTestArrowEl.textContent = step.arrow;
  deskTestArrowEl.classList.remove('moving');
  deskTestTitleEl.textContent = `Slide the phone ${step.title}`;
  deskTestDetailEl.textContent = step.key === 'forward'
    ? 'Push it away from you, roughly 20 cm, then stop.'
    : step.key === 'back'
      ? 'Pull it toward you, roughly 20 cm, then stop.'
      : 'Keep it flat on the desk, slide about 20 cm, then stop.';
  deskTestLiveEl.className = 'desk-test-live';
  deskTestLiveEl.textContent = 'Waiting for movement\u2026';
  deskTestProgressEl.style.width = '0%';
}

function deskTestTick() {
  if (!deskTestActive || deskTestPhase === 'pause' || deskTestPhase === 'done') return;
  const now = performance.now();
  const total = Math.hypot(deskTestSumX, deskTestSumY);
  const timeout = now - deskTestSegStart > 8000;
  if (deskTestPhase === 'wait') {
    if (timeout) deskTestFinishSegment();
    return;
  }
  if (deskTestPhase === 'move' && ((now - deskTestLastMoveTs > 280 && total > 12) || timeout)) {
    deskTestFinishSegment();
  }
}

function deskTestFinishSegment() {
  if (!deskTestActive || deskTestPhase === 'pause' || deskTestPhase === 'done') return;
  deskTestPhase = 'pause';
  const step = DESK_TEST_STEPS[deskTestIndex];
  const total = Math.hypot(deskTestSumX, deskTestSumY);
  let verdict = 'none';
  let align = 0;
  if (total >= 12) {
    align = (deskTestSumX * step.vx + deskTestSumY * step.vy) / total;
    verdict = align > 0.55 ? 'ok' : align < -0.55 ? 'inverted' : 'sideways';
  }
  const result = {
    key: step.key,
    verdict,
    align: Math.round(align * 100) / 100,
    dx: Math.round(deskTestSumX),
    dy: Math.round(deskTestSumY),
    total: Math.round(total),
  };
  deskTestResults.push(result);
  sendControl({
    type: 'desk_test',
    action: 'result',
    index: deskTestIndex,
    key: result.key,
    verdict,
    align: result.align,
    dx: result.dx,
    dy: result.dy,
    total: result.total,
  });

  deskTestLiveEl.className = `desk-test-live ${verdict === 'ok' ? 'good' : verdict === 'inverted' ? 'bad' : ''}`;
  deskTestLiveEl.textContent = verdict === 'ok'
    ? '\u2713 Correct direction'
    : verdict === 'inverted'
      ? '\u2717 Moved the opposite way'
      : verdict === 'sideways'
        ? 'Mostly sideways \u2014 try a straight slide'
        : 'No movement \u2014 slide about 20 cm';
  deskTestProgressEl.style.width = '100%';

  deskTestIndex++;
  clearTimeout(deskTestAdvanceTimer);
  deskTestAdvanceTimer = setTimeout(() => {
    if (!deskTestActive) return;
    if (deskTestIndex >= DESK_TEST_STEPS.length) deskTestFinish();
    else deskTestShowStep();
  }, verdict === 'ok' ? 900 : 1500);
}

function deskTestAxisVerdict(values) {
  if (!values.length) return 'unknown';
  if (values.every((a) => a < -0.4)) return 'inverted';
  if (values.every((a) => a > 0.4)) return 'ok';
  return 'mixed';
}

function deskTestFinish() {
  deskTestPhase = 'done';
  const axes = { x: [], y: [] };
  for (const r of deskTestResults) {
    const step = DESK_TEST_STEPS.find((s) => s.key === r.key);
    if (!step || r.verdict === 'none' || Math.abs(r.align) <= 0.4) continue;
    if (Math.abs(step.vx) > 0.7) axes.x.push(r.align);
    if (Math.abs(step.vy) > 0.7) axes.y.push(r.align);
  }
  const xVerdict = deskTestAxisVerdict(axes.x);
  const yVerdict = deskTestAxisVerdict(axes.y);
  const fixX = xVerdict === 'inverted';
  const fixY = yVerdict === 'inverted';

  if (fixX || fixY) {
    pushSettings({ invert_x: fixX ? !settings.invert_x : settings.invert_x, invert_y: fixY ? !settings.invert_y : settings.invert_y });
    const flipped = [fixX ? 'left/right' : '', fixY ? 'forward/back' : ''].filter(Boolean).join(' and ');
    deskTestStepEl.textContent = 'Fixed';
    deskTestArrowEl.textContent = '\u2713';
    deskTestTitleEl.textContent = `${flipped} flipped`;
    deskTestDetailEl.textContent = 'Try sliding the phone right \u2014 the cursor should follow.';
  } else if (xVerdict === 'ok' && yVerdict === 'ok') {
    deskTestStepEl.textContent = 'All good';
    deskTestArrowEl.textContent = '\u2713';
    deskTestTitleEl.textContent = 'Directions are correct';
    deskTestDetailEl.textContent = 'Cursor follows the phone the way it should.';
  } else {
    deskTestStepEl.textContent = 'Unclear';
    deskTestArrowEl.textContent = '?';
    deskTestTitleEl.textContent = 'Could not read a clear direction';
    deskTestDetailEl.textContent = 'Keep the phone flat and slide about 20 cm for each step.';
  }
  deskTestLiveEl.className = 'desk-test-live';
  deskTestLiveEl.textContent = '';
  deskTestProgressEl.style.width = '100%';

  sendControl({
    type: 'desk_test',
    action: 'done',
    x: xVerdict,
    y: yVerdict,
    fixX,
    fixY,
    invertX: settings.invert_x,
    invertY: settings.invert_y,
    results: deskTestResults,
  });

  clearTimeout(deskTestAdvanceTimer);
  deskTestAdvanceTimer = setTimeout(() => {
    if (deskTestActive) stopDeskTest();
  }, 4200);
}

function startDeskTest() {
  if (!authUnlocked) {
    sendControl({ type: 'desk_test', action: 'status', state: 'offline' });
    return;
  }
  if (deskTestActive) {
    deskTestIndex = 0;
    deskTestResults = [];
    deskTestShowStep();
    return;
  }
  if (settings.tracking_mode !== 'desk') pushSettings({ tracking_mode: 'desk' });
  enableDeskSensors();
  deskTestActive = true;
  deskTestIndex = 0;
  deskTestResults = [];
  deskTestPhase = 'wait';
  deskTestEl.classList.remove('hidden');
  deskTestShowStep();
  clearInterval(deskTestTimer);
  deskTestTimer = setInterval(deskTestTick, 90);
  sendControl({ type: 'desk_test', action: 'status', state: 'running' });
}

function stopDeskTest() {
  deskTestActive = false;
  deskTestPhase = 'idle';
  clearInterval(deskTestTimer);
  clearTimeout(deskTestAdvanceTimer);
  deskTestTimer = null;
  deskTestAdvanceTimer = null;
  deskTestEl.classList.add('hidden');
}

function handleDeskTestMessage(msg) {
  const action = msg.action;
  if (action === 'start') startDeskTest();
  else if (action === 'stop') stopDeskTest();
}

if (deskTestCloseBtn) {
  deskTestCloseBtn.addEventListener('click', () => {
    sendControl({ type: 'desk_test', action: 'status', state: 'cancelled' });
    stopDeskTest();
    haptic(8);
  });
}

if (DEBUG) {
  window.__mmDeskTest = {
    start: startDeskTest,
    stop: stopDeskTest,
    feed: deskTestFeed,
    tick: deskTestTick,
    finishSegment: deskTestFinishSegment,
    finish: deskTestFinish,
    state: () => ({
      active: deskTestActive,
      index: deskTestIndex,
      phase: deskTestPhase,
      sumX: deskTestSumX,
      sumY: deskTestSumY,
      results: deskTestResults.slice(),
      invertX: settings.invert_x,
      invertY: settings.invert_y,
    }),
  };
}

let deskWakeLock = null;
async function keepScreenAwake() {
  if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  if (deskWakeLock && !deskWakeLock.released) return;
  try {
    deskWakeLock = await navigator.wakeLock.request('screen');
  } catch {}
}

async function enableDeskSensors(fromGesture = false) {
  if (!motionListenerActive) {
    window.addEventListener('devicemotion', onDeviceMotion);
    window.addEventListener('deviceorientation', onDeviceOrientation);
    motionListenerActive = true;
  }
  if (fromGesture) {
    keepScreenAwake();
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      try {
        await DeviceMotionEvent.requestPermission();
      } catch {}
    }
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        await DeviceOrientationEvent.requestPermission();
      } catch {}
    }
  }
  scheduleSensorHealthCheck();
}

if (settings.tracking_mode === 'desk') {
  enableDeskSensors(false);
}
// Capture-phase listener ensures iOS requestPermission runs inside a trusted user gesture
window.addEventListener('pointerdown', () => {
  if (settings.tracking_mode === 'desk' && motionEventCount === 0) {
    enableDeskSensors(true);
  }
}, { capture: true, passive: true });

allowSensorsBtn.addEventListener('click', () => enableDeskSensors(true));
switchTrackpadBtn.addEventListener('click', () => {
  sensorAlert.classList.add('hidden');
  pushSettings({ tracking_mode: 'trackpad' });
});

calibrateBtn.addEventListener('click', async () => {
  await enableDeskSensors();
  calibrateBtn.textContent = 'Keep phone flat & still...';
  calibrateBtn.classList.add('calibrating');
  const res = await fusion.startCalibration(1500);
  pushSettings({
    desk_threshold_acc: Number(res.accThreshold.toFixed(3)),
    desk_threshold_rot: Number(res.rotThreshold.toFixed(3)),
  });
  calibrateBtn.textContent = res.ok === false
    ? (res.reason === 'tilted' ? 'Lay phone flat · Tap to retry' : 'Moved too much · Tap to retry')
    : 'Calibrated! Tap to Re-Calibrate';
  calibrateBtn.classList.remove('calibrating');
  haptic(20);
});

// ── Game Mode (Hide On-Screen Nav Bar + Wake Lock + Back Trap) ──
let wakeLock = null;
let gameModeActive = false;

async function toggleGameMode() {
  sound.unlock();
  if (!gameModeActive) {
    try {
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      }
    } catch {}
    try {
      if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    } catch {}
    try { history.pushState({ smartmouseLock: true }, ''); } catch {}
    gameModeActive = true;
    gameModeBtn.classList.add('active');
    gameModeLabel.textContent = 'Locked';
  } else {
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    gameModeActive = false;
    gameModeBtn.classList.remove('active');
    gameModeLabel.textContent = 'Lock';
  }
}

gameModeBtn.addEventListener('click', toggleGameMode);
window.addEventListener('popstate', () => {
  if (!settingsSheet.classList.contains('hidden')) {
    closeSettings(true);
    return;
  }
  if (cameFromMouse && !hubView.classList.contains('hidden')) {
    showMouseView();
    return;
  }
  if (gameModeActive) history.pushState({ smartmouseLock: true }, '');
});
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && gameModeActive) {
    gameModeActive = false;
    gameModeBtn.classList.remove('active');
    gameModeLabel.textContent = 'Lock';
  }
});

// ── Hold-to-Open Helper (Settings & Volume) ──
const HOLD_MS = 400;
const RING_CIRC = 94.25;

function bindHoldGuard(triggerEl, ringEl, onOpen) {
  let timer = null;
  let raf = null;
  let start = 0;
  let startX = 0;
  let startY = 0;
  let activePtrId = null;
  let swallowClickUntil = 0;

  const reset = () => {
    activePtrId = null;
    ringEl.style.strokeDashoffset = RING_CIRC;
    clearTimeout(timer);
    timer = null;
    cancelAnimationFrame(raf);
  };

  const animate = () => {
    const pct = Math.min(1, (performance.now() - start) / HOLD_MS);
    ringEl.style.strokeDashoffset = RING_CIRC * (1 - pct);
    if (pct < 1) raf = requestAnimationFrame(animate);
  };

  triggerEl.addEventListener('pointerdown', (e) => {
    if (isPalm(e) || activePtrId !== null) return;
    e.stopPropagation();
    sound.unlock();
    activePtrId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    if (!settings.settings_hold_guard) {
      reset();
      swallowClickUntil = performance.now() + 360;
      onOpen();
      return;
    }
    start = performance.now();
    animate();
    timer = setTimeout(() => {
      reset();
      swallowClickUntil = performance.now() + 360;
      haptic(18);
      onOpen();
    }, HOLD_MS);
  });

  triggerEl.addEventListener('pointermove', (e) => {
    if (activePtrId !== e.pointerId) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) reset();
  });

  triggerEl.addEventListener('pointerup', (e) => {
    if (activePtrId === e.pointerId) reset();
  });
  triggerEl.addEventListener('pointercancel', reset);
  triggerEl.addEventListener('pointerleave', reset);
  triggerEl.addEventListener('click', (e) => {
    if (performance.now() < swallowClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', reset);
}

bindHoldGuard(settingsTrigger, holdRing, openSettings);
bindHoldGuard(volumeTrigger, volHoldRing, () => {
  if (!settingsSheet.classList.contains('hidden')) closeSettings(false);
  volumePopover.classList.toggle('hidden');
  if (!volumePopover.classList.contains('hidden') && isTransportOpen()) {
    sendControl({ type: 'get_volume' });
  }
});

closeSettingsBtn.addEventListener('click', () => commitSettings());
volCloseBtn.addEventListener('click', () => volumePopover.classList.add('hidden'));

// ── Calibrated 270-deg Rotary Volume Knob (-135deg = 0% to +135deg = 100%) ──
const MIN_KNOB_DEG = -135;
const MAX_KNOB_DEG = 135;
let volPtrId = null;
let volLastAngle = 0;
let volKnobDeg = 0;
let desktopVol = 50;
let desktopMuted = false;
let lastTickVol = 50;
let lastVolSendTs = 0;

function syncVolumeDial(pct, muted = false) {
  desktopVol = Math.max(0, Math.min(100, Math.round(pct)));
  desktopMuted = !!muted;
  volKnobDeg = MIN_KNOB_DEG + (desktopVol / 100) * (MAX_KNOB_DEG - MIN_KNOB_DEG);
  volCap.style.setProperty('--knob-deg', `${volKnobDeg.toFixed(1)}deg`);
  volKnob.setAttribute('aria-valuenow', String(desktopVol));
  if (volPctLabel) volPctLabel.textContent = desktopMuted ? 'Muted' : `${desktopVol}%`;
  volMuteBtn.classList.toggle('muted', desktopMuted);
  volMuteBtn.textContent = desktopMuted ? 'Unmute' : 'Mute';
}
syncVolumeDial(50, false);

function getKnobAngle(e) {
  const rect = volKnob.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  return Math.atan2(e.clientY - cy, e.clientX - cx);
}

let volStepAccum = 0;
const VOL_STEP_PCT = 6.25; // Matches macOS's exact 16-bar native Volume HUD

volKnob.addEventListener('pointerdown', (e) => {
  if (volPtrId !== null || isPalm(e)) return;
  e.stopPropagation();
  sound.unlock();
  volPtrId = e.pointerId;
  volKnob.setPointerCapture(e.pointerId);
  volLastAngle = getKnobAngle(e);
  lastTickVol = desktopVol;
  volStepAccum = 0;
});

volKnob.addEventListener('pointermove', (e) => {
  if (volPtrId !== e.pointerId || isPalm(e)) return;
  const angle = getKnobAngle(e);
  let dRad = angle - volLastAngle;
  if (dRad > Math.PI) dRad -= 2 * Math.PI;
  if (dRad < -Math.PI) dRad += 2 * Math.PI;
  volLastAngle = angle;

  const dDeg = (dRad * 180) / Math.PI;
  const prevVol = desktopVol;
  const nextDeg = Math.max(MIN_KNOB_DEG, Math.min(MAX_KNOB_DEG, volKnobDeg + dDeg));
  const nextVol = Math.round(((nextDeg - MIN_KNOB_DEG) / (MAX_KNOB_DEG - MIN_KNOB_DEG)) * 100);
  const deltaPct = nextVol - prevVol;

  syncVolumeDial(nextVol, false);

  // Drive macOS native media keys (VolumeUp / VolumeDown) on every 1/16th detent:
  // instant (<5 ms) response AND shows the native macOS Volume HUD overlay!
  volStepAccum += deltaPct;
  while (volStepAccum >= VOL_STEP_PCT) {
    volStepAccum -= VOL_STEP_PCT;
    sendVolume(1);
    sound.playVolumeDetent(true);
    haptic(6);
  }
  while (volStepAccum <= -VOL_STEP_PCT) {
    volStepAccum += VOL_STEP_PCT;
    sendVolume(-1);
    sound.playVolumeDetent(false);
    haptic(6);
  }
});

const releaseVolKnob = (e) => {
  if (volPtrId !== e.pointerId) return;
  volPtrId = null;
  volStepAccum = 0;
};
volKnob.addEventListener('pointerup', releaseVolKnob);
volKnob.addEventListener('pointercancel', releaseVolKnob);

volMuteBtn.addEventListener('click', () => {
  sound.unlock();
  sendVolume(0);
  sound.playClick(true);
  haptic(12);
});

// ── Settings staging ──
// Nothing inside the sheet is saved until the user presses Apply, so brushing a
// slider while scrolling can never change the layout by accident. While a value
// is being changed the sheet goes translucent so the deck behind it is visible.
let draftSettings = null;
let previewIdleTimer = null;

function activeSettings() {
  return draftSettings || settings;
}

function markDraftDirty(dirty) {
  if (!closeSettingsBtn) return;
  closeSettingsBtn.classList.toggle('apply-ready', dirty);
  closeSettingsBtn.textContent = dirty ? 'Apply changes' : 'Apply';
}

function stageSettings(patch) {
  if (!draftSettings) draftSettings = { ...settings };
  draftSettings = { ...draftSettings, ...patch };
  markDraftDirty(true);
  applySettingsToUI();
  settingsSheet.classList.add('previewing');
  clearTimeout(previewIdleTimer);
  previewIdleTimer = setTimeout(() => {
    if (draftSettings) settingsSheet.classList.remove('previewing');
  }, 1100);
}

function commitSettings() {
  clearTimeout(previewIdleTimer);
  settingsSheet.classList.remove('previewing');
  if (!draftSettings) {
    closeSettings(false);
    return;
  }
  const next = draftSettings;
  draftSettings = null;
  markDraftDirty(false);
  settings = { ...settings, ...next };
  localStorage.setItem('smartmouse_settings', JSON.stringify(settings));
  applySettingsToUI();
  if (isTransportOpen()) {
    sendControl({ type: 'update_settings', settings });
  }
  sound.playClick(true);
  haptic(12);
  closeSettings(false);
}

function discardDraft() {
  clearTimeout(previewIdleTimer);
  settingsSheet.classList.remove('previewing');
  if (!draftSettings) return;
  draftSettings = null;
  markDraftDirty(false);
  applySettingsToUI();
}

// ── Settings Sync ──
function applySettingsToUI() {
  const s = activeSettings();
  document.documentElement.dataset.desktopTheme = s.desktop_theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.phoneTheme = s.phone_theme === 'light' ? 'light' : 'dark';
  mouseView.dataset.phoneTheme = s.phone_theme === 'light' ? 'light' : 'dark';
  if (desktopThemeBtn) {
    const dark = s.desktop_theme === 'dark';
    const moon = desktopThemeBtn.querySelector('.theme-icon-moon');
    const sun = desktopThemeBtn.querySelector('.theme-icon-sun');
    if (moon) moon.classList.toggle('hidden', dark);
    if (sun) sun.classList.toggle('hidden', !dark);
    const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
    desktopThemeBtn.setAttribute('aria-label', label);
    desktopThemeBtn.title = label;
  }
  desktopThemeButtons.forEach((b) => b.classList.toggle('active', b.dataset.dtheme === (s.desktop_theme === 'dark' ? 'dark' : 'light')));
  phoneThemeButtons.forEach((b) => b.classList.toggle('active', b.dataset.ptheme === (s.phone_theme === 'light' ? 'light' : 'dark')));
  syncSettingsAppearance();
  updateThemeColorMeta();

  document.documentElement.style.setProperty('--btn-height', `${s.button_height_pct}dvh`);
  document.documentElement.style.setProperty('--btn-offset', `${s.button_offset_px}px`);
  document.documentElement.style.setProperty('--scroll-width', `${s.scroll_width_pct}%`);

  sound.enabled = s.sound_enabled;
  sound.volume = s.sound_volume;
  fusion.configure({
    sensitivity: s.desk_sensitivity,
    accThreshold: s.desk_threshold_acc,
    rotThreshold: s.desk_threshold_rot,
    invertX: !!s.invert_x,
    invertY: !!s.invert_y,
    onAutoCalibrated: () => {
      if (calibrateBtn && !calibrateBtn.classList.contains('calibrating')) {
        calibrateBtn.textContent = 'Auto-calibrated · Tap to recalibrate';
      }
    },
  });

  if (DEBUG && sensorLiveDebug) {
    sensorLiveDebug.classList.toggle('hidden', s.tracking_mode !== 'desk');
    if (s.tracking_mode === 'desk' && motionEventCount === 0) {
      sensorLiveDebug.textContent = 'Waiting for motion sensors...';
    }
  }
  mouseView.dataset.mode = s.tracking_mode === 'trackpad' ? 'trackpad' : 'desk';
  if (s.tracking_mode !== 'trackpad') hideTypeBar();
  applyRotationUI();
  deskActions.classList.toggle('hidden', s.tracking_mode !== 'desk' || !authUnlocked);
  if (trackpadHint) {
    trackpadHint.classList.toggle('hidden', s.tracking_mode !== 'trackpad' || !authUnlocked);
  }
  if (calibrateBtn) {
    calibrateBtn.classList.toggle('hidden', s.tracking_mode === 'desk' && motionEventCount === 0);
  }
  if (s.tracking_mode === 'desk') enableDeskSensors();
  modeButtons.forEach((b) => b.classList.toggle('active', b.dataset.mode === s.tracking_mode));

  sSensitivity.value = s.sensitivity;
  vSensitivity.textContent = `${Number(s.sensitivity).toFixed(2)}x`;
  sScrollSpeed.value = s.scroll_speed;
  vScrollSpeed.textContent = `${Number(s.scroll_speed).toFixed(1)}x`;
  sNaturalScroll.checked = s.natural_scroll;
  if (sInvertX) sInvertX.checked = !!s.invert_x;
  if (sInvertY) sInvertY.checked = !!s.invert_y;

  sBtnHeight.value = s.button_height_pct;
  vBtnHeight.textContent = `${s.button_height_pct}%`;
  sBtnOffset.value = s.button_offset_px;
  vBtnOffset.textContent = `${s.button_offset_px}px`;
  sScrollWidth.value = s.scroll_width_pct;
  vScrollWidth.textContent = `${s.scroll_width_pct}%`;

  sPalm.value = s.palm_rejection_px;
  vPalm.textContent = s.palm_rejection_px === 0 ? 'Off' : `${s.palm_rejection_px}px`;
  sSoundEnabled.checked = s.sound_enabled;
  sSoundVol.value = s.sound_volume;
  vSoundVol.textContent = `${Math.round(s.sound_volume * 100)}%`;
  sHoldGuard.checked = s.settings_hold_guard;
  sHaptics.checked = s.haptics_enabled;
}

function pushSettings(patch) {
  settings = { ...settings, ...patch };
  localStorage.setItem('smartmouse_settings', JSON.stringify(settings));
  applySettingsToUI();
  if (isTransportOpen()) {
    sendControl({ type: 'update_settings', settings });
  }
}

if (desktopThemeBtn) {
  desktopThemeBtn.addEventListener('click', () => {
    pushSettings({ desktop_theme: settings.desktop_theme === 'dark' ? 'light' : 'dark' });
  });
}

desktopThemeButtons.forEach((btn) => {
  btn.addEventListener('click', () => stageSettings({ desktop_theme: btn.dataset.dtheme }));
});

phoneThemeButtons.forEach((btn) => {
  btn.addEventListener('click', () => stageSettings({ phone_theme: btn.dataset.ptheme }));
});

modeButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    stageSettings({ tracking_mode: btn.dataset.mode });
    if (btn.dataset.mode === 'desk') enableDeskSensors();
  });
});

sSensitivity.addEventListener('input', () => stageSettings({ sensitivity: parseFloat(sSensitivity.value) }));
sScrollSpeed.addEventListener('input', () => stageSettings({ scroll_speed: parseFloat(sScrollSpeed.value) }));
sNaturalScroll.addEventListener('change', () => stageSettings({ natural_scroll: sNaturalScroll.checked }));
if (sInvertX) sInvertX.addEventListener('change', () => stageSettings({ invert_x: sInvertX.checked }));
if (sInvertY) sInvertY.addEventListener('change', () => stageSettings({ invert_y: sInvertY.checked }));
sBtnHeight.addEventListener('input', () => stageSettings({ button_height_pct: parseInt(sBtnHeight.value, 10) }));
sBtnOffset.addEventListener('input', () => stageSettings({ button_offset_px: parseInt(sBtnOffset.value, 10) }));
sScrollWidth.addEventListener('input', () => stageSettings({ scroll_width_pct: parseInt(sScrollWidth.value, 10) }));
sPalm.addEventListener('input', () => stageSettings({ palm_rejection_px: parseInt(sPalm.value, 10) }));
sSoundEnabled.addEventListener('change', () => stageSettings({ sound_enabled: sSoundEnabled.checked }));
sSoundVol.addEventListener('input', () => stageSettings({ sound_volume: parseFloat(sSoundVol.value) }));
sHoldGuard.addEventListener('change', () => stageSettings({ settings_hold_guard: sHoldGuard.checked }));
sHaptics.addEventListener('change', () => stageSettings({ haptics_enabled: sHaptics.checked }));

if (resetDefaultsBtn) {
  let resetMsgTimer = null;
  resetDefaultsBtn.addEventListener('click', () => {
    localStorage.removeItem('smartmouse_wallpaper');
    localStorage.removeItem('smartmouse_wp_dim');
    fusion.resetMotion();
    stageSettings({ ...DEFAULT_SETTINGS });
    sound.playClick(true);
    haptic(16);
    resetDefaultsBtn.textContent = 'Defaults restored';
    if (resetDefaultsNote) resetDefaultsNote.textContent = 'All configuration and theme settings are back to defaults.';
    clearTimeout(resetMsgTimer);
    resetMsgTimer = setTimeout(() => {
      resetDefaultsBtn.textContent = 'Reset to defaults';
      if (resetDefaultsNote) resetDefaultsNote.textContent = 'Restores speed, scroll, layout, and theme back to defaults.';
    }, 2200);
  });
}

applySettingsToUI();
