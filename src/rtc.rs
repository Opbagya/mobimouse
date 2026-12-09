//! WebRTC peer link between the phone and this laptop.
//!
//! The handshake (offer / answer / ICE candidates) travels through the tiny
//! MobiMouse signaling Worker (`worker/`). Once the handshake is done the
//! DataChannel is direct: mouse packets never leave the local network.
//!
//! Signaling is a real-time WebSocket to a Durable Object, which is strongly
//! consistent. (The previous version stored handshake messages in Workers KV,
//! whose reads can be cached for up to 60 seconds — that is why connections
//! were slow or never completed.)

use crate::{handle_binary, handle_peer_text, AppState, PeerState};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tokio::sync::{broadcast, Mutex};
use tokio_tungstenite::{connect_async, tungstenite::Message as WsMessage};
use webrtc::api::APIBuilder;
use webrtc::data_channel::data_channel_message::DataChannelMessage;
use webrtc::ice_transport::ice_candidate::{RTCIceCandidate, RTCIceCandidateInit};
use webrtc::ice_transport::ice_server::RTCIceServer;
use webrtc::peer_connection::configuration::RTCConfiguration;
use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::RTCPeerConnection;

/// Deployed signaling Worker (Cloudflare Workers + Durable Object).
const SIGNAL_BASE: &str = "wss://mobimouse-signal.onkars.workers.dev/ws";

type Sink = Arc<
    Mutex<
        futures_util::stream::SplitSink<
            tokio_tungstenite::WebSocketStream<
                tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
            >,
            WsMessage,
        >,
    >,
>;

pub fn spawn_webrtc_loop(session_id: String, state: AppState) {
    tokio::spawn(async move {
        let mut disconnect_rx = state.disconnect_tx.subscribe();
        loop {
            let url = format!("{SIGNAL_BASE}?s={session_id}&role=host");
            if let Err(e) = run_session(&url, &state, &mut disconnect_rx).await {
                eprintln!("[signal] {e}");
            }
            // Reconnect quickly. The laptop stays paired to the room while it
            // runs, so the next QR scan connects almost instantly.
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(1200)) => {}
                _ = disconnect_rx.recv() => {}
            }
        }
    });
}

async fn send_json(sink: &Sink, value: Value) {
    let mut s = sink.lock().await;
    let _ = s.send(WsMessage::Text(value.to_string())).await;
}

/// Remove one phone from the "connected" count, at most once per session.
/// webrtc-rs does not reliably fire the data channel's `on_close` when the
/// peer is closed from our side, so the release must not depend on it.
fn release_phone(state: &AppState, counted: &Arc<AtomicBool>) {
    if counted.swap(false, Ordering::SeqCst) {
        let prev = state
            .connected_phones
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |c| Some(c.saturating_sub(1)))
            .unwrap_or(0);
        let count = prev.saturating_sub(1);
        let status = serde_json::json!({ "type": "status", "connected_phones": count });
        let _ = state.broadcast_tx.send(status.to_string());
    }
}

/// Releases the phone count whenever a signaling session ends, whatever the
/// reason (peer closed, socket dead, disconnect, error return).
struct PhoneGuard {
    state: AppState,
    counted: Arc<AtomicBool>,
}

impl Drop for PhoneGuard {
    fn drop(&mut self) {
        release_phone(&self.state, &self.counted);
    }
}

async fn close_active(
    active: &Arc<Mutex<Option<Arc<RTCPeerConnection>>>>,
    state: &AppState,
    phone_counted: &Arc<AtomicBool>,
) {
    // Drop the guard before closing: closing fires the peer-state callback,
    // which also locks `active`. Holding the lock here would deadlock the
    // whole signaling loop.
    let pc = { active.lock().await.take() };
    if let Some(pc) = pc {
        let _ = pc.close().await;
    }
    release_phone(state, phone_counted);
}

async fn run_session(
    url: &str,
    state: &AppState,
    disconnect_rx: &mut broadcast::Receiver<()>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let ws = match tokio::time::timeout(
        Duration::from_secs(10),
        connect_async(url),
    )
    .await
    {
        Ok(Ok((ws, _))) => ws,
        Ok(Err(e)) => return Err(format!("connect failed: {e}").into()),
        Err(_) => return Err("connect timed out".into()),
    };
    let (sink, mut stream) = ws.split();
    let sink: Sink = Arc::new(Mutex::new(sink));
    let active: Arc<Mutex<Option<Arc<RTCPeerConnection>>>> = Arc::new(Mutex::new(None));
    // Candidates that arrive before the offer's remote description is applied.
    let pending_remote: Arc<Mutex<Vec<RTCIceCandidateInit>>> = Arc::new(Mutex::new(Vec::new()));
    // Set once the peer identifies itself as a phone, so the count is added
    // once and removed exactly once when this session or peer goes away.
    let phone_counted = Arc::new(AtomicBool::new(false));
    let _phone_guard = PhoneGuard {
        state: state.clone(),
        counted: phone_counted.clone(),
    };
    // When a direct peer-to-peer path cannot be established (different Wi-Fi
    // subnets, router client isolation, strict carrier NAT), the phone falls
    // back to sending input over this signaling socket. The Worker forwards
    // it here; nothing is stored. `relay_peer` keeps its own passcode state.
    let mut relay_peer = PeerState::default();
    let mut last_msg = std::time::Instant::now();

    let mut heartbeat = tokio::time::interval(Duration::from_secs(20));
    heartbeat.tick().await;

    loop {
        tokio::select! {
            biased;

            _ = disconnect_rx.recv() => {
                // Tell the phone first, so it knows this was intentional and
                // does not silently reconnect.
                {
                    let mut s = sink.lock().await;
                    let _ = s.send(WsMessage::Text(
                        serde_json::json!({ "type": "disconnect" }).to_string(),
                    )).await;
                }
                close_active(&active, state, &phone_counted).await;
                return Ok(());
            }

            _ = heartbeat.tick() => {
                // The relay answers every control ping, so a silent socket is
                // a dead socket. Reconnect instead of waiting forever.
                if last_msg.elapsed() > Duration::from_secs(55) {
                    close_active(&active, state, &phone_counted).await;
                    return Err("signaling link went silent".into());
                }
                let mut s = sink.lock().await;
                if s.send(WsMessage::Text("{\"type\":\"ping\"}".to_string()))
                    .await
                    .is_err()
                {
                    close_active(&active, state, &phone_counted).await;
                    return Ok(());
                }
            }

            incoming = stream.next() => {
                last_msg = std::time::Instant::now();
                let Some(Ok(msg)) = incoming else {
                    close_active(&active, state, &phone_counted).await;
                    return Ok(());
                };
                let msg = match msg {
                    WsMessage::Text(txt) => {
                        let Ok(val) = serde_json::from_str::<Value>(&txt) else { continue };
                        let kind = val.get("type").and_then(Value::as_str).unwrap_or("");
                        match kind {
                            "room" => {
                                if val.get("peer").map(Value::is_null).unwrap_or(true) {
                                    eprintln!("[signal] waiting for phone scan");
                                } else {
                                    eprintln!("[signal] phone already in room");
                                }
                                continue;
                            }
                            "peer-left" => {
                                eprintln!("[signal] phone left");
                                relay_peer = PeerState::default();
                                close_active(&active, state, &phone_counted).await;
                                continue;
                            }
                            "bye" => {
                                eprintln!("[signal] phone disconnected");
                                relay_peer = PeerState::default();
                                close_active(&active, state, &phone_counted).await;
                                continue;
                            }
                            "offer" => {
                                if let Some(sdp) = val.get("sdp").and_then(Value::as_str) {
                                    close_active(&active, state, &phone_counted).await;
                                    pending_remote.lock().await.clear();
                                    match accept_offer(
                                        sdp,
                                        state.clone(),
                                        &sink,
                                        &active,
                                        &pending_remote,
                                        &phone_counted,
                                    ).await {
                                        Ok(()) => eprintln!("[signal] answer sent"),
                                        Err(e) => eprintln!("[signal] offer failed: {e}"),
                                    }
                                }
                                continue;
                            }
                            "candidate" => {
                                let c = val.get("candidate").cloned().unwrap_or(Value::Null);
                                let init = RTCIceCandidateInit {
                                    candidate: c.get("candidate").and_then(Value::as_str).unwrap_or("").to_string(),
                                    sdp_mid: c.get("sdpMid").and_then(Value::as_str).map(str::to_string),
                                    sdp_mline_index: c.get("sdpMLineIndex").and_then(Value::as_u64).map(|n| n as u16),
                                    username_fragment: c.get("usernameFragment").and_then(Value::as_str).map(str::to_string),
                                };
                                if !init.candidate.is_empty() {
                                    let pc = { active.lock().await.clone() };
                                    if let Some(pc) = pc {
                                        if pc.remote_description().await.is_none() {
                                            pending_remote.lock().await.push(init);
                                        } else if let Err(e) = pc.add_ice_candidate(init).await {
                                            eprintln!("[signal] candidate rejected: {e}");
                                        }
                                    }
                                }
                                continue;
                            }
                            // fall through to the data-plane handler below
                            _ => WsMessage::Text(txt),
                        }
                    }
                    other => other,
                };

                match msg {
                    WsMessage::Text(txt) => {
                        // A phone that could not open a DataChannel sends its
                        // control messages (passcode, settings, pings) here.
                        // Always re-challenge on hello: a reconnecting phone
                        // must not inherit an earlier relayed auth.
                        let is_hello = serde_json::from_str::<Value>(&txt)
                            .ok()
                            .and_then(|v| v.get("type").and_then(Value::as_str).map(|t| t == "hello"))
                            .unwrap_or(false);
                        if is_hello {
                            relay_peer = PeerState::default();
                            send_json(
                                &sink,
                                serde_json::json!({ "type": "auth_required", "pin_length": 4 }),
                            )
                            .await;
                        }
                        let outcome = handle_peer_text(&txt, state, &mut relay_peer);
                        if relay_peer.is_phone {
                            phone_counted.store(true, Ordering::SeqCst);
                        }
                        for reply in outcome.replies {
                            send_json(&sink, serde_json::from_str(&reply).unwrap_or(Value::Null)).await;
                        }
                        if outcome.disconnect {
                            close_active(&active, state, &phone_counted).await;
                            return Ok(());
                        }
                    }
                    WsMessage::Binary(bin) => {
                        if relay_peer.authed {
                            handle_binary(&bin, &state.mouse_tx);
                        }
                    }
                    _ => {}
                }

            }
        }
    }
}

async fn accept_offer(
    sdp: &str,
    state: AppState,
    sink: &Sink,
    active: &Arc<Mutex<Option<Arc<RTCPeerConnection>>>>,
    pending_remote: &Arc<Mutex<Vec<RTCIceCandidateInit>>>,
    phone_counted: &Arc<AtomicBool>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let api = APIBuilder::new().build();
    let pc = Arc::new(
        api.new_peer_connection(RTCConfiguration {
            ice_servers: vec![RTCIceServer {
                urls: vec!["stun:stun.l.google.com:19302".to_string()],
                ..Default::default()
            }],
            ..Default::default()
        })
        .await?,
    );

    *active.lock().await = Some(pc.clone());

    // Stream local ICE candidates to the phone as they are discovered.
    {
        let sink = sink.clone();
        pc.on_ice_candidate(Box::new(move |c: Option<RTCIceCandidate>| {
            let sink = sink.clone();
            Box::pin(async move {
                if let Some(c) = c {
                    if let Ok(init) = c.to_json() {
                        send_json(
                            &sink,
                            serde_json::json!({
                                "type": "candidate",
                                "candidate": {
                                    "candidate": init.candidate,
                                    "sdpMid": init.sdp_mid,
                                    "sdpMLineIndex": init.sdp_mline_index,
                                    "usernameFragment": init.username_fragment,
                                }
                            }),
                        )
                        .await;
                    }
                }
            })
        }));
    }

    // Forget the peer when the connection dies, so the next scan starts fresh.
    {
        let active = active.clone();
        let pc_self = pc.clone();
        let state_peer = state.clone();
        let counted_peer = phone_counted.clone();
        pc.on_peer_connection_state_change(Box::new(move |s: RTCPeerConnectionState| {
            let active = active.clone();
            let pc_self = pc_self.clone();
            let state = state_peer.clone();
            let counted = counted_peer.clone();
            Box::pin(async move {
                if matches!(
                    s,
                    RTCPeerConnectionState::Failed
                        | RTCPeerConnectionState::Disconnected
                        | RTCPeerConnectionState::Closed
                ) {
                    eprintln!("[signal] peer {:?}", s);
                    let mut guard = active.lock().await;
                    let was_active = guard
                        .as_ref()
                        .map(|p| Arc::ptr_eq(p, &pc_self))
                        .unwrap_or(false);
                    if was_active {
                        *guard = None;
                    }
                    drop(guard);
                    if was_active {
                        // The phone vanished without closing its channel (Wi-Fi
                        // drop, sleep): the desktop tile must not keep saying
                        // a phone is connected.
                        release_phone(&state, &counted);
                    }
                }
            })
        }));
    }

    let pc_for_dc = pc.clone();
    let phone_counted_dc = phone_counted.clone();
    pc.on_data_channel(Box::new(move |dc| {
        let phone_counted = phone_counted_dc.clone();
        let state = state.clone();
        let dc_send = dc.clone();
        let peer_state = Arc::new(Mutex::new(PeerState::default()));
        let _keep_pc = pc_for_dc.clone();

        Box::pin(async move {
            let dc_open = dc_send.clone();
            let state_bcast = state.clone();
            let peer_bcast = peer_state.clone();
            dc.on_open(Box::new(move || {
                let dc = dc_open.clone();
                let state_bcast = state_bcast.clone();
                let peer_bcast = peer_bcast.clone();
                Box::pin(async move {
                    // Require the 4-digit desktop passcode before sending settings or accepting input.
                    let prompt = serde_json::json!({
                        "type": "auth_required",
                        "pin_length": 4,
                    })
                    .to_string();
                    let _ = dc.send_text(prompt).await;

                    let mut rx = state_bcast.broadcast_tx.subscribe();
                    let dc_sub = dc.clone();
                    tokio::spawn(async move {
                        while let Ok(msg) = rx.recv().await {
                            // Only forward state the phone UI needs; input replies stay
                            // on their own path. text_focus drives the phone keyboard bar.
                            if msg.contains("\"volume_state\"")
                                || msg.contains("\"settings\"")
                                || msg.contains("\"text_focus\"")
                                || msg.contains("\"desk_test\"")
                            {
                                let authed = { peer_bcast.lock().await.authed };
                                if authed && dc_sub.send_text(msg).await.is_err() {
                                    break;
                                }
                            }
                        }
                    });
                })
            }));

            let state_msg = state.clone();
            let dc_reply = dc_send.clone();
            let peer_msg = peer_state.clone();
            let counted_msg = phone_counted.clone();
            dc.on_message(Box::new(move |msg: DataChannelMessage| {
                let state = state_msg.clone();
                let dc = dc_reply.clone();
                let peer_state = peer_msg.clone();
                let counted = counted_msg.clone();
                Box::pin(async move {
                    if msg.is_string {
                        if let Ok(txt) = std::str::from_utf8(&msg.data) {
                            let (outcome, is_phone_now) = {
                                let mut peer = peer_state.lock().await;
                                let out = handle_peer_text(txt, &state, &mut peer);
                                (out, peer.is_phone)
                            };
                            if is_phone_now {
                                counted.store(true, Ordering::SeqCst);
                            }
                            for reply in outcome.replies {
                                let _ = dc.send_text(reply).await;
                            }
                            if outcome.disconnect {
                                let _ = dc.close().await;
                            }
                        }
                    } else {
                        let authed = { peer_state.lock().await.authed };
                        if authed {
                            handle_binary(&msg.data, &state.mouse_tx);
                        }
                    }
                })
            }));

            let state_close = state.clone();
            let peer_close = peer_state.clone();
            let keep_pc_close = _keep_pc.clone();
            let counted_close = phone_counted.clone();
            dc.on_close(Box::new(move || {
                let state = state_close.clone();
                let peer_state = peer_close.clone();
                let _keep = keep_pc_close.clone();
                let counted = counted_close.clone();
                Box::pin(async move {
                    let _keep = &_keep;
                    if peer_state.lock().await.is_phone {
                        release_phone(&state, &counted);
                    }
                })
            }));
        })
    }));

    pc.set_remote_description(RTCSessionDescription::offer(sdp.to_string())?)
        .await?;

    // Apply any phone candidates that raced ahead of the offer.
    let early: Vec<RTCIceCandidateInit> = pending_remote.lock().await.drain(..).collect();
    for candidate in early {
        if let Err(e) = pc.add_ice_candidate(candidate).await {
            eprintln!("[signal] early candidate rejected: {e}");
        }
    }

    let answer = pc.create_answer(None).await?;
    pc.set_local_description(answer).await?;

    if let Some(local) = pc.local_description().await {
        send_json(sink, serde_json::json!({ "type": "answer", "sdp": local.sdp })).await;
    }

    Ok(())
}

