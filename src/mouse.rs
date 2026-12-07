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

pub fn spawn_mouse_thread() -> Sender<MouseCommand> {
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
                                handle_non_move(enigo, &mut rem_scroll, other);
                                break;
                            }
                        }
                    }

                    flush_move(enigo, &mut rem_x, &mut rem_y);
                }
                other => handle_non_move(enigo, &mut rem_scroll, other),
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

fn handle_non_move(enigo: &mut Enigo, rem_scroll: &mut f64, cmd: MouseCommand) {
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
        }
        MouseCommand::VolumeMute => {
            let _ = enigo.key(Key::VolumeMute, Direction::Click);
        }
        MouseCommand::MoveRel(_, _) => {}
    }
}
