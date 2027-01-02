use super::*;
// Bit indices agree with frontend/src/hud/program.ts. Evaluate all output layers
// together, carrying missing values separately from explicit false.
const ALL: u16 = 0x7ff;
pub(super) const VETO: u16 = 512;
#[derive(Clone, Copy, Default)]
pub(super) struct Mask {
    pub yes: u16,
    no: u16,
}
impl Mask {
    fn from(bits: u16) -> Self {
        Self {
            yes: bits,
            no: ALL ^ bits,
        }
    }
    fn bool(v: bool) -> Self {
        Self::from(if v { ALL } else { 0 })
    }
    fn not(self) -> Self {
        Self {
            yes: self.no,
            no: self.yes,
        }
    }
    fn and(self, b: Self) -> Self {
        Self {
            yes: self.yes & b.yes,
            no: self.no | b.no,
        }
    }
    fn or(self, b: Self) -> Self {
        Self {
            yes: self.yes | b.yes,
            no: self.no & b.no,
        }
    }
}
fn compare(v: Option<&V>, expr: &V) -> Mask {
    let op = s(&expr["op"]);
    let expected = &expr["value"];
    if matches!(op, "exists" | "missing") {
        return Mask::bool(v.is_some() == (op == "exists"));
    }
    let Some(v) = v.filter(|v| !v.is_array() && !v.is_object()) else {
        return Mask::default();
    };
    let result = match op {
        "eq" | "ne" => {
            (if v.is_number() && expected.is_number() {
                num(v) == num(expected)
            } else {
                v == expected
            }) == (op == "eq")
        }
        "contains" if v.is_string() && expected.is_string() => s(v).contains(s(expected)),
        _ if v.is_number() && expected.is_number() => match op {
            "gt" => num(v) > num(expected),
            "gte" => num(v) >= num(expected),
            "lt" => num(v) < num(expected),
            "lte" => num(v) <= num(expected),
            _ => return Mask::default(),
        },
        _ => return Mask::default(),
    };
    Mask::bool(result)
}
pub(super) struct Context<'a> {
    pub f: &'a V,
    pub raw: &'a V,
    pub cfg: &'a V,
    pub outcome: V,
    flags: HashMap<&'static str, u16>,
    custom: HashSet<&'a str>,
    conditions: HashMap<&'a str, &'a V>,
    cache: HashMap<String, Mask>,
    active: HashSet<String>,
    left: i32,
}
impl<'a> Context<'a> {
    pub fn new(f: &'a V, raw: &'a V, cfg: &'a V, online: bool, scene: &str) -> Self {
        let players = arr(&f["players"]);
        let outcome = score::outcome(f, cfg, raw);
        let phase = s(&f["phase"]);
        let tech = matches!(
            phase,
            "paused" | "technical" | "technical_timeout" | "timeout_technical"
        );
        let timeout = tech || phase.starts_with("timeout");
        let ct = phase == "timeout_ct";
        let t = phase == "timeout_t";
        let vis = &cfg["visible"];
        let m = &cfg["media"];
        let broad = &cfg["broadcast"];
        let fields = [
            ("always", true),
            ("connected", online),
            ("running", online && !players.is_empty()),
            ("game", scene == "game"),
            ("timeout", timeout),
            ("technical", tech),
            ("pauseSideCT", ct),
            ("pauseSideT", t),
            (
                "defaultTechnicalPause",
                broad["technicalPauseDefaultUI"] == true && timeout && !ct && !t,
            ),
            (
                "roundOver",
                f["roundState"] == "over" && matches!(s(&f["winner"]), "T" | "CT"),
            ),
            ("gameOver", outcome["gameOver"] == true),
            ("matchWin", outcome["matchWin"] == true),
            (
                "hasObservedPlayer",
                players.iter().any(|p| p["id"] == f["observed"]),
            ),
            (
                "announcementVisible",
                cfg["announcement"]["visible"] == true,
            ),
            ("sceneVeto", scene == "veto"),
            ("sceneLineup", scene == "lineup"),
            ("sceneBreak", scene == "break"),
            ("sceneResults", scene == "results"),
            ("visibleScoreboard", vis["scoreboard"] != false),
            ("visibleRadar", vis["radar"] != false),
            ("visibleRosters", vis["rosters"] != false),
            ("visibleFocus", vis["focus"] != false),
            ("visibleSeries", vis["series"] != false),
            ("visibleAnnouncement", vis["announcement"] != false),
            ("visibleKillfeed", vis["killfeed"] == true),
            ("showGG", broad["showGG"] == true),
            ("sponsorsEnabled", cfg["sponsors"]["enabled"] == true),
            (
                "hasSponsors",
                !s(&broad["sponsorLogo"]).is_empty()
                    || arr(&cfg["sponsors"]["items"])
                        .iter()
                        .any(|r| !s(&r["image"]).is_empty()),
            ),
            ("mediaEnabled", m["enabled"] == true),
            ("mediaPauseEnabled", m["pause"]["enabled"] == true),
            ("mediaRoundWinEnabled", m["roundWin"]["enabled"] == true),
        ];
        let mut flags: HashMap<_, _> = fields
            .into_iter()
            .map(|(k, yes)| (k, if yes { ALL } else { 0 }))
            .collect();
        flags.extend([
            ("layerRadar", 5),
            ("layerScoreboard", 11),
            ("layerRosters", 19),
            ("layerFocus", 35),
            ("layerSeries", 67),
            ("layerAnnouncement", 129),
            ("layerKillfeed", 259),
            ("standaloneVeto", VETO),
        ]);
        let conditions = arr(&cfg["logic"]["conditions"])
            .iter()
            .map(|c| (s(&c["id"]), &c["when"]))
            .collect();
        let custom = arr(&cfg["canvas"]["elements"])
            .iter()
            .map(|c| s(&c["id"]))
            .collect();
        Self {
            f,
            raw,
            cfg,
            outcome,
            flags,
            custom,
            conditions,
            active: HashSet::new(),
            cache: HashMap::new(),
            left: 4096,
        }
    }
    pub fn flag(&self, key: &str) -> bool {
        self.flags.get(key).copied().unwrap_or(0) & 1 != 0
    }
    pub fn public(&self) -> V {
        let mut out = json!({});
        for key in [
            "timeout",
            "technical",
            "pauseSideCT",
            "pauseSideT",
            "defaultTechnicalPause",
            "visibleFocus",
            "running",
            "connected",
        ] {
            out[key] = json!(self.flag(key))
        }
        for key in ["layerFocus", "layerKillfeed"] {
            out[key] = json!(self.flags[key])
        }
        out
    }
    pub fn test(&mut self, expr: &V, layer: u16) -> bool {
        self.left = 4096;
        self.eval(expr, 0).yes & layer != 0
    }
    fn eval(&mut self, expr: &V, depth: usize) -> Mask {
        self.left -= 1;
        if self.left < 0 || depth > 64 {
            return Mask::default();
        }
        match s(&expr["kind"]) {
            "all" | "any" => {
                let all = expr["kind"] == "all";
                let items = arr(&expr["items"]);
                if items.is_empty() || items.len() > 32 {
                    return Mask::default();
                }
                let mut out = Mask::bool(all);
                for item in items {
                    let v = self.eval(item, depth + 1);
                    out = if all { out.and(v) } else { out.or(v) };
                    if (all && out.no == ALL) || (!all && out.yes == ALL) {
                        break;
                    }
                }
                out
            }
            "not" => self.eval(&expr["item"], depth + 1).not(),
            "gsi" => compare(bindings::path(self.raw, s(&expr["path"])), expr),
            "state" => {
                let Some(&bits) = self.flags.get(s(&expr["path"])) else {
                    return Mask::default();
                };
                let yes = compare(Some(&V::Bool(true)), expr);
                let no = compare(Some(&V::Bool(false)), expr);
                Mask {
                    yes: (yes.yes & bits) | (no.yes & !bits),
                    no: (yes.no & bits) | (no.no & !bits),
                }
            }
            "switch" => bindings::custom(self.cfg, s(&expr["fieldId"]))
                .and_then(|(_, v)| v.as_bool())
                .map(Mask::bool)
                .unwrap_or_default(),
            "condition" => {
                let id = s(&expr["conditionId"]);
                let key = format!("condition:{id}");
                let Some(&inner) = self.conditions.get(id) else {
                    return Mask::default();
                };
                if !self.active.insert(key.clone()) {
                    return Mask::default();
                }
                let result = self.eval(inner, depth + 1);
                self.active.remove(&key);
                result
            }
            "layer" => {
                let v = self.node(s(&expr["nodeId"]), depth + 1);
                if expr["op"] == "hidden" {
                    v.not()
                } else {
                    v
                }
            }
            _ => Mask::default(),
        }
    }
    fn node(&mut self, id: &str, depth: usize) -> Mask {
        if let Some(v) = self.cache.get(id) {
            return *v;
        }
        if depth > 64
            || self.left <= 0
            || (!self.custom.contains(id) && CATALOG["nodes"].get(id).is_none())
            || !self.active.insert(id.into())
        {
            return Mask::default();
        }
        let node = &self.cfg["canvas"]["nodes"][id];
        let mut result = Mask::bool(true);
        if let Some(baseline) = CATALOG["logic"].get(id) {
            result = self.eval(baseline, depth + 1)
        }
        if let Some(rule) = node.get("logic") {
            let condition = self.eval(&rule["when"], depth + 1);
            for (key, mask) in [("then", condition.yes), ("else", condition.no)] {
                match s(&rule[key]) {
                    "show" => {
                        result.yes |= mask;
                        result.no &= !mask
                    }
                    "hide" => {
                        result.no |= mask;
                        result.yes &= !mask
                    }
                    _ => {}
                }
            }
        }
        if node["deleted"] == true || node["hidden"] == true {
            result = Mask::bool(false)
        }
        if result.yes != 0 {
            if let Some(parent) = CATALOG["nodes"][id].as_str() {
                result = result.and(self.node(parent, depth + 1))
            }
        }
        self.active.remove(id);
        self.cache.insert(id.into(), result);
        result
    }
    pub fn show(&mut self, id: &str) -> Mask {
        self.left = 4096;
        self.node(id, 0)
    }
    pub fn visibility(&mut self) -> V {
        let mut out = json!({});
        for (id, _) in pairs(&CATALOG["logic"]) {
            out[id] = json!(self.show(id).yes)
        }
        for id in ["radar.image", "scoreboard.overtime"] {
            out[id] = json!(self.show(id).yes)
        }
        for (id, node) in pairs(&self.cfg["canvas"]["nodes"]) {
            if node.get("logic").is_some() || node["hidden"] == true || node["deleted"] == true {
                out[id] = json!(self.show(id).yes)
            }
        }
        out
    }
}
