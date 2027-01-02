use super::*;
pub(super) fn initial(port: u16) -> V {
    json!({"connected":false,"clientInfo":null,"lastMessageAt":0,"lastTelemetryAt":0,"cinematicActive":false,"cinematicIsManual":false,"cinematicClipId":null,"hasQueuedNext":false,"autoObserve":false,"autoCinematic":false,"manualSuppressEnabled":false,"manualSuppressMs":1000,"manualSuppressUntil":0,"manualSuppressSlot":0,"cinematicTakeoverUntil":0,"recordingMode":false,"pathRecActive":false,"lastView":null,"lastNotice":null,"lastObservedSteamId":null,"lastObservedSlot":null,"lastSpecSentAt":0,
 "recorderMenu":{"menuOpen":true,"selectedRow":0,"targetZoneId":"","lockTargetAfterSave":true,"autoClearAfterSave":true,"durationSec":5.5,"lookAtMode":"blend","cameraWeight":50,"triggerType":"zone_entry","stopOnPlayerExit":false},
 "port":port,"wsUrl":format!("ws://127.0.0.1:{port}/observer-hlae"),"clientsCount":0,
 "waypoints":[{"x":-1780,"y":1120,"z":220,"rX":18,"rY":72,"rZ":0,"fov":96},{"x":-1620,"y":1460,"z":165,"rX":14,"rY":85,"rZ":0,"fov":88},{"x":-1490,"y":1850,"z":140,"rX":12,"rY":110,"rZ":0,"fov":82}]})
}
impl Director {
    pub fn open_connection(&mut self, token: &str) -> Option<u64> {
        if !self.connect(token) {
            return None;
        }
        self.connection_id = self.connection_id.wrapping_add(1);
        Some(self.connection_id)
    }
    pub fn close_connection(&mut self, id: u64) {
        if id == self.connection_id {
            self.disconnect()
        }
    }
    pub fn receive_from(&mut self, id: u64, msg: &V) {
        if id == self.connection_id {
            self.receive(msg)
        }
    }
    pub fn outgoing_for(&mut self, id: u64) -> Option<Vec<V>> {
        (self.hlae["connected"] == true && id == self.connection_id).then(|| self.outgoing())
    }
    pub fn connect(&mut self, token: &str) -> bool {
        let expected = self.installer.observer_token();
        if !self.installer.valid()
            || token.len() != expected.len()
            || token
                .bytes()
                .zip(expected.bytes())
                .fold(0, |a, (b, c)| a | (b ^ c))
                != 0
            || self.hlae["connected"] == true
        {
            return false;
        }
        self.hlae["connected"] = json!(true);
        self.hlae["clientsCount"] = json!(1);
        self.epoch = 0;
        self.hlae["lastMessageAt"] = json!(now());
        if now() - self.slots_at < 5000 {
            self.send("observer_slots", self.slots.clone());
        }
        self.status();
        true
    }
    pub fn disconnect(&mut self) {
        self.out.clear();
        self.epoch = 0;
        let init = initial(self.port);
        for k in [
            "connected",
            "clientsCount",
            "cinematicActive",
            "cinematicIsManual",
            "cinematicClipId",
            "hasQueuedNext",
            "recordingMode",
            "pathRecActive",
            "manualSuppressUntil",
            "manualSuppressSlot",
            "cinematicTakeoverUntil",
            "lastObservedSteamId",
        ] {
            self.hlae[k] = init[k].clone()
        }
        self.status();
    }
    pub(super) fn send(&mut self, kind: &str, data: V) -> bool {
        if self.hlae["connected"] != true || self.out.len() >= 256 {
            return false;
        }
        let mut packet = json!({"type":kind,"data":data});
        if matches!(
            kind,
            "set_chain_hint"
                | "spec_player"
                | "play_cinematic"
                | "update_cinematic_params"
                | "stop_cinematic"
        ) {
            packet["cameraEpoch"] = json!(self.epoch)
        }
        self.out.push(packet);
        true
    }
    fn status(&mut self) {
        self.emit("hlae:status", self.hlae.clone())
    }
    pub(super) fn notice(&mut self, v: V) {
        let msg = merge(
            json!({"action":"info","message":"","tone":"info","key":"","at":now()}),
            &v,
        );
        self.hlae["lastNotice"] = msg.clone();
        self.emit("hlae:notice", msg);
        self.status();
    }
    pub(super) fn switches(&self, t: i64) -> V {
        let h = &self.hlae;
        let remain = (int(&h["manualSuppressUntil"]) - t).max(0);
        json!({"autoSwitchEnabled":h["autoObserve"],"cinematicEnabled":h["autoCinematic"],"configMode":h["autoObserve"]!=true&&h["autoCinematic"]!=true,"manualSuppressEnabled":h["manualSuppressEnabled"],"manualSuppressActive":remain>0,"manualSuppressRemainingMs":remain,"manualSuppressUntil":if remain>0{int(&h["manualSuppressUntil"])}else{0},"manualSuppressMs":1000,"cinematicTakeoverUntil":if int(&h["cinematicTakeoverUntil"])>t{int(&h["cinematicTakeoverUntil"])}else{0},"manualSuppressSlot":if remain>0{int(&h["manualSuppressSlot"])}else{0}})
    }
    pub(super) fn sync_mode(&mut self) {
        let a = self.strategy["autoSwitchEnabled"] == true;
        let c = self.settings["enabled"] == true;
        let m = self.strategy["manualSuppressEnabled"] == true;
        self.hlae["autoObserve"] = json!(a);
        self.hlae["autoCinematic"] = json!(c);
        self.hlae["manualSuppressEnabled"] = json!(m);
        if !m {
            self.hlae["manualSuppressUntil"] = json!(0);
            self.hlae["manualSuppressSlot"] = json!(0)
        }
        self.send("set_auto_observe", json!({"enabled":a}));
        self.send("set_director_mode",json!({"autoObserve":a,"autoCinematic":c,"manualSuppressEnabled":m,"manualSuppressMs":1000,"configMode":!a&&!c}));
    }
    pub(super) fn sync_prefs(&mut self) {
        let m = &self.hlae["recorderMenu"];
        self.send(
            "set_recorder_prefs",
            json!({"durationSec":m["durationSec"],"lookAtMode":m["lookAtMode"]}),
        );
    }
    pub(super) fn chain(&mut self, next: bool) {
        if self.hlae["hasQueuedNext"] != next {
            self.hlae["hasQueuedNext"] = json!(next);
            self.send("set_chain_hint", json!({"hasQueuedNext":next}));
        }
    }
    pub(super) fn play(&mut self, b: &V, manual: bool, ret: bool) -> bool {
        if valid_points(&b["waypoints"], 2500) && arr(&b["waypoints"]).len() >= 2 {
            self.hlae["waypoints"] = b["waypoints"].clone();
            self.recorder = None
        }
        let id = b["clipId"]
            .as_str()
            .or(b["id"].as_str())
            .unwrap_or("custom");
        let sent=self.send("play_cinematic",json!({"clipId":id,"name":b["name"].as_str().unwrap_or("Cinematic"),"waypoints":self.hlae["waypoints"],"camera":if b["camera"].is_object(){b["camera"].clone()}else{json!({})},"targetSteamIds":arr(&b["targetSteamIds"]),"triggerCenter":b["triggerCenter"],"holdAtEndUntilStop":b["holdAtEndUntilStop"]==true,"useWallClock":b["useWallClock"]==true,"isManual":manual,"returnToPov":ret}));
        if sent {
            self.hlae["cinematicActive"] = json!(true);
            self.hlae["cinematicIsManual"] = json!(manual);
            self.hlae["cinematicClipId"] = json!(id)
        }
        sent
    }
    fn remember(&mut self, target: &V, t: i64) {
        self.hlae["lastObservedSteamId"] = target["steamid"].clone();
        self.hlae["lastObservedSlot"] = target["slot"].clone();
        self.hlae["lastSpecSentAt"] = json!(t)
    }
    pub(super) fn stop(&mut self, ret: bool, target: V) -> bool {
        for k in ["cinematicActive", "cinematicIsManual", "hasQueuedNext"] {
            self.hlae[k] = json!(false)
        }
        self.hlae["cinematicClipId"] = V::Null;
        if target["steamid"].is_string() {
            self.remember(&target, now())
        }
        self.send(
            "stop_cinematic",
            json!({"nextTarget":target,"returnToPov":ret}),
        )
    }
    pub(super) fn spec(&mut self, p: &V, t: i64) {
        if s(&p["steamid"]).is_empty()
            || self.hlae["lastObservedSteamId"] == p["steamid"]
            || t < int(&self.hlae["manualSuppressUntil"])
        {
            return;
        }
        if t - int(&self.hlae["lastSpecSentAt"]) < 1000
            && !matches!(
                s(&p["reason"]),
                "POST_DEATH_SWITCH"
                    | "TARGET_ELIMINATED"
                    | "INITIAL_LOCK"
                    | "UTILITY_BREAK_LIVE_FIGHT"
                    | "POST_COMBAT_BREAK_LIVE_FIGHT"
                    | "DUEL_ASYMMETRIC_FLIP"
            )
        {
            return;
        }
        if self.send(
            "spec_player",
            json!({"steamid":p["steamid"],"name":p["name"],"slot":p["slot"]}),
        ) {
            self.remember(p, t)
        }
    }
    pub(super) fn points(&mut self, p: V) {
        self.hlae["waypoints"] = p.clone();
        self.recorder = None;
        self.send("set_waypoints", p.clone());
        self.emit("hlae:waypoints", p)
    }
    fn manual(&mut self, slot: i64, t: i64) {
        if !(0..=10).contains(&slot) || self.hlae["recordingMode"] == true {
            return;
        }
        let cine = slot > 0
            && (self.hlae["autoCinematic"] == true
                || self.hlae["cinematicActive"] == true && self.hlae["cinematicIsManual"] != true);
        if self.hlae["manualSuppressEnabled"] == true {
            self.hlae["manualSuppressUntil"] = json!(t + 1000);
            self.hlae["manualSuppressSlot"] = json!(slot)
        } else if !cine {
            return;
        }
        if cine {
            self.hlae["cinematicTakeoverUntil"] = json!(t + 1000)
        }
        self.hlae["lastObservedSteamId"] = V::Null;
        self.cine.queue.clear();
        self.chain(false);
        if self.cine.active["isManual"] == false {
            self.cine.finish("导播手动选择选手", t);
        }
        if self.hlae["cinematicActive"] == true && self.hlae["cinematicIsManual"] != true {
            self.stop(false, V::Null);
        }
        self.evaluate(t, false)
    }
    pub fn receive(&mut self, msg: &V) {
        if self.hlae["connected"] != true {
            return;
        }
        let t = now();
        let data = &msg["data"];
        let kind = s(&msg["type"]);
        self.hlae["lastMessageAt"] = json!(t);
        match kind {
            "hello" => {
                self.epoch = int(&data["cameraEpoch"]).clamp(0, 9007199254740991);
                if self.hlae["manualSuppressEnabled"] == true
                    && int(&data["manualSuppressUntilMs"]) > t
                    && data["manualSuppressSlot"].as_u64().is_some_and(|i| i <= 10)
                {
                    self.hlae["manualSuppressUntil"] =
                        json!(int(&data["manualSuppressUntilMs"]).min(t + 1000));
                    self.hlae["manualSuppressSlot"] = data["manualSuppressSlot"].clone()
                }
                self.hlae["clientInfo"] = data.clone();
                self.hlae["lastObservedSteamId"] = V::Null;
                self.hlae["hasQueuedNext"] = json!(false);
                self.set_mode("live");
                self.sync_mode();
                self.sync_prefs();
                self.status()
            }
            "manual_spec_press" => {
                if let (Some(epoch), Some(slot)) =
                    (data["cameraEpoch"].as_i64(), data["slot"].as_i64())
                {
                    if epoch > self.epoch && epoch <= 9007199254740991 {
                        self.epoch = epoch;
                        self.manual(slot, t)
                    }
                }
            }
            "telemetry" | "recorder_state" => {
                for k in ["recordingMode", "pathRecActive"] {
                    if data[k].is_boolean() {
                        self.hlae[k] = data[k].clone()
                    }
                }
                if data["view"].is_object() {
                    self.hlae["lastView"] = data["view"].clone()
                }
                if kind == "telemetry" {
                    self.set_mode("live");
                    self.hlae["lastTelemetryAt"] = json!(t);
                    self.live.telemetry(data, t);
                    if data["cinematicActive"].is_boolean() {
                        self.hlae["cinematicActive"] = data["cinematicActive"].clone();
                        if data["cinematicActive"] != true {
                            self.hlae["cinematicIsManual"] = json!(false);
                            self.hlae["cinematicClipId"] = V::Null
                        } else {
                            if data["isManual"].is_boolean() {
                                self.hlae["cinematicIsManual"] = data["isManual"].clone()
                            }
                            if !data["clipId"].is_null() {
                                self.hlae["cinematicClipId"] = data["clipId"].clone()
                            }
                        }
                    }
                } else if data["message"].is_string() {
                    self.notice(data.clone())
                } else {
                    self.status()
                }
            }
            "game_event" => self.live.event(data, t),
            "waypoints_updated" if valid_points(data, 2500) => {
                self.hlae["waypoints"] = data.clone();
                self.recorder = None;
                self.emit("hlae:waypoints", data.clone())
            }
            "cinematic_started" => {
                self.hlae["cinematicActive"] = json!(true);
                if data["clipId"].is_string() {
                    self.hlae["cinematicClipId"] = data["clipId"].clone()
                }
                self.hlae["cinematicIsManual"] = json!(data["isManual"]
                    .as_bool()
                    .unwrap_or(data["clipId"] == "in_game_preview"));
                self.status()
            }
            "cinematic_finished" => {
                if data["clipId"].is_string()
                    && self.hlae["cinematicClipId"].is_string()
                    && self.hlae["cinematicClipId"] != data["clipId"]
                {
                    return;
                }
                self.hlae["cinematicActive"] = json!(data["waitingForChain"] == true);
                if data["waitingForChain"] != true {
                    self.hlae["cinematicIsManual"] = json!(false);
                    self.hlae["cinematicClipId"] = V::Null
                }
                self.status();
                if data["isManual"] != true
                    && t < int(&self.hlae["cinematicTakeoverUntil"])
                        .max(int(&self.hlae["manualSuppressUntil"]))
                {
                    return;
                }
                if !self.cine.active.is_null() {
                    self.cine.active["endsAt"] = json!(t);
                    self.evaluate(t, false)
                }
                if data["waitingForChain"] == true && self.cine.active.is_null() {
                    self.stop(self.strategy["autoSwitchEnabled"] == true, V::Null);
                }
            }
            "save_preset_request"
                if valid_points(&data["waypoints"], 2500) && arr(&data["waypoints"]).len() >= 2 =>
            {
                self.hlae["waypoints"] = data["waypoints"].clone();
                self.recorder = None;
                let b = if self.hlae["recordingMode"] == true {
                    merge(self.hlae["recorderMenu"].clone(), data)
                } else {
                    data.clone()
                };
                if let Err(msg) = self.record(&b) {
                    self.notice(json!({"action":"save_error","tone":"warn","message":msg}))
                }
            }
            "recorder_menu_action" => {
                self.menu(data);
            }
            _ => (),
        }
    }
    pub(super) fn recorder(&mut self) -> V {
        if self.recorder.is_none() {
            let mut menu = self.hlae["recorderMenu"].clone();
            let live = self.live.fresh(now());
            let map = self.live.map();
            let target = self
                .zones
                .iter()
                .find(|z| z["id"] == menu["targetZoneId"] && (!live || z["map"] == map))
                .unwrap_or(&V::Null);
            let map = target["map"].as_str().unwrap_or(map);
            if target.is_null() {
                menu["targetZoneId"] = json!("");
                self.hlae["recorderMenu"]["targetZoneId"] = json!("")
            }
            let list=self.zones.iter().filter(|z|z["map"]==map).map(|z|json!({"id":z["id"],"name":z["name"],"cameraCount":arr(&z["cameras"]).len(),"triggerType":z["trigger"]["type"]})).collect::<Vec<_>>();
            let shots=arr(&target["cameras"]).iter().map(|c|json!({"id":c["id"],"name":c["name"],"weight":c["weight"],"durationSec":c["camera"]["durationSec"],"lookAtMode":c["camera"]["lookAtMode"],"waypointsCount":arr(&c["waypoints"]).len(),"stopOnPlayerExit":c["stopOnPlayerExit"]})).collect::<Vec<_>>();
            menu = merge(
                menu,
                &json!({"availableZones":list,"targetZoneName":s(&target["name"]),"targetZoneCameras":shots,"nextCameraIndex":shots.len()+1}),
            );
            let pts = arr(&self.hlae["waypoints"]);
            let length = pts
                .windows(2)
                .map(|pair| {
                    ["x", "y", "z"]
                        .iter()
                        .map(|k| (n(&pair[0][k]) - n(&pair[1][k])).powi(2))
                        .sum::<f64>()
                        .sqrt()
                })
                .sum::<f64>()
                .round();
            self.recorder = Some(
                json!({"waypoints":pts,"waypointsCount":pts.len(),"pathLength":length,"estimatedSpeed":(length/n(&menu["durationSec"]).max(0.3)).round(),"map":map,"menu":menu}),
            );
        }
        let mut data = self.recorder.clone().unwrap();
        for k in ["recordingMode", "pathRecActive", "lastNotice"] {
            data[k] = self.hlae[k].clone()
        }
        data["view"] = self.hlae["lastView"].clone();
        data
    }
    fn menu(&mut self, b: &V) -> V {
        let m = &mut self.hlae["recorderMenu"];
        for k in [
            "menuOpen",
            "lockTargetAfterSave",
            "autoClearAfterSave",
            "stopOnPlayerExit",
        ] {
            if b[k].is_boolean() {
                m[k] = b[k].clone()
            }
        }
        if b["selectedRow"].is_number() {
            m["selectedRow"] = json!(int(&b["selectedRow"]).rem_euclid(7))
        }
        if b["targetZoneId"].is_string()
            && (b["targetZoneId"] == "" || self.zones.iter().any(|z| z["id"] == b["targetZoneId"]))
        {
            m["targetZoneId"] = b["targetZoneId"].clone()
        }
        if (0.3..=180.).contains(&n(&b["durationSec"])) {
            m["durationSec"] = json!((n(&b["durationSec"]) * 100.).round() / 100.)
        }
        if b["cameraWeight"].is_number() {
            m["cameraWeight"] = json!(n(&b["cameraWeight"]).round().clamp(5., 100.))
        }
        let looks = json!(["blend", "path", "track_centroid", "track_lead"]);
        let types = json!([
            "zone_entry",
            "zone_empty",
            "combat_third_person",
            "match_pause",
            "round_freeze_start",
            "bomb_planted"
        ]);
        if arr(&looks).contains(&b["lookAtMode"]) {
            m["lookAtMode"] = b["lookAtMode"].clone()
        }
        if arr(&types).contains(&b["triggerType"]) {
            m["triggerType"] = b["triggerType"].clone()
        }
        let action = s(&b["action"]);
        let dir = if action.ends_with("prev") || action == "prev_row" {
            -1
        } else {
            1
        };
        let row = int(&m["selectedRow"]);
        let rotate = |m: &mut V, k: &str, v: V| {
            let vs = arr(&v);
            let len = vs.len() as i64;
            let index = vs
                .iter()
                .position(|x| x == &m[k] || x.is_number() && n(x) == n(&m[k]))
                .map(|i| (i as i64 + dir).rem_euclid(len))
                .unwrap_or(if dir > 0 { 0 } else { len - 1 });
            m[k] = vs[index as usize].clone()
        };
        match action {
            "toggle_menu" => m["menuOpen"] = json!(m["menuOpen"] != true),
            "prev_row" | "next_row" => m["selectedRow"] = json!((row + dir).rem_euclid(7)),
            "target_prev" | "target_next" | "val_next" | "val_prev" => {
                match if action.starts_with("target") { 0 } else { row } {
                    0 => {
                        let mut ids = vec![json!("")];
                        ids.extend(
                            self.zones
                                .iter()
                                .filter(|z| z["map"] == self.live.map())
                                .map(|z| z["id"].clone()),
                        );
                        rotate(m, "targetZoneId", V::Array(ids))
                    }
                    1 | 2 | 6 => {
                        let k = match row {
                            1 => "lockTargetAfterSave",
                            2 => "autoClearAfterSave",
                            _ => "stopOnPlayerExit",
                        };
                        m[k] = json!(m[k] != true)
                    }
                    3 => rotate(m, "durationSec", json!([3, 4, 5, 5.5, 6.5, 8, 10, 12])),
                    4 => rotate(m, "lookAtMode", looks),
                    5 if m["targetZoneId"] == "" => rotate(m, "triggerType", types),
                    _ => rotate(m, "cameraWeight", json!([25, 40, 50, 65, 80, 100])),
                }
            }
            _ => (),
        }
        let mut prefs = m.clone();
        for k in ["menuOpen", "selectedRow", "targetZoneId"] {
            prefs.as_object_mut().unwrap().remove(k);
        }
        if prefs != self.controls["recorder"] {
            self.controls["recorder"] = prefs;
            self.save()
        }
        self.recorder = None;
        self.sync_prefs();
        self.status();
        self.evaluate(now(), false);
        self.recorder()
    }
    pub(super) fn hlae_api(&mut self, m: &str, p: &str, b: &V) -> Answer {
        let ret = b["returnToPov"]
            .as_bool()
            .unwrap_or(self.strategy["autoSwitchEnabled"] == true);
        Ok(match (m, p) {
            ("GET", "hlae/status") => self.hlae.clone(),
            ("POST", "hlae/recording-mode") => {
                let on = b["enabled"]
                    .as_bool()
                    .unwrap_or(self.hlae["recordingMode"] != true);
                self.hlae["recordingMode"] = json!(on);
                let sent = self.send("set_recording_mode", json!({"enabled":on}));
                if on {
                    self.sync_prefs()
                } else {
                    self.hlae["pathRecActive"] = json!(false)
                }
                self.notice(json!({"action":if on{"entered_recording_mode"}else{"exited_recording_mode"},"key":"F4","tone":if on{"info"}else{"warn"},"message":if on{"已进入 HLAE 运镜打点模式（F5 打点 · F7 试飞 · F8 保存 · F4 退出）"}else{"已退出 HLAE 运镜打点模式"}}));
                self.evaluate(now(), false);
                json!({"ok":true,"recordingMode":on,"sent":sent})
            }
            ("POST", "hlae/recorder-menu") => json!({"ok":true,"recorder":self.menu(b)}),
            ("POST", "hlae/manual-spec") => {
                self.manual(int(&b["slot"]), now());
                json!({"ok":true,"switches":self.switches(now())})
            }
            ("POST", "hlae/waypoints") => {
                let pts = b.get("waypoints").cloned().unwrap_or(json!([]));
                if !valid_points(&pts, 2500) {
                    return Err("无效航点".into());
                }
                self.points(pts);
                json!({"waypoints":self.hlae["waypoints"]})
            }
            ("POST", "hlae/capture-waypoint") => {
                json!({"sent":self.send("capture_waypoint",json!({"fov":b["fov"]}))})
            }
            ("POST", "hlae/play") => {
                let sent = self.play(b, true, ret);
                json!({"sent":sent,"returnToPov":ret,"status":self.hlae})
            }
            ("POST", "hlae/stop") => json!({"sent":self.stop(ret,V::Null),"returnToPov":ret}),
            ("POST", "hlae/record") => return self.record(b),
            _ => return Err("无效的 HLAE 操作".into()),
        })
    }
}
