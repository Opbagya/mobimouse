import { MouseSound } from '/sound.js';
import { DeskSensorFusion } from '/desk-fusion.js';

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

const sound = new MouseSound();
const fusion = new DeskSensorFusion();

const params = new URLSearchParams(location.search);
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: fullscreen)').matches || window.navigator.standalone === true;
const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.matchMedia('(pointer: coarse)').matches;

let sessionToken = params.get('s') || localStorage.getItem('mobimouse_session') || '';
let targetHost = params.get('host') || localStorage.getItem('smartmouse_host') || '';
if (!targetHost && location.port === '8787') targetHost = location.hostname;
if (!targetHost && location.port === '8788') targetHost = location.hostname;

let settings = {
  tracking_mode: 'desk',
  sensitivity: 1.4,
  scroll_speed: 1.0,
  natural_scroll: false,
  button_height_pct: 42,
  button_offset_px: 12,
  scroll_width_pct: 18,
  palm_rejection_px: 40,
  sound_enabled: true,
  sound_volume: 0.7,
  settings_hold_guard: true,
  haptics_enabled: true,
  desk_sensitivity: 24000,
  desk_threshold_acc: 0.08,
  desk_threshold_rot: 0.05,
};

try {
  const saved = localStorage.getItem('smartmouse_settings');
  if (saved) settings = { ...settings, ...JSON.parse(saved) };
} catch {}

// ── DOM ──
const wallpaperLayer = document.getElementById('wallpaperLayer');
const wallpaperDim = document.getElementById('wallpaperDim');
const hubView = document.getElementById('hubView');
const mouseView = document.getElementById('mouseView');
const settingsSheet = document.getElementById('settingsSheet');

const hubBackBtn = document.getElementById('hubBackBtn');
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
const modeBadge = document.getElementById('modeBadge');
const phoneConnectCard = document.getElementById('phoneConnectCard');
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
const calibrateBtn = document.getElementById('calibrateBtn');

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

const volumeTrigger = document.getElementById('volumeTrigger');
const volHoldRing = document.getElementById('volHoldRing');
const volumePopover = document.getElementById('volumePopover');
const volCloseBtn = document.getElementById('volCloseBtn');
const volKnob = document.getElementById('volKnob');
const volCap = document.getElementById('volCap');
const volMuteBtn = document.getElementById('volMuteBtn');

// Settings inputs
const wpUpload = document.getElementById('wpUpload');
const wpClearBtn = document.getElementById('wpClearBtn');
const sWpDim = document.getElementById('sWpDim');
const vWpDim = document.getElementById('vWpDim');
const modeButtons = document.querySelectorAll('#modeSegmented .seg-btn');
const sSensitivity = document.getElementById('sSensitivity');
const vSensitivity = document.getElementById('vSensitivity');
const sScrollSpeed = document.getElementById('sScrollSpeed');
const vScrollSpeed = document.getElementById('vScrollSpeed');
const sNaturalScroll = document.getElementById('sNaturalScroll');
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

// ── View & History Navigation ──
let cameFromMouse = false;

function showMouseView() {
  cameFromMouse = false;
  hubBackBtn.classList.add('hidden');
  hubView.classList.add('hidden');
  mouseView.classList.remove('hidden');
  switchViewBtn.textContent = 'Setup Guide';
}

function showHubView(fromMouse = false) {
  cameFromMouse = fromMouse;
  hubBackBtn.classList.toggle('hidden', !fromMouse);
  mouseView.classList.add('hidden');
  hubView.classList.remove('hidden');
  switchViewBtn.textContent = 'Mouse Mode';
  window.scrollTo(0, 0);
}

function openSettings() {
  settingsSheet.classList.remove('hidden');
  try { history.pushState({ view: 'settings' }, ''); } catch {}
}

function closeSettings() {
  settingsSheet.classList.add('hidden');
}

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
settingsBackBtn.addEventListener('click', closeSettings);
switchViewBtn.addEventListener('click', () => {
  closeSettings();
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
      osNote.innerHTML = 'On Windows PowerShell: paste and press Enter. Click <strong>Allow access</strong> if Firewall asks.';
    } else {
      installCmd.textContent = 'curl -fsSL https://raw.githubusercontent.com/Opbagya/mobimouse/main/install.sh | sh';
      osNote.innerHTML = 'On Mac Terminal: paste and press Enter. Grant <strong>Accessibility</strong> permission in System Settings.';
    }
  });
});

async function openDesktopQrModal() {
  desktopQrModal.classList.remove('hidden');
  desktopQrBody.innerHTML = '<p style="font-size:13px;color:var(--text-muted);margin:8px 0;">Loading QR code from local receiver...</p>';
  try {
    const res = await fetch('http://127.0.0.1:8787/api/info', { mode: 'cors' });
    if (!res.ok) throw new Error();
    const info = await res.json();
    const statusHtml = info.connected_phones > 0
      ? '<div id="modalConnBanner" style="margin-top:10px;padding:9px 12px;border-radius:10px;background:rgba(47,208,122,0.12);border:1px solid #2FD07A;color:#2FD07A;font-size:12px;font-weight:600;">Phone Connected — You can minimize this window</div>'
      : '<div id="modalConnBanner" style="margin-top:10px;font-size:12px;color:var(--text-muted);">Waiting for phone scan...</div>';
    desktopQrBody.innerHTML = `
      <div style="background:#F5F5F2;border-radius:14px;padding:12px;display:inline-block;margin:8px 0;">
        <img src="http://127.0.0.1:8787/api/qr.svg" width="190" height="190" alt="QR Code" style="display:block;" />
      </div>
      <div style="font-family:var(--font-mono);font-size:12px;color:var(--text-muted);margin-top:6px;">Laptop IP: ${info.lan_ip}</div>
      ${statusHtml}
    `;
    const pollModal = setInterval(async () => {
      if (desktopQrModal.classList.contains('hidden')) { clearInterval(pollModal); return; }
      try {
        const r = await fetch('http://127.0.0.1:8787/api/info', { mode: 'cors' });
        const d = await r.json();
        const b = document.getElementById('modalConnBanner');
        if (b && d.connected_phones > 0) {
          b.style.cssText = 'margin-top:10px;padding:9px 12px;border-radius:10px;background:rgba(47,208,122,0.12);border:1px solid #2FD07A;color:#2FD07A;font-size:12px;font-weight:600;';
          b.textContent = 'Phone Connected — You can minimize this window';
        }
      } catch {}
    }, 1000);
  } catch {
    desktopQrBody.innerHTML = '<p style="font-size:13px;color:var(--warn);margin:8px 0;">Local MobiMouse receiver is not running yet. Open <strong>MobiMouse</strong> from Spotlight / Start Menu first.</p>';
  }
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

// ── Wallpaper Customization ──
function applyWallpaper() {
  const wp = localStorage.getItem('smartmouse_wallpaper') || 'solid:#111315';
  const dim = localStorage.getItem('smartmouse_wp_dim') ?? '0.45';
  wallpaperDim.style.setProperty('--wp-dim', dim);
  sWpDim.value = dim;
  vWpDim.textContent = `${Math.round(parseFloat(dim) * 100)}%`;

  document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.wp === wp));

  if (wp.startsWith('solid:')) {
    wallpaperLayer.style.backgroundImage = 'none';
    wallpaperLayer.style.backgroundColor = wp.slice(6);
    wpClearBtn.classList.add('hidden');
  } else if (wp.startsWith('data:image/')) {
    wallpaperLayer.style.backgroundImage = `url("${wp}")`;
    wpClearBtn.classList.remove('hidden');
  }
}

document.querySelectorAll('.swatch').forEach((btn) => {
  btn.addEventListener('click', () => {
    localStorage.setItem('smartmouse_wallpaper', btn.dataset.wp);
    applyWallpaper();
  });
});

sWpDim.addEventListener('input', () => {
  localStorage.setItem('smartmouse_wp_dim', sWpDim.value);
  applyWallpaper();
});

wpClearBtn.addEventListener('click', () => {
  localStorage.setItem('smartmouse_wallpaper', 'solid:#111315');
  applyWallpaper();
});

wpUpload.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1280;
      let w = img.width;
      let h = img.height;
      if (w > maxDim || h > maxDim) {
        const scale = maxDim / Math.max(w, h);
        w = Math.round(w * scale);
        h = Math.round(h * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      localStorage.setItem('smartmouse_wallpaper', dataUrl);
      applyWallpaper();
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
});

applyWallpaper();

// ── Unified Transport (WebRTC DataChannel Primary + WebSocket Fallback) ──
let ws = null;
let rtcPc = null;
let rtcDc = null;
let reconnectTimer = null;
const moveBuf = new ArrayBuffer(9);
const moveView = new DataView(moveBuf);
const btnBuf = new ArrayBuffer(3);
const btnView = new DataView(btnBuf);
const scrollBuf = new ArrayBuffer(5);
const scrollView = new DataView(scrollBuf);

function isTransportOpen() {
  return (rtcDc && rtcDc.readyState === 'open') || (ws && ws.readyState === WebSocket.OPEN);
}

function sendRaw(buf) {
  if (rtcDc && rtcDc.readyState === 'open') {
    rtcDc.send(buf);
  } else if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(buf);
  }
}

function sendControl(obj) {
  const txt = JSON.stringify(obj);
  if (rtcDc && rtcDc.readyState === 'open') {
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

function handleIncomingText(txt) {
  try {
    const msg = JSON.parse(txt);
    if (msg.type === 'settings' && msg.settings) {
      settings = { ...settings, ...msg.settings };
      applySettingsToUI();
    } else if (msg.type === 'pong') {
      const rtt = Math.max(1, Math.round(performance.now() - msg.t));
      latencyText.textContent = `${rtt}ms`;
    }
  } catch {}
}

function closeAllTransports() {
  clearTimeout(reconnectTimer);
  if (rtcDc) { try { rtcDc.close(); } catch {} rtcDc = null; }
  if (rtcPc) { try { rtcPc.close(); } catch {} rtcPc = null; }
  if (ws) { ws.onclose = null; try { ws.close(); } catch {} ws = null; }
}

async function connectWebRTC(sid) {
  if (!sid) return;
  sessionToken = sid;
  localStorage.setItem('mobimouse_session', sid);
  closeAllTransports();

  statusDot.className = 'dot';
  statusText.textContent = 'Linking';

  try {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });
    rtcPc = pc;
    const dc = pc.createDataChannel('mobimouse', { ordered: false, maxRetransmits: 0 });
    dc.binaryType = 'arraybuffer';
    rtcDc = dc;

    dc.onopen = () => {
      statusDot.className = 'dot connected';
      statusText.textContent = 'Live';
      phoneConnectCard.classList.add('hidden');
      disconnectBtn.classList.remove('hidden');
      sendControl({ type: 'hello', role: 'phone' });
      if (settings.tracking_mode === 'desk') enableDeskSensors();
    };

    dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') handleIncomingText(ev.data);
    };

    dc.onclose = () => {
      statusDot.className = 'dot error';
      statusText.textContent = 'Offline';
      latencyText.textContent = '--ms';
      disconnectBtn.classList.add('hidden');
      phoneConnectCard.classList.remove('hidden');
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    // Wait briefly for local ICE candidates to gather
    await new Promise((res) => {
      if (pc.iceGatheringState === 'complete') return res();
      const t = setTimeout(res, 600);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); }
      };
    });

    await fetch(`/api/signal?s=${encodeURIComponent(sid)}&role=offer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sdp: pc.localDescription.sdp }),
    });

    // Poll for Rust laptop answer (up to 10s)
    for (let i = 0; i < 30; i++) {
      if (rtcPc !== pc) return;
      await new Promise((r) => setTimeout(r, 320));
      const r = await fetch(`/api/signal?s=${encodeURIComponent(sid)}&role=answer`);
      const data = await r.json();
      if (data && data.sdp) {
        await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        return;
      }
    }
    throw new Error('WebRTC timeout');
  } catch {
    statusDot.className = 'dot error';
    statusText.textContent = 'Offline';
    phoneConnectCard.classList.remove('hidden');
  }
}

function connectToHost(host) {
  if (!host) {
    phoneConnectCard.classList.remove('hidden');
    return;
  }
  targetHost = host.replace(/^https?:\/\//, '').split(':')[0].split('/')[0].trim();
  localStorage.setItem('smartmouse_host', targetHost);
  phoneHostInput.value = targetHost;

  closeAllTransports();
  const useSecure = location.protocol === 'https:';
  const port = useSecure ? 8788 : 8787;
  const proto = useSecure ? 'wss:' : 'ws:';

  statusDot.className = 'dot';
  statusText.textContent = 'Linking';

  ws = new WebSocket(`${proto}//${targetHost}:${port}/ws`);
  ws.binaryType = 'arraybuffer';

  ws.onopen = () => {
    statusDot.className = 'dot connected';
    statusText.textContent = 'Live';
    phoneConnectCard.classList.add('hidden');
    disconnectBtn.classList.remove('hidden');
    sendControl({ type: 'hello', role: 'phone' });
    if (settings.tracking_mode === 'desk') enableDeskSensors();
  };

  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') handleIncomingText(ev.data);
  };

  ws.onclose = () => {
    statusDot.className = 'dot error';
    statusText.textContent = 'Offline';
    latencyText.textContent = '--ms';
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

disconnectBtn.addEventListener('click', () => {
  closeAllTransports();
  statusDot.className = 'dot error';
  statusText.textContent = 'Offline';
  latencyText.textContent = '--ms';
  disconnectBtn.classList.add('hidden');
  phoneConnectCard.classList.remove('hidden');
  closeSettings();
});

// ── In-App Fullscreen QR Scanner ──
let qrStream = null;
let qrTimer = null;

function stopQrCam() {
  clearInterval(qrTimer);
  qrTimer = null;
  if (qrStream) {
    qrStream.getTracks().forEach((t) => t.stop());
    qrStream = null;
  }
  qrCamWrap.classList.add('hidden');
}

qrCloseBtn.addEventListener('click', stopQrCam);

qrScanBtn.addEventListener('click', async () => {
  scanHint.classList.add('hidden');
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
    scanHint.classList.remove('hidden');
    return;
  }
  try {
    qrStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    qrVideo.srcObject = qrStream;
    await qrVideo.play();
    qrCamWrap.classList.remove('hidden');

    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    qrTimer = setInterval(async () => {
      try {
        const codes = await detector.detect(qrVideo);
        if (codes.length > 0 && codes[0].rawValue) {
          const url = new URL(codes[0].rawValue);
          const sid = url.searchParams.get('s');
          const h = url.searchParams.get('host');
          if (sid) {
            stopQrCam();
            connectWebRTC(sid);
          } else if (h) {
            stopQrCam();
            connectToHost(h);
          }
        }
      } catch {}
    }, 300);
  } catch {
    scanHint.classList.remove('hidden');
  }
});

if (sessionToken) {
  connectWebRTC(sessionToken);
} else if (targetHost) {
  connectToHost(targetHost);
} else {
  phoneConnectCard.classList.remove('hidden');
}

setInterval(() => {
  if (isTransportOpen()) {
    sendControl({ type: 'ping', t: performance.now() });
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

// ── Trackpad Surface ──
const activePointers = new Map();
let tapStartTime = 0;
let tapMoved = false;
let maxPointersInGesture = 0;

mouseView.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.button-cluster, .top-bar, .corner-settings-btn, .desk-actions, .connect-card, .settings-sheet')) {
    return;
  }
  if (isPalm(e)) return;
  sound.unlock();
  mouseView.setPointerCapture(e.pointerId);
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (activePointers.size === 1) {
    tapStartTime = performance.now();
    tapMoved = false;
    maxPointersInGesture = 1;
  } else {
    maxPointersInGesture = Math.max(maxPointersInGesture, activePointers.size);
  }
});

mouseView.addEventListener('pointermove', (e) => {
  const prev = activePointers.get(e.pointerId);
  if (!prev || isPalm(e)) return;

  const dx = e.clientX - prev.x;
  const dy = e.clientY - prev.y;
  prev.x = e.clientX;
  prev.y = e.clientY;
  if (Math.hypot(dx, dy) > 2.5) tapMoved = true;

  if (activePointers.size === 2) {
    const dir = settings.natural_scroll ? -1 : 1;
    sendScroll((dy / 18) * settings.scroll_speed * dir);
    return;
  }

  if (settings.tracking_mode === 'trackpad' && activePointers.size === 1) {
    const speed = Math.hypot(dx, dy);
    const accel = 1 + 0.07 * Math.min(speed, 14);
    sendMove(dx * settings.sensitivity * accel, dy * settings.sensitivity * accel);
  }
});

function handleSurfaceEnd(e) {
  if (!activePointers.has(e.pointerId)) return;
  activePointers.delete(e.pointerId);
  if (activePointers.size === 0 && !tapMoved && performance.now() - tapStartTime < 220) {
    if (maxPointersInGesture === 1) {
      sendButton(0, 2);
      sound.playClick(true);
      haptic(10);
    } else if (maxPointersInGesture === 2) {
      sendButton(1, 2);
      sound.playClick(true);
      haptic(14);
    }
  }
}

mouseView.addEventListener('pointerup', handleSurfaceEnd);
mouseView.addEventListener('pointercancel', handleSurfaceEnd);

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
    sendButton(btnIndex, 1);
    sound.playClick(true);
    haptic(14);
  });
  const release = (e) => {
    if (activeId !== e.pointerId) return;
    activeId = null;
    el.classList.remove('pressed');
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
let lastMotionTs = 0;

function onDeviceMotion(e) {
  if (settings.tracking_mode !== 'desk') return;
  const accGrav = e.accelerationIncludingGravity;
  const linAcc = e.acceleration;
  const rot = e.rotationRate;
  if ((!accGrav || accGrav.x == null) && (!linAcc || linAcc.x == null)) return;

  const now = performance.now();
  const dt = lastMotionTs ? (now - lastMotionTs) / 1000 : 0.016;
  lastMotionTs = now;

  const rotZ = rot && rot.alpha != null ? (rot.alpha * Math.PI) / 180 : 0;
  const accObj = accGrav && accGrav.x != null ? { x: accGrav.x, y: accGrav.y, z: accGrav.z || 9.81 } : { x: 0, y: 0, z: 9.81 };
  const linObj = linAcc && linAcc.x != null ? { x: linAcc.x, y: linAcc.y, z: linAcc.z || 0 } : null;

  const res = fusion.process(dt, accObj, rotZ, linObj);
  if (res.active && (Math.abs(res.dx) > 0.02 || Math.abs(res.dy) > 0.02)) {
    const scale = settings.sensitivity / 1.4;
    sendMove(res.dx * scale, res.dy * scale);
  }
}

async function enableDeskSensors() {
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    try {
      const perm = await DeviceMotionEvent.requestPermission();
      if (perm !== 'granted') return;
    } catch { return; }
  }
  if (!motionListenerActive) {
    window.addEventListener('devicemotion', onDeviceMotion);
    motionListenerActive = true;
  }
}

if (settings.tracking_mode === 'desk') {
  enableDeskSensors();
}
mouseView.addEventListener('pointerdown', () => {
  if (settings.tracking_mode === 'desk' && !motionListenerActive) {
    enableDeskSensors();
  }
}, { passive: true });

calibrateBtn.addEventListener('click', async () => {
  await enableDeskSensors();
  calibrateBtn.textContent = 'Hold Still (1.8s)...';
  calibrateBtn.classList.add('calibrating');
  await fusion.startCalibration(1800);
  calibrateBtn.textContent = 'Calibrated! Tap to Re-Calibrate';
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
    closeSettings();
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

  const reset = () => {
    ringEl.style.strokeDashoffset = RING_CIRC;
    clearTimeout(timer);
    cancelAnimationFrame(raf);
  };

  const animate = () => {
    const pct = Math.min(1, (performance.now() - start) / HOLD_MS);
    ringEl.style.strokeDashoffset = RING_CIRC * (1 - pct);
    if (pct < 1) raf = requestAnimationFrame(animate);
  };

  triggerEl.addEventListener('pointerdown', (e) => {
    if (isPalm(e)) return;
    e.stopPropagation();
    sound.unlock();
    if (!settings.settings_hold_guard) {
      onOpen();
      return;
    }
    start = performance.now();
    animate();
    timer = setTimeout(() => {
      reset();
      haptic(18);
      onOpen();
    }, HOLD_MS);
  });

  triggerEl.addEventListener('pointerup', reset);
  triggerEl.addEventListener('pointercancel', reset);
  triggerEl.addEventListener('pointerleave', reset);
}

bindHoldGuard(settingsTrigger, holdRing, openSettings);
bindHoldGuard(volumeTrigger, volHoldRing, () => {
  volumePopover.classList.toggle('hidden');
});

closeSettingsBtn.addEventListener('click', closeSettings);
volCloseBtn.addEventListener('click', () => volumePopover.classList.add('hidden'));

// ── 3D Circular Rotary Volume Knob (Single-Finger Locked) ──
let volPtrId = null;
let volLastAngle = 0;
let volKnobDeg = 0;
let volDegAccum = 0;

function getKnobAngle(e) {
  const rect = volKnob.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  return Math.atan2(e.clientY - cy, e.clientX - cx);
}

volKnob.addEventListener('pointerdown', (e) => {
  if (volPtrId !== null || isPalm(e)) return; // Ignore second finger
  e.stopPropagation();
  sound.unlock();
  volPtrId = e.pointerId;
  volKnob.setPointerCapture(e.pointerId);
  volLastAngle = getKnobAngle(e);
});

volKnob.addEventListener('pointermove', (e) => {
  if (volPtrId !== e.pointerId || isPalm(e)) return;
  const angle = getKnobAngle(e);
  let dRad = angle - volLastAngle;
  if (dRad > Math.PI) dRad -= 2 * Math.PI;
  if (dRad < -Math.PI) dRad += 2 * Math.PI;
  volLastAngle = angle;

  const dDeg = (dRad * 180) / Math.PI;
  volKnobDeg += dDeg;
  volCap.style.setProperty('--knob-deg', `${volKnobDeg.toFixed(1)}deg`);

  volDegAccum += dDeg;
  const STEP_DEG = 18;
  while (Math.abs(volDegAccum) >= STEP_DEG) {
    const up = volDegAccum > 0; // Clockwise = volume up
    volDegAccum += up ? -STEP_DEG : STEP_DEG;
    sendVolume(up ? 1 : -1);
    sound.playVolumeDetent(up);
    haptic(10);
  }
});

const releaseVolKnob = (e) => {
  if (volPtrId !== e.pointerId) return;
  volPtrId = null;
};
volKnob.addEventListener('pointerup', releaseVolKnob);
volKnob.addEventListener('pointercancel', releaseVolKnob);

volMuteBtn.addEventListener('click', () => {
  sound.unlock();
  sendVolume(0);
  sound.playClick(true);
  haptic(14);
});

// ── Settings Sync ──
function applySettingsToUI() {
  document.documentElement.style.setProperty('--btn-height', `${settings.button_height_pct}dvh`);
  document.documentElement.style.setProperty('--btn-offset', `${settings.button_offset_px}px`);
  document.documentElement.style.setProperty('--scroll-width', `${settings.scroll_width_pct}%`);

  sound.enabled = settings.sound_enabled;
  sound.volume = settings.sound_volume;
  fusion.configure({
    sensitivity: settings.desk_sensitivity,
    accThreshold: settings.desk_threshold_acc,
    rotThreshold: settings.desk_threshold_rot,
  });

  modeBadge.textContent = settings.tracking_mode === 'desk' ? 'TABLE / DESK' : 'TRACKPAD';
  deskActions.classList.toggle('hidden', settings.tracking_mode !== 'desk');
  if (settings.tracking_mode === 'desk') enableDeskSensors();
  modeButtons.forEach((b) => b.classList.toggle('active', b.dataset.mode === settings.tracking_mode));

  sSensitivity.value = settings.sensitivity;
  vSensitivity.textContent = `${Number(settings.sensitivity).toFixed(2)}x`;
  sScrollSpeed.value = settings.scroll_speed;
  vScrollSpeed.textContent = `${Number(settings.scroll_speed).toFixed(1)}x`;
  sNaturalScroll.checked = settings.natural_scroll;

  sBtnHeight.value = settings.button_height_pct;
  vBtnHeight.textContent = `${settings.button_height_pct}%`;
  sBtnOffset.value = settings.button_offset_px;
  vBtnOffset.textContent = `${settings.button_offset_px}px`;
  sScrollWidth.value = settings.scroll_width_pct;
  vScrollWidth.textContent = `${settings.scroll_width_pct}%`;

  sPalm.value = settings.palm_rejection_px;
  vPalm.textContent = settings.palm_rejection_px === 0 ? 'Off' : `${settings.palm_rejection_px}px`;
  sSoundEnabled.checked = settings.sound_enabled;
  sSoundVol.value = settings.sound_volume;
  vSoundVol.textContent = `${Math.round(settings.sound_volume * 100)}%`;
  sHoldGuard.checked = settings.settings_hold_guard;
  sHaptics.checked = settings.haptics_enabled;
}

function pushSettings(patch) {
  settings = { ...settings, ...patch };
  localStorage.setItem('smartmouse_settings', JSON.stringify(settings));
  applySettingsToUI();
  if (isTransportOpen()) {
    sendControl({ type: 'update_settings', settings });
  }
}

modeButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    pushSettings({ tracking_mode: btn.dataset.mode });
    if (btn.dataset.mode === 'desk') enableDeskSensors();
  });
});

sSensitivity.addEventListener('input', () => pushSettings({ sensitivity: parseFloat(sSensitivity.value) }));
sScrollSpeed.addEventListener('input', () => pushSettings({ scroll_speed: parseFloat(sScrollSpeed.value) }));
sNaturalScroll.addEventListener('change', () => pushSettings({ natural_scroll: sNaturalScroll.checked }));
sBtnHeight.addEventListener('input', () => pushSettings({ button_height_pct: parseInt(sBtnHeight.value, 10) }));
sBtnOffset.addEventListener('input', () => pushSettings({ button_offset_px: parseInt(sBtnOffset.value, 10) }));
sScrollWidth.addEventListener('input', () => pushSettings({ scroll_width_pct: parseInt(sScrollWidth.value, 10) }));
sPalm.addEventListener('input', () => pushSettings({ palm_rejection_px: parseInt(sPalm.value, 10) }));
sSoundEnabled.addEventListener('change', () => pushSettings({ sound_enabled: sSoundEnabled.checked }));
sSoundVol.addEventListener('input', () => pushSettings({ sound_volume: parseFloat(sSoundVol.value) }));
sHoldGuard.addEventListener('change', () => pushSettings({ settings_hold_guard: sHoldGuard.checked }));
sHaptics.addEventListener('change', () => pushSettings({ haptics_enabled: sHaptics.checked }));

applySettingsToUI();
