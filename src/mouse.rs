use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use std::sync::mpsc::{self, Sender};
use std::thread;

#[derive(Debug, Clone, Copy)]
pub enum MouseCommand {
    MoveRel(f32, f32),
    Button(MouseBtn, bool), // true = press, false = release
    Click(MouseBtn),
    Scroll(f32),
    VolumeStep(i8), // +1 = up, -1 = down
    VolumeSet(u8),  // 0..=100
    VolumeMute,
}

#[derive(Debug, Clone, Copy)]
pub enum MouseBtn {
    Left,
    Right,
    Middle,
}

impl MouseBtn {
    fn to_enigo(self) -> Button {
        match self {
            MouseBtn::Left => Button::Left,
            MouseBtn::Right => Button::Right,
            MouseBtn::Middle => Button::Middle,
        }
    }
}

/// macOS Accessibility permission ("control this computer").
///
/// Two rules learned the hard way:
///  1. The CoreFoundation dictionary must be built with the *type* callbacks
///     (`kCFTypeDictionaryKeyCallBacks`). With `NULL` callbacks the keys are
///     compared by pointer, `AXIsProcessTrustedWithOptions` fails to find
///     `AXTrustedCheckOptionPrompt`, and macOS segfaults inside `CFGetTypeID`
///     — which killed the app on first launch for every new user.
///  2. It has to run on the main thread so the system dialog is attached to
///     the app properly.
#[cfg(target_os = "macos")]
mod macos_access {
    use std::ffi::c_void;

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
        fn AXIsProcessTrusted() -> bool;
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightPostEventAccess() -> bool;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFBooleanTrue: *const c_void;
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;
        fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const i8,
            encoding: u32,
        ) -> *const c_void;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> *const c_void;
        fn CFRelease(cf: *const c_void);
    }

    /// Is MobiMouse already allowed to move the cursor? Never shows UI.
    pub fn granted() -> bool {
        unsafe { CGPreflightPostEventAccess() }
    }

    /// The Accessibility grant itself (what the System Settings switch sets).
    pub fn ax_trusted() -> bool {
        unsafe { AXIsProcessTrusted() }
    }

    /// Show the real macOS "would like to control this computer" dialog and
    /// add MobiMouse to the Accessibility list. Returns the current answer
    /// (usually `false` until the user clicks Allow).
    pub fn request() -> bool {
        unsafe {
            let key = CFStringCreateWithCString(
                std::ptr::null(),
                b"AXTrustedCheckOptionPrompt\0".as_ptr() as *const i8,
                0x08000100, // kCFStringEncodingUTF8
            );
            if key.is_null() {
                return granted();
            }
            let keys = [key];
            let values = [kCFBooleanTrue];
            let dict = CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks as *const c_void,
                &kCFTypeDictionaryValueCallBacks as *const c_void,
            );
            if dict.is_null() {
                CFRelease(key);
                return granted();
            }
            let trusted = AXIsProcessTrustedWithOptions(dict);
            CFRelease(dict);
            CFRelease(key);
            trusted
        }
    }

    pub fn open_settings() {
        let _ = std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
            .spawn();
    }
}

/// True when this laptop will actually accept cursor commands.
#[cfg(target_os = "macos")]
pub fn macos_access_granted() -> bool {
    macos_access::granted()
}

/// The classic Accessibility ("control this computer") answer, which is what
/// the System Settings toggle switches. Reported next to the post-event answer
/// so a stale or mismatched grant is easy to spot.
#[cfg(target_os = "macos")]
pub fn macos_ax_trusted() -> bool {
    macos_access::ax_trusted()
}

#[cfg(not(target_os = "macos"))]
pub fn macos_ax_trusted() -> bool {
    true
}

#[cfg(not(target_os = "macos"))]
pub fn macos_access_granted() -> bool {
    true
}

/// Trigger the one-time macOS permission prompt (main thread only).
#[cfg(target_os = "macos")]
pub fn request_macos_access() -> bool {
    macos_access::request()
}

#[cfg(not(target_os = "macos"))]
pub fn request_macos_access() -> bool {
    true
}

#[cfg(target_os = "macos")]
pub fn open_macos_access_settings() {
    macos_access::open_settings();
}

#[cfg(not(target_os = "macos"))]
pub fn open_macos_access_settings() {}

/// Read current OS output volume percentage (0..=100) and muted state.
#[cfg(target_os = "macos")]
pub fn get_system_volume() -> (u8, bool) {
    let out = std::process::Command::new("osascript")
        .args(["-e", "get volume settings"])
        .output();
    if let Ok(res) = out {
        if let Ok(s) = String::from_utf8(res.stdout) {
            let mut vol = 50u8;
            let mut muted = false;
            for part in s.split(',') {
                let p = part.trim();
                if let Some(v) = p.strip_prefix("output volume:") {
                    if let Ok(n) = v.trim().parse::<u8>() {
                        vol = n.min(100);
                    }
                } else if let Some(m) = p.strip_prefix("output muted:") {
                    muted = m.trim() == "true";
                }
            }
            return (vol, muted);
        }
    }
    (50, false)
}

#[cfg(not(target_os = "macos"))]
pub fn get_system_volume() -> (u8, bool) {
    (50, false)
}

#[cfg(target_os = "macos")]
fn set_system_volume(pct: u8) {
    let clamped = pct.min(100);
    let _ = std::process::Command::new("osascript")
        .args(["-e", &format!("set volume output volume {clamped}")])
        .status();
}

#[cfg(target_os = "macos")]
fn toggle_system_mute() {
    let (_, muted) = get_system_volume();
    let next = if muted { "false" } else { "true" };
    let _ = std::process::Command::new("osascript")
        .args(["-e", &format!("set volume output muted {next}")])
        .status();
}

pub fn spawn_mouse_thread(broadcast_tx: tokio::sync::broadcast::Sender<String>) -> Sender<MouseCommand> {
    let (tx, rx) = mpsc::channel::<MouseCommand>();

    thread::spawn(move || {
        if !macos_access_granted() {
            eprintln!(
                "[mouse] Accessibility is off — allow MobiMouse in System Settings → \
                 Privacy & Security → Accessibility, then reconnect the phone."
            );
        }

        let mut enigo_opt = Enigo::new(&Settings::default()).ok();
        let mut rem_x: f64 = 0.0;
        let mut rem_y: f64 = 0.0;
        let mut rem_scroll: f64 = 0.0;

        while let Ok(cmd) = rx.recv() {
            if enigo_opt.is_none() {
                enigo_opt = Enigo::new(&Settings::default()).ok();
            }
            let Some(enigo) = enigo_opt.as_mut() else {
                continue;
            };

            match cmd {
                MouseCommand::MoveRel(dx, dy) => {
                    rem_x += dx as f64;
                    rem_y += dy as f64;

                    while let Ok(next) = rx.try_recv() {
                        match next {
                            MouseCommand::MoveRel(nx, ny) => {
                                rem_x += nx as f64;
                                rem_y += ny as f64;
                            }
                            other => {
                                flush_move(enigo, &mut rem_x, &mut rem_y);
                                handle_non_move(enigo, &mut rem_scroll, other, &broadcast_tx);
                                break;
                            }
                        }
                    }

                    flush_move(enigo, &mut rem_x, &mut rem_y);
                }
                MouseCommand::VolumeSet(mut target_pct) => {
                    // Coalesce rapid rotary drags so the desktop jumps cleanly to the latest value.
                    while let Ok(next) = rx.try_recv() {
                        match next {
                            MouseCommand::VolumeSet(p) => target_pct = p,
                            other => {
                                apply_volume_set(enigo, target_pct, &broadcast_tx);
                                handle_non_move(enigo, &mut rem_scroll, other, &broadcast_tx);
                                target_pct = 255;
                                break;
                            }
                        }
                    }
                    if target_pct <= 100 {
                        apply_volume_set(enigo, target_pct, &broadcast_tx);
                    }
                }
                other => handle_non_move(enigo, &mut rem_scroll, other, &broadcast_tx),
            }
        }
    });

    tx
}

fn flush_move(enigo: &mut Enigo, rem_x: &mut f64, rem_y: &mut f64) {
    let ix = rem_x.trunc() as i32;
    let iy = rem_y.trunc() as i32;
    if ix != 0 || iy != 0 {
        *rem_x -= ix as f64;
        *rem_y -= iy as f64;
        if let Err(e) = enigo.move_mouse(ix, iy, Coordinate::Rel) {
            log_mouse_error("move", &e.to_string());
        }
    }
}

/// Report the first few failures instead of swallowing them, so a permission
/// problem is visible in the log instead of looking like a dead connection.
fn log_mouse_error(what: &str, err: &str) {
    use std::sync::atomic::AtomicUsize;
    static SEEN: AtomicUsize = AtomicUsize::new(0);
    let n = SEEN.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    if n < 5 {
        eprintln!("[mouse] {what} failed: {err}");
    }
}

/// Schedule a debounced, non-blocking read of the OS volume state so rapid
/// volume ticks never stall the mouse/input thread behind `osascript`.
fn schedule_volume_sync(broadcast_tx: &tokio::sync::broadcast::Sender<String>) {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let ticket = SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let tx = broadcast_tx.clone();
    thread::spawn(move || {
        thread::sleep(std::time::Duration::from_millis(180));
        if SEQ.load(Ordering::SeqCst) != ticket {
            return;
        }
        let (vol, muted) = get_system_volume();
        let msg = serde_json::json!({
            "type": "volume_state",
            "volume": vol,
            "muted": muted,
        })
        .to_string();
        let _ = tx.send(msg);
    });
}

fn apply_volume_set(
    enigo: &mut Enigo,
    pct: u8,
    broadcast_tx: &tokio::sync::broadcast::Sender<String>,
) {
    let clamped = pct.min(100);
    #[cfg(target_os = "macos")]
    {
        let _ = enigo;
        set_system_volume(clamped);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (enigo, clamped);
    }
    schedule_volume_sync(broadcast_tx);
}

fn handle_non_move(
    enigo: &mut Enigo,
    rem_scroll: &mut f64,
    cmd: MouseCommand,
    broadcast_tx: &tokio::sync::broadcast::Sender<String>,
) {
    match cmd {
        MouseCommand::Button(btn, down) => {
            let dir = if down {
                Direction::Press
            } else {
                Direction::Release
            };
            if let Err(e) = enigo.button(btn.to_enigo(), dir) {
                log_mouse_error("button", &e.to_string());
            }
        }
        MouseCommand::Click(btn) => {
            if let Err(e) = enigo.button(btn.to_enigo(), Direction::Click) {
                log_mouse_error("click", &e.to_string());
            }
        }
        MouseCommand::Scroll(delta) => {
            *rem_scroll += delta as f64;
            let steps = rem_scroll.trunc() as i32;
            if steps != 0 {
                *rem_scroll -= steps as f64;
                if let Err(e) = enigo.scroll(steps, Axis::Vertical) {
                    log_mouse_error("scroll", &e.to_string());
                }
            }
        }
        MouseCommand::VolumeStep(dir) => {
            let key = if dir > 0 { Key::VolumeUp } else { Key::VolumeDown };
            if let Err(e) = enigo.key(key, Direction::Click) {
                log_mouse_error("volume", &e.to_string());
            }
            schedule_volume_sync(broadcast_tx);
        }
        MouseCommand::VolumeSet(pct) => {
            apply_volume_set(enigo, pct, broadcast_tx);
        }
        MouseCommand::VolumeMute => {
            if let Err(e) = enigo.key(Key::VolumeMute, Direction::Click) {
                log_mouse_error("mute", &e.to_string());
            }
            schedule_volume_sync(broadcast_tx);
        }
        MouseCommand::MoveRel(_, _) => {}
    }
}
