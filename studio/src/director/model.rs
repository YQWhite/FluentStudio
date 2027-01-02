//! Checkpoint inference. Keep f32 rounding at the Float32Array boundaries of the original encoder.
use super::*;
use serde::{Deserialize, Serialize};
pub(super) fn utility(w: &str, kind: &str) -> Option<(&'static str, &'static str, f64)> {
    let w = w.to_lowercase();
    let test = |words: &[&str]| words.iter().any(|s| w.contains(s));
    if w.contains("c4") || kind.eq_ignore_ascii_case("c4") {
        None
    } else if w.contains("smoke") {
        Some(("smoke", "烟雾弹", 1.))
    } else if test(&["molotov", "incgrenade", "incendiary"]) {
        Some(("molotov", "燃烧弹", 0.95))
    } else if w.contains("flash") {
        Some(("flash", "闪光弹", 0.88))
    } else if test(&["hegrenade", "he grenade", "he_grenade"]) {
        Some(("he", "高爆雷", 0.85))
    } else if w.contains("decoy") {
        Some(("decoy", "诱饵弹", 0.35))
    } else if w.contains("grenade") || kind.eq_ignore_ascii_case("grenade") {
        Some(("he", "道具", 0.85))
    } else {
        None
    }
}
pub(super) fn gun(w: &str, kind: &str) -> bool {
    let clean = w.to_lowercase();
    !matches!(kind.to_lowercase().as_str(), "knife" | "c4" | "grenade")
        && utility(&clean, kind).is_none()
        && ![
            "knife",
            "bayonet",
            "karambit",
            "butterfly",
            "fists",
            "melee",
            "c4",
        ]
        .iter()
        .any(|k| clean.contains(k))
}
fn tier(w: &str) -> f64 {
    let w = w.to_lowercase();
    match w.trim() {
        "" => 0.15,
        "awp" | "weapon_awp" => 1.,
        "ssg08" | "weapon_ssg08" => 0.78,
        "scar20" | "g3sg1" | "m4a1" | "m4a4" | "weapon_m4a1" => 0.85,
        "ak47" | "ak-47" | "weapon_ak47" => 0.9,
        "sg556" | "sg 553" | "m4a1_silencer" | "m4a1-s" | "weapon_m4a1_silencer" => 0.86,
        "aug" => 0.82,
        "famas" | "deagle" | "desert eagle" | "weapon_deagle" => 0.72,
        "galilar" | "galil ar" => 0.74,
        "mp9" => 0.65,
        "mac10" | "mac-10" => 0.63,
        "mp7" | "p90" => 0.62,
        "ump45" | "nova" => 0.58,
        "xm1014" => 0.66,
        "mag7" => 0.64,
        "usp_silencer" | "usp-s" => 0.5,
        "glock" => 0.46,
        "p250" => 0.52,
        "fiveseven" | "five-seven" => 0.55,
        "tec9" | "tec-9" => 0.56,
        "cz75a" => 0.54,
        "elite" => 0.48,
        w if w.contains("awp") => 1.,
        w if w.contains("ak") => 0.9,
        w if w.contains("m4") => 0.85,
        w if w.contains("eagle") => 0.72,
        w if ["knife", "bayonet", "karambit", "butterfly"]
            .iter()
            .any(|k| w.contains(k)) =>
        {
            0.08
        }
        w if utility(w, "").is_some() || w.contains("c4") => 0.05,
        _ => 0.45,
    }
}
fn unit(v: f64) -> f64 {
    v.clamp(0., 1.)
}
fn f(v: f64) -> f64 {
    v as f32 as f64
}
fn forward(p: &V) -> [f64; 3] {
    let (a, b) = n(&p["pitch"]).to_radians().sin_cos();
    let (c, d) = n(&p["yaw"]).to_radians().sin_cos();
    [b * d, b * c, -a]
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub(super) struct Features {
    pub x: Vec<f64>,
    pub team: Vec<usize>,
    pub alive: Vec<bool>,
    pub nearest: Vec<Option<usize>>,
    pub dist: Vec<f64>,
}
pub(super) fn features(ps: &[V], bomb: bool) -> Features {
    let mut x = vec![0.; 200];
    let mut team = vec![2; 10];
    let mut alive = vec![false; 10];
    let mut nearest = vec![None; 10];
    let mut dist = vec![1e9; 10];
    let mut aim = [[0.; 3]; 10];
    let mut counts = [0i32; 3];
    for (i, p) in ps.iter().take(10).enumerate() {
        team[i] = match s(&p["team"]) {
            "CT" => 0,
            "T" => 1,
            _ => 2,
        };
        alive[i] = team[i] != 2 && p["alive"] != false && n(&p["health"]) > 0.;
        if alive[i] {
            aim[i] = forward(p);
            counts[team[i]] += 1
        }
    }
    let non_gun = |p: &V, d: f64| {
        let (w, k) = (s(&p["weapon"]), s(&p["weaponType"]));
        utility(w, k).is_some() || w.contains("c4") || !gun(w, k) && d > 220.
    };
    for (i, p) in ps.iter().take(10).enumerate() {
        if !alive[i] {
            continue;
        }
        let (mut best, mut align, mut duel, mut d1, mut d2, mut ally, mut close, mut count) =
            (-1f64, 0f64, 0f64, 1e9_f64, 1e9_f64, 1e9_f64, 0., 0f64);
        for (j, q) in ps.iter().take(10).enumerate() {
            if i == j || !alive[j] {
                continue;
            }
            let delta = ["x", "y", "z"].map(|k| n(&q[k]) - n(&p[k]));
            let d = dot(delta, delta).sqrt() + 1e-6;
            if team[i] == team[j] {
                ally = ally.min(d);
                continue;
            }
            let u = delta.map(|v| v / d);
            let cos = dot(aim[i], u).clamp(-1., 1.);
            let ang = cos.acos().to_degrees();
            let a = (-(ang / 18.).powi(2)).exp();
            let back = (-dot(aim[j], u)).clamp(-1., 1.).acos().to_degrees();
            let b = (-(back / 20.).powi(2)).exp();
            duel =
                duel.max((a * b).sqrt() / (1. + d / 1400.) * if non_gun(q, d) { 0.15 } else { 1. });
            best = best.max(cos);
            align = align.max(a);
            if ang < 25. {
                count += 1.
            }
            if d < d1 {
                d2 = d1;
                d1 = d;
                nearest[i] = Some(j);
                close = dot(["vx", "vy", "vz"].map(|k| n(&p[k]) - n(&q[k])), u)
            } else {
                d2 = d2.min(d)
            }
        }
        dist[i] = d1;
        let ng = non_gun(p, d1);
        if ng {
            align *= 0.25;
            duel *= 0.2
        }
        let gate = if ng {
            0.
        } else {
            unit(1. - (d1 - 950.).max(0.) / 850.) * unit((best - 0.5) / 0.4)
        };
        let inverse = |d, scale| if d < 1e8 { 1. / (1. + d / scale) } else { 0. };
        let velocity = ["vx", "vy", "vz"].map(|k| n(&p[k]));
        let near = nearest[i].map(|j| &ps[j]);
        let row = [
            (best + 1.) * 0.5,
            align,
            inverse(d1, 600.),
            inverse(d2, 600.),
            (close / 250.).clamp(-1., 1.) * 0.5 + 0.5,
            count.min(3.) / 3.,
            unit(duel * 1.4),
            unit(dot(velocity, velocity).sqrt() / 260.),
            unit(n(&p["angVelYaw"]).abs() / 180.) * (0.25 + 0.75 * gate),
            unit(n(&p["angVelPitch"]).abs() / 90.) * gate,
            unit(n(&p["health"]) / 100.),
            unit(n(&p["armor"]) / 100.),
            tier(s(&p["weapon"])),
            if p["scoped"] == true { 1. } else { 0. },
            1. - unit(n(&p["flash"]) / 3.),
            near.map_or(0., |q| unit(n(&q["flash"]) / 3.)),
            near.map_or(0.5, |q| {
                ((n(&p["z"]) - n(&q["z"])) / 250.).clamp(-1., 1.) * 0.5 + 0.5
            }),
            inverse(ally, 500.),
            unit((counts[team[i]] - counts[1 - team[i]]) as f64 / 10. + 0.5),
            if bomb { 1. } else { 0. },
        ];
        x[i * 20..i * 20 + 20].copy_from_slice(&row.map(f))
    }
    Features {
        x,
        team,
        alive,
        nearest,
        dist,
    }
}
#[derive(Deserialize, Serialize, Clone)]
pub(super) struct Linear {
    pub w: Vec<Vec<f64>>,
    pub b: Vec<f64>,
}
#[derive(Deserialize)]
struct Norm {
    w: Vec<f64>,
    b: Vec<f64>,
}
#[derive(Deserialize)]
struct Block {
    norm1: Norm,
    norm2: Norm,
    q_proj: Linear,
    k_proj: Linear,
    v_proj: Linear,
    out_proj: Linear,
    ff1: Linear,
    ff2: Linear,
}
#[derive(Deserialize)]
struct Weights {
    in_proj: Linear,
    team_emb: Vec<Vec<f64>>,
    in_norm: Norm,
    blocks: Vec<Block>,
    head_fc1: Linear,
    head_fc2: Linear,
}
pub(super) struct Network {
    weights: Weights,
    heads: usize,
    dual: Option<Dual>,
}
pub(super) fn sig(x: f64) -> f64 {
    1. / (1. + (-x).exp())
}
fn erf(x: f64) -> f64 {
    let t = 1. / (1. + 0.3275911 * x.abs());
    x.signum()
        * (1.
            - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t
                + 0.254829592)
                * t
                * (-x * x).exp())
}
pub(super) fn gelu(x: f64) -> f64 {
    f(0.5 * x * (1. + erf(x * std::f64::consts::FRAC_1_SQRT_2)))
}
pub(super) fn derivative(x: f64) -> f64 {
    0.5 * (1. + erf(x * std::f64::consts::FRAC_1_SQRT_2))
        + x * (-x * x / 2.).exp() / (2. * std::f64::consts::PI).sqrt()
}
impl Linear {
    fn valid(&self, x: usize, y: usize) -> bool {
        self.b.len() == y && self.w.len() == y && self.w.iter().all(|r| r.len() == x)
    }
    pub fn apply(&self, x: &[f64]) -> Vec<f64> {
        self.w
            .iter()
            .zip(&self.b)
            .map(|(w, &b)| f(w.iter().zip(x).fold(b, |acc, (&a, &b)| acc + a * b)))
            .collect()
    }
}
impl Norm {
    fn valid(&self, x: usize) -> bool {
        self.w.len() == x && self.b.len() == x
    }
    fn apply(&self, x: &[f64]) -> Vec<f64> {
        let d = x.len() as f64;
        let mean = x.iter().sum::<f64>() / d;
        let inv = (x.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / d + 1e-5)
            .sqrt()
            .recip();
        x.iter()
            .enumerate()
            .map(|(i, v)| f((v - mean) * inv * self.w[i] + self.b[i]))
            .collect()
    }
}
impl Network {
    pub fn new(v: &V) -> Result<Self, String> {
        let a = &v["arch"];
        let d = int(&a["d_model"]) as usize;
        let h = int(&a["nhead"]) as usize;
        let ff = int(&a["d_ff"]) as usize;
        let w = Weights::deserialize(&v["weights"]).map_err(err)?;
        let out = w.head_fc1.b.len();
        if v["format"] != "fluent-kill-transformer-v1"
            || a["num_features"] != 20
            || ![d, h, ff, out].iter().all(|x| (1..=256).contains(x))
            || d % h != 0
            || !(1..=12).contains(&w.blocks.len())
            || w.blocks.len() != int(&a["num_layers"]) as usize
            || !w.in_proj.valid(20, d)
            || !w.in_norm.valid(d)
            || w.team_emb.len() != 3
            || w.team_emb.iter().any(|r| r.len() != d)
            || !w.head_fc1.valid(d, out)
            || !w.head_fc2.valid(out, 1)
            || !w.blocks.iter().all(|b| {
                b.norm1.valid(d)
                    && b.norm2.valid(d)
                    && [&b.q_proj, &b.k_proj, &b.v_proj, &b.out_proj]
                        .iter()
                        .all(|p| p.valid(d, d))
                    && b.ff1.valid(d, ff)
                    && b.ff2.valid(ff, d)
            })
        {
            return Err("模型维度或格式错误".into());
        }
        Ok(Self {
            weights: w,
            heads: h,
            dual: Dual::read(&v["yuzibeiDual"]),
        })
    }
    pub fn head(&self) -> (Linear, Linear) {
        (self.weights.head_fc1.clone(), self.weights.head_fc2.clone())
    }
    pub fn dual(&self) -> bool {
        self.dual.is_some()
    }
    pub fn encode(&self, x: &[f64], teams: &[usize], alive: &[bool]) -> Vec<Vec<f64>> {
        let w = &self.weights;
        let d = w.in_proj.b.len();
        let width = d / self.heads;
        let mut hidden = vec![vec![]; 10];
        let rows = (0..10).filter(|&i| alive[i]).collect::<Vec<_>>();
        for &i in &rows {
            let mut projection = w.in_proj.apply(&x[i * 20..i * 20 + 20]);
            for (a, b) in projection.iter_mut().zip(&w.team_emb[teams[i].min(2)]) {
                *a = f(*a + b)
            }
            hidden[i] = w.in_norm.apply(&projection).into_iter().map(gelu).collect()
        }
        for b in &w.blocks {
            let mut qkv = vec![None; 10];
            for &i in &rows {
                let norm = b.norm1.apply(&hidden[i]);
                qkv[i] = Some((
                    b.q_proj.apply(&norm),
                    b.k_proj.apply(&norm),
                    b.v_proj.apply(&norm),
                ))
            }
            for &i in &rows {
                let mut ctx = vec![0.; d];
                let q = &qkv[i].as_ref().unwrap().0;
                for start in (0..d).step_by(width) {
                    let mut scores = [0.; 10];
                    let mut high = -1e9f64;
                    for &j in &rows {
                        let k = &qkv[j].as_ref().unwrap().1;
                        scores[j] = f((start..start + width).map(|a| q[a] * k[a]).sum::<f64>()
                            / (width as f64).sqrt());
                        high = high.max(scores[j]);
                    }
                    let mut sum = 0.;
                    for &j in &rows {
                        let e = (scores[j] - high).exp();
                        scores[j] = f(e);
                        sum += e
                    }
                    for &j in &rows {
                        let val = &qkv[j].as_ref().unwrap().2;
                        let coef = scores[j] * sum.recip();
                        for a in start..start + width {
                            ctx[a] += coef * val[a]
                        }
                    }
                }
                for c in &mut ctx {
                    *c = f(*c)
                }
                for (a, b) in hidden[i].iter_mut().zip(b.out_proj.apply(&ctx)) {
                    *a = f(*a + b)
                }
                let ff = b
                    .ff1
                    .apply(&b.norm2.apply(&hidden[i]))
                    .into_iter()
                    .map(gelu)
                    .collect::<Vec<_>>();
                for (a, b) in hidden[i].iter_mut().zip(b.ff2.apply(&ff)) {
                    *a = f(*a + b)
                }
            }
        }
        hidden
    }
    pub fn predict(&self, input: &Features) -> Vec<f64> {
        self.encode(&input.x, &input.team, &input.alive)
            .iter()
            .map(|row| {
                if row.is_empty() {
                    0.
                } else {
                    let x = self
                        .weights
                        .head_fc1
                        .apply(row)
                        .into_iter()
                        .map(gelu)
                        .collect::<Vec<_>>();
                    f(sig(self.weights.head_fc2.apply(&x)[0]))
                }
            })
            .collect()
    }
}

static ITEMS: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("items.json")).unwrap());
fn item(raw: &str) -> (f64, f64, bool) {
    let table = &*ITEMS;
    let aliases = table["WEAPON_GSI_NAMES"].as_object().unwrap();
    let types = table["WEAPON_TYPES"].as_object().unwrap();
    let slug = |key: &str| format!("weapon_{}", key.to_lowercase().replace(['-', ' '], "_"));
    let name = aliases
        .iter()
        .find(|(_, v)| **v == raw)
        .map(|(k, _)| k.as_str())
        .or_else(|| types.keys().find(|k| slug(k) == raw).map(String::as_str))
        .unwrap_or(raw);
    let low = name.to_lowercase();
    let check = |parts: &[&str]| parts.iter().any(|p| low.contains(p));
    let kind = if check(&[
        "knife",
        "bayonet",
        "karambit",
        "talon",
        "kukri",
        "stiletto",
        "ursus",
        "navaja",
        "falchion",
        "bowie",
        "huntsman",
        "butterfly",
        "skeleton",
        "nomad",
        "paracord",
        "survival",
        "classic",
        "shadow daggers",
    ]) {
        "Knife"
    } else if check(&[
        "grenade",
        "flash",
        "smoke",
        "molotov",
        "incendiary",
        "decoy",
        "he ",
    ]) {
        "Grenade"
    } else {
        types
            .iter()
            .find(|(k, _)| low.contains(&k.to_lowercase()))
            .map(|(_, v)| s(v))
            .unwrap_or("Rifle")
    };
    let key = aliases
        .get(name)
        .map(|v| s(v).to_owned())
        .unwrap_or_else(|| slug(name));
    let ready = !arr(&table["UTILITY_TYPES"]).iter().any(|v| v == kind)
        && !["weapon_knife", "weapon_c4", "weapon_taser"]
            .iter()
            .any(|p| key.starts_with(p));
    let power = num(
        &table["NAME_POWER"][&key],
        num(&table["TYPE_POWER"][kind], 5.),
    );
    let range = num(
        &table["NAME_RANGE"][&key],
        num(&table["TYPE_RANGE"][kind], 900.),
    );
    (
        power,
        (if ready { range } else { range.min(400.) }).max(250.),
        ready,
    )
}
#[derive(Default)]
pub(super) struct Recent {
    events: Vec<(i64, String, String, bool)>,
    hp: HashMap<String, f64>,
    last: i64,
    cache: HashMap<String, (f64, f64, bool)>,
}
impl Recent {
    fn update(&mut self, frame: &V, time: i64, ps: &[V], input: &Features) -> [[f64; 5]; 10] {
        let tick = if frame["tick"].is_number() {
            int(&frame["tick"])
        } else if s(&frame["source"]).starts_with("demo:") {
            (64. * n(&frame["elapsedSec"])).round() as i64
        } else {
            (time as f64 * 0.064).round() as i64
        };
        if tick < self.last || tick - self.last > 102 {
            self.events.clear();
            self.hp.clear()
        }
        self.last = tick;
        self.events.retain(|e| tick - e.0 <= 102);
        let ids = ps.iter().map(|p| s(&p["steamid"])).collect::<Vec<_>>();
        for (event, death) in [(&frame["recentHurt"], false), (&frame["recentKill"], true)] {
            if event.is_object() {
                self.events.push((
                    tick,
                    s(&event["attackerSteamId"]).into(),
                    s(&event["victimSteamId"]).into(),
                    death,
                ))
            }
        }
        for (i, p) in ps.iter().enumerate() {
            let hp = n(&p["health"]);
            if self.hp.get(ids[i]).is_some_and(|prev| *prev > hp)
                && !self.events.iter().any(|e| e.0 == tick && e.2 == ids[i])
            {
                self.events
                    .push((tick, String::new(), ids[i].into(), false))
            }
        }
        self.hp = ps
            .iter()
            .map(|p| (s(&p["steamid"]).to_owned(), n(&p["health"])))
            .collect();
        self.events.drain(..self.events.len().saturating_sub(256));
        let mut hist = [[0.; 5]; 10];
        for (t, a, b, death) in &self.events {
            let i = ids.iter().position(|id| *id == a);
            let j = ids.iter().position(|id| *id == b);
            let r = (103 - (tick - *t)) as f64 / 103.;
            if let Some(i) = i {
                hist[i][0] = r;
                if *death {
                    hist[i][2] = r
                }
                if j.is_some_and(|j| input.alive[j]) {
                    hist[i][3] = r
                }
            }
            if let Some(j) = j {
                hist[j][1] = r;
                if i.is_some_and(|i| input.alive[i]) {
                    hist[j][4] = r
                }
            }
        }
        hist
    }
}
// Decode the JSON tree schema once. Nodes are forward-only, so scoring is bounded
// even when a portable checkpoint has been edited or partially overwritten.
struct Node {
    left: u16,
    right: u16,
    feature: u16,
    threshold: f64,
}
struct Ensemble {
    trees: Vec<Box<[Node]>>,
    bias: f64,
}
impl Ensemble {
    fn read(v: &V, forest: bool) -> Option<Self> {
        let trees = arr(&v["trees"]);
        if trees.is_empty() {
            return None;
        }
        let mut parsed = Vec::with_capacity(trees.len());
        for tree in trees {
            let count = if forest {
                arr(&tree["left"]).len()
            } else {
                arr(tree).len()
            };
            if count == 0 || count >= u16::MAX as usize {
                return None;
            }
            let mut nodes = Vec::with_capacity(count);
            for i in 0..count {
                let row = &tree[i];
                let leaf = if forest {
                    tree["left"][i] == -1
                } else {
                    arr(row).len() == 1
                };
                let node = if leaf {
                    let value = if forest {
                        let neg = tree["value"][i][0].as_f64()?;
                        let pos = tree["value"][i][1].as_f64()?;
                        if pos + neg <= 0. {
                            return None;
                        }
                        pos / (pos + neg)
                    } else {
                        row[0].as_f64()?
                    };
                    Node {
                        left: 0,
                        right: 0,
                        feature: 0,
                        threshold: value,
                    }
                } else {
                    let (k, v, l, r) = if forest {
                        (
                            &tree["feature"][i],
                            &tree["threshold"][i],
                            &tree["left"][i],
                            &tree["right"][i],
                        )
                    } else {
                        (&row[0], &row[1], &row[2], &row[3])
                    };
                    let (k, l, r) = (
                        k.as_u64()? as usize,
                        l.as_u64()? as usize,
                        r.as_u64()? as usize,
                    );
                    if k >= if forest { 8 } else { 40 }
                        || l <= i
                        || r <= i
                        || l >= count
                        || r >= count
                    {
                        return None;
                    }
                    Node {
                        left: l as u16,
                        right: r as u16,
                        feature: k as u16,
                        threshold: v.as_f64()?,
                    }
                };
                nodes.push(node)
            }
            parsed.push(nodes.into_boxed_slice());
        }
        Some(Self {
            trees: parsed,
            bias: if forest { 0. } else { v["bias"].as_f64()? },
        })
    }
    #[inline]
    fn sum(&self, x: &[f64]) -> f64 {
        let mut sum = self.bias;
        for tree in &self.trees {
            let mut index = 0usize;
            loop {
                let node = &tree[index];
                if node.left == 0 {
                    sum += node.threshold;
                    break;
                }
                index = if x[node.feature as usize] <= node.threshold {
                    node.left as usize
                } else {
                    node.right as usize
                };
            }
        }
        sum
    }
}
struct Dual {
    forest: Ensemble,
    kill: Ensemble,
    engagement: Ensemble,
    slope: f64,
    intercept: f64,
}
impl Dual {
    fn read(v: &V) -> Option<Self> {
        if v["version"] != 1 {
            return None;
        }
        let slope = v["nativeScale"][0].as_f64()?;
        if slope.abs() < 1e-10 {
            return None;
        }
        Some(Self {
            forest: Ensemble::read(&v["forest"], true)?,
            kill: Ensemble::read(&v["kill"], false)?,
            engagement: Ensemble::read(&v["engagement"], false)?,
            slope,
            intercept: v["nativeScale"][1].as_f64()?,
        })
    }
}
impl Network {
    pub fn score_dual(
        &self,
        frame: &V,
        input: &Features,
        raw: &[f64],
        time: i64,
        recent: &mut Recent,
    ) -> Option<Vec<V>> {
        let ps = arr(&frame["players"]);
        let mut seen = HashSet::new();
        if !self.dual()
            || frame["isPaused"] == true
            || frame["isFreezePeriod"] == true
            || frame["isRoundOver"] == true
            || !matches!(s(&frame["roundPhase"]), "" | "live")
            || ps.len() > 10
            || ps
                .iter()
                .any(|p| matches!(s(&p["steamid"]), "" | "0") || !seen.insert(s(&p["steamid"])))
            || !(0..2).all(|team| (0..10).any(|i| input.alive[i] && input.team[i] == team))
        {
            return None;
        }
        let hist = recent.update(frame, time, ps, input);
        let items = ps
            .iter()
            .map(|p| {
                let w = s(&p["weapon"]);
                if let Some(cached) = recent.cache.get(w) {
                    return *cached;
                }
                let params = item(w);
                if recent.cache.len() < 512 && w.len() < 128 {
                    recent.cache.insert(w.into(), params);
                }
                params
            })
            .collect::<Vec<_>>();
        let limit = if s(&frame["map"]).ends_with("de_nuke") {
            900.
        } else {
            300.
        };
        let cos = 70f64.to_radians().cos();
        let model = self.dual.as_ref()?;
        let mut rows = [[0.; 40]; 10];
        let mut count = 0.;
        for (i, p) in ps.iter().enumerate().filter(|(i, _)| input.alive[*i]) {
            count += 1.;
            let mut best = [0.; 9];
            let (power, range, ready) = items[i];
            let hp = n(&p["health"]);
            if !(1.0..=100.).contains(&hp) {
                return None;
            }
            for (j, q) in ps
                .iter()
                .enumerate()
                .filter(|(j, _)| input.alive[*j] && input.team[i] != input.team[*j])
            {
                let delta = ["x", "y", "z"].map(|k| n(&q[k]) - n(&p[k]));
                let d = dot(delta, delta).sqrt();
                if d > range || delta[2].abs() > limit {
                    continue;
                }
                let aim = |p: &V, sign: f64| {
                    let u = forward(p);
                    let a = if d < 1e-6 {
                        0.
                    } else {
                        unit((sign * dot(u, delta) / (dot(u, u).sqrt() * d) - cos) / (1. - cos))
                    };
                    if d < 260. {
                        a.max(0.55)
                    } else {
                        a
                    }
                };
                let a = aim(p, 1.);
                let b = aim(q, -1.);
                let qhp = n(&q["health"]);
                let (other, _, qready) = items[j];
                let z = 0.03 * (hp - qhp)
                    + 0.006 * (n(&p["armor"]) - n(&q["armor"]))
                    + 0.8 * (power - other) / ((power + other) * 0.5).max(6.)
                    + 1.2 * (a - b)
                    + if ready == qready {
                        0.
                    } else if ready {
                        0.25
                    } else {
                        -0.35
                    };
                let win = sig(z).clamp(0.02, 0.98);
                let awareness = 0.55 + 0.45 * (0.6 * a.max(b) + 0.4 * a.min(b));
                let urgent = 1.
                    + 0.5 * (1. - hp.min(qhp) / 100.)
                    + if hist[i][1] > 0. { 0.1 } else { 0. }
                    + if hist[j][1] > 0. { 0.12 } else { 0. };
                let score = (1. - d / range).max(0.).powf(0.55)
                    * awareness
                    * urgent
                    * (0.25 + 0.75 * win)
                    * if ready { 1. } else { 0.55 };
                if score > best[0] {
                    best = [
                        score,
                        a,
                        b,
                        win,
                        unit((100. - qhp) / 100.),
                        unit((100. - hp) / 100.),
                        unit(1. - d / 1500.),
                        if hist[j][1] > 0. { 1. } else { 0. },
                        if hp >= qhp { 1. } else { 0. },
                    ]
                }
            }
            let row = &mut rows[i];
            row[0] = raw[i];
            if best[0] > 0. {
                row[1] = f(model.forest.sum(&best[1..]) / model.forest.trees.len() as f64);
                row[2] = 1.
            }
            row[3..12].copy_from_slice(&best.map(f));
            row[12..17].copy_from_slice(&hist[i].map(f));
            row[17..37].copy_from_slice(&input.x[i * 20..i * 20 + 20]);
        }
        let slope = model.slope;
        let intercept = model.intercept;
        let mut peak = 0f64;
        let mut out = vec![V::Null; 10];
        for i in (0..10).filter(|i| input.alive[*i]) {
            let mut x = rows[i];
            for j in 0..2 {
                x[37 + j] = (0..10)
                    .filter(|k| *k != i)
                    .map(|k| rows[k][j])
                    .fold(0., f64::max)
            }
            x[39] = count;
            let kill = sig(model.kill.sum(&x));
            let engage = kill.max(sig(model.engagement.sum(&x)));
            let p = kill.clamp(1e-8, 1. - 1e-8);
            let strength = sig((p.ln() - (-p).ln_1p() - intercept) / slope);
            peak = peak.max(strength);
            out[i] = json!({"kill112":kill,"engage192":engage,"tuned":x[0],"forest":if x[2]>0.{Some(x[1])}else{None},"strength":strength});
        }
        let calm = unit((0.45 - peak) / 0.32);
        for v in out.iter_mut().filter(|v| v.is_object()) {
            let a = n(&v["strength"]);
            let bonus = if v["forest"].is_null() {
                0.
            } else {
                0.12 * calm * unit((n(&v["engage192"]) - 0.05) / 0.35)
            };
            v["priority"] = json!(f(a + (1. - a) * bonus))
        }
        Some(out)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn numerical_parity() {
        let source: V = serde_json::from_str(include_str!("golden.json")).unwrap();
        let frame = &source["frame"];
        let input = features(arr(&frame["players"]), false);
        for (i, v) in input.x.iter().enumerate() {
            assert!((v - n(&source["features"][i])).abs() < 1e-7, "feature {i}")
        }
        for file in [BASE, "yuzi_dual_112_192.json"] {
            let model = Network::new(&read_json(
                &resources().join("models/checkpoints").join(file),
            ))
            .unwrap();
            let score = model.predict(&input);
            let dual = model.score_dual(frame, &input, &score, 1234567890, &mut Recent::default());
            for (i, v) in score.iter().enumerate() {
                let gold = &source["scores"][file]["predictions"][i];
                assert!(
                    (v - n(&gold["tuned"])).abs() < 1e-6,
                    "{file} {i} {v} {}",
                    gold["tuned"]
                );
                if file != BASE && input.alive[i] {
                    for field in ["priority", "strength", "kill112", "engage192", "forest"] {
                        let score = n(&dual.as_ref().unwrap()[i][field]);
                        assert!(
                            (score - n(&gold[field])).abs() < 1e-6,
                            "{field} {i} {score} {}",
                            gold[field]
                        )
                    }
                }
            }
        }
    }
}
