use super::*;
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::time::{SystemTime, UNIX_EPOCH};

fn valid_day(day: &str) -> bool {
    day.len() == 10 && chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").is_ok()
}
fn day(t: i64) -> R<String> {
    chrono::DateTime::from_timestamp_millis(t)
        .map(|stamp| stamp.format("%Y-%m-%d").to_string())
        .filter(|d| valid_day(d))
        .ok_or_else(|| "录音日期无效".into())
}
pub(super) fn file_names(path: &Path) -> Vec<String> {
    fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().into_string().ok())
        .collect()
}
fn key(c: &V) -> (i64, String) {
    (time(&c["start"]), s(&c["id"]).to_owned())
}
fn valid_clip(root: &Path, c: &V) -> bool {
    let id = s(&c["id"]);
    valid_id(id)
        && c["start"].is_number()
        && time(&c["end"]) > time(&c["start"])
        && regular(&root.join(format!("{id}.wav")))
}
struct Cache {
    day: String,
    len: u64,
    modified: Option<SystemTime>,
    needs_separator: bool,
    clips: BTreeMap<(i64, String), V>,
}
pub(super) struct Store {
    pub root: PathBuf,
    segments: PathBuf,
    cache: VecDeque<Cache>,
}
impl Store {
    pub fn new(root: &Path) -> Self {
        let segments = root.join("segments");
        let _ = fs::create_dir_all(&segments);
        Self {
            root: root.into(),
            segments,
            cache: VecDeque::new(),
        }
    }
    pub fn days(&self) -> Vec<String> {
        let mut days: Vec<_> = file_names(&self.segments)
            .into_iter()
            .filter_map(|f| {
                f.strip_suffix(".jsonl")
                    .filter(|day| valid_day(day))
                    .map(str::to_owned)
            })
            .collect();
        days.sort_unstable();
        days
    }
    fn load(&mut self, day: &str) -> R<&mut Cache> {
        if !valid_day(day) {
            return Err("录音日期无效".into());
        }
        let path = self.segments.join(format!("{day}.jsonl"));
        let meta = fs::symlink_metadata(&path).ok();
        if meta.as_ref().is_some_and(|m| !m.file_type().is_file()) {
            return Err("录音索引无效".into());
        }
        let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let modified = meta.as_ref().and_then(|m| m.modified().ok());
        if let Some(pos) = self.cache.iter().position(|c| c.day == day) {
            let old = self.cache.remove(pos).unwrap();
            if old.len == len && old.modified == modified {
                self.cache.push_front(old);
                return Ok(self.cache.front_mut().unwrap());
            }
        }
        let mut clips = BTreeMap::new();
        let mut needs_separator = false;
        if len > 0 {
            let mut input = fs::File::open(&path).map_err(err)?;
            input.seek(SeekFrom::End(-1)).map_err(err)?;
            let mut last = [0u8; 1];
            input.read_exact(&mut last).map_err(err)?;
            needs_separator = last[0] != b'\n';
            input.rewind().map_err(err)?;
            for bytes in BufReader::new(input).split(b'\n') {
                let raw = bytes.map_err(err)?;
                let Ok(c) = serde_json::from_slice::<V>(&raw) else {
                    continue;
                };
                if valid_clip(&self.root, &c) {
                    clips.insert(key(&c), c);
                }
            }
        }
        self.cache.push_front(Cache {
            day: day.into(),
            len,
            modified,
            needs_separator,
            clips,
        });
        self.cache.truncate(8);
        Ok(self.cache.front_mut().unwrap())
    }
    pub fn find(&mut self, id: &str, start: i64) -> R<Option<V>> {
        Ok(self
            .load(&day(start)?)?
            .clips
            .get(&(start, id.to_owned()))
            .cloned())
    }
    pub fn write(&mut self, clip: &V) -> R<()> {
        let day = day(time(&clip["start"]))?;
        let path = self.segments.join(format!("{day}.jsonl"));
        let cache = self.load(&day)?;
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .map_err(err)?;
        let mut bytes = serde_json::to_vec(clip).map_err(err)?;
        if cache.needs_separator {
            bytes.insert(0, b'\n');
        }
        bytes.push(b'\n');
        file.write_all(&bytes).map_err(err)?;
        let meta = file.metadata().map_err(err)?;
        cache.needs_separator = false;
        cache.modified = meta.modified().ok();
        cache.len = meta.len();
        cache.clips.insert(key(clip), clip.clone());
        Ok(())
    }
    pub fn recover(&mut self, preferences: &mut V) -> R<()> {
        let saved = read_json(&self.root.join("index.json"));
        if saved["version"] == 1 || saved["version"] == 2 {
            if let Some(map) = saved["preferences"].as_object() {
                for (k, v) in map {
                    if preferences.get(k).is_some() {
                        preferences[k] = v.clone()
                    }
                }
            }
            if !preferences["retentionMinutes"]
                .as_i64()
                .is_some_and(|v| (0..=5256000).contains(&v))
            {
                preferences["retentionMinutes"] = json!(120)
            }
            if saved["version"] == 1 {
                for clip in list(&saved["clips"]) {
                    if valid_clip(&self.root, clip) {
                        self.write(clip)?
                    }
                }
                self.save(preferences)?;
            }
        }
        let pending = self.root.join("pending-recordings");
        for name in file_names(&pending) {
            let Some(id) = name.strip_suffix(".json").filter(|id| valid_id(id)) else {
                continue;
            };
            let data = read_json(&pending.join(&name));
            let clip = &data["recording"];
            if clip["id"] == id && !s(&clip["steamId"]).is_empty() && !s(&clip["teamId"]).is_empty()
            {
                let _ = self.add(clip, false);
            }
        }
        Ok(())
    }
    pub fn save(&self, preferences: &V) -> R<()> {
        atomic(
            &self.root.join("index.json"),
            json!({"version":2,"preferences":preferences})
                .to_string()
                .as_bytes(),
        )
    }
    pub fn add(&mut self, c: &V, recognition: bool) -> R<Option<V>> {
        if !valid_clip(&self.root, c) || time(&c["end"]).saturating_sub(time(&c["start"])) > 16000 {
            return Err("录音标识、文件或时间范围无效".into());
        }
        let id = s(&c["id"]);
        let ack = self
            .root
            .join("pending-recordings")
            .join(format!("{id}.json"));
        if self.find(id, time(&c["start"]))?.is_some() {
            let _ = fs::remove_file(ack);
            return Ok(None);
        }
        let peaks: Vec<_> = list(&c["peaks"])
            .iter()
            .take(200)
            .map(|v| v.as_f64().unwrap_or(0.).clamp(0., 1.))
            .collect();
        let mut clip = json!({"peaks":peaks,"isCoach":c["isCoach"]==true,"text":"","recognition":if recognition{"queued"}else{"off"}});
        for k in [
            "id", "start", "end", "bot", "uid", "steamId", "teamId", "name",
        ] {
            if let Some(value) = c.get(k) {
                clip[k] = value.clone()
            }
        }
        self.write(&clip)?;
        let _ = fs::remove_file(ack);
        Ok(Some(clip))
    }
    pub fn recent(&mut self, single: &str, before: i64, id: &str) -> R<Vec<V>> {
        let days = if single.is_empty() {
            self.days()
        } else {
            vec![single.to_owned()]
        };
        let mut result = vec![];
        for day in days.into_iter().rev() {
            for ((start, key), clip) in self.load(&day)?.clips.iter().rev() {
                if *start < before || (*start == before && key.as_str() < id) {
                    result.push(clip.clone());
                    if result.len() == 3000 {
                        break;
                    }
                }
            }
            if result.len() == 3000 {
                break;
            }
        }
        result.reverse();
        Ok(result)
    }
    pub fn between(
        &mut self,
        start: f64,
        end: f64,
        team: &str,
        players: &[V],
    ) -> R<Vec<(PathBuf, i64)>> {
        let first = day((start - 16000.) as i64)?;
        let last = day(end as i64)?;
        let mut out = vec![];
        let root = self.root.clone();
        for day in self
            .days()
            .into_iter()
            .filter(|day| day >= &first && day <= &last)
        {
            for ((stamp, id), clip) in &self.load(&day)?.clips {
                if *stamp as f64 >= end {
                    break;
                }
                let player = if s(&clip["steamId"]).is_empty() {
                    &clip["uid"]
                } else {
                    &clip["steamId"]
                };
                if time(&clip["end"]) as f64 > start
                    && clip["teamId"] == team
                    && (players.is_empty() || players.contains(player))
                {
                    out.push((root.join(format!("{id}.wav")), *stamp))
                }
            }
        }
        Ok(out)
    }
    pub fn prune(&mut self, minutes: i64) -> R<()> {
        if minutes == 0 {
            return Ok(());
        }
        let cutoff = now() - minutes * 60000;
        let boundary = day(cutoff)?;
        for day in self.days().into_iter().filter(|d| d <= &boundary) {
            let root = self.root.clone();
            let path = self.segments.join(format!("{day}.jsonl"));
            let cache = self.load(&day)?;
            let expired: Vec<_> = cache
                .clips
                .iter()
                .filter(|(_, v)| time(&v["end"]) < cutoff)
                .map(|(key, _)| key.clone())
                .collect();
            if expired.is_empty() {
                continue;
            }
            for key in expired {
                let file = root.join(format!("{}.wav", key.1));
                if !file.exists() || fs::remove_file(file).is_ok() {
                    cache.clips.remove(&key);
                }
            }
            if cache.clips.is_empty() {
                fs::remove_file(path).map_err(err)?
            } else {
                let mut data = vec![];
                for clip in cache.clips.values() {
                    serde_json::to_writer(&mut data, clip).map_err(err)?;
                    data.push(b'\n')
                }
                atomic(&path, &data)?
            }
            self.cache.retain(|entry| entry.day != day);
        }
        Ok(())
    }
}
pub(super) fn cleanup(root: &Path, active: &str, clear: bool) -> R<()> {
    let dir = root.join("temporary-audio");
    if !dir.is_dir() {
        return Ok(());
    }
    let mut entries = read_json(&dir.join("index.json"))["files"].take();
    if !entries.is_object() {
        entries = json!({})
    }
    let before = entries.clone();
    for name in file_names(&dir) {
        if name == active || !valid_wav(&name) {
            continue;
        }
        let path = dir.join(&name);
        let stamp = entries[&name]["createdAt"]
            .as_i64()
            .or_else(|| {
                fs::metadata(&path)
                    .ok()?
                    .modified()
                    .ok()?
                    .duration_since(UNIX_EPOCH)
                    .ok()
                    .map(|v| v.as_millis() as i64)
            })
            .unwrap_or_else(now);
        if clear || now().saturating_sub(stamp) >= 600000 {
            let _ = fs::remove_file(path);
        }
    }
    entries.as_object_mut().unwrap().retain(|k, val| {
        if !valid_wav(k) || !regular(&dir.join(k)) || !val.is_object() {
            return false;
        }
        val["playing"] = json!(k == active);
        true
    });
    if before != entries {
        atomic(
            &dir.join("index.json"),
            json!({"version":1,"files":entries}).to_string().as_bytes(),
        )?
    }
    Ok(())
}
pub(super) fn add_mix(root: &Path, file: &str, bytes: &[u8], playing: bool) -> R<()> {
    let dir = root.join("temporary-audio");
    let index = dir.join("index.json");
    let mut entries = read_json(&index)["files"].take();
    if !entries.is_object() {
        entries = json!({})
    }
    atomic(&dir.join(file), bytes)?;
    entries[file] = json!({"createdAt":now(),"playing":playing});
    atomic(
        &index,
        json!({"version":1,"files":entries}).to_string().as_bytes(),
    )
}
