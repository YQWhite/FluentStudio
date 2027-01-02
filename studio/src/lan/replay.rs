use super::*;
use std::sync::Condvar;
fn redact(state: &V) -> V {
    let mut v = select(
        state,
        &[
            "paired",
            "configured",
            "synchronized",
            "syncedAt",
            "obsConnected",
            "gsiConnected",
            "recording",
            "peerReady",
            "obsReady",
            "busy",
            "playing",
            "waiting",
            "latestRecordedRound",
            "transport",
        ],
    );
    v["clips"] = V::Array(
        arr(&state["clips"])
            .iter()
            .map(|c| {
                select(
                    c,
                    &[
                        "id",
                        "player",
                        "round",
                        "time",
                        "confirmed",
                        "milliseconds",
                        "count",
                    ],
                )
            })
            .collect(),
    );
    v["config"] = select(
        &state["config"],
        &["gotvDelay", "pre", "post", "retentionRounds"],
    );
    v["config"]["ndiName"] = json!("");
    v["host"] = json!("");
    v["ndiName"] = json!("");
    v["error"] = json!(if s(&state["error"]).is_empty() {
        ""
    } else {
        "回放服务报告异常，请在桌面检查详情"
    });
    v
}
pub(super) fn snapshot(h: &Hub) -> Reply {
    h.invoke("replay", &json!({"action":"status"}))
        .map(|v| redact(&v))
}
fn validate(b: &V) -> Reply {
    let action = s(&b["action"]);
    Ok(match action {
        "stop" | "play-last-round" => json!({"action":action}),
        "play" if (1..=128).contains(&s(&b["id"]).encode_utf16().count()) => {
            json!({"action":"play","id":b["id"]})
        }
        "speed" if b["rate"].as_f64().is_some_and(|r| (0.25..=2.).contains(&r)) => {
            json!({"action":"speed","rate":b["rate"]})
        }
        _ => return Err("400:回放操作或参数无效".into()),
    })
}
struct Intent {
    payload: V,
    status: &'static str,
    error: String,
    finished: i64,
}
#[derive(Default)]
struct Ledger {
    entries: HashMap<String, Intent>,
    start: Option<String>,
    stop: Option<String>,
}
#[derive(Default)]
pub(super) struct Operations {
    pending: Mutex<Ledger>,
    done: Condvar,
}
fn receipt(id: &str, entry: Option<&Intent>) -> V {
    let mut reply = json!({"intentId":id,"status":entry.map_or("unknown",|op|op.status)});
    if let Some(e) = entry.filter(|e| !e.error.is_empty()) {
        reply["error"] = json!(e.error)
    }
    reply
}
impl Operations {
    pub fn run(self: &Arc<Self>, h: &Arc<Hub>, body: &V) -> Reply {
        let action = s(&body["action"]);
        let intent = body.get("intentId").is_some() || action == "intent-status";
        let id = if intent {
            let raw = s(&body["intentId"]);
            if raw.len() != 32
                || !raw
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
            {
                return Err("400:回放请求编号无效".into());
            }
            raw.into()
        } else {
            token()
        };
        if action == "intent-status" {
            return Ok(receipt(&id, lock(&self.pending).entries.get(&id)));
        }
        let payload = validate(body)?;
        let state = snapshot(h)?;
        let mut ledger = lock(&self.pending);
        if let Some(entry) = ledger.entries.get(&id) {
            if entry.payload != payload {
                return Err("409:回放请求编号已用于其他操作".into());
            }
            return Ok(receipt(&id, Some(entry)));
        }
        ledger
            .entries
            .retain(|_, e| e.finished == 0 || e.finished > now() - 600000);
        if ledger.entries.len() >= 2048 {
            return Err("429:回放请求过多，请稍后再试".into());
        }
        let play = matches!(action, "play" | "play-last-round");
        let stop = action == "stop";
        let error = if state["configured"] != true {
            "请先完成回放设备配对"
        } else if action == "play" && !arr(&state["clips"]).iter().any(|c| c["id"] == body["id"]) {
            "回放片段已不可用"
        } else if play
            && (!s(&state["busy"]).is_empty()
                || state["playing"] == true
                || ledger.start.is_some()
                || ledger.stop.is_some())
        {
            "请等待当前回放操作完成"
        } else if play
            && (state["paired"] != true
                || state["peerReady"] != true
                || state["obsReady"] != true
                || action == "play-last-round" && state["latestRecordedRound"].is_null())
        {
            "请先配置 OBS，并等待副机录好可播放的片段"
        } else {
            ""
        };
        if !error.is_empty() {
            if !intent {
                return Err(format!(
                    "{}:{error}",
                    if error == "回放片段已不可用" {
                        400
                    } else {
                        409
                    }
                ));
            }
            ledger.entries.insert(
                id.clone(),
                Intent {
                    payload,
                    status: "failed",
                    error: error.into(),
                    finished: now(),
                },
            );
            return Ok(receipt(&id, ledger.entries.get(&id)));
        }
        if !intent && action == "speed" {
            drop(ledger);
            h.invoke("replay", &payload)?;
            return snapshot(h);
        }
        let joining = stop && ledger.stop.is_some();
        let already =
            stop && ledger.start.is_none() && state["playing"] != true && ledger.stop.is_none();
        if stop {
            if let Some(start) = ledger.start.clone() {
                if let Some(entry) = ledger.entries.get_mut(&start) {
                    entry.status = "cancelled"
                }
            }
        }
        if play {
            ledger.start = Some(id.clone())
        }
        if stop && !already && !joining {
            ledger.stop = Some(id.clone())
        }
        ledger.entries.insert(
            id.clone(),
            Intent {
                payload: payload.clone(),
                status: if already { "succeeded" } else { "pending" },
                error: String::new(),
                finished: if already { now() } else { 0 },
            },
        );
        let reply = if intent {
            receipt(&id, ledger.entries.get(&id))
        } else {
            state
        };
        drop(ledger);
        if already || joining {
            return Ok(reply);
        }
        let this = self.clone();
        let hub = h.clone();
        let owner = h.cloud.identity();
        tokio::task::spawn_blocking(move || {
            let mut ledger = lock(&this.pending);
            while stop && ledger.start.is_some() {
                ledger = this.done.wait(ledger).unwrap_or_else(|p| p.into_inner())
            }
            let cancelled = ledger
                .entries
                .get(&id)
                .is_some_and(|e| e.status == "cancelled");
            drop(ledger);
            let success = !cancelled
                && owner == hub.cloud.identity()
                && (stop && snapshot(&hub).is_ok_and(|v| v["playing"] != true)
                    || hub
                        .invoke("replay", &payload)
                        .is_ok_and(|v| !stop || v["playing"] != true));
            let mut ledger = lock(&this.pending);
            if play {
                ledger.start = None
            }
            if stop {
                ledger.stop = None
            }
            for (key, op) in ledger.entries.iter_mut() {
                if (*key == id || stop && op.payload["action"] == "stop") && op.finished == 0 {
                    if op.status != "cancelled" {
                        op.status = if success { "succeeded" } else { "failed" };
                        if !success {
                            op.error = "回放操作未完成，请在桌面检查回放状态".into()
                        }
                    }
                    op.finished = now()
                }
            }
            this.done.notify_all();
        });
        Ok(reply)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redaction_and_commands() {
        let v = redact(
            &json!({"host":"private","clips":[{"id":"a","mediaPath":"private"}],"config":{"ndiName":"private"},"error":"private"}),
        );
        assert!(!v.to_string().contains("private"));
        assert_eq!(v["clips"][0]["id"], "a");
        assert!(validate(&json!({"action":"speed","rate":4})).is_err());
        assert!(validate(&json!({"action":"setup"})).is_err());
        assert_eq!(
            validate(&json!({"action":"play","id":"x","file":"abc"})).unwrap(),
            json!({"action":"play","id":"x"})
        )
    }
}
