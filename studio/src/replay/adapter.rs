//! Session-scoped EasyTier transport. Only the adapter helper receives elevation.
//! The main process keeps the desktop, NDI config and user data at normal integrity.
use super::admin::*;
use super::*;
use std::os::windows::{
    fs::{MetadataExt, OpenOptionsExt},
    io::{AsRawHandle, OwnedHandle},
};
use std::ptr::{null, null_mut};
use std::sync::LazyLock;
use windows_sys::Win32::{
    Foundation::*,
    Security::{Authorization::*, SECURITY_ATTRIBUTES},
    Storage::FileSystem::*,
    System::{JobObjects::*, Pipes::*, Threading::*},
    UI::Shell::IsUserAnAdmin,
};
const BINARIES: [(&str, &str); 3] = [
    (
        "easytier-core.exe",
        "da7eb2d24b5416f3d3407636949e964a0750e3f9dc53a828cb6799a57ead445d",
    ),
    (
        "easytier-cli.exe",
        "d8783e851e944b44a9b71b39fd02f227ec0a2a82b3165c55ead5dd32dcde53a1",
    ),
    (
        "wintun.dll",
        "e5da8447dc2c320edc0fc52fa01885c103de8c118481f683643cacc3220dafce",
    ),
];
const COORDINATOR: &str = "udp://shamirocloud.cn:50084";
const NDI_PORTS: &str = "5960-5999,6960-6999,7960-7999";
const FLAG: &str = "--replay-adapter";
struct Room {
    ip: Ipv4Addr,
    peer: Ipv4Addr,
    secret: String,
    name: String,
    bind: Option<Ipv4Addr>,
    endpoint: Option<Ipv4Addr>,
    egress: Option<Ipv4Addr>,
}
impl Room {
    fn from_plan(p: &V) -> R<Self> {
        let code = text(p, "secret").trim();
        if !simple(code) || code.len() != 37 || !code.starts_with("FLR1-") {
            return Err("请使用完整的远程配对码".into());
        }
        let group = Sha256::digest(format!("fluent-replay-network\0{code}"));
        let address = |n| Ipv4Addr::new(10, 214, group[0], (group[1] & 252) + n);
        let public = |key: &str| -> R<Option<Ipv4Addr>> {
            if p[key].is_null() || p[key] == "" {
                return Ok(None);
            }
            let ip = text(p, key)
                .parse::<Ipv4Addr>()
                .map_err(|_| "公网端点无效")?;
            if ip.is_unspecified()
                || ip.is_loopback()
                || ip.is_broadcast()
                || ip.is_multicast()
                || ip.is_link_local()
                || ip.is_private()
            {
                return Err("公网端点无效".into());
            }
            Ok(Some(ip))
        };
        Ok(Self {
            ip: address(1),
            peer: address(2),
            secret: hash(format!("fluent-replay-secret\0{code}")),
            name: format!("fluent-replay-{}", &format!("{group:x}")[4..36]),
            bind: public("publicBind")?,
            endpoint: public("publicPeer")?,
            egress: if p["publicBind"].is_string() {
                public("peerEgress")?
            } else {
                None
            },
        })
    }
    fn free(&self) -> R<()> {
        let interfaces = if_addrs::get_if_addrs().map_err(err)?;
        if interfaces
            .iter()
            .any(|i| i.ip() == self.ip || i.ip() == self.peer)
        {
            return Err("远程回放虚拟地址与当前网络冲突，请重新生成配对码".into());
        }
        if self
            .bind
            .is_some_and(|ip| !interfaces.iter().any(|a| a.ip() == ip))
        {
            return Err("公网网卡已变更，请重新配对".into());
        }
        Ok(())
    }
    fn direct(&self) -> bool {
        self.bind.is_some() || self.endpoint.is_some()
    }
    fn configuration(&self, tag: &str) -> String {
        let bind = self
            .bind
            .map_or_else(|| "0.0.0.0:0".into(), |a| format!("{a}:42533"));
        let target = self
            .endpoint
            .map(|p| format!("udp://{p}:42533"))
            .or_else(|| (!self.direct()).then(|| COORDINATOR.into()));
        let peer = target.map_or(String::new(), |p| format!("[[peer]]\nuri = \"{p}\"\n"));
        format!("instance_name = \"{tag}\"\nipv4 = \"{}/30\"\nlisteners = [\"udp://{bind}\"]\n{peer}\n\n[network_identity]\nnetwork_name = \"{}\"\nnetwork_secret = \"{}\"\n\n[flags]\ndev_name = \"{tag}\"\ndisable_encryption = false\np2p_only = true\ndisable_relay_data = true\nrelay_network_whitelist = \"none\"\ndisable_relay_kcp = true\ndisable_relay_quic = true\ndisable_tcp_hole_punching = true\ndisable_upnp = true\n",self.ip,self.name,self.secret)
    }
}
fn ndi_address(path: &Path, ip: Ipv4Addr, add: bool) -> R<bool> {
    if !ip.octets().starts_with(&[10, 214]) {
        return Err("无效的副机虚拟地址".into());
    }
    let _guard = NamedLock::take(r"Local\FluentStudio.Replay.NDI", 3000)?;
    let mut cfg = match fs::symlink_metadata(path) {
        Ok(m)
            if m.is_file()
                && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
                && m.len() <= 4 * 1024 * 1024 =>
        {
            let s = fs::read_to_string(path).map_err(err)?;
            serde_json::from_str(s.trim_start_matches('\u{feff}')).map_err(err)?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if !add {
                return Ok(false);
            }
            json!({})
        }
        _ => return Err("无法读取 NDI 网络配置".into()),
    };
    if !cfg.is_object()
        || !cfg["ndi"].is_null() && !cfg["ndi"].is_object()
        || !cfg["ndi"]["networks"].is_null() && !cfg["ndi"]["networks"].is_object()
        || !cfg["ndi"]["networks"]["ips"].is_null() && !cfg["ndi"]["networks"]["ips"].is_string()
    {
        return Err("无法识别 NDI 外部源配置".into());
    }
    let ip = ip.to_string();
    let mut ips = text(&cfg["ndi"]["networks"], "ips")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    if ips.contains(&ip.as_str()) == add {
        return Ok(false);
    }
    if add {
        ips.push(&ip)
    } else {
        ips.retain(|s| *s != ip)
    }
    cfg["ndi"]["networks"]["ips"] = json!(ips.join(","));
    fs::create_dir_all(path.parent().ok_or("NDI 目录不可用")?).map_err(err)?;
    save_json(path, &cfg)?;
    Ok(true)
}
fn validate_tag(nonce: &str) -> R<String> {
    if nonce.len() != 32
        || !nonce
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    {
        return Err("临时会话编号无效".into());
    }
    Ok(format!("FluentReplay-{nonce}"))
}
fn pipe_name(tag: &str) -> String {
    format!(r"\\.\pipe\{tag}")
}
fn server_pipe(tag: &str) -> R<fs::File> {
    let h = unsafe {
        CreateNamedPipeW(
            wide(pipe_name(tag)).as_ptr(),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_REJECT_REMOTE_CLIENTS | PIPE_NOWAIT,
            1,
            4096,
            4096,
            0,
            null(),
        )
    };
    Ok(owned(h)?.into())
}
fn available(pipe: &fs::File) -> R<u32> {
    let mut n = 0;
    if unsafe {
        PeekNamedPipe(
            pipe.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            &mut n,
            null_mut(),
        )
    } == 0
    {
        return Err("回放网络助手连接已断开".into());
    }
    Ok(n)
}
fn one(pipe: &mut fs::File) -> R<Option<u8>> {
    if available(pipe)? == 0 {
        return Ok(None);
    }
    let mut buf = [0];
    pipe.read_exact(&mut buf).map_err(err)?;
    Ok(Some(buf[0]))
}
fn read_pinned(root: &Path, name: &str, sha: &str) -> R<Vec<u8>> {
    let path = root.join(name);
    let meta = fs::symlink_metadata(&path).map_err(err)?;
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || meta.len() > 32 * 1024 * 1024
    {
        return Err("EasyTier 组件文件无效".into());
    }
    let mut bytes = vec![];
    fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&path)
        .map_err(err)?
        .take(32 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if hash(&bytes) != sha {
        return Err(format!("EasyTier 组件校验失败 {name}"));
    }
    Ok(bytes)
}
fn source() -> R<PathBuf> {
    let exe = env::current_exe().map_err(err)?;
    let root = exe
        .parent()
        .ok_or("应用目录无效")?
        .join("resources/easytier");
    if !matches!(root.components().next(),Some(std::path::Component::Prefix(p))if matches!(p.kind(),std::path::Prefix::Disk(_)|std::path::Prefix::VerbatimDisk(_)))
    {
        return Err("仅允许本机安装目录中的回放组件".into());
    }
    for path in [root.parent().unwrap(), &root] {
        let m = fs::symlink_metadata(path).map_err(err)?;
        if !m.is_dir() || m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("回放组件目录无效".into());
        }
    }
    Ok(root)
}
struct Control {
    pipe: Mutex<Option<fs::File>>,
    ndi: Mutex<Option<(PathBuf, Ipv4Addr)>>,
    closing: AtomicBool,
}
impl Control {
    fn close(&self) {
        self.closing.store(true, Ordering::Release);
        if let Some(mut pipe) = lock(&self.pipe).take() {
            let _ = pipe.write_all(&[1]);
        }
        if let Some((path, ip)) = lock(&self.ndi).take() {
            let _ = ndi_address(&path, ip, false);
        }
    }
}
impl Drop for Control {
    fn drop(&mut self) {
        self.close()
    }
}
static CURRENT: LazyLock<Mutex<Weak<Control>>> = LazyLock::new(|| Mutex::new(Weak::new()));
pub(super) fn disconnect_tunnels() {
    if let Some(active) = lock(&CURRENT).upgrade() {
        active.close()
    }
}
pub(super) struct Tunnel {
    pub ip: Ipv4Addr,
    pub peer: Ipv4Addr,
    control: Arc<Control>,
}
impl Drop for Tunnel {
    fn drop(&mut self) {
        self.control.close()
    }
}
impl Tunnel {
    pub fn open(h: &Hub, p: &V) -> R<Self> {
        let owner = h.cloud.identity();
        let session = lock(&h.replay.session).clone();
        if owner == "local"
            || session.is_empty()
            || !valid(&p["id"])
            || !active(h, &session, p)
            || p["mode"] != "p2p"
        {
            return Err("远程回放配对已取消".into());
        }
        let room = Room::from_plan(p)?;
        room.free()?;
        let root = source()?;
        for (name, sha) in BINARIES {
            read_pinned(&root, name, sha)?;
        }
        let nonce = Uuid::new_v4().simple().to_string();
        let tag = validate_tag(&nonce)?;
        let mut pipe = server_pipe(&tag)?;
        let control = Arc::new(Control {
            pipe: Mutex::new(None),
            ndi: Mutex::new(None),
            closing: AtomicBool::new(false),
        });
        {
            let mut current = lock(&CURRENT);
            if let Some(c) = current.upgrade() {
                c.close()
            }
            *current = Arc::downgrade(&control);
        }
        let cancelled = || {
            control.closing.load(Ordering::Acquire)
                || h.cloud.identity() != owner
                || !active(h, &session, p)
        };
        if cancelled() {
            return Err("远程回放配对已取消".into());
        }
        let dir = system32()?;
        let exe = env::current_exe().map_err(err)?;
        let _lock_exe = fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&exe)
            .map_err(err)?;
        let start = Instant::now();
        let helper = elevate(
            &exe,
            &dir,
            &format!("{FLAG} {nonce} {}", std::process::id()),
            false,
        )?;
        let pid = unsafe { GetProcessId(helper.as_raw_handle()) };
        let mut sent = false;
        loop {
            if cancelled() {
                return Err("远程回放配对已取消".into());
            }
            if start.elapsed() > Duration::from_secs(75) {
                return Err("启动 EasyTier 超时，请检查管理员授权".into());
            }
            if unsafe { WaitForSingleObject(helper.as_raw_handle(), 0) } != WAIT_TIMEOUT {
                return Err("EasyTier 网络助手已退出，请检查组件和网络权限".into());
            }
            if !sent {
                let connected = unsafe { ConnectNamedPipe(pipe.as_raw_handle(), null_mut()) } != 0;
                let code = unsafe { GetLastError() };
                if connected || code == ERROR_PIPE_CONNECTED {
                    let mut client = 0;
                    if unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut client) }
                        == 0
                        || client != pid
                        || pid == 0
                    {
                        return Err("回放网络助手身份不符".into());
                    }
                    let input = json!({"secret":p["secret"],"publicBind":p["publicBind"],"publicPeer":p["publicPeer"],"peerEgress":p["peerEgress"]});
                    let msg = serde_json::to_vec(&input).map_err(err)?;
                    if msg.len() > 512 {
                        return Err("配对参数无效".into());
                    }
                    pipe.write_all(&(msg.len() as u32).to_le_bytes())
                        .and_then(|_| pipe.write_all(&msg))
                        .map_err(err)?;
                    sent = true
                } else if code != ERROR_PIPE_LISTENING {
                    return Err(os_error());
                }
            } else if let Some(code) = one(&mut pipe)? {
                if code == 1 {
                    break;
                } else {
                    return Err(
                        "无法创建 EasyTier 网络，请确认管理员授权与 Windows 防火墙配置。".into(),
                    );
                }
            }
            thread::sleep(Duration::from_millis(100));
        }
        if cancelled() {
            return Err("远程回放配对已取消".into());
        }
        *lock(&control.pipe) = Some(pipe);
        let status = {
            let mut lease = lock(&control.ndi);
            if cancelled() {
                return Err("远程回放配对已取消".into());
            }
            let path =
                env::var_os("ProgramData").map(|p| PathBuf::from(p).join("NDI/ndi-config.v1.json"));
            match path.and_then(|p| {
                ndi_address(&p, room.peer, true)
                    .ok()
                    .map(|added| (p, added))
            }) {
                Some((p, true)) => {
                    *lease = Some((p, room.peer));
                    "added"
                }
                Some((_, false)) => "present",
                None => "manual",
            }
        };
        let direct = room.direct();
        {
            let mut state = lock(&h.replay.state);
            if state["network"]["plan"] != p["id"] {
                return Err("远程回放配对已取消".into());
            }
            state["network"]["ndi"] = json!(status);
            state["network"]["peerIp"] = json!(room.peer);
            state["network"]["path"] = json!(if direct { "public" } else { "p2p" });
            state["network"]["message"] = json!(if direct {
                "正在尝试公网 IP 直连…"
            } else {
                "正在等待 EasyTier 打洞…"
            });
        }
        let hub = h.weak.get().cloned().ok_or("桌面服务尚未就绪")?;
        let plan = p["id"].clone();
        let watch = control.clone();
        thread::spawn(move || {
            let start = Instant::now();
            let mut switched = !direct;
            let mut warned = false;
            loop {
                thread::sleep(Duration::from_millis(250));
                if watch.closing.load(Ordering::Acquire) {
                    return;
                }
                let Some(h) = hub.upgrade() else { break };
                if h.cloud.identity() != owner || *lock(&h.replay.session) != session {
                    break;
                }
                let mut state = lock(&h.replay.state);
                if state["network"]["plan"] != plan {
                    break;
                }
                let stopped =
                    unsafe { WaitForSingleObject(helper.as_raw_handle(), 0) } != WAIT_TIMEOUT;
                if stopped {
                    state["network"]["message"] = json!("EasyTier 连接已停止");
                    state["network"]["plan"] = V::Null;
                    state["enabled"] = json!(false);
                    break;
                }
                if state["paired"] == true {
                    switched = true;
                    warned = true;
                    continue;
                }
                if !switched && start.elapsed() >= Duration::from_secs(10) {
                    switched = true;
                    if let Some(pipe) = lock(&watch.pipe).as_mut() {
                        let _ = pipe.write_all(&[2]);
                    }
                    state["network"]["path"] = json!("p2p");
                    state["network"]["message"] =
                        json!("公网 IP 暂不可达，正在尝试 EasyTier 打洞…");
                }
                if !warned && start.elapsed() >= Duration::from_secs(if direct { 30 } else { 20 }) {
                    warned = true;
                    state["network"]["message"] = json!("尚未建立直连，请检查两台设备的 UDP 网络。")
                }
            }
            watch.close()
        });
        Ok(Self {
            ip: room.ip,
            peer: room.peer,
            control,
        })
    }
}

struct Staging(PathBuf);
impl Staging {
    fn create(tag: &str) -> R<Self> {
        let path = system32()?.join(tag);
        let mut descriptor = null_mut();
        let acl = wide("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;RC;;;OW)");
        unsafe {
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(
                acl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                null_mut(),
            ) == 0
            {
                return Err(os_error());
            }
            let sa = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor,
                bInheritHandle: 0,
            };
            let result = CreateDirectoryW(wide(&path).as_ptr(), &sa);
            let failure = os_error();
            LocalFree(descriptor);
            if result == 0 {
                return Err(failure);
            }
        }
        Ok(Self(path))
    }
    fn copy(&self, name: &str, data: &[u8]) -> R<()> {
        let mut file = fs::File::create_new(self.0.join(name)).map_err(err)?;
        file.write_all(data)
            .and_then(|_| file.sync_all())
            .map_err(err)
    }
    fn command(&self, name: &str) -> R<Command> {
        let mut cmd = Command::new(self.0.join(name));
        let system = system32()?;
        let windows = system.parent().ok_or("Windows 路径不可用")?;
        cmd.env_clear()
            .env("SystemRoot", windows)
            .env("WINDIR", windows)
            .env("PATH", &system)
            .env("TEMP", &self.0)
            .env("TMP", &self.0)
            .current_dir(&self.0)
            .creation_flags(0x08000000)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        Ok(cmd)
    }
}
impl Drop for Staging {
    fn drop(&mut self) {
        for name in [
            "session.toml",
            "easytier-core.exe",
            "easytier-cli.exe",
            "wintun.dll",
        ] {
            let _ = fs::remove_file(self.0.join(name));
        }
        let _ = fs::remove_dir(&self.0);
    }
}
struct Engine {
    child: Child,
    _job: OwnedHandle,
}
impl Engine {
    fn start(dir: &Staging, rpc: &str) -> R<Self> {
        let job = owned(unsafe { CreateJobObjectW(null(), null()) })?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&info) as u32,
            )
        } == 0
        {
            return Err(os_error());
        }
        let child = dir
            .command("easytier-core.exe")?
            .args([
                "-c",
                "session.toml",
                "--console-log-level",
                "off",
                "-r",
                rpc,
            ])
            .spawn()
            .map_err(err)?;
        let engine = Self { child, _job: job };
        if unsafe {
            AssignProcessToJobObject(engine._job.as_raw_handle(), engine.child.as_raw_handle())
        } == 0
        {
            return Err(os_error());
        }
        Ok(engine)
    }
    fn fallback(&self, dir: &Staging, rpc: &str) -> R<()> {
        let mut cli = dir
            .command("easytier-cli.exe")?
            .args(["-p", rpc, "connector", "add", COORDINATOR])
            .spawn()
            .map_err(err)?;
        if unsafe { AssignProcessToJobObject(self._job.as_raw_handle(), cli.as_raw_handle()) } == 0
        {
            let _ = cli.kill();
            let _ = cli.wait();
            return Err("EasyTier 协调服务不可用".into());
        }
        if unsafe { WaitForSingleObject(cli.as_raw_handle(), 4000) } != WAIT_OBJECT_0 {
            let _ = cli.kill();
            let _ = cli.wait();
            return Err("EasyTier 打洞超时".into());
        }
        if !cli.wait().map_err(err)?.success() {
            return Err("EasyTier 协调服务不可用".into());
        }
        Ok(())
    }
}
impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

mod firewall {
    use super::*;
    use windows::{
        core::BSTR,
        Win32::{
            Foundation::VARIANT_TRUE,
            NetworkManagement::WindowsFirewall::*,
            System::{
                Com::{
                    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
                    COINIT_MULTITHREADED,
                },
                Ole::{SafeArrayCreateVector, SafeArrayPutElement},
                Variant::{VARENUM, VARIANT, VT_ARRAY, VT_VARIANT},
            },
        },
    };
    pub(super) struct Com;
    impl Com {
        pub fn init() -> R<Self> {
            unsafe {
                CoInitializeEx(None, COINIT_MULTITHREADED)
                    .ok()
                    .map_err(err)?;
            }
            Ok(Self)
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    pub(super) struct Rules {
        set: INetFwRules,
        names: Vec<BSTR>,
    }
    impl Rules {
        pub fn configure(room: &Room, tag: &str, dir: &Staging) -> R<Self> {
            let policy: INetFwPolicy2 =
                unsafe { CoCreateInstance(&NetFwPolicy2, None, CLSCTX_INPROC_SERVER) }
                    .map_err(err)?;
            let mut scope = Self {
                set: unsafe { policy.Rules() }.map_err(err)?,
                names: vec![],
            };
            scope.add(
                tag,
                "tcp",
                NET_FW_IP_PROTOCOL_TCP.0,
                &format!("42532,{NDI_PORTS}"),
                room.ip,
                room.peer,
                None,
            )?;
            scope.add(
                tag,
                "udp",
                NET_FW_IP_PROTOCOL_UDP.0,
                NDI_PORTS,
                room.ip,
                room.peer,
                None,
            )?;
            if let (Some(bind), Some(egress)) = (room.bind, room.egress) {
                scope.add(
                    tag,
                    "public",
                    NET_FW_IP_PROTOCOL_UDP.0,
                    "42533",
                    bind,
                    egress,
                    Some(dir.0.join("easytier-core.exe")),
                )?;
            }
            Ok(scope)
        }
        fn add(
            &mut self,
            tag: &str,
            suffix: &str,
            proto: i32,
            ports: &str,
            local: Ipv4Addr,
            peer: Ipv4Addr,
            exe: Option<PathBuf>,
        ) -> R<()> {
            let name = BSTR::from(format!("{tag}-{suffix}").as_str());
            unsafe {
                let rule: INetFwRule =
                    CoCreateInstance(&NetFwRule, None, CLSCTX_INPROC_SERVER).map_err(err)?;
                rule.SetName(&name).map_err(err)?;
                rule.SetDirection(NET_FW_RULE_DIR_IN).map_err(err)?;
                rule.SetProtocol(proto).map_err(err)?;
                rule.SetLocalPorts(&BSTR::from(ports)).map_err(err)?;
                rule.SetLocalAddresses(&BSTR::from(local.to_string().as_str()))
                    .map_err(err)?;
                rule.SetRemoteAddresses(&BSTR::from(peer.to_string().as_str()))
                    .map_err(err)?;
                if let Some(exe) = exe {
                    rule.SetApplicationName(&BSTR::from(exe.to_string_lossy().as_ref()))
                        .map_err(err)?;
                } else {
                    // INetFwRule.Interfaces takes a VARIANT containing SAFEARRAY(VARIANT).
                    let mut values = VARIANT::default();
                    let array = SafeArrayCreateVector(VT_VARIANT, 0, 1);
                    if array.is_null() {
                        return Err("无法创建回放网络接口规则".into());
                    }
                    let data = &mut *values.Anonymous.Anonymous;
                    data.vt = VARENUM(VT_ARRAY.0 | VT_VARIANT.0);
                    data.Anonymous.parray = array;
                    let iface = VARIANT::from(tag);
                    SafeArrayPutElement(array, &0, (&iface as *const VARIANT).cast())
                        .map_err(err)?;
                    rule.SetInterfaces(&values).map_err(err)?;
                }
                rule.SetProfiles(NET_FW_PROFILE2_ALL.0).map_err(err)?;
                rule.SetAction(NET_FW_ACTION_ALLOW).map_err(err)?;
                rule.SetEnabled(VARIANT_TRUE).map_err(err)?;
                self.set.Add(&rule).map_err(err)?;
            }
            self.names.push(name);
            Ok(())
        }
    }
    impl Drop for Rules {
        fn drop(&mut self) {
            for name in self.names.iter().rev() {
                let _ = unsafe { self.set.Remove(name) };
            }
        }
    }
}
fn helper(pipe: &mut fs::File, tag: &str, room: Room) -> R<()> {
    room.free()?;
    let source = source()?;
    let dir = Staging::create(tag)?;
    for (name, sha) in BINARIES {
        dir.copy(name, &read_pinned(&source, name, sha)?)?
    }
    dir.copy("session.toml", room.configuration(tag).as_bytes())?;
    let rpc = if room.direct() {
        TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .map_err(err)?
            .local_addr()
            .map_err(err)?
            .to_string()
    } else {
        "127.0.0.1:0".into()
    };
    let _com = firewall::Com::init()?;
    if one(pipe)?.is_some() {
        return Ok(());
    }
    let mut engine = Engine::start(&dir, &rpc)?;
    let started = Instant::now();
    loop {
        if one(pipe)?.is_some() {
            return Ok(());
        }
        if engine.child.try_wait().map_err(err)?.is_some() {
            return Err("EasyTier 已停止".into());
        }
        if if_addrs::get_if_addrs()
            .map_err(err)?
            .iter()
            .any(|n| n.name == tag && n.ip() == room.ip)
            && std::net::UdpSocket::bind((room.ip, 0)).is_ok()
        {
            break;
        }
        if started.elapsed() > Duration::from_secs(18) {
            return Err("虚拟网卡未就绪".into());
        }
        thread::sleep(Duration::from_millis(200));
    }
    let _rules = firewall::Rules::configure(&room, tag, &dir)?;
    pipe.write_all(&[1]).map_err(err)?;
    let mut direct = room.direct();
    while engine.child.try_wait().map_err(err)?.is_none() {
        match one(pipe)? {
            Some(2) if direct => {
                engine.fallback(&dir, &rpc)?;
                direct = false
            }
            Some(_) => break,
            None => thread::sleep(Duration::from_millis(250)),
        }
    }
    Ok(())
}
fn serve(tag: &str, parent: u32) -> R<()> {
    if cfg!(test) || parent == 0 || parent == std::process::id() || unsafe { IsUserAnAdmin() } == 0
    {
        return Err("无效的管理员会话".into());
    }
    let exe = env::current_exe().map_err(err)?;
    if process_path(parent)? != exe {
        return Err("启动者路径不匹配".into());
    }
    let mut pipe = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION)
        .open(pipe_name(tag))
        .map_err(err)?;
    let mut server = 0;
    if unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut server) } == 0
        || server != parent
    {
        return Err("配对通道身份不符".into());
    }
    let timer = Instant::now();
    let read = |pipe: &mut fs::File, buf: &mut [u8]| -> R<()> {
        while available(pipe)? < buf.len() as u32 {
            if timer.elapsed() > Duration::from_secs(5) {
                return Err("等待配对参数超时".into());
            }
            thread::sleep(Duration::from_millis(25))
        }
        pipe.read_exact(buf).map_err(err)
    };
    let mut size = [0; 4];
    read(&mut pipe, &mut size)?;
    let size = u32::from_le_bytes(size) as usize;
    if !(1..=512).contains(&size) {
        return Err("配对参数错误".into());
    }
    let mut data = vec![0; size];
    read(&mut pipe, &mut data)?;
    let room = Room::from_plan(&serde_json::from_slice(&data).map_err(err)?)?;
    let result = helper(&mut pipe, tag, room);
    if result.is_err() {
        let _ = pipe.write_all(&[0]);
    }
    result
}
pub(crate) fn adapter_mode() -> bool {
    let mut args = env::args().skip(1);
    if args.next().as_deref() != Some(FLAG) {
        return false;
    }
    if let (Some(nonce), Some(parent), None) = (args.next(), args.next(), args.next()) {
        if let (Ok(tag), Ok(pid)) = (validate_tag(&nonce), parent.parse::<u32>()) {
            let _ = serve(&tag, pid);
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    fn plan() -> V {
        json!({"secret":format!("FLR1-{}","t".repeat(32))})
    }
    #[test]
    fn original_pair_and_direct_configs() {
        let mut p = plan();
        let r = Room::from_plan(&p).unwrap();
        assert_eq!(r.name, "fluent-replay-5b40394650fe4ec0e2c3b0f63c273c80");
        assert_eq!(r.ip.to_string(), "10.214.44.181");
        assert_eq!(r.peer.to_string(), "10.214.44.182");
        assert_eq!(
            r.secret,
            "46206a453afeaff88fd4010a80584b7c46b6c313c650667a2620067b8b7e2542"
        );
        let tag = validate_tag(&"d".repeat(32)).unwrap();
        let c = r.configuration(&tag);
        assert!(
            c.contains(COORDINATOR)
                && c.contains("disable_encryption = false")
                && c.contains("disable_relay_data = true")
        );
        assert!(validate_tag("invalid/path").is_err());
        p["publicBind"] = json!("203.0.113.19");
        p["peerEgress"] = json!("203.0.113.24");
        let c = Room::from_plan(&p).unwrap().configuration(&tag);
        assert!(!c.contains("[[peer]]"));
        assert!(c.contains("udp://203.0.113.19:42533"));
        p["publicPeer"] = json!("203.0.113.24");
        let c = Room::from_plan(&p).unwrap().configuration(&tag);
        assert!(c.contains("udp://203.0.113.24:42533") && !c.contains(COORDINATOR));
        p["secret"] = json!("FLR1-invalid");
        assert!(Room::from_plan(&p).is_err());
        p = plan();
        p["publicBind"] = json!("0.0.0.0");
        assert!(Room::from_plan(&p).is_err());
    }
    #[test]
    fn ndi_preserve_and_lease() {
        let dir = env::current_dir()
            .unwrap()
            .join("tools/director-test")
            .join(uid());
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("ndi-config.v1.json");
        let ip = Room::from_plan(&plan()).unwrap().peer;
        assert!(!ndi_address(&file, ip, false).unwrap());
        assert!(!file.exists());
        let original =
            json!({"ndi":{"networks":{"ips":"192.168.1.10","keep":1}},"custom":"fixture"});
        save_json(&file, &original).unwrap();
        assert!(ndi_address(&file, ip, true).unwrap());
        assert!(!ndi_address(&file, ip, true).unwrap());
        assert!(ndi_address(&file, ip, false).unwrap());
        assert_eq!(read_json(&file), original);
        fs::write(&file, "not valid json").unwrap();
        assert!(ndi_address(&file, ip, true).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "not valid json");
        fs::remove_dir_all(dir).unwrap()
    }
    #[test]
    fn fixed_files_and_refusal() {
        let root = env::current_dir()
            .unwrap()
            .join("native-preview/resources/easytier");
        for (name, sha) in BINARIES {
            assert!(read_pinned(&root, name, sha).is_ok())
        }
        assert!(read_pinned(&root, "wintun.dll", "bogus").is_err());
        assert!(elevate(&env::current_exe().unwrap(), &root, "", false).is_err());
        assert!(serve("not-a-tag", std::process::id()).is_err())
    }
}
