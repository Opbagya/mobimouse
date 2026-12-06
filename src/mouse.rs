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

#[cfg(target_os = "macos")]
fn prompt_macos_accessibility() {
    use std::ffi::c_void;
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFBooleanTrue: *const c_void;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> *const c_void;
        fn CFRelease(cf: *const c_void);
        fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const i8,
            encoding: u32,
        ) -> *const c_void;
    }
    unsafe {
        let key = CFStringCreateWithCString(
            std::ptr::null(),
            b"AXTrustedCheckOptionPrompt\0".as_ptr() as *const i8,
            0x08000100, // kCFStringEncodingUTF8
        );
        let keys = [key];
        let values = [kCFBooleanTrue];
        let dict = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            std::ptr::null(),
            std::ptr::null(),
        );
        let trusted = AXIsProcessTrustedWithOptions(dict);
        if !trusted {
            eprintln!("[mouse] Waiting for macOS Accessibility permission in System Settings...");
        }
        CFRelease(dict);
        CFRelease(key);
    }
}

pub fn spawn_mouse_thread() -> Sender<MouseCommand> {
    let (tx, rx) = mpsc::channel::<MouseCommand>();

    thread::spawn(move || {
        #[cfg(target_os = "macos")]
        prompt_macos_accessibility();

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
