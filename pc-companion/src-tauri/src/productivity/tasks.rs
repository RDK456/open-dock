//! Build and test tasks, dev servers and scripts set up on this PC: started from the phone, with their state and the
//! end of their output. Only processes started here are tracked; a task stops after 30 minutes, a server after a day.
use std::collections::HashMap;
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The output kept per job.
const TAIL: usize = 8 * 1024;

struct Job {
    child: Option<Child>,
    state: String,
    output: Arc<Mutex<String>>,
    started: Instant,
    limit: Duration,
}

fn jobs() -> &'static Mutex<HashMap<String, Job>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Job>>> = OnceLock::new();
    JOBS.get_or_init(Default::default)
}

/// Keeps the last `TAIL` bytes, cut at a character boundary.
pub fn keep_tail(buffer: &mut String, more: &str) {
    buffer.push_str(more);
    if buffer.len() > TAIL {
        let mut cut = buffer.len() - TAIL;
        while !buffer.is_char_boundary(cut) {
            cut += 1;
        }
        buffer.drain(..cut);
    }
}

/// Splits a command line into words, keeping "quoted parts" together.
pub fn split_args(line: &str) -> Vec<String> {
    let (mut words, mut word, mut quoted, mut any) = (Vec::new(), String::new(), false, false);
    for c in line.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                any = true;
            }
            c if c.is_whitespace() && !quoted => {
                if any {
                    words.push(std::mem::take(&mut word));
                    any = false;
                }
            }
            c => {
                word.push(c);
                any = true;
            }
        }
    }
    if any {
        words.push(word);
    }
    words
}

/// Updates finished and overdue jobs.
fn reap(job: &mut Job) {
    let Some(child) = job.child.as_mut() else { return };
    match child.try_wait() {
        Ok(Some(status)) => {
            job.state = if status.success() { "Completed".into() } else { format!("Failed ({})", status.code().unwrap_or(-1)) };
            job.child = None;
        }
        Ok(None) if job.started.elapsed() > job.limit => {
            kill_tree(child);
            job.state = "Timed out".into();
            job.child = None;
        }
        Ok(None) => {}
        Err(_) => {
            job.state = "Failed".into();
            job.child = None;
        }
    }
}

fn kill_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        // The whole tree: a dev server's npm starts node, which would keep the port.
        let pid = child.id().to_string();
        let _ = super::system::run("taskkill.exe", &["/T", "/F", "/PID", &pid], Duration::from_secs(5));
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// "Not started", "Running", "Completed", "Failed (1)", "Stopped" or "Timed out", and the output's end.
pub fn state(id: &str) -> (String, String) {
    let mut jobs = jobs().lock().unwrap_or_else(|poison| poison.into_inner());
    match jobs.get_mut(id) {
        Some(job) => {
            reap(job);
            (job.state.clone(), job.output.lock().map(|output| output.clone()).unwrap_or_default())
        }
        None => ("Not started".into(), String::new()),
    }
}

pub fn start(id: &str, program: &str, args: &str, cwd: &str, server: bool) -> Result<(), String> {
    let mut jobs = jobs().lock().unwrap_or_else(|poison| poison.into_inner());
    if let Some(job) = jobs.get_mut(id) {
        reap(job);
        if job.child.is_some() {
            return Err("Already running".into());
        }
    }
    if program.trim().is_empty() {
        return Err("Set the program for this task in Open Dock".into());
    }
    #[cfg(windows)]
    let mut command = {
        // Through cmd so npm, gradle and other .cmd launchers work like they do in a terminal.
        let mut command = Command::new("cmd.exe");
        command.arg("/C").arg(program.trim()).args(split_args(args));
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        command
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut command = Command::new(program.trim());
        command.args(split_args(args));
        command
    };
    if !cwd.trim().is_empty() {
        command.current_dir(cwd.trim());
    }
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|error| format!("Couldn't start: {error}"))?;
    let output = Arc::new(Mutex::new(String::new()));
    for pipe in [child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>), child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>)].into_iter().flatten() {
        let output = output.clone();
        std::thread::spawn(move || {
            let mut pipe = pipe;
            let mut buffer = [0u8; 2048];
            while let Ok(count) = pipe.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                if let Ok(mut output) = output.lock() {
                    keep_tail(&mut output, &String::from_utf8_lossy(&buffer[..count]));
                }
            }
        });
    }
    let limit = if server { Duration::from_secs(24 * 3600) } else { Duration::from_secs(30 * 60) };
    jobs.insert(id.to_owned(), Job { child: Some(child), state: "Running".into(), output, started: Instant::now(), limit });
    Ok(())
}

pub fn stop(id: &str) -> Result<(), String> {
    let mut jobs = jobs().lock().unwrap_or_else(|poison| poison.into_inner());
    let job = jobs.get_mut(id).ok_or("Not running")?;
    reap(job);
    let mut child = job.child.take().ok_or("Not running")?;
    kill_tree(&mut child);
    job.state = "Stopped".into();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_lines() {
        assert_eq!(split_args(r#"run dev -- --port 5173 "C:\My Projects\x" """#), vec!["run", "dev", "--", "--port", "5173", r"C:\My Projects\x", ""]);
        assert!(split_args("   ").is_empty());
    }

    #[test]
    fn output_tail_keeps_the_end_on_a_char_boundary() {
        let mut buffer = String::new();
        keep_tail(&mut buffer, &"é".repeat(TAIL));
        keep_tail(&mut buffer, "done");
        assert!(buffer.len() <= TAIL && buffer.ends_with("done") && buffer.starts_with('é'));
    }

    #[test]
    fn runs_and_reports() {
        start("test-echo", "echo", "hello", "", false).unwrap();
        let until = Instant::now() + Duration::from_secs(10);
        while state("test-echo").0 == "Running" && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(50));
        }
        std::thread::sleep(Duration::from_millis(100));
        let (status, output) = state("test-echo");
        assert_eq!(status, "Completed");
        assert!(output.contains("hello"));
        assert_eq!(state("never").0, "Not started");
    }
}
