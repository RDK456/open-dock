//! Wake-on-LAN: six 0xFF bytes and the target's MAC 16 times, broadcast over UDP to port 9.
use std::net::{Ipv4Addr, SocketAddrV4, UdpSocket};

/// Accepts AA:BB:CC:DD:EE:FF, AA-BB-CC-DD-EE-FF and AABBCCDDEEFF; rejects all-zero and broadcast.
pub fn parse_mac(text: &str) -> Option<[u8; 6]> {
    let hex: String = text.trim().chars().filter(|c| *c != ':' && *c != '-').collect();
    if hex.len() != 12 || !hex.is_ascii() {
        return None;
    }
    let mut mac = [0u8; 6];
    for (index, byte) in mac.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).ok()?;
    }
    (mac != [0; 6] && mac != [0xff; 6]).then_some(mac)
}

pub fn packet(mac: [u8; 6]) -> [u8; 102] {
    let mut packet = [0xffu8; 102];
    for chunk in packet[6..].chunks_mut(6) {
        chunk.copy_from_slice(&mac);
    }
    packet
}

/// Sends the packet three times to the broadcast address (or the one given, which must be on a private network).
pub fn wake(mac: &str, broadcast: &str) -> Result<(), String> {
    let mac = parse_mac(mac).ok_or("Not a valid MAC address (use AA:BB:CC:DD:EE:FF)")?;
    let target: Ipv4Addr = if broadcast.trim().is_empty() { Ipv4Addr::BROADCAST } else { broadcast.trim().parse().map_err(|_| "Not a valid broadcast address")? };
    if !(target.is_broadcast() || target.is_private()) {
        return Err("The broadcast address must be on your local network".into());
    }
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).map_err(|error| error.to_string())?;
    socket.set_broadcast(true).map_err(|error| error.to_string())?;
    let packet = packet(mac);
    for _ in 0..3 {
        socket.send_to(&packet, SocketAddrV4::new(target, 9)).map_err(|error| error.to_string())?;
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macs_and_packets() {
        assert_eq!(parse_mac("aa:bb:cc:dd:ee:0f"), Some([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0x0f]));
        assert_eq!(parse_mac("AA-BB-CC-DD-EE-0F"), parse_mac("AABBCCDDEE0F"));
        assert_eq!(parse_mac("00:00:00:00:00:00"), None);
        assert_eq!(parse_mac("FF:FF:FF:FF:FF:FF"), None);
        assert_eq!(parse_mac("AA:BB:CC:DD:EE"), None);
        assert_eq!(parse_mac("ÀA:BB:CC:DD:EE:F"), None);
        let bytes = packet([1, 2, 3, 4, 5, 6]);
        assert_eq!(&bytes[..6], &[0xff; 6]);
        assert!(bytes[6..].chunks(6).all(|chunk| chunk == [1, 2, 3, 4, 5, 6]));
        assert!(wake("aa:bb:cc:dd:ee:0f", "8.8.8.8").is_err());
    }
}
