//! Finding or starting signald (#32). The shell owns no state of its own: signald is the daemon,
//! the checkout is where it runs from, and `~/.signal/token` is how the window gets in.
//!
//! - If something already answers `/api/health` as signald on 4317 (a `pnpm start` in a
//!   terminal), the shell attaches to it and leaves it running when it quits.
//! - Otherwise it starts `node --import tsx src/main.ts` in the checkout's `apps/signald`, with
//!   no shell and no console window, logging to `~/.signal/desktop.log`, and stops it on quit.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// signald's port, `SIGNAL_PORT` in packages/shared.
pub const DEFAULT_PORT: u16 = 4317;

/// The port to find signald on: 4317, or `$SIGNAL_PORT`, so a worktree's shell can show the
/// worktree's own signald (`--port 4319`) beside the one on 4317.
pub fn port() -> u16 {
    std::env::var("SIGNAL_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

fn origin() -> String {
    format!("http://127.0.0.1:{}", port())
}

/// The signald the window shows: one this shell started, or one that was already running.
pub enum Daemon {
    Started(Child),
    Attached,
}

impl Daemon {
    /// Stops signald if this shell started it. One that was already running keeps running.
    pub fn stop(&mut self) {
        if let Daemon::Started(child) = self {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn home() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_default()
}

/// signald's own folder: `$SIGNAL_HOME`, or `~/.signal`, as `apps/signald/src/config.ts` has it.
pub fn signal_home() -> PathBuf {
    std::env::var_os("SIGNAL_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".signal"))
}

/// The checkout to run signald from: `$SIGNAL_REPO`, else `~/dev/Dashboard`, else the one
/// this shell was built in. A worktree build points at its worktree only as the last resort,
/// so an installed shell keeps working after the worktree is gone.
pub fn repo() -> Option<PathBuf> {
    let built = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    [
        std::env::var_os("SIGNAL_REPO").map(PathBuf::from),
        Some(home().join("dev").join("Dashboard")),
        Some(built),
    ]
    .into_iter()
    .flatten()
    .find(|p| p.join("apps/signald/src/main.ts").is_file())
    .and_then(|p| p.canonicalize().ok())
    .map(strip_verbatim)
}

/// `\\?\C:\…` → `C:\…`: node and the log read better without the verbatim prefix.
fn strip_verbatim(p: PathBuf) -> PathBuf {
    match p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(s) => PathBuf::from(s),
        None => p,
    }
}

/// Whether signald answers on 4317. A plain HTTP/1.1 GET: the shell needs no HTTP client.
pub fn healthy() -> bool {
    let port = port();
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    let req =
        format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut body = String::new();
    let _ = s.read_to_string(&mut body);
    body.starts_with("HTTP/1.1 200") && body.contains(r#""name":"signald""#)
}

/// The launch URL with the install token, as `launchUrl()` in `security.ts` builds it.
pub fn launch_url() -> Result<String, String> {
    let path = signal_home().join("token");
    let token =
        fs::read_to_string(&path).map_err(|e| format!("can't read {}: {e}", path.display()))?;
    let token = token.trim();
    if token.is_empty() {
        return Err(format!("{} is empty", path.display()));
    }
    // The token is base64url, but escape anything else rather than trust it.
    let escaped: String = token
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect();
    Ok(format!("{}/?token={escaped}", origin()))
}

fn log_file() -> Result<File, String> {
    let dir = signal_home();
    fs::create_dir_all(&dir).map_err(|e| format!("can't make {}: {e}", dir.display()))?;
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("desktop.log"))
        .map_err(|e| format!("can't open the log: {e}"))
}

/// `node` with arguments, in `cwd`, without a console window, its output appended to the log.
fn node(cwd: &Path, args: &[&str]) -> Result<Command, String> {
    let log = log_file()?;
    let err = log.try_clone().map_err(|e| e.to_string())?;
    let mut cmd = Command::new("node");
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(log)
        .stderr(err);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(cmd)
}

/// Attaches to a running signald or starts one; `say` reports each step to the splash.
pub fn ensure(say: &dyn Fn(&str)) -> Result<Daemon, String> {
    if healthy() {
        return Ok(Daemon::Attached);
    }
    let repo = repo()
        .ok_or("can't find the Signal checkout: set SIGNAL_REPO, or clone it to ~/dev/Dashboard")?;
    let missing = |what: &str| format!("{what} {}: run pnpm install there", repo.display());

    // signald serves the built UI; build it once if this checkout never has.
    if !repo.join("apps/web/dist/index.html").is_file() {
        say("building the UI");
        let vite = repo.join("apps/web/node_modules/vite/bin/vite.js");
        if !vite.is_file() {
            return Err(missing("no vite in"));
        }
        let vite = vite.to_string_lossy().into_owned();
        let status = node(&repo.join("apps/web"), &[vite.as_str(), "build"])?
            .status()
            .map_err(|e| format!("can't run node: {e}"))?;
        if !status.success() {
            return Err("the UI build failed; see ~/.signal/desktop.log".into());
        }
    }

    say("starting signald");
    if !repo.join("apps/signald/node_modules/tsx").is_dir() {
        return Err(missing("no tsx in"));
    }
    let other_port = port().to_string();
    let mut args = vec!["--import", "tsx", "src/main.ts"];
    if port() != DEFAULT_PORT {
        args.extend(["--port", other_port.as_str()]);
    }
    let mut child = node(&repo.join("apps/signald"), &args)?
        .spawn()
        .map_err(|e| format!("can't start node (is it on PATH?): {e}"))?;

    let deadline = Instant::now() + Duration::from_secs(90);
    while Instant::now() < deadline {
        if healthy() {
            return Ok(Daemon::Started(child));
        }
        if let Ok(Some(code)) = child.try_wait() {
            return Err(format!(
                "signald exited ({code}); see ~/.signal/desktop.log"
            ));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    let _ = child.kill();
    Err("signald didn't answer within 90 s; see ~/.signal/desktop.log".into())
}
