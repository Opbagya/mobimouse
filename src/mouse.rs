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
/// We deliberately use the CoreGraphics preflight/request pair instead of
/// `AXIsProcessTrustedWithOptions`. That older call needs a hand-built
/// CoreFoundation dictionary and, when the app is not trusted yet, it crashed
/// inside HIServices (`EXC_BAD_ACCESS` in `CFGetTypeID`) — which meant a fresh
/// install died before it could serve a single request. These two functions
/// take no arguments, so there is nothing to get wrong, and they are safe to
/// call from any thread.
#[cfg(target_os = "macos")]
mod macos_access {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightPostEventAccess() -> bool;
        fn CGRequestPostEventAccess() -> bool;
    }

    /// Is MobiMouse already allowed to move the cursor? Never shows UI.
    pub fn granted() -> bool {
        unsafe { CGPreflightPostEventAccess() }
    }

    /// Ask macOS once. The first call shows the system "MobiMouse would like to
    /// control this computer" dialog; later calls just report the answer.
    /// Must run on the main thread so the prompt is attached to the app.
    pub fn request() -> bool {
        unsafe { CGRequestPostEventAccess() }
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
        let _ = enigo.move_mouse(ix, iy, Coordinate::Rel);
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
            let _ = enigo.button(btn.to_enigo(), dir);
        }
        MouseCommand::Click(btn) => {
            let _ = enigo.button(btn.to_enigo(), Direction::Click);
        }
        MouseCommand::Scroll(delta) => {
            *rem_scroll += delta as f64;
            let steps = rem_scroll.trunc() as i32;
            if steps != 0 {
                *rem_scroll -= steps as f64;
                let _ = enigo.scroll(steps, Axis::Vertical);
            }
        }
        MouseCommand::VolumeStep(dir) => {
            let key = if dir > 0 { Key::VolumeUp } else { Key::VolumeDown };
            let _ = enigo.key(key, Direction::Click);
        }
        MouseCommand::VolumeMute => {
            let _ = enigo.key(Key::VolumeMute, Direction::Click);
        }
        MouseCommand::MoveRel(_, _) => {}
    }
}
