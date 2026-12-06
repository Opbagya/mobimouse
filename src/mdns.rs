use mdns_sd::{ServiceDaemon, ServiceInfo};
use std::net::IpAddr;

pub fn start_mdns(port: u16, ip: IpAddr) -> Option<ServiceDaemon> {
    let mdns = ServiceDaemon::new().ok()?;
    let service_type = "_http._tcp.local.";
    let instance_name = "MobiMouse";
    let host_name = "mobimouse.local.";

    let service_info = ServiceInfo::new(
        service_type,
        instance_name,
        host_name,
        ip,
        port,
        None,
    )
    .ok()?;

    if mdns.register(service_info).is_ok() {
        Some(mdns)
    } else {
        None
    }
}
