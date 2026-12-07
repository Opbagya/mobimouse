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
    macos_access_granted, macos_ax_trusted, open_macos_access_settings, request_macos_access,
    spawn_mouse_thread, MouseBtn, MouseCommand,
};
use qrcode::{render::svg, QrCode};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    mpsc::Sender,
    Arc, RwLock,
};
use tokio::sync::broadcast;
use tower_http::cors::{AllowOrigin, CorsLayer};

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

#[tokio::main]
async fn main() {
    let no_open = std::env::args().any(|a| a == "--no-open");

    // If MobiMouse is already running in the background, open its QR/status page instantly and exit
    if std::net::TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], HTTP_PORT)),
        std::time::Duration::from_millis(150),
    )
    .is_ok()
    {
        if !no_open {
            let _ = open::that(format!("http://127.0.0.1:{HTTP_PORT}/connect"));
            // Keep process alive briefly so macOS LaunchServices finishes handoff without "not open anymore"
            std::thread::sleep(std::time::Duration::from_millis(1500));
        }
        return;
    }

    let lan_ip = local_ip_address::local_ip().ok();

    // Ask for the Accessibility permission right here on the main thread.
    // Doing it on a worker thread used to crash the process on first launch,
    // before the receiver was even listening.
    if !macos_access_granted() {
        let _ = request_macos_access();
        if !macos_access_granted() {
            eprintln!(
                "[mouse] Waiting for Accessibility permission. Allow MobiMouse in \
                 System Settings → Privacy & Security → Accessibility."
            );
        }
    }

    let settings = Arc::new(RwLock::new(load_settings()));
    let mouse_tx = spawn_mouse_thread();
    let (broadcast_tx, _) = broadcast::channel::<String>(64);
    let (disconnect_tx, _) = broadcast::channel::<()>(8);
    let connected_phones = Arc::new(AtomicUsize::new(0));
    let session_id: String = {
        use rand::Rng;
        const CHARS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        let mut rng = rand::thread_rng();
        (0..12).map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char).collect()
    };

    let _mdns = lan_ip.and_then(|ip| mdns::start_mdns(HTTP_PORT, ip));

    let state = AppState {
        mouse_tx,
        settings,
        broadcast_tx,
        connected_phones,
        lan_ip,
        session_id: session_id.clone(),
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
        .route("/api/qr.svg", get(api_qr))
        .route("/api/disconnect", axum::routing::post(api_disconnect))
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
        let dash = format!("http://127.0.0.1:{HTTP_PORT}/connect");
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
            if !no_open {
                let _ = open::that(format!("http://127.0.0.1:{HTTP_PORT}/connect"));
            }
            return;
        }
    };
    if let Err(e) = axum::serve(listener, app).await {
        eprintln!("[server] stopped: {e}");
    }
}

async fn serve_index() -> Html<&'static str> {
    Html(INDEX_HTML)
}

async fn serve_connect(State(state): State<AppState>) -> Html<String> {
    Html(CONNECT_HTML.replace("__TOKEN__", &state.session_id))
}

const CONNECT_HTML: &str = r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>MobiMouse — Connect Phone</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<style>
  body{margin:0;min-height:100vh;background:#111315;color:#F5F5F2;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;display:grid;place-items:center;padding:24px}
  .card{width:100%;max-width:380px;background:#181B1F;border:1px solid #2A2F38;border-radius:20px;padding:24px;text-align:center}
  .head{display:flex;align-items:center;justify-content:center;gap:10px;margin-bottom:8px}
  h1{margin:0;font-size:20px;font-weight:600}
  p{margin:0 0 18px;font-size:13px;color:#939AA6}
  .qr{background:#F5F5F2;border-radius:14px;padding:14px;display:inline-block;margin-bottom:14px}
  .qr img{width:200px;height:200px;display:block}
  .pill{display:inline-flex;align-items:center;gap:8px;padding:7px 14px;border-radius:999px;background:#111315;border:1px solid #2A2F38;font-size:12px;font-weight:500}
  .dot{width:8px;height:8px;border-radius:50%;background:#F5A623}
  .dot.live{background:#2FD07A}
  .ip{margin-top:12px;font-family:ui-monospace,Menlo,monospace;font-size:12px;color:#939AA6}
  .main-btn{width:100%;padding:14px 18px;border-radius:14px;border:0;background:#FF5A1F;color:#fff;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit}
  .main-btn:hover{background:#F04E15}
</style>
</head>
<body>
  <div class="card">
    <div class="head"><img src="/icon.svg" width="28" height="28"><h1>MobiMouse</h1></div>
    <p id="intro">Turn your phone into a wireless mouse for this laptop.</p>
    <button id="connectBtn" class="main-btn" type="button">Connect Phone</button>

    <div id="pairing" style="display:none">
      <p style="margin:14px 0 12px;font-size:13px;color:#939AA6;">Scan this QR code with your phone camera, or tap <strong>Scan QR</strong> inside the MobiMouse app.</p>
      <div class="qr"><img src="/api/qr.svg?s=__TOKEN__" alt="QR Code"></div>
      <div><span class="pill"><span class="dot" id="dot"></span><span id="status">Waiting for phone...</span></span></div>
      <div id="connectedBanner" style="display:none;margin-top:14px;padding:10px 14px;border-radius:12px;background:rgba(47,208,122,0.12);border:1px solid #2FD07A;color:#2FD07A;font-size:13px;font-weight:600;">Phone Connected — You can minimize this window</div>
      <button id="disconnectBtn" type="button" style="display:none;margin-top:12px;width:100%;padding:10px 14px;border-radius:12px;background:transparent;border:1px solid #FF5A5F;color:#FF5A5F;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;">Disconnect Phone</button>
    </div>

    <div class="ip" id="ip"></div>
    <button id="testBtn" type="button" style="margin-top:12px;width:100%;padding:10px 14px;border-radius:12px;background:transparent;border:1px solid #2A2F38;color:#C7CCD4;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;">Test cursor</button>
    <div id="testMsg" style="margin-top:8px;font-size:11px;color:#6B7280;line-height:1.4;"></div>
    <div id="permBanner" style="display:none;margin-top:14px;padding:12px 14px;border-radius:12px;background:rgba(255,90,31,0.12);border:1px solid #FF5A1F;text-align:left;">
      <div style="font-size:13px;font-weight:700;color:#FF8A5C;margin-bottom:4px;">One more step: allow cursor control</div>
      <div style="font-size:12px;color:#C7CCD4;line-height:1.45;margin-bottom:10px;">macOS blocks apps from moving the pointer until you allow them. Turn on <strong>MobiMouse</strong> under System Settings → Privacy &amp; Security → Accessibility. This is only used to move your cursor locally.</div>
      <button id="permBtn" type="button" style="width:100%;padding:10px 14px;border-radius:10px;border:0;background:#FF5A1F;color:#fff;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;">Open Accessibility Settings</button>
    </div>
    <div style="margin-top:10px;font-size:11px;color:#6B7280;line-height:1.45;">If macOS asks whether to allow incoming connections, click <strong>Allow</strong>.</div>
  </div>
  <script>
    const pairing=document.getElementById('pairing'),connectBtn=document.getElementById('connectBtn'),intro=document.getElementById('intro');
    const permBanner=document.getElementById('permBanner');
    let permPoll=null;
    function setPerm(ok){
      permBanner.style.display = ok ? 'none' : 'block';
      if(ok && permPoll){clearInterval(permPoll);permPoll=null;}
    }
    function showPairing(){
      connectBtn.style.display='none';intro.style.display='none';pairing.style.display='block';
    }
    function setConn(n){
      const d=document.getElementById('dot'),s=document.getElementById('status'),b=document.getElementById('connectedBanner'),x=document.getElementById('disconnectBtn');
      if(n>0){showPairing();d.classList.add('live');s.textContent=n+' Phone Connected';b.style.display='block';x.style.display='block';}
      else{d.classList.remove('live');s.textContent='Waiting for phone...';b.style.display='none';x.style.display='none';}
    }
    connectBtn.addEventListener('click',()=>{showPairing();document.getElementById('status').textContent='Waiting for phone...';});
    document.getElementById('disconnectBtn').addEventListener('click',()=>{
      fetch('/api/disconnect?s=__TOKEN__',{method:'POST'}).catch(()=>{});
      setConn(0);
    });
    fetch('/api/info').then(r=>r.json()).then(d=>{
      document.getElementById('ip').textContent = 'Laptop IP: ' + d.lan_ip;
      setConn(d.connected_phones);
      setPerm(d.accessibility_ok !== false);
    }).catch(()=>{});
    document.getElementById('testBtn').addEventListener('click',async ()=>{
      const m=document.getElementById('testMsg');
      m.textContent='Moving the cursor…';
      try{
        const r=await fetch('/api/selftest?s=__TOKEN__',{method:'POST'});
        const d=await r.json();
        setPerm(d.accessibility_ok !== false);
        if(d.restarting){
          m.textContent='macOS has the permission but this copy started before you allowed it. Restarting MobiMouse — this page will reconnect.';
          setTimeout(()=>location.reload(),2500);
        }else if(d.accessibility_ok){
          m.textContent='Sent a test move — the cursor should have jumped to the right.';
        }else{
          m.textContent='macOS is still blocking cursor control. Turn MobiMouse on in System Settings → Privacy & Security → Accessibility.';
        }
      }catch{m.textContent='Could not reach the receiver.';}
    });
    document.getElementById('permBtn').addEventListener('click',()=>{
      fetch('/api/access?s=__TOKEN__',{method:'POST'}).catch(()=>{});
      if(!permPoll){
        let tries=0;
        permPoll=setInterval(()=>{
          tries++;
          fetch('/api/info').then(r=>r.json()).then(d=>setPerm(d.accessibility_ok !== false)).catch(()=>{});
          if(tries>20){clearInterval(permPoll);permPoll=null;}
        },2000);
      }
    });
    const ws=new WebSocket('ws://'+location.host+'/ws?s=__TOKEN__');
    ws.onmessage=e=>{try{const m=JSON.parse(e.data);if(m.connected_phones!==undefined)setConn(m.connected_phones);}catch{}};
  </script>
</body>
</html>"#;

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

async fn api_info(State(state): State<AppState>) -> Json<ServerInfo> {
    let ip_str = state
        .lan_ip
        .map(|ip| ip.to_string())
        .unwrap_or_else(|| "127.0.0.1".to_string());
    Json(ServerInfo {
        lan_ip: ip_str.clone(),
        http_port: HTTP_PORT,
        https_port: HTTPS_PORT,
        mdns_host: "mobimouse.local".to_string(),
        http_url: format!("http://{ip_str}:{HTTP_PORT}"),
        https_url: format!("https://{ip_str}:{HTTPS_PORT}"),
        connected_phones: state.connected_phones.load(Ordering::Relaxed),
        os: std::env::consts::OS,
        accessibility_ok: macos_access_granted(),
        ax_trusted: macos_ax_trusted(),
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
    if !post && ax {
        use std::sync::atomic::{AtomicBool, Ordering as AOrd};
        static RESTARTING: AtomicBool = AtomicBool::new(false);
        if !RESTARTING.swap(true, AOrd::SeqCst) {
            eprintln!("[mouse] Accessibility is on but this process predates the grant; restarting once");
            std::thread::spawn(|| {
                std::thread::sleep(std::time::Duration::from_millis(400));
                std::process::exit(0);
            });
        }
    }
    let _ = state.mouse_tx.send(MouseCommand::MoveRel(80.0, 0.0));
    Json(serde_json::json!({
        "ok": true,
        "accessibility_ok": post,
        "ax_trusted": ax,
        "restarting": !post && ax,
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
        open_macos_access_settings();
    }
    Json(serde_json::json!({ "ok": true, "accessibility_ok": granted })).into_response()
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

async fn api_qr(State(state): State<AppState>, Query(q): Query<QrQuery>) -> Response {
    if !token_ok(&state, q.s.as_deref()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let ip_str = state
        .lan_ip
        .map(|ip| ip.to_string())
        .unwrap_or_else(|| "127.0.0.1".to_string());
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

async fn handle_socket(mut socket: WebSocket, state: AppState) {
    let mut rx = state.broadcast_tx.subscribe();
    let mut is_phone = false;

    // Send initial settings immediately (drop RwLockReadGuard before .await)
    let init_msg = state.settings.read().ok().map(|s| {
        serde_json::json!({
            "type": "settings",
            "settings": *s,
            "connected_phones": state.connected_phones.load(Ordering::Relaxed),
        })
        .to_string()
    });
    if let Some(msg) = init_msg {
        let _ = socket.send(Message::Text(msg.into())).await;
    }

    loop {
        tokio::select! {
            biased;
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Binary(bin))) => {
                        handle_binary(&bin, &state.mouse_tx);
                    }
                    Some(Ok(Message::Text(txt))) => {
                        if let Some(reply) = handle_text(&txt, &state, &mut is_phone) {
                            let _ = socket.send(Message::Text(reply.into())).await;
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

    if is_phone {
        let count = state.connected_phones.fetch_sub(1, Ordering::SeqCst).saturating_sub(1);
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
        _ => {}
    }
}

pub(crate) fn handle_text(txt: &str, state: &AppState, is_phone: &mut bool) -> Option<String> {
    let val: serde_json::Value = serde_json::from_str(txt).ok()?;
    let msg_type = val.get("type")?.as_str()?;

    match msg_type {
        "hello" => {
            if val.get("role").and_then(|r| r.as_str()) == Some("phone") && !*is_phone {
                *is_phone = true;
                let count = state.connected_phones.fetch_add(1, Ordering::SeqCst) + 1;
                let status = serde_json::json!({ "type": "status", "connected_phones": count });
                let _ = state.broadcast_tx.send(status.to_string());
            }
            None
        }
        "ping" => {
            let t = val.get("t").cloned().unwrap_or(serde_json::json!(0));
            Some(serde_json::json!({ "type": "pong", "t": t }).to_string())
        }
        "get_settings" => {
            let s = state.settings.read().ok()?;
            Some(
                serde_json::json!({
                    "type": "settings",
                    "settings": *s,
                    "connected_phones": state.connected_phones.load(Ordering::Relaxed),
                })
                .to_string(),
            )
        }
        "update_settings" => {
            let patch = val.get("settings")?;
            let new_settings: AppSettings = serde_json::from_value(patch.clone()).ok()?;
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
            None
        }
        _ => None,
    }
}
