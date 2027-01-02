//! Encryption for the phone link, on the same port as the plain one: a connection that starts with a TLS
//! handshake is encrypted, anything else is served as before (older phones, hooks on this PC, /discover).
//!
//! The certificate is made fresh at each start. What makes it trustworthy is its name: a code made from the
//! pairing key and the certificate's own public key. A phone holds the pairing key, so it can tell this PC from
//! another device on the network, and phones paired before this existed need nothing new.

use super::AppState;
use axum::serve::{Listener, ListenerExt};
use rustls::{
    crypto::ring::{default_provider, sign::any_ecdsa_type},
    pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer},
    server::{ClientHello, ResolvesServerCert},
    sign::CertifiedKey,
    ServerConfig,
};
use std::{net::SocketAddr, sync::{Arc, Mutex}, time::Duration};
use tokio::{io::{AsyncRead, AsyncWrite}, net::{TcpListener, TcpStream}, sync::mpsc};

/// `proof` in the phone's PcTls.kt must match this.
fn proof(pairing_key: &str, public_key: &[u8]) -> String {
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, pairing_key.as_bytes());
    let mut mac = ring::hmac::Context::with_key(&key);
    mac.update(b"opendock-link-1");
    mac.update(public_key);
    mac.sign().as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A certificate that vouches for itself to holders of either key: the pairing key, and a guest's if there is one.
fn certificate(pairing_key: &str, guest_key: Option<&str>) -> Option<CertifiedKey> {
    use rcgen::{CertificateParams, DistinguishedName, DnType, KeyPair, PublicKeyData, PKCS_ECDSA_P256_SHA256};
    let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).ok()?;
    let public = key.subject_public_key_info();
    let mut name = DistinguishedName::new();
    name.push(DnType::CommonName, proof(pairing_key, &public));
    if let Some(guest) = guest_key {
        name.push(DnType::OrganizationName, proof(guest, &public));
    }
    let mut params = CertificateParams::default();
    params.distinguished_name = name;
    let cert = params.self_signed(&key).ok()?;
    let private = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key.serialize_der()));
    Some(CertifiedKey::new(vec![cert.der().clone()], any_ecdsa_type(&private).ok()?))
}

type Keys = (String, Option<String>);

struct Certificates<F> {
    keys: F,
    made: Mutex<Option<(Keys, Arc<CertifiedKey>)>>,
}

impl<F> std::fmt::Debug for Certificates<F> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Certificates")
    }
}

impl<F: Fn() -> Keys + Send + Sync> ResolvesServerCert for Certificates<F> {
    fn resolve(&self, _: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        let keys = (self.keys)();
        if keys.0.len() != 64 {
            return None;
        }
        let mut made = self.made.lock().ok()?;
        // A new pairing key or guest code needs a new certificate.
        if made.as_ref().is_none_or(|(of, _)| *of != keys) {
            let cert = Arc::new(certificate(&keys.0, keys.1.as_deref())?);
            *made = Some((keys, cert));
        }
        made.as_ref().map(|(_, cert)| cert.clone())
    }
}

pub trait Link: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Link for T {}

pub struct Door {
    arrived: mpsc::Receiver<(Box<dyn Link>, SocketAddr)>,
    address: SocketAddr,
}

impl Listener for Door {
    type Io = Box<dyn Link>;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, SocketAddr) {
        match self.arrived.recv().await {
            Some(arrival) => arrival,
            None => std::future::pending().await,
        }
    }

    fn local_addr(&self) -> std::io::Result<SocketAddr> {
        Ok(self.address)
    }
}

const TLS_HANDSHAKE: u8 = 0x16;

fn door(mut listener: TcpListener, keys: impl Fn() -> Keys + Send + Sync + 'static) -> std::io::Result<Door> {
    let config = ServerConfig::builder_with_provider(Arc::new(default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(std::io::Error::other)?
        .with_no_client_auth()
        .with_cert_resolver(Arc::new(Certificates { keys, made: Mutex::new(None) }));
    let tls = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let address = listener.local_addr()?;
    let (send, arrived) = mpsc::channel(64);
    tokio::spawn(async move {
        loop {
            // axum's accept: it waits and retries when Windows is out of sockets.
            let (stream, peer) = Listener::accept(&mut listener).await;
            let (tls, send) = (tls.clone(), send.clone());
            // Each in its own task, so a silent or slow device holds up nobody else.
            tokio::spawn(async move {
                if let Ok(Some(link)) = tokio::time::timeout(Duration::from_secs(10), open(stream, tls)).await {
                    let _ = send.send((link, peer)).await;
                }
            });
        }
    });
    Ok(Door { arrived, address })
}

async fn open(stream: TcpStream, tls: tokio_rustls::TlsAcceptor) -> Option<Box<dyn Link>> {
    let mut first = [0];
    if stream.peek(&mut first).await.ok()? == 0 {
        return None;
    }
    Some(if first[0] == TLS_HANDSHAKE { Box::new(tls.accept(stream).await.ok()?) } else { Box::new(stream) })
}

/// Serves phones on `listener`, encrypted or not. (`tap_io` is what gives handlers the phone's address.)
pub(super) async fn serve(listener: TcpListener, state: Arc<AppState>, app: axum::Router) -> std::io::Result<()> {
    let door = door(listener, move || (state.token.read().map(|token| token.clone()).unwrap_or_default(), super::guest::saved_key(&state)))?;
    axum::serve(door.tap_io(|_| ()), app.into_make_service_with_connect_info::<SocketAddr>()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{extract::ConnectInfo, routing::get, Router};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// Accepts any certificate and keeps it, so the test can check it the way a phone does.
    #[derive(Debug, Default)]
    struct Keep(Mutex<Vec<u8>>);
    impl rustls::client::danger::ServerCertVerifier for Keep {
        fn verify_server_cert(&self, cert: &rustls::pki_types::CertificateDer<'_>, _: &[rustls::pki_types::CertificateDer<'_>], _: &rustls::pki_types::ServerName<'_>, _: &[u8], _: rustls::pki_types::UnixTime) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
            *self.0.lock().unwrap() = cert.to_vec();
            Ok(rustls::client::danger::ServerCertVerified::assertion())
        }
        fn verify_tls12_signature(&self, m: &[u8], c: &rustls::pki_types::CertificateDer<'_>, d: &rustls::DigitallySignedStruct) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls12_signature(m, c, d, &default_provider().signature_verification_algorithms)
        }
        fn verify_tls13_signature(&self, m: &[u8], c: &rustls::pki_types::CertificateDer<'_>, d: &rustls::DigitallySignedStruct) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls13_signature(m, c, d, &default_provider().signature_verification_algorithms)
        }
        fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
            default_provider().signature_verification_algorithms.supported_schemes()
        }
    }

    async fn start(keys: impl Fn() -> Keys + Send + Sync + 'static) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new().route("/", get(|ConnectInfo(peer): ConnectInfo<SocketAddr>| async move { format!("hello {}", peer.ip()) }))
            .route("/pair", axum::routing::post(|body: String| async move { if body == r#"{"pin":"123456"}"# { Ok(format!(r#"{{"token":"{}"}}"#, "a".repeat(64))) } else { Err(axum::http::StatusCode::FORBIDDEN) } }));
        let door = door(listener, keys).unwrap();
        tokio::spawn(async move { axum::serve(door.tap_io(|_| ()), app.into_make_service_with_connect_info::<SocketAddr>()).await });
        address
    }

    async fn ask(mut link: impl Link) -> String {
        link.write_all(b"GET / HTTP/1.1\r\nhost: pc\r\nconnection: close\r\n\r\n").await.unwrap();
        let mut reply = String::new();
        let _ = link.read_to_string(&mut reply).await;
        reply
    }

    fn contains(cert: &[u8], text: &str) -> bool {
        cert.windows(text.len()).any(|part| part == text.as_bytes())
    }

    #[tokio::test]
    async fn one_port_serves_plain_and_encrypted_phones_and_proves_the_pc() {
        let (key, guest) = ("a".repeat(64), "b".repeat(64));
        let given = (key.clone(), Some(guest.clone()));
        let address = start(move || given.clone()).await;
        // Connected but silent: must not hold up the others.
        let _silent = TcpStream::connect(address).await.unwrap();
        assert!(ask(TcpStream::connect(address).await.unwrap()).await.ends_with("hello 127.0.0.1"));

        let seen = Arc::new(Keep::default());
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(default_provider())).with_safe_default_protocol_versions().unwrap().dangerous().with_custom_certificate_verifier(seen.clone()).with_no_client_auth();
        let stream = TcpStream::connect(address).await.unwrap();
        let tls = tokio_rustls::TlsConnector::from(Arc::new(config)).connect("pc".try_into().unwrap(), stream).await.unwrap();
        assert!(ask(tls).await.ends_with("hello 127.0.0.1"));

        let cert = seen.0.lock().unwrap().clone();
        // The public key as it stands in the certificate: 91 bytes for P-256, starting with this header.
        let at = cert.windows(4).position(|part| part == [0x30, 0x59, 0x30, 0x13]).unwrap();
        let public = &cert[at..at + 91];
        assert!(contains(&cert, &proof(&key, public)) && contains(&cert, &proof(&guest, public)));
        assert!(!contains(&cert, &proof(&"c".repeat(64), public)), "another PC's key proves nothing");
        assert!(!contains(&cert, &key), "the key itself never leaves the PC");
    }

    /// A server for trying the phone's side by hand: `cargo test --lib link_to_try -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore = "waits for a client for a minute"]
    async fn link_to_try() {
        println!("port {}", start(|| ("a".repeat(64), None)).await.port());
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}
