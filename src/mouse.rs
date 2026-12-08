use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use std::sync::mpsc::{self, Sender};
use std::thread;

#[derive(Debug, Clone)]
pub enum MouseCommand {
    MoveRel(f32, f32),
    Button(MouseBtn, bool), // true = press, false = release
    Click(MouseBtn),
    Scroll(f32),
    VolumeStep(i8), // +1 = up, -1 = down
    VolumeSet(u8),  // 0..=100
    VolumeMute,
    TypeText(String),
    KeyTap(SpecialKey),
}

#[derive(Debug, Clone, Copy)]
pub enum SpecialKey {
    Backspace,
    Enter,
    Tab,
    Escape,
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
        fn AXUIElementCreateSystemWide() -> *const c_void;
        fn AXUIElementCopyAttributeValue(
            element: *const c_void,
            attribute: *const c_void,
            value: *mut *const c_void,
        ) -> i32;
        fn AXUIElementGetPid(element: *const c_void, pid: *mut i32) -> i32;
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
        fn CFStringGetCString(
            the_string: *const c_void,
            buffer: *mut i8,
            buffer_size: isize,
            encoding: u32,
        ) -> bool;
        fn CFGetTypeID(cf: *const c_void) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFBooleanGetTypeID() -> usize;
        fn CFBooleanGetValue(boolean: *const c_void) -> bool;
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

    /// Check whether the currently focused macOS UI element is a text input
    /// (text field, text area, search box, combo box, or editable web field).
    /// The element must also belong to the frontmost app: right after a click on
    /// the desktop or another window macOS keeps reporting the previous text
    /// field for a moment, which used to leave the phone keyboard bar open.
    pub fn focused_is_text_input() -> bool {
        unsafe {
            if !AXIsProcessTrusted() {
                return false;
            }
            let sys = AXUIElementCreateSystemWide();
            if sys.is_null() {
                return false;
            }
            let attr_focused = CFStringCreateWithCString(
                std::ptr::null(),
                b"AXFocusedUIElement\0".as_ptr() as *const i8,
                0x08000100,
            );
            let mut elem: *const c_void = std::ptr::null();
            let err = AXUIElementCopyAttributeValue(sys, attr_focused, &mut elem);
            CFRelease(attr_focused);
            if err != 0 || elem.is_null() {
                CFRelease(sys);
                return false;
            }

            // Which app owns the focused element, and which app is in front?
            let mut elem_pid: i32 = 0;
            let pid_ok = AXUIElementGetPid(elem, &mut elem_pid) == 0 && elem_pid != 0;
            let mut same_app = true;
            let attr_app = CFStringCreateWithCString(
                std::ptr::null(),
                b"AXFocusedApplication\0".as_ptr() as *const i8,
                0x08000100,
            );
            let mut app_el: *const c_void = std::ptr::null();
            if AXUIElementCopyAttributeValue(sys, attr_app, &mut app_el) == 0 && !app_el.is_null() {
                let mut app_pid: i32 = 0;
                if AXUIElementGetPid(app_el, &mut app_pid) == 0 && app_pid != 0 && pid_ok {
                    same_app = app_pid == elem_pid;
                }
                CFRelease(app_el);
            }
            CFRelease(attr_app);
            CFRelease(sys);
            if !same_app {
                CFRelease(elem);
                return false;
            }

            let mut is_text = false;

            let attr_role = CFStringCreateWithCString(
                std::ptr::null(),
                b"AXRole\0".as_ptr() as *const i8,
                0x08000100,
            );
            let mut role_val: *const c_void = std::ptr::null();
            if AXUIElementCopyAttributeValue(elem, attr_role, &mut role_val) == 0 && !role_val.is_null() {
                if CFGetTypeID(role_val) == CFStringGetTypeID() {
                    let mut buf = [0i8; 64];
                    if CFStringGetCString(role_val, buf.as_mut_ptr(), buf.len() as isize, 0x08000100) {
                        let cstr = std::ffi::CStr::from_ptr(buf.as_ptr());
                        if let Ok(role) = cstr.to_str() {
                            if matches!(
                                role,
                                "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField"
                            ) {
                                is_text = true;
                            }
                        }
                    }
                }
                CFRelease(role_val);
            }
            CFRelease(attr_role);

            if !is_text {
                let attr_edit = CFStringCreateWithCString(
                    std::ptr::null(),
                    b"AXEditable\0".as_ptr() as *const i8,
                    0x08000100,
                );
                let mut edit_val: *const c_void = std::ptr::null();
                if AXUIElementCopyAttributeValue(elem, attr_edit, &mut edit_val) == 0 && !edit_val.is_null() {
                    if CFGetTypeID(edit_val) == CFBooleanGetTypeID() && CFBooleanGetValue(edit_val) {
                        is_text = true;
                    }
                    CFRelease(edit_val);
                }
                CFRelease(attr_edit);
            }

            CFRelease(elem);
            is_text
        }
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
fn schedule_text_focus_check(broadcast_tx: &tokio::sync::broadcast::Sender<String>) {
    let tx = broadcast_tx.clone();
    thread::spawn(move || {
        // Give the window server a moment to move focus before asking AX.
        thread::sleep(std::time::Duration::from_millis(110));
        let focused = macos_access::focused_is_text_input();
        let msg = serde_json::json!({
            "type": "text_focus",
            "focused": focused,
        })
        .to_string();
        let _ = tx.send(msg);
    });
}

#[cfg(not(target_os = "macos"))]
fn schedule_text_focus_check(_broadcast_tx: &tokio::sync::broadcast::Sender<String>) {}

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
            if matches!(btn, MouseBtn::Left) && !down {
                schedule_text_focus_check(broadcast_tx);
            }
        }
        MouseCommand::Click(btn) => {
            if let Err(e) = enigo.button(btn.to_enigo(), Direction::Click) {
                log_mouse_error("click", &e.to_string());
            }
            if matches!(btn, MouseBtn::Left) {
                schedule_text_focus_check(broadcast_tx);
            }
        }
        MouseCommand::TypeText(text) => {
            if !text.is_empty() {
                if let Err(e) = enigo.text(&text) {
                    log_mouse_error("type", &e.to_string());
                }
            }
        }
        MouseCommand::KeyTap(k) => {
            let key = match k {
                SpecialKey::Backspace => Key::Backspace,
                SpecialKey::Enter => Key::Return,
                SpecialKey::Tab => Key::Tab,
                SpecialKey::Escape => Key::Escape,
            };
            if let Err(e) = enigo.key(key, Direction::Click) {
                log_mouse_error("key", &e.to_string());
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
