use axum_server::tls_rustls::RustlsConfig;
use rcgen::{CertifiedKey, generate_simple_self_signed};
use std::net::IpAddr;

pub async fn build_tls_config(lan_ip: Option<IpAddr>) -> Result<RustlsConfig, Box<dyn std::error::Error + Send + Sync>> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut sans = vec![
        "localhost".to_string(),
        "mobimouse.local".to_string(),
        "127.0.0.1".to_string(),
    ];
    if let Some(ip) = lan_ip {
        sans.push(ip.to_string());
    }

    let CertifiedKey { cert, key_pair } = generate_simple_self_signed(sans)?;
    let cert_pem = cert.pem().into_bytes();
    let key_pem = key_pair.serialize_pem().into_bytes();

    let config = RustlsConfig::from_pem(cert_pem, key_pem).await?;
    Ok(config)
}
