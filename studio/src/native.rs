use serde_json::json;
use std::{
    ptr::{null, null_mut},
    sync::{atomic::{AtomicBool, AtomicIsize, Ordering}, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    Security::Cryptography::*,
    System::{DataExchange::*, Diagnostics::ToolHelp::*, Memory::*, Power::*, Threading::*},
    UI::{Input::KeyboardAndMouse::*, Shell::*, WindowsAndMessaging::*},
};
unsafe extern "C" {
    fn drawLogo() -> HWND;
}
static LOGO: AtomicIsize = AtomicIsize::new(0);
static STARTUP_FINISHED: AtomicBool = AtomicBool::new(false);
static STARTUP_ANCHOR: Mutex<Option<[f64; 3]>> = Mutex::new(None);
pub fn startup_state() -> serde_json::Value {
    let expanded = STARTUP_FINISHED.load(Ordering::Acquire);
    let anchor = *crate::lock(&STARTUP_ANCHOR);
    json!({"expanded":expanded,"anchor":anchor.map(|a|json!({"x":a[0],"y":a[1],"size":a[2]}))})
}
pub fn show_logo() {
    unsafe {
        LOGO.store(drawLogo() as isize, Ordering::Release);
    }
}
pub fn drop_logo() {
    let h = LOGO.swap(0, Ordering::AcqRel);
    if h != 0 {
        unsafe {
            DestroyWindow(h as HWND);
        }
    }
}
pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}
pub fn open(s: &str) -> bool {
    unsafe {
        ShellExecuteW(
            null_mut(),
            wide("open").as_ptr(),
            wide(s).as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        ) as isize
            > 32
    }
}
pub fn copy(text: &str) {
    unsafe {
        let buf = wide(text);
        let n = buf.len() * 2;
        let mem = GlobalAlloc(GMEM_MOVEABLE, n);
        if mem.is_null() {
            return;
        }
        let ptr = GlobalLock(mem);
        if ptr.is_null() {
            GlobalFree(mem);
            return;
        }
        std::ptr::copy_nonoverlapping(buf.as_ptr(), ptr as *mut u16, buf.len());
        GlobalUnlock(mem);
        if OpenClipboard(null_mut()) == 0 {
            GlobalFree(mem);
            return;
        }
        EmptyClipboard();
        if SetClipboardData(13, mem).is_null() {
            GlobalFree(mem);
        }
        CloseClipboard();
    }
}
pub fn protect(mode: &str, input: &[u8]) -> Result<Vec<u8>, String> {
    let mut bytes = input.to_vec();
    unsafe {
        let data = CRYPT_INTEGER_BLOB {
            cbData: bytes.len() as u32,
            pbData: bytes.as_mut_ptr(),
        };
        let mut out: CRYPT_INTEGER_BLOB = std::mem::zeroed();
        let ok = match mode {
            "protect" => CryptProtectData(
                &data,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            ),
            "unprotect" => CryptUnprotectData(
                &data,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            ),
            _ => return Err("Windows 本机保护失败".into()),
        };
        if ok == 0 {
            return Err("Windows 本机保护失败".into());
        }
        let result = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData as _);
        Ok(result)
    }
}
pub fn blocker(on: bool) {
    unsafe {
        SetThreadExecutionState(if on {
            ES_CONTINUOUS | ES_DISPLAY_REQUIRED
        } else {
            ES_CONTINUOUS
        });
    }
}
fn descendant_pids(root: u32, edges: &[(u32, u32)]) -> Vec<u32> {
    if root == 0 {
        return Vec::new();
    }
    let mut found = vec![root];
    let mut seen = std::collections::HashSet::from([root]);
    let mut idx = 0;
    while idx < found.len() {
        let parent = found[idx];
        idx += 1;
        for &(pid, ppid) in edges {
            if pid != 0 && ppid == parent && seen.insert(pid) {
                found.push(pid);
            }
        }
    }
    found
}
fn disable_power_throttling_handle(handle: HANDLE) {
    let state = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED
            | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
        StateMask: 0,
    };
    unsafe {
        SetProcessInformation(
            handle,
            ProcessPowerThrottling,
            (&state as *const PROCESS_POWER_THROTTLING_STATE).cast(),
            std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
        );
    }
}
pub fn disable_power_throttling_current() {
    disable_power_throttling_handle(unsafe { GetCurrentProcess() });
}
pub fn disable_power_throttling_tree(root_pid: u32) {
    if root_pid == 0 {
        return;
    }
    let edges = unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return;
        }
        let mut out = Vec::new();
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snap, &mut entry);
        while ok != 0 {
            out.push((entry.th32ProcessID, entry.th32ParentProcessID));
            ok = Process32NextW(snap, &mut entry);
        }
        CloseHandle(snap);
        out
    };
    for pid in descendant_pids(root_pid, &edges) {
        unsafe {
            let handle = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
            if !handle.is_null() {
                disable_power_throttling_handle(handle);
                CloseHandle(handle);
            }
        }
    }
}
pub fn disable_webview_throttling(win: &tauri::WebviewWindow) {
    let _ = win.with_webview(|platform| {
        let Ok(webview) = (unsafe { platform.controller().CoreWebView2() }) else {
            return;
        };
        let mut pid = 0u32;
        if unsafe { webview.BrowserProcessId(&mut pid) }.is_ok() && pid != 0 {
            disable_power_throttling_tree(pid);
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(1500));
                disable_power_throttling_tree(pid);
            });
        }
    });
}
pub fn shortcuts(pipe: crate::Pipe) -> Vec<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || unsafe {
        let mut registered = Vec::new();
        for key in [b'H', b'O'] {
            if RegisterHotKey(
                null_mut(),
                key as i32,
                MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT,
                key as u32,
            ) != 0
            {
                registered.push((key as char).to_string())
            }
        }
        let _ = tx.send(registered);
        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, null_mut(), WM_HOTKEY, WM_HOTKEY) > 0 {
            crate::post(
                &pipe,
                json!({"type":"shortcut","key":(msg.wParam as u8 as char).to_string()}),
            );
        }
    });
    rx.recv_timeout(Duration::from_secs(1)).unwrap_or_default()
}
pub fn expand(win: tauri::WebviewWindow) {
    let Ok(hwnd) = win.hwnd() else { return };
    let id = hwnd.0 as isize;
    let ratio = win.scale_factor().unwrap_or(1.);
    let mut r: RECT = unsafe { std::mem::zeroed() };
    unsafe {
        GetWindowRect(id as HWND, &mut r);
    }
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    let mut client: RECT = unsafe { std::mem::zeroed() };
    let mut origin = POINT { x:0,y:0 };
    unsafe {
        GetClientRect(id as HWND, &mut client);
        ClientToScreen(id as HWND, &mut origin);
    }
    let size = (104. * ratio).round() as i32;
    let cx = origin.x + client.right / 2;
    let cy = origin.y + client.bottom / 2;
    let mut logo = RECT {left:cx-size/2,top:cy-size/2,right:cx-size/2+size,bottom:cy-size/2+size};
    let initial = LOGO.load(Ordering::Acquire);
    if initial != 0 { unsafe { GetWindowRect(initial as HWND, &mut logo); } }
    let anchor = [
        (logo.left as f64 + logo.right as f64)/2. - origin.x as f64,
        (logo.top as f64 + logo.bottom as f64)/2. - origin.y as f64,
        (logo.right-logo.left) as f64,
    ];
    *crate::lock(&STARTUP_ANCHOR) = Some(anchor);
    emit_startup(&win);
    let start = [logo.left-r.left,logo.top-r.top,logo.right-r.left,logo.bottom-r.top];
    let crop = move |k: f64| crop_window(id,w,h,start,k,ratio);
    crop(1.);
    let _ = win.show();
    let pending = Arc::new(AtomicBool::new(false));
    thread::spawn(move || {
        let clock = Instant::now();
        loop {
            let t = (clock.elapsed().as_secs_f64() / 0.42).min(1.);
            if t >= 1. { break; }
            let smooth = t * t * (3. - 2. * t);
            // Coalesce frames when the UI thread is busy. All window mutations
            // stay on their owning thread, including the final region reset.
            if !pending.swap(true,Ordering::AcqRel) {
                let queued = pending.clone();
                if win.run_on_main_thread(move || {
                    crop((1. - smooth).powi(2));
                    queued.store(false,Ordering::Release);
                }).is_err() { break; }
            }
            thread::sleep(Duration::from_millis(16));
        }
        let finished = win.clone();
        let _ = win.run_on_main_thread(move || {
            unsafe { if IsWindow(id as HWND) != 0 { SetWindowRgn(id as HWND,null_mut(),1); } }
            round_window(&finished);
            STARTUP_FINISHED.store(true,Ordering::Release);
            emit_startup(&finished);
            let _ = finished.eval("window.dispatchEvent(new Event('studio-expanded'))");
            drop_logo();
        });
    });
}

fn emit_startup(win: &tauri::WebviewWindow) {
    let _ = win.eval(format!("window.dispatchEvent(new CustomEvent('studio-startup-state',{{detail:{}}}))",startup_state()));
}
fn clip_rect(w:i32,h:i32,start:[i32;4],k:f64)->[i32;4] {
    let k=k.clamp(0.,1.);
    let calc=|v:i32|(v as f64*k).round() as i32;
    [calc(start[0]),calc(start[1]),w-calc(w-start[2]),h-calc(h-start[3])]
}
fn crop_window(id:isize,w:i32,h:i32,start:[i32;4],k:f64,ratio:f64) {
    unsafe {
        if IsWindow(id as HWND)==0 {return;}
        let rect=clip_rect(w,h,start,k);
        let radius=(48.*ratio*k).round() as i32;
        let area=CreateRoundRectRgn(rect[0],rect[1],rect[2]+1,rect[3]+1,radius,radius);
        if SetWindowRgn(id as HWND,area,1)==0 {DeleteObject(area);}
    }
}
pub fn round_window(win: &tauri::WebviewWindow) {
    let Ok(hwnd) = win.hwnd() else { return; };
    let maximized = win.is_maximized().unwrap_or(false) || win.is_fullscreen().unwrap_or(false);
    let _ = win.eval(format!("document.documentElement.dataset.nativeMaximized = '{}';", maximized));
    if maximized {
        unsafe { SetWindowRgn(hwnd.0 as HWND, null_mut(), 1); }
        return;
    }
    let Ok(size) = win.outer_size() else { return; };
    let ratio = win.scale_factor().unwrap_or(1.);
    let radius = (10. * ratio).round() as i32;
    let area = unsafe {
        CreateRoundRectRgn(0, 0, size.width as i32 + 1, size.height as i32 + 1, radius, radius)
    };
    if area.is_null() { return; }
    unsafe {
        if SetWindowRgn(hwnd.0 as HWND, area, 1) == 0 { DeleteObject(area); }
    }
}
#[cfg(test)]
mod startup_tests {
    use super::*;
    #[test]
    fn crop_preserves_logo_anchor_and_finishes_at_full_client() {
        for ratio in [1.,1.25,1.5,2.] {
            let w=(1480.*ratio) as i32;
            let h=(1000.*ratio) as i32;
            let size=(104.*ratio) as i32;
            let x=(w-size)/2;
            let y=(h-size)/2;
            let rect=[x,y,x+size,y+size];
            assert_eq!(clip_rect(w,h,rect,1.),rect);
            assert_eq!(clip_rect(w,h,rect,0.),[0,0,w,h]);
            let mut previous=rect;
            for n in 0..=42 {
                let next=clip_rect(w,h,rect,1.-n as f64/42.);
                assert!(next[0]<=previous[0]&&next[1]<=previous[1]);
                assert!(next[2]>=previous[2]&&next[3]>=previous[3]);
                previous=next;
            }
        }
    }
    #[test]
    fn descendant_pids_handles_trees_cycles_and_zero() {
        assert!(descendant_pids(0, &[(1, 0), (2, 1)]).is_empty());
        assert_eq!(descendant_pids(99, &[(1, 0), (2, 1)]), vec![99]);
        let edges = vec![
            (10, 1),
            (20, 10),
            (30, 10),
            (40, 20),
            (10, 40), // cycle back to root
            (20, 30), // duplicate path
            (0, 10),  // zero PID ignored
            (50, 99), // unrelated subtree
        ];
        assert_eq!(descendant_pids(10, &edges), vec![10, 20, 30, 40]);
    }
}
