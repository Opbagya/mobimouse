use crate::{handle_binary, handle_text, AppState};
use std::sync::{atomic::Ordering, Arc};
use tokio::sync::Mutex;
use webrtc::api::APIBuilder;
use webrtc::data_channel::data_channel_message::DataChannelMessage;
use webrtc::ice_transport::ice_server::RTCIceServer;
use webrtc::peer_connection::configuration::RTCConfiguration;
use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;

pub fn spawn_webrtc_loop(session_id: String, state: AppState) {
    tokio::spawn(async move {
        let mut last_sdp = String::new();
        let offer_url = format!("https://mobimouse.pages.dev/api/signal?s={session_id}&role=offer");
        let answer_url = format!("https://mobimouse.pages.dev/api/signal?s={session_id}&role=answer");

        loop {
            let url = offer_url.clone();
            let polled = tokio::task::spawn_blocking(move || {
                ureq::get(&url)
                    .timeout(std::time::Duration::from_secs(3))
                    .call()
                    .ok()
                    .and_then(|r| r.into_json::<serde_json::Value>().ok())
            })
            .await
            .ok()
            .flatten();

            if let Some(val) = polled {
                if let Some(sdp_str) = val.get("sdp").and_then(|v| v.as_str()) {
                    if !sdp_str.is_empty() && sdp_str != last_sdp {
                        last_sdp = sdp_str.to_string();
                        if let Err(e) = accept_offer(sdp_str, &answer_url, state.clone()).await {
                            eprintln!("[rtc] Offer failed: {e}");
                        }
                    }
                }
            }

            tokio::time::sleep(std::time::Duration::from_millis(450)).await;
        }
    });
}

async fn accept_offer(
    sdp_json: &str,
    answer_url: &str,
    state: AppState,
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

    // Keep PeerConnection alive until it disconnects/closes
    let (done_tx, mut done_rx) = tokio::sync::oneshot::channel::<()>();
    let done_tx = Arc::new(Mutex::new(Some(done_tx)));
    let done_tx_state = done_tx.clone();
    pc.on_peer_connection_state_change(Box::new(move |s: RTCPeerConnectionState| {
        let done_tx_state = done_tx_state.clone();
        Box::pin(async move {
            if matches!(
                s,
                RTCPeerConnectionState::Failed
                    | RTCPeerConnectionState::Disconnected
                    | RTCPeerConnectionState::Closed
            ) {
                if let Some(tx) = done_tx_state.lock().await.take() {
                    let _ = tx.send(());
                }
            }
        })
    }));

    let pc_keeper = pc.clone();
    tokio::spawn(async move {
        let _keep = pc_keeper;
        let _ = done_rx.await;
    });

    let pc_for_dc = pc.clone();
    pc.on_data_channel(Box::new(move |dc| {
        let state = state.clone();
        let dc_send = dc.clone();
        let is_phone = Arc::new(Mutex::new(false));
        let _keep_pc = pc_for_dc.clone();

        Box::pin(async move {
            let dc_open = dc_send.clone();
            let state_open = state.clone();
            dc.on_open(Box::new(move || {
                let state = state_open.clone();
                let dc = dc_open.clone();
                Box::pin(async move {
                    let init_msg = state.settings.read().ok().map(|s| {
                        serde_json::json!({
                            "type": "settings",
                            "settings": *s,
                            "connected_phones": state.connected_phones.load(Ordering::Relaxed),
                        })
                        .to_string()
                    });
                    if let Some(msg) = init_msg {
                        let _ = dc.send_text(msg).await;
                    }
                })
            }));

            let state_msg = state.clone();
            let dc_reply = dc_send.clone();
            let is_phone_msg = is_phone.clone();
            dc.on_message(Box::new(move |msg: DataChannelMessage| {
                let state = state_msg.clone();
                let dc = dc_reply.clone();
                let is_phone = is_phone_msg.clone();
                Box::pin(async move {
                    if msg.is_string {
                        if let Ok(txt) = std::str::from_utf8(&msg.data) {
                            let mut phone_flag = is_phone.lock().await;
                            if let Some(reply) = handle_text(txt, &state, &mut phone_flag) {
                                let _ = dc.send_text(reply).await;
                            }
                        }
                    } else {
                        handle_binary(&msg.data, &state.mouse_tx);
                    }
                })
            }));

            let state_close = state.clone();
            let is_phone_close = is_phone.clone();
            let keep_pc_close = _keep_pc.clone();
            dc.on_close(Box::new(move || {
                let state = state_close.clone();
                let is_phone = is_phone_close.clone();
                let _keep = keep_pc_close.clone();
                Box::pin(async move {
                    let _keep = &_keep;
                    if *is_phone.lock().await {
                        let count = state.connected_phones.fetch_sub(1, Ordering::SeqCst).saturating_sub(1);
                        let status = serde_json::json!({ "type": "status", "connected_phones": count });
                        let _ = state.broadcast_tx.send(status.to_string());
                    }
                })
            }));
        })
    }));

    let offer = RTCSessionDescription::offer(sdp_json.to_string())?;
    pc.set_remote_description(offer).await?;

    let answer = pc.create_answer(None).await?;
    let mut gather_complete = pc.gathering_complete_promise().await;
    pc.set_local_description(answer).await?;
    let _ = gather_complete.recv().await;

    if let Some(local_desc) = pc.local_description().await {
        let payload = serde_json::json!({ "sdp": local_desc.sdp });
        let url = answer_url.to_string();
        let _ = tokio::task::spawn_blocking(move || {
            let _ = ureq::post(&url)
                .timeout(std::time::Duration::from_secs(4))
                .send_json(payload);
        })
        .await;
    }

    Ok(())
}
