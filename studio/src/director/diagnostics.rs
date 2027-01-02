//! Read-only preview of unsaved zone and chain rules. Never mutates the live scheduler.
use super::{arr, n, num, s, wrap, V};
use serde_json::json;

fn rounded(v: f64) -> i64 {
    (v + 0.5).floor() as i64
}
fn fallback<'a>(v: &'a V, default: &'a str) -> &'a str {
    if s(v).is_empty() {
        default
    } else {
        s(v)
    }
}
fn gate(label: impl Into<String>, ok: bool, detail: impl Into<String>, tone: &str) -> V {
    json!({"label":label.into(),"ok":ok,"detail":detail.into(),"tone":tone})
}
fn good(ok: bool) -> &'static str {
    if ok {
        "ok"
    } else {
        "warn"
    }
}
fn camera_valid(cam: &V) -> bool {
    cam["enabled"] == true
        && cam["waypointCount"]
            .as_u64()
            .unwrap_or_else(|| arr(&cam["waypoints"]).len() as u64)
            >= 2
}
fn valid_cameras(draft: &V) -> usize {
    arr(&draft["cameras"])
        .iter()
        .filter(|cam| camera_valid(cam))
        .count()
}
fn xy(point: &V) -> (f64, f64) {
    (n(&point[0]), n(&point[1]))
}
fn segment(x: f64, y: f64, a: &V, b: &V) -> (f64, f64) {
    let (ax, ay) = xy(a);
    let (bx, by) = xy(b);
    let dx = bx - ax;
    let dy = by - ay;
    let len = dx * dx + dy * dy;
    if len < 1e-6 {
        return ((x - ax).hypot(y - ay), 0.);
    }
    let t = (((x - ax) * dx + (y - ay) * dy) / len).clamp(0., 1.);
    (
        (x - (ax + t * dx)).hypot(y - (ay + t * dy)),
        dy.atan2(dx).to_degrees(),
    )
}
fn geometry(spec: &V) -> String {
    let typ = s(&spec["type"]);
    let team = s(&spec["team"]);
    let min = n(&spec["minPlayers"]);
    let radius = n(&spec["radius"]);
    let heading = n(&spec["headingDeg"]);
    let tol = n(&spec["headingTolerance"]);
    let speed = n(&spec["minSpeed"]);
    let max = n(&spec["maxHoldSpeed"]);
    let width = n(&spec["pathCorridorRadius"]);
    match typ{
        "round_freeze_start"=>return format!("冻结期条件 · 需 {team} 方至少 {min} 名选手"),
        "zone_empty"=>{let who=if team=="ANY"{"全场".to_owned()}else{format!("{team}方")};return format!("指定区域无人检测 · 半径 {radius}u · 要求 {who} 0 人占用 · 高概率竞争权重 ×2.5")},
        "combat_third_person"=>return format!("交火第三视角 · 半径 {radius}u · CT ≥{} 且 T ≥{} · 锁第一人称直到阵亡(+1s)或双方离区",num(&spec["minCTPlayers"],1.),num(&spec["minTPlayers"],1.)),
        "match_pause"=>return "比赛暂停触发 (战术暂停 timeout_ct/timeout_t & 技术暂停 paused) · 等待当前运镜结束后按权重随机衔接 · 遵循抑制规则".into(),
        _=>{}
    }
    match s(&spec["movementMode"]) {
        "trajectory" => {
            let path = arr(&spec["movementPath"]);
            if path.len() < 2 {
                return format!(
                    "行动轨迹模式（未标定路径节点：当前按半径 {radius}u + 方向 {heading}°±{tol}°）"
                );
            }
            let mut total = 0.;
            let mut yaw = 0;
            for (i, points) in path.windows(2).enumerate() {
                let (ax, ay) = xy(&points[0]);
                let (bx, by) = xy(&points[1]);
                total += (bx - ax).hypot(by - ay);
                if i == 0 {
                    yaw = rounded((by - ay).atan2(bx - ax).to_degrees())
                }
            }
            format!(
                "{} 段走廊 · 总长 {}u · 首段 {yaw}° (±{tol}°) · 宽 ±{width}u · ≥{speed}u/s",
                path.len() - 1,
                rounded(total)
            )
        }
        "directional" => {
            format!("圆形半径 {radius}u · 移动向 {heading}° (±{tol}°) · 最低 {speed} u/s")
        }
        "stationary_hold" => {
            let aim = if spec["checkAimYawOnHold"] == true {
                format!(" · 准星 {heading}°±{tol}°")
            } else {
                String::new()
            };
            format!("圆形半径 {radius}u · 架枪静速 ≤{max} u/s{aim}")
        }
        _ => format!("圆形半径 {radius}u · 任意姿态 (需 {team} 方 ≥{min} 人)"),
    }
}
fn player(spec: &V, frame: &V, raw: &V, pred: Option<&V>) -> V {
    let vx = n(&raw["vx"]);
    let vy = n(&raw["vy"]);
    let speed = vx.hypot(vy);
    let look = num(&spec["predictLookaheadSec"], 1.5);
    let yaw = pred.map(|p| n(&p["yaw"])).unwrap_or_else(|| n(&raw["yaw"]));
    let heading = pred.map(|p| n(&p["headingDeg"])).unwrap_or_else(|| {
        rounded(if speed > 25. {
            vy.atan2(vx).to_degrees()
        } else {
            yaw
        }) as f64
    });
    let speed = pred
        .map(|p| n(&p["speed"]))
        .unwrap_or_else(|| rounded(speed) as f64);
    let (x, y, px, py) = if let Some(p) = pred {
        (n(&p["curX"]), n(&p["curY"]), n(&p["predX"]), n(&p["predY"]))
    } else {
        let x = n(&raw["x"]);
        let y = n(&raw["y"]);
        (x, y, x + vx * look, y + vy * look)
    };
    let p = pred.unwrap_or(raw);
    let team = s(&p["team"]);
    let expected = s(&spec["team"]);
    let typ = s(&spec["type"]);
    let mode = s(&spec["movementMode"]);
    let same = typ == "match_pause"
        || typ == "combat_third_person"
        || expected == "ANY"
        || team == expected;
    let (cx, cy) = xy(&spec["center"]);
    let mut distance = (x - cx).hypot(y - cy);
    if mode != "stationary_hold" {
        distance = distance.min((px - cx).hypot(py - cy))
    }
    let path = arr(&spec["movementPath"]);
    let corridor = mode == "trajectory" && path.len() >= 2;
    let target = n(&spec["headingDeg"]);
    let mut angle = target;
    let mut nearest = f64::INFINITY;
    if corridor {
        for pair in path.windows(2) {
            let (cur, dir) = segment(x, y, &pair[0], &pair[1]);
            let (future, _) = segment(px, py, &pair[0], &pair[1]);
            let d = cur.min(future);
            if d < nearest {
                nearest = d;
                angle = dir
            }
        }
    }
    let aim = spec["checkAimYawOnHold"] == true;
    let diff = match mode {
        "directional" | "trajectory" => Some(rounded(wrap(heading - angle).abs())),
        "stationary_hold" if aim => Some(rounded(wrap(yaw - target).abs())),
        _ => None,
    };
    let dev = diff.unwrap_or(0);
    let tol = n(&spec["headingTolerance"]);
    let outside = tol < 179. && dev as f64 > tol;
    let radius = n(&spec["radius"]);
    let min = n(&spec["minSpeed"]);
    let max = n(&spec["maxHoldSpeed"]);
    let width = n(&spec["pathCorridorRadius"]);
    let dist = rounded(distance);
    let offset = rounded(nearest);
    let phase = fallback(&frame["roundPhase"], "live");
    let (matched, reason, tag): (bool, String, String) = if typ == "match_pause" {
        (
            false,
            "暂停时运镜直接监测 CS2 暂停状态，无需选手跑位进圈".into(),
            "暂停监测".into(),
        )
    } else if !same {
        (
            false,
            format!("阵营不符 ({team} ≠ {expected})"),
            String::new(),
        )
    } else if typ == "round_freeze_start" {
        if phase == "freezetime" {
            (true, "冻结期阵营符合".into(), "✓ 冻结期".into())
        } else {
            (false, format!("非冻结期 ({phase})"), phase.into())
        }
    } else if typ == "zone_empty" {
        if phase != "live" {
            (
                false,
                format!("非活跃回合阶段 ({phase})，空区检测暂停"),
                phase.into(),
            )
        } else if distance <= radius {
            (
                false,
                format!("✗ 占区中 (距心 {dist}u ≤ {radius}u，阻止空镜触发)"),
                "✗ 占区".into(),
            )
        } else {
            (
                true,
                format!("✓ 已离区 (距心 {dist}u > {radius}u)"),
                "✓ 已离区".into(),
            )
        }
    } else if matches!(typ, "bomb_planted" | "site_retake") && frame["bombPlanted"] != true {
        (false, "等待 C4 安放".into(), "未下包".into())
    } else if !corridor && distance > radius {
        (
            false,
            format!("距点位 {dist}u > 半径 {radius}u"),
            format!("距{dist}u"),
        )
    } else if matches!(mode, "directional" | "trajectory") && speed < min {
        (
            false,
            format!("移速不足 ({speed} < {min} u/s)"),
            format!("速{speed}<{min}"),
        )
    } else if corridor {
        if nearest > width {
            (
                false,
                format!("在走廊外 ({offset}u > ±{width}u)"),
                format!("离廊{offset}u"),
            )
        } else if outside {
            (
                false,
                format!("轨迹切线偏差 {dev}° > ±{tol}°"),
                format!("偏{dev}°"),
            )
        } else {
            (
                true,
                format!("✓ 命中行动走廊 (距{offset}u · {speed}u/s · 偏{dev}°)"),
                format!("✓ 偏{dev}°"),
            )
        }
    } else if matches!(mode, "directional" | "trajectory") {
        if outside {
            (
                false,
                format!("方向偏差 {dev}° > ±{tol}° (当前 {heading}° / 目标 {target}°)"),
                format!("偏{dev}°"),
            )
        } else {
            (
                true,
                format!("✓ 方向与速度符合 ({speed}u/s · {heading}°)"),
                format!("✓ {speed}u/s"),
            )
        }
    } else if mode == "stationary_hold" {
        if speed > max {
            (
                false,
                format!("移动中 ({speed} > 静速上限 {max} u/s)"),
                format!("速{speed}>{max}"),
            )
        } else if aim && outside {
            (
                false,
                format!("准星朝向偏差 {dev}° > ±{tol}°"),
                format!("准星偏{dev}°"),
            )
        } else {
            (
                true,
                format!("✓ 原地架枪符合 ({speed} u/s)"),
                "✓ 架枪".into(),
            )
        }
    } else {
        (
            true,
            format!("✓ 已进入点位范围 ({dist}u ≤ {radius}u)"),
            "✓ 区域内".into(),
        )
    };
    let geometry = !(same && matches!(typ, "match_pause" | "zone_empty" | "round_freeze_start"));
    json!({"steamid":p["steamid"],"name":p["name"],"team":team,"matched":matched,"sameTeam":same,"speed":speed,"headingDeg":heading,"yaw":rounded(yaw),"distToZone":dist,"distToCorridor":(geometry&&corridor).then_some(offset),"angleDiff":if geometry{diff}else{None},"reason":reason,"shortTag":tag})
}
fn chain_spec(rule: &V, target: &V) -> V {
    let t = &target["trigger"];
    let mode = s(&rule["conditionMode"]);
    if mode == "target_trigger" {
        let mut spec = t.clone();
        if spec["type"] == "zone_empty" {
            spec["minPlayers"] = json!(0);
            spec["movementMode"] = json!("any")
        }
        // Inherited chain diagnostics use the default 1/1 combat labels.
        spec.as_object_mut().unwrap().remove("minCTPlayers");
        spec.as_object_mut().unwrap().remove("minTPlayers");
        return spec;
    }
    let empty = mode == "zone_empty";
    let team = fallback(&rule["team"], fallback(&t["team"], "ANY"));
    let min = if empty {
        0.
    } else {
        [n(&rule["minPlayers"]), n(&t["minPlayers"]), 1.]
            .into_iter()
            .find(|v| *v != 0.)
            .unwrap()
    };
    let center = if arr(&rule["center"]).len() >= 2 {
        &rule["center"]
    } else {
        &t["center"]
    };
    let path = if arr(&rule["movementPath"]).len() >= 2 {
        &rule["movementPath"]
    } else {
        &t["movementPath"]
    };
    let radius = [n(&rule["radius"]), n(&t["radius"]), 440.]
        .into_iter()
        .find(|v| *v != 0.)
        .unwrap();
    json!({"type":if empty{"zone_empty"}else{"zone_entry"},"team":team,"minPlayers":min,"center":center,"radius":radius,"movementMode":if matches!(mode,"zone_empty"|"zone_entry"){"any"}else{mode},"headingDeg":n(&rule["headingDeg"]),"headingTolerance":num(&rule["headingTolerance"],75.),"minSpeed":num(&rule["minSpeed"],60.),"maxHoldSpeed":num(&rule["maxHoldSpeed"],45.),"checkAimYawOnHold":rule["checkAimYawOnHold"]==true,"movementPath":path,"pathCorridorRadius":num(&rule["pathCorridorRadius"],260.),"predictLookaheadSec":num(&t["predictLookaheadSec"],1.5)})
}
fn names(players: &[&V], sep: &str) -> String {
    players
        .iter()
        .map(|p| s(&p["name"]))
        .collect::<Vec<_>>()
        .join(sep)
}
fn suppression(score: &V) -> String {
    let mode = s(&score["suppressedMode"]);
    if mode.is_empty() {
        return String::new();
    }
    let rem = n(&score["suppressedRemainingSec"]);
    let duration = if rem < 0. {
        "本回合".into()
    } else {
        format!("{rem}s")
    };
    let pct = rounded(num(&score["suppressedProbFactor"], 1.) * 100.);
    if mode == "block" {
        if rem < 0. {
            "本回合已抑制".into()
        } else {
            format!("抑制 {duration}")
        }
    } else if score["suppressedBlocked"] == true {
        format!("降权跳过 ({pct}%)")
    } else {
        format!("概率×{pct}% ({duration})")
    }
}

fn summary(draft: &V, rule: &V, target: &V, snapshot: &V, auto: bool) -> V {
    let chain = rule.is_object();
    if chain && !target["trigger"].is_object() {
        let empty = rule["conditionMode"] == "zone_empty";
        return json!({"readyToTrigger":false,"matchedCount":0,"required":if empty{0.}else{num(&rule["minPlayers"],1.)},"isEmptyZone":empty,"occupantCount":0,"gates":[gate("目标点位",false,"未选择有效的同地图目标点位","bad")],"players":[],"geometrySummary":"请选择目标后续点位以预览连播检测条件"});
    }
    let spec = if chain {
        chain_spec(rule, target)
    } else {
        draft["trigger"].clone()
    };
    let typ = s(&spec["type"]);
    let frame = &snapshot["frame"];
    let eval = &snapshot["cineEval"];
    let phase = fallback(&frame["roundPhase"], "live");
    let players: Vec<_> = arr(&frame["players"])
        .iter()
        .filter(|p| p["alive"] != false)
        .take(128)
        .map(|p| {
            let prediction = arr(&eval["predictedPositions"])
                .iter()
                .rev()
                .find(|q| q["steamid"] == p["steamid"]);
            player(&spec, frame, p, prediction)
        })
        .collect();
    let matches: Vec<_> = players.iter().filter(|p| p["matched"] == true).collect();
    let count = matches.len();
    let empty = typ == "zone_empty";
    let required = if empty { 0. } else { n(&spec["minPlayers"]) };
    let occupants: Vec<_> = players
        .iter()
        .filter(|p| empty && p["sameTeam"] == true && n(&p["distToZone"]) <= n(&spec["radius"]))
        .collect();
    let wrong = !chain
        && !s(&frame["map"]).is_empty()
        && frame["map"] != draft["map"]
        && frame["source"] != "standby";
    let wrong_text = format!("当前地图 {} ≠ {}", s(&frame["map"]), s(&draft["map"]));
    let backend = arr(&eval["chainDiagnostics"])
        .iter()
        .find(|d| d["ruleId"] == rule["id"] && d["sourceZoneId"] == draft["id"])
        .unwrap_or(&V::Null);
    let queued = chain && backend["queued"] == true;
    let queue_text = format!(
        "已入动态队列 ({})",
        if rule["handoffMode"] == "immediate" {
            "立即切入"
        } else {
            "播完接续"
        }
    );
    let safe = eval["combatSafe"] != false;
    let block = fallback(&eval["blockReason"], "交火禁用中");
    let wait = "等待 CS2 实时选手";
    let met;
    let condition = if empty {
        met = !wrong && phase == "live" && !players.is_empty() && occupants.is_empty();
        let detail = if wrong {
            wrong_text
        } else if queued {
            queue_text
        } else if players.is_empty() {
            wait.into()
        } else if phase != "live" {
            format!("等待回合进行中 ({phase} 期暂停)")
        } else if met {
            "✓ 0 人占用 · 高概率就绪".into()
        } else {
            format!(
                "✗ 区域内有 {} 人占用: {}",
                occupants.len(),
                names(&occupants, ", ")
            )
        };
        gate(
            if chain {
                "连播空区检测 (高概率 ×2.5)"
            } else {
                "区域无人检测 (高概率 ×2.5)"
            },
            met || queued,
            detail,
            good(met || queued),
        )
    } else if chain {
        met = count as f64 >= required;
        let detail = if queued {
            queue_text
        } else if players.is_empty() {
            wait.into()
        } else if met {
            format!("命中: {}", names(&matches, ", "))
        } else {
            "暂无选手满足走廊/方向条件".into()
        };
        gate(
            format!("连播条件命中 ({count}/{required})"),
            met,
            detail,
            good(queued || met),
        )
    } else if typ == "combat_third_person" {
        let ct = num(&spec["minCTPlayers"], 1.);
        let t = num(&spec["minTPlayers"], 1.);
        let [a, b] = ["CT", "T"].map(|k| {
            matches
                .iter()
                .copied()
                .filter(|p| p["team"] == k)
                .collect::<Vec<_>>()
        });
        met = phase == "live" && a.len() as f64 >= ct && b.len() as f64 >= t;
        let mut missing = vec![];
        if ct > a.len() as f64 {
            missing.push(format!("CT {}人", ct - a.len() as f64))
        }
        if t > b.len() as f64 {
            missing.push(format!("T {}人", t - b.len() as f64))
        }
        let detail = if wrong {
            wrong_text
        } else if players.is_empty() {
            wait.into()
        } else if met {
            format!("CT: {} | T: {}", names(&a, ","), names(&b, ","))
        } else {
            format!("尚缺 {}", missing.join(" · "))
        };
        gate(
            format!("交火双方入区 (CT {}/{ct} · T {}/{t})", a.len(), b.len()),
            !wrong && met,
            detail,
            good(!wrong && met),
        )
    } else if typ == "match_pause" {
        met = !wrong && frame["isPaused"] == true;
        let label = match s(&frame["pauseType"]) {
            "timeout_ct" => "CT 战术暂停",
            "timeout_t" => "T 战术暂停",
            "" => "暂停中",
            _ => "技术暂停",
        };
        let remaining = if frame["pauseEndsIn"].is_null() {
            String::new()
        } else {
            format!(" (剩余 {}s)", n(&frame["pauseEndsIn"]))
        };
        let detail = if wrong {
            wrong_text
        } else if met {
            format!("✓ 当前处于 {label}{remaining}")
        } else {
            "未暂停 · 检测到暂停后待当前运镜播完即随机衔接".into()
        };
        gate(
            "比赛暂停检测 (战术/技术暂停)",
            met,
            detail,
            if met { "ok" } else { "info" },
        )
    } else {
        met = count as f64 >= required
            && (typ != "mid_standoff"
                || ["CT", "T"]
                    .iter()
                    .all(|k| matches.iter().any(|p| p["team"] == *k)));
        let detail = if wrong {
            wrong_text
        } else if players.is_empty() {
            wait.into()
        } else if met {
            format!("命中: {}", names(&matches, ", "))
        } else {
            format!("差 {} 人", (required - count as f64).max(0.))
        };
        gate(
            format!("条件命中 ({count}/{required})"),
            !wrong && met,
            detail,
            good(!wrong && met),
        )
    };
    let mut gates = vec![];
    let ready;
    if chain {
        let active = &eval["activePlayback"];
        let playing =
            active.is_object() && fallback(&active["zoneId"], s(&active["id"])) == s(&draft["id"]);
        let progress = n(&active["progress"]);
        let threshold = n(&rule["minProgress"]);
        let passed = !playing || progress >= threshold;
        let target_ready = backend.is_null() || backend["targetReady"] == true;
        let cameras = valid_cameras(target);
        let enabled = rule["enabled"] == true;
        gates.push(gate(
            "自动运镜",
            auto && enabled,
            if !auto {
                "总开关 OFF"
            } else if enabled {
                "规则已启用"
            } else {
                "规则已禁用"
            },
            good(auto && enabled),
        ));
        let detail = if cameras == 0 {
            "目标无可用机位".into()
        } else if !target_ready {
            fallback(&backend["targetBlockReason"], "冷却或次数达上限").into()
        } else if target["enabled"] == true {
            format!("就绪 ({})", s(&target["name"]))
        } else {
            "已关独立触发 · 仅连播调用 ✓".into()
        };
        gates.push(gate(
            "目标点位",
            target["map"] == draft["map"] && cameras > 0 && target_ready,
            detail,
            if cameras == 0 {
                "bad"
            } else {
                good(target_ready)
            },
        ));
        gates.push(gate(
            format!("播完进度门控 ≥{}%", rounded(threshold * 100.)),
            passed,
            if playing {
                format!("当前已播 {}%", rounded(progress * 100.))
            } else {
                "源镜头未在播 (预检通过)".into()
            },
            if passed { "ok" } else { "info" },
        ));
        gates.push(gate(
            "交火安全窗",
            safe,
            if safe {
                "安全 · 允许衔接"
            } else {
                block
            },
            if safe { "ok" } else { "bad" },
        ));
        ready = auto && enabled && safe && cameras > 0 && target_ready && passed && met;
    } else {
        let score = arr(&eval["zoneScores"])
            .iter()
            .find(|p| p["id"] == draft["id"])
            .unwrap_or(&V::Null);
        let cooldown = n(&score["cooldownRemainingSec"]);
        let cap = score["roundCapReached"] == true;
        let dwell = !empty && score["dwellLocked"] == true;
        let blocked = score["suppressedBlocked"] == true;
        let label = suppression(score);
        let by = arr(&score["suppressedBy"])
            .iter()
            .map(s)
            .collect::<Vec<_>>()
            .join(",");
        let enabled = draft["enabled"] == true;
        let cameras = valid_cameras(draft);
        gates.push(gate(
            "自动运镜开关",
            auto,
            if auto { "ON" } else { "OFF (仅手动试飞)" },
            good(auto),
        ));
        gates.push(gate(
            "独立自动触发",
            enabled,
            if enabled {
                "已开启"
            } else {
                "已关闭 (仅可被连播调用)"
            },
            if enabled { "ok" } else { "info" },
        ));
        let bypass = matches!(typ, "combat_third_person" | "match_pause");
        let reason = match typ {
            "combat_third_person" => "交火第三视角专属绕过 · 允许战斗中直接接管",
            "match_pause" => "比赛暂停期间无交火风险 · 播完当前运镜即衔接",
            _ if safe => "安全",
            _ => block,
        };
        gates.push(gate(
            "交火安全窗",
            bypass || safe,
            reason,
            if bypass {
                "info"
            } else if safe {
                "ok"
            } else {
                "bad"
            },
        ));
        let unlocked = cooldown <= 0. && !cap && !dwell && !blocked;
        let lock_text = if cooldown > 0. {
            format!("冷却 {cooldown}s")
        } else if cap {
            format!(
                "回合上限 ({}/{})",
                n(&score["triggersThisRound"]),
                n(&score["maxTriggersPerRound"])
            )
        } else if blocked {
            format!(
                "{}{}",
                if label.is_empty() {
                    "已被其它镜头抑制"
                } else {
                    &label
                },
                if by.is_empty() {
                    String::new()
                } else {
                    format!(" ({by})")
                }
            )
        } else if dwell {
            "同人防重播锁定".into()
        } else if !label.is_empty() {
            format!("就绪 ({label})")
        } else {
            "就绪".into()
        };
        gates.push(gate(
            "冷却 / 次数锁",
            unlocked,
            lock_text,
            if !unlocked {
                "warn"
            } else if label.is_empty() {
                "ok"
            } else {
                "info"
            },
        ));
        gates.push(gate(
            "有效机位",
            cameras > 0,
            if cameras > 0 {
                format!("{cameras} 个可用机位")
            } else {
                "缺少 >=2 航点机位".into()
            },
            if cameras > 0 { "ok" } else { "bad" },
        ));
        ready = auto && enabled && safe && !wrong && unlocked && cameras > 0 && met;
    }
    gates.push(condition);
    json!({"readyToTrigger":ready,"matchedCount":if empty{occupants.len()}else{count},"required":required,"isEmptyZone":empty,"occupantCount":occupants.len(),"gates":gates,"players":players,"geometrySummary":geometry(&spec)})
}

pub(super) fn evaluate(input: &V, snapshot: &V) -> V {
    let draft = &input["draft"];
    let rule = &input["rule"];
    let target = &input["target"];
    let tr = &draft["trigger"];
    let id = &input["requestId"];
    if !id.is_string()
        || s(id).len() > 80
        || !tr.is_object()
        || [tr, rule, &target["trigger"]]
            .iter()
            .any(|t| arr(&t["movementPath"]).len() > 256)
        || [draft, target]
            .iter()
            .any(|z| arr(&z["cameras"]).len() > 512)
    {
        return V::Null;
    }
    let mut diag = summary(draft, rule, target, snapshot, input["enabled"] == true);
    let a = n(&tr["roundTimeMinSec"]);
    let b = n(&tr["roundTimeMaxSec"]);
    let frame = &snapshot["frame"];
    let elapsed = if frame["map"] == draft["map"] {
        n(&frame["elapsedSec"])
    } else {
        a
    };
    let dist = (a.min(b) - elapsed).max(elapsed - a.max(b)).max(0.);
    let half = match n(&tr["timeDecayHalfLifeSec"]) {
        0. => 18.,
        v => v.max(1.),
    };
    let floor = num(&tr["minTimeWeightFactor"], 0.08).clamp(0., 1.);
    let factor = if dist == 0. {
        1.
    } else {
        floor + (1. - floor) * 0.5f64.powf(dist / half)
    };
    let cameras = arr(&draft["cameras"]);
    let total = cameras
        .iter()
        .filter(|c| camera_valid(c))
        .map(|c| n(&c["weight"]).max(0.))
        .sum::<f64>();
    let mut percentages = json!({});
    for cam in cameras {
        if let Some(key) = cam["id"].as_str() {
            percentages[key] = json!(if total > 0. && camera_valid(cam) {
                rounded(n(&cam["weight"]) / total * 100.)
            } else {
                0
            })
        }
    }
    let mut markers = json!({});
    for p in arr(&diag["players"]) {
        let id = s(&p["steamid"]);
        if !id.is_empty() {
            markers[id] = json!({"matched":p["matched"],"shortTag":p["shortTag"],"dist":if p["distToCorridor"].is_null(){&p["distToZone"]}else{&p["distToCorridor"]}})
        }
    }
    diag["requestId"] = id.clone();
    diag["decay"] = json!({"factor":factor,"dist":dist,"weight":n(&draft["weight"])*factor});
    diag["probabilities"] = percentages;
    diag["markers"] = markers;
    diag
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compare_saved_reference() {
        let fixtures: V =
            serde_json::from_str(include_str!("../../tools/match-diagnostics/cases.json")).unwrap();
        for (index, v) in arr(&fixtures).iter().enumerate() {
            let out = evaluate(&v["input"], &v["snapshot"]);
            fn compare(a: &V, b: &V, key: &str) {
                if let Some(items) = b.as_object() {
                    for (k, v) in items {
                        compare(&a[k], v, &format!("{key}.{k}"))
                    }
                } else if let Some(items) = b.as_array() {
                    assert_eq!(arr(a).len(), items.len(), "{key}");
                    for (i, v) in items.iter().enumerate() {
                        compare(&a[i], v, &format!("{key}[{i}]"))
                    }
                } else if let Some(value) = b.as_f64() {
                    assert!(
                        a.as_f64().is_some_and(|x| (x - value).abs() < 1e-8),
                        "{key}: {a} != {b}"
                    )
                } else {
                    assert_eq!(a, b, "{key}")
                }
            }
            compare(&out, &v["expected"], &index.to_string());
        }
    }
}
