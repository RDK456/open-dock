//! Bambu Lab printers on this network: one MQTT connection over TLS per printer (user "bblp", the access code from
//! the printer's screen), subscribed to its reports, asking once for a full one. It publishes nothing else, so it
//! cannot start, stop or change a print. The printer's certificate is its own; once its SHA-256 fingerprint is set
//! in the settings, a printer showing another one is refused. The phone gets the name, state and job only.
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use tokio::io::AsyncWriteExt;

use super::mqtt::{connect, publish_packet, read_packet, subscribe_packet, Incoming};
use super::{clip, lines, now_ms, publish, Ctx};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Printer {
    pub name: String,
    pub host: String,
    pub serial: String,
    pub access_code: String,
    /// The printer certificate's SHA-256, hex; empty until the user pins it.
    pub fingerprint: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub printers: Vec<Printer>,
}

const MAX_PRINTERS: usize = 4;

fn provider() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// Accepts the printer's own certificate (no public CA signs it) and remembers its fingerprint for the check after
/// the handshake. Signatures are still checked, so the connection is with the holder of that certificate.
#[derive(Debug)]
struct Pinned(Mutex<Option<String>>);

impl ServerCertVerifier for Pinned {
    fn verify_server_cert(&self, end_entity: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, rustls::Error> {
        let hex: String = sha2::Sha256::digest(end_entity.as_ref()).iter().map(|byte| format!("{byte:02x}")).collect();
        if let Ok(mut seen) = self.0.lock() {
            *seen = Some(hex);
        }
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &rustls::DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &provider().signature_verification_algorithms)
    }
    fn verify_tls13_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &rustls::DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &provider().signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        provider().signature_verification_algorithms.supported_schemes()
    }
}

/// TLS settings: the system's trusted certificates, or (`insecure`) any certificate, its fingerprint kept in `seen`.
pub fn tls_config(insecure: bool) -> Option<rustls::ClientConfig> {
    tls_config_with(insecure, Arc::new(Pinned(Mutex::new(None))))
}

fn tls_config_with(insecure: bool, pinned: Arc<Pinned>) -> Option<rustls::ClientConfig> {
    let builder = rustls::ClientConfig::builder_with_provider(provider()).with_safe_default_protocol_versions().ok()?;
    Some(if insecure {
        builder.dangerous().with_custom_certificate_verifier(pinned).with_no_client_auth()
    } else {
        use rustls_platform_verifier::BuilderVerifierExt;
        builder.with_platform_verifier().ok()?.with_no_client_auth()
    })
}

/// A printer's report, merged message by message: the A1 and P1 send only what changed, the X1 and H2 everything.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Report {
    pub status: Option<String>,
    pub file: Option<String>,
    pub percent: Option<i64>,
    /// Minutes left, and when that was true (ms).
    pub remaining: Option<f64>,
    pub remaining_at: Option<u64>,
    pub layer: Option<i64>,
    pub layers: Option<i64>,
    pub error: Option<i64>,
    pub nozzle: Option<f64>,
    pub nozzle_target: Option<f64>,
    pub bed: Option<f64>,
    pub bed_target: Option<f64>,
    pub chamber: Option<f64>,
}

/// A number the firmware sent as a number or as text.
fn number(value: Option<&Value>) -> Option<f64> {
    let number = match value? {
        Value::Number(number) => number.as_f64()?,
        Value::String(text) => text.trim().parse().ok()?,
        _ => return None,
    };
    (number.is_finite() && number.abs() < 1e12).then(|| (number * 10.0).round() / 10.0)
}

/// The H2's temperatures: one number each, the target in the high 16 bits.
fn unpack(packed: f64) -> (f64, f64) {
    let packed = packed as i64;
    ((packed & 0xffff) as f64, ((packed >> 16) & 0xffff) as f64)
}

impl Report {
    /// Takes one message ({"print": {...}}); anything else changes nothing. `chamber_sensor`: an X1, whose
    /// "chamber_temper" is real (the A1 and P1 send a fixed number).
    pub fn merge(&mut self, message: &[u8], now: u64, chamber_sensor: bool) {
        let Ok(root) = serde_json::from_slice::<Value>(message) else { return };
        let Some(print) = root.get("print").filter(|print| print.is_object()) else { return };
        if let Some(status) = print.get("gcode_state").and_then(Value::as_str).map(|status| clip(status, 16).to_uppercase()).filter(|status| !status.is_empty()) {
            // The countdown runs only while printing: on a change, the time printed since the last report comes off.
            if Some(&status) != self.status.as_ref() {
                if let Some(left) = self.remaining {
                    if self.status.as_deref() == Some("RUNNING") {
                        if let Some(since) = self.remaining_at.filter(|since| now > *since) {
                            self.remaining = Some((left - (now - since) as f64 / 60_000.0).max(0.0));
                        }
                    }
                    self.remaining_at = Some(now);
                }
            }
            self.status = Some(status);
        }
        if let Some(file) = print.get("subtask_name").and_then(Value::as_str).map(|file| clip(file, 120)).filter(|file| !file.is_empty()) {
            self.file = Some(file);
        }
        let int = |key: &str| number(print.get(key)).map(|value| value as i64);
        if let Some(percent) = int("mc_percent") {
            self.percent = Some(percent.clamp(0, 100));
        }
        if let Some(left) = int("mc_remaining_time") {
            self.remaining = Some(left.max(0) as f64);
            self.remaining_at = Some(now);
        }
        self.layer = int("layer_num").map(|layer| layer.max(0)).or(self.layer);
        self.layers = int("total_layer_num").map(|layers| layers.max(0)).or(self.layers);
        self.error = int("print_error").or(self.error);
        self.nozzle = number(print.get("nozzle_temper")).or(self.nozzle);
        self.nozzle_target = number(print.get("nozzle_target_temper")).or(self.nozzle_target);
        self.bed = number(print.get("bed_temper")).or(self.bed);
        self.bed_target = number(print.get("bed_target_temper")).or(self.bed_target);
        if chamber_sensor {
            self.chamber = number(print.get("chamber_temper")).or(self.chamber);
        }
        if let Some(device) = print.get("device") {
            if let Some(nozzles) = device.pointer("/extruder/info").and_then(Value::as_array) {
                let active = number(device.pointer("/extruder/state")).map_or(0, |state| (state as i64 >> 4) & 0xf);
                let pick = nozzles.iter().find(|nozzle| number(nozzle.get("id")).map(|id| id as i64) == Some(active)).or(nozzles.first());
                if let Some(packed) = pick.and_then(|nozzle| number(nozzle.get("temp"))) {
                    let (now, target) = unpack(packed);
                    (self.nozzle, self.nozzle_target) = (Some(now), Some(target));
                }
            }
            if let Some(packed) = number(device.pointer("/bed/info/temp")) {
                let (now, target) = unpack(packed);
                (self.bed, self.bed_target) = (Some(now), Some(target));
            }
            if let Some(packed) = number(device.pointer("/ctc/info/temp")) {
                self.chamber = Some(unpack(packed).0);
            }
        }
    }

    pub fn job(&self) -> Value {
        json!({
            "status": self.status, "file": self.file, "percent": self.percent, "remainingMin": self.remaining.map(|left| (left * 100.0).round() / 100.0),
            "remainingAt": self.remaining_at, "layer": self.layer, "layers": self.layers, "nozzle": self.nozzle, "nozzleTarget": self.nozzle_target,
            "bed": self.bed, "bedTarget": self.bed_target, "chamber": self.chamber, "error": self.error.filter(|code| *code != 0),
        })
    }
}

/// X1 Carbon serials start with 00M, X1E with 03W: the printers with a chamber sensor.
fn chamber_sensor(serial: &str) -> bool {
    serial.starts_with("00M") || serial.starts_with("03W")
}

type Shared = Arc<Mutex<Vec<(String, String, Option<Report>)>>>;

async fn watch(index: usize, printer: Printer, shared: Shared) {
    let set = |state: &str, report: Option<Report>| {
        if let Ok(mut list) = shared.lock() {
            list[index].1 = state.to_owned();
            if report.is_some() {
                list[index].2 = report;
            }
        }
    };
    let mut wait = 5;
    let mut report = Report::default();
    loop {
        let pinned = Arc::new(Pinned(Mutex::new(None)));
        let attempt = async {
            let config = tls_config_with(true, pinned.clone()).ok_or("tls")?;
            let tcp = tokio::time::timeout(Duration::from_secs(10), tokio::net::TcpStream::connect((printer.host.as_str(), 8883))).await.map_err(|_| "timeout")?.map_err(|_| "unreachable")?;
            let name = ServerName::try_from(printer.serial.clone()).or_else(|_| ServerName::try_from("bambulab".to_owned())).map_err(|_| "tls")?;
            let mut stream = tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, tcp).await.map_err(|_| "tls")?;
            let seen = pinned.0.lock().ok().and_then(|seen| seen.clone()).unwrap_or_default();
            let wanted = printer.fingerprint.trim().replace(':', "").to_lowercase();
            if !wanted.is_empty() && wanted != seen {
                return Err("certificate");
            }
            connect(&mut stream, &format!("opendock-{:08x}", rand::random::<u32>()), "bblp", &printer.access_code).await?;
            Ok(stream)
        };
        let mut stream = match attempt.await {
            Ok(stream) => stream,
            Err(kind) => {
                set(kind, None);
                tokio::time::sleep(Duration::from_secs(wait)).await;
                wait = (wait * 2).min(120);
                continue;
            }
        };
        wait = 5;
        let report_topic = format!("device/{}/report", printer.serial);
        let request = format!("device/{}/request", printer.serial);
        let push_all = json!({ "pushing": { "sequence_id": "0", "command": "pushall" } }).to_string();
        if stream.write_all(&subscribe_packet(1, &[&report_topic])).await.is_err() || stream.write_all(&publish_packet(&request, push_all.as_bytes(), 0, false, 0)).await.is_err() {
            continue;
        }
        set("connected", None);
        let mut ping = tokio::time::interval(Duration::from_secs(30));
        loop {
            tokio::select! {
                incoming = read_packet(&mut stream) => match incoming {
                    Ok(Incoming::Publish { payload, .. }) => {
                        report.merge(&payload, now_ms(), chamber_sensor(&printer.serial));
                        set("connected", Some(report.clone()));
                    }
                    Ok(_) => {}
                    Err(_) => break,
                },
                _ = ping.tick() => if stream.write_all(&[0xc0, 0]).await.is_err() { break },
            }
        }
        set("unreachable", None);
        tokio::time::sleep(Duration::from_secs(wait)).await;
    }
}

pub async fn run(mut ctx: Ctx) {
    let printers: Vec<Printer> = ctx.config.bambu.printers.iter().filter(|printer| !printer.host.trim().is_empty() && !printer.serial.trim().is_empty() && super::is_local_host(printer.host.trim())).take(MAX_PRINTERS).cloned().collect();
    let shared: Shared = Arc::new(Mutex::new(printers.iter().map(|printer| (if printer.name.is_empty() { printer.serial.clone() } else { printer.name.clone() }, "connecting".to_owned(), None)).collect()));
    let tasks: Vec<_> = printers.into_iter().enumerate().map(|(index, printer)| tokio::spawn(watch(index, printer, shared.clone()))).collect();
    struct Stop(Vec<tokio::task::JoinHandle<()>>);
    impl Drop for Stop {
        fn drop(&mut self) {
            self.0.iter().for_each(tokio::task::JoinHandle::abort);
        }
    }
    let _stop = Stop(tasks);
    loop {
        let names: Vec<String> = ctx.tiles().iter().flat_map(|tile| lines(&tile.target)).collect();
        let list: Vec<Value> = shared.lock().map(|list| list.iter().filter(|(name, _, _)| names.is_empty() || names.iter().any(|wanted| wanted.eq_ignore_ascii_case(name))).map(|(name, state, report)| json!({ "name": name, "state": state, "job": report.as_ref().map(Report::job) })).collect()).unwrap_or_default();
        publish("bambu", json!({ "printers": list, "now": now_ms() }));
        ctx.sleep(Duration::from_secs(2)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_reports() {
        let mut report = Report::default();
        report.merge(br#"{"print":{"gcode_state":"RUNNING","mc_percent":40,"mc_remaining_time":"30","subtask_name":"benchy","nozzle_temper":219.96,"bed_temper":60,"chamber_temper":5,"layer_num":10,"total_layer_num":100}}"#, 1_000, false);
        assert_eq!(report.status.as_deref(), Some("RUNNING"));
        assert_eq!(report.remaining, Some(30.0));
        assert_eq!(report.nozzle, Some(220.0));
        assert_eq!(report.chamber, None, "an A1's fixed chamber number is left out");
        // A P1 sends only what changed: the rest stays.
        report.merge(br#"{"print":{"mc_percent":41}}"#, 2_000, false);
        assert_eq!(report.percent, Some(41));
        assert_eq!(report.file.as_deref(), Some("benchy"));
        // Pausing 10 minutes in takes those minutes off the countdown.
        report.merge(br#"{"print":{"gcode_state":"PAUSE"}}"#, 1_000 + 600_000, false);
        assert_eq!(report.remaining, Some(20.0));
        assert_eq!(report.remaining_at, Some(601_000));
        report.merge(b"not json", 0, false);
        report.merge(br#"{"info":{}}"#, 0, false);
        assert_eq!(report.status.as_deref(), Some("PAUSE"));
    }

    #[test]
    fn reads_the_h2_device_block() {
        let mut report = Report::default();
        let packed = (220i64 << 16) | 215;
        let message = format!(r#"{{"print":{{"device":{{"extruder":{{"state":16,"info":[{{"id":0,"temp":1}},{{"id":1,"temp":{packed}}}]}},"bed":{{"info":{{"temp":{}}}}},"ctc":{{"info":{{"temp":35}}}}}}}}}}"#, (65i64 << 16) | 60);
        report.merge(message.as_bytes(), 0, false);
        assert_eq!((report.nozzle, report.nozzle_target), (Some(215.0), Some(220.0)));
        assert_eq!((report.bed, report.bed_target), (Some(60.0), Some(65.0)));
        assert_eq!(report.chamber, Some(35.0));
        assert!(chamber_sensor("00M09A") && !chamber_sensor("01P00A"));
    }
}
