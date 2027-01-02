use super::*;
use regex::Regex;
use std::{
    io::{Read, Seek, SeekFrom},
    sync::LazyLock,
};
pub struct Chat {
    messages: Vec<V>,
    waiting: Vec<(V, i64, bool)>,
    pub(crate) duration: i64,
    pub program: V,
    pub status: &'static str,
}
impl Default for Chat {
    fn default() -> Self {
        Self {
            messages: vec![],
            waiting: vec![],
            duration: 8,
            program: V::Null,
            status: "missing",
        }
    }
}
fn parse(line: &str, frame: &V) -> Option<V> {
    static CH: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:(?:\d{2}/\d{2}(?:/\d{2,4})?\s+)?\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+)?(?:\[(?:Console|Client|ClientGame|Chat|Panorama|Game)\]\s*)*(?:\*DEAD\*\s*)?\[(ALL|TEAM|T|CT|全体|所有人|队伍|队内)\]\s*(.+)$").unwrap()
    });
    static MSG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)^\s*(?:\[DEAD\]|\*DEAD\*|\[阵亡\])?\s*(?:[﹫＠@][^:：]{1,128})?\s*[:：]\s*(.+)$",
        )
        .unwrap()
    });
    fn strip(s: &str) -> String {
        s.replace(
            |c: char| c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{feff}'),
            "",
        )
        .trim()
        .to_owned()
    }
    let line = strip(line);
    let caps = CH.captures(&line)?;
    let side = caps[1].to_uppercase();
    let mut list = vec![];
    for p in frame["players"].as_array()? {
        if matches!(side.as_str(), "CT" | "T") && p["team"] != side || p["teamKnown"] == false {
            continue;
        }
        let name = strip(text(p, "name"));
        if name.is_empty() {
            continue;
        }
        if let Some(tail) = caps[2].strip_prefix(&name) {
            if let Some(msg) = MSG.captures(tail) {
                list.push((name.len(), &p["id"], msg[1].trim().to_string()))
            }
        }
    }
    list.sort_by_key(|a| std::cmp::Reverse(a.0));
    let first = list.first()?;
    if list.get(1).is_some_and(|v| v.0 == first.0) {
        return None;
    }
    Some(
        json!({"type":"player_chat","id":format!("hlae-log-{}",Uuid::new_v4()),"steamId":first.1,"text":first.2,"teamOnly":!matches!(side.as_str(),"ALL"|"全体"|"所有人")}),
    )
}
impl Chat {
    pub fn log_status(&self) -> &str {
        self.status
    }
    pub fn expire(&mut self, t: i64) -> bool {
        self.messages
            .retain(|v| v["at"].as_i64().unwrap_or(0) > t - 7200000);
        self.waiting.retain(|v| v.1 >= t - 4000);
        if self.program["endAt"].as_i64().is_some_and(|a| a <= t) {
            self.program = V::Null;
            return true;
        }
        false
    }
    fn visible(m: &V, settings: &V) -> V {
        let id = text(m, "steamId");
        let custom = text(&settings["players"][id], "name");
        let profile = settings["library"]["players"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|p| p["steamId"] == id)
            .unwrap_or(&V::Null);
        let name = [custom, text(profile, "name"), text(m, "gameName")]
            .into_iter()
            .find(|s| !s.is_empty())
            .unwrap_or("");
        json!({"id":m["id"],"steamId":id,"text":m["text"],"side":m["side"],"name":name,"teamOnly":m["teamOnly"],"at":m["at"],"round":m["round"]})
    }
    pub fn state(&self, s: &V, sources: V) -> V {
        json!({"messages":self.messages.iter().map(|m|Self::visible(m,s)).collect::<Vec<_>>(),"program":self.program,"duration":self.duration,"sources":sources,"colors":{"CT":s["broadcast"]["ctColor"],"T":s["broadcast"]["tColor"]}})
    }
    fn add(&mut self, input: &V, frame: &V, t: i64, log: bool) -> bool {
        let parsed;
        if log {
            let Some(p) = parse(input.as_str().unwrap_or(""), frame) else {
                return false;
            };
            parsed = p
        } else {
            parsed = input.clone()
        }
        let steam = text(&parsed, "steamId");
        let msg = text(&parsed, "text").replace(|c: char| c.is_control(), "");
        let msg = msg.trim();
        if msg.is_empty()
            || msg.encode_utf16().count() > 512
            || !steam.starts_with("7656119")
            || steam.len() != 17
            || !steam.bytes().all(|c| c.is_ascii_digit())
        {
            return true;
        }
        let Some(p) = frame["players"].as_array().into_iter().flatten().find(|p| {
            p["id"] == steam && matches!(text(p, "team"), "CT" | "T") && p["teamKnown"] != false
        }) else {
            return false;
        };
        for m in &mut self.messages {
            if m["id"] == parsed["id"] {
                return true;
            }
            if m["log"] != log
                && m["paired"] != true
                && m["steamId"] == steam
                && m["text"] == msg
                && m["at"].as_i64().unwrap_or(0) >= t - 2500
            {
                m["paired"] = json!(true);
                if parsed["teamOnly"] == true {
                    m["teamOnly"] = json!(true)
                }
                return true;
            }
        }
        self.messages.push(json!({"id":parsed["id"],"steamId":steam,"text":msg,"gameName":p["name"],"side":p["team"],"teamOnly":parsed["teamOnly"]==true,"at":t,"round":frame["round"],"log":log}));
        if self.messages.len() > 500 {
            self.messages.remove(0);
        }
        true
    }
    pub fn receive(&mut self, v: V, frame: &V, t: i64, live: bool) {
        let log = v.is_string();
        if !live || !self.add(&v, frame, t, log) {
            if self.waiting.len() >= 64 {
                self.waiting.remove(0);
            }
            self.waiting.push((v, t, log))
        }
    }
    pub fn flush(&mut self, frame: &V, t: i64) {
        for (v, at, log) in std::mem::take(&mut self.waiting) {
            if at >= t - 4000 && !self.add(&v, frame, t, log) {
                self.waiting.push((v, at, log))
            }
        }
    }
    pub fn command(&mut self, v: &V, s: &V, t: i64) -> Result<(), String> {
        match text(v, "action") {
            "show" => {
                let ids = v["ids"]
                    .as_array()
                    .filter(|a| (1..=6).contains(&a.len()))
                    .ok_or("请选择 1 至 6 条局内聊天")?;
                let selected = self
                    .messages
                    .iter()
                    .filter(|m| ids.contains(&m["id"]))
                    .map(|m| Self::visible(m, s))
                    .collect::<Vec<_>>();
                if ids.len() != selected.len() {
                    return Err("部分聊天已过期，请重新选择".into());
                }
                let d = if v["duration"].is_null() {
                    self.duration
                } else {
                    v["duration"].as_i64().unwrap_or(-1)
                };
                if d != 0 && !(3..=60).contains(&d) {
                    return Err("展示时长应为 3 至 60 秒，或选择手动收起".into());
                }
                self.duration = d;
                self.program = json!({"id":Uuid::new_v4(),"shownAt":t,"endAt":(d!=0).then_some(t+d*1000),"messages":selected})
            }
            "hide" => self.program = V::Null,
            "clear" => {
                self.messages.clear();
                self.program = V::Null
            }
            _ => return Err("未知的文字展示操作".into()),
        }
        Ok(())
    }
}
#[derive(Default)]
struct Tail {
    path: PathBuf,
    offset: Option<u64>,
    tail: Vec<u8>,
    discard: bool,
}
impl Tail {
    fn poll(&mut self, path: PathBuf) -> std::io::Result<Vec<String>> {
        let meta = path.symlink_metadata()?;
        if !meta.is_file() {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        if path != self.path || self.offset.is_none() {
            *self = Self {
                path,
                offset: Some(meta.len()),
                ..Self::default()
            };
            return Ok(vec![]);
        }
        let mut off = self.offset.unwrap();
        if meta.len() == off {
            return Ok(vec![]);
        }
        if meta.len() < off {
            off = 0;
            self.tail.clear();
            self.discard = false
        }
        if meta.len() - off > 65536 {
            off = meta.len() - 65536;
            self.discard = true;
            self.tail.clear()
        }
        let mut f = fs::File::open(path)?;
        f.seek(SeekFrom::Start(off))?;
        let n = f.take(65536).read_to_end(&mut self.tail)?;
        self.offset = Some(off + n as u64);
        let mut lines = vec![];
        let mut start = 0;
        for (i, c) in self.tail.iter().enumerate() {
            if *c == 10 {
                if !self.discard && i - start <= 4096 {
                    let s = String::from_utf8_lossy(&self.tail[start..i]);
                    if s.contains(']') {
                        lines.push(s.into_owned())
                    }
                }
                self.discard = false;
                start = i + 1
            }
        }
        self.tail.drain(..start);
        if self.tail.len() > 4096 {
            self.tail.clear();
            self.discard = true
        }
        Ok(lines)
    }
}
pub fn follow(h: Arc<Hub>) {
    thread::spawn(move || {
        let mut tail = Tail::default();
        loop {
            thread::sleep(Duration::from_millis(400));
            let i = lock(&h.director).installer();
            let Some(p) = i.chat_log() else { continue };
            let result = tail.poll(p);
            let mut live = lock(&h.live);
            let l = &mut *live;
            if l.demo {
                continue;
            }
            match result {
                Ok(lines) => {
                    if l.chat.status != "reading" {
                        l.chat.status = "waiting"
                    }
                    let t = now();
                    for line in lines {
                        l.chat.status = "reading";
                        l.chat
                            .receive(json!(line), &l.engine.frame, t, t - l.last < 6000)
                    }
                }
                Err(e) => {
                    l.chat.status = if e.kind() == std::io::ErrorKind::NotFound {
                        "missing"
                    } else {
                        "unavailable"
                    }
                }
            }
        }
    });
}
#[test]
fn chat_identity() {
    let f = json!({"players":[{"id":"76561198000000001","team":"CT","name":"a:b"}]});
    let mut c = Chat::default();
    c.receive(json!("[ALL] a:b : test"), &f, 100, true);
    c.receive(
        json!({"id":"hlae-1","steamId":"76561198000000001","text":"test"}),
        &f,
        200,
        true,
    );
    assert_eq!(c.messages.len(), 1);
    let v = json!({"action":"show","ids":[c.messages[0]["id"]],"duration":3});
    c.command(&v, &V::Null, 500).unwrap();
    assert!(!c.expire(3499));
    assert!(c.expire(3500));
}
