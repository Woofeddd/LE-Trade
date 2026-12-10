// LE.trade price-check overlay host (PLAN-OVERLAY.md phase 3). Our own small native shell around the system web view:
// WebView2 on Windows, WebKitGTK on Linux. It shows http://127.0.0.1:<port>/overlay (served by the LE.trade server) as a
// transparent always-on-top layer over the game.
//
// - Ctrl+D over an item: copies it with Ctrl+Alt+C (mod names, tiers), restores the clipboard, shows the card at the
//   cursor. Ctrl+Alt+D: the same, pinned (stays open). The hotkeys are only held while the game window is in front
//   (Windows), so Ctrl+D keeps working in other programs.
// - Strict Wayland (no X server for global hotkeys) or --watch-clipboard: every item text that lands in the clipboard
//   (Ctrl+C in the game) opens the card.
// - Esc, a click outside the card, the mouse leaving it or the game taking focus back: hidden again.
// - --parent-pid: exits with the LocalExile Gateway that started it (the le-trade-bridge mod).
// Nothing here talks to the internet: the page and every request go to the local LE.trade server.
#![cfg_attr(windows, windows_subsystem = "windows")]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use global_hotkey::hotkey::{Code, HotKey, Modifiers};
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use tao::dpi::{PhysicalPosition, PhysicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::window::WindowBuilder;
use wry::WebViewBuilder;

const GAME_TITLE: &str = "Path of Exile";

#[derive(Debug)]
enum UserEvent {
    /// A hotkey: copy the item under the cursor (pinned: Ctrl+Alt+D).
    Hotkey { pinned: bool },
    /// Item text to show (copied by a hotkey or seen in the clipboard).
    ItemText { text: String, pinned: bool, at: Option<PhysicalPosition<f64>> },
    /// A message from the page (window.ipc.postMessage).
    Ipc(String),
    /// Esc while the card shows (held as a hotkey only then).
    Escape,
    /// Every 80 ms while a card is up: where the mouse is.
    Tick,
    /// The game window came to the front or left it (Windows).
    GameFront(bool),
    Quit,
}

struct Args { url: String, origin: String, parent: Option<u32>, watch_clipboard: bool, data_dir: Option<std::path::PathBuf> }

fn args() -> Args {
    let mut port = std::env::var("LE_TRADE_PORT").ok().and_then(|p| p.parse::<u16>().ok()).unwrap_or(3000);
    let (mut parent, mut watch, mut data_dir) = (None, false, None);
    let mut it = std::env::args().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "--port" => port = it.next().and_then(|p| p.parse().ok()).unwrap_or(port),
            "--parent-pid" => parent = it.next().and_then(|p| p.parse().ok()),
            "--watch-clipboard" => watch = true,
            "--data-dir" => data_dir = it.next().map(std::path::PathBuf::from),
            _ => eprintln!("le-trade-overlay: unknown argument {a}"),
        }
    }
    let origin = format!("http://127.0.0.1:{port}");
    Args { url: format!("{origin}/overlay?host=1"), origin, parent, watch_clipboard: watch, data_dir }
}

fn is_item_text(t: &str) -> bool {
    let t = t.trim_start();
    (t.starts_with("Item Class: ") || t.starts_with("Rarity: ")) && t.contains("--------")
}

// ---------- copying the item under the cursor ----------
#[cfg(windows)]
const KEY_C: enigo::Key = enigo::Key::C;
#[cfg(not(windows))]
const KEY_C: enigo::Key = enigo::Key::Unicode('c');

/// Ctrl+Alt+C to the game (the player still holds Ctrl from Ctrl+D), then the clipboard's new item text; the clipboard
/// gets its old text back.
fn copy_item_text() -> Option<String> {
    use enigo::{Direction, Enigo, Key, Keyboard, Settings};
    let mut cb = arboard::Clipboard::new().ok()?;
    let before = cb.get_text().ok();
    let _ = cb.clear();
    {
        let mut e = Enigo::new(&Settings::default()).ok()?;
        let _ = e.key(Key::Control, Direction::Press);
        let _ = e.key(Key::Alt, Direction::Press);
        let _ = e.key(KEY_C, Direction::Click);
        let _ = e.key(Key::Alt, Direction::Release);
        let _ = e.key(Key::Control, Direction::Release);
    }
    // Proton/Wine hands the clipboard over a little later than a native client: wait up to 800 ms.
    let deadline = Instant::now() + Duration::from_millis(800);
    let mut text = None;
    while Instant::now() < deadline {
        thread::sleep(Duration::from_millis(25));
        if let Ok(t) = cb.get_text() {
            if is_item_text(&t) { text = Some(t); break; }
        }
    }
    if let Some(b) = before { let _ = cb.set_text(b); }
    text
}

/// Clipboard watch (strict Wayland, or --watch-clipboard): new item text in the clipboard opens the card.
fn watch_clipboard(proxy: EventLoopProxy<UserEvent>, busy: Arc<AtomicBool>) {
    thread::spawn(move || {
        let Ok(mut cb) = arboard::Clipboard::new() else { eprintln!("le-trade-overlay: no clipboard access"); return };
        let mut last = cb.get_text().unwrap_or_default();
        loop {
            thread::sleep(Duration::from_millis(300));
            if busy.load(Ordering::Relaxed) { last = cb.get_text().unwrap_or(last); continue }
            let Ok(t) = cb.get_text() else { continue };
            if t != last {
                last = t.clone();
                if is_item_text(&t) && proxy.send_event(UserEvent::ItemText { text: t, pinned: false, at: None }).is_err() { return }
            }
        }
    });
}

// ---------- the game window (Windows) ----------
#[cfg(windows)]
mod game {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowTextW, SetForegroundWindow};
    /// The window in front, if it is the game's.
    pub fn front() -> Option<isize> {
        unsafe {
            let h = GetForegroundWindow();
            if h.is_null() { return None }
            let mut buf = [0u16; 64];
            let n = GetWindowTextW(h, buf.as_mut_ptr(), buf.len() as i32);
            (n > 0 && String::from_utf16_lossy(&buf[..n as usize]) == super::GAME_TITLE).then_some(h as isize)
        }
    }
    pub fn foreground() -> isize { unsafe { GetForegroundWindow() as isize } }
    pub fn focus(h: isize) { unsafe { SetForegroundWindow(h as _); } }

    /// Shows the overlay on top without activating it: the game keeps the keyboard focus (and WebView2 cannot pull focus
    /// away from the overlay's own window, which read as "focus lost" and hid the card again at once).
    pub fn show_no_activate(h: isize) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_SHOWNOACTIVATE};
        unsafe {
            ShowWindow(h as _, SW_SHOWNOACTIVATE);
            SetWindowPos(h as _, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
    }

    /// Hides the overlay. Not through tao: it was shown past tao (show_no_activate), so tao takes it for hidden already and
    /// would skip the call, leaving an invisible window that swallows every click on that part of the screen.
    pub fn hide(h: isize) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
        unsafe { ShowWindow(h as _, SW_HIDE); }
    }

    /// No fade-in / fade-out animation when the card shows or hides.
    pub fn no_transitions(h: isize) {
        use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED};
        let on: i32 = 1;
        unsafe { DwmSetWindowAttribute(h as _, DWMWA_TRANSITIONS_FORCEDISABLED as u32, &on as *const i32 as *const _, 4); }
    }
}

/// Watches which window is in front: hotkeys only while it is the game (or the overlay).
#[cfg(windows)]
fn watch_front(proxy: EventLoopProxy<UserEvent>, overlay: Arc<std::sync::atomic::AtomicIsize>) {
    thread::spawn(move || {
        let mut was = None;
        loop {
            let fg = game::foreground();
            let now = game::front().is_some() || (fg != 0 && fg == overlay.load(Ordering::Relaxed));
            if was != Some(now) {
                was = Some(now);
                if proxy.send_event(UserEvent::GameFront(now)).is_err() { return }
            }
            thread::sleep(Duration::from_millis(250));
        }
    });
}

// ---------- the parent process ----------
fn watch_parent(pid: u32, proxy: EventLoopProxy<UserEvent>) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(2));
        if !alive(pid) { let _ = proxy.send_event(UserEvent::Quit); return }
    });
}
#[cfg(windows)]
fn alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() { return false }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(h, &mut code) != 0;
        CloseHandle(h);
        ok && code == STILL_ACTIVE as u32
    }
}
#[cfg(not(windows))]
fn alive(pid: u32) -> bool { std::path::Path::new(&format!("/proc/{pid}")).exists() }

fn open_url(url: &str) {
    #[cfg(windows)]
    let r = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
    #[cfg(not(windows))]
    let r = std::process::Command::new("xdg-open").arg(url).spawn();
    if let Err(e) = r { eprintln!("le-trade-overlay: opening {url}: {e}") }
}

/// A message for the page; queued by the page script if it is still loading.
fn deliver(webview: &wry::WebView, msg: &serde_json::Value) {
    let js = format!("(function(m){{if(window.leOverlay)window.leOverlay.receive(m);else(window.__leOverlayQueue=window.__leOverlayQueue||[]).push(m)}})({msg})");
    if let Err(e) = webview.evaluate_script(&js) { eprintln!("le-trade-overlay: {e}") }
}

fn main() {
    let args = args();

    // Linux: under XWayland (Proton runs the game there) the X11 backend gives always-on-top, positioning and global
    // hotkeys; on a Wayland session without X the clipboard watch takes over.
    #[cfg(target_os = "linux")]
    let x11 = std::env::var_os("DISPLAY").is_some();
    #[cfg(target_os = "linux")]
    if x11 { unsafe { std::env::set_var("GDK_BACKEND", "x11") } }
    #[cfg(target_os = "linux")]
    let hotkeys_possible = x11;
    #[cfg(not(target_os = "linux"))]
    let hotkeys_possible = true;

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let mut wb = WindowBuilder::new()
        .with_title("LE.trade Price Check")
        .with_decorations(false)
        .with_transparent(true)
        .with_always_on_top(true)
        .with_visible(false)
        .with_focused(false)
        .with_resizable(false);
    #[cfg(windows)]
    { use tao::platform::windows::WindowBuilderExtWindows; wb = wb.with_skip_taskbar(true).with_undecorated_shadow(false); }
    #[cfg(target_os = "linux")]
    { use tao::platform::unix::WindowBuilderExtUnix; wb = wb.with_skip_taskbar(true).with_transparent_draw(false); }
    let window = wb.build(&event_loop).expect("overlay window");
    #[cfg(windows)]
    { use tao::platform::windows::WindowExtWindows; game::no_transitions(window.hwnd() as isize); }

    // The web view's own data (cache, cookies) goes into the working folder the mod gives it (data/mods/le-trade-bridge),
    // never beside the binary: WebView2 would otherwise write "<exe>.WebView2" into the mod's folder, and LocalExile
    // reloads a mod whose folder changes (a reload loop). --data-dir overrides.
    let data_dir = args.data_dir.clone().unwrap_or_else(|| std::env::current_dir().unwrap_or_default().join("overlay-webview"));
    let mut context = wry::WebContext::new(Some(data_dir));
    let ipc_proxy = proxy.clone();
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_url(&args.url)
        .with_transparent(true)
        .with_ipc_handler(move |req| { let _ = ipc_proxy.send_event(UserEvent::Ipc(req.body().clone())); });
    #[cfg(not(target_os = "linux"))]
    let webview = builder.build(&window).expect("web view (Microsoft Edge WebView2 runtime)");
    #[cfg(target_os = "linux")]
    let webview = { use tao::platform::unix::WindowExtUnix; use wry::WebViewBuilderExtUnix; builder.build_gtk(window.gtk_window()).expect("web view (WebKitGTK)") };

    // Hotkeys: Ctrl+D, Ctrl+Alt+D (pinned).
    let manager = if hotkeys_possible { GlobalHotKeyManager::new().map_err(|e| eprintln!("le-trade-overlay: hotkeys unavailable: {e}")).ok() } else { None };
    let check = HotKey::new(Some(Modifiers::CONTROL), Code::KeyD);
    let pin = HotKey::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyD);
    let esc = HotKey::new(None, Code::Escape);
    let hk_proxy = proxy.clone();
    let (check_id, pin_id, esc_id) = (check.id(), pin.id(), esc.id());
    GlobalHotKeyEvent::set_event_handler(Some(move |e: GlobalHotKeyEvent| {
        if e.state != HotKeyState::Pressed { return }
        if e.id == check_id || e.id == pin_id { let _ = hk_proxy.send_event(UserEvent::Hotkey { pinned: e.id == pin_id }); }
        else if e.id == esc_id { let _ = hk_proxy.send_event(UserEvent::Escape); }
    }));
    // Esc closes the card while it shows: held only then, so the game gets Esc otherwise.
    let hold_esc = move |m: &Option<GlobalHotKeyManager>, on: bool| {
        if let Some(m) = m { let _ = if on { m.register(esc) } else { m.unregister(esc) }; }
    };
    let mut registered = false;
    let register = move |m: &GlobalHotKeyManager, on: bool| {
        let r = if on { m.register_all(&[check, pin]) } else { m.unregister_all(&[check, pin]) };
        if let Err(e) = r { eprintln!("le-trade-overlay: hotkeys: {e}") }
    };
    // Linux: no foreground check, the hotkeys stay registered.
    #[cfg(not(windows))]
    if let Some(m) = &manager { register(m, true); registered = true; }

    let busy = Arc::new(AtomicBool::new(false));
    if args.watch_clipboard || manager.is_none() {
        eprintln!("le-trade-overlay: clipboard watch on (copy an item in the game with Ctrl+C)");
        watch_clipboard(proxy.clone(), busy.clone());
    }
    #[cfg(windows)]
    let overlay_hwnd = {
        use tao::platform::windows::WindowExtWindows;
        let a = Arc::new(std::sync::atomic::AtomicIsize::new(window.hwnd() as isize));
        watch_front(proxy.clone(), a.clone());
        a
    };
    if let Some(pid) = args.parent { watch_parent(pid, proxy.clone()) }

    #[cfg(windows)]
    let mut last_game: Option<isize> = None;
    let mut visible = false;
    let mut pinned = false;
    // The card on screen: the window is only as big as the card (the page reports its size), next to where Ctrl+D was
    // pressed, so the rest of the game stays clickable.
    let mut card: Option<Card> = None;
    // A thread of its own ticks while a card is up (the event loop's own timer did not wake it reliably).
    let ticking = Arc::new(AtomicBool::new(false));
    {
        let (t, p) = (ticking.clone(), proxy.clone());
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(80));
            if t.load(Ordering::Relaxed) && p.send_event(UserEvent::Tick).is_err() { return }
        });
    }
    let origin = args.origin.clone();
    let debug = std::env::var_os("LE_OVERLAY_DEBUG").is_some();
    eprintln!("le-trade-overlay: {} (hotkeys {})", args.url, if manager.is_some() { "Ctrl+D / Ctrl+Alt+D" } else { "off" });

    event_loop.run(move |event, _target, control_flow| {
        *control_flow = ControlFlow::Wait;
        let hide = |window: &tao::window::Window| {
            #[cfg(windows)]
            { use tao::platform::windows::WindowExtWindows; game::hide(window.hwnd() as isize); }
            #[cfg(not(windows))]
            window.set_visible(false);
            hold_esc(&manager, false);
        };
        match event {
            Event::UserEvent(UserEvent::GameFront(front)) => {
                #[cfg(windows)]
                {
                    if front { if let Some(h) = game::front() { last_game = Some(h) } }
                    if let Some(m) = &manager { if front != registered { register(m, front); registered = front } }
                    // Alt+Tab away from the game: the card goes too, unless pinned.
                    if !front && visible && !pinned { hide(&window); visible = false; card = None; deliver(&webview, &serde_json::json!({ "type": "hidden" })) }
                    let _ = &overlay_hwnd;
                }
                #[cfg(not(windows))]
                { let _ = (front, registered); }
            }
            Event::UserEvent(UserEvent::Hotkey { pinned: pin }) => {
                let at = window.cursor_position().ok();
                let p = proxy.clone();
                let busy = busy.clone();
                busy.store(true, Ordering::Relaxed);
                thread::spawn(move || {
                    let text = copy_item_text();
                    busy.store(false, Ordering::Relaxed);
                    match text {
                        Some(text) => { let _ = p.send_event(UserEvent::ItemText { text, pinned: pin, at }); }
                        None => eprintln!("le-trade-overlay: no item text (is the cursor over an item?)"),
                    }
                });
            }
            Event::UserEvent(UserEvent::ItemText { text, pinned: pin, at }) => {
                let at = at.or_else(|| window.cursor_position().ok()).unwrap_or(PhysicalPosition::new(40.0, 40.0));
                let monitor = window.monitor_from_point(at.x, at.y).or_else(|| window.current_monitor()).or_else(|| window.primary_monitor());
                let (mon_pos, mon_size, scale) = monitor.map(|m| (m.position(), m.size(), m.scale_factor())).unwrap_or((PhysicalPosition::new(0, 0), PhysicalSize::new(1920, 1080), 1.0));
                pinned = pin;
                // Shown once the page has drawn the card and told its size (or after 1 s with what there is).
                card = Some(Card { origin: at, mon_pos, mon_size, scale, entered: false, shown: false, since: Instant::now() });
                if visible { hide(&window); visible = false }
                let max_h = mon_size.height as f64 / scale - 16.0;
                deliver(&webview, &serde_json::json!({ "type": "item-text", "rawText": text, "pinned": pin, "maxHeight": max_h }));
            }
            Event::UserEvent(UserEvent::Escape) => {
                if visible || card.is_some() {
                    hide(&window); visible = false; pinned = false; card = None;
                    deliver(&webview, &serde_json::json!({ "type": "hidden" }));
                }
            }
            Event::UserEvent(UserEvent::Ipc(body)) => {
                let Ok(msg) = serde_json::from_str::<serde_json::Value>(&body) else { return };
                match msg.get("type").and_then(|t| t.as_str()) {
                    Some("size") => if let Some(c) = card.as_mut() {
                        let w = msg.get("w").and_then(|v| v.as_f64()).unwrap_or(440.0);
                        let h = msg.get("h").and_then(|v| v.as_f64()).unwrap_or(200.0);
                        // No card drawn any more: the window goes, it must never hold a piece of the screen empty.
                        if w < 1.0 || h < 1.0 {
                            if c.shown { hide(&window); visible = false; card = None }
                            return;
                        }
                        place(&window, &webview, c, w, h);
                        if !c.shown { c.shown = true; show(&window); hold_esc(&manager, true); visible = true }
                    },
                    Some("close") => {
                        hide(&window); visible = false; pinned = false; card = None;
                        #[cfg(windows)]
                        if let Some(h) = last_game { game::focus(h) }
                    }
                    Some("set-interactive") => pinned = msg.get("value").and_then(|v| v.as_bool()).unwrap_or(false),
                    // Only pages of the local LE.trade server.
                    Some("open-url") => if let Some(u) = msg.get("url").and_then(|u| u.as_str()) {
                        let local = u.starts_with(&format!("{origin}/")) || u.starts_with(&origin.replace("127.0.0.1", "localhost"));
                        if local { open_url(u) } else { eprintln!("le-trade-overlay: refused to open {u}") }
                    },
                    _ => {}
                }
            }
            // Linux: the card goes when the overlay loses focus. Windows: never by this event (the overlay is shown without
            // focus, and WebView2 moving focus into its own child window reads as "lost"); the foreground watch does it.
            #[cfg(not(windows))]
            Event::WindowEvent { event: WindowEvent::Focused(false), .. } if visible && !pinned => {
                hide(&window); visible = false; card = None;
            }
            Event::UserEvent(UserEvent::Quit) | Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(UserEvent::Tick) => {
                let Some(c) = card.as_mut() else { if debug { eprintln!("tick: no card") } return };
                // The page never told its size: show what there is.
                if !c.shown {
                    if c.since.elapsed() > Duration::from_secs(1) { place(&window, &webview, c, 440.0, 240.0); c.shown = true; show(&window); hold_esc(&manager, true); visible = true }
                    return;
                }
                if pinned { if debug { eprintln!("tick: pinned") } return }
                // The mouse: into the card and out again, or well away from where Ctrl+D was pressed without going in.
                let Ok(p) = window.cursor_position() else { if debug { eprintln!("tick: no cursor position") } return };
                let (wp, ws) = (window.outer_position().unwrap_or(PhysicalPosition::new(0, 0)), window.outer_size());
                if debug { eprintln!("tick: cursor {:?} window {:?} {:?} origin {:?} entered {}", p, wp, ws, c.origin, c.entered) }
                let m = 12.0 * c.scale;
                let inside = p.x >= wp.x as f64 - m && p.x < (wp.x + ws.width as i32) as f64 + m && p.y >= wp.y as f64 - m && p.y < (wp.y + ws.height as i32) as f64 + m;
                if inside { c.entered = true; return }
                let away = ((p.x - c.origin.x).powi(2) + (p.y - c.origin.y).powi(2)).sqrt() > 140.0 * c.scale;
                if c.entered || away {
                    hide(&window); visible = false; card = None;
                    deliver(&webview, &serde_json::json!({ "type": "hidden" }));
                }
            }
            _ => {}
        }
        ticking.store(card.is_some(), Ordering::Relaxed);
    });
}

struct Card {
    /// Where Ctrl+D was pressed (screen pixels), the monitor there and its scale.
    origin: PhysicalPosition<f64>, mon_pos: PhysicalPosition<i32>, mon_size: PhysicalSize<u32>, scale: f64,
    /// The mouse went into the card (leaving it then closes it).
    entered: bool,
    shown: bool,
    since: Instant,
}

/// The window as big as the card (CSS pixels from the page), right of the cursor (left of it at the screen edge), inside
/// the monitor.
fn place(window: &tao::window::Window, webview: &wry::WebView, c: &Card, w_css: f64, h_css: f64) {
    let (w, h) = ((w_css * c.scale).ceil() as i32 + 2, (h_css * c.scale).ceil() as i32 + 2);
    let (mx, my, mw, mh) = (c.mon_pos.x, c.mon_pos.y, c.mon_size.width as i32, c.mon_size.height as i32);
    let (w, h) = (w.min(mw), h.min(mh));
    let (ox, oy, off) = (c.origin.x as i32, c.origin.y as i32, (16.0 * c.scale) as i32);
    let mut x = ox + off;
    if x + w > mx + mw { x = ox - off - w }
    let x = x.clamp(mx, (mx + mw - w).max(mx));
    let y = (oy - (40.0 * c.scale) as i32).clamp(my, (my + mh - h).max(my));
    window.set_outer_position(PhysicalPosition::new(x, y));
    window.set_inner_size(PhysicalSize::new(w as u32, h as u32));
    let _ = webview.set_bounds(wry::Rect { position: wry::dpi::PhysicalPosition::new(0, 0).into(), size: wry::dpi::PhysicalSize::new(w as u32, h as u32).into() });
}

/// Shows the card: on Windows without taking the focus from the game.
fn show(window: &tao::window::Window) {
    #[cfg(windows)]
    { use tao::platform::windows::WindowExtWindows; game::show_no_activate(window.hwnd() as isize); }
    #[cfg(not(windows))]
    { window.set_visible(true); window.set_focus(); }
}
