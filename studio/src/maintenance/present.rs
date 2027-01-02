use super::*;
use hardware::wide;
use std::{
    collections::{HashMap, VecDeque},
    io::{BufRead, BufReader, Read},
    net::{TcpListener, TcpStream},
    os::windows::{fs::OpenOptionsExt, process::CommandExt},
    process::{Command, Stdio},
};
use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SHELLEXECUTEINFOW};

const DIGEST: &str = "b2a706bc6ad475749e3b7e3409263aa1e6906d45bdcf993f6dbc0f660188f1af";
#[derive(Default)]
pub struct Fps {
    columns: Option<[usize; 3]>,
    records: HashMap<String, VecDeque<(u64, f64)>>,
    pub status: &'static str,
}
impl Fps {
    pub fn new() -> Self {
        Self {
            status: "unavailable",
            ..Default::default()
        }
    }
    pub fn ingest(&mut self, line: &str, at: u64) {
        match line.trim() {
            "!permission" => {
                self.status = "permission";
                return;
            }
            "!unavailable" => {
                self.status = "unavailable";
                return;
            }
            _ => {}
        }
        let values = line.split(',').map(str::trim).collect::<Vec<_>>();
        if values[0].eq_ignore_ascii_case("application") {
            let col = |name: &str| values.iter().position(|x| x.eq_ignore_ascii_case(name));
            self.columns = (|| {
                Some([
                    col("processid")?,
                    col("swapchainaddress")?,
                    col("msbetweenpresents")?,
                ])
            })();
            return;
        }
        if !values[0].eq_ignore_ascii_case("cs2.exe") {
            return;
        }
        let Some([pid, chain, delta]) = self.columns else {
            return;
        };
        if values.len() <= pid.max(chain).max(delta) {
            return;
        }
        let Ok(delta) = values[delta].parse::<f64>() else {
            return;
        };
        if !(delta > 0. && delta <= 2000.) {
            return;
        }
        let key = format!("{}:{}", values[pid], values[chain]);
        if self.records.len() >= 24 && !self.records.contains_key(&key) {
            let old = self.records.keys().next().unwrap().to_string();
            self.records.remove(&old);
        }
        let list = self.records.entry(key).or_default();
        list.push_back((at, delta));
        if list.len() > 512 {
            list.pop_front();
        }
    }
    pub fn sample(&mut self, at: u64) -> V {
        let (mut value, mut largest) = (V::Null, 0);
        self.records.retain(|_, list| {
            while list
                .front()
                .is_some_and(|(t, _)| at.saturating_sub(*t) > 1000)
            {
                list.pop_front();
            }
            if list.len() >= 3
                && list.len() > largest
                && list
                    .back()
                    .is_some_and(|(t, _)| at.saturating_sub(*t) <= 500)
            {
                largest = list.len();
                value = metric(
                    1000. * largest as f64 / list.iter().map(|x| x.1).sum::<f64>(),
                    2000.,
                );
            }
            !list.is_empty()
        });
        if value.is_number() {
            self.status = "available"
        }
        value
    }
}
pub fn request(
    fps: Arc<Mutex<Fps>>,
    start: Instant,
    stop: Arc<AtomicBool>,
    begin: Arc<AtomicBool>,
    res: &Path,
) {
    if !res.join("diagnostics/PresentMon.exe").is_file() {
        return;
    }
    lock(&fps).status = "requesting";
    thread::spawn(move || {
        if let Err(e) = receive(&fps, start, &stop, &begin) {
            lock(&fps).status = if e.raw_os_error() == Some(1223) {
                "cancelled"
            } else {
                "unavailable"
            };
        }
    });
}
fn receive(
    fps: &Mutex<Fps>,
    start: Instant,
    stop: &AtomicBool,
    begin: &AtomicBool,
) -> std::io::Result<()> {
    let server = TcpListener::bind("127.0.0.1:0")?;
    server.set_nonblocking(true)?;
    let nonce = Uuid::new_v4().simple().to_string();
    let exe = wide(&env::current_exe()?.to_string_lossy());
    let verb = wide("runas");
    let args = wide(&format!(
        "--studio-present {} {nonce}",
        server.local_addr()?.port()
    ));
    let mut launch = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        lpVerb: verb.as_ptr(),
        lpFile: exe.as_ptr(),
        lpParameters: args.as_ptr(),
        nShow: 0,
        ..Default::default()
    };
    if unsafe { ShellExecuteExW(&mut launch) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut socket = loop {
        if stop.load(Ordering::Acquire) {
            return Ok(());
        }
        if Instant::now() > deadline {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        if let Ok((mut c, _)) = server.accept() {
            c.set_read_timeout(Some(Duration::from_millis(500)))?;
            let mut key = [0; 32];
            if c.read_exact(&mut key).is_ok() && key == nonce.as_bytes() {
                break c;
            }
        }
        thread::sleep(Duration::from_millis(100))
    };
    drop(server);
    lock(fps).status = "waiting";
    while !begin.load(Ordering::Acquire) {
        if stop.load(Ordering::Acquire) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(100))
    }
    socket.write_all(&[1])?;
    let mut reader = BufReader::new(socket);
    let mut line = String::new();
    while !stop.load(Ordering::Acquire) {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => lock(fps).ingest(&line, start.elapsed().as_millis() as u64),
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
                ) =>
            {
                continue
            }
            Err(e) => return Err(e),
        }
    }
    Ok(())
}
// The optional elevated helper accepts no executable path or custom command.
pub fn helper(port: &str, nonce: &str) -> Result<(), String> {
    if nonce.len() != 32 || !nonce.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("采集标识无效".into());
    }
    let dir = env::current_exe()
        .map_err(err)?
        .with_file_name("resources")
        .join("diagnostics");
    let path = dir.join("PresentMon.exe");
    let mut file = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&path)
        .map_err(err)?;
    if file.metadata().map_err(err)?.len() != 980320 {
        return Err("采集工具版本不匹配".into());
    }
    let mut data = vec![];
    file.read_to_end(&mut data).map_err(err)?;
    if cloud::hash(data) != DIGEST {
        return Err("采集工具完整性校验失败".into());
    }
    let mut socket =
        TcpStream::connect(("127.0.0.1", port.parse::<u16>().map_err(err)?)).map_err(err)?;
    socket.write_all(nonce.as_bytes()).map_err(err)?;
    socket
        .set_read_timeout(Some(Duration::from_secs(1800)))
        .map_err(err)?;
    let mut start = [0];
    socket.read_exact(&mut start).map_err(err)?;
    if start[0] != 1 {
        return Ok(());
    }
    let trace = format!("FluentStudio-{nonce}");
    let program = || {
        let mut p = Command::new(&path);
        p.current_dir(&dir)
            .creation_flags(0x08000000)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .args(["--session_name", &trace]);
        p
    };
    let mut child = program()
        .args([
            "--process_name",
            "cs2.exe",
            "--v1_metrics",
            "--output_stdout",
            "--no_console_stats",
            "--no_track_input",
            "--no_track_gpu",
            "--no_track_display",
            "--timed",
            "1800",
            "--terminate_after_timed",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(err)?;
    let mut reader = BufReader::new(child.stdout.take().unwrap());
    let mut writer = socket.try_clone().map_err(err)?;
    let output = thread::spawn(move || {
        let _ = std::io::copy(&mut reader, &mut writer);
    });
    let mut error = child.stderr.take().unwrap();
    let warning = thread::spawn(move || {
        let mut t = String::new();
        let _ = error.read_to_string(&mut t);
        t.to_lowercase()
    });
    socket
        .set_read_timeout(Some(Duration::from_millis(250)))
        .map_err(err)?;
    let deadline = Instant::now() + Duration::from_secs(1805);
    let mut ended = false;
    while Instant::now() < deadline {
        if child.try_wait().map_err(err)?.is_some() {
            ended = true;
            break;
        }
        match socket.read(&mut start) {
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
                ) =>
            {
                continue
            }
            _ => break,
        }
    }
    if !ended {
        if let Ok(mut close) = program().arg("--terminate_existing_session").spawn() {
            for _ in 0..25 {
                if close.try_wait().ok().flatten().is_some() {
                    break;
                }
                thread::sleep(Duration::from_millis(100))
            }
            let _ = close.kill();
            let _ = close.wait();
        }
        let _ = child.kill();
    }
    let status = child.wait().map_err(err)?;
    let _ = output.join();
    let warning = warning.join().unwrap_or_default();
    if ended && !status.success() {
        let permission = warning.contains("access denied")
            || warning.contains("administrative privileges")
            || warning.contains("local group");
        let _ = socket.write_all(if permission {
            b"!permission\n"
        } else {
            b"!unavailable\n"
        });
    }
    drop(file);
    Ok(())
}
