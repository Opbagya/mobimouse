mod config;
mod mdns;
mod mouse;
mod rtc;
mod tls;

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{header, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::get,
    Json, Router,
};
use config::{load_settings, save_settings, AppSettings, SharedSettings};
use mouse::{
    get_system_volume, macos_access_granted, macos_ax_trusted, open_macos_access_settings,
    request_macos_access, spawn_mouse_thread, MouseBtn, MouseCommand, SpecialKey,
};
use qrcode::{render::svg, QrCode};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    mpsc::Sender,
    Arc, Condvar, Mutex, OnceLock, RwLock,
};
use tokio::sync::broadcast;
use tower_http::cors::{AllowOrigin, CorsLayer};

static SERVER_READY: OnceLock<Arc<(Mutex<bool>, Condvar)>> = OnceLock::new();
static DISCONNECT_TX: OnceLock<broadcast::Sender<()>> = OnceLock::new();

#[cfg(target_os = "macos")]
extern "C" {
    fn mobimouse_run_macos_window(url_utf8: *const std::ffi::c_char);
    fn mobimouse_focus_macos_window();
}

#[cfg(target_os = "macos")]
#[no_mangle]
pub extern "C" fn mobimouse_on_ready() {
    if !macos_access_granted() {
        let _ = request_macos_access();
        if !macos_access_granted() {
            eprintln!(
                "[mouse] Waiting for Accessibility permission. Allow MobiMouse in \
                 System Settings -> Privacy & Security -> Accessibility."
            );
        }
    }
    if let Some(pair) = SERVER_READY.get() {
        let (lock, cvar) = &**pair;
        if let Ok(guard) = lock.lock() {
            let _ = cvar.wait_timeout_while(guard, std::time::Duration::from_secs(3), |ready| !*ready);
        }
    }
}

#[cfg(target_os = "macos")]
#[no_mangle]
pub extern "C" fn mobimouse_on_close() {
    if let Some(tx) = DISCONNECT_TX.get() {
        let _ = tx.send(());
    }
    std::thread::sleep(std::time::Duration::from_millis(120));
    std::process::exit(0);
}

const HTTP_PORT: u16 = 8787;
const HTTPS_PORT: u16 = 8788;

const INDEX_HTML: &str = include_str!("../pages/index.html");
const STYLES_CSS: &str = include_str!("../pages/styles.css");
const APP_JS: &str = include_str!("../pages/app.js");
const JSQR_JS: &str = include_str!("../pages/jsQR.js");
const DESK_FUSION_JS: &str = include_str!("../pages/desk-fusion.js");
const SOUND_JS: &str = include_str!("../pages/sound.js");
const SW_JS: &str = include_str!("../pages/sw.js");
const MANIFEST_JSON: &str = include_str!("../pages/manifest.webmanifest");
const ICON_SVG: &str = include_str!("../pages/icon.svg");

#[derive(Clone)]
pub struct AppState {
    pub mouse_tx: Sender<MouseCommand>,
    pub settings: SharedSettings,
    pub broadcast_tx: broadcast::Sender<String>,
    pub connected_phones: Arc<AtomicUsize>,
    pub lan_ip: Option<IpAddr>,
    pub session_id: String,
    pub pair_pin: String,
    pub disconnect_tx: broadcast::Sender<()>,
}

#[derive(Serialize)]
struct ServerInfo {
    lan_ip: String,
    http_port: u16,
    https_port: u16,
    mdns_host: String,
    http_url: String,
    https_url: String,
    connected_phones: usize,
    os: &'static str,
    accessibility_ok: bool,
    ax_trusted: bool,
    restarting: bool,
}

#[derive(Deserialize)]
struct QrQuery {
    mode: Option<String>,
    s: Option<String>,
}

/// The pairing token. Everything that can move the cursor, reveal the QR or
/// drop the current phone requires it, so another device on the same Wi-Fi
/// cannot take over just by finding the laptop's IP.
fn token_ok(state: &AppState, token: Option<&str>) -> bool {
    token == Some(state.session_id.as_str())
}

#[derive(Deserialize)]
struct TokenQuery {
    s: Option<String>,
}

fn main() {
    let no_open = std::env::args().any(|a| a == "--no-open" || a == "--headless");

    // If MobiMouse is already running, focus its window instead of leaving a dead launch
    if std::net::TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], HTTP_PORT)),
        std::time::Duration::from_millis(150),
    )
    .is_ok()
    {
        if !no_open {
            let _ = ureq::post(&format!("http://127.0.0.1:{HTTP_PORT}/api/focus"))
                .timeout(std::time::Duration::from_millis(600))
                .call();
            #[cfg(not(target_os = "macos"))]
            let _ = open::that(format!("http://127.0.0.1:{HTTP_PORT}/"));
        }
        return;
    }

    let ready_pair = Arc::new((Mutex::new(false), Condvar::new()));
    let _ = SERVER_READY.set(ready_pair.clone());

    #[cfg(target_os = "macos")]
    if !no_open {
        let ready_bg = ready_pair.clone();
        std::thread::Builder::new()
            .name("mobimouse-server".to_string())
            .spawn(move || {
                let Ok(rt) = tokio::runtime::Runtime::new() else {
                    std::process::exit(1);
                };
                rt.block_on(run_server(true, ready_bg));
            })
            .expect("spawn server thread");

        let url = std::ffi::CString::new(format!("http://127.0.0.1:{HTTP_PORT}/")).unwrap();
        unsafe { mobimouse_run_macos_window(url.as_ptr()) };
        return;
    }

    if !macos_access_granted() {
        let _ = request_macos_access();
        if !macos_access_granted() {
            eprintln!(
                "[mouse] Waiting for Accessibility permission. Allow MobiMouse in \
                 System Settings -> Privacy & Security -> Accessibility."
            );
        }
    }

    let Ok(rt) = tokio::runtime::Runtime::new() else {
        eprintln!("[server] failed to start async runtime");
        return;
    };
    rt.block_on(run_server(no_open, ready_pair));
}

async fn run_server(no_open: bool, ready_pair: Arc<(Mutex<bool>, Condvar)>) {
    let lan_ip = local_ip_address::local_ip().ok();

    let settings = Arc::new(RwLock::new(load_settings()));
    let (broadcast_tx, _) = broadcast::channel::<String>(64);
    let mouse_tx = spawn_mouse_thread(broadcast_tx.clone());
    let (disconnect_tx, _) = broadcast::channel::<()>(8);
    let _ = DISCONNECT_TX.set(disconnect_tx.clone());
    let connected_phones = Arc::new(AtomicUsize::new(0));
    let (session_id, pair_pin): (String, String) = {
        use rand::Rng;
        const CHARS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        let mut rng = rand::thread_rng();
        let sid: String = (0..12)
            .map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char)
            .collect();
        let pin = format!("{:04}", rng.gen_range(1000..10000));
        (sid, pin)
    };

    let _mdns = lan_ip.and_then(|ip| mdns::start_mdns(HTTP_PORT, ip));

    let state = AppState {
        mouse_tx,
        settings,
        broadcast_tx,
        connected_phones,
        lan_ip,
        session_id: session_id.clone(),
        pair_pin: pair_pin.clone(),
        disconnect_tx,
    };

    // Start WebRTC DataChannel peer loop (zero certificate warning!)
    rtc::spawn_webrtc_loop(session_id.clone(), state.clone());

    let app = Router::new()
        .route("/", get(serve_index))
        .route("/connect", get(serve_connect))
        .route("/trust", get(serve_trust))
        .route("/styles.css", get(serve_css))
        .route("/app.js", get(serve_app_js))
        .route("/jsQR.js", get(serve_jsqr_js))
        .route("/desk-fusion.js", get(serve_desk_fusion_js))
        .route("/sound.js", get(serve_sound_js))
        .route("/sw.js", get(serve_sw_js))
        .route("/manifest.webmanifest", get(serve_manifest))
        .route("/icon.svg", get(serve_icon))
        .route("/api/info", get(api_info))
        .route("/api/pin", get(api_pin))
        .route("/api/qr.svg", get(api_qr))
        .route("/api/disconnect", axum::routing::post(api_disconnect))
        .route("/api/focus", axum::routing::post(api_focus))
        .route("/api/access", axum::routing::post(api_access))
        .route("/api/selftest", axum::routing::post(api_selftest))
        .route("/ws", get(ws_handler))
        .layer(
            // Only the MobiMouse web app may read responses from this laptop.
            // A random website in the browser cannot fetch the session token
            // (and therefore cannot control the mouse).
            CorsLayer::new()
                .allow_origin(AllowOrigin::predicate(|origin, _| {
                    allowed_origin(origin.as_bytes())
                }))
                .allow_methods(tower_http::cors::Any)
                .allow_headers(tower_http::cors::Any),
        )
        .layer(middleware::from_fn(allow_private_network))
        .with_state(state);

    let ip_str = lan_ip
        .map(|ip| ip.to_string())
        .unwrap_or_else(|| "127.0.0.1".to_string());
    let http_url = format!("http://{ip_str}:{HTTP_PORT}");
    let https_url = format!("https://{ip_str}:{HTTPS_PORT}");
    let pages_qr_url = format!("https://mobimouse.pages.dev/?s={session_id}&host={ip_str}&mode=mouse");

    println!();
    println!("  MobiMouse Receiver (Rust)");
    println!("  ───────────────────────────────────────────────");
    println!("  Phone (Web App)   : {pages_qr_url}");
    println!("  Phone (Local)     : {http_url}");
    println!("  Phone (HTTPS/IMU) : {https_url}");
    println!("  Desktop Passcode  : {pair_pin}");
    println!();
    println!("  Scan on your phone (same Wi-Fi or Phone Hotspot):");
    if let Err(e) = qr2term::print_qr(&pages_qr_url) {
        eprintln!("  (QR print failed: {e})");
    }
    println!();

    // Start LocalSend-style discovery beacon (same-Wi-Fi public IP match on mobimouse.pages.dev)
    if let Some(ip) = lan_ip {
        let host_label = hostname::get()
            .ok()
            .and_then(|s| s.into_string().ok())
            .unwrap_or_else(|| "Laptop".to_string())
            .replace(".local", "");
        let ip_beacon = ip.to_string();
        std::thread::spawn(move || loop {
            let _ = ureq::post("https://mobimouse.pages.dev/api/discover")
                .timeout(std::time::Duration::from_secs(4))
                .send_json(serde_json::json!({
                    "name": host_label,
                    "ip": ip_beacon,
                    "port": HTTPS_PORT,
                    "os": std::env::consts::OS,
                }));
            std::thread::sleep(std::time::Duration::from_secs(15));
        });
    }

    // Start HTTPS server for iOS/Android DeviceMotionEvent + Cloudflare Pages WSS
    let app_https = app.clone();
    tokio::spawn(async move {
        match tls::build_tls_config(lan_ip).await {
            Ok(tls_cfg) => {
                let addr = SocketAddr::from(([0, 0, 0, 0], HTTPS_PORT));
                if let Err(e) = axum_server::bind_rustls(addr, tls_cfg)
                    .serve(app_https.into_make_service())
                    .await
                {
                    eprintln!("[https] Server error: {e}");
                }
            }
            Err(e) => eprintln!("[https] TLS init failed: {e}"),
        }
    });

    if !no_open {
        let dash = format!("http://127.0.0.1:{HTTP_PORT}/");
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(350));
            let _ = open::that(dash);
        });
    }

    let http_addr = SocketAddr::from(([0, 0, 0, 0], HTTP_PORT));
    // Never panic here: a panic would make macOS show "mobimouse quit
    // unexpectedly" and launchd would restart it in a loop. If the port is
    // taken, another copy is already running — just show its window.
    let listener = match tokio::net::TcpListener::bind(http_addr).await {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("[server] cannot listen on {http_addr}: {e}");
            let (lock, cvar) = &*ready_pair;
            if let Ok(mut ready) = lock.lock() {
                *ready = true;
                cvar.notify_all();
            }
            if !no_open {
                let _ = open::that(format!("http://127.0.0.1:{HTTP_PORT}/"));
            }
            return;
        }
    };
    {
        let (lock, cvar) = &*ready_pair;
        if let Ok(mut ready) = lock.lock() {
            *ready = true;
            cvar.notify_all();
        }
    }
    if let Err(e) = axum::serve(listener, app).await {
        eprintln!("[server] stopped: {e}");
    }
}

fn is_loopback_host(headers: &axum::http::HeaderMap) -> bool {
    let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    host.starts_with("127.0.0.1") || host.starts_with("localhost")
}

async fn serve_index(
    headers: axum::http::HeaderMap,
    State(state): State<AppState>,
) -> Response {
    // Only the local computer opening 127.0.0.1 / localhost receives the
    // session token so it can display the full homepage + Connect QR/Passcode
    // modal. Devices on the Wi-Fi never receive the token from this HTML.
    let body = if is_loopback_host(&headers) {
        let inject = format!(
            "<script>window.__LOCAL_TOKEN__={};</script></head>",
            serde_json::to_string(&state.session_id).unwrap_or_else(|_| "\"\"".to_string())
        );
        INDEX_HTML.replace("</head>", &inject)
    } else {
        INDEX_HTML.to_string()
    };
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::X_FRAME_OPTIONS, "SAMEORIGIN"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body,
    )
        .into_response()
}

async fn serve_connect(
    headers: axum::http::HeaderMap,
    State(state): State<AppState>,
) -> Response {
    serve_index(headers, State(state)).await
}

async fn serve_trust() -> Html<&'static str> {
    Html("<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'><style>body{background:#111315;color:#F5F5F2;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center}a{color:#FF5A1F;font-weight:600}</style></head><body><div><h2>Laptop Trusted</h2><p>You can close this tab and return to MobiMouse.</p></div></body></html>")
}

fn asset(content: &'static str, mime: &'static str) -> Response {
    (StatusCode::OK, [(header::CONTENT_TYPE, mime)], content).into_response()
}

/// Origins allowed to read the local receiver's responses.
fn allowed_origin(origin: &[u8]) -> bool {
    if origin == b"http://127.0.0.1:8787" || origin == b"http://localhost:8787" {
        return true;
    }
    origin == b"https://mobimouse.pages.dev"
        || (origin.starts_with(b"https://") && origin.ends_with(b".mobimouse.pages.dev"))
}

/// Chrome's Private Network Access check: a public website may only call a
/// service on 127.0.0.1 if that service opts in. This lets the MobiMouse web
/// hub read the QR code from the local receiver.
async fn allow_private_network(
    req: axum::http::Request<axum::body::Body>,
    next: Next,
) -> Response {
    let mut res = next.run(req).await;
    res.headers_mut().insert(
        header::HeaderName::from_static("access-control-allow-private-network"),
        header::HeaderValue::from_static("true"),
    );
    res
}

async fn serve_css() -> Response {
    asset(STYLES_CSS, "text/css; charset=utf-8")
}

async fn serve_app_js() -> Response {
    asset(APP_JS, "application/javascript; charset=utf-8")
}

async fn serve_jsqr_js() -> Response {
    asset(JSQR_JS, "application/javascript; charset=utf-8")
}

async fn serve_desk_fusion_js() -> Response {
    asset(DESK_FUSION_JS, "application/javascript; charset=utf-8")
}

async fn serve_sound_js() -> Response {
    asset(SOUND_JS, "application/javascript; charset=utf-8")
}

async fn serve_sw_js() -> Response {
    asset(SW_JS, "application/javascript; charset=utf-8")
}

async fn serve_manifest() -> Response {
    asset(MANIFEST_JSON, "application/manifest+json; charset=utf-8")
}

async fn serve_icon() -> Response {
    asset(ICON_SVG, "image/svg+xml")
}

fn current_lan_ip(state: &AppState) -> String {
    // Re-read the interface instead of using the address captured at launch:
    // laptops move between Wi-Fi networks, and a stale IP in the QR/info makes
    // the phone look in the wrong place.
    local_ip_address::local_ip()
        .ok()
        .or(state.lan_ip)
        .map(|ip| ip.to_string())
        .unwrap_or_else(|| "127.0.0.1".to_string())
}

/// macOS caches `CGPreflightPostEventAccess()` at process startup, so if the
/// user switches Accessibility on while MobiMouse is already open, `ax_trusted`
/// turns true immediately while `accessibility_ok` stays false until relaunch.
/// This waits for the current process to exit and cleanly reopens the `.app`.
fn trigger_access_relaunch() -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::process::{Command, Stdio};
        use std::sync::atomic::{AtomicBool, Ordering as AOrd};

        if std::env::args().any(|a| a == "--restarted-for-access") {
            return false;
        }
        static RESTARTING: AtomicBool = AtomicBool::new(false);
        if !RESTARTING.swap(true, AOrd::SeqCst) {
            eprintln!("[mouse] Accessibility is on but this process predates the grant; restarting once");
            let pid = std::process::id();
            let no_open = std::env::args().any(|a| a == "--no-open" || a == "--headless");
            let exe = std::env::current_exe().ok();
            let app_bundle = exe.as_ref().and_then(|p| {
                let b = p.parent()?.parent()?.parent()?;
                if b.extension().and_then(|s| s.to_str()) == Some("app") {
                    Some(b.to_path_buf())
                } else {
                    None
                }
            });

            std::thread::spawn(move || {
                if !no_open {
                    if let Some(app) = app_bundle {
                        let _ = Command::new("/bin/sh")
                            .arg("-c")
                            .arg(r#"p="$1"; app="$2"; while kill -0 "$p" 2>/dev/null; do sleep 0.1; done; open -n "$app" --args --restarted-for-access"#)
                            .arg("_")
                            .arg(pid.to_string())
                            .arg(app)
                            .stdin(Stdio::null())
                            .stdout(Stdio::null())
                            .stderr(Stdio::null())
                            .spawn();
                    } else if let Some(bin) = exe {
                        let _ = Command::new("/bin/sh")
                            .arg("-c")
                            .arg(r#"p="$1"; bin="$2"; while kill -0 "$p" 2>/dev/null; do sleep 0.1; done; exec "$bin" --restarted-for-access"#)
                            .arg("_")
                            .arg(pid.to_string())
                            .arg(bin)
                            .stdin(Stdio::null())
                            .stdout(Stdio::null())
                            .stderr(Stdio::null())
                            .spawn();
                    }
                } else if let Some(bin) = exe {
                    let _ = Command::new("/bin/sh")
                        .arg("-c")
                        .arg(r#"p="$1"; bin="$2"; while kill -0 "$p" 2>/dev/null; do sleep 0.1; done; exec "$bin" --no-open --restarted-for-access"#)
                        .arg("_")
                        .arg(pid.to_string())
                        .arg(bin)
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .spawn();
                }
                std::thread::sleep(std::time::Duration::from_millis(250));
                std::process::exit(0);
            });
        }
        return true;
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

async fn api_info(State(state): State<AppState>) -> Json<ServerInfo> {
    let ip_str = current_lan_ip(&state);
    let post = macos_access_granted();
    let ax = macos_ax_trusted();
    let restarting = if !post && ax {
        trigger_access_relaunch()
    } else {
        false
    };
    Json(ServerInfo {
        lan_ip: ip_str.clone(),
        http_port: HTTP_PORT,
        https_port: HTTPS_PORT,
        mdns_host: "mobimouse.local".to_string(),
        http_url: format!("http://{ip_str}:{HTTP_PORT}"),
        https_url: format!("https://{ip_str}:{HTTPS_PORT}"),
        connected_phones: state.connected_phones.load(Ordering::Relaxed),
        os: std::env::consts::OS,
        accessibility_ok: post,
        ax_trusted: ax,
        restarting,
    })
}

/// Move the cursor a little and report what macOS thinks of us. Used by the
/// "Test cursor" button on the Connect page, and it restarts the receiver once
/// if the toggle is on but this process was started before the grant.
async fn api_selftest(
    State(state): State<AppState>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if !token_ok(&state, q.s.as_deref()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let post = macos_access_granted();
    let ax = macos_ax_trusted();
    let restarting = if !post && ax {
        trigger_access_relaunch()
    } else {
        false
    };
    let _ = state.mouse_tx.send(MouseCommand::MoveRel(80.0, 0.0));
    Json(serde_json::json!({
        "ok": true,
        "accessibility_ok": post,
        "ax_trusted": ax,
        "restarting": restarting,
    }))
    .into_response()
}

/// Ask again for the cursor permission and, if it is still off, open the
/// exact System Settings pane. Called by the local Connect page.
async fn api_access(
    State(state): State<AppState>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if !token_ok(&state, q.s.as_deref()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let granted = request_macos_access();
    if !granted {
        if macos_ax_trusted() {
            let restarting = trigger_access_relaunch();
            return Json(serde_json::json!({
                "ok": true,
                "accessibility_ok": false,
                "ax_trusted": true,
                "restarting": restarting,
            }))
            .into_response();
        }
        open_macos_access_settings();
    }
    Json(serde_json::json!({ "ok": true, "accessibility_ok": granted, "restarting": false }))
        .into_response()
}

async fn api_pin(State(state): State<AppState>, Query(q): Query<TokenQuery>) -> Response {
    if !token_ok(&state, q.s.as_deref()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    Json(serde_json::json!({ "pin": state.pair_pin })).into_response()
}

async fn api_disconnect(
    State(state): State<AppState>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if !token_ok(&state, q.s.as_deref()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let _ = state.disconnect_tx.send(());
    Json(serde_json::json!({ "ok": true })).into_response()
}

async fn api_focus(headers: axum::http::HeaderMap) -> Response {
    if !is_loopback_host(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    #[cfg(target_os = "macos")]
    unsafe {
        mobimouse_focus_macos_window();
    }
    Json(serde_json::json!({ "ok": true })).into_response()
}

async fn api_qr(State(state): State<AppState>, Query(q): Query<QrQuery>) -> Response {
    if !token_ok(&state, q.s.as_deref()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let ip_str = current_lan_ip(&state);
    let url = format!("https://mobimouse.pages.dev/?s={}&host={ip_str}&mode=mouse", state.session_id);

    let code = QrCode::new(url.as_bytes()).unwrap();
    let svg_str = code
        .render::<svg::Color>()
        .min_dimensions(200, 200)
        .dark_color(svg::Color("#111315"))
        .light_color(svg::Color("#F5F5F2"))
        .quiet_zone(true)
        .build();

    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "image/svg+xml; charset=utf-8")],
        svg_str,
    )
        .into_response()
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    headers: axum::http::HeaderMap,
    Query(q): Query<TokenQuery>,
    State(state): State<AppState>,
) -> Response {
    if !token_ok(&state, q.s.as_deref()) {
        return (StatusCode::FORBIDDEN, "forbidden").into_response();
    }
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !ws_origin_allowed(origin, host) {
        return (StatusCode::FORBIDDEN, "forbidden").into_response();
    }
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

/// A browser WebSocket carries an Origin that JavaScript cannot forge, so
/// only page origins that belong to MobiMouse may use the direct LAN socket.
fn ws_origin_allowed(origin: Option<&str>, host: &str) -> bool {
    let Some(origin) = origin else { return true };
    if origin == "https://mobimouse.pages.dev" || origin.ends_with(".mobimouse.pages.dev") {
        return true;
    }
    let authority = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
        .unwrap_or(origin);
    authority == host
}

#[derive(Default)]
pub(crate) struct PeerState {
    pub authed: bool,
    pub is_phone: bool,
    pub failed_attempts: u8,
}

pub(crate) struct TextOutcome {
    pub replies: Vec<String>,
    pub disconnect: bool,
}

async fn handle_socket(mut socket: WebSocket, state: AppState) {
    let mut rx = state.broadcast_tx.subscribe();
    let mut peer = PeerState::default();

    // Prompt phone clients for the desktop passcode, while also letting the
    // local dashboard know how many phones are currently connected.
    let status_msg = serde_json::json!({
        "type": "status",
        "connected_phones": state.connected_phones.load(Ordering::Relaxed),
    })
    .to_string();
    let _ = socket.send(Message::Text(status_msg.into())).await;
    let auth_prompt = serde_json::json!({ "type": "auth_required", "pin_length": 4 }).to_string();
    let _ = socket.send(Message::Text(auth_prompt.into())).await;

    loop {
        tokio::select! {
            biased;
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Binary(bin))) => {
                        if peer.authed {
                            handle_binary(&bin, &state.mouse_tx);
                        }
                    }
                    Some(Ok(Message::Text(txt))) => {
                        let outcome = handle_peer_text(&txt, &state, &mut peer);
                        for reply in outcome.replies {
                            let _ = socket.send(Message::Text(reply.into())).await;
                        }
                        if outcome.disconnect {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
            bcast = rx.recv() => {
                if let Ok(msg) = bcast {
                    if socket.send(Message::Text(msg.into())).await.is_err() {
                        break;
                    }
                }
            }
        }
    }

    if peer.is_phone {
        let prev = state
            .connected_phones
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |c| Some(c.saturating_sub(1)))
            .unwrap_or(0);
        let count = prev.saturating_sub(1);
        let status = serde_json::json!({ "type": "status", "connected_phones": count });
        let _ = state.broadcast_tx.send(status.to_string());
    }
}

pub(crate) fn handle_binary(bin: &[u8], mouse_tx: &Sender<MouseCommand>) {
    if bin.is_empty() {
        return;
    }
    match bin[0] {
        // 0x01: MoveRel (f32 dx, f32 dy)
        0x01 if bin.len() >= 9 => {
            let dx = f32::from_le_bytes([bin[1], bin[2], bin[3], bin[4]]);
            let dy = f32::from_le_bytes([bin[5], bin[6], bin[7], bin[8]]);
            if dx.is_finite() && dy.is_finite() {
                let _ = mouse_tx.send(MouseCommand::MoveRel(dx, dy));
            }
        }
        // 0x02: Button (u8 btn, u8 action: 0=up, 1=down, 2=click)
        0x02 if bin.len() >= 3 => {
            let btn = match bin[1] {
                1 => MouseBtn::Right,
                2 => MouseBtn::Middle,
                _ => MouseBtn::Left,
            };
            match bin[2] {
                0 => { let _ = mouse_tx.send(MouseCommand::Button(btn, false)); }
                1 => { let _ = mouse_tx.send(MouseCommand::Button(btn, true)); }
                _ => { let _ = mouse_tx.send(MouseCommand::Click(btn)); }
            }
        }
        // 0x03: Scroll (f32 delta)
        0x03 if bin.len() >= 5 => {
            let delta = f32::from_le_bytes([bin[1], bin[2], bin[3], bin[4]]);
            if delta.is_finite() {
                let _ = mouse_tx.send(MouseCommand::Scroll(delta));
            }
        }
        // 0x04: Volume (i8 dir: +1 up, -1 down, 0 mute)
        0x04 if bin.len() >= 2 => {
            let dir = bin[1] as i8;
            if dir == 0 {
                let _ = mouse_tx.send(MouseCommand::VolumeMute);
            } else {
                let _ = mouse_tx.send(MouseCommand::VolumeStep(dir));
            }
        }
        // 0x05: VolumeSet (u8 pct: 0..=100)
        0x05 if bin.len() >= 2 => {
            let pct = bin[1].min(100);
            let _ = mouse_tx.send(MouseCommand::VolumeSet(pct));
        }
        _ => {}
    }
}

pub(crate) fn handle_peer_text(txt: &str, state: &AppState, peer: &mut PeerState) -> TextOutcome {
    let mut replies = Vec::new();
    let mut disconnect = false;
    let Ok(val) = serde_json::from_str::<serde_json::Value>(txt) else {
        return TextOutcome { replies, disconnect };
    };
    let Some(msg_type) = val.get("type").and_then(|v| v.as_str()) else {
        return TextOutcome { replies, disconnect };
    };

    match msg_type {
        "auth" => {
            let pin = val.get("pin").and_then(|v| v.as_str()).unwrap_or("").trim();
            if pin == state.pair_pin {
                peer.authed = true;
                peer.failed_attempts = 0;
                if !peer.is_phone {
                    peer.is_phone = true;
                    let count = state.connected_phones.fetch_add(1, Ordering::SeqCst) + 1;
                    let status = serde_json::json!({ "type": "status", "connected_phones": count });
                    let _ = state.broadcast_tx.send(status.to_string());
                }
                replies.push(serde_json::json!({ "type": "auth_ok" }).to_string());
                let (vol, muted) = get_system_volume();
                replies.push(
                    serde_json::json!({
                        "type": "volume_state",
                        "volume": vol,
                        "muted": muted,
                    })
                    .to_string(),
                );
                if let Ok(s) = state.settings.read() {
                    replies.push(
                        serde_json::json!({
                            "type": "settings",
                            "settings": *s,
                            "connected_phones": state.connected_phones.load(Ordering::Relaxed),
                        })
                        .to_string(),
                    );
                }
            } else {
                peer.failed_attempts = peer.failed_attempts.saturating_add(1);
                let locked = peer.failed_attempts >= 5;
                let left = 5u8.saturating_sub(peer.failed_attempts);
                replies.push(
                    serde_json::json!({
                        "type": "auth_fail",
                        "locked": locked,
                        "attempts_left": left,
                    })
                    .to_string(),
                );
                if locked {
                    disconnect = true;
                }
            }
        }
        "hello" => {
            if peer.authed
                && val.get("role").and_then(|r| r.as_str()) == Some("phone")
                && !peer.is_phone
            {
                peer.is_phone = true;
                let count = state.connected_phones.fetch_add(1, Ordering::SeqCst) + 1;
                let status = serde_json::json!({ "type": "status", "connected_phones": count });
                let _ = state.broadcast_tx.send(status.to_string());
            }
        }
        "ping" => {
            let t = val.get("t").cloned().unwrap_or(serde_json::json!(0));
            replies.push(serde_json::json!({ "type": "pong", "t": t }).to_string());
        }
        // Latency probe for the relayed fallback. The Worker answers (and eats)
        // anything containing "ping", so relayed probes use this type instead.
        "rp" => {
            let t = val.get("t").cloned().unwrap_or(serde_json::json!(0));
            replies.push(serde_json::json!({ "type": "rpong", "t": t }).to_string());
        }
        "get_volume" => {
            if peer.authed {
                let (vol, muted) = get_system_volume();
                replies.push(
                    serde_json::json!({
                        "type": "volume_state",
                        "volume": vol,
                        "muted": muted,
                    })
                    .to_string(),
                );
            }
        }
        "get_settings" => {
            if peer.authed {
                if let Ok(s) = state.settings.read() {
                    replies.push(
                        serde_json::json!({
                            "type": "settings",
                            "settings": *s,
                            "connected_phones": state.connected_phones.load(Ordering::Relaxed),
                        })
                        .to_string(),
                    );
                }
            }
        }
        "key_text" => {
            if peer.authed {
                if let Some(text) = val.get("text").and_then(|v| v.as_str()) {
                    let safe: String = text.chars().take(128).collect();
                    if !safe.is_empty() {
                        let _ = state.mouse_tx.send(MouseCommand::TypeText(safe));
                    }
                }
            }
        }
        "key_special" => {
            if peer.authed {
                if let Some(k) = val.get("key").and_then(|v| v.as_str()) {
                    let sk = match k {
                        "backspace" => Some(SpecialKey::Backspace),
                        "enter" => Some(SpecialKey::Enter),
                        "tab" => Some(SpecialKey::Tab),
                        "escape" => Some(SpecialKey::Escape),
                        _ => None,
                    };
                    if let Some(key) = sk {
                        let _ = state.mouse_tx.send(MouseCommand::KeyTap(key));
                    }
                }
            }
        }
        // Direction check: the desktop asks the phone to run the guided test,
        // and the phone streams live measurements back through the same relay.
        "desk_test" => {
            if peer.authed {
                let _ = state.broadcast_tx.send(txt.to_string());
            }
        }
        "update_settings" => {
            if peer.authed {
                if let Some(patch) = val.get("settings") {
                    if let Ok(new_settings) = serde_json::from_value::<AppSettings>(patch.clone()) {
                        if let Ok(mut guard) = state.settings.write() {
                            *guard = new_settings.clone();
                            save_settings(&guard);
                        }
                        let out = serde_json::json!({
                            "type": "settings",
                            "settings": new_settings,
                            "connected_phones": state.connected_phones.load(Ordering::Relaxed),
                        })
                        .to_string();
                        let _ = state.broadcast_tx.send(out);
                    }
                }
            }
        }
        _ => {}
    }

    TextOutcome { replies, disconnect }
}
