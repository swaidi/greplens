// GrepLens desktop shell.
// Starts the bundled Python back end (resources/backend) on 127.0.0.1, waits until it answers,
// then opens the interface it serves. The back end is stopped when the window closes.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, RunEvent, Url};
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

const PORT: u16 = 8710;
const FEEDBACK_EMAIL: &str = "dev.oasis006@passmail.net";

struct Backend(Mutex<Option<CommandChild>>);

/// Set when GrepLens is closing, so the watchdog does not start the back end again.
static EXITING: AtomicBool = AtomicBool::new(false);
/// How many times the back end has been restarted without ever answering; after a few, the shell stops
/// hammering it and shows a readable page instead of a blank "connection refused".
static RESTARTS: AtomicUsize = AtomicUsize::new(0);
/// True once the back end has answered at least once, so a later restart is not treated as a failed launch.
static READY_ONCE: AtomicBool = AtomicBool::new(false);
/// True once the shell has given up launching the back end and shown the problem page.
static GAVE_UP: AtomicBool = AtomicBool::new(false);

/// Start the back end and watch it: its output is always read (an unread pipe can stall or break it),
/// and if it stops unexpectedly it is started again, up to a few quick attempts.
fn start_backend(app: AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let resources = app.path().resource_dir()?;
    // The back end is a program folder bundled as a resource (resources/backend), not a single self-extracting file.
    let exe = if cfg!(windows) { "greplens-backend.exe" } else { "greplens-backend" };
    let program = resources.join("backend").join(exe);
    let (mut rx, child) = app
        .shell()
        .command(program.to_string_lossy().to_string())
        .env("GREPLENS_RESOURCES", resources.to_string_lossy().to_string())
        .env("GREPLENS_PORT", PORT.to_string())
        .spawn()?;
    *app.state::<Backend>().0.lock().unwrap() = Some(child);
    std::thread::spawn(move || {
        while let Some(event) = rx.blocking_recv() {
            if let CommandEvent::Terminated(_) = event {
                break;
            }
        }
        app.state::<Backend>().0.lock().unwrap().take();
        if EXITING.load(Ordering::SeqCst) {
            return;
        }
        // If it never became ready, count the failed launch; after several, stop and let the page explain.
        if !READY_ONCE.load(Ordering::SeqCst) {
            let tries = RESTARTS.fetch_add(1, Ordering::SeqCst) + 1;
            if tries >= 6 {
                GAVE_UP.store(true, Ordering::SeqCst);
                return;
            }
        }
        std::thread::sleep(Duration::from_secs(1));
        if !EXITING.load(Ordering::SeqCst) && !backend_ready() {
            let _ = start_backend(app);
        }
    });
    Ok(())
}

fn backend_ready() -> bool {
    health_response().is_some()
}

/// The raw body of /api/health, or None if the back end did not answer.
fn health_response() -> Option<String> {
    let mut stream =
        TcpStream::connect_timeout(&([127, 0, 0, 1], PORT).into(), Duration::from_millis(500)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    stream
        .write_all(b"GET /api/health HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n")
        .ok()?;
    let mut reply = String::new();
    let _ = stream.read_to_string(&mut reply);
    if reply.starts_with("HTTP/1.1 200") || reply.starts_with("HTTP/1.0 200") {
        Some(reply)
    } else {
        None
    }
}

/// The version a back end already running on the port reports, if any (read from its /api/health JSON).
fn running_version() -> Option<String> {
    let body = health_response()?;
    let key = "\"version\":\"";
    let start = body.find(key)? + key.len();
    let end = body[start..].find('"')? + start;
    Some(body[start..end].to_string())
}

/// Ask the back end to close itself (it stops the AI engine first). Returns true once it has stopped answering.
fn request_shutdown() -> bool {
    let sent = TcpStream::connect_timeout(&([127, 0, 0, 1], PORT).into(), Duration::from_millis(500))
        .and_then(|mut stream| {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            stream.write_all(
                b"POST /api/shutdown HTTP/1.0\r\nHost: 127.0.0.1\r\nX-GrepLens: shutdown\r\nContent-Length: 0\r\n\r\n",
            )?;
            let mut reply = String::new();
            let _ = stream.read_to_string(&mut reply);
            Ok(reply.starts_with("HTTP/1.1 200") || reply.starts_with("HTTP/1.0 200"))
        })
        .unwrap_or(false);
    if !sent {
        return false;
    }
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(5) {
        if !backend_ready() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    false
}

/// Stop any back end process still running from an older version, so a fresh one can take the port.
/// It is asked to close normally first; it is ended by force only if it does not.
fn kill_stale_backend() {
    if request_shutdown() {
        return;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("taskkill")
            .args(["/IM", "greplens-backend.exe", "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("pkill")
            .args(["-f", "greplens-backend"])
            .status();
    }
    std::thread::sleep(Duration::from_millis(800));
}

/// GrepLens's data folder (logs and settings), the same place the back end uses.
fn data_folder() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("GREPLENS_DATA") {
        return Some(PathBuf::from(dir));
    }
    if cfg!(windows) {
        return std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("GrepLens"));
    }
    match std::env::var_os("XDG_DATA_HOME") {
        Some(d) if !d.is_empty() => Some(PathBuf::from(d).join("greplens")),
        _ => home_folder().map(|h| h.join(".local").join("share").join("greplens")),
    }
}

fn home_folder() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Remove API keys (sk-, xai-, gsk_, xoxb-, AIza...) and the user's custom server host from text before sharing.
/// Kept in step with the Python side in backend/greplens/diagnostics.py.
fn redact(text: &str, host: &str) -> String {
    const PREFIXES: [&[u8]; 5] = [b"sk-", b"xai-", b"gsk_", b"xoxb-", b"AIza"];
    let bytes = text.as_bytes();
    let key_char = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-');
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut kept = 0;
    while i < bytes.len() {
        let prefix = PREFIXES.iter().find(|p| bytes[i..].starts_with(*p)).map_or(0, |p| p.len());
        if prefix > 0 {
            let mut end = i + prefix;
            while end < bytes.len() && key_char(bytes[end]) {
                end += 1;
            }
            if end - (i + prefix) >= 8 {
                out.push_str(&text[kept..i]);
                out.push_str("[removed]");
                i = end;
                kept = end;
                continue;
            }
        }
        i += 1;
    }
    out.push_str(&text[kept..]);
    // The user's own server address is nobody else's business.
    if host.is_empty() || matches!(host, "localhost" | "127.0.0.1" | "::1") {
        out
    } else {
        out.replace(host, "[custom address]")
    }
}

/// The host of the user's custom AI address, read straight from settings.json so it works when the back end is down.
fn custom_host(data: &std::path::Path) -> String {
    let Ok(raw) = std::fs::read_to_string(data.join("settings.json")) else { return String::new() };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else { return String::new() };
    let base = value.get("online").and_then(|o| o.get("connections")).and_then(|c| c.get("custom"))
        .and_then(|c| c.get("base")).and_then(|b| b.as_str()).unwrap_or("");
    Url::parse(base).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default()
}

/// Gather the logs and basic system information into a folder on the Desktop (or the home folder), with API keys
/// removed, when the back end will not start; returns the folder's path. Built into GrepLens: no script is run.
fn collect_diagnostics(app: &AppHandle) -> Option<String> {
    let data = data_folder()?;
    let home = home_folder()?;
    let desktop = home.join("Desktop");
    let base = if desktop.is_dir() { desktop } else { home };
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    let out = base.join(format!("greplens-diagnostics-{stamp}"));
    std::fs::create_dir_all(&out).ok()?;
    let info = format!(
        "GrepLens diagnostics\nGrepLens version: {}\nOS: {} ({})\nData folder: {}\n",
        app.package_info().version,
        std::env::consts::OS,
        std::env::consts::ARCH,
        data.display()
    );
    std::fs::write(out.join("system-info.txt"), info).ok()?;
    let mut files: Vec<PathBuf> = std::fs::read_dir(data.join("logs"))
        .map(|dir| dir.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "log")).collect())
        .unwrap_or_default();
    files.push(data.join("settings.json"));
    let host = custom_host(&data);
    for file in files {
        if let (Ok(raw), Some(name)) = (std::fs::read(&file), file.file_name()) {
            let text = String::from_utf8_lossy(&raw);
            let mut start = text.len().saturating_sub(200_000); // the last 200 KB, cut on a character boundary
            while !text.is_char_boundary(start) {
                start += 1;
            }
            let tail = &text[start..];
            let _ = std::fs::write(out.join(name), redact(tail, &host));
        }
    }
    Some(out.to_string_lossy().to_string())
}

/// Percent-encode text so it is safe inside a data: URL.
fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 3);
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push_str(&format!("{b:02X}"));
        }
    }
    out
}

/// A calm, bilingual page shown when the back end will not start, naming the saved diagnostics file.
fn problem_page(saved: Option<String>) -> String {
    let saved_line = match saved {
        Some(ref p) => {
            let safe = p.replace('&', "&amp;").replace('<', "&lt;");
            format!(
                "<p class=\"ok\">A diagnostics file was saved to:<br><code>{safe}</code></p>\
                 <p class=\"ok\" dir=\"rtl\">تم حفظ ملف التشخيص في المسار أعلاه.</p>"
            )
        }
        None => String::new(),
    };
    // Raw string so the CSS braces need no escaping; the two placeholders are swapped in afterwards.
    let template = r#"<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F3F5F7;font-family:'Segoe UI',system-ui,sans-serif;color:#384250;padding:24px}
.box{max-width:560px;text-align:center}h1{font-size:22px;color:#17202B;margin:0 0 10px}
p{line-height:1.5;margin:10px 0}code{background:#EAEEF2;padding:2px 6px;border-radius:6px;font-size:13px;word-break:break-all}
.ok{color:#0B6576}.m{color:#6B7280;font-size:14px}a{color:#0B6576}</style></head><body><div class="box">
<h1>GrepLens could not start · تعذّر تشغيل GrepLens</h1>
<p>The background service did not start on this computer. GrepLens keeps trying, and will open automatically if it starts.</p>
<p dir="rtl">لم تبدأ الخدمة الخلفية على هذا الجهاز. يستمر GrepLens في المحاولة وسيفتح تلقائيًا عند نجاحها.</p>
__SAVED__
<p class="m">Please email the diagnostics file to <a href="mailto:__EMAIL__">__EMAIL__</a>.</p>
</div></body></html>"#;
    let html = template.replace("__SAVED__", &saved_line).replace("__EMAIL__", FEEDBACK_EMAIL);
    format!("data:text/html,{}", encode(&html))
}

/// GET a path from the back end and return the response body (HTTP/1.0, so the body ends when the stream does).
fn backend_get(path: &str) -> Option<String> {
    let mut stream =
        TcpStream::connect_timeout(&([127, 0, 0, 1], PORT).into(), Duration::from_millis(500)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    stream
        .write_all(format!("GET {path} HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").as_bytes())
        .ok()?;
    let mut reply = String::new();
    stream.read_to_string(&mut reply).ok()?;
    let (head, body) = reply.split_once("\r\n\r\n")?;
    if !head.contains(" 200") {
        return None;
    }
    Some(body.to_string())
}

/// Task notifications from Windows or Linux: a review, Create output, tool, document or update that finished or
/// failed. Shown only while GrepLens is not in front (inside the window, GrepLens shows its own message).
fn watch_events(app: AppHandle) {
    std::thread::spawn(move || {
        use tauri_plugin_notification::NotificationExt;
        let mut seen: Option<u64> = None;
        loop {
            std::thread::sleep(Duration::from_secs(3));
            if EXITING.load(Ordering::SeqCst) {
                return;
            }
            let path = format!("/api/events?after={}", seen.unwrap_or(0));
            let Some(body) = backend_get(&path) else { continue };
            let Ok(reply) = serde_json::from_str::<serde_json::Value>(&body) else { continue };
            let last = reply["seq"].as_u64().unwrap_or(0);
            let first_look = seen.is_none();
            seen = Some(last);
            if first_look || !reply["enabled"].as_bool().unwrap_or(true) || !reply["system"].as_bool().unwrap_or(true) {
                continue; // nothing from before the app started; or notifications are switched off
            }
            let in_front = app
                .get_webview_window("main")
                .map(|w| w.is_focused().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
                .unwrap_or(false);
            if in_front {
                continue;
            }
            for event in reply["events"].as_array().cloned().unwrap_or_default() {
                let title = event["title"].as_str().unwrap_or("GrepLens");
                let body = event["body"].as_str().unwrap_or("");
                let _ = app.notification().builder().title(format!("GrepLens: {title}")).body(body).show();
            }
        }
    });
}

/// Linux: the web engine (WebKitGTK) reports a pen as a mouse, with no pressure or tilt. GTK itself knows which
/// device moved (pen tip, eraser, touch screen or mouse), so GrepLens reads it here and tells the page whenever the
/// device changes. The pen hovers before it touches, so the page knows it is a pen before the first stroke starts.
#[cfg(target_os = "linux")]
fn watch_pen(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|wv| {
        use gtk::prelude::*;
        use webkit2gtk::WebViewExt;
        let view: webkit2gtk::WebView = wv.inner();
        let last = std::rc::Rc::new(std::cell::Cell::new(""));
        let target = view.clone();
        view.connect_event(move |_, event| {
            use gtk::gdk::{EventType, InputSource};
            if !matches!(event.event_type(), EventType::MotionNotify | EventType::ButtonPress | EventType::ProximityIn
                | EventType::TouchBegin) {
                return gtk::glib::Propagation::Proceed;
            }
            let kind = match event.source_device().map(|d| d.source()) {
                Some(InputSource::Pen) => "pen",
                Some(InputSource::Eraser) => "eraser",
                Some(InputSource::Touchscreen) => "touch",
                Some(_) => "mouse",
                None => return gtk::glib::Propagation::Proceed,
            };
            if last.get() != kind {
                last.set(kind);
                let script = format!("window.__glInput && window.__glInput('{kind}')");
                #[allow(deprecated)] // evaluate_javascript needs WebKitGTK 2.40; this works on older systems too
                target.run_javascript(&script, None::<&gtk::gio::Cancellable>, |_| {});
            }
            gtk::glib::Propagation::Proceed
        });
    });
}

/// Keep the window on the screen: shrink it if it is larger than the monitor, and pull it fully into view,
/// so it can never open wider than the screen with the title-bar buttons off the right edge.
fn fit_to_screen(window: &tauri::WebviewWindow) {
    let monitor = match window.current_monitor() {
        Ok(Some(m)) => m,
        _ => return,
    };
    let screen = *monitor.size();
    let origin = *monitor.position();
    let margin: u32 = 48; // leave room for the task bar / panel
    if let Ok(size) = window.outer_size() {
        let w = size.width.min(screen.width.saturating_sub(margin)).max(380);
        let h = size.height.min(screen.height.saturating_sub(margin)).max(520);
        if w != size.width || h != size.height {
            let _ = window.set_size(tauri::PhysicalSize::new(w, h));
        }
    }
    if let (Ok(size), Ok(pos)) = (window.outer_size(), window.outer_position()) {
        let max_x = (origin.x + screen.width as i32 - size.width as i32).max(origin.x);
        let max_y = (origin.y + screen.height as i32 - size.height as i32).max(origin.y);
        let x = pos.x.clamp(origin.x, max_x);
        let y = pos.y.clamp(origin.y, max_y);
        if x != pos.x || y != pos.y {
            let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
        }
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        // Remember the window's size and position between launches.
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            app.manage(Backend(Mutex::new(None)));
            let version = app.package_info().version.to_string();
            // Reuse a back end already running only if it is this same version; otherwise clear it and start fresh,
            // so reopening after an update always shows the new version rather than a leftover old one.
            match running_version() {
                Some(v) if v == version => {
                    READY_ONCE.store(true, Ordering::SeqCst);
                }
                Some(_) => {
                    kill_stale_backend();
                    start_backend(app.handle().clone())?;
                }
                None => {
                    start_backend(app.handle().clone())?;
                }
            }

            let window = app.get_webview_window("main").expect("main window");
            fit_to_screen(&window);  // never open wider or taller than the screen, nor off its edge
            #[cfg(target_os = "linux")]
            watch_pen(&window);
            watch_events(app.handle().clone());
            let app_handle = app.handle().clone();
            std::thread::spawn(move || {
                // Wait for the back end. If it answers, open it; if it gives up or takes too long, show the page.
                let start = Instant::now();
                loop {
                    if backend_ready() {
                        READY_ONCE.store(true, Ordering::SeqCst);
                        RESTARTS.store(0, Ordering::SeqCst);
                        let url = Url::parse(&format!("http://127.0.0.1:{PORT}/?v={version}")).expect("valid url");
                        let _ = window.navigate(url);
                        return;
                    }
                    // Give up fast if the back end keeps dying; otherwise allow a slow first launch to finish.
                    if GAVE_UP.load(Ordering::SeqCst) || start.elapsed() > Duration::from_secs(60) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(300));
                }
                // Could not start: save diagnostics and show a readable page, then keep trying in the background.
                let saved = collect_diagnostics(&app_handle);
                if let Ok(url) = Url::parse(&problem_page(saved)) {
                    let _ = window.navigate(url);
                }
                loop {
                    std::thread::sleep(Duration::from_secs(5));
                    if EXITING.load(Ordering::SeqCst) {
                        return;
                    }
                    if GAVE_UP.load(Ordering::SeqCst) && !EXITING.load(Ordering::SeqCst) {
                        // keep a slow retry going even after giving up the fast attempts
                        GAVE_UP.store(false, Ordering::SeqCst);
                        RESTARTS.store(0, Ordering::SeqCst);
                        let _ = start_backend(app_handle.clone());
                    }
                    if backend_ready() {
                        READY_ONCE.store(true, Ordering::SeqCst);
                        let url = Url::parse(&format!("http://127.0.0.1:{PORT}/?v={version}")).expect("valid url");
                        let _ = window.navigate(url);
                        return;
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building GrepLens");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            EXITING.store(true, Ordering::SeqCst);
            if let Some(child) = handle.state::<Backend>().0.lock().unwrap().take() {
                // a normal close first; force only if the back end does not stop within a few seconds
                if !request_shutdown() {
                    stop_tree(child.pid());
                }
                let _ = child.kill();
            }
        }
    });
}

/// Stop the back end together with the AI engine processes it started.
#[cfg(windows)]
fn stop_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

#[cfg(not(windows))]
fn stop_tree(pid: u32) {
    let _ = std::process::Command::new("pkill").args(["-TERM", "-P", &pid.to_string()]).status();
}

#[cfg(test)]
mod tests {
    use super::redact;

    #[test]
    fn keys_are_removed_and_other_text_kept() {
        let text = "key sk-ant-api03-ABCDEFGH123 and AIzaSyD0123456789 but sk-short and naïve text";
        assert_eq!(redact(text, ""), "key [removed] and [removed] but sk-short and naïve text");
    }

    #[test]
    fn new_prefixes_and_custom_host_removed() {
        assert_eq!(
            redact("xai-ABCDEFGH12345 gsk_ABCDEFGH12345 xoxb-123456789012", ""),
            "[removed] [removed] [removed]"
        );
        assert_eq!(
            redact("connecting to ai.mycompany.local now", "ai.mycompany.local"),
            "connecting to [custom address] now"
        );
        // a local host is not redacted
        assert_eq!(redact("http://127.0.0.1:8710/x", "127.0.0.1"), "http://127.0.0.1:8710/x");
    }
}
