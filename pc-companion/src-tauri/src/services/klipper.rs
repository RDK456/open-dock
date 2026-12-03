//! Klipper printers through Moonraker's HTTP API on this network, every 3 s while a tile shows them. The phone gets
//! each printer's name, state and job (progress, time left, layers, temperatures, tool heads); never the address or key.
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{clip, fetch_json, lines, now_ms, publish, Ctx};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Printer {
    pub name: String,
    pub host: String,
    pub port: u16,
    pub api_key: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub printers: Vec<Printer>,
}

const BASE_OBJECTS: &[&str] = &["webhooks", "print_stats", "display_status", "virtual_sdcard", "heater_bed", "toolhead", "print_task_config"];

fn tool_number(name: &str) -> Option<u32> {
    if name == "extruder" { Some(0) } else { name.strip_prefix("extruder")?.parse().ok() }
}

/// The tool heads (in order, at most 8) and a chamber sensor from the printer's object list.
pub fn pick(objects: &[String]) -> (Vec<String>, Option<String>) {
    let mut extruders: Vec<String> = objects.iter().filter(|name| tool_number(name).is_some()).cloned().collect();
    extruders.sort_by_key(|name| tool_number(name));
    extruders.truncate(8);
    let chamber = objects.iter().find(|name| *name == "temperature_sensor cavity").or_else(|| objects.iter().find(|name| (name.starts_with("temperature_sensor ") || name.starts_with("heater_generic ")) && name.to_lowercase().contains("chamber"))).cloned();
    (extruders, chamber)
}

fn num(value: &Value, path: &str) -> Option<f64> {
    value.pointer(path).and_then(Value::as_f64).filter(|number| number.is_finite() && number.abs() < 1e9)
}

fn temp(value: &Value, path: &str) -> Option<f64> {
    num(value, path).map(|degrees| (degrees * 10.0).round() / 10.0)
}

fn text(value: &Value, path: &str, max: usize) -> Option<String> {
    value.pointer(path).and_then(Value::as_str).map(|text| clip(text, max)).filter(|text| !text.is_empty())
}

/// The name shown: no folders, no ".gcode".
pub fn file_name(path: &str) -> Option<String> {
    let name = path.rsplit('/').next().unwrap_or(path);
    let name = if name.to_lowercase().ends_with(".gcode") { &name[..name.len() - 6] } else { name };
    (!name.is_empty()).then(|| clip(name, 120))
}

/// The job from one `result.status`. `estimate`: the slicer's time for the file, `layers` its layer count.
pub fn parse(status: &Value, extruders: &[String], chamber: Option<&str>, estimate: Option<f64>, file_layers: Option<u64>, now: u64) -> Value {
    let klippy = text(status, "/webhooks/state", 16);
    let state = match klippy.as_deref() {
        None | Some("ready") => text(status, "/print_stats/state", 16).unwrap_or_else(|| "standby".into()),
        Some(other) => other.to_owned(),
    };
    let printing = state == "printing" || state == "paused";
    let progress = num(status, "/display_status/progress").or_else(|| num(status, "/virtual_sdcard/progress")).map(|progress| progress.clamp(0.0, 1.0));
    let elapsed = num(status, "/print_stats/print_duration");
    let mut remaining = None;
    if printing {
        // The slicer's estimate early on, blended into the printer's real pace as the print goes on.
        let slicer = estimate.filter(|estimate| *estimate > 0.0).zip(elapsed).map(|(estimate, elapsed)| (estimate - elapsed).max(0.0));
        let pace = progress.filter(|progress| *progress > 0.01 && *progress < 1.0).zip(elapsed.filter(|elapsed| *elapsed > 0.0)).map(|(progress, elapsed)| elapsed * (1.0 - progress) / progress);
        remaining = match (slicer, pace) {
            (Some(slicer), Some(pace)) => Some((1.0 - progress.unwrap_or(0.0)) * slicer + progress.unwrap_or(0.0) * pace),
            (slicer, pace) => slicer.or(pace),
        }
        .map(|left: f64| left.max(0.0).round());
    }
    let active = text(status, "/toolhead/extruder", 32);
    let task = status.get("print_task_config").cloned().unwrap_or(Value::Null);
    let tools: Vec<Value> = extruders.iter().filter_map(|name| {
        let index = tool_number(name)? as usize;
        let current = temp(status, &format!("/{name}/temperature"))?;
        let loaded = task.pointer(&format!("/filament_exist/{index}")) != Some(&Value::Bool(false));
        let color = task.pointer(&format!("/filament_color_rgba/{index}")).and_then(Value::as_str).filter(|hex| loaded && hex.len() >= 6 && hex[..6].chars().all(|c| c.is_ascii_hexdigit())).map(|hex| format!("#{}", hex[..6].to_uppercase()));
        let material = task.pointer(&format!("/filament_type/{index}")).and_then(Value::as_str).filter(|_| loaded).map(|text| clip(text, 12));
        Some(json!({ "index": index, "temp": current, "target": temp(status, &format!("/{name}/target")), "color": color, "material": material, "active": active.as_deref() == Some(name) }))
    }).collect();
    json!({
        "status": state,
        "percent": progress.map(|progress| (progress * 100.0).floor() as i64),
        "remainingSec": remaining,
        "remainingAt": remaining.map(|_| now),
        "elapsedSec": elapsed.map(f64::round),
        "layer": num(status, "/print_stats/info/current_layer").map(|layer| layer as i64),
        "layers": num(status, "/print_stats/info/total_layer").map(|layers| layers as u64).or(file_layers),
        "file": text(status, "/print_stats/filename", 255).and_then(|path| file_name(&path)),
        "message": if ["error", "shutdown", "startup"].contains(&state.as_str()) { text(status, "/print_stats/message", 160).or_else(|| text(status, "/webhooks/state_message", 160)) } else { None },
        "bed": temp(status, "/heater_bed/temperature"),
        "bedTarget": temp(status, "/heater_bed/target"),
        "chamber": chamber.and_then(|chamber| temp(status, &format!("/{chamber}/temperature"))),
        "tools": tools,
    })
}

fn query(extruders: &[String], chamber: Option<&str>) -> String {
    BASE_OBJECTS.iter().copied().chain(extruders.iter().map(String::as_str)).chain(chamber).map(|name| name.replace(' ', "%20")).collect::<Vec<_>>().join("&")
}

struct Watch {
    printer: Printer,
    objects: Option<(Vec<String>, Option<String>)>,
    file: Option<(String, Option<f64>, Option<u64>)>,
    last: Value,
}

impl Watch {
    async fn get(&self, path: &str) -> Result<Value, &'static str> {
        let port = if self.printer.port == 0 { 7125 } else { self.printer.port };
        let mut request = super::http().get(format!("http://{}:{port}{path}", self.printer.host.trim()));
        if !self.printer.api_key.is_empty() {
            request = request.header("X-Api-Key", &self.printer.api_key);
        }
        fetch_json(request).await.and_then(|answer| answer.get("result").cloned().ok_or("badAnswer"))
    }

    async fn poll(&mut self) -> Result<Value, &'static str> {
        if self.objects.is_none() {
            let list = self.get("/printer/objects/list").await?;
            let names: Vec<String> = list.get("objects").and_then(Value::as_array).map(|items| items.iter().filter_map(Value::as_str).map(str::to_owned).collect()).unwrap_or_default();
            self.objects = Some(pick(&names));
        }
        let (extruders, chamber) = self.objects.clone().unwrap_or_default();
        let result = self.get(&format!("/printer/objects/query?{}", query(&extruders, chamber.as_deref()))).await?;
        let status = result.get("status").cloned().unwrap_or(Value::Null);
        let filename = status.pointer("/print_stats/filename").and_then(Value::as_str).unwrap_or_default().to_owned();
        if !filename.is_empty() && self.file.as_ref().is_none_or(|(name, _, _)| *name != filename) {
            let meta = self.get(&format!("/server/files/metadata?filename={}", filename.replace('%', "%25").replace(' ', "%20").replace('#', "%23").replace('&', "%26"))).await.unwrap_or(Value::Null);
            self.file = Some((filename, meta.get("estimated_time").and_then(Value::as_f64), meta.get("layer_count").and_then(Value::as_u64)));
        }
        let (estimate, layers) = self.file.as_ref().map(|(_, estimate, layers)| (*estimate, *layers)).unwrap_or_default();
        Ok(parse(&status, &extruders, chamber.as_deref(), estimate, layers, now_ms()))
    }
}

pub async fn run(mut ctx: Ctx) {
    let mut printers: Vec<Watch> = ctx.config.klipper.printers.iter().filter(|printer| super::is_local_host(printer.host.trim())).take(4).map(|printer| Watch { printer: printer.clone(), objects: None, file: None, last: Value::Null }).collect();
    loop {
        let names: Vec<String> = ctx.tiles().iter().flat_map(|tile| lines(&tile.target)).collect();
        let mut list = Vec::new();
        for watch in printers.iter_mut() {
            let name = if watch.printer.name.is_empty() { watch.printer.host.clone() } else { watch.printer.name.clone() };
            if !names.is_empty() && !names.iter().any(|wanted| wanted.eq_ignore_ascii_case(&name)) {
                continue;
            }
            let (state, kind) = match watch.poll().await {
                Ok(job) => {
                    watch.last = job;
                    ("connected", None)
                }
                Err(kind) => {
                    watch.objects = None;
                    ("error", Some(kind))
                }
            };
            list.push(json!({ "name": name, "state": state, "error": kind, "job": watch.last, "updated": now_ms() }));
        }
        publish("klipper", json!({ "printers": list }));
        ctx.sleep(Duration::from_secs(3)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_objects() {
        let objects: Vec<String> = ["webhooks", "extruder1", "extruder", "extruder_stepper x", "temperature_sensor Chamber_Temp", "heater_bed"].map(String::from).to_vec();
        let (extruders, chamber) = pick(&objects);
        assert_eq!(extruders, vec!["extruder", "extruder1"]);
        assert_eq!(chamber.as_deref(), Some("temperature_sensor Chamber_Temp"));
        assert_eq!(query(&extruders, chamber.as_deref()).split('&').last(), Some("temperature_sensor%20Chamber_Temp"));
    }

    #[test]
    fn parses_a_print() {
        let status = json!({
            "webhooks": {"state": "ready"},
            "print_stats": {"state": "printing", "filename": "parts/bracket.gcode", "print_duration": 600.0, "info": {"current_layer": 12, "total_layer": null}},
            "display_status": {"progress": 0.25},
            "heater_bed": {"temperature": 59.96, "target": 60.0},
            "extruder": {"temperature": 214.04, "target": 215.0},
            "extruder1": {"temperature": 30.0, "target": 0.0},
            "toolhead": {"extruder": "extruder"},
            "print_task_config": {"filament_color_rgba": ["FF0000FF", "00FF00FF"], "filament_type": ["PLA", "PETG"], "filament_exist": [true, false]},
        });
        let job = parse(&status, &["extruder".into(), "extruder1".into()], None, Some(3000.0), Some(80), 5);
        assert_eq!(job["status"], "printing");
        assert_eq!(job["percent"], 25);
        // slicer 2400 s left, pace 1800 s: 0.75 * 2400 + 0.25 * 1800
        assert_eq!(job["remainingSec"], 2250.0);
        assert_eq!(job["remainingAt"], 5);
        assert_eq!(job["layers"], 80);
        assert_eq!(job["file"], "bracket");
        assert_eq!(job["bed"], 60.0);
        assert_eq!(job["tools"][0]["color"], "#FF0000");
        assert_eq!(job["tools"][0]["active"], true);
        assert_eq!(job["tools"][1]["material"], Value::Null, "an empty tool shows no filament");
    }

    #[test]
    fn klipper_errors_win() {
        let status = json!({"webhooks": {"state": "shutdown", "state_message": "MCU 'mcu' shutdown"}, "print_stats": {"state": "printing"}});
        let job = parse(&status, &[], None, None, None, 0);
        assert_eq!(job["status"], "shutdown");
        assert_eq!(job["message"], "MCU 'mcu' shutdown");
        assert_eq!(job["remainingSec"], Value::Null);
        assert_eq!(file_name("a.GCODE"), Some("a".into()));
    }
}
