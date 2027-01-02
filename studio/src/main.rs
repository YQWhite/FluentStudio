#![windows_subsystem = "windows"]
mod chat;
mod cloud;
mod competition;
mod config;
mod desktop;
mod director;
mod feeds;
mod lan;
mod listen;
mod maintenance;
mod migration;
mod match_engine;
mod native;
mod program;
mod replay;
mod rtc;
mod service;
mod sync;
mod tournaments;
mod voice;
use service::{gsi_config, now, read_json, save_json, Hub};
use std::sync::mpsc;
use uuid::Uuid;
type Reply = Result<V, String>;
use serde_json::{json, Value as V};
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::webview::NewWindowResponse;
use tauri::{
    menu::MenuBuilder,
    tray::{TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, PhysicalPosition, PhysicalSize, RunEvent, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};
type Pipe = mpsc::Sender<V>;
static FIRST: AtomicBool = AtomicBool::new(true);
static PAINTED: AtomicBool = AtomicBool::new(false);
static SHOW_PENDING: AtomicBool = AtomicBool::new(false);
static DESKTOP_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
const WEBVIEW_BROWSER_ARGS: &str = "--autoplay-policy=no-user-gesture-required --disable-renderer-backgrounding --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling";

// Pickers run on a blocking worker. Give Windows an owner so a dialog cannot
// disappear behind the workbench, especially in fullscreen mode.
fn studio_file_dialog() -> rfd::FileDialog {
    let dialog = rfd::FileDialog::new();
    match DESKTOP_APP.get().and_then(|app| app.get_webview_window("main")) {
        Some(window) => dialog.set_parent(&window),
        None => dialog,
    }
}
fn post(out: &Pipe, obj: V) {
    let _ = out.send(obj);
}
fn follow_tool_popups(app: &AppHandle, main: &tauri::WebviewWindow) {
    let (Ok(main_pos), Ok(main_size), Ok(scale)) = (main.outer_position(), main.outer_size(), main.scale_factor()) else { return; };
    let center_x = main_pos.x as f64 + main_size.width as f64 / 2.;
    let center_y = main_pos.y as f64 + main_size.height as f64 / 2.;
    let monitor = main.monitor_from_point(center_x, center_y).ok().flatten();
    let work = monitor.as_ref().map(|m| m.work_area());
    let (work_left, work_right, work_top, work_bottom) = work.map_or(
        (i32::MIN / 2, i32::MAX / 2, i32::MIN / 2, i32::MAX / 2),
        |r| (r.position.x, r.position.x.saturating_add(r.size.width as i32), r.position.y, r.position.y.saturating_add(r.size.height as i32)),
    );
    let gap = (12. * scale).round() as i32;
    let top_offset = (44. * scale).round() as i32;
    for (label, popup) in app.webview_windows() {
        let Some(rest) = label.strip_prefix("studio-tool-popup-") else { continue; };
        let Some((tool, side)) = rest.split_once('-') else { continue; };
        if !matches!(tool, "tools" | "inspector") || !matches!(side, "left" | "right") { continue; }
        let width = if tool == "tools" { (128. * scale).round() as u32 } else { (360. * scale).round() as u32 };
        let height = ((main_size.height as i32 - top_offset - (28. * scale).round() as i32).max((240. * scale).round() as i32)).min((760. * scale).round() as i32) as u32;
        let main_left = main_pos.x;
        let main_right = main_left.saturating_add(main_size.width as i32);
        let left_x = main_left.saturating_sub(width as i32).saturating_sub(gap);
        let right_x = main_right.saturating_add(gap);
        let left_fits = left_x >= work_left;
        let right_fits = right_x.saturating_add(width as i32) <= work_right;
        let x = match side {
            "left" if left_fits => left_x,
            "right" if right_fits => right_x,
            _ if right_fits => right_x,
            _ if left_fits => left_x,
            "left" => work_left,
            _ => work_right.saturating_sub(width as i32),
        }.clamp(work_left, work_right.saturating_sub(width as i32));
        let y = main_pos.y.saturating_add(top_offset).clamp(work_top, work_bottom.saturating_sub(height as i32));
        if let Ok(size) = popup.outer_size() {
            if size.width != width || size.height != height {
                let _ = popup.set_size(PhysicalSize::new(width, height));
            }
        }
        let _ = popup.set_position(PhysicalPosition::new(x, y));
    }
}
fn log(path: &Path, s: &str) {
    if let Ok(mut f) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path.join("native.log"))
    {
        let _ = writeln!(f, "{}", s);
    }
}
fn monitors(app: &AppHandle) -> V {
    let primary = app.primary_monitor().ok().flatten();
    let mut list = app.available_monitors().unwrap_or_default();
    list.sort_by_key(|d| Some(d.position()) != primary.as_ref().map(|i| i.position()));
    V::Array(list.iter().enumerate().map(|(i,m)|{
 let b=m.position();let s=m.size();let a=m.work_area();
 json!({"id":i+1,"label":m.name(),"scaleFactor":m.scale_factor(),"size":{"width":s.width as f64/m.scale_factor(),"height":s.height as f64/m.scale_factor()},
 "bounds":{"x":b.x,"y":b.y,"width":s.width,"height":s.height},"workArea":{"x":a.position.x,"y":a.position.y,"width":a.size.width,"height":a.size.height}})
 }).collect())
}
fn text<'a>(m: &'a V, key: &str) -> &'a str {
    m[key].as_str().unwrap_or("")
}
fn number(m: &V, key: &str) -> i32 {
    m[key].as_i64().unwrap_or(0) as i32
}
fn dialog(title: &str, message: &str) {
    rfd::MessageDialog::new()
        .set_title(title)
        .set_description(message)
        .show();
}
fn handle(
    app: &AppHandle,
    pipe: &Pipe,
    m: V,
    profile: &Path,
    port: u16,
) -> Result<(), Box<dyn std::error::Error>> {
    let label = text(&m, "label");
    let op = text(&m, "op");
    let b = &m["bounds"];
    match op {
        "paint" => {
            if label == "main" {
                PAINTED.store(true,Ordering::Release);
                let requested = SHOW_PENDING.swap(false,Ordering::AcqRel);
                if m["show"] == true || requested {
                    handle(app,pipe,json!({"op":"window","label":"main","action":"show"}),profile,port)?;
                }
            }
        }
        "create" => {
            let url = url::Url::parse(text(&m, "url"))?;
            let origin = format!("http://127.0.0.1:{port}");
            if url.origin().ascii_serialization() != origin {
                return Err("Unexpected webview address".into());
            }
            let main = label == "main";
            if main && url.path() != "/"
                || !main && !matches!(url.path(), "/overlay" | "/observer-hud")
            {
                return Err("Unexpected route".into());
            }
            let allowed = url.path().to_string();
            let popup_app = app.clone();
            let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
                .title(if main {
                    "Fluent Studio"
                } else {
                    text(&m, "title")
                })
                .decorations(false)
                .visible(false)
                .focused(false)
                .resizable(main)
                .shadow(false)
                .data_directory(profile.join("WebView2"))
                .disable_drag_drop_handler()
                .initialization_script(text(&m, "boot"))
                .additional_browser_args(WEBVIEW_BROWSER_ARGS)
                .on_navigation(move |u| {
                    u.origin().ascii_serialization() == origin
                        && (u.path() == allowed
                            || matches!(u.path(), "/preview" | "/overlay" | "/observer-hud"))
                })
                .on_new_window(move |u, features| {
                    let tool_name = u.fragment().unwrap_or_default();
                    if !main || u.scheme() != "about" || u.path() != "blank"
                        || !matches!(tool_name, "studio-tools-tools-left" | "studio-tools-tools-right" | "studio-tools-inspector-left" | "studio-tools-inspector-right")
                    {
                        return NewWindowResponse::Deny;
                    }
                    let popup_label = format!("studio-tool-popup-{}", tool_name.trim_start_matches("studio-tools-"));
                    match WebviewWindowBuilder::new(&popup_app, &popup_label, WebviewUrl::External(u))
                        .window_features(features)
                        .decorations(false)
                        .shadow(false)
                        .transparent(true)
                        .background_color(tauri::window::Color(0, 0, 0, 0))
                        .visible(true)
                        .focused(false)
                        .resizable(true)
                        .build()
                    {
                        Ok(window) => NewWindowResponse::Create { window },
                        Err(_) => NewWindowResponse::Deny,
                    }
                });
            let builder = if main {
                builder
                    .inner_size(1480., 1000.)
                    .min_inner_size(1000., 730.)
                    .center()
                    .transparent(true)
                    .background_color(tauri::window::Color(0, 0, 0, 0))
            } else {
                builder
                    .transparent(true)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .focusable(false)
                    .background_color(tauri::window::Color(0, 0, 0, 0))
            };
            let w = builder.build()?;
            native::disable_webview_throttling(&w);
            if main { native::round_window(&w); }
            if !main {
                w.set_position(PhysicalPosition::new(number(b, "x"), number(b, "y")))?;
                w.set_size(PhysicalSize::new(
                    number(b, "width") as u32,
                    number(b, "height") as u32,
                ))?;
                w.set_ignore_cursor_events(true)?;
            } else {
                let wc = w.clone();
                let app_for_popups = app.clone();
                let output = pipe.clone();
                let data = profile.to_path_buf();
                w.on_window_event(move |ev|match ev{
 WindowEvent::CloseRequested{api,..}=>{api.prevent_close();let _=wc.eval("window.dispatchEvent(new Event('studio-hidden'))");let _=wc.hide();},
 WindowEvent::Focused(focused)=>{let _=wc.eval(if *focused{"window.dispatchEvent(new Event('studio-focused'))"}else{"window.dispatchEvent(new Event('studio-blurred'))"});},
 WindowEvent::Moved(_)|WindowEvent::Resized(_)|WindowEvent::ScaleFactorChanged{..}=>{
 if main { native::round_window(&wc); }
 follow_tool_popups(&app_for_popups,&wc);
 if let (Ok(s),Ok(pos))=(wc.outer_size(),wc.outer_position()){
 post(&output,json!({"type":"window","label":"main","visible":wc.is_visible().unwrap_or(false),"min":wc.is_minimized().unwrap_or(false),"max":wc.is_maximized().unwrap_or(false),"full":wc.is_fullscreen().unwrap_or(false),"bounds":{"width":s.width,"height":s.height,"x":pos.x,"y":pos.y}}));}
 },
 WindowEvent::Destroyed=>log(&data,"main closed"),_=>{}
 });
            }
            log(profile, &format!("webview created: {label}"));
        }
        "ready" => {
            if label == "main" {
                log(profile, "page ready");
                if env::args().any(|a| a == "--start-hidden") {
                    native::drop_logo()
                }
            }
        }
        "window" => {
            if label == "main" && !PAINTED.load(Ordering::Acquire)
                && matches!(text(&m,"action"),"show"|"restore"|"focus") {
                if text(&m,"action") != "restore" { SHOW_PENDING.store(true,Ordering::Release); }
                return Ok(());
            }
            if let Some(w) = app.get_webview_window(label) {
                match text(&m, "action") {
                    "show" | "inactive" => {
                        if label == "main"
                            && FIRST.swap(false, Ordering::AcqRel)
                            && !env::args().any(|a| a == "--start-hidden")
                        {
                            native::expand(w.clone());
                        } else {
                            w.show()?;
                        }
                        if label == "main" {
                            w.eval("window.dispatchEvent(new Event('studio-shown'))")?;
                            w.set_focus()?
                        }
                    }
                    "focus" => {
                        w.set_focus()?;
                    }
                    "drag" => w.start_dragging()?,
                    "restore" => w.unminimize()?,
                    "maximize" => w.maximize()?,
                    "unmaximize" => w.unmaximize()?,
                    "minimize" => w.minimize()?,
                    "hide" => {
                        if label == "main" {
                            w.eval("window.dispatchEvent(new Event('studio-hidden'))")?
                        }
                        w.hide()?
                    }
                    "fullscreen" => w.set_fullscreen(m["value"] == true)?,
                    "destroy" => w.destroy()?,
                    "reload" => w.reload()?,
                    "top" => w.set_always_on_top(m["value"] == true)?,
                    "passthrough" => w.set_ignore_cursor_events(m["value"] == true)?,
                    "bounds" => {
                        w.set_position(PhysicalPosition::new(number(b, "x"), number(b, "y")))?;
                        w.set_size(PhysicalSize::new(
                            number(b, "width") as u32,
                            number(b, "height") as u32,
                        ))?
                    }
                    _ => {}
                }
            }
        }
        "tray" => {
            if let Some(t) = app.tray_by_id("studio") {
                let mut menu = MenuBuilder::new(app);
                if let Some(items) = m["items"].as_array() {
                    for (i, item) in items.iter().enumerate() {
                        let title = text(item, "label");
                        menu = if title.is_empty() {
                            menu.separator()
                        } else {
                            menu.text(i.to_string(), title)
                        };
                    }
                }
                t.set_menu(Some(menu.build()?))?;
                t.set_tooltip(Some(text(&m, "tip")))?;
            }
        }
        "exit" => {
            let code = number(&m, "code");
            log(profile, &format!("exit requested ({code})"));
            app.exit(code);
        }
        "blocker" => native::blocker(m["value"] == true),
        "copy" => native::copy(text(&m, "text")),
        _ => {}
    }
    Ok(())
}

fn main() {
    if replay::adapter_mode() {
        return;
    }
    if maintenance::helper() {
        return;
    }
    let start = Instant::now();
    let hidden = env::args().any(|a| a == "--start-hidden");
    let headless = env::args().any(|a| a == "--headless");
    if !hidden && !headless {
        native::show_logo()
    }
    let logo = start.elapsed().as_millis();
    if let Err(e) = run(start, logo, hidden, headless) {
        native::drop_logo();
        if !headless {
            dialog("Fluent Studio", &e)
        }
        std::process::exit(1)
    }
}
fn run(start: Instant, logo: u128, hidden: bool, headless: bool) -> Result<(), String> {
    let profile = env::var_os("FLUENT_INSTANCE_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env::var_os("APPDATA").expect("APPDATA is required for Fluent Studio"))
                .join("Fluent Studio")
        });
    let port = env::var("FLUENT_PORT")
        .unwrap_or_else(|_| "3199".into())
        .parse::<u16>()
        .ok()
        .filter(|p| *p > 0)
        .ok_or("无效的本地端口")?;
    let resources = env::current_exe()
        .map_err(err)?
        .parent()
        .unwrap()
        .join("resources");
    fs::create_dir_all(&profile).map_err(err)?;
    let guard = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(profile.join("studio.lock"))
        .map_err(err)?;
    if guard.try_lock().is_err() {
        native::drop_logo();
        return desktop::forward(&profile);
    }
    native::disable_power_throttling_current();
    log(
        &profile,
        &format!("{}ms logo hidden={}", logo, hidden || headless),
    );
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(3)
        .enable_all()
        .build()
        .map_err(err)?;
    let listener = std::net::TcpListener::bind(("127.0.0.1", port))
        .map_err(|e| format!("端口 {port} 无法使用，检查是否已运行其他客户端。{e}"))?;
    listener.set_nonblocking(true).map_err(err)?;
    let (tx, rx) = mpsc::channel();
    let (commands, stream) = mpsc::channel();
    let hub = Hub::open(profile.clone(), resources, port, commands, hidden)?;
    save_json(
        &profile.join("instance.json"),
        &json!({"port":port,"nonce":hub.nonce}),
    )?;
    runtime.block_on(hub.clone().serve(listener))?;
    log(
        &profile,
        &format!("{}ms listening", start.elapsed().as_millis()),
    );
    if headless {
        thread::park();
        return Ok(());
    }
    if !hidden && cloud::background() && env::var_os("FLUENT_INSTANCE_DIR").is_none() {
        let _=migration::offer(hub.clone(),true);
    }
    let output = tx.clone();
    let on_exit = hub.clone();
    let app = tauri::Builder::default()
        .setup(move |app| {
            let a = app.handle().clone();
            let _ = DESKTOP_APP.set(a.clone());
            let menu_pipe = output.clone();
            let focus_pipe = output.clone();
            TrayIconBuilder::with_id("studio")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Fluent Studio")
                .show_menu_on_left_click(false)
                .on_menu_event(move |_, e| {
                    if let Ok(i) = e.id().as_ref().parse::<usize>() {
                        post(&menu_pipe, json!({"type":"menu","index":i}));
                    }
                })
                .on_tray_icon_event(move |_, e| {
                    if matches!(e, TrayIconEvent::DoubleClick { .. }) {
                        post(&focus_pipe, json!({"type":"focus"}))
                    }
                })
                .build(app)?;
            let keys = if env::var_os("FLUENT_DISABLE_HOTKEYS").is_some() {
                vec![]
            } else {
                native::shortcuts(output.clone())
            };
            let mut prev = monitors(&a);
            hub.start_desktop(prev.clone(), keys);
            let work = hub.clone();
            thread::spawn(move || {
                for m in rx {
                    work.event(m)
                }
            });
            let check = a.clone();
            let updates = output.clone();
            thread::spawn(move || {
                let mut deadline = Some(start + Duration::from_secs(15));
                loop {
                    thread::sleep(Duration::from_secs(4));
                    if deadline.is_some_and(|d| Instant::now() >= d) {
                        let _ = check.run_on_main_thread(native::drop_logo);
                        deadline = None;
                    }
                    let current = monitors(&check);
                    if prev != current && current.as_array().is_some_and(|v| !v.is_empty()) {
                        post(&updates, json!({"type":"displays","monitors":current}));
                        prev = current
                    }
                }
            });
            thread::spawn(move || {
                for m in stream {
                    let app = a.clone();
                    let p = output.clone();
                    let dir = profile.clone();
                    let _ = a.run_on_main_thread(move || {
                        if matches!(text(&m, "op"), "create" | "ready") {
                            log(
                                &dir,
                                &format!(
                                    "{}ms {} {}",
                                    start.elapsed().as_millis(),
                                    text(&m, "op"),
                                    text(&m, "label")
                                ),
                            );
                        }
                        if let Err(e) = handle(&app, &p, m, &dir, port) {
                            log(&dir, &e.to_string())
                        }
                    });
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .map_err(err)?;
    app.run(move |_, event| {
        if let RunEvent::Exit = event {
            on_exit.voice.shutdown(&on_exit);
            on_exit.maintenance.shutdown(&on_exit);
            on_exit.lan.stop();
            on_exit.replay.stop();
            native::blocker(false);
            native::drop_logo();
            log(&on_exit.profile, "shutdown complete");
        }
    });
    Ok(())
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}
