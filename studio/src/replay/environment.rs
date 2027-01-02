use super::admin::*;
use super::*;
use std::io::{Seek, SeekFrom};
use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
use windows_sys::Win32::{
    Foundation::*,
    Storage::FileSystem::*,
    System::{Diagnostics::ToolHelp::*, Registry::*, Threading::*},
};

struct Package {
    name: &'static str,
    file: &'static str,
    src: &'static str,
    size: u64,
    sha: &'static str,
}
const NDI: Package = Package {
    name: "NDI Runtime",
    file: "NDI-6-Runtime-6.4.0.2.exe",
    src: "https://downloads.ndi.tv/SDK/NDI_SDK/NDI%206%20Runtime.exe",
    size: 11277792,
    sha: "5972cca54649039318ff5f167fd9940270cafc09678b01e0c35695382270a144",
};
const DISTRO:Package=Package{name:"DistroAV",file:"distroav-6.2.2-windows-x64-Installer.exe",src:"https://github.com/DistroAV/DistroAV/releases/download/6.2.2/distroav-6.2.2-windows-x64-Installer.exe",size:3329790,sha:"86087f8ac1f51886794e2a903e64e36341aca0a463a5278b88b2c760a06a6f7e"};
const MIRROR: &str = "https://fluentapi.shamirocloud.cn/v1/client/replay/distroav";
const MIRROR_DEST:&str="https://cn-nb2.rains3.com/fluentstudio/dependencies/distroav/6.2.2/distroav-6.2.2-windows-x64-Installer.exe";
const GH_DEST:&str="https://release-assets.githubusercontent.com/github-production-release-asset/71643008/f1edc457-8af2-457b-88e7-55df8a25d1cf";
fn registry(h: HKEY, key: &str, name: &str, view: u32) -> Option<PathBuf> {
    let mut buffer = [0u16; 4096];
    let mut len = 8192u32;
    if unsafe {
        RegGetValueW(
            h,
            wide(key).as_ptr(),
            wide(name).as_ptr(),
            RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | view,
            std::ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut len,
        )
    } != 0
    {
        return None;
    }
    let p = PathBuf::from(
        String::from_utf16_lossy(&buffer[..(len / 2).saturating_sub(1) as usize]).trim_matches('"'),
    );
    p.is_absolute().then_some(p)
}
fn version(path: &Path) -> [u32; 4] {
    let p = wide(path);
    unsafe {
        let len = GetFileVersionInfoSizeW(p.as_ptr(), std::ptr::null_mut());
        if !(1..=1024 * 1024).contains(&len) {
            return [0; 4];
        }
        let mut bytes = vec![0u8; len as usize];
        if GetFileVersionInfoW(p.as_ptr(), 0, len, bytes.as_mut_ptr().cast()) == 0 {
            return [0; 4];
        }
        let mut ptr = std::ptr::null_mut();
        let mut size = 0;
        if VerQueryValueW(
            bytes.as_ptr().cast(),
            wide("\\").as_ptr(),
            &mut ptr,
            &mut size,
        ) == 0
            || ptr.is_null()
            || size < std::mem::size_of::<VS_FIXEDFILEINFO>() as u32
        {
            return [0; 4];
        }
        let info = ptr.cast::<VS_FIXEDFILEINFO>().read_unaligned();
        let (a, b) = (info.dwProductVersionMS, info.dwProductVersionLS);
        [a >> 16, a & 65535, b >> 16, b & 65535]
    }
}
fn x64(p: &Path) -> bool {
    let read = || -> std::io::Result<bool> {
        let mut file = fs::File::open(p)?;
        let mut size = [0; 4];
        file.seek(SeekFrom::Start(60))?;
        file.read_exact(&mut size)?;
        file.seek(SeekFrom::Start(u32::from_le_bytes(size) as u64))?;
        let mut bytes = [0; 6];
        file.read_exact(&mut bytes)?;
        Ok(bytes == *b"PE\0\0\x64\x86")
    };
    read().unwrap_or(false)
}
fn obs_processes() -> R<Vec<u32>> {
    let snapshot = owned(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) })?;
    let mut p = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut ids = vec![];
    let mut ok = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut p) };
    if ok == 0 {
        return Err(os_error());
    }
    while ok != 0 {
        let name = String::from_utf16_lossy(&p.szExeFile)
            .trim_end_matches('\0')
            .to_ascii_lowercase();
        if matches!(name.as_str(), "obs.exe" | "obs32.exe" | "obs64.exe") {
            ids.push(p.th32ProcessID)
        }
        ok = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut p) }
    }
    Ok(ids)
}
#[derive(Default)]
struct State {
    obs: Option<[u32; 4]>,
    running: bool,
    x64: bool,
    plugin: bool,
    legacy: bool,
    ndi: Option<[u32; 4]>,
}
fn probe() -> R<State> {
    let running = obs_processes()?;
    let mut candidates: Vec<_> = running
        .iter()
        .filter_map(|id| process_path(*id).ok())
        .collect();
    let mut roots = vec![];
    for h in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        for view in [RRF_SUBKEY_WOW6464KEY, RRF_SUBKEY_WOW6432KEY] {
            if let Some(p) = registry(h, r"SOFTWARE\OBS Studio", "", view) {
                roots.push(p)
            }
        }
    }
    for key in ["ProgramW6432", "ProgramFiles", "LOCALAPPDATA"] {
        if let Some(root) = env::var_os(key).map(PathBuf::from) {
            roots.push(root.join("obs-studio"));
            if key == "LOCALAPPDATA" {
                roots.push(root.join("Programs/obs-studio"))
            }
        }
    }
    candidates.extend(roots.into_iter().map(|r| r.join("bin/64bit/obs64.exe")));
    let obs = candidates.iter().find(|p| p.is_file());
    let root = obs.and_then(|p| p.ancestors().nth(3));
    let mut plugins = ["ProgramData", "APPDATA"]
        .into_iter()
        .filter_map(env::var_os)
        .map(|r| PathBuf::from(r).join("obs-studio/plugins"))
        .collect::<Vec<_>>();
    if let Some(root) = root {
        plugins.push(root.join("plugins"))
    }
    let plugin = |name: &str| {
        let file = format!("{name}.dll");
        plugins.iter().any(|p| {
            p.join(name).join(&file).is_file()
                || p.join(name).join("bin/64bit").join(&file).is_file()
        }) || root.is_some_and(|p| p.join("obs-plugins/64bit").join(&file).is_file())
    };
    let key = "NDI_RUNTIME_DIR_V6";
    let ndi = registry(HKEY_CURRENT_USER, "Environment", key, 0)
        .or_else(|| {
            registry(
                HKEY_LOCAL_MACHINE,
                r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
                key,
                0,
            )
        })
        .or_else(|| env::var_os(key).map(PathBuf::from))
        .map(|p| p.join("Processing.NDI.Lib.x64.dll"))
        .filter(|p| p.is_file());
    Ok(State {
        obs: obs.map(|p| version(p)),
        running: !running.is_empty(),
        x64: obs.is_some_and(|p| x64(p)),
        plugin: plugin("distroav"),
        legacy: plugin("obs-ndi"),
        ndi: ndi.as_deref().map(version),
    })
}
fn ready(st: &State) -> R<bool> {
    let v = st.obs.ok_or("请先安装 Windows x64 版 OBS Studio。")?;
    if !st.x64 {
        return Err("当前 OBS Studio 不是 x64 版，无法使用此安装程序。".into());
    }
    if !st.plugin && v < [31, 1, 1, 0] {
        return Err("DistroAV 6.2.2 需要 OBS Studio 31.1.1 或更新版本。".into());
    }
    if st.legacy {
        return Err("检测到旧版 OBS-NDI 插件。请在 OBS 停止后手动移除旧插件，再重新检查。".into());
    }
    if !st.plugin && st.ndi.is_some_and(|v| v < [6, 3, 0, 0]) {
        return Err(
            "当前 NDI Runtime 版本过旧。请手动更新至 6.3 或更高版本，再安装 DistroAV。".into(),
        );
    }
    if st.plugin && st.ndi.is_some() {
        return Ok(true);
    }
    if st.running {
        return Err("OBS 正在运行。请在直播或录制结束后关闭 OBS，再安装缺少的组件。".into());
    }
    Ok(false)
}
fn redirect(raw: &str, destination: &str) -> bool {
    !destination.is_empty() && !raw.contains('#') && raw.split('?').next() == Some(destination)
}
fn download(pkg: &Package, source: &str, destination: &str) -> R<Vec<u8>> {
    if cfg!(test) || !cloud::background() || env::args().any(|s| s == "--headless") {
        return Err("测试模式不下载安装程序".into());
    }
    let failure = format!("无法下载 {} 安装包。请检查网络后重试。", pkg.name);
    let mut response = cloud::client()?
        .get(source)
        .send()
        .map_err(|_| failure.clone())?;
    if matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
        let link = response
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .filter(|s| redirect(s, destination))
            .ok_or_else(|| failure.clone())?;
        response = cloud::client()?
            .get(link)
            .send()
            .map_err(|_| failure.clone())?
    } else if source == MIRROR {
        return Err(failure);
    }
    if response.status().as_u16() != 200 {
        return Err(failure);
    }
    let mut bytes = Vec::with_capacity(pkg.size as usize);
    response
        .take(pkg.size + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| failure)?;
    if bytes.len() as u64 != pkg.size || hash(&bytes) != pkg.sha {
        return Err(format!(
            "{} 安装包与已验证版本不符。请更新客户端或通过官方渠道安装。",
            pkg.name
        ));
    }
    Ok(bytes)
}
struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        for name in [NDI.file, DISTRO.file] {
            let _ = fs::remove_file(self.0.join(name));
        }
        let _ = fs::remove_dir(&self.0);
    }
}
fn launch(root: &Path, pkg: &Package, bytes: &[u8]) -> R<()> {
    let path = root.join(pkg.file);
    {
        let mut f = fs::File::create_new(&path).map_err(err)?;
        f.write_all(bytes).and_then(|_| f.sync_all()).map_err(err)?;
    }
    let mut verified = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&path)
        .map_err(err)?;
    let mut check = vec![];
    (&mut verified)
        .take(pkg.size + 1)
        .read_to_end(&mut check)
        .map_err(err)?;
    if check.len() as u64 != pkg.size || hash(check) != pkg.sha {
        return Err(format!("{} 安装包校验失败。", pkg.name));
    }
    let mut switches =
        "/NORESTART /NOCLOSEAPPLICATIONS /NORESTARTAPPLICATIONS /RESTARTEXITCODE=3010".to_owned();
    let distro = pkg.file == DISTRO.file;
    if distro {
        switches.push_str(
            " /SP- /VERYSILENT /SUPPRESSMSGBOXES /MERGETASKS=!RemoveOBSNDI,!AddFirewallEntry",
        )
    }
    if !obs_processes()?.is_empty() {
        return Err("OBS 已打开，请先结束直播或录制，再关闭 OBS。".into());
    }
    let process = elevate(&path, root, &switches, !distro)?;
    let mut code = 0;
    unsafe {
        if WaitForSingleObject(process.as_raw_handle(), INFINITE) != WAIT_OBJECT_0
            || GetExitCodeProcess(process.as_raw_handle(), &mut code) == 0
        {
            return Err(os_error());
        }
    }
    drop(verified);
    match code {
        0 => Ok(()),
        3010 => Err("请重启 Windows，然后再次检查回放环境。".into()),
        2 | 5 => Err(format!("已取消 {} 安装。", pkg.name)),
        _ => Err(format!("{} 安装失败（退出码 {code}）。", pkg.name)),
    }
}
pub(super) fn run(h: &Hub) -> R<()> {
    if !cfg!(target_arch = "x86_64") {
        return Err("仅支持 Windows x64 客户端安装回放组件。".into());
    }
    let mut state = probe()?;
    if ready(&state)? {
        lock(&h.replay.state)["notice"] = json!("本机已安装 DistroAV 和 NDI Runtime。");
        return Ok(());
    }
    let _guard = NamedLock::take(r"Global\FluentStudio.ReplayEnvironment.Install", 0)?;
    let root = h.data.join(format!(".replay-install-{}", uid()));
    fs::create_dir(&root).map_err(err)?;
    let _cleanup = Temp(root.clone());
    for pkg in [&NDI, &DISTRO] {
        let installed = |state: &State| {
            if pkg.file == NDI.file {
                state.ndi.is_some()
            } else {
                state.plugin
            }
        };
        if installed(&state) {
            continue;
        }
        let bytes = if pkg.file == DISTRO.file {
            download(pkg, MIRROR, MIRROR_DEST).or_else(|_| download(pkg, pkg.src, GH_DEST))?
        } else {
            download(pkg, pkg.src, "")?
        };
        state = probe()?;
        if ready(&state)? {
            break;
        }
        if installed(&state) {
            continue;
        }
        launch(&root, pkg, &bytes)?;
        state = probe()?;
        if !installed(&state) {
            return Err(format!("安装结束后未检测到 {}。", pkg.name));
        }
    }
    if !ready(&state)? {
        return Err("回放组件安装未完成。请再次检查本机环境。".into());
    }
    lock(&h.replay.state)["notice"] = json!("本机回放环境安装完成。");
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn assess_only() {
        let mut s = State {
            obs: Some([32, 1, 2, 0]),
            x64: true,
            running: true,
            plugin: true,
            ndi: Some([6, 3, 2, 0]),
            legacy: false,
        };
        assert!(ready(&s).unwrap());
        s.plugin = false;
        assert!(ready(&s).unwrap_err().contains("OBS 正在运行"));
        s.running = false;
        assert!(!ready(&s).unwrap());
        s.legacy = true;
        assert!(ready(&s).is_err());
        s.legacy = false;
        s.ndi = Some([6, 2, 0, 0]);
        assert!(ready(&s).is_err());
        s.ndi = None;
        s.obs = Some([31, 1, 0, 0]);
        assert!(ready(&s).is_err());
        s.obs = None;
        assert!(ready(&s).is_err());
        assert!(!redirect(&format!("{MIRROR_DEST}.other"), MIRROR_DEST));
        assert!(redirect(&format!("{MIRROR_DEST}?fixture=yes"), MIRROR_DEST));
        assert!(!redirect(GH_DEST, MIRROR_DEST));
        assert!(download(&NDI, NDI.src, "").is_err());
    }
}
