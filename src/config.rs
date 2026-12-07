use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub tracking_mode: String, // "trackpad" | "desk"
    pub sensitivity: f32,
    pub scroll_speed: f32,
    pub natural_scroll: bool,
    pub button_height_pct: u8,
    pub button_offset_px: i16,
    pub scroll_width_pct: u8,
    pub palm_rejection_px: u8,
    pub sound_enabled: bool,
    pub sound_volume: f32,
    pub settings_hold_guard: bool,
    pub haptics_enabled: bool,
    pub desk_sensitivity: f32,
    pub desk_threshold_acc: f32,
    pub desk_threshold_rot: f32,
    pub invert_x: bool,
    pub invert_y: bool,
    pub desktop_theme: String, // "light" | "dark"
    pub phone_theme: String,   // "dark" | "light"
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            tracking_mode: "desk".to_string(),
            sensitivity: 1.4,
            scroll_speed: 1.0,
            natural_scroll: cfg!(target_os = "macos"),
            button_height_pct: 42,
            button_offset_px: 12,
            scroll_width_pct: 18,
            palm_rejection_px: 40,
            sound_enabled: true,
            sound_volume: 0.7,
            settings_hold_guard: true,
            haptics_enabled: true,
            desk_sensitivity: 16000.0,
            desk_threshold_acc: 0.18,
            desk_threshold_rot: 0.07,
            invert_x: false,
            invert_y: false,
            desktop_theme: "light".to_string(),
            phone_theme: "dark".to_string(),
        }
    }
}

pub type SharedSettings = Arc<RwLock<AppSettings>>;

fn settings_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)?;
    Some(home.join(".smartmouse").join("settings.json"))
}

pub fn load_settings() -> AppSettings {
    if let Some(path) = settings_path() {
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(parsed) = serde_json::from_str::<AppSettings>(&raw) {
                return parsed;
            }
        }
    }
    AppSettings::default()
}

pub fn save_settings(settings: &AppSettings) {
    if let Some(path) = settings_path() {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(settings) {
            let _ = fs::write(path, json);
        }
    }
}
