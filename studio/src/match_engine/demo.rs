use super::*;
pub(super) fn program(settings: &V) -> V {
    let mut out = settings.clone();
    for (k, name, short, logo) in [
        ("A", "AZURE", "AZR", "azure"),
        ("B", "VERTEX", "VTX", "vertex"),
    ] {
        let team = &mut out["teams"][k];
        team["name"] = json!(name);
        team["short"] = json!(short);
        team["logo"] = json!(format!("/assets/demo-teams/{logo}.svg"));
        team["roster"] = json!([]);
        team["poolId"] = json!("");
    }
    out
}
fn xyz(x: f64, y: f64) -> V {
    json!([
        val(x * 1024. * 5.02 - 3240.),
        val((1. - y) * 1024. * 5.02 - 3410.),
        -100
    ])
}
const POINTS: [(f64, f64); 10] = [
    (0.25, 0.3),
    (0.39, 0.44),
    (0.57, 0.65),
    (0.58, 0.77),
    (0.51, 0.33),
    (0.74, 0.33),
    (0.85, 0.53),
    (0.83, 0.69),
    (0.63, 0.48),
    (0.46, 0.55),
];
const NAMES: [&str; 10] = [
    "rook", "ark", "Mico", "rainy", "Zed", "sayo", "echo", "zen", "Coco", "Kai",
];
// Tick, attacker, victim, assistant, weapon, tags.
pub(super) const PLAYS: [(i64, usize, usize, Option<usize>, &str, &[&str]); 9] = [
    (5, 1, 9, None, "awp", &["wallbang"]),
    (14, 6, 3, None, "ak47", &["airborne", "headshot"]),
    (
        22,
        0,
        5,
        Some(1),
        "m4a1_silencer",
        &["flashAssist", "headshot"],
    ),
    (29, 6, 4, None, "ak47", &["throughSmoke"]),
    (36, 1, 7, None, "awp", &["noScope", "headshot"]),
    (44, 8, 0, None, "awp", &[]),
    (51, 2, 8, None, "deagle", &["headshot"]),
    (58, 6, 2, None, "ak47", &["headshot"]),
    (65, 1, 6, None, "awp", &[]),
];
fn demo_results(f: &V, cfg: &V) -> V {
    let winners = b"AABABBAAABABBABAABABAA";
    let mut rounds = vec![];
    let mut economy = vec![];
    let half = count(&cfg["matchRules"]["regulationHalf"]).unwrap_or(12);
    for (idx, winner) in winners.iter().enumerate() {
        let r = idx as i64 + 1;
        let ct = results::side_at(cfg, r, 22, true) == (*winner == b'A');
        let reason = if ct {
            [
                "ct_win_elimination",
                "ct_win_defuse",
                "ct_win_elimination",
                "ct_win_time",
            ][idx % 4]
        } else if idx % 3 == 0 {
            "t_win_bomb"
        } else {
            "t_win_elimination"
        };
        rounds
            .push(json!({"round":r,"winner":slot(*winner==b'A'),"side":side(ct),"reason":reason}));
        let pistol = idx == 0 || r == half + 1;
        economy.push(json!({"round":r,"A":if pistol{3900}else if winners[idx-1]==b'A'{22300+idx*125%3550}else{5200+idx*1175%15200},"B":if pistol{3650}else if winners[idx-1]==b'B'{21800+idx*175%3750}else{4800+idx*1375%15600}}));
    }
    let players:Vec<_>=list(&f["players"]).iter().enumerate().map(|(idx,p)|{
        let mut row=json!({"id":p["id"],"name":p["name"],"team":slot(idx<5),"kills":([23,19,16,14,11,21,17,15,13,10][idx]),"deaths":([13,14,15,17,17,14,15,17,18,19][idx]),"assists":([7,4,9,6,7,6,8,3,6,4][idx])});row["rating"]=results::rating(&row,22);row
    }).collect();
    json!({"durationMs":2238000,"rounds":rounds,"economy":economy,"players":players})
}
fn base(t: i64, scenario: &str, cfg: &V, now: i64) -> V {
    let second = t / 10;
    let cycle = second % 30;
    let time = (t % 300) as f64 / 10.;
    let motion = scenario == "motion";
    let defused = motion && (23..26).contains(&cycle);
    let ended = scenario == "round" || defused;
    let planting = (scenario == "plant" && t % 90 < 32) || (motion && (9..12).contains(&cycle));
    let defusing = scenario == "defuse" || (motion && (18..23).contains(&cycle));
    let bomb = (scenario == "plant" && t % 90 < 70)
        || scenario == "bomb"
        || defusing
        || planting
        || (motion && (12..23).contains(&cycle));
    let explosion = if motion {
        (40. - (time - 12.).max(0.)).max(0.)
    } else if scenario == "plant" {
        40. - ((t % 90) as f64 / 10. - 3.2).max(0.)
    } else {
        40. - ((t as f64 / 10.) % 40.)
    };
    let mut players = Vec::with_capacity(10);
    for (idx, (x, y)) in POINTS.iter().enumerate() {
        let id = format!("demo-{idx}");
        let angle = idx as f64 + t as f64 / 90.;
        let pos = xyz(
            x + (t as f64 / 34. + idx as f64).sin() * 0.012,
            y + (t as f64 / 43. + idx as f64).cos() * 0.01,
        );
        let health = if motion {
            if (idx == 2 && cycle >= 5) || (idx >= 5 && ended) {
                0
            } else if idx == 2 && cycle >= 3 {
                if cycle >= 4 {
                    52
                } else {
                    76
                }
            } else {
                100
            }
        } else if scenario != "normal" && (idx == 4 || idx == 8) {
            0
        } else if idx == 2 {
            46
        } else if idx == 7 {
            78
        } else {
            100
        };
        let mut weapons = vec![];
        let mut add = |name: &str, kind: &str, active: bool, ammo: i64, reserve: i64| {
            weapons.push(json!({"id":format!("weapon_{}",weapons.len()),"name":name,"type":kind,"active":active,"ammo":ammo,"reserve":reserve}))
        };
        let sniper = idx % 3 == 1;
        let ct = idx < 5;
        let pistol = motion && idx == 6 && (14..16).contains(&cycle);
        let ammo = if motion {
            ((if sniper { 5 } else { 30 }) - (t % 80) / 8).max(0)
        } else if sniper {
            5
        } else {
            24
        };
        add(
            if sniper {
                "awp"
            } else if ct {
                "m4a1_silencer"
            } else {
                "ak47"
            },
            if sniper { "SniperRifle" } else { "Rifle" },
            !pistol,
            ammo,
            90,
        );
        add("smokegrenade", "Grenade", false, 0, 0);
        add("flashbang", "Grenade", false, 0, 0);
        add(
            if ct { "usp_silencer" } else { "glock" },
            "Pistol",
            pistol,
            if ct { 12 } else { 20 },
            48,
        );
        add("hegrenade", "Grenade", false, 0, 0);
        add(
            if ct { "incgrenade" } else { "molotov" },
            "Grenade",
            false,
            0,
            0,
        );
        if idx == 6 && (!bomb || planting) && !defused {
            add("c4", "C4", false, 0, 0)
        }
        let mut p = json!({"id":id,"name":NAMES[idx],"team":side(ct),"teamKnown":true,"slot":idx,"hp":health,"armor":100,"helmet":true,"money":([3250,1450,650,3100,200,4200,800,1700,950,2300][idx]),"flashed":if motion&&idx==1&&(13..15).contains(&cycle){if cycle==13{255}else{100}}else{0},"smoked":if (motion&&idx==3&&(6..10).contains(&cycle))||(scenario=="plant"&&idx==2){220}else{0},"burning":if motion&&idx==5&&(8..11).contains(&cycle){170}else{0},"kills":([18,24,15,11,9,21,16,12,17,8][idx]),"deaths":10+idx,"assists":3,"damage":89,"equipValue":([4950,5750,4200,3900,1850,4500,5300,2750,1100,2100][idx]),"roundKills":if scenario=="normal"{0}else if idx==1{3}else if idx==6{1}else{0},"defuse":idx<3,"position":pos,"forward":[val(angle.cos()),val(angle.sin()),0]});
        p["weapons"] = V::Array(weapons);
        players.push(p)
    }
    let mut grenades = vec![];
    let mut add = |id: String,
                   kind: &str,
                   owner: usize,
                   pos: V,
                   life: f64,
                   effect: f64,
                   flames: Vec<V>| {
        grenades.push(json!({"id":id,"owner":format!("demo-{owner}"),"type":kind,"position":pos,"velocity":null,"detonated":false,"lifetime":val(life),"effecttime":val(effect),"lifetimeKnown":true,"effecttimeKnown":true,"flames":flames}))
    };
    let count = if scenario == "stress" { 40 } else { 4 };
    for idx in 0..count {
        let smoke = idx % 3 != 0;
        let dur = if smoke {
            20.
        } else if idx % 10 < 5 {
            5.5
        } else {
            7.
        };
        let secs = t as f64 / 10. + idx as f64 * dur / count as f64;
        let age = secs % dur;
        let x = 0.35 + (idx % 5) as f64 * 0.1;
        let y = 0.36 + (idx / 5) as f64 * 0.045;
        add(
            format!("fx-{idx}-{}", (secs / dur).floor() as i64),
            if smoke { "smoke" } else { "inferno" },
            idx % 10,
            xyz(x, y),
            if smoke { age + 1.6 } else { age },
            if smoke { age.max(0.01) } else { 0. },
            if smoke {
                vec![]
            } else {
                vec![
                    xyz(x, y),
                    xyz(x + 0.015, y + 0.007),
                    xyz(x - 0.012, y + 0.012),
                ]
            },
        )
    }
    if motion && (6.0..7.6).contains(&time) {
        let x = (time - 6.) / 1.6;
        add(
            "demo-he".into(),
            "frag",
            1,
            xyz(0.31 + 0.12 * x, 0.58 + 0.05 * x),
            time - 6.,
            0.,
            vec![],
        )
    }
    if motion && (7.8..15.).contains(&time) {
        let x = ((time - 7.8) / 1.6).min(1.);
        add(
            "demo-fire".into(),
            if x < 1. { "firebomb" } else { "inferno" },
            6,
            xyz(0.66 - 0.1 * x, 0.59 + 0.05 * x),
            time - if x < 1. { 7.8 } else { 9.4 },
            if x < 1. { 0. } else { time - 9.4 },
            if x < 1. {
                vec![]
            } else {
                vec![
                    xyz(0.56, 0.64),
                    xyz(0.56 + 0.016, 0.64 + 0.006),
                    xyz(0.56 - 0.01, 0.64 + 0.015),
                ]
            },
        )
    }
    let freeze = motion && cycle >= 26;
    let (phase, timer) = if scenario == "technical" {
        ("paused", 0.)
    } else if scenario == "pause" {
        ("timeout_t", (30 - cycle) as f64)
    } else if ended {
        ("over", 5.)
    } else if bomb {
        ("bomb", explosion)
    } else if freeze {
        ("freezetime", 30. - time)
    } else {
        ("live", (104 - second % 100) as f64)
    };
    let mut f = json!({"map":"de_mirage","round":if freeze{20}else{19},"roundIndex":if freeze{19}else{18},"mapPhase":"","providerId":"","teamNames":{"CT":cfg["teams"][slot(cfg["teams"]["A"]["side"]=="CT")]["name"],"T":cfg["teams"][slot(cfg["teams"]["A"]["side"]=="T")]["name"]},"phase":phase,"countdown":val(timer),"clockAt":now,"score":{"CT":if ended{12}else{11},"T":7},"observed":if motion&&(7..23).contains(&cycle){"demo-6"}else{"demo-1"},"winner":ended.then_some("CT"),"roundState":if ended{"over"}else{"live"},"teamStats":{"CT":{"losses":0,"timeouts":3},"T":{"losses":2,"timeouts":2}},"receivedAt":now,"bomb":null,"history":["ct_win_elimination","t_win_bomb","ct_win_defuse","ct_win_time","t_win_elimination","ct_win_elimination","t_win_bomb","ct_win_elimination"]});
    if bomb || defused {
        let state = if defused {
            "defused"
        } else if planting {
            "planting"
        } else if defusing {
            "defusing"
        } else {
            "planted"
        };
        let time = if defused {
            0.
        } else if planting {
            (3.2 - if scenario == "plant" {
                (t % 90) as f64 / 10.
            } else {
                time - 9.
            })
            .max(0.1)
        } else if defusing {
            (if motion {
                5. - (time - 18.)
            } else {
                5. - (t % 50) as f64 / 10.
            })
            .max(0.1)
        } else {
            explosion
        };
        f["bomb"] = json!({"state":state,"countdown":val(time),"player":if defusing{"demo-1"}else{"demo-6"},"position":xyz(0.56,0.77)});
    }
    f["players"] = V::Array(players);
    f["grenades"] = V::Array(grenades);
    f
}
pub(super) fn frame(t: i64, scenario: &str, cfg: &V, now: i64) -> V {
    let mut f = match scenario {
        "results" => base(t.min(240), "normal", cfg, now),
        "killfeed" | "overtime" | "clutch-layouts" => base(t, "normal", cfg, now),
        _ => return base(t, scenario, cfg, now),
    };
    match scenario {
        "results" => {
            f["round"] = json!(22);
            f["roundIndex"] = json!(22);
            f["mapPhase"] = json!("gameover");
            f["phase"] = json!("gameover");
            f["score"] = json!({"CT":13,"T":9});
            f["roundState"] = json!("over");
            f["winner"] = json!("CT");
            f["countdown"] = json!(0);
            f["grenades"] = json!([]);
            f["results"] = demo_results(&f, cfg)
        }
        "killfeed" => {
            let tick = t % 156;
            let players = f["players"].as_array_mut().unwrap();
            for (idx, p) in players.iter_mut().enumerate() {
                let plays = PLAYS.iter().filter(|item| item.0 <= tick);
                let dead = plays.clone().any(|item| item.2 == idx);
                let kills = plays.clone().filter(|item| item.1 == idx).count() as i64;
                p["hp"] = json!(if dead { 0 } else { 100 });
                p["roundKills"] = json!(kills);
                p["kills"] = json!(i(&p["kills"]) + kills);
                p["deaths"] = json!(i(&p["deaths"]) + dead as i64);
                p["assists"] = json!(
                    i(&p["assists"]) + plays.filter(|item| item.3 == Some(idx)).count() as i64
                )
            }
            if tick >= 78 {
                players.remove(6);
            }
        }
        _ => {
            let clutch = scenario == "clutch-layouts";
            let step = (t / 50 % 10) as usize;
            let cycle = t as f64 / 10. % 48.;
            let second = cycle >= 24.;
            let elapsed = cycle % 24.;
            let half = count(&cfg["matchRules"]["regulationHalf"]).unwrap_or(12);
            let index = if clutch { 7 } else { half * 2 + second as i64 };
            let a = rules::rule_ct(cfg, index);
            let phase = if clutch {
                match step {
                    9 => "freezetime",
                    8 => "over",
                    _ => "live",
                }
            } else if elapsed < 12. {
                "freezetime"
            } else if elapsed < 21. {
                "live"
            } else {
                "over"
            };
            let winner = if clutch || !second { side(a) } else { side(!a) };
            f["mapPhase"] = json!("live");
            f["phase"] = json!(phase);
            f["roundState"] = json!(phase);
            f["round"] = json!(index + 1);
            f["roundIndex"] = json!(index);
            f["winner"] = json!((phase == "over").then_some(winner));
            for idx in [true, false] {
                f["teamNames"][side(a == idx)] = cfg["teams"][slot(idx)]["name"].clone()
            }
            if clutch {
                f["score"][side(a)] = json!(5);
                f["score"][side(!a)] = json!(2);
                f["winStreak"] = json!({"team":"A","wins":3});
                f["countdown"] = json!(if step == 9 { 15 } else { 80 });
                let focused = [2, 0, 6, 2, 0, 5, -1, 5, 0, 2][step];
                f["observed"] = json!(if focused < 0 {
                    String::new()
                } else {
                    format!("demo-{focused}")
                });
                f["hudExample"] = json!(step.to_string());
                let (alive_a, alive_b) = [
                    (5, 5),
                    (1, 3),
                    (1, 3),
                    (1, 1),
                    (1, 1),
                    (1, 1),
                    (1, 1),
                    (3, 1),
                    (3, 0),
                    (5, 5),
                ][step];
                for (idx, p) in f["players"].as_array_mut().unwrap().iter_mut().enumerate() {
                    p["team"] = json!(side((idx < 5) == a));
                    p["hp"] = json!(if idx % 5 >= if idx < 5 { alive_a } else { alive_b } {
                        0
                    } else if idx == 0 {
                        67
                    } else if idx == 5 {
                        82
                    } else {
                        100
                    })
                }
            } else {
                f["countdown"] = val(match phase {
                    "freezetime" => 12. - elapsed,
                    "live" => 104. - (elapsed - 12.),
                    _ => 0.,
                });
                for ct in [true, false] {
                    f["score"][side(ct)] = json!(
                        half + (second && ct == a) as i64
                            + (phase == "over" && side(ct) == winner) as i64
                    )
                }
                for (idx, p) in f["players"].as_array_mut().unwrap().iter_mut().enumerate() {
                    p["hp"] = json!(if (phase == "over" && p["team"] != winner)
                        || (phase == "live"
                            && ((idx == 3 && elapsed >= 15.) || (idx == 8 && elapsed >= 18.)))
                    {
                        0
                    } else {
                        100
                    })
                }
            }
        }
    }
    f
}
impl Engine {
    pub(super) fn simulate(&mut self, settings: &V, now: i64) {
        let tick = self.ticks;
        let feed = self.scenario == "killfeed";
        let dropped = if feed && tick % 156 == 78 {
            list(&self.frame["players"])
                .iter()
                .find(|p| p["id"] == "demo-6")
                .cloned()
        } else {
            None
        };
        // Skip the potentially large canvas, media and library documents on each rehearsal frame.
        let mut cfg = json!({"teams":settings["teams"],"matchRules":settings["matchRules"],"event":settings["event"],"stage":settings["stage"],"veto":settings["veto"],"broadcast":{"autoResults":settings["broadcast"]["autoResults"],"scene":settings["broadcast"]["scene"]}});
        cfg = program(&cfg);
        let mut f = self.enrich(frame(tick, &self.scenario, &cfg, now), &cfg, now);
        self.series.sync(&mut f, settings, true, true, true);
        self.frame = f;
        self.observe(&cfg, now);
        self.raw = gsi::from_match(&self.frame, now);
        self.publish(true);
        if feed {
            if let Some((_, a, v, assist, weapon, flags)) =
                PLAYS.iter().find(|item| item.0 == tick % 156)
            {
                let mut event = json!({"id":format!("demo-kill-{tick}"),"attackerSteamId":format!("demo-{a}"),"victimSteamId":format!("demo-{v}"),"assistSteamId":assist.map(|id|format!("demo-{id}")),"weapon":weapon});
                for flag in *flags {
                    event[*flag] = json!(true)
                }
                let _ = self.kill(&event, now);
            }
            if let Some(player) = dropped {
                self.dropped(player, now)
            }
        }
        if self.scenario == "motion" && tick % 300 == 50 {
            let _=self.kill(&json!({"id":format!("demo-{}",tick/300),"attackerSteamId":"demo-1","victimSteamId":"demo-2","weapon":"awp","headshot":true}),now);
        }
    }
}
