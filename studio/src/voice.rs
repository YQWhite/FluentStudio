//! OOPZ REST client and local bindings. No worker process or browser automation.
//! Uses the application's own, explicitly selected BOT profile and Windows DPAPI.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use cloud::simple;
use md5::Md5;
use rsa::{
    pkcs1::DecodeRsaPrivateKey,
    pkcs1v15::SigningKey,
    pkcs8::DecodePrivateKey,
    signature::{SignatureEncoding, Signer},
    RsaPrivateKey,
};
use rtc::Rtc;
use sha2::{Digest, Sha256};
use std::io::Read;
mod login;
const IDS: [&str; 2] = ["A", "B"];
fn rows(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn steam(s: &str) -> bool {
    s.len() == 17 && s.starts_with("7656119") && s.bytes().all(|c| c.is_ascii_digit())
}
fn slot(s: &V, id: &V) -> Option<&'static str> {
    IDS.into_iter().find(|k| {
        let pool = text(&s["teams"][*k], "poolId");
        *id == if pool.is_empty() { *k } else { pool }
    })
}
fn valid_team(s: &V, id: &V) -> bool {
    slot(s, id).is_some() || rows(&s["library"]["teams"]).iter().any(|t| t["id"] == *id)
}
fn fresh(id: &str) -> V {
    json!({"id":id,"account":null,"teamId":"","area":null,"channel":null,"bindings":[],"phase":"offline","error":"","loginMessage":"","members":[],"loggedIn":false,"busy":false,"updatedAt":0,"saved":false})
}
fn profile(base: &Path, user: &str) -> PathBuf {
    base.join(format!("{}.json", &cloud::hash(user)[..32]))
}
fn plain(blob: &str) -> Reply {
    let data = STANDARD.decode(blob).map_err(|_| "语音配置格式无效")?;
    let bytes = native::protect("unprotect", &data)?;
    let cfg: V = serde_json::from_slice(&bytes).map_err(|_| "语音配置格式无效")?;
    if !simple(text(&cfg, "person_uid"))
        || ["device_id", "jwt_token", "private_key"]
            .iter()
            .any(|k| text(&cfg, k).is_empty())
    {
        return Err("语音授权资料不完整".into());
    }
    Ok(cfg)
}
fn bots_from(v: &V) -> [V; 2] {
    IDS.map(|id|{
 let mut b=fresh(id);let Some(item)=rows(&v["bots"]).iter().find(|x|x["id"]==id)else{return b};
 if simple(text(&item["account"],"uid")){b["account"]=json!({"uid":item["account"]["uid"],"name":item["account"]["name"]})}
 for k in ["area","channel"]{if simple(text(&item[k],"id")){b[k]=json!({"id":item[k]["id"],"name":item[k]["name"]})}}
 if simple(text(item,"teamId")){b["teamId"]=item["teamId"].clone()}
 b["bindings"]=V::Array(rows(&item["bindings"]).iter().filter(|e|["channel","uid","teamId"].iter().all(|k|simple(text(e,k)))&&steam(text(e,"steamId"))).take(1500).map(|e|json!({"channel":e["channel"],"uid":e["uid"],"steamId":e["steamId"],"teamId":e["teamId"]})).collect());
 b["saved"]=json!(item["session"].is_string()&&plain(text(item,"session")).is_ok());
 b
 })
}
struct Session {
    owner: String,
    file: PathBuf,
    saved: V,
    bots: [V; 2],
    rooms: [String; 2],
    pending: Vec<V>,
    epoch: u64,
    logins: [Option<Arc<login::Attempt>>; 2],
    room_revision: [u64; 2],
    profile_cursor: [usize; 2],
}
impl Session {
    fn open(dir: &Path, user: &str, epoch: u64) -> Self {
        let file = profile(dir, user);
        let saved = read_json(&file);
        let bots = bots_from(&saved);
        Self {
            owner: user.to_owned(),
            file,
            saved,
            bots,
            rooms: Default::default(),
            pending: vec![],
            epoch,
            logins: Default::default(),
            room_revision: [0; 2],
            profile_cursor: [0; 2],
        }
    }
    pub(crate) fn portable(&self) -> V {
        json!({"bots":IDS.into_iter().map(|id| { let i=usize::from(id=="B"); let b=&self.bots[i]; json!({"id":id,"area":b["area"],"channel":b["channel"],"teamId":b["teamId"],"bindings":b["bindings"]}) }).collect::<Vec<_>>()})
    }
    pub(crate) fn apply_portable(&mut self, v:&V, settings:&V) -> Result<(),String> {
        let bot_rows=v["bots"].as_array().ok_or("语音队伍成员配置无效")?;
        if bot_rows.len()!=2 || !IDS.iter().all(|id|bot_rows.iter().any(|b|b["id"]==*id)){return Err("语音队伍成员配置无效".into())}
        let before=(self.saved.clone(),self.bots.clone());
        for id in IDS {
            let input=bot_rows.iter().find(|b|b["id"]==id).unwrap();
            if !input.as_object().is_some_and(|m|m.keys().all(|k|matches!(k.as_str(),"id"|"area"|"channel"|"teamId"|"bindings"))){return Err("语音队伍成员配置无效".into())}
            if !input["teamId"].is_null() && input["teamId"]!="" && !valid_team(settings,&input["teamId"]){return Err("语音队伍配置无效".into())}
            for bind in rows(&input["bindings"]){if !simple(text(bind,"uid"))||!simple(text(bind,"channel"))||!steam(text(bind,"steamId"))||!valid_team(settings,&bind["teamId"]){return Err("语音成员映射无效".into())}}
            let i=usize::from(id=="B"); self.bots[i]["area"]=input["area"].clone();self.bots[i]["channel"]=input["channel"].clone();self.bots[i]["teamId"]=input["teamId"].clone();self.bots[i]["bindings"]=input["bindings"].clone();
        }
        if let Err(e)=self.persist(){self.saved=before.0;self.bots=before.1;return Err(e)} Ok(())
    }
    fn restore(&mut self, path: &Path) -> Result<(), String> {
        let m = path.symlink_metadata().map_err(err)?;
        if path.file_name() != self.file.file_name() {
            return Err("文件名与当前 Studio 身份不匹配。请使用保存备份时的 Studio 身份，并保留原始文件名。".into());
        }
        if m.len() > 2 * 1024 * 1024
            || !m.is_file()
            || m.is_symlink()
        {
            return Err("请选择当前 Studio 身份保存的原始语音配置文件".into());
        }
        if self
            .bots
            .iter()
            .any(|b| b["loggedIn"] == true || b["busy"] == true)
        {
            return Err("请先断开两个 BOT".into());
        }
        let next = read_json(path);
        let list = rows(&next["bots"]);
        if next["version"] != 1
            || list.len() != 2
            || !IDS.iter().all(|id| list.iter().any(|b| b["id"] == *id))
        {
            return Err("语音备份格式无效".into());
        }
        let bots = bots_from(&next);
        if !list.iter().any(|item| !text(item, "session").is_empty()) {
            return Err("备份没有保存任何 BOT 登录信息，当前配置未更改。".into());
        }
        if bots.iter().any(|bot| bot["saved"] != true && list.iter().any(|item|
            item["id"] == bot["id"] && !text(item, "session").is_empty())) {
            return Err("无法读取备份中的 BOT 登录信息。旧版加密格式或其他 Windows 用户的备份可能不兼容，当前配置未更改。".into());
        }
        if self.file.exists() {
            fs::copy(
                &self.file,
                self.file.with_extension(format!("{}.bak", Uuid::new_v4())),
            )
            .map_err(err)?;
        }
        save_json(&self.file, &next)?;
        self.bots = bots;
        self.saved = next;
        self.epoch += 1;
        Ok(())
    }
    fn public(&self) -> V {
        let mut bots = self.bots.clone();
        for b in &mut bots {
            let channel = b["channel"]["id"].clone();
            b["bindings"]
                .as_array_mut()
                .unwrap()
                .retain(|e| e["channel"] == channel)
        }
        json!(bots)
    }
    fn auth(&self, i: usize) -> Reply {
        let saved = rows(&self.saved["bots"])
            .iter()
            .find(|b| b["id"] == IDS[i])
            .ok_or("请先恢复语音授权")?;
        plain(text(saved, "session"))
    }
    fn same_room(&self, i: usize, epoch: u64, revision: u64, room: &str, channel: &str) -> bool {
        self.epoch == epoch && self.room_revision[i] == revision
            && self.rooms[i] == room && self.bots[i]["channel"]["id"] == channel
    }
    fn persist(&mut self) -> Result<(), String> {
        let list=IDS.map(|id|{let i=usize::from(id=="B");let b=&self.bots[i];
 let mut item=json!({"id":id,"bindings":b["bindings"],"area":b["area"],"channel":b["channel"],"account":b["account"],"teamId":b["teamId"]});
 if let Some(saved)=rows(&self.saved["bots"]).iter().find(|b|b["id"]==id && b["session"].is_string()){
    // Binding edits are not a sign-out. Preserve older encrypted slots too.
    item["session"]=saved["session"].clone()
 }item});
        let data = json!({"version":1,"bots":list});
        save_json(&self.file, &data)?;
        self.saved = data;
        Ok(())
    }
    fn accept_login(&mut self, i: usize, auth: &V, detail: &V) -> Reply {
        let uid = text(auth, "person_uid");
        if detail["uid"] != uid { return Err("OOPZ 账号不匹配".into()); }
        if self.bots[1-i]["loggedIn"] == true && self.bots[1-i]["account"]["uid"] == uid {
            return Err("两个 BOT 必须使用不同账号".into());
        }
        let encrypted = STANDARD.encode(native::protect("protect", auth.to_string().as_bytes())?);
        let previous = (self.saved.clone(), self.bots[i].clone());
        let mut items = rows(&self.saved["bots"]).to_vec();
        items.retain(|item| item["id"] != IDS[i]);
        items.push(json!({"id":IDS[i],"session":encrypted}));
        self.saved["bots"] = json!(items);
        let bot = &mut self.bots[i];
        bot["account"] = json!({"uid":uid,"name":detail["name"],"pid":detail["pid"]});
        bot["loggedIn"] = json!(true);
        bot["saved"] = json!(true);
        bot["phase"] = json!("selecting");
        bot["members"] = json!([]);
        bot["loginMessage"] = json!("");
        bot["error"] = json!("");
        if let Err(error) = self.persist() {
            (self.saved, self.bots[i]) = previous;
            return Err(error);
        }
        Ok(json!({"account":self.bots[i]["account"]}))
    }
    fn bind(&mut self, i: usize, p: &V, settings: &V) -> Reply {
        let b = &self.bots[i];
        let uid = text(p, "uid");
        let player = text(p, "steamId");
        let channel = text(&b["channel"], "id").to_string();
        if !simple(&channel)
            || !simple(uid)
            || !rows(&b["members"])
                .iter()
                .any(|m| m["uid"] == uid && m["identityConflict"] != true)
        {
            return Err("请等待 OOPZ 确认此频道成员".into());
        }
        if !valid_team(settings, &p["teamId"]) || (!player.is_empty() && !steam(player)) {
            return Err("队伍或 SteamID 无效".into());
        }
        if !player.is_empty()
            && self.bots.iter().enumerate().any(|(n, b)| {
                rows(&b["bindings"]).iter().any(|e| {
                    e["steamId"] == player
                        && e["channel"] == b["channel"]["id"]
                        && (n != i || e["uid"] != uid)
                })
            })
        {
            return Err("此 SteamID 已绑定另一位频道成员".into());
        }
        let b = &mut self.bots[i];
        let items = b["bindings"].as_array_mut().unwrap();
        items.retain(|e| e["uid"] != uid || e["channel"] != channel);
        if !player.is_empty() {
            items.push(json!({"uid":uid,"channel":channel,"steamId":player,"teamId":p["teamId"]}));
            if items.len() > 1500 {
                items.remove(0);
            }
        }
        self.persist()?;
        Ok(json!({}))
    }
}
pub struct Voice {
    dir: PathBuf,
    session: Mutex<Session>,
    rtc: Rtc,
    ready: bool,
}
impl Voice {
    pub fn new(profile: &Path, res: &Path) -> Result<Self, String> {
        let dir = profile.join("voice");
        fs::create_dir_all(&dir).map_err(err)?;
        let session = Mutex::new(Session::open(&dir, "local", 0));
        Ok(Self {
            dir,
            session,
            rtc: Rtc::new(res),
            ready: res.join("rtc/agora_rtc_sdk.dll").is_file(),
        })
    }
    pub fn health(&self) -> V {
        let session = lock(&self.session);
        let time = now();
        let bots=session.bots.iter().map(|b|{
 let members=rows(&b["members"]);
 let count=|k:&str|members.iter().filter(|m|m[k]==true).count();
 json!({"id":b["id"],"signedIn":b["loggedIn"],"phase":b["phase"],"fresh":b["updatedAt"].as_i64().is_some_and(|t|time-t<1800),"members":members.len(),"tracks":count("connected"),"published":count("published"),"speaking":count("speaking"),"identityConflicts":count("identityConflict"),
 "unresolved":members.iter().filter(|m|text(m,"rtc").is_empty()).count(),
 "streamMapped":members.iter().filter(|m|matches!(text(m,"identitySource"),"stream"|"profile+stream")).count(),
 "bindings":rows(&b["bindings"]).iter().filter(|x|x["channel"]==b["channel"]["id"]).count(),"hasError":!text(b,"error").is_empty()})
 }).collect::<Vec<_>>();
        json!({"nativeRtc":self.ready,"bots":bots})
    }
    pub fn busy(&self) -> bool {
        lock(&self.session)
            .bots
            .iter()
            .any(|b| b["busy"] == true || b["loggedIn"] == true)
    }
    pub fn shutdown(&self, h: &Hub) {
        for attempt in lock(&self.session).logins.iter().flatten() {
            attempt.cancel("Studio 正在退出");
        }
        for id in IDS {
            self.rtc.leave(id)
        }
        self.poll(h)
    }
    pub(crate) fn portable(&self)->V{lock(&self.session).portable()}
    pub(crate) fn apply_portable(&self,v:&V,settings:&V)->Result<(),String>{lock(&self.session).apply_portable(v,settings)}
    pub fn scope(&self, user: &str) {
        let mut s = lock(&self.session);
        if user == s.owner {
            return;
        }
        for attempt in s.logins.iter().flatten() { attempt.cancel("Studio 身份已切换，请重新登录。"); }
        for id in IDS {
            self.rtc.leave(id);
        }
        drop(self.rtc.drain());
        *s = Session::open(&self.dir, user, s.epoch + 1)
    }
    // Consider only this user's still-encrypted legacy slots. A new login,
    // explicit logout or a binding change while the helper runs always wins.
    pub(crate) fn legacy_slots(&self, owner: &str) -> V {
        let s = lock(&self.session);
        let mut slots = json!({});
        if s.owner == owner {
            for (i, id) in IDS.iter().enumerate() {
                if s.bots[i]["loggedIn"] == true
                    || s.bots[i]["busy"] == true
                    || s.bots[i]["saved"] == true
                {
                    continue;
                }
                if let Some(saved) = rows(&s.saved["bots"]).iter().find(|b| b["id"] == *id) {
                    let blob = text(saved, "session");
                    if STANDARD
                        .decode(blob)
                        .is_ok_and(|b| b.starts_with(b"v10") || b.starts_with(b"v11"))
                    {
                        slots[*id] = json!(blob);
                    }
                }
            }
        }
        slots
    }
    pub(crate) fn adopt_legacy(
        &self,
        h: &Hub,
        owner: &str,
        slots: &V,
        result: &V,
    ) -> Result<usize, String> {
        let mut s = lock(&self.session);
        if s.owner != owner || h.cloud.identity() != owner {
            return Err("账号已切换，未导入语音登录".into());
        }
        if read_json(&s.file) != s.saved {
            return Err("语音设置已更改，请重新打开客户端后重试".into());
        }
        let mut next = s.saved.clone();
        let mut converted = Vec::new();
        for (i, id) in IDS.iter().enumerate() {
            if s.bots[i]["loggedIn"] == true
                || s.bots[i]["busy"] == true
                || s.bots[i]["saved"] == true
                || !slots[*id].is_string()
            {
                continue;
            }
            let Some(item) = next["bots"]
                .as_array_mut()
                .and_then(|list| list.iter_mut().find(|b| b["id"] == *id))
            else {
                continue;
            };
            if item["session"] != slots[*id] {
                continue;
            }
            let Some(sealed) = result[*id].as_str() else {
                continue;
            };
            let Ok(auth) = plain(sealed) else { continue };
            if item["account"]["uid"].is_string() && auth["person_uid"] != item["account"]["uid"] {
                continue;
            }
            item["session"] = json!(sealed);
            converted.push(i);
        }
        if !converted.is_empty() {
            fs::copy(
                &s.file,
                s.file.with_extension(format!("{}.bak", Uuid::new_v4())),
            )
            .map_err(err)?;
            save_json(&s.file, &next)?;
            s.saved = next;
            for i in &converted {
                s.bots[*i]["saved"] = json!(true);
            }
            drop(s);
            self.publish(h);
        }
        Ok(converted.len())
    }
    pub fn snapshot(&self) -> V {
        let session = lock(&self.session);
        json!({"runtime":{"phase":if self.ready{"ready"}else{"missing"},"progress":1,"error":""},"bots":session.public()})
    }
    fn publish(&self, h: &Hub) {
        let _ = h
            .updates
            .send(json!({"topic":"voice-state","value":self.snapshot()}));
    }
    fn login(&self, h: &Hub, i: usize) -> Reply {
        let (epoch, attempt) = {
            let mut s = lock(&self.session);
            if s.bots[i]["busy"] == true { return Err("请等待当前操作完成".into()); }
            if s.bots[i]["loggedIn"] == true { return Err("请先退出此 BOT 账号".into()); }
            let attempt = login::Attempt::new();
            s.logins[i] = Some(attempt.clone());
            s.bots[i]["phase"] = json!("awaiting-code");
            s.bots[i]["busy"] = json!(true);
            s.bots[i]["loggedIn"] = json!(false);
            s.bots[i]["members"] = json!([]);
            s.bots[i]["error"] = json!("");
            s.bots[i]["loginMessage"] = json!(login::NOT_CONNECTED);
            (s.epoch, attempt)
        };
        self.publish(h);
        let result = (|| {
            let auth = login::authorize(&h.profile, IDS[i], attempt.clone())?;
            {
                let mut s = lock(&self.session);
                attempt.check()?;
                if s.epoch != epoch { return Err("工作身份已更换".into()); }
                s.bots[i]["phase"] = json!("logging-in");
                s.bots[i]["loginMessage"] = json!("正在核对 BOT 账号资料…");
            }
            self.publish(h);
            let uid = text(&auth, "person_uid");
            let detail = api(&auth, "GET",
                &format!("/client/v1/person/v2/selfDetail?uid={uid}"), &V::Null)?;
            let mut s = lock(&self.session);
            attempt.check()?;
            if s.epoch != epoch { return Err("工作身份已更换".into()); }
            s.accept_login(i, &auth, &detail)
        })();
        {
            let mut s = lock(&self.session);
            if s.epoch == epoch {
                s.logins[i] = None;
                s.bots[i]["busy"] = json!(false);
                s.bots[i]["loginMessage"] = json!("");
                if let Err(error) = &result {
                    s.bots[i]["phase"] = json!("offline");
                    s.bots[i]["error"] = json!(error);
                }
            }
        }
        self.publish(h);
        result
    }
    pub fn invoke(&self, h: &Hub, p: &V) -> Reply {
        let a = text(p, "action");
        match a{
 "status"|"cancel-install"=>return Ok(self.snapshot()),
 "install"=>{let state=self.snapshot();if state["runtime"]["phase"]!="ready"{return Err("预览版缺少原生 RTC 组件，请恢复 resources/rtc".into())}return Ok(state)},
 "gsi-players"=>{let l=lock(&h.live);return Ok(if !l.demo&&now()-l.last<15000{l.engine.voice_players.clone()}else{json!([])})},
 "asr-settings"=>return h.listen.asr(p),
 "import-studio-profile"=>{
 let epoch = lock(&self.session).epoch;
 let mut dialog = studio_file_dialog()
     .set_title("选择 Studio 语音备份")
     .add_filter("Studio 语音备份 (*.json)", &["json"]);
 if let Some(dir) = env::var_os("APPDATA").map(PathBuf::from)
     .map(|base| base.join("Fluent Studio").join("voice")).filter(|path| path.is_dir()) {
     dialog = dialog.set_directory(dir);
 }
 let Some(path) = dialog.pick_file() else { return Ok(json!({"canceled":true})) };
 {
     let mut session = lock(&self.session);
     if session.epoch != epoch { return Err("Studio 身份或配置已切换，请重新选择备份。".into()); }
     session.restore(&path)?;
 }
 self.publish(h);
 return Ok(json!({"restored":true}))
 },
 "login-sms"|"cancel-login"=>{
     let i = IDS.iter().position(|id| p["id"] == *id).ok_or("请选择 BOT A 或 B")?;
     if a == "cancel-login" {
         if let Some(attempt) = &lock(&self.session).logins[i] {
             attempt.cancel("已取消本次 OOPZ 登录。");
         }
         return Ok(V::Null);
     }
     return self.login(h, i);
 },
 _=>{}
 }
        let i = IDS
            .iter()
            .position(|id| p["id"] == *id)
            .ok_or("请选择 BOT A 或 B")?;
        let (epoch, bot, auth) = {
            let mut s = lock(&self.session);
            if s.bots[i]["busy"] == true {
                return Err("请等待当前操作完成".into());
            }
            if a == "binding" {
                let settings = lock(&h.live).settings.clone();
                let before = s.bots[i].clone();
                let result = s.bind(i, p, &settings);
                if result.is_err() {
                    s.bots[i] = before
                }
                drop(s);
                self.publish(h);
                return result;
            }
            if a != "resume" && a != "logout" && s.bots[i]["loggedIn"] != true {
                return Err("请先登录此 BOT".into());
            }
            let auth = if a == "logout" {
                s.auth(i).unwrap_or_default()
            } else {
                s.auth(i)?
            };
            let b = s.bots[i].clone();
            if matches!(a, "join" | "leave" | "logout") {
                s.room_revision[i] = s.room_revision[i].wrapping_add(1);
            }
            s.bots[i]["busy"] = json!(true);
            s.bots[i]["error"] = json!("");
            (s.epoch, b, auth)
        };
        self.publish(h);
        let result = (|| -> Reply {
            let id = IDS[i];
            match a {
                "resume" => {
                    let uid = text(&auth, "person_uid");
                    let detail = api(
                        &auth,
                        "GET",
                        &format!("/client/v1/person/v2/selfDetail?uid={uid}"),
                        &V::Null,
                    )?;
                    if detail["uid"] != uid {
                        return Err("OOPZ 账号不匹配".into());
                    }
                    let mut s = lock(&self.session);
                    if s.epoch != epoch {
                        return Err("工作身份已更换".into());
                    }
                    if s.bots[1 - i]["loggedIn"] == true && s.bots[1 - i]["account"]["uid"] == uid {
                        return Err("两个 BOT 必须使用不同账号".into());
                    }
                    let b = &mut s.bots[i];
                    b["account"] = json!({"uid":uid,"name":detail["name"],"pid":detail["pid"]});
                    b["loggedIn"] = json!(true);
                    b["phase"] = json!("selecting");
                    b["members"] = json!([]);
                    Ok(json!({"account":b["account"]}))
                }
                "areas" => {
                    let v = api(&auth, "GET", "/userSubscribeArea/v1/list", &V::Null)?;
                    Ok(V::Array(
                        rows(&v)
                            .iter()
                            .filter(|v| simple(text(v, "id")))
                            .map(|v| json!({"id":v["id"],"name":v["name"]}))
                            .collect(),
                    ))
                }
                "channels" => channels(&auth, text(p, "area")),
                "join" => {
                    let area = text(&p["area"], "id");
                    let channel = text(&p["channel"], "id");
                    if !valid_team(&lock(&h.live).settings, &p["teamId"])
                        || !simple(channel)
                        || !rows(&channels(&auth, area)?)
                            .iter()
                            .any(|c| c["id"] == channel)
                    {
                        return Err("请选择有效的队伍、域和语音频道".into());
                    }
                    let pid = bot["account"]["pid"]
                        .as_str()
                        .and_then(|s| s.parse::<u32>().ok())
                        .or_else(|| {
                            bot["account"]["pid"]
                                .as_u64()
                                .and_then(|n| u32::try_from(n).ok())
                        })
                        .filter(|n| *n > 0)
                        .ok_or("当前账号缺少 RTC 数字标识")?;
                    let other = lock(&self.session).bots[1 - i].clone();
                    if other["loggedIn"] == true
                        && other["area"]["id"] == area
                        && other["channel"]["id"] == channel
                    {
                        return Err("两个 BOT 需选择不同频道".into());
                    }
                    let sign = api(
                        &auth,
                        "POST",
                        "/area/v2/channel/enter",
                        &json!({"type":"VOICE","area":area,"channel":channel,"fromChannel":"","fromArea":"","password":"","sign":1,"pid":pid.to_string()}),
                    )?;
                    let room = text(&sign, "roomId");
                    let token = [text(&sign, "supplierSign"), text(&sign, "agoraSign")]
                        .into_iter()
                        .find(|t| !t.is_empty())
                        .ok_or("频道未返回 RTC 授权")?;
                    let mut s = lock(&self.session);
                    if s.epoch != epoch {
                        drop(s);
                        let _ = leave(&auth, area, channel);
                        return Err("工作身份已更换".into());
                    }
                    self.rtc.leave(id);
                    if let Err(e) = self.rtc.join(
                        id,
                        "358eebceadb94c2a9fd91ecd7b341602",
                        room,
                        pid,
                        token,
                        &h.listen.directory(),
                    ) {
                        drop(s);
                        let _ = leave(&auth, area, channel);
                        return Err(e);
                    }
                    s.rooms[i] = room.to_owned();
                    let b = &mut s.bots[i];
                    b["phase"] = json!("joining");
                    b["area"] = p["area"].clone();
                    b["channel"] = p["channel"].clone();
                    b["teamId"] = p["teamId"].clone();
                    b["members"] = json!([]);
                    s.persist()?;
                    Ok(json!({}))
                }
                "leave" | "logout" => {
                    self.rtc.leave(id);
                    self.poll(h);
                    {
                        let mut s = lock(&self.session);
                        if s.epoch != epoch {
                            return Err("工作身份已更换".into());
                        }
                        s.rooms[i].clear();
                        if a == "logout" {
                            let before = (s.saved.clone(),s.bots[i].clone());
                            s.bots[i] = fresh(id);
                            if let Some(items)=s.saved["bots"].as_array_mut() {
                                items.retain(|b| b["id"]!=id);
                            }
                            if let Err(e)=s.persist() {
                                (s.saved,s.bots[i])=before;
                                return Err(e)
                            }
                        } else {
                            s.bots[i]["phase"] = json!("selecting");
                            s.bots[i]["members"] = json!([])
                        }
                    }
                    if bot["loggedIn"] == true && bot["phase"] != "selecting" {
                        leave(&auth, text(&bot["area"], "id"), text(&bot["channel"], "id"))?;
                    }
                    Ok(json!({}))
                }
                _ => Err("未知的语音操作".into()),
            }
        })();
        {
            let mut s = lock(&self.session);
            if s.epoch == epoch {
                s.bots[i]["busy"] = json!(false);
                if let Err(e) = &result {
                    s.bots[i]["error"] = json!(e)
                }
            }
        }
        self.publish(h);
        result
    }
}
fn api(auth: &V, verb: &str, path: &str, body: &V) -> Reply {
    api_timeout(auth, verb, path, body, Duration::from_secs(15))
}
fn api_timeout(auth: &V, verb: &str, path: &str, body: &V, timeout: Duration) -> Reply {
    if !cloud::background() {
        return Err("离线回归不连接 OOPZ".into());
    }
    let data = if body.is_null() {
        String::new()
    } else {
        body.to_string()
    };
    let time = now().to_string();
    let pem = text(auth, "private_key");
    let key = RsaPrivateKey::from_pkcs8_pem(pem)
        .or_else(|_| RsaPrivateKey::from_pkcs1_pem(pem))
        .map_err(|_| "无法打开 BOT 的签名凭据")?;
    let digest = format!("{:x}", Md5::digest(format!("{path}{data}")));
    let signature = SigningKey::<Sha256>::new(key).sign(format!("{digest}{time}").as_bytes());
    let mut request = cloud::client()?
        .request(
            verb.parse().map_err(err)?,
            format!("https://gateway.oopz.cn{path}"),
        )
        .timeout(timeout)
        .header("Oopz-Sign", STANDARD.encode(signature.to_bytes()))
        .header("Oopz-Request-Id", Uuid::new_v4().to_string())
        .header("Oopz-Time", time)
        .header("Oopz-App-Version-Number", "69514")
        .header("Oopz-Channel", "Web")
        .header("Oopz-Platform", "windows")
        .header("Oopz-Web", "true")
        .header("Oopz-Device-Id", text(auth, "device_id"))
        .header("Oopz-Person", text(auth, "person_uid"))
        .header("Oopz-Signature", text(auth, "jwt_token"))
        .header("Origin", "https://web.oopz.cn");
    if !data.is_empty() {
        request = request
            .header("content-type", "application/json")
            .body(data)
    }
    let response = request.send().map_err(|_| "无法连接 OOPZ")?;
    if !response.status().is_success() {
        return Err(format!("OOPZ 授权或请求失败 ({})", response.status()));
    }
    let mut v: V =
        serde_json::from_reader(response.take(4 * 1024 * 1024)).map_err(|_| "OOPZ 响应无效")?;
    if v["status"] != true && v["status"] != 1 && v["status"] != "true" && v["status"] != "1" {
        return Err("OOPZ 未接受请求，请确认授权与频道权限".into());
    }
    Ok(v["data"].take())
}
fn channels(auth: &V, area: &str) -> Reply {
    if !simple(area) {
        return Err("无效的域".into());
    }
    let v = api(
        auth,
        "GET",
        &format!("/client/v1/area/v1/detail/v1/channels?area={area}"),
        &V::Null,
    )?;
    let mut list = vec![];
    for group in rows(&v) {
        for c in rows(&group["channels"]) {
            if simple(text(c, "id")) && matches!(text(c, "type"), "VOICE" | "AUDIO") {
                list.push(json!({"id":c["id"],"name":format!("{} / {}",text(group,"name"),text(c,"name"))}))
            }
        }
    }
    Ok(V::Array(list))
}
fn leave(auth: &V, area: &str, channel: &str) -> Reply {
    let uid = text(auth, "person_uid");
    if !simple(area) || !simple(channel) || !simple(uid) {
        return Err("频道信息无效".into());
    }
    api(auth,"DELETE",&format!("/client/v1/area/v1/member/v1/removeFromChannel?area={area}&channel={channel}&target={uid}"),&V::Null)
}

fn profile_pid(value: &V) -> Option<u32> {
    value.as_u64().and_then(|v| u32::try_from(v).ok())
        .or_else(|| value.as_str().and_then(|v| v.parse().ok())).filter(|v| *v > 0)
}
fn roster_ids(value: &V, channel: &str, own: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    rows(&value["channelMembers"][channel]).iter().filter_map(|member| {
        let id = text(member, "uid");
        (simple(id) && id != own && seen.insert(id.to_owned())).then(|| id.to_owned())
    }).take(500).collect()
}
fn roster_members(ids: &[String], profiles: &[V]) -> V {
    V::Array(ids.iter().map(|uid| {
        let person = profiles.iter().find(|p| p["uid"] == *uid).unwrap_or(&V::Null);
        json!({"uid":uid,"pid":person["pid"],"name":person["name"].as_str().filter(|v|!v.is_empty()).unwrap_or(uid),
            "inChannel":true,"micMuted":person["micMuted"]})
    }).collect())
}
fn roster(auth: &V, area: &str, channel: &str, cursor: usize, confirmed: impl FnOnce(&[String])) -> Reply {
    let v = api(
        auth,
        "POST",
        "/area/v3/channel/membersByChannels",
        &json!({"area":area,"channels":[channel]}),
    )?;
    let ids = roster_ids(&v, channel, text(auth,"person_uid"));
    confirmed(&ids);
    let mut profiles = vec![];
    for batch in ids.chunks(30) {
        // Membership is authoritative. An optional profile lookup must not
        // remove a member or clear an already established stream identity.
        if let Ok(result) = api_timeout(
            auth,
            "POST",
            "/client/v1/person/v1/personInfos",
            &json!({"persons":batch,"commonIds":[]}),
            Duration::from_secs(2),
        ) { profiles.extend(rows(&result).iter().cloned()); }
    }
    let missing: Vec<_> = ids.iter().filter(|uid| !profiles.iter().any(|p|
        p["uid"].as_str() == Some(uid.as_str()) && profile_pid(&p["pid"]).is_some())).cloned().collect();
    if !missing.is_empty() {
        // Match the old worker's bounded individual retry. Rotate attempts so
        // a large room does not repeatedly retry only its first three members.
        let retry: Vec<_> = missing.iter().cycle().skip(cursor % missing.len())
            .take(3.min(missing.len())).cloned().collect();
        let extra: Vec<V> = thread::scope(|scope| {
            let jobs: Vec<_> = retry.iter().map(|uid| scope.spawn(move || api_timeout(
                auth, "POST", "/client/v1/person/v1/personInfos",
                &json!({"persons":[uid],"commonIds":[]}), Duration::from_secs(2)).ok())).collect();
            jobs.into_iter().filter_map(|job|job.join().ok().flatten()).collect()
        });
        for result in extra {
            for person in rows(&result) {
                if !ids.iter().any(|uid| person["uid"] == *uid) || profile_pid(&person["pid"]).is_none() { continue; }
                if let Some(previous) = profiles.iter_mut().find(|p| p["uid"] == person["uid"]) {
                    *previous = person.clone();
                } else { profiles.push(person.clone()); }
            }
        }
    }
    Ok(roster_members(&ids, &profiles))
}
impl Voice {
    fn update_roster(&self, h: &Hub, i: usize) -> Result<(), String> {
        let (epoch, revision, cursor, b, auth, room) = {
            let mut state = lock(&self.session);
            if state.rooms[i].is_empty() || state.bots[i]["busy"] == true {
                return Ok(());
            }
            let cursor = state.profile_cursor[i];
            state.profile_cursor[i] = cursor.wrapping_add(3);
            (
                state.epoch,
                state.room_revision[i],
                cursor,
                state.bots[i].clone(),
                state.auth(i)?,
                state.rooms[i].clone(),
            )
        };
        let area = text(&b["area"], "id");
        let channel = text(&b["channel"], "id");
        let members = roster(&auth, area, channel, cursor, |ids| {
            let state = lock(&self.session);
            if state.same_room(i, epoch, revision, &room, channel) {
                self.rtc.roster(IDS[i], &roster_members(ids, &[]));
            }
        });
        let renew = if members.is_ok() && self.rtc.snapshot(IDS[i])["renewToken"] == true {
            api(
                &auth,
                "POST",
                "/area/v2/channel/enter",
                &json!({"type":"VOICE","area":area,"channel":channel,"fromChannel":channel,"fromArea":area,"password":"","sign":1,"pid":b["account"]["pid"]}),
            ).map(Some)
        } else {
            Ok(None)
        };
        let mut state = lock(&self.session);
        if state.same_room(i, epoch, revision, &room, channel) {
            match members {
                Ok(members) => self.rtc.roster(IDS[i], &members),
                Err(error) => {
                    self.rtc.roster(IDS[i], &json!([]));
                    state.bots[i]["error"] = json!("频道成员暂不可用，正在重试");
                    return Err(error);
                }
            }
            // A renewal failure keeps the last successfully confirmed roster.
            if let Some(sign) = renew? {
                let token = [text(&sign, "supplierSign"), text(&sign, "agoraSign")]
                    .into_iter()
                    .find(|v| !v.is_empty())
                    .ok_or("更新频道授权失败")?;
                let pid = b["account"]["pid"]
                    .as_str()
                    .and_then(|v| v.parse::<u32>().ok())
                    .or_else(|| {
                        b["account"]["pid"]
                            .as_u64()
                            .and_then(|n| u32::try_from(n).ok())
                    })
                    .ok_or("无法更新授权")?;
                self.rtc.join(
                    IDS[i],
                    "358eebceadb94c2a9fd91ecd7b341602",
                    &room,
                    pid,
                    token,
                    &h.listen.directory(),
                )?
            }
        }
        Ok(())
    }
    fn poll(&self, h: &Hub) {
        let t = now();
        let mut state = lock(&self.session);
        if state.rooms.iter().all(String::is_empty) && state.pending.is_empty() {
            return;
        }
        let mut changed = false;
        let mut activity = json!({});
        for (i, id) in IDS.iter().enumerate() {
            if state.rooms[i].is_empty() {
                continue;
            }
            let b = &mut state.bots[i];
            let v = self.rtc.snapshot(id);
            changed |= b["phase"] != v["phase"]
                || b["error"] != v["error"]
                || rows(&b["members"]).len() != rows(&v["members"]).len()
                || rows(&v["members"])
                    .iter()
                    .zip(rows(&b["members"]))
                    .any(|(p, q)| {
                        ["uid", "name", "speaking", "micMuted", "identityConflict"]
                            .iter()
                            .any(|k| p[k] != q[k])
                    });
            for k in ["phase", "updatedAt", "members", "error"] {
                b[k] = v[k].clone()
            }
            if b["phase"] != "connected" || t - b["updatedAt"].as_i64().unwrap_or(0) > 1800 {
                continue;
            }
            let live = lock(&h.live);
            for m in rows(&b["members"]) {
                if m["speaking"] != true
                    || m["connected"] != true
                    || m["published"] != true
                    || m["micMuted"] == true
                    || m["identityConflict"] == true
                    || m["inChannel"] != true
                {
                    continue;
                }
                if let Some(entry) = rows(&b["bindings"])
                    .iter()
                    .find(|e| e["channel"] == b["channel"]["id"] && e["uid"] == m["uid"])
                {
                    if let Some(team) = slot(&live.settings, &entry["teamId"]) {
                        activity[text(entry, "steamId")] =
                            json!({"team":team,"speaking":true,"level":m["volume"]})
                    }
                }
            }
        }
        let mut collected = std::mem::take(&mut state.pending);
        collected.extend(self.rtc.drain());
        let mut ready = vec![];
        for mut rec in collected {
            let Some(i) = IDS.iter().position(|id| rec["bot"] == *id) else {
                continue;
            };
            let b = &state.bots[i];
            if rec["channel"] != state.rooms[i] {
                continue;
            }
            if let Some(bind) = rows(&b["bindings"])
                .iter()
                .find(|e| e["uid"] == rec["uid"] && e["channel"] == b["channel"]["id"])
            {
                rec["steamId"] = bind["steamId"].clone();
                rec["teamId"] = bind["teamId"].clone();
                rec["channel"] = b["channel"]["id"].clone();
                if let Some(player) = rows(&lock(&h.live).settings["library"]["players"])
                    .iter()
                    .find(|p| p["steamId"] == rec["steamId"])
                {
                    rec["isCoach"] = json!(player["isCoach"] == true);
                    if !text(player, "name").is_empty() {
                        rec["name"] = player["name"].clone()
                    }
                }
                ready.push(rec);
            } else if state.pending.len() < 64 && t - rec["end"].as_i64().unwrap_or(0) < 120000 {
                state.pending.push(rec)
            } else if let Ok(id) = Uuid::parse_str(text(&rec, "id")) {
                let root = h
                    .profile
                    .join("data/listen-in")
                    .join(&cloud::hash(&state.owner)[..32]);
                let _ = fs::remove_file(root.join(format!("{id}.wav")));
                let _ = fs::remove_file(root.join(format!("pending-recordings/{id}.json")));
            }
        }
        let user = state.owner.clone();
        let root = h
            .profile
            .join("data/listen-in")
            .join(&cloud::hash(&user)[..32]);
        drop(state);
        if changed {
            self.publish(h)
        }
        if user != h.cloud.identity() {
            return;
        }
        {
            let mut l = lock(&h.live);
            if l.voice != activity {
                l.voice = activity;
                h.output(&l, "voice", &l.voice)
            }
        }
        for v in ready {
            let Ok(id) = Uuid::parse_str(text(&v, "id")) else {
                continue;
            };
            let file = root.join(format!("pending-recordings/{id}.json"));
            if let Err(e) = save_json(&file, &json!({"version":1,"recording":v}))
                .and_then(|_| h.listen.add(&v, &user))
            {
                log(&h.profile, &e)
            }
        }
    }
}
impl Hub {
    pub fn start_voice(self: &Arc<Self>) {
        let h = self.clone();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(100));
            h.voice.poll(&h);
        });
        for i in 0..2 {
            let h = self.clone();
            thread::spawn(move || loop {
                thread::sleep(Duration::from_millis(2000));
                let _ = h.voice.update_roster(&h, i);
            });
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn channel_roster_survives_partial_profiles_and_normalizes_pid() {
        let members=json!({"channelMembers":{"room":[{"uid":"bot"},{"uid":"one"},{"uid":"two"},{"uid":"one"},{"uid":"three"}]}});
        let ids=roster_ids(&members,"room","bot");
        assert_eq!(ids,vec!["one","two","three"]);
        let profiles=vec![json!({"uid":"one","pid":7,"name":"Player"}),
            json!({"uid":"three","pid":"9","name":"𝓼𝓱𝓪𝓶𝓲𝓻𝓸𝓷𝓮"}),
            json!({"uid":"outside","pid":99})];
        let roster=roster_members(&ids,&profiles);
        assert_eq!(rows(&roster).len(),3);
        assert_eq!(roster[1]["uid"],"two");
        assert!(roster[1]["pid"].is_null());
        assert_eq!(roster[2]["name"],"𝓼𝓱𝓪𝓶𝓲𝓻𝓸𝓷𝓮");
        assert_eq!(profile_pid(&roster[2]["pid"]),Some(9));
        for invalid in [json!(0),json!(-1),json!("bad"),json!(4294967296_u64),V::Null] {
            assert_eq!(profile_pid(&invalid),None);
        }
    }
    #[test]
    fn old_roster_response_cannot_touch_same_channel_reentry() {
        let dir=env::current_dir().unwrap().join("bench");
        let mut session=Session::open(&dir,"revision-fixture",41);
        session.rooms[0]="room".into();
        session.bots[0]["channel"]=json!({"id":"channel"});
        assert!(session.same_room(0,41,0,"room","channel"));
        session.room_revision[0]+=1;
        assert!(!session.same_room(0,41,0,"room","channel"));
        assert!(session.same_room(0,41,1,"room","channel"));
        assert!(!session.same_room(0,40,1,"room","channel"));
        assert!(!session.same_room(0,41,1,"previous-room","channel"));
        assert!(!session.same_room(0,41,1,"room","previous-channel"));
    }
    #[test]
    fn legacy_bot_session_survives_binding_edit() {
        let dir = env::temp_dir().join(format!("studio-voice-test-{}", Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let blob = STANDARD.encode(b"v10-fictional");
        let path = profile(&dir, "fixture");
        save_json(
            &path,
            &json!({"version":1,"bots":[{"id":"A","session":blob,"account":{"uid":"bot"}}]}),
        )
        .unwrap();
        let mut s = Session::open(&dir, "fixture", 1);
        assert_eq!(s.bots[0]["saved"], false);
        s.bots[0]["teamId"] = json!("new-team");
        s.persist().unwrap();
        assert_eq!(read_json(&path)["bots"][0]["session"], blob);
        assert_eq!(read_json(&path)["bots"][0]["teamId"], "new-team");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn authorized_login_storage_and_duplicate_account() {
        let dir = env::current_dir().unwrap().join(format!("bench/login-storage-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let mut session = Session::open(&dir, "fixture-user", 0);
        let auth = json!({"person_uid":"fictional-user","device_id":"test",
            "jwt_token":"fictional-token","private_key":"fictional-key"});
        let detail = json!({"uid":"fictional-user","name":"Fixture","pid":17});
        session.accept_login(0, &auth, &detail).unwrap();
        assert_eq!(session.bots[0]["phase"], "selecting");
        assert_eq!(session.auth(0).unwrap(), auth);
        assert!(!session.public().to_string().contains("fictional-token"));
        let saved = fs::read(&session.file).unwrap();
        assert!(!String::from_utf8_lossy(&saved).contains("fictional-key"));
        assert!(session.accept_login(1, &auth, &detail).is_err());
        assert_eq!(fs::read(&session.file).unwrap(), saved);
        let restarted = Session::open(&dir, "fixture-user", 1);
        assert_eq!(restarted.auth(0).unwrap(), auth);
        assert_eq!(restarted.bots[0]["saved"], true);
        assert_eq!(restarted.bots[0]["loggedIn"], false);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn restore_no_leak_and_reject_malformed() {
        let temp = env::current_dir()
            .unwrap()
            .join(format!("bench/voice-{}", Uuid::new_v4()));
        let dir = temp.join("working");
        fs::create_dir_all(&dir).unwrap();
        let source = profile(&temp, "test");
        let mut state = Session::open(&dir, "test", 0);
        let fixture = json!({"person_uid":"fixture","device_id":"test","private_key":"not-a-key","jwt_token":"fictional-secret"});
        let encrypted =
            STANDARD.encode(native::protect("protect", fixture.to_string().as_bytes()).unwrap());
        save_json(
            &source,
            &json!({"version":1,"bots":[{"id":"A","session":encrypted},{"id":"B"}]}),
        )
        .unwrap();
        state.restore(&source).unwrap();
        assert!(state.public()[0]["saved"] == true);
        assert!(!state.public().to_string().contains("session"));
        assert_eq!(state.auth(0).unwrap(), fixture);
        let before = fs::read(&state.file).unwrap();
        save_json(
            &source,
            &json!({"version":1,"bots":[{"id":"A","session":"bad"},{"id":"B"}]}),
        )
        .unwrap();
        assert!(state.restore(&source).is_err());
        assert_eq!(fs::read(&state.file).unwrap(), before);
        for broken in [
            json!({"version":1,"bots":[{"id":"A"},{"id":"B"}]}),
            json!({"version":1,"bots":[{"id":"A","session":encrypted},{"id":"B","session":"bad"}]}),
        ] {
            save_json(&source, &broken).unwrap();
            assert!(state.restore(&source).is_err());
            assert_eq!(fs::read(&state.file).unwrap(), before);
            assert_eq!(state.auth(0).unwrap(), fixture);
        }
        let _ = fs::remove_dir_all(temp);
    }
}
