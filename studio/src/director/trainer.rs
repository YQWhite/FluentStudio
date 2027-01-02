//! Local Source 2 demo extraction, transformer checkpoint management and fine tuning.
use super::*;
use model::{derivative, features, gelu, sig, Linear, Network};
use parser::{
    first_pass::parser_settings::{rm_user_friendly_names, FirstPassParser, ParserInputs},
    parse_demo::{Parser, ParsingMode},
    second_pass::{
        parser_settings::create_huffman_lookup_table,
        variants::{soa_to_aos, OutputSerdeHelperStruct},
    },
};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
    sync::mpsc::{channel, Receiver, Sender},
    time::Instant,
};
use uuid::Uuid;
#[derive(Default)]
pub(super) struct Trainer {
    demos: Option<Vec<V>>,
    busy: std::sync::Arc<std::sync::Mutex<()>>,
    frames: Vec<V>,
    index: usize,
    rx: Option<Receiver<V>>,
    owner: String,
}
impl Trainer {
    pub(super) fn invalidate(&mut self) {
        self.frames.clear();
        self.index = 0;
        self.demos = None
    }
    pub fn frame(&mut self, advance: bool) -> Option<V> {
        let f = self.frames.get(self.index)?.clone();
        if advance {
            self.index = (self.index + 1) % self.frames.len()
        }
        Some(f)
    }
}
fn valid_file(p: &Path) -> Result<u64, String> {
    if !p.is_absolute() || !p.extension().is_some_and(|x| x.eq_ignore_ascii_case("dem")) {
        return Err("录像路径无效".into());
    }
    let meta = fs::symlink_metadata(p).map_err(err)?;
    let mut probe = [0; 8];
    fs::File::open(p)
        .map_err(err)?
        .read_exact(&mut probe)
        .map_err(err)?;
    if !meta.is_file() || !(1048576..=1073741824).contains(&meta.len()) || probe != *b"PBDEMS2\0" {
        return Err("不是可读取的 CS2 Demo 或超过 1 GB。".into());
    }
    Ok(meta.len())
}
fn parse(bytes: &[u8], kind: &str, ticks: Vec<i32>) -> Answer {
    std::panic::catch_unwind(||{
 if bytes.len()<16{return Err("Demo 文件太短".into())}
 let fields=match kind{"header"=>"","events"=>"team_num",_=>"X Y Z pitch yaw health armor_value active_weapon_name flash_duration team_num is_alive is_scoped is_bomb_planted is_freeze_period"}.split_whitespace().map(String::from).collect::<Vec<_>>();
 let names=rm_user_friendly_names(&fields).map_err(err)?;let huf=create_huffman_lookup_table();
 let input=ParserInputs{real_name_to_og_name:names.iter().cloned().zip(fields).collect(),wanted_players:vec![],wanted_player_props:names,wanted_other_props:vec![],wanted_prop_states:Default::default(),wanted_ticks:ticks,wanted_events:if kind=="events"{vec!["player_death".into(),"round_announce_match_start".into(),"round_freeze_end".into()]}else{vec![]},parse_ents:kind!="header",parse_projectiles:false,parse_grenades:false,parse_weapons:false,vector_props_as_lists:false,only_header:kind=="header",only_convars:false,huffman_lookup_table:&huf,order_by_steamid:false,list_props:false,fallback_bytes:None};
 if kind=="header"{return serde_json::to_value(FirstPassParser::new(&input).parse_header_only(bytes).map_err(err)?.into_iter().collect::<HashMap<_,_>>()).map_err(err)}
 let out=Parser::new(input,ParsingMode::ForceSingleThreaded).parse_demo(bytes).map_err(err)?;
 if kind=="events"{return serde_json::to_value(out.game_events).map_err(err)}
 let rows=soa_to_aos(OutputSerdeHelperStruct{prop_infos:out.prop_controller.prop_infos,inner:out.df.into()});
 serde_json::to_value(rows).map_err(err)
 }).map_err(|_|"Demo 解析失败")?
}
fn scan(root: &Path) -> Vec<V> {
    let mut dirs = vec![root.join("models/demos"), root.join("data/demos")];
    let _ = fs::create_dir_all(&dirs[0]);
    for (p, _) in install::discover(&[], &mut vec![]) {
        dirs.push(p.join("game/csgo"));
        dirs.push(p.join("game/csgo/replays"))
    }
    let mut demos = vec![];
    let mut seen = HashSet::new();
    for dir in dirs {
        for f in fs::read_dir(dir).into_iter().flatten().flatten() {
            let p = f.path();
            let Ok(bytes) = valid_file(&p) else { continue };
            let Ok(full) = fs::canonicalize(&p) else {
                continue;
            };
            if !seen.insert(full) {
                continue;
            }
            let mut probe = vec![];
            if fs::File::open(&p)
                .and_then(|file| file.take(65536).read_to_end(&mut probe))
                .is_err()
            {
                continue;
            }
            let Ok(header) = parse(&probe, "header", vec![]) else {
                continue;
            };
            demos.push(json!({"id":p,"path":p,"name":f.file_name().to_string_lossy(),"map":header["map_name"],"sizeMb":(bytes as f64/104857.6).round()/10.}))
        }
    }
    demos
}
fn demo(path: &Path, training: bool, ahead: i64) -> Result<(Vec<V>, V), String> {
    valid_file(path)?;
    let bytes = fs::read(path).map_err(err)?;
    let header = parse(&bytes, "header", vec![])?;
    let events = parse(&bytes, "events", vec![])?;
    let rows = arr(&events);
    let last = rows
        .iter()
        .rev()
        .find(|e| e["event_name"] == "round_announce_match_start")
        .map_or(0, |e| int(&e["tick"]));
    let freeze = rows
        .iter()
        .filter(|e| e["event_name"] == "round_freeze_end")
        .map(|e| int(&e["tick"]))
        .collect::<Vec<_>>();
    let kills = rows
        .iter()
        .filter(|e| {
            e["event_name"] == "player_death"
                && (!training
                    || int(&e["tick"]) > last + 128
                        && !e["attacker_steamid"].is_null()
                        && e["attacker_steamid"] != e["user_steamid"]
                        && (e["attacker_team_num"].is_null()
                            || e["attacker_team_num"] != e["user_team_num"]))
        })
        .take(450)
        .collect::<Vec<_>>();
    let start = freeze.get(2).map_or(3000, |v| *v + 64);
    let mut samples = BTreeSet::new();
    if training {
        for e in &kills {
            for off in [96, 64, 32, 16] {
                samples.insert((int(&e["tick"]) - off).max(16));
            }
        }
        let mut quiet = 0;
        for &tick in freeze.iter().filter(|t| **t > last) {
            for step in (192..=2600).step_by(256) {
                if quiet >= 120 {
                    break;
                }
                let t = tick + step;
                if !kills
                    .iter()
                    .any(|e| (int(&e["tick"]) - t).abs() < ahead + 32)
                {
                    samples.insert(t);
                    quiet += 1
                }
            }
        }
    } else {
        samples.extend((start..=start + 1600).step_by(8))
    }
    if samples.is_empty() {
        return Err("录像缺少可训练的帧".into());
    }
    let ticks = samples
        .iter()
        .flat_map(|t| [*t as i32, (*t - 8) as i32])
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let mut data = parse(&bytes, "ticks", ticks)?;
    let mut map: BTreeMap<i64, Vec<V>> = BTreeMap::new();
    for p in data.as_array_mut().into_iter().flatten() {
        map.entry(int(&p["tick"])).or_default().push(p.take())
    }
    let file = path.file_name().unwrap().to_string_lossy();
    let mut frames = vec![];
    let mut positives = 0;
    for tick in samples {
        let Some(list) = map.get(&tick) else { continue };
        if training && (list.len() < 4 || list.iter().any(|p| p["is_freeze_period"] == true)) {
            continue;
        }
        let mut players = vec![];
        for (i, p) in list.iter().enumerate() {
            let prev = map
                .get(&(tick - 8))
                .filter(|_| training || tick > start)
                .and_then(|prev| prev.iter().find(|q| q["steamid"] == p["steamid"]))
                .unwrap_or(p);
            let mut pl = json!({"slot":i+1,"steamid":p["steamid"],"name":p["name"],"team":if p["team_num"]==3{"CT"}else{"T"},"alive":p["is_alive"]==true&&n(&p["health"])>0.,"health":p["health"],"armor":p["armor_value"],"weapon":s(&p["active_weapon_name"]),"scoped":p["is_scoped"]==true,"flash":if training{n(&p["flash_duration"])}else{0.}});
            for (from, to, vel) in [
                ("X", "x", "vx"),
                ("Y", "y", "vy"),
                ("Z", "z", "vz"),
                ("yaw", "yaw", "angVelYaw"),
                ("pitch", "pitch", "angVelPitch"),
            ] {
                let d = n(&p[from]) - n(&prev[from]);
                pl[to] = p[from].clone();
                pl[vel] = json!(if !training && vel.starts_with("angVel") {
                    0.
                } else if from == "yaw" {
                    wrap(d) * 8.
                } else {
                    d * 8.
                });
            }
            players.push(pl)
        }
        let bomb = list.iter().any(|p| p["is_bomb_planted"] == true);
        if training {
            players.sort_by(|a, b| {
                s(&a["team"])
                    .cmp(s(&b["team"]))
                    .then_with(|| s(&a["steamid"]).cmp(s(&b["steamid"])))
            });
            let input = features(&players, bomb);
            if input.alive.iter().filter(|a| **a).count() < 2 {
                continue;
            }
            let mut y = [0; 10];
            for k in kills
                .iter()
                .filter(|k| int(&k["tick"]) > tick && int(&k["tick"]) <= tick + ahead)
            {
                if let Some(i) = players
                    .iter()
                    .take(10)
                    .position(|p| p["steamid"] == k["attacker_steamid"])
                {
                    if input.alive[i] {
                        y[i] = 1;
                        positives += 1
                    }
                }
            }
            frames
                .push(json!({"demo":file,"x":input.x,"team":input.team,"alive":input.alive,"y":y}))
        } else {
            let kill=kills.iter().find(|k|(int(&k["tick"])-tick).abs()<=4).map(|k|json!({"attackerSteamId":k["attacker_steamid"],"attackerName":k["attacker_name"],"victimName":k["user_name"],"weapon":k["weapon"]}));
            frames.push(json!({"source":format!("demo:{file}"),"scenario":"real_demo","map":header["map_name"],"round":3,"score":{"CT":1,"T":1},"bombPlanted":bomb,"isFreezePeriod":false,"roundPhase":"live","elapsedSec":(((tick-start)*10+32)/64)as f64/10.,"players":players,"recentKill":kill,"killFeed":[]}))
        }
    }
    let summary = json!({"file":file,"map":header["map_name"],"patch":header["patch_version"],"kills":kills.len(),"samples":frames.len(),"positivePlayers":positives});
    if frames.is_empty() {
        return Err("Demo 无有效采样帧".into());
    }
    Ok((frames, summary))
}
fn info(filename: &str, v: &V) -> V {
    json!({"filename":filename,"arch":v["arch"],"metadata":v["metadata"]})
}
fn model_ok(name: &str) -> bool {
    name.len() <= 185
        && name.ends_with(".json")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}
impl Director {
    fn checkpoints(&self) -> Vec<V> {
        let mut names = BTreeSet::new();
        for p in [&self.root, &self.assets] {
            for f in fs::read_dir(p.join("models/checkpoints"))
                .into_iter()
                .flatten()
                .flatten()
            {
                names.insert(f.file_name().to_string_lossy().to_string());
            }
        }
        if let Some(name) = self.controls["customModel"]["filename"].as_str() {
            names.insert(name.into());
        }
        names.into_iter().filter(|f|model_ok(f)).filter_map(|f|{
 let (v,p)=self.model_data(&f).ok()?;let m=&v["metadata"];Some(json!({"id":f,"filename":f,"name":m["name"].as_str().unwrap_or(&f),"hasPt":p.with_extension("pt").exists(),"trainedAt":s(&m["trained_at"]),"bestAuc":n(&m["best_auc"]),"top1Acc":n(&m["best_top1_acc"]),"top2Acc":n(&m["best_top2_acc"]),"samples":int(&m["samples"]),"demos":arr(&m["demos"]),"featureImportance":arr(&m["feature_importance"]),"history":arr(&m["history"]),"active":self.engine.info["filename"]==f}))
 }).collect()
    }
    fn model_data(&self, name: &str) -> Result<(V, PathBuf), String> {
        if !model_ok(name) {
            return Err("无效的模型名称".into());
        }
        let mut p = self.root.join("models/checkpoints").join(name);
        if !p.exists() {
            p = self.assets.join("models/checkpoints").join(name)
        }
        if !p.exists() && self.controls["customModel"]["filename"] == name {
            return Ok((self.controls["customModel"]["model"].clone(), p));
        }
        let m = fs::symlink_metadata(&p).map_err(err)?;
        if !m.is_file() || m.len() > 8 * 1024 * 1024 {
            return Err("模型文件无效".into());
        }
        Ok((read_json(&p), p))
    }
    fn load_model(&mut self, name: &str, persist: bool) -> Answer {
        let (mut v, path) = if !persist && self.controls["customModel"]["filename"] == name {
            (
                self.controls["customModel"]["model"].clone(),
                PathBuf::new(),
            )
        } else {
            self.model_data(name)?
        };
        if v["yuzibeiDual"].is_object() {
            let bundled = read_json(
                &self
                    .assets
                    .join("models/checkpoints/yuzi_dual_112_192.json"),
            );
            if ["format", "arch", "feature_names", "weights", "yuzibeiDual"]
                .iter()
                .any(|k| v[k] != bundled[k])
            {
                v["yuzibeiDual"] = V::Null
            }
        }
        let network = Network::new(&v)?;
        self.engine.reset();
        self.engine.network = Some(network);
        self.engine.info = info(name, &v);
        self.engine.failure.clear();
        if persist {
            if let Some(m) = v["metadata"].as_object_mut() {
                for k in ["demos", "demo_paths", "source_path"] {
                    m.remove(k);
                }
            }
            self.controls["customModel"] = if name == BASE && path.starts_with(&self.assets) {
                V::Null
            } else {
                json!({"filename":name,"model":v})
            };
            self.save();
            if self.clients > 0 {
                self.emit(
                    "models:updated",
                    json!({"active":self.engine.info,"checkpoints":self.checkpoints()}),
                )
            }
        }
        Ok(self.engine.info.clone())
    }
    pub(super) fn ensure_model(&mut self) {
        if self.engine.network.is_none() && self.engine.failure.is_empty() {
            let name = self.controls["customModel"]["filename"]
                .as_str()
                .unwrap_or(BASE)
                .to_owned();
            if let Err(e) = self.load_model(&name, false) {
                self.engine.failure = e.clone();
                self.engine.info = json!({"error":e})
            }
        }
    }
    pub(super) fn training_events(&mut self) {
        let Some(rx) = &self.trainer.rx else { return };
        let incoming = rx.try_iter().collect::<Vec<_>>();
        for event in incoming {
            if matches!(s(&event["event"]), "train_done" | "train_error") {
                self.trainer.rx = None;
            }
            if self.account != self.trainer.owner {
                continue;
            }
            if event["event"] == "train_done" {
                if let Some(name) = Path::new(s(&event["out_json"]))
                    .file_name()
                    .and_then(|s| s.to_str())
                {
                    if let Err(e) = self.load_model(name, true) {
                        self.emit(
                            "trainer:progress",
                            json!({"channel":"train","event":"train_error","message":e}),
                        );
                        continue;
                    }
                }
            }
            self.emit("trainer:progress", event)
        }
    }
    pub(super) fn models(&mut self, m: &str, p: &str, _q: &V, b: &V) -> Answer {
        match (m, p) {
            ("GET", "models") => {
                self.ensure_model();
                Ok(
                    json!({"active":self.engine.info,"checkpoints":self.checkpoints(),"github":{"upstream_ready":false,"checkpoints":[],"bundled":true},"training":self.trainer.rx.is_some(),"downloading":false}),
                )
            }
            ("POST", "models/load") => {
                Ok(json!({"ok":true,"active":self.load_model(s(&b["filename"]),true)?}))
            }
            ("POST", "models/github/download") => {
                Err("409:预训练模型已随安装包提供，可在本地检查点列表中使用。".into())
            }

            ("POST", "demos/train") => {
                if self.trainer.rx.is_some() {
                    return Err("当前正在训练 Demo 模型。".into());
                }
                let builtin = b["useBuiltInDataset"] == true;
                let paths = arr(&b["demoPaths"])
                    .iter()
                    .map(|p| PathBuf::from(s(p)))
                    .collect::<BTreeSet<_>>();
                if !builtin {
                    if !(1..=8).contains(&paths.len()) {
                        return Err("请选择 1 到 8 个本地 CS2 .dem 文件。".into());
                    }
                    for p in &paths {
                        valid_file(p)?;
                    }
                }
                let stamp = chrono::Utc::now().format("%Y-%m-%dT%H-%M-%S").to_string();
                let title = s(&b["modelName"]).trim();
                let name = if title.is_empty() {
                    format!("FluentKill-Custom-{stamp}")
                } else {
                    title.chars().take(80).collect()
                };
                let epochs = num(&b["epochs"], 24.);
                let lr = num(&b["lr"], 0.0015);
                let ahead = num(&b["lookaheadTicks"], 112.);
                if !(1.0..=100.).contains(&epochs)
                    || epochs.fract() != 0.
                    || !(0.000001..=0.05).contains(&lr)
                    || !(16.0..=320.).contains(&ahead)
                    || ahead.fract() != 0.
                {
                    return Err("训练参数超出允许范围。".into());
                }
                let (tx, rx) = channel();
                let options = Training {
                    builtin,
                    paths,
                    epochs: epochs as usize,
                    lr,
                    ahead: ahead as i64,
                    name: name.clone(),
                    assets: self.assets.clone(),
                    out: self.root.join(format!(
                        "models/checkpoints/custom_{stamp}_{}.json",
                        Uuid::new_v4()
                    )),
                };
                std::thread::Builder::new()
                    .name("observer-training".into())
                    .stack_size(8 * 1024 * 1024)
                    .spawn(move || {
                        let result = std::panic::catch_unwind(|| options.run(&tx))
                            .unwrap_or_else(|_| Err("Demo 解析或训练失败".into()));
                        if let Err(msg) = result {
                            send(&tx, json!({"event":"train_error","message":msg}))
                        }
                    })
                    .map_err(err)?;
                self.trainer.owner = self.account.clone();
                self.trainer.rx = Some(rx);
                Ok(json!({"started":true,"modelName":name}))
            }
            _ => Err("未知模型操作".into()),
        }
    }
}

struct Training {
    builtin: bool,
    paths: BTreeSet<PathBuf>,
    epochs: usize,
    lr: f64,
    ahead: i64,
    name: String,
    assets: PathBuf,
    out: PathBuf,
}
fn send(tx: &Sender<V>, mut event: V) {
    event["channel"] = json!("train");
    let _ = tx.send(event);
}
type Sample = (Vec<f64>, f64);
type Row = Vec<Sample>;
fn round(v: f64) -> f64 {
    (v * 1e4).round() / 1e4
}
fn loss(z: f64, y: f64, w: f64) -> f64 {
    (z.max(0.) - y * z + (-z.abs()).exp().ln_1p()) * w
}
fn evaluate(rows: &[Row], a: &Linear, b: &Linear, w: f64) -> V {
    let mut total = 0.;
    let mut scores = vec![];
    let (mut top1, mut top2, mut count) = (0., 0., 0f64);
    for row in rows {
        let mut ranked = vec![];
        for (x, y) in row {
            let h = a.apply(x).into_iter().map(gelu).collect::<Vec<_>>();
            let z = b.apply(&h)[0];
            total += loss(z, *y, if *y > 0. { w } else { 1. });
            ranked.push((sig(z), *y))
        }
        ranked.sort_by(|a, b| b.0.total_cmp(&a.0));
        if ranked.iter().any(|r| r.1 > 0.) {
            count += 1.;
            top1 += ranked[0].1;
            top2 += ranked[0].1.max(ranked[1].1)
        }
        scores.extend(ranked)
    }
    scores.sort_by(|a, b| a.0.total_cmp(&b.0));
    let (mut pos, mut rank, mut i) = (0., 0., 0);
    while i < scores.len() {
        let mut j = i + 1;
        while j < scores.len() && scores[j].0 == scores[i].0 {
            j += 1
        }
        let r = (i + j + 1) as f64 / 2.;
        for score in &scores[i..j] {
            pos += score.1;
            rank += r * score.1
        }
        i = j
    }
    let neg = scores.len() as f64 - pos;
    let auc = if pos * neg > 0. {
        (rank - pos * (pos + 1.) / 2.) / (pos * neg)
    } else {
        0.5
    };
    json!({"val_loss":round(total/scores.len().max(1)as f64),"val_auc":round(auc),"top1_acc":round(top1/count.max(1.)),"top2_acc":round(top2/count.max(1.))})
}
struct Adam {
    m: Vec<f64>,
    v: Vec<f64>,
    g: Vec<f64>,
}
impl Adam {
    fn new(size: usize) -> Self {
        Self {
            m: vec![0.; size],
            v: vec![0.; size],
            g: vec![0.; size],
        }
    }
    fn update(&mut self, a: &mut Linear, b: &mut Linear, step: i32, rate: f64, size: usize) {
        let cm = 1. - 0.9_f64.powi(step);
        let cv = 1. - 0.999_f64.powi(step);
        for (i, p) in
            a.w.iter_mut()
                .flatten()
                .chain(a.b.iter_mut())
                .chain(b.w.iter_mut().flatten())
                .chain(b.b.iter_mut())
                .enumerate()
        {
            let g = (self.g[i] / size as f64).clamp(-1., 1.);
            self.m[i] = self.m[i] * 0.9 + 0.1 * g;
            self.v[i] = self.v[i] * 0.999 + 0.001 * g * g;
            *p -= rate * self.m[i] / cm / ((self.v[i] / cv).sqrt() + 1e-8);
            self.g[i] = 0.
        }
    }
}
impl Training {
    fn run(&self, tx: &Sender<V>) -> Result<(), String> {
        let start = Instant::now();
        send(
            tx,
            json!({"event":"extract_start","message":if self.builtin{"载入内置训练数据…"}else{"开始解析本地 Demo…"}}),
        );
        let (mut samples, mut demos) = (vec![], vec![]);
        if self.builtin {
            let mut v = read_json(&self.assets.join("data/datasets/default_pro_dataset.json"));
            if v["numFeatures"] != 20 || v["maxPlayers"] != 10 {
                return Err("训练数据与内置模型格式不匹配。".into());
            }
            demos = arr(&v["demos"]).to_vec();
            for i in 0..arr(&v["X"]).len() {
                samples.push(json!({"x":v["X"][i].take(),"team":v["team"][i].take(),"alive":v["alive"][i].take(),"y":v["y"][i].take(),"demo":v["meta"][i]["demo"]}));
            }
        } else {
            for (i, p) in self.paths.iter().enumerate() {
                send(
                    tx,
                    json!({"event":"extract_progress","stage":"parse","demoIndex":i,"totalDemos":self.paths.len(),"file":p.file_name().unwrap().to_string_lossy(),"message":format!("正在解析 Demo {}/{}",i+1,self.paths.len())}),
                );
                let (frames, summary) = demo(p, true, self.ahead)?;
                samples.extend(frames);
                demos.push(summary)
            }
        }
        let count = samples.len();
        send(
            tx,
            json!({"event":"extract_done","samples":count,"demos":demos}),
        );
        let mut groups = BTreeMap::new();
        for v in &samples {
            *groups.entry(s(&v["demo"]).to_owned()).or_insert(0usize) += 1
        }
        let holdout = if groups.len() > 1 {
            groups
                .iter()
                .min_by_key(|(_, v)| v.abs_diff(count / 5))
                .map(|(k, _)| k.clone())
        } else {
            None
        };
        let mut raw = read_json(&self.assets.join("models/checkpoints").join(BASE));
        let net = Network::new(&raw)?;
        let (mut a, mut b) = net.head();
        let mut train = vec![];
        let mut test = vec![];
        let mut train_rows = 0;
        for (i, v) in samples.into_iter().enumerate() {
            if i % 100 == 0 {
                send(
                    tx,
                    json!({"event":"encode_progress","processed":i,"total":count}),
                )
            }
            let x = arr(&v["x"]).iter().map(n).collect::<Vec<_>>();
            let alive = arr(&v["alive"])
                .iter()
                .map(|a| a == true || a == 1)
                .collect::<Vec<_>>();
            let team = arr(&v["team"])
                .iter()
                .map(|a| int(a) as usize)
                .collect::<Vec<_>>();
            if x.len() != 200 || alive.len() != 10 || team.len() != 10 {
                continue;
            }
            let encoded = net.encode(&x, &team, &alive);
            let players = encoded
                .into_iter()
                .enumerate()
                .filter(|(i, _)| alive[*i])
                .map(|(i, x)| (x, n(&v["y"][i])))
                .collect::<Vec<_>>();
            if players.len() < 2 {
                continue;
            }
            if holdout
                .as_ref()
                .map_or(i >= count * 4 / 5, |key| key == s(&v["demo"]))
            {
                test.push(players)
            } else {
                train.extend(players);
                train_rows += 1
            }
        }
        let pos = train.iter().filter(|p| p.1 > 0.).count();
        if test.is_empty() || pos == 0 || pos == train.len() {
            return Err("录像需包含不同回合的有效击杀与非击杀样本。".into());
        }
        let weight = (0.45 * (train.len() - pos) as f64 / pos as f64).clamp(1.5, 8.);
        send(
            tx,
            json!({"event":"train_init","samples":count,"train_samples":train_rows,"val_samples":test.len(),"positive_labels":pos,"pos_weight":round(weight),"device":"cpu","demos":demos}),
        );
        let baseline = evaluate(&test, &a, &b, weight);
        let mut best = V::Null;
        let mut history = vec![];
        let mut seed = 42u32;
        let mut step = 0;
        let m = a.b.len();
        let d = a.w[0].len();
        let first_bias = m * d;
        let second_bias = first_bias + 2 * m;
        let mut adam = Adam::new(second_bias + 1);
        for epoch in 1..=self.epochs {
            for i in (1..train.len()).rev() {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                train.swap(i, seed as usize % (i + 1))
            }
            let mut train_loss = 0.;
            for batch in train.chunks(128) {
                for (x, y) in batch {
                    let logits = a.apply(x);
                    let hidden = logits.iter().copied().map(gelu).collect::<Vec<_>>();
                    let z = b.apply(&hidden)[0];
                    let w = if *y > 0. { weight } else { 1. };
                    let grad = (sig(z) - y) * w;
                    train_loss += loss(z, *y, w);
                    adam.g[second_bias] += grad;
                    for j in 0..m {
                        adam.g[first_bias + m + j] += grad * hidden[j];
                        let g = grad * b.w[0][j] * derivative(logits[j]);
                        adam.g[first_bias + j] += g;
                        for (slot, v) in adam.g[j * d..j * d + d].iter_mut().zip(x) {
                            *slot += g * v
                        }
                    }
                }
                step += 1;
                let rate = self.lr
                    * (1. + (std::f64::consts::PI * (epoch - 1) as f64 / self.epochs as f64).cos())
                    / 2.;
                adam.update(&mut a, &mut b, step, rate, batch.len());
            }
            let row = merge(
                evaluate(&test, &a, &b, weight),
                &json!({"epoch":epoch,"train_loss":round(train_loss/train.len()as f64)}),
            );
            if best.is_null()
                || n(&row["val_auc"]) > n(&best["val_auc"])
                || row["val_auc"] == best["val_auc"] && n(&row["val_loss"]) <= n(&best["val_loss"])
            {
                best = row.clone();
                raw["weights"]["head_fc1"] = json!(a);
                raw["weights"]["head_fc2"] = json!(b)
            }
            history.push(row.clone());
            send(
                tx,
                merge(row, &json!({"event":"epoch","total_epochs":self.epochs})),
            )
        }
        let metadata = json!({"name":self.name,"trained_at":chrono::Utc::now().to_rfc3339(),"duration_sec":round(start.elapsed().as_secs_f64()),"samples":count,"demos":demos,"best_auc":best["val_auc"],"best_top1_acc":best["top1_acc"],"best_top2_acc":best["top2_acc"],"epochs":self.epochs,"history":history,"training_backend":"rust-transformer-head","baseline_auc":baseline["val_auc"],"improved_over_builtin":n(&best["val_auc"])>n(&baseline["val_auc"])||best["val_auc"]==baseline["val_auc"]&&n(&best["val_loss"])<=n(&baseline["val_loss"])});
        raw["metadata"] = metadata.clone();
        fs::create_dir_all(self.out.parent().unwrap()).map_err(err)?;
        let tmp = self.out.with_extension("tmp");
        let result = fs::write(&tmp, serde_json::to_vec(&raw).map_err(err)?)
            .and_then(|_| fs::rename(&tmp, &self.out));
        if let Err(e) = result {
            let _ = fs::remove_file(&tmp);
            return Err(err(e));
        }
        send(
            tx,
            json!({"event":"train_done","out_json":self.out,"metadata":metadata}),
        );
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires DEMOPARSER_TEST_DEMO"]
    fn real_demo() {
        let p = PathBuf::from(std::env::var_os("DEMOPARSER_TEST_DEMO").unwrap());
        let (frames, v) = demo(&p, false, 112).unwrap();
        eprintln!("{} {} {}", frames.len(), v, frames[0]["players"][0]);
        assert!(!frames.is_empty());
        assert!(arr(&frames[0]["players"]).len() >= 4);
        let (frames, v) = demo(&p, true, 112).unwrap();
        eprintln!("{}", v);
        assert!(int(&v["positivePlayers"]) > 0);
        assert!(frames.len() > 20);
    }
    #[test]
    #[ignore = "CPU integration"]
    fn builtin_training() {
        let (tx, rx) = channel();
        let root = std::env::current_dir()
            .unwrap()
            .join(format!("director-train-{}", Uuid::new_v4()));
        let out = root.join("checkpoint.json");
        let options = Training {
            builtin: true,
            paths: Default::default(),
            epochs: 1,
            lr: 0.0015,
            ahead: 112,
            name: "test".into(),
            assets: resources(),
            out: out.clone(),
        };
        options.run(&tx).unwrap();
        let result = read_json(&out);
        assert!(Network::new(&result).is_ok());
        assert_eq!(result["metadata"]["samples"], 1347);
        eprintln!("{}", result["metadata"]["history"]);
        assert_eq!(rx.try_iter().last().unwrap()["event"], "train_done");
        fs::remove_dir_all(root).unwrap()
    }
}

#[cfg(test)]
#[test]
#[ignore = "JS parity oracle and real CS2 Demo fixture"]
fn demo_parity() {
    use std::{
        io::Write,
        os::windows::process::CommandExt,
        process::{Command, Stdio},
    };
    let path = PathBuf::from(std::env::var_os("DEMOPARSER_TEST_DEMO").unwrap());
    let (frames, _) = demo(&path, false, 112).unwrap();
    let step = 63;
    let library = read_json(&resources().join("data/cinematics.json"));
    let zones = arr(&library["cinematics"]);
    let settings = merge(library["settings"].clone(), &json!({"enabled":true}));
    let strategy = merge(
        DEFAULTS["strategy"].clone(),
        &json!({"autoSwitchEnabled":true}),
    );
    for file in [BASE, "yuzi_dual_112_192.json"] {
        let base = resources().ancestors().nth(3).unwrap().to_path_buf();
        let mut child = Command::new("node")
            .creation_flags(0x08000000)
            .arg("tools/director-parity.mjs")
            .current_dir(&base)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(
                &serde_json::to_vec(&json!({"frames":frames,"model":file,"step":step,"demo":path}))
                    .unwrap(),
            )
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        let gold: V = serde_json::from_slice(&output.stdout).unwrap();
        let mut engine = policy::Predictor::default();
        engine.network = Some(
            Network::new(&read_json(
                &resources().join("models/checkpoints").join(file),
            ))
            .unwrap(),
        );
        let mut cine = cinematic::Cinema::default();
        let mut elapsed = vec![];
        let mut issues = [0; 4];
        for (i, frame) in frames.iter().enumerate() {
            let oracle = &gold["values"][i];
            let time = 1800000000000 + i as i64 * step;
            let started = Instant::now();
            let result = engine.evaluate(frame, &strategy, time);
            let c = cine.evaluate(frame, &result, zones, &settings, time, false, &V::Null);
            elapsed.push(started.elapsed().as_secs_f64() * 1000.);
            if oracle["id"] != result["observed"]["steamid"] {
                issues[0] += 1
            }
            if oracle["reason"] != result["observed"]["reason"] {
                if issues[1] < 5 {
                    eprintln!(
                        "frame {i} expected {} got {}",
                        oracle["reason"], result["observed"]["reason"]
                    )
                }
                issues[1] += 1
            }
            if (n(&oracle["prob"]) - n(&result["maxKillProb"])).abs() > 1e-8
                || (n(&oracle["raw"]) - n(&result["maxRawProb"])).abs() > 1e-8
            {
                if issues[2] < 8 {
                    eprintln!(
                        "frame {} expected {}/{} got {}/{}",
                        i,
                        oracle["prob"],
                        oracle["raw"],
                        result["maxKillProb"],
                        result["maxRawProb"]
                    )
                }
                issues[2] += 1
            }
            if oracle["cinematic"] != c["activePlayback"]["zoneId"] {
                issues[3] += 1
            }
        }
        elapsed.sort_by(f64::total_cmp);
        eprintln!("{} {} frames, mismatches [target,reason,probability,cinematic] {:?}. median/p95 JS {:.3}/{:.3}ms Rust {:.3}/{:.3}ms",file,frames.len(),issues,n(&gold["median"]),n(&gold["p95"]),elapsed[elapsed.len()/2],elapsed[elapsed.len()*95/100]);
        assert_eq!(issues, [0; 4])
    }
}

/// Never hold the director mutex during Steam discovery or Demo parsing. The game
/// ticker and the websocket handler can continue to process live telemetry.
pub fn request(
    director: &std::sync::Mutex<Director>,
    method: &str,
    path: &str,
    query: &V,
    body: &V,
    bytes: &[u8],
) -> Option<Answer> {
    let get = || director.lock().unwrap_or_else(|p| p.into_inner());
    if matches!(
        (method, path),
        ("GET", "/api/observer/demos") | ("POST", "/api/observer/demos/replay")
    ) {
        return Some((|| {
            let (root, owner, listed, serial) = {
                let d = get();
                (
                    d.root.clone(),
                    d.account.clone(),
                    d.trainer.demos.clone(),
                    d.trainer.busy.clone(),
                )
            };
            let _permit = serial
                .try_lock()
                .map_err(|_| "409:正在读取其他录像，请稍后重试")?;
            let demos = if query["refresh"] == "1" || listed.is_none() {
                scan(&root)
            } else {
                listed.unwrap()
            };
            let mut d = get();
            if owner != d.account {
                return Err("409:录像所属账号已变化".into());
            }
            d.trainer.demos = Some(demos);
            if method == "GET" {
                return Ok(json!({"demos":d.trainer.demos,"training":d.trainer.rx.is_some()}));
            }
            let file = s(&body["demoPath"]);
            if !d
                .trainer
                .demos
                .as_ref()
                .unwrap()
                .iter()
                .any(|v| v["path"] == file)
            {
                return Err("所选录像不可用，请刷新 Demo 列表。".into());
            }
            drop(d);
            let path = PathBuf::from(file);
            let (frames, summary) = std::thread::Builder::new()
                .stack_size(8 * 1024 * 1024)
                .spawn(move || demo(&path, false, 112))
                .map_err(err)?
                .join()
                .map_err(|_| "Demo 解析中断")??;
            let mut d = get();
            if owner != d.account {
                return Err("409:录像所属账号已变化".into());
            }
            d.trainer.frames = frames;
            d.trainer.index = 0;
            d.set_mode("demo_replay");
            Ok(
                json!({"ok":true,"map":summary["map"],"framesCount":d.trainer.frames.len(),"demoName":summary["file"]}),
            )
        })());
    }
    get().request(method, path, query, body, bytes)
}
