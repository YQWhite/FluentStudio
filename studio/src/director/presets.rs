use super::*;
use uuid::Uuid;
const PACK: &str = "campacks-80-20261216";
const CLEAN: &str = "default-test-cameras-20261220";
fn id_ok(v: &V, max: usize) -> bool {
    let t = s(v);
    !t.is_empty()
        && t.len() <= max
        && t.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn validate(v: &V) -> Result<(), String> {
    let zones = arr(&v["cinematics"]);
    if v["format"] != "fluentcampath" || v["version"] != 1 || !(1..=500).contains(&zones.len()) {
        return Err("镜头配置文件格式无效或版本不受支持".into());
    }
    let mut seen = HashSet::new();
    for z in zones {
        if !id_ok(&z["id"], 80)
            || s(&z["name"]).trim().is_empty()
            || s(&z["name"]).encode_utf16().count() > 120
            || !z["map"].is_string()
            || s(&z["map"]).encode_utf16().count() > 80
            || !z["trigger"].is_object()
            || !z["cameras"].is_array()
            || arr(&z["cameras"]).len() > 64
        {
            return Err("镜头预设内容无效".into());
        }
        if !seen.insert(s(&z["id"])) {
            return Err("镜头配置文件包含重复预设".into());
        }
        for c in arr(&z["cameras"]) {
            if !id_ok(&c["id"], 100) || !valid_points(&c["waypoints"], 1000) {
                return Err("摄像机路径或航点无效".into());
            }
        }
    }
    if serde_json::to_vec(v).map_err(err)?.len() > 32 * 1024 * 1024 {
        return Err("镜头配置内容过大".into());
    }
    Ok(())
}
pub(super) fn valid_points(v: &V, max: usize) -> bool {
    v.as_array().is_some_and(|a| {
        a.len() <= max
            && a.iter()
                .all(|p| p.as_object().is_some_and(|m| m.values().all(V::is_number)))
    })
}
fn limits(v: &mut V, rows: &[(&str, f64, f64)]) {
    for (k, a, b) in rows {
        let f = n(&v[k]).clamp(*a, *b);
        set_num(v, k, f)
    }
}
fn camera(c: &V, id: String, name: String) -> V {
    let mut params = merge(DEFAULTS["shot"].clone(), &c["camera"]);
    let dur = num(
        &c["camera"]["durationSec"],
        num(&c["durationSec"], n(&DEFAULTS["shot"]["durationSec"])),
    );
    set_num(&mut params, "durationSec", dur);
    let mut shot = json!({"id":c["id"].as_str().unwrap_or(&id),"name":c["name"].as_str().unwrap_or(&name),"enabled":c["enabled"]!=false,"stopOnPlayerExit":c["stopOnPlayerExit"]==true,"camera":params,"waypoints":arr(&c["waypoints"])});
    set_num(&mut shot, "weight", num(&c["weight"], 50.).clamp(0., 100.));
    shot
}
pub(super) fn normalize(v: &V) -> V {
    let id = s(&v["id"]);
    let legacy = arr(&DEFAULTS["legacy"])
        .iter()
        .find(|z| z["id"] == id)
        .unwrap_or(&V::Null);
    let src = &v["trigger"];
    let mut t = merge(merge(DEFAULTS["trigger"].clone(), &legacy["trigger"]), src);
    if !src["roundTimeMaxSec"].is_number() && src["maxElapsedSec"].is_number() {
        t["roundTimeMaxSec"] = src["maxElapsedSec"].clone()
    }
    t.as_object_mut()
        .unwrap()
        .retain(|k, _| DEFAULTS["trigger"].get(k).is_some());
    if !src["movementMode"].is_string() && legacy.is_null() {
        t["movementMode"] = json!(if arr(&src["movementPath"]).len() >= 2 {
            "trajectory"
        } else if n(&t["headingTolerance"]) < 179. {
            "directional"
        } else {
            "any"
        })
    }
    if !src["requireReentry"].is_boolean() && matches!(s(&t["type"]), "zone_empty" | "match_pause")
    {
        t["requireReentry"] = json!(false)
    }
    limits(
        &mut t,
        &[
            ("roundTimeMinSec", 0., 115.),
            ("roundTimeMaxSec", 0., 115.),
            ("radius", 100., 1500.),
            ("minPlayers", 1., 5.),
            ("minCTPlayers", 1., 5.),
            ("minTPlayers", 1., 5.),
            ("headingTolerance", 10., 180.),
            ("minSpeed", 0., 1e10),
            ("maxHoldSpeed", 5., 1e10),
            ("pathCorridorRadius", 60., 800.),
            ("timeDecayHalfLifeSec", 2., 90.),
            ("minTimeWeightFactor", 0., 1.),
            ("cooldownSec", 2., 120.),
            ("maxTriggersPerRound", 0., 10.),
            ("predictLookaheadSec", 0.2, 4.),
        ],
    );
    if n(&t["roundTimeMinSec"]) > n(&t["roundTimeMaxSec"]) {
        let min = t["roundTimeMinSec"].take();
        t["roundTimeMinSec"] = t["roundTimeMaxSec"].take();
        t["roundTimeMaxSec"] = min;
    }
    let mut shots: Vec<_> = arr(&v["cameras"])
        .iter()
        .enumerate()
        .map(|(i, c)| camera(c, format!("{id}_cam_{}", i + 1), format!("镜头 #{}", i + 1)))
        .collect();
    if shots.is_empty() {
        if v["waypoints"].is_array() || v["camera"].is_object() {
            shots.push(camera(&json!({"weight":v["cameraWeight"].as_f64().unwrap_or(60.),"name":v["cameraName"].as_str().unwrap_or("主镜头"),"camera":v["camera"],"waypoints":v["waypoints"]}),format!("{id}_cam_1"),"主镜头".into()))
        } else {
            shots = arr(&legacy["cameras"]).to_vec()
        }
    }
    let default = camera(&V::Null, format!("{id}_cam_1"), "主镜头".into());
    let first = shots.first().unwrap_or(&default);
    let mut result = json!({"id":id,"name":v["name"].as_str().unwrap_or(id),"map":v["map"].as_str().or(legacy["map"].as_str()).unwrap_or("de_dust2"),"enabled":v["enabled"]!=false,"source":v["source"].as_str().or(legacy["source"].as_str()).unwrap_or("user-zone"),"trigger":t,"cameras":shots,"camera":first["camera"],"waypoints":first["waypoints"]});
    set_num(
        &mut result,
        "priority",
        num(&v["priority"], num(&legacy["priority"], 6.)).clamp(1., 10.),
    );
    set_num(
        &mut result,
        "weight",
        num(&v["weight"], num(&legacy["weight"], 60.)).clamp(1., 100.),
    );
    for (key, name, base) in [
        ("chainRules", "chain", "chain"),
        ("suppressionRules", "supp", "suppression"),
    ] {
        let rules = arr(&v[key])
            .iter()
            .enumerate()
            .map(|(i, r)| {
                let mut rule = merge(DEFAULTS[base].clone(), r);
                if s(&r["id"]).is_empty() {
                    rule["id"] = json!(format!("{id}_{name}_{}", i + 1))
                }
                if name == "chain" {
                    limits(
                        &mut rule,
                        &[
                            ("minProgress", 0., 0.95),
                            ("priority", 1., 10.),
                            ("weight", 1., 100.),
                            ("minPlayers", 1., 5.),
                            ("radius", 100., 1500.),
                            ("headingTolerance", 10., 180.),
                            ("minSpeed", 0., 1e10),
                            ("maxHoldSpeed", 5., 1e10),
                            ("pathCorridorRadius", 60., 800.),
                        ],
                    )
                } else {
                    limits(
                        &mut rule,
                        &[("durationSec", 0., 180.), ("probMultiplier", 0.05, 0.95)],
                    );
                    let mut ids = HashSet::new();
                    rule["targetZoneIds"] = V::Array(
                        arr(&rule["targetZoneIds"])
                            .iter()
                            .map(|id| s(id).trim())
                            .filter(|t| !t.is_empty() && ids.insert(*t))
                            .map(|id| json!(id))
                            .collect(),
                    );
                }
                rule
            })
            .collect();
        result[key] = V::Array(rules)
    }
    result
}
impl Director {
    pub(super) fn changed(&mut self) {
        self.save();
        self.recorder = None;
        if self.clients > 0 {
            self.emit("cinematics:updated", self.library())
        }
    }
    pub(super) fn library(&self) -> V {
        json!({"settings":self.settings,"cinematics":self.zones,"activePlayback":self.cine.active,"dynamicQueue":self.cine.queue,"logs":self.cine.logs})
    }
    fn update_info(&self) -> V {
        let missing = self
            .default_zones
            .iter()
            .filter(|z| !self.zones.iter().any(|c| c["id"] == z["id"]))
            .count();
        json!({"available":missing>0&&self.controls["campacksLibraryDecision"]!=PACK,"version":PACK,"missing":missing,"bundled":self.default_zones.len()})
    }
    fn insert(&mut self, z: V) -> bool {
        if let Some(dst) = self.zones.iter_mut().find(|c| c["id"] == z["id"]) {
            *dst = z;
            true
        } else {
            self.zones.push(z);
            false
        }
    }
    pub(super) fn cleanup(&mut self, method: &str, b: &V) -> Answer {
        let file = self.root.join("data/default-test-camera-decisions.json");
        let mut decisions = read_json(&file);
        if !decisions.is_object() {
            decisions = json!({})
        }
        let mut ids: HashSet<String> = self
            .zones
            .iter()
            .filter(|z| arr(&DEFAULTS["legacy"]).contains(z))
            .map(|z| s(&z["id"]).to_owned())
            .collect();
        loop {
            let before = ids.len();
            for z in &self.zones {
                if ids.contains(s(&z["id"])) {
                    continue;
                }
                for rule in arr(&z["chainRules"]) {
                    ids.remove(s(&rule["targetZoneId"]));
                }
                for rule in arr(&z["suppressionRules"]) {
                    for id in arr(&rule["targetZoneIds"]) {
                        ids.remove(s(id));
                    }
                }
            }
            if ids.len() == before {
                break;
            }
        }
        let mut removed = 0;
        if method == "POST" {
            if self.account.is_empty()
                || b["account"] != self.account
                || b["version"] != CLEAN
                || !matches!(s(&b["choice"]), "keep" | "delete")
            {
                return Err("清理选择或账号已更改，请重新确认。".into());
            }
            if decisions[&self.account] != CLEAN {
                decisions[&self.account] = json!(CLEAN);
                fs::create_dir_all(file.parent().unwrap()).map_err(err)?;
                let temp = file.with_extension(format!("{}.tmp", Uuid::new_v4()));
                fs::write(&temp, decisions.to_string()).map_err(err)?;
                fs::rename(temp, &file).map_err(err)?;
                if b["choice"] == "delete" && !ids.is_empty() {
                    self.zones.retain(|z| !ids.contains(s(&z["id"])));
                    removed = ids.len();
                    self.changed();
                }
            }
        }
        let mut v = json!({"version":CLEAN,"account":self.account,"available":!self.account.is_empty()&&decisions[&self.account]!=CLEAN,"count":ids.len()-removed,"readOnly":false});
        if method == "POST" {
            v["removed"] = json!(removed)
        }
        Ok(v)
    }
    pub(super) fn presets(&mut self, method: &str, path: &str, b: &V, bytes: &[u8]) -> Answer {
        let pov = self.strategy["autoSwitchEnabled"] == true;
        let t = now();
        match (method, path) {
            ("GET", "cinematics") => Ok(self.library()),
            ("GET", "cinematics/export") => {
                let v = json!({"format":"fluentcampath","version":1,"cinematics":self.zones,"exportedAt":t});
                validate(&v)?;
                Ok(v)
            }
            ("POST", "cinematics/import" | "cinematics/import-file") => {
                let raw;
                let pack = if path.ends_with("-file") {
                    if !(2..=32 * 1024 * 1024).contains(&bytes.len()) {
                        return Err("镜头配置文件大小无效".into());
                    }
                    raw = serde_json::from_slice(
                        bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes),
                    )
                    .map_err(err)?;
                    &raw
                } else {
                    b
                };
                validate(pack)?;
                let incoming = arr(&pack["cinematics"]);
                let count = incoming.len();
                let added = incoming
                    .iter()
                    .filter(|z| !self.zones.iter().any(|p| p["id"] == z["id"]))
                    .count();
                if added + self.zones.len() > 250 {
                    return Err("AI 导播点位最多 250 个".into());
                }
                for z in incoming {
                    self.insert(normalize(z));
                }
                self.changed();
                Ok(
                    json!({"added":added,"replaced":count-added,"imported":count,"cinematics":self.zones}),
                )
            }
            ("GET", "cinematics/update") => Ok(self.update_info()),
            ("POST", "cinematics/update") => {
                if b["version"] != PACK || !matches!(s(&b["choice"]), "replace" | "keep") {
                    return Err("镜头库更新选择无效，请刷新后重试".into());
                }
                if b["choice"] == "replace" {
                    if self.zones.len() + int(&self.update_info()["missing"]) as usize > 250 {
                        return Err("AI 导播点位最多 250 个".into());
                    }
                    for z in self.default_zones.clone() {
                        self.insert(z);
                    }
                    self.cine = Default::default();
                    self.changed()
                }
                self.controls["campacksLibraryDecision"] = json!(PACK);
                self.save();
                Ok(
                    json!({"ok":true,"choice":b["choice"],"update":self.update_info(),"cinematics":self.library()}),
                )
            }
            ("POST", "cinematics") => {
                if s(&b["id"]).is_empty()
                    || arr(&b["cameras"]).len() > 64
                    || arr(&b["cameras"])
                        .iter()
                        .any(|c| !valid_points(&c["waypoints"], 2500))
                {
                    return Err("镜头配置无效".into());
                }
                if self.zones.len() >= 250 && !self.zones.iter().any(|z| z["id"] == b["id"]) {
                    return Err("AI 导播点位最多 250 个".into());
                }
                self.insert(normalize(b));
                self.changed();
                Ok(json!({"cinematics":self.zones}))
            }
            ("DELETE", p) if p.starts_with("cinematics/") => {
                self.zones.retain(|z| z["id"] != &p[11..]);
                self.changed();
                Ok(json!({"cinematics":self.zones}))
            }
            ("POST", "cinematics/settings") => Ok(self.update_cine(b)),
            ("POST", "cinematics/live-params") => {
                let patch = &b["patch"];
                let pb = &mut self.cine.active;
                if pb.is_object() {
                    pb["camera"] = merge(pb["camera"].clone(), patch);
                    let dur = cinematic::duration(&pb["camera"]);
                    let start = n(&pb["startedAt"]);
                    let remaining =
                        (1. - (t as f64 - start) / (n(&pb["endsAt"]) - start).max(250.)).max(0.05);
                    pb["endsAt"] = json!(t + (dur * 1000. * remaining).round() as i64);
                    pb["durationSec"] = json!(dur);
                    if b["persist"] == true {
                        if let Some(zone) = self.zones.iter_mut().find(|z| z["id"] == pb["zoneId"])
                        {
                            if let Some(i) = arr(&zone["cameras"])
                                .iter()
                                .position(|c| c["id"] == pb["cameraId"])
                            {
                                zone["cameras"][i]["camera"] = pb["camera"].clone();
                                if i == 0 {
                                    zone["camera"] = pb["camera"].clone()
                                }
                            }
                        }
                        self.changed()
                    }
                }
                self.send("update_cinematic_params", patch.clone());
                Ok(json!({"ok":true,"activePlayback":self.cine.active}))
            }
            ("POST", "cinematics/stop") => {
                let ret = b["returnToPov"].as_bool().unwrap_or(pov);
                let prev = self.cine.finish("导播台手动停止试飞", t);
                self.stop(ret, V::Null);
                Ok(json!({"stopped":prev,"returnToPov":ret}))
            }
            ("POST", "cinematics/queue/clear") => {
                let count = self.cine.queue.len();
                self.cine.queue.clear();
                self.chain(false);
                Ok(json!({"cleared":count}))
            }
            ("POST", p) if p.starts_with("cinematics/") && p.ends_with("/trigger") => {
                let id = p[11..].strip_suffix("/trigger").ok_or("镜头不存在")?;
                let zone = self
                    .zones
                    .iter()
                    .find(|z| z["id"] == id)
                    .ok_or("镜头不存在")?;
                let pb = self
                    .cine
                    .start(
                        zone,
                        &self.settings,
                        t,
                        true,
                        &json!({"cameraId":b["cameraId"],"reason":"导播台手动触发游戏内轨迹"}),
                    )
                    .ok_or("找不到可用机位")?;
                self.play(&pb, true, pov);
                self.evaluate(t, false);
                Ok(pb)
            }
            _ => Err("无效的运镜操作".into()),
        }
    }
    pub(super) fn record(&mut self, b: &V) -> Answer {
        let pts = if arr(&b["waypoints"]).len() >= 2 {
            &b["waypoints"]
        } else {
            &self.hlae["waypoints"]
        };
        if !valid_points(pts, 2500) || arr(pts).len() < 2 {
            return Err("至少需要 2 个有效路径点才能保存预设轨迹。".into());
        }
        let cam = merge(
            json!({"durationSec":b["durationSec"].as_f64().unwrap_or(5.2),"easeMode":b["ease"].as_str().unwrap_or("cosine"),"lookAtMode":b["lookAtMode"].as_str().unwrap_or("blend")}),
            &b["camera"],
        );
        let raw = b["clipId"]
            .as_str()
            .or(b["id"].as_str())
            .unwrap_or("")
            .trim()
            .chars()
            .take(70)
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                    c
                } else {
                    '_'
                }
            })
            .collect::<String>();
        let base = if raw.is_empty() {
            format!("hlae_{}", Uuid::new_v4().simple())
        } else {
            raw.clone()
        };
        let mut id = base.clone();
        let mut count = 1;
        let shot = |id: &str, name: &str, weight: f64| json!({"id":id,"name":b["cameraName"].as_str().unwrap_or(name),"weight":b["cameraWeight"].as_f64().unwrap_or(weight),"enabled":true,"stopOnPlayerExit":b["stopOnPlayerExit"]==true,"camera":cam,"waypoints":pts});
        let preset = if let Some(z) = self.zones.iter().find(|z| z["id"] == b["targetZoneId"]) {
            let mut z = z.clone();
            let shots = z["cameras"].as_array_mut().unwrap();
            if shots.len() >= 64 {
                return Err("单点位最多 64 个机位".into());
            }
            while shots.iter().any(|c| c["id"] == id) {
                count += 1;
                id = format!("{base}_{count}")
            }
            shots.push(shot(
                &id,
                b["name"]
                    .as_str()
                    .unwrap_or(&format!("机位 #{}", shots.len() + 1)),
                50.,
            ));
            normalize(&z)
        } else {
            while b["overwrite"] != true && self.zones.iter().any(|c| c["id"] == id) {
                count += 1;
                id = format!("{base}_{count}")
            }
            if self.zones.len() >= 250 && !self.zones.iter().any(|z| z["id"] == id) {
                return Err("AI 导播点位最多 250 个".into());
            }
            let map = b["map"].as_str().unwrap_or(self.live.map());
            let first = &pts[0];
            let last = arr(pts).last().unwrap();
            let mid = &pts[arr(pts).len() / 2];
            let heading = (n(&last["y"]) - n(&first["y"]))
                .atan2(n(&last["x"]) - n(&first["x"]))
                .to_degrees()
                .round();
            let k = b["triggerType"].as_str().unwrap_or("zone_entry");
            let empty = k == "zone_empty";
            let combat = k == "combat_third_person";
            let pause = k == "match_pause";
            let mut trig = json!({"type":k,"center":[n(&mid["x"]).round(),n(&mid["y"]).round(),n(&mid["z"]).round()],"radius":if empty{520}else{460},"team":if combat||pause||empty{"ANY"}else{"T"},"minPlayers":if empty||pause{1.}else if combat{num(&b["minCTPlayers"],1.)+num(&b["minTPlayers"],1.)}else{2.},"movementMode":"any","headingDeg":heading,"headingTolerance":85,"roundTimeMinSec":if empty{6}else{0},"roundTimeMaxSec":if empty{105}else{115},"cooldownSec":if empty||pause{18}else if combat{14}else{22},"maxTriggersPerRound":if pause{0}else if empty{2}else{1},"requireReentry":!empty&&!pause,"predictLookaheadSec":1.5});
            for key in [
                "radius",
                "team",
                "minPlayers",
                "minCTPlayers",
                "minTPlayers",
                "movementMode",
                "roundTimeMinSec",
                "roundTimeMaxSec",
            ] {
                if !b[key].is_null() {
                    trig[key] = b[key].clone()
                }
            }
            let name = s(&b["name"]).trim();
            let name = if name.is_empty() || name == "custom_hlae_cam" || name == raw {
                format!(
                    "{} · HLAE 录制点位 #{}",
                    map.trim_start_matches("de_").to_uppercase(),
                    1 + self
                        .zones
                        .iter()
                        .filter(|z| z["map"] == map
                            && (z["source"] == "hlae-recorded" || s(&z["id"]).contains("hlae")))
                        .count()
                )
            } else {
                name.into()
            };
            normalize(
                &json!({"id":id,"name":name,"map":map,"enabled":true,"priority":num(&b["priority"],if empty||combat{9.}else if pause{8.}else{7.}),"weight":num(&b["zoneWeight"],if empty{95.}else if combat{90.}else if pause{80.}else{65.}),"source":if self.hlae["connected"]==true{"hlae-recorded"}else{"studio-authored"},"trigger":trig,"cameras":[shot(&format!("{id}_cam_1"),"主镜头",60.)]}),
            )
        };
        let count = arr(pts).len();
        self.insert(preset.clone());
        if self.hlae["recordingMode"] == true {
            if self.hlae["recorderMenu"]["lockTargetAfterSave"] == true {
                self.hlae["recorderMenu"]["targetZoneId"] = preset["id"].clone()
            }
            if self.hlae["recorderMenu"]["autoClearAfterSave"] == true {
                self.points(json!([]))
            }
        }
        self.changed();
        self.notice(json!({"action":"preset_saved","key":"F8","tone":"success","message":format!("已保存「{}」第 {} 个机位，共 {} 个航点",s(&preset["name"]),arr(&preset["cameras"]).len(),count)}));
        Ok(json!({"ok":true,"id":id,"cinematic":preset,"cinematics":self.zones}))
    }
}
