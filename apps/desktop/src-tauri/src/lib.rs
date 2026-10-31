//! Signal's desktop shell (#32): its own window around the UI signald serves, and a tray icon
//! that shows who is working and what needs Chris. Closing the window hides it to the tray;
//! Quit from the tray menu stops signald if this shell started it.

pub mod daemon;
pub mod glyph;

use std::sync::Mutex;

use daemon::Daemon;
use glyph::Mark;
use serde::Deserialize;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

const TRAY: &str = "signal";
const WINDOW: &str = "main";
/// Passed by the login item, so a launch at login waits in the tray.
const HIDDEN: &str = "--hidden";
/// The tray icon's size. Windows scales it to the taskbar; 32 stays crisp at 200%.
const ICON_PX: u32 = 32;

/// What the shell keeps: the tray's two count rows, the daemon, and the splash's last line.
struct Shell {
    working: MenuItem<Wry>,
    needs: MenuItem<Wry>,
    mark: Mutex<Mark>,
    daemon: Mutex<Option<Daemon>>,
    status: Mutex<String>,
}

/// The counts the UI reports (apps/web/src/desktop/tray.ts).
#[derive(Deserialize)]
struct Counts {
    working: u32,
    needs: u32,
    link: String,
}

#[tauri::command]
fn tray_counts(app: AppHandle, counts: Counts) {
    let mark = Mark {
        working: counts.working,
        needs: counts.needs,
        live: counts.link == "live",
    };
    paint(&app, mark);
}

fn icon(mark: Mark) -> Image<'static> {
    Image::new_owned(glyph::render(mark, ICON_PX), ICON_PX, ICON_PX)
}

/// Redraws the tray for `mark`, if it changed: the icon, its hover text and the menu's counts.
fn paint(app: &AppHandle, mark: Mark) {
    let shell = app.state::<Shell>();
    {
        let mut last = shell.mark.lock().unwrap();
        if *last == mark {
            return;
        }
        *last = mark;
    }
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.set_icon(Some(icon(mark)));
        let _ = tray.set_tooltip(Some(glyph::tooltip(mark)));
    }
    let (working, needs) = if mark.live {
        (
            format!("●  {} working", mark.working),
            format!(
                "◆  {} {}",
                mark.needs,
                if mark.needs == 1 {
                    "needs you"
                } else {
                    "need you"
                }
            ),
        )
    } else {
        ("●  not connected".into(), "◆  –".into())
    };
    let _ = shell.working.set_text(working);
    let _ = shell.needs.set_text(needs);
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(WINDOW) {
        let _ = w.unminimize();
        let _ = w.show();
        seen(&w, true);
        let _ = w.set_focus();
    }
}

/// Tells WebView2 whether anyone can see the page (#232). Hiding or minimising the window
/// doesn't: the page stays `visible` and its animations keep the GPU busy in the tray. With
/// this, the page goes `hidden`, Chromium stops drawing it, and `ui/visibility.ts` pauses
/// every animation until it comes back.
fn seen(window: &WebviewWindow, visible: bool) {
    #[cfg(windows)]
    let _ = window.with_webview(move |webview| unsafe {
        let _ = webview.controller().SetIsVisible(visible);
    });
    #[cfg(not(windows))]
    let _ = (window, visible);
}

/// Tells the splash what's happening; `error` turns it into the failure card.
fn say(window: &WebviewWindow, text: &str, error: bool) {
    let shell = window.state::<Shell>();
    *shell.status.lock().unwrap() = text.to_string();
    let js = format!(
        "window.say && window.say({}, {error})",
        serde_json::to_string(text).unwrap_or_default()
    );
    let _ = window.eval(&js);
}

fn build_tray(
    app: &AppHandle,
    working: &MenuItem<Wry>,
    needs: &MenuItem<Wry>,
) -> tauri::Result<()> {
    let at_login = app.autolaunch().is_enabled().unwrap_or(false);
    let menu = Menu::with_items(
        app,
        &[
            working,
            needs,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "open", "Open Signal", true, None::<&str>)?,
            &CheckMenuItem::with_id(
                app,
                "login",
                "Launch at login",
                true,
                at_login,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Quit Signal", true, None::<&str>)?,
        ],
    )?;
    let start = Mark {
        working: 0,
        needs: 0,
        live: false,
    };
    TrayIconBuilder::with_id(TRAY)
        .icon(icon(start))
        .tooltip(glyph::tooltip(start))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show(app),
            "login" => {
                let auto = app.autolaunch();
                let on = auto.is_enabled().unwrap_or(false);
                let _ = if on { auto.disable() } else { auto.enable() };
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

pub fn run() {
    let hidden = std::env::args().any(|a| a == HIDDEN);
    tauri::Builder::default()
        // First, so a second launch (a second click on the shortcut) only brings this one up.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show(app)
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![HIDDEN]),
        ))
        .invoke_handler(tauri::generate_handler![tray_counts])
        .setup(move |app| {
            let handle = app.handle();
            let working =
                MenuItem::with_id(handle, "working", "●  not connected", false, None::<&str>)?;
            let needs = MenuItem::with_id(handle, "needs", "◆  –", false, None::<&str>)?;
            app.manage(Shell {
                working: working.clone(),
                needs: needs.clone(),
                mark: Mutex::new(Mark {
                    working: 0,
                    needs: 0,
                    live: false,
                }),
                daemon: Mutex::new(None),
                status: Mutex::new("finding signald".into()),
            });
            build_tray(handle, &working, &needs)?;

            let window =
                WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("index.html".into()))
                    .title("Signal")
                    .inner_size(1440.0, 900.0)
                    .min_inner_size(760.0, 520.0)
                    .background_color(tauri::window::Color(3, 6, 11, 255))
                    .visible(!hidden)
                    // The splash may load after the first status went out; give it the latest.
                    .on_page_load(|webview, payload| {
                        if payload.event() == PageLoadEvent::Finished
                            && payload.url().port() != Some(daemon::port())
                        {
                            let status = webview.state::<Shell>().status.lock().unwrap().clone();
                            let js = format!(
                                "window.say && window.say({})",
                                serde_json::to_string(&status).unwrap_or_default()
                            );
                            let _ = webview.eval(&js);
                        }
                    })
                    .build()?;
            // A launch at login waits in the tray, unseen, until the tray opens it.
            if hidden {
                seen(&window, false);
            }

            // Find or start signald off the main thread, then send the window to it.
            std::thread::spawn(move || {
                let started = daemon::ensure(&|s| say(&window, s, false));
                match started.and_then(|d| daemon::launch_url().map(|u| (d, u))) {
                    Ok((d, url)) => {
                        *window.state::<Shell>().daemon.lock().unwrap() = Some(d);
                        match url.parse() {
                            Ok(url) => {
                                let _ = window.navigate(url);
                            }
                            Err(e) => say(&window, &format!("bad launch URL: {e}"), true),
                        }
                    }
                    Err(e) => say(&window, &e, true),
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            let Some(webview) = window.app_handle().get_webview_window(window.label()) else {
                return;
            };
            match event {
                // Closing the window keeps Signal in the tray; Quit is in the tray menu.
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    let _ = window.hide();
                    seen(&webview, false);
                    api.prevent_close();
                }
                // Minimising and restoring both arrive as a resize.
                tauri::WindowEvent::Resized(_) => {
                    let minimised = window.is_minimized().unwrap_or(false);
                    let shown = window.is_visible().unwrap_or(true);
                    seen(&webview, shown && !minimised);
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Signal's shell")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(mut d) = app.state::<Shell>().daemon.lock().unwrap().take() {
                    d.stop();
                }
            }
        });
}
