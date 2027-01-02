//! Shared native Windows support for explicit, user-confirmed Replay operations.
use super::*;
use std::os::windows::{
    ffi::OsStrExt,
    io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows_sys::Win32::{
    Foundation::*,
    System::{SystemInformation::GetSystemDirectoryW, Threading::*},
    UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW},
};
pub(super) type R<T> = Result<T, String>;
pub(super) fn wide(t: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    t.as_ref().encode_wide().chain([0]).collect()
}
pub(super) fn os_error() -> String {
    std::io::Error::last_os_error().to_string()
}
pub(super) fn system32() -> R<PathBuf> {
    let mut buf = [0u16; 1024];
    let len = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
    if !(1..buf.len()).contains(&len) {
        return Err(os_error());
    }
    Ok(PathBuf::from(String::from_utf16_lossy(&buf[..len])))
}
pub(super) fn process_path(pid: u32) -> R<PathBuf> {
    let handle = owned(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) })?;
    let mut buf = vec![0; 32768];
    let mut len = buf.len() as u32;
    if unsafe { QueryFullProcessImageNameW(handle.as_raw_handle(), 0, buf.as_mut_ptr(), &mut len) }
        == 0
    {
        return Err(os_error());
    }
    Ok(PathBuf::from(String::from_utf16_lossy(
        &buf[..len as usize],
    )))
}
pub(super) fn owned(h: HANDLE) -> R<OwnedHandle> {
    if h.is_null() || h == INVALID_HANDLE_VALUE {
        return Err(os_error());
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(h) })
}
pub(super) fn elevate(path: &Path, dir: &Path, args: &str, visible: bool) -> R<OwnedHandle> {
    if cfg!(test) || !cloud::background() || env::args().any(|s| s == "--headless") {
        return Err("测试或后台模式不执行管理员操作".into());
    }
    if !path.is_absolute() || !dir.is_absolute() || !path.is_file() {
        return Err("无法识别 Replay 组件路径".into());
    }
    let (exe, folder, args, verb) = (wide(path), wide(dir), wide(args), wide("runas"));
    let mut request = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: verb.as_ptr(),
        lpFile: exe.as_ptr(),
        lpDirectory: folder.as_ptr(),
        lpParameters: args.as_ptr(),
        nShow: i32::from(visible),
        ..Default::default()
    };
    if unsafe { ShellExecuteExW(&mut request) } == 0 {
        return Err(if unsafe { GetLastError() } == ERROR_CANCELLED {
            "已取消管理员授权。".into()
        } else {
            format!("无法启动管理员操作，{}", os_error())
        });
    }
    owned(request.hProcess)
}
pub(super) struct NamedLock(OwnedHandle);
impl NamedLock {
    pub fn take(name: &str, timeout: u32) -> R<Self> {
        let handle = owned(unsafe { CreateMutexW(std::ptr::null(), 0, wide(name).as_ptr()) })?;
        if !matches!(
            unsafe { WaitForSingleObject(handle.as_raw_handle(), timeout) },
            WAIT_OBJECT_0 | WAIT_ABANDONED
        ) {
            return Err("另一客户端正在执行此操作，请稍后重试。".into());
        }
        Ok(Self(handle))
    }
}
impl Drop for NamedLock {
    fn drop(&mut self) {
        unsafe {
            ReleaseMutex(self.0.as_raw_handle());
        }
    }
}
