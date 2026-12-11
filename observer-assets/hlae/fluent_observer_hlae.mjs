/**
 * FluentObserver — HLAE (AfxHookSource2 / CS2) 游戏内第三人称平滑运镜与防闪烁导播脚本
 * ==============================================================================
 * 核心功能：
 *   1. 通过 Fluent Studio 的本机授权连接收发观战和打点数据
 *   2. 修复切人闪烁：
 *      - 自动关闭 Valve 内置导演 (spec_autodirector 0)
 *      - 通过 entity.getTeam() 读取真实阵营 (2=T, 3=CT)，严格过滤观战者与 GOTV
 *      - 切人指令按 steamid 精确匹配目标 PlayerController，并与当前本地观战目标对比去重
 *      - 本地节流 + 手切保护，避免重复切人和排队的自动镜头回抢
 *   3. 游戏内第三人称平滑 Cinematic 摄像机轨迹引擎：
 *      - 切入自由视角 (spec_mode 4 OBS_MODE_ROAMING)，全图 10 人第三人称模型完整渲染
 *      - 渲染帧率级 Catmull-Rom 位置/FOV 样条 + 四元数 Slerp + 入场平滑过渡 (blendInSec)
 *      - 支持实时热调参数：变速倍率、正向/反向、缓动曲线、FOV 偏移、Z 轴高度、过弯压倾角、
 *        LookAt 模式 (path / track_centroid / track_lead / blend) 与阻尼平滑度
 *   4. 双模式便捷录制脚本：
 *      - 关键点打点：fo_wp_add [fov] / fo_wp_del / fo_wp_clear / fo_smooth_play / fo_save_preset
 *      - 连续飞行录制：fo_path_rec_start / fo_path_rec_stop (自动抽稀成平滑路径点)
 *   5. 实时事件捕获：mirv.events.gameEvent 捕获击杀/伤害/下包/冻结期结束事件
 *
 * 由 Fluent Studio 的 HLAE 观战启动配置加载。
 */
"use strict";

{
    const SCRIPT_ID = "fluent_observer_hlae/v2";
    const WS_URL = __FLUENT_OBSERVER_WS_URL__;
    const MANUAL_SUPPRESS_MS = 1000;
    const MAX_WS_QUEUE = 128;

    if (globalThis[SCRIPT_ID]) {
        try {
            globalThis[SCRIPT_ID].cleanup();
        } catch (_e) {}
    }

    const DEFAULT_CAM_CONFIG = {
        durationSec: 5.5,
        speedMultiplier: 1.0,
        easeMode: "cosine", // cosine | cubic | linear | ease_out
        reverse: false,
        blendInSec: 0,
        fovOffset: 0,
        zOffset: 0,
        rollBankDeg: 4,
        lookAtMode: "blend", // path | track_centroid | track_lead | blend
        lookAtWeight: 0.55,
        lookAtSmoothness: 6.5,
    };

    const state = {
        wsInBuffer: [],
        peer: null,
        connecting: false,
        reconnectAtMs: 0,
        disposed: false,
        tickCount: 0,
        lastSpecExecMs: 0,
        observedController: null,
        expectedAutoTarget: null,
        lastView: { x: 0, y: 0, z: 0, rX: 0, rY: 0, rZ: 0, fov: 90 },
        waypoints: [],
        pathRec: {
            active: false,
            lastSampleTime: 0,
            rawPoints: [],
        },
        playback: {
            active: false,
            clipId: "",
            name: "",
            isManual: false,
            returnToPov: true,
            holdAtEndUntilStop: false,
            useWallClock: false,
            startWallMs: 0,
            startTime: null,
            lastFrameTime: 0,
            entryView: null,
            waypoints: [],
            targetSteamIds: [],
            triggerCenter: null,
            camera: { ...DEFAULT_CAM_CONFIG },
            currentLookQuat: null,
            lastCamView: null,
            waitingForChainSince: 0,
        },
        autoObserve: false,
        autoCinematic: false,
        localAutoObserve: true,
        manualSuppressEnabled: false,
        manualSuppressUntilMs: 0,
        manualSuppressSlot: 0,
        cinematicTakeoverUntilMs: 0,
        pendingPovSlot: 0,
        observerSlots: [],
        observerSlotsAt: 0,
        cameraEpoch: 0,
        recorderPrefs: {
            durationSec: 5.5,
            lookAtMode: "blend",
        },
        hasQueuedNext: false,
        recordingMode: false,
        resumeMirvInputAfterPreview: false,
        lastRecorderTelemetryMs: 0,
        savePresetSeq: 0,
        commands: [],
    };

    // -------------------------------------------------------------------------
    // Math helpers: Catmull-Rom + Quaternion Slerp + LookAt
    // -------------------------------------------------------------------------
    const DEG2RAD = Math.PI / 180.0;
    const RAD2DEG = 180.0 / Math.PI;

    function clamp(v, lo, hi) {
        return v < lo ? lo : v > hi ? hi : v;
    }

    function applyEase(t, mode) {
        t = clamp(t, 0, 1);
        if (mode === "linear") return t;
        if (mode === "cubic") return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        if (mode === "ease_out") return 1 - Math.pow(1 - t, 3);
        return 0.5 - 0.5 * Math.cos(Math.PI * t);
    }

    function catmullRom(p0, p1, p2, p3, t) {
        const t2 = t * t;
        const t3 = t2 * t;
        return 0.5 * (
            (2 * p1) +
            (-p0 + p2) * t +
            (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
            (-p0 + 3 * p1 - 3 * p2 + p3) * t3
        );
    }

    function eulerToQuat(pitchDeg, yawDeg, rollDeg) {
        const p = pitchDeg * DEG2RAD * 0.5;
        const y = yawDeg * DEG2RAD * 0.5;
        const r = rollDeg * DEG2RAD * 0.5;
        const sp = Math.sin(p), cp = Math.cos(p);
        const sy = Math.sin(y), cy = Math.cos(y);
        const sr = Math.sin(r), cr = Math.cos(r);
        return [
            sr * cp * cy - cr * sp * sy,
            cr * sp * cy + sr * cp * sy,
            cr * cp * sy - sr * sp * cy,
            cr * cp * cy + sr * sp * sy,
        ];
    }

    function quatToEuler(q) {
        const [x, y, z, w] = q;
        const sinr_cosp = 2 * (w * x + y * z);
        const cosr_cosp = 1 - 2 * (x * x + y * y);
        const roll = Math.atan2(sinr_cosp, cosr_cosp);

        const sinp = 2 * (w * y - z * x);
        const pitch = Math.abs(sinp) >= 1 ? Math.sign(sinp) * (Math.PI / 2) : Math.asin(sinp);

        const siny_cosp = 2 * (w * z + x * y);
        const cosy_cosp = 1 - 2 * (y * y + z * z);
        const yaw = Math.atan2(siny_cosp, cosy_cosp);

        return {
            rX: pitch * RAD2DEG,
            rY: yaw * RAD2DEG,
            rZ: roll * RAD2DEG,
        };
    }

    // 点积为负时翻转目标四元数以沿最短弧插值，姿态接近时改用归一化线性插值。
    function slerpQuat(q1, q2, t) {
        let [x1, y1, z1, w1] = q1;
        let [x2, y2, z2, w2] = q2;
        let dot = x1 * x2 + y1 * y2 + z1 * z2 + w1 * w2;
        if (dot < 0) {
            dot = -dot;
            x2 = -x2; y2 = -y2; z2 = -z2; w2 = -w2;
        }
        if (dot > 0.9995) {
            const rx = x1 + t * (x2 - x1);
            const ry = y1 + t * (y2 - y1);
            const rz = z1 + t * (z2 - z1);
            const rw = w1 + t * (w2 - w1);
            const len = Math.hypot(rx, ry, rz, rw) || 1;
            return [rx / len, ry / len, rz / len, rw / len];
        }
        const theta0 = Math.acos(clamp(dot, -1, 1));
        const sinTheta0 = Math.sin(theta0);
        const theta = theta0 * t;
        const sinTheta = Math.sin(theta);
        const s0 = Math.cos(theta) - (dot * sinTheta) / sinTheta0;
        const s1 = sinTheta / sinTheta0;
        return [
            s0 * x1 + s1 * x2,
            s0 * y1 + s1 * y2,
            s0 * z1 + s1 * z2,
            s0 * w1 + s1 * w2,
        ];
    }

    function wrapAngle180(deg) {
        return ((deg + 180) % 360 + 360) % 360 - 180;
    }

    function lookAtAngles(from, to) {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const dz = to.z - from.z;
        const horiz = Math.hypot(dx, dy);
        if (horiz < 1e-4) return null;
        const yaw = Math.atan2(dy, dx) * RAD2DEG;
        const pitch = -Math.atan2(dz, horiz) * RAD2DEG;
        return { rX: clamp(pitch, -85, 85), rY: yaw };
    }

    // 指定选手仍存活时优先跟踪；全部选手不可用时退回运镜触发点。
    function resolveLookAtPoint(players, camPos) {
        const pb = state.playback;
        const mode = pb.camera.lookAtMode || "path";
        if (mode === "path") return null;

        const alive = players.filter((p) => p.health > 0);
        if (alive.length === 0) return pb.triggerCenter ? { x: pb.triggerCenter[0], y: pb.triggerCenter[1], z: pb.triggerCenter[2] + 54 } : null;

        let pool = alive;
        if (pb.targetSteamIds && pb.targetSteamIds.length > 0) {
            const matched = alive.filter((p) => pb.targetSteamIds.includes(p.steamid));
            if (matched.length > 0) pool = matched;
        }

        if (mode === "track_lead") {
            let best = pool[0];
            let bestDist = Infinity;
            for (const p of pool) {
                const d = Math.hypot(p.x - camPos.x, p.y - camPos.y, p.z - camPos.z);
                if (d < bestDist) {
                    bestDist = d;
                    best = p;
                }
            }
            return { x: best.x, y: best.y, z: best.z + 56 };
        }

        // track_centroid or blend: average centroid of target players
        let sx = 0, sy = 0, sz = 0;
        for (const p of pool) {
            sx += p.x;
            sy += p.y;
            sz += p.z + 54;
        }
        return { x: sx / pool.length, y: sy / pool.length, z: sz / pool.length };
    }

    function evaluateSplineFrame(nowTime) {
        const pb = state.playback;
        const camCfg = pb.camera;
        const rawWps = pb.waypoints;
        const wps = camCfg.reverse ? [...rawWps].reverse() : rawWps;
        const n = wps.length;
        if (n === 0) return null;

        if (pb.startTime === null || pb.startTime === undefined) {
            pb.startTime = nowTime;
            pb.lastFrameTime = nowTime;
        }

        const effDuration = Math.max(0.3, (camCfg.durationSec || 5.5) / Math.max(0.2, camCfg.speedMultiplier || 1.0));
        const elapsed = Math.max(0, nowTime - pb.startTime);
        const dt = pb.lastFrameTime > 0 ? clamp(nowTime - pb.lastFrameTime, 0.001, 0.05) : 0.016;
        pb.lastFrameTime = nowTime;

        const rawProg = clamp(elapsed / effDuration, 0, 1);
        const eased = applyEase(rawProg, camCfg.easeMode);

        let x, y, z, baseFov, pathEuler;
        if (n === 1) {
            x = wps[0].x;
            y = wps[0].y;
            z = wps[0].z;
            baseFov = wps[0].fov ?? 90;
            pathEuler = { rX: wps[0].rX, rY: wps[0].rY, rZ: wps[0].rZ || 0 };
        } else {
            const scaled = eased * (n - 1);
            const seg = Math.min(n - 2, Math.floor(scaled));
            const localT = scaled - seg;
            const p0 = wps[Math.max(0, seg - 1)];
            const p1 = wps[seg];
            const p2 = wps[seg + 1];
            const p3 = wps[Math.min(n - 1, seg + 2)];

            x = catmullRom(p0.x, p1.x, p2.x, p3.x, localT);
            y = catmullRom(p0.y, p1.y, p2.y, p3.y, localT);
            z = catmullRom(p0.z, p1.z, p2.z, p3.z, localT);
            baseFov = catmullRom(p0.fov ?? 90, p1.fov ?? 90, p2.fov ?? 90, p3.fov ?? 90, localT);

            const q1 = eulerToQuat(p1.rX, p1.rY, p1.rZ || 0);
            const q2 = eulerToQuat(p2.rX, p2.rY, p2.rZ || 0);
            pathEuler = quatToEuler(slerpQuat(q1, q2, localT));
        }

        // Apply Z height offset & dynamic FOV offset
        z += Number(camCfg.zOffset || 0);
        const fov = clamp(baseFov + Number(camCfg.fovOffset || 0), 25, 135);

        // Compute dynamic LookAt rotation blending if enabled
        let targetQuat = eulerToQuat(pathEuler.rX, pathEuler.rY, pathEuler.rZ);
        if (camCfg.lookAtMode && camCfg.lookAtMode !== "path") {
            const players = collectPlayersSnapshot();
            const lookTarget = resolveLookAtPoint(players, { x, y, z });
            if (lookTarget) {
                const aimAng = lookAtAngles({ x, y, z }, lookTarget);
                if (aimAng) {
                    const lookQuat = eulerToQuat(aimAng.rX, aimAng.rY, pathEuler.rZ);
                    const w = camCfg.lookAtMode === "blend" ? clamp(camCfg.lookAtWeight ?? 0.55, 0, 1) : 1.0;
                    targetQuat = slerpQuat(targetQuat, lookQuat, w);
                }
            }
        }

        // Smooth angular damping (LookAt Smoothness)
        if (!pb.currentLookQuat) {
            pb.currentLookQuat = targetQuat;
        } else {
            const alpha = 1 - Math.exp(-Math.max(1.5, camCfg.lookAtSmoothness || 6.5) * dt);
            pb.currentLookQuat = slerpQuat(pb.currentLookQuat, targetQuat, alpha);
        }
        const finalAng = quatToEuler(pb.currentLookQuat);

        // Gentle banking roll proportional to curve yaw delta
        const bankMax = clamp(Number(camCfg.rollBankDeg || 0), 0, 20);
        let bankRoll = finalAng.rZ;
        if (bankMax > 0 && pb.lastCamView) {
            const yawRate = wrapAngle180(finalAng.rY - pb.lastCamView.rY) / dt;
            const targetBank = clamp(-yawRate * 0.14, -bankMax, bankMax);
            bankRoll = pb.lastCamView.rZ * 0.85 + targetBank * 0.15;
        }

        let outCam = {
            x,
            y,
            z,
            rX: finalAng.rX,
            rY: finalAng.rY,
            rZ: bankRoll,
            fov,
        };

        // Optional entry blend only when explicitly > 0.01 (default 0 cuts straight to waypoint #1)
        const blendInSec = Math.max(0, Number(camCfg.blendInSec ?? 0));
        if (pb.entryView && blendInSec > 0.01 && elapsed < blendInSec) {
            const bt = applyEase(elapsed / blendInSec, "cosine");
            const eq = eulerToQuat(pb.entryView.rX, pb.entryView.rY, pb.entryView.rZ || 0);
            const oq = eulerToQuat(outCam.rX, outCam.rY, outCam.rZ || 0);
            const bAng = quatToEuler(slerpQuat(eq, oq, bt));
            outCam = {
                x: pb.entryView.x + (outCam.x - pb.entryView.x) * bt,
                y: pb.entryView.y + (outCam.y - pb.entryView.y) * bt,
                z: pb.entryView.z + (outCam.z - pb.entryView.z) * bt,
                rX: bAng.rX,
                rY: bAng.rY,
                rZ: bAng.rZ,
                fov: pb.entryView.fov + (outCam.fov - pb.entryView.fov) * bt,
            };
        }

        pb.lastCamView = outCam;
        return { cam: outCam, done: rawProg >= 1.0, progress: rawProg };
    }

    // -------------------------------------------------------------------------
    // Spectator Control (Anti-Flicker Entity Resolution)
    // -------------------------------------------------------------------------
    function getLocalObserverState() {
        try {
            const localEntity = mirv.getEntityFromSplitScreenPlayer(0);
            if (!localEntity) return null;
            let localPawn = localEntity;
            if (localEntity.isPlayerController()) {
                const pawnHandle = localEntity.getPlayerPawnHandle();
                if (!mirv.isHandleValid(pawnHandle)) return null;
                localPawn = mirv.getEntityFromIndex(mirv.getHandleEntryIndex(pawnHandle));
            }
            if (!localPawn) return null;

            const obsMode = localPawn.getObserverMode();
            const targetHandle = localPawn.getObserverTargetHandle();
            let targetCtrlIdx = -1;
            if (mirv.isHandleValid(targetHandle)) {
                const targetIdx = mirv.getHandleEntryIndex(targetHandle);
                const targetEnt = mirv.getEntityFromIndex(targetIdx);
                if (targetEnt) {
                    if (targetEnt.isPlayerPawn()) {
                        const ctrlH = targetEnt.getPlayerControllerHandle();
                        if (mirv.isHandleValid(ctrlH)) {
                            targetCtrlIdx = mirv.getHandleEntryIndex(ctrlH);
                        }
                    } else if (targetEnt.isPlayerController()) {
                        targetCtrlIdx = targetIdx;
                    }
                }
            }
            return { obsMode, targetCtrlIdx };
        } catch (_) {
            return null;
        }
    }

    function findControllerIndexForTarget(target) {
        const wantSteamId = target?.steamid ? String(target.steamid) : "";
        if (wantSteamId) {
            for (let i = 1; i <= 64; i++) {
                const ctrl = mirv.getEntityFromIndex(i);
                if (!ctrl || !ctrl.isPlayerController()) continue;
                if (String(ctrl.getSteamId()) === wantSteamId) {
                    return i;
                }
            }
        }
        if (wantSteamId) return 0;
        const slot = Number(target?.slot || 0);
        return Number.isInteger(slot) ? slot : 0;
    }

    function isManualSuppressed() {
        return state.manualSuppressEnabled && Date.now() < state.manualSuppressUntilMs;
    }

    function isAutoCinematicSuppressed() {
        return isManualSuppressed() || Date.now() < state.cinematicTakeoverUntilMs;
    }

    function canAutoObserve() {
        return Boolean(state.peer && state.autoObserve && state.localAutoObserve &&
            !state.recordingMode && !isManualSuppressed());
    }

    function switchObserverToTarget(target) {
        if (!canAutoObserve() || state.playback.active || !target) return;
        const nowMs = Date.now();
        if (nowMs - state.lastSpecExecMs < 700) return;

        const targetIdx = findControllerIndexForTarget(target);
        if (!targetIdx || targetIdx < 1 || targetIdx > 64) return;

        const obs = getLocalObserverState();
        // Skip redundant switch if already spectating this exact player in first-person
        if (obs && obs.obsMode === 2 && obs.targetCtrlIdx === targetIdx) {
            return;
        }

        state.lastSpecExecMs = nowMs;
        if (!obs || obs.obsMode !== 2) {
            mirv.exec("spec_autodirector 0; spec_mode 2");
        }
        if (!obs || obs.targetCtrlIdx !== targetIdx) {
            state.expectedAutoTarget = { controller: targetIdx, until: nowMs + 700 };
            mirv.exec(`spec_player ${targetIdx}`);
        }
    }

    // 手切后递增镜头序号，使此前排队的自动镜头失效。自动运镜被中止时，等视角覆盖解除再应用最后一次选位。
    function protectManualSelection(slot = 0) {
        if (state.recordingMode) return;
        const explicitPress = slot > 0;
        const interrupt = state.playback.active && !state.playback.isManual;
        const takeOverCinematic = explicitPress && (state.autoCinematic || interrupt);
        if (!state.manualSuppressEnabled && !takeOverCinematic) return;
        const nowMs = Date.now();
        if (state.manualSuppressEnabled) {
            state.manualSuppressUntilMs = nowMs + MANUAL_SUPPRESS_MS;
            state.manualSuppressSlot = slot;
        }
        if (takeOverCinematic) state.cinematicTakeoverUntilMs = nowMs + MANUAL_SUPPRESS_MS;
        state.cameraEpoch++;
        state.hasQueuedNext = false;
        state.expectedAutoTarget = null;
        sendWs("manual_spec_press", { slot, at: nowMs, cameraEpoch: state.cameraEpoch });
        if (interrupt) {
            stopCinematic(true, null, { leaveView: true });
            if (explicitPress) state.pendingPovSlot = slot;
        } else if (explicitPress && state.pendingPovSlot) {
            state.pendingPovSlot = slot;
        }
    }

    // GSI 的数字键位与 HLAE 的实体编号不是同一个值。
    function selectManualPlayer(slot) {
        if (state.recordingMode || state.playback.active && state.playback.isManual) return;
        protectManualSelection(slot);
        state.pendingPovSlot = slot;
    }

    function applyManualPlayer(slot) {
        const id = Date.now() - state.observerSlotsAt < 5000 && state.observerSlots[slot - 1];
        const target = id ? findControllerIndexForTarget({ steamid: id }) : 0;
        const obs = getLocalObserverState();
        if (target) state.expectedAutoTarget = { controller: target, until: Date.now() + 700 };
        const select = target ? `spec_player ${target}` : `slot${slot}`;
        mirv.exec(`spec_autodirector 0; ${!obs || obs.obsMode !== 2 ? "spec_mode 2; " : ""}${select}`);
    }

    function observeNativeTarget() {
        if (!state.manualSuppressEnabled) {
            state.observedController = null;
            return;
        }
        const target = getLocalObserverState()?.targetCtrlIdx;
        if (!(target > 0)) return;
        const previous = state.observedController;
        if (target === previous) return;
        state.observedController = target;
        const expected = state.expectedAutoTarget;
        state.expectedAutoTarget = null;
        if (state.manualSuppressSlot > 0 && isManualSuppressed()) return;
        if (expected?.controller === target && Date.now() <= expected.until) return;
        if (previous !== null || state.playback.active && !state.playback.isManual) protectManualSelection();
    }

    // -------------------------------------------------------------------------
    // HLAE stream operations are async and only one send may be pending.
    // -------------------------------------------------------------------------
    // 待发遥测和手切通知各保留最新一条。队列满时优先丢弃可替换数据，避免积压拖延镜头状态。
    function sendWs(type, data) {
        const peer = state.peer;
        if (!peer) return;
        const outgoing = peer.outgoing;
        const previous = outgoing.findIndex((message) =>
            (type === "telemetry" || type === "manual_spec_press") && message.type === type);
        if (previous !== -1) outgoing.splice(previous, 1);
        if (outgoing.length >= MAX_WS_QUEUE) {
            const replaceable = outgoing.findIndex((message) =>
                message.type === "telemetry" || message.type === "game_event");
            if (replaceable !== -1) outgoing.splice(replaceable, 1);
            else return closePeer(peer);
        }
        outgoing.push({ type, data });
        if (!peer.sending) void flushOutgoing(peer);
    }

    async function flushOutgoing(peer) {
        peer.sending = true;
        try {
            while (state.peer === peer && peer.outgoing.length) {
                await peer.connection.out.send(JSON.stringify(peer.outgoing.shift()));
            }
        } catch (_) {
            closePeer(peer);
        } finally {
            peer.sending = false;
            if (state.peer !== peer) void closeOutput(peer);
        }
    }

    async function closeOutput(peer) {
        if (peer.sending || peer.closing) return;
        peer.closing = true;
        try { await peer.connection.out.close(); } catch (_) {}
        try { peer.connection.out.drop(); } catch (_) {}
    }

    function closePeer(peer) {
        if (state.peer !== peer) return;
        state.peer = null;
        state.reconnectAtMs = Date.now() + 1500;
        state.wsInBuffer.length = 0;
        peer.outgoing.length = 0;
        state.autoObserve = false;
        state.autoCinematic = false;
        state.manualSuppressEnabled = false;
        state.hasQueuedNext = false;
        // Release the JS view override. Leave the operator's camera mode alone.
        if (state.playback.active && !state.playback.localPreview) {
            stopCinematic(true, null, { leaveView: true });
        }
        void closeOutput(peer);
    }

    async function connectWs() {
        if (state.disposed || state.connecting || state.peer || Date.now() < state.reconnectAtMs) return;
        state.connecting = true;
        let peer;
        try {
            const connection = await mirv.connect_async(WS_URL);
            peer = { connection, outgoing: [], sending: false, closing: false };
            if (state.disposed) {
                void closeOutput(peer);
                return;
            }
            state.peer = peer;
            state.connecting = false;
            sendWs("hello", {
                client: "hlae-afxsource2-v2",
                demoPath: typeof mirv.getDemoFilePath === "function" ? mirv.getDemoFilePath() : "",
                cameraEpoch: state.cameraEpoch,
                // The server restores this remaining time only if suppression is still enabled.
                manualSuppressUntilMs: state.manualSuppressUntilMs,
                manualSuppressSlot: state.manualSuppressSlot,
            });
            while (state.peer === peer) {
                const msg = await connection.in.next();
                if (msg === null || state.peer !== peer) break;
                if (typeof msg !== "string") continue;
                if (state.wsInBuffer.length >= MAX_WS_QUEUE) break;
                state.wsInBuffer.push({ raw: msg, suppressedOnArrival: isManualSuppressed(),
                    cinematicSuppressedOnArrival: isAutoCinematicSuppressed() });
            }
        } catch (_) {
            state.reconnectAtMs = Date.now() + 1500;
        } finally {
            if (!peer) state.connecting = false;
            else {
                if (state.disposed) state.connecting = false;
                closePeer(peer);
                try { peer.connection.in.drop(); } catch (_) {}
            }
        }
    }

    // -------------------------------------------------------------------------
    // Smooth Camera Control & Path Recording
    // -------------------------------------------------------------------------
    function viewsClose(a, b) {
        if (!a || !b) return false;
        return (
            Math.abs(Number(a.x) - Number(b.x)) < 0.05 &&
            Math.abs(Number(a.y) - Number(b.y)) < 0.05 &&
            Math.abs(Number(a.z) - Number(b.z)) < 0.05 &&
            Math.abs(Number(a.rX) - Number(b.rX)) < 0.05 &&
            Math.abs(Number(a.rY) - Number(b.rY)) < 0.05
        );
    }

    // 打点时若当前视角仍是游戏原始镜头，用上一帧的自由镜头采样，避免航点落到观战视角。
    function pickObservedView(e) {
        if (!e || !e.currentView) return state.lastView;
        const cur = e.currentView;
        if (
            state.recordingMode &&
            !state.playback.active &&
            e.gameView &&
            e.lastView &&
            viewsClose(cur, e.gameView) &&
            !viewsClose(e.lastView, e.gameView)
        ) {
            return {
                x: e.lastView.x,
                y: e.lastView.y,
                z: e.lastView.z,
                rX: e.lastView.rX,
                rY: e.lastView.rY,
                rZ: e.lastView.rZ,
                fov: e.lastView.fov,
            };
        }
        return {
            x: cur.x,
            y: cur.y,
            z: cur.z,
            rX: cur.rX,
            rY: cur.rY,
            rZ: cur.rZ,
            fov: cur.fov,
        };
    }

    function emitRecorderState(action, message = "", extra = {}) {
        sendWs("recorder_state", {
            recordingMode: Boolean(state.recordingMode),
            pathRecActive: Boolean(state.pathRec.active),
            waypointsCount: state.waypoints.length,
            view: state.playback.active && state.playback.lastCamView ? state.playback.lastCamView : state.lastView,
            action,
            message,
            key: extra.key || "",
            tone: extra.tone || "info",
            at: Date.now(),
        });
    }

    function setRecordingMode(enabled, reason = "") {
        const next = Boolean(enabled);
        if (next === state.recordingMode) return next;
        state.recordingMode = next;
        if (next) {
            state.resumeMirvInputAfterPreview = false;
            if (state.playback.active) {
                stopCinematic(true, null, { returnToPov: false });
            }
            mirv.exec("spec_autodirector 0; spec_mode 4; mirv_campath enabled 0; mirv_campath draw enabled 1; mirv_campath draw key 1; mirv_input camera");
            const msg = reason || `已进入 HLAE 运镜打点模式（F5 打点 · F7 试飞 · F8 保存 · F4 退出）`;
            mirv.message(`[FluentObserver] ${msg}\n`);
            emitRecorderState("entered_recording_mode", msg, { key: "F4", tone: "info" });
        } else {
            state.resumeMirvInputAfterPreview = false;
            state.pathRec.active = false;
            mirv.exec("mirv_input end; mirv_campath draw enabled 0");
            const msg = reason || "已退出 HLAE 运镜打点模式";
            mirv.message(`[FluentObserver] ${msg}\n`);
            emitRecorderState("exited_recording_mode", msg, { key: "F4", tone: "warn" });
        }
        return state.recordingMode;
    }

    function syncCampathToHlae(waypoints, durationSec) {
        if (!waypoints || waypoints.length < 2) return;
        mirv.exec("mirv_campath clear");
        const stepTime = durationSec / (waypoints.length - 1);
        for (let i = 0; i < waypoints.length; i++) {
            const wp = waypoints[i];
            const t = (i * stepTime).toFixed(3);
            mirv.exec(
                `mirv_campath add ${t} ${wp.x.toFixed(2)} ${wp.y.toFixed(2)} ${wp.z.toFixed(2)} ${wp.rX.toFixed(2)} ${wp.rY.toFixed(2)} ${(wp.rZ || 0).toFixed(2)} ${(wp.fov || 90).toFixed(1)}`
            );
        }
    }

    function startCinematic(payload, localPreview = false) {
        const isManual = payload.isManual === true || localPreview;
        if (!isManual && (!state.peer || !state.autoCinematic || state.recordingMode || isAutoCinematicSuppressed())) {
            return false;
        }
        const wps = Array.isArray(payload.waypoints) && payload.waypoints.length >= 2
            ? payload.waypoints
            : state.waypoints;
        if (wps.length < 2) {
            mirv.warning("[FluentObserver] Need at least 2 waypoints to play cinematic.\n");
            return false;
        }
        const camCfg = {
            ...DEFAULT_CAM_CONFIG,
            ...(payload.camera || {}),
        };
        if (payload.duration !== undefined) camCfg.durationSec = Number(payload.duration) || camCfg.durationSec;
        if (payload.ease !== undefined) camCfg.easeMode = payload.ease;
        camCfg.blendInSec = Math.max(0, Number(payload.camera?.blendInSec ?? camCfg.blendInSec ?? 0));

        const startWp = camCfg.reverse ? wps[wps.length - 1] : wps[0];
        const inConfigMode = (!state.autoObserve && !state.autoCinematic) || state.recordingMode;
        const returnToPov =
            typeof payload.returnToPov === "boolean"
                ? payload.returnToPov
                : (inConfigMode ? false : (isManual ? Boolean(state.autoObserve) : true));

        if (state.recordingMode) {
            state.resumeMirvInputAfterPreview = true;
            mirv.exec("mirv_input end");
        }

        state.playback = {
            active: true,
            clipId: payload.clipId || "custom",
            name: payload.name || "In-Game Cinematic",
            isManual,
            localPreview,
            returnToPov,
            holdAtEndUntilStop: Boolean(payload.holdAtEndUntilStop),
            useWallClock: Boolean(payload.useWallClock),
            startWallMs: Date.now(),
            startTime: null,
            lastFrameTime: 0,
            entryView: camCfg.blendInSec > 0.01 ? { ...state.lastView } : null,
            waypoints: wps,
            targetSteamIds: Array.isArray(payload.targetSteamIds) ? payload.targetSteamIds : [],
            triggerCenter: Array.isArray(payload.triggerCenter) ? payload.triggerCenter : null,
            camera: camCfg,
            currentLookQuat: null,
            lastCamView: null,
            waitingForChainSince: 0,
        };

        syncCampathToHlae(wps, camCfg.durationSec);
        const startZ = Number(startWp.z) + Number(camCfg.zOffset || 0);
        // CS2 Source2 OBS_MODE_ROAMING = 4 (renders all 10 third-person player models cleanly); snap camera & PVS directly to waypoint #1
        mirv.exec(`spec_autodirector 0; spec_mode 4; spec_goto ${Number(startWp.x).toFixed(1)} ${Number(startWp.y).toFixed(1)} ${startZ.toFixed(1)} ${Number(startWp.rX).toFixed(1)} ${Number(startWp.rY).toFixed(1)}`);
        sendWs("cinematic_started", { clipId: state.playback.clipId, isManual });
        if (isManual) {
            emitRecorderState("preview_started", `正在试飞平滑轨迹 (${camCfg.durationSec}s · ${wps.length} 航点)`, { key: "F7", tone: "info" });
        }
        mirv.message(`[FluentObserver] Playing 3rd-person ${isManual ? "preview" : "cinematic"} '${state.playback.name}' (${camCfg.durationSec}s, lookAt=${camCfg.lookAtMode})\n`);
        return true;
    }

    // 先清掉运镜状态，再根据导播、试飞或手切场景选择恢复第一视角、自由镜头或交还视角控制。
    function stopCinematic(aborted = false, nextTarget = null, options = {}) {
        if (!state.playback.active) return;
        const clipId = state.playback.clipId;
        const isManual = Boolean(state.playback.isManual);
        const lastCam = state.playback.lastCamView ? { ...state.playback.lastCamView } : null;
        const inConfigMode = (!state.autoObserve && !state.autoCinematic) || state.recordingMode;
        const suppressed = isManualSuppressed();
        const shouldReturnToPov = !suppressed && (
            typeof options?.returnToPov === "boolean"
                ? options.returnToPov
                : !inConfigMode && Boolean(state.playback.returnToPov)
        );

        state.playback.active = false;
        state.playback.isManual = false;
        state.playback.holdAtEndUntilStop = false;
        state.playback.useWallClock = false;
        state.playback.startWallMs = 0;
        state.playback.currentLookQuat = null;
        state.playback.lastCamView = null;
        state.playback.waitingForChainSince = 0;

        if (options.leaveView) {
            state.resumeMirvInputAfterPreview = false;
        } else if (shouldReturnToPov) {
            state.resumeMirvInputAfterPreview = false;
            mirv.exec("spec_mode 2");
            if (nextTarget && state.autoObserve) {
                state.lastSpecExecMs = 0;
                switchObserverToTarget(nextTarget);
            }
            mirv.message(`[FluentObserver] Cinematic ${aborted ? "interrupted" : "finished"} -> returned to 1st-person POV\n`);
        } else {
            if (lastCam && !suppressed && !options.preserveView) {
                mirv.exec(`spec_goto ${Number(lastCam.x).toFixed(1)} ${Number(lastCam.y).toFixed(1)} ${Number(lastCam.z).toFixed(1)} ${Number(lastCam.rX).toFixed(1)} ${Number(lastCam.rY).toFixed(1)}`);
            }
            if (state.recordingMode && state.resumeMirvInputAfterPreview) {
                state.resumeMirvInputAfterPreview = false;
                mirv.exec("mirv_input camera");
            }
            mirv.message(`[FluentObserver] Preview ${aborted ? "stopped" : "finished"} (${state.recordingMode ? "Recording Mode: returned to mirv_input camera" : "Config Mode: staying in free-cam, no 1st-person cut"})\n`);
        }
        sendWs("cinematic_finished", { clipId, aborted, isManual });
        if (isManual) {
            emitRecorderState(
                "preview_stopped",
                aborted ? "已中止试飞（保持自由视角）" : "轨迹试飞完成（保持自由视角）",
                { key: aborted ? "F9" : "F7", tone: aborted ? "warn" : "success" }
            );
        }
    }

    // Douglas-Peucker 3D path simplification for continuous free-fly recording
    function simplifyPath(points, tolerance = 28) {
        if (points.length <= 4) return points;
        let maxDist = 0;
        let maxIdx = 0;
        const a = points[0];
        const b = points[points.length - 1];
        const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
        const abLen2 = abx * abx + aby * aby + abz * abz + 1e-6;

        for (let i = 1; i < points.length - 1; i++) {
            const p = points[i];
            const t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / abLen2, 0, 1);
            const px = a.x + t * abx;
            const py = a.y + t * aby;
            const pz = a.z + t * abz;
            const d = Math.hypot(p.x - px, p.y - py, p.z - pz);
            if (d > maxDist) {
                maxDist = d;
                maxIdx = i;
            }
        }
        if (maxDist > tolerance) {
            const left = simplifyPath(points.slice(0, maxIdx + 1), tolerance);
            const right = simplifyPath(points.slice(maxIdx), tolerance);
            return left.slice(0, -1).concat(right);
        }
        return [a, b];
    }

    // -------------------------------------------------------------------------
    // Entity Telemetry Collector (Real Team Check, No Spectators)
    // -------------------------------------------------------------------------
    function collectPlayersSnapshot() {
        const players = [];
        for (let i = 1; i <= 64; i++) {
            const ctrl = mirv.getEntityFromIndex(i);
            if (!ctrl || !ctrl.isPlayerController()) continue;
            const teamNum = typeof ctrl.getTeam === "function" ? ctrl.getTeam() : 0;
            // CS2 Team numbers: 2 = T, 3 = CT; filter out spectators (0/1) & GOTV
            if (teamNum !== 2 && teamNum !== 3) continue;

            const pawnHandle = ctrl.getPlayerPawnHandle();
            if (!mirv.isHandleValid(pawnHandle)) continue;
            const pawn = mirv.getEntityFromIndex(mirv.getHandleEntryIndex(pawnHandle));
            if (!pawn || !pawn.isPlayerPawn()) continue;

            const origin = pawn.getOrigin();
            const eyeAngles = pawn.getRenderEyeAngles();
            let weapon = "";
            try {
                const wh = pawn.getActiveWeaponHandle();
                if (mirv.isHandleValid(wh)) {
                    const we = mirv.getEntityFromIndex(mirv.getHandleEntryIndex(wh));
                    if (we) weapon = we.getDebugName() || (typeof we.getClassName === "function" ? we.getClassName() : "") || "";
                }
            } catch (_) {}

            players.push({
                slot: i, // Actual CCSPlayerController entity index
                teamNum,
                team: teamNum === 3 ? "CT" : "T",
                steamid: String(ctrl.getSteamId()),
                name: ctrl.getSanitizedPlayerName() || `Player_${i}`,
                health: pawn.getHealth(),
                x: origin[0],
                y: origin[1],
                z: origin[2],
                pitch: eyeAngles[0],
                yaw: eyeAngles[1],
                weapon,
            });
        }
        return players;
    }

    // -------------------------------------------------------------------------
    // Hooks: View Override, Game Events & Tick Pump
    // -------------------------------------------------------------------------
    // 已排队串联下一段时短暂保留末帧，等待下一条指令，避免两段之间闪回第一视角。
    mirv.events.cViewRenderSetupView.on(SCRIPT_ID, (e) => {
        if (e && e.currentView) {
            state.lastView = pickObservedView(e);
        }
        if (!state.playback.active || state.playback.waypoints.length < 2) return;

        const nowTime = state.playback.useWallClock
            ? ((Date.now() - (state.playback.startWallMs || Date.now())) / 1000.0)
            : (e?.curTime ?? (typeof mirv.getCurTime === "function" ? mirv.getCurTime() : (state.tickCount / 64.0)));
        const res = evaluateSplineFrame(nowTime);
        if (!res) return;
        if (res.done) {
            if (state.playback.holdAtEndUntilStop) {
                return res.cam;
            }
            if (state.hasQueuedNext && state.autoCinematic) {
                const nowMs = Date.now();
                if (!state.playback.waitingForChainSince) {
                    state.playback.waitingForChainSince = nowMs;
                    sendWs("cinematic_finished", {
                        clipId: state.playback.clipId,
                        aborted: false,
                        waitingForChain: true,
                        isManual: Boolean(state.playback.isManual),
                    });
                }
                if (nowMs - state.playback.waitingForChainSince < 450) {
                    return res.cam;
                }
            }
            stopCinematic(false);
            return res.cam;
        }
        return res.cam;
    });

    mirv.events.gameEvent.on(SCRIPT_ID, (e) => {
        if (!state.peer || !e || !e.name) return;
        const interesting = [
            "player_death",
            "player_hurt",
            "weapon_fire",
            "bomb_planted",
            "bomb_defused",
            "bomb_exploded",
            "round_start",
            "round_freeze_end",
            "round_end",
        ];
        if (!interesting.includes(e.name)) return;
        try {
            const parsed = JSON.parse(e.data || "{}");
            const wepRaw = String(parsed.weapon || "").trim().toLowerCase();
            if (e.name === "weapon_fire") {
                if (
                    !wepRaw ||
                    wepRaw.includes("knife") ||
                    wepRaw.includes("bayonet") ||
                    wepRaw.includes("karambit") ||
                    wepRaw.includes("butterfly") ||
                    wepRaw.includes("fists") ||
                    wepRaw.includes("c4") ||
                    wepRaw.includes("grenade") ||
                    wepRaw.includes("flash") ||
                    wepRaw.includes("smoke") ||
                    wepRaw.includes("molotov") ||
                    wepRaw.includes("decoy")
                ) {
                    return;
                }
            }
            const resolveSteamId = (idx) => {
                if (idx === undefined || idx === null || idx < 0) return "";
                const ent = mirv.getEntityFromIndex(idx + 1);
                return ent && ent.isPlayerController() ? String(ent.getSteamId()) : "";
            };
            const shooterSteamId = e.name === "weapon_fire" ? resolveSteamId(parsed.userid) : "";
            if (e.name === "weapon_fire" && !shooterSteamId) return;
            sendWs("game_event", {
                name: e.name,
                attackerSteamId: resolveSteamId(parsed.attacker),
                victimSteamId: resolveSteamId(parsed.userid),
                shooterSteamId,
                weapon: parsed.weapon || "",
                dmgHealth: parsed.dmg_health || 0,
                headshot: Boolean(parsed.headshot),
                site: parsed.site,
            });
        } catch (_) {}
    });

    mirv.events.clientFrameStageNotify.on(SCRIPT_ID, (e) => {
        if (!(e.curStage === 0 && e.isBefore)) return;
        void connectWs();
        // Apply the last selected slot once the cinematic view override has been released.
        if (state.pendingPovSlot) {
            const slot = state.pendingPovSlot;
            state.pendingPovSlot = 0;
            applyManualPlayer(slot);
        }
        // Keep target detection for mouse wheel and other native selection inputs.
        observeNativeTarget();

        // Continuous path recording sampler (every ~0.25s)
        if (state.pathRec.active) {
            const nowT = typeof mirv.getCurTime === "function" ? mirv.getCurTime() : (state.tickCount / 64.0);
            if (nowT - state.pathRec.lastSampleTime >= 0.25) {
                state.pathRec.lastSampleTime = nowT;
                state.pathRec.rawPoints.push({ ...state.lastView });
            }
        }

        // Drain incoming WebSocket commands (FIFO)
        while (state.wsInBuffer.length > 0) {
            const { raw, suppressedOnArrival, cinematicSuppressedOnArrival } = state.wsInBuffer.shift();
            try {
                const msg = JSON.parse(raw);
                const currentEpoch = msg.cameraEpoch === state.cameraEpoch;
                const canSwitch = currentEpoch && !suppressedOnArrival && !isManualSuppressed();
                const canPlayCinematic = currentEpoch && !cinematicSuppressedOnArrival && !isAutoCinematicSuppressed();
                switch (msg.type) {
                    case "set_auto_observe":
                        state.autoObserve = msg.data?.enabled === true;
                        break;
                    case "set_director_mode":
                        if (msg.data?.autoObserve !== undefined) {
                            state.autoObserve = msg.data.autoObserve === true;
                        }
                        if (msg.data?.autoCinematic !== undefined) {
                            state.autoCinematic = msg.data.autoCinematic === true;
                            if (!state.autoCinematic) {
                                state.hasQueuedNext = false;
                                if (state.playback.active && !state.playback.isManual) {
                                    stopCinematic(true, null, { leaveView: true });
                                }
                            }
                        }
                        if (msg.data?.manualSuppressEnabled !== undefined) {
                            if (msg.data.manualSuppressEnabled === true && !state.manualSuppressEnabled) {
                                const current = getLocalObserverState()?.targetCtrlIdx;
                                state.observedController = current > 0 ? current : null;
                            }
                            state.manualSuppressEnabled = msg.data.manualSuppressEnabled === true;
                            if (!state.manualSuppressEnabled) {
                                state.manualSuppressUntilMs = 0;
                                state.manualSuppressSlot = 0;
                            }
                        }
                        break;
                    case "set_recorder_prefs":
                        if (msg.data?.durationSec !== undefined) {
                            const d = Number(msg.data.durationSec);
                            if (Number.isFinite(d) && d >= 0.3) {
                                state.recorderPrefs.durationSec = d;
                            }
                        }
                        if (msg.data?.lookAtMode) {
                            state.recorderPrefs.lookAtMode = String(msg.data.lookAtMode);
                        }
                        if (state.recordingMode && !state.playback.active && state.waypoints.length >= 2) {
                            syncCampathToHlae(state.waypoints, state.recorderPrefs.durationSec);
                        }
                        break;
                    case "set_recording_mode":
                        setRecordingMode(Boolean(msg.data?.enabled));
                        break;
                    case "set_chain_hint":
                        if (canPlayCinematic && state.autoCinematic) {
                            state.hasQueuedNext = msg.data?.hasQueuedNext === true;
                        }
                        break;
                    case "spec_player":
                        if (canSwitch) {
                            switchObserverToTarget(msg.data);
                        }
                        break;
                    case "observer_slots":
                        if (Array.isArray(msg.data) && msg.data.length === 10) {
                            state.observerSlots = msg.data.map(id => typeof id === "string" && /^7656119\d{10}$/.test(id) ? id : null);
                            state.observerSlotsAt = Date.now();
                        }
                        break;
                    case "set_waypoints":
                        if (Array.isArray(msg.data)) {
                            state.waypoints = msg.data;
                            if (state.recordingMode && !state.playback.active) {
                                if (state.waypoints.length === 0) mirv.exec("mirv_campath clear");
                                else syncCampathToHlae(state.waypoints, state.recorderPrefs.durationSec);
                            }
                            sendWs("waypoints_updated", state.waypoints);
                        }
                        break;
                    case "play_cinematic": {
                        if (!currentEpoch) break;
                        const shot = msg.data || {};
                        const isManual = shot.isManual === true;
                        const started = (isManual || canPlayCinematic) && startCinematic(shot);
                        if (!started && shot.clipId) {
                            // Legacy bridge marks a shot active on send. Acknowledge a rejected
                            // start so its director can release the rejected shot.
                            sendWs("cinematic_finished", { clipId: shot.clipId, aborted: true, isManual });
                        }
                        break;
                    }
                    case "update_cinematic_params":
                        if (currentEpoch && state.playback.active && (canSwitch || state.playback.isManual) && msg.data) {
                            state.playback.camera = {
                                ...state.playback.camera,
                                ...msg.data,
                            };
                        }
                        break;
                    case "stop_cinematic": {
                        const stopAutomaticShot = msg.data?.returnToPov === false && !state.playback.isManual;
                        if (msg.data?.emergency === true || canSwitch || (currentEpoch && stopAutomaticShot)) {
                            stopCinematic(true, canSwitch ? msg.data?.nextTarget || null : null, {
                                returnToPov: canSwitch ? msg.data?.returnToPov : false,
                                leaveView: !canSwitch && !state.playback.isManual,
                                preserveView: !canSwitch,
                            });
                        }
                        break;
                    }
                    case "capture_waypoint":
                        state.waypoints.push({
                            ...state.lastView,
                            fov: Number(msg.data?.fov || state.lastView.fov || 90),
                        });
                        syncCampathToHlae(state.waypoints, state.playback.camera.durationSec);
                        sendWs("waypoints_updated", state.waypoints);
                        emitRecorderState("waypoint_added", `已在界面采集路径点 #${state.waypoints.length}`, { key: "F5", tone: "info" });
                        break;
                }
            } catch (err) {
                mirv.warning(`[FluentObserver] WS msg error: ${err}\n`);
            }
        }

        // Apply the latest director switches before running the periodic mode check.
        if (state.tickCount % 128 === 0 && canAutoObserve() && !state.playback.active) {
            const obs = getLocalObserverState();
            if (obs && obs.obsMode === 5) mirv.exec("spec_autodirector 0; spec_mode 2");
        }

        // Send player + camera telemetry, or lightweight recorder view sync with no players.
        if (state.tickCount % 4 === 0 && state.peer) {
            const players = collectPlayersSnapshot();
            if (players.length > 0) {
                const obs = getLocalObserverState();
                sendWs("telemetry", {
                    tick: state.tickCount,
                    demoTick: mirv.getDemoTick?.() ?? state.tickCount,
                    view: state.playback.active && state.playback.lastCamView ? state.playback.lastCamView : state.lastView,
                    observer: obs,
                    cinematicActive: state.playback.active,
                    isManual: Boolean(state.playback.active && state.playback.isManual),
                    clipId: state.playback.active ? state.playback.clipId : null,
                    recordingMode: Boolean(state.recordingMode),
                    pathRecActive: Boolean(state.pathRec.active),
                    waypointsCount: state.waypoints.length,
                    players,
                });
            } else if (state.recordingMode) {
                const nowMs = Date.now();
                if (nowMs - (state.lastRecorderTelemetryMs || 0) >= 240) {
                    state.lastRecorderTelemetryMs = nowMs;
                    emitRecorderState("view_sync", "");
                }
            }
        }
        state.tickCount++;
    });

    // -------------------------------------------------------------------------
    // Console Commands for In-Game Path Recording & Playback
    // -------------------------------------------------------------------------
    function registerCmd(name, desc, fn) {
        const cmd = new AdvancedfxConCommand(fn);
        cmd.register(name, desc);
        state.commands.push(cmd);
    }

    registerCmd("fo_rec_mode", "Toggle HLAE free-cam waypoint recording mode (mirv_input camera): fo_rec_mode [0|1]", (args) => {
        if (args.argC() >= 2) {
            setRecordingMode(parseInt(args.argV(1), 10) !== 0);
        } else {
            setRecordingMode(!state.recordingMode);
        }
    });

    registerCmd("fo_wp_add", "Add current free-cam view as FluentObserver waypoint", (args) => {
        const fov = args.argC() >= 2 ? parseFloat(args.argV(1)) : (state.lastView.fov || 90);
        const wp = { ...state.lastView, fov: Number.isFinite(fov) ? fov : 90 };
        state.waypoints.push(wp);
        const syncDur = Number(state.recorderPrefs?.durationSec || state.playback.camera.durationSec || 5.5);
        syncCampathToHlae(state.waypoints, syncDur);
        const count = state.waypoints.length;
        const coordTxt = `(${Math.round(wp.x)}, ${Math.round(wp.y)}, ${Math.round(wp.z)})`;
        const noticeMsg = count === 1
            ? `已打起点 #1 ${coordTxt} · 请飞往下一位置再按 F5（至少 2 点可保存）`
            : `已打点 #${count} ${coordTxt} · 路径已就绪，可继续 F5 / F7 试飞 / F8 保存`;
        mirv.message(`[FluentObserver] Waypoint #${count} added: ${coordTxt} fov=${wp.fov.toFixed(1)}\n`);
        sendWs("waypoints_updated", state.waypoints);
        emitRecorderState("waypoint_added", noticeMsg, { key: "F5", tone: "info" });
    });

    registerCmd("fo_wp_del", "Remove last FluentObserver waypoint", () => {
        state.waypoints.pop();
        const syncDur = Number(state.recorderPrefs?.durationSec || state.playback.camera.durationSec || 5.5);
        if (state.waypoints.length === 0) {
            mirv.exec("mirv_campath clear");
        } else {
            syncCampathToHlae(state.waypoints, syncDur);
        }
        mirv.message(`[FluentObserver] Removed last waypoint. Remaining: ${state.waypoints.length}\n`);
        sendWs("waypoints_updated", state.waypoints);
        emitRecorderState("waypoint_deleted", `已撤销末点，当前剩余 ${state.waypoints.length} 点`, { key: "F6", tone: "warn" });
    });

    registerCmd("fo_wp_clear", "Clear all FluentObserver waypoints", () => {
        const prevLen = state.waypoints.length;
        state.waypoints = [];
        mirv.exec("mirv_campath clear");
        mirv.message("[FluentObserver] Cleared all waypoints.\n");
        sendWs("waypoints_updated", state.waypoints);
        if (prevLen === 0) {
            emitRecorderState("waypoints_cleared", "当前航点已为空，可直接按 F5 采集新机位起点", { key: "F10", tone: "info" });
        } else {
            emitRecorderState("waypoints_cleared", `已清空 ${prevLen} 个路径点，可直接按 F5 开始录制下一条机位`, { key: "F10", tone: "warn" });
        }
    });

    registerCmd("fo_wp_list", "List all FluentObserver waypoints", () => {
        state.waypoints.forEach((w, idx) => {
            mirv.message(`#${idx + 1}: pos=(${w.x.toFixed(1)}, ${w.y.toFixed(1)}, ${w.z.toFixed(1)}) ang=(${w.rX.toFixed(1)}, ${w.rY.toFixed(1)}, ${(w.rZ || 0).toFixed(1)}) fov=${w.fov}\n`);
        });
    });

    registerCmd("fo_smooth_play", "Preview 3rd-person smooth path in-game: fo_smooth_play [durationSec] [lookAtMode]", (args) => {
        const dur = args.argC() >= 2 ? parseFloat(args.argV(1)) : Number(state.recorderPrefs?.durationSec || 5.5);
        const lookAtMode = args.argC() >= 3 ? args.argV(2) : (state.recorderPrefs?.lookAtMode || "blend");
        startCinematic({
            clipId: "in_game_preview",
            name: "游戏内即时轨迹预演",
            isManual: true,
            waypoints: state.waypoints,
            camera: { durationSec: Number.isFinite(dur) ? dur : 5.5, lookAtMode },
        }, true);
    });

    registerCmd("fo_path_rec_start", "Start continuous free-fly path sampling in CS2", () => {
        if (!state.recordingMode) {
            setRecordingMode(true, "已自动进入运镜打点模式并开始连续采样（按 F12 结束采样）");
        }
        state.pathRec.active = true;
        state.pathRec.lastSampleTime = 0;
        state.pathRec.rawPoints = [{ ...state.lastView }];
        mirv.message("[FluentObserver] Continuous path recording STARTED! Fly smoothly, then run fo_path_rec_stop.\n");
        emitRecorderState("path_rec_started", "连续自由飞行采样中…（按 F12 完成抽稀）", { key: "F11", tone: "info" });
    });

    registerCmd("fo_path_rec_stop", "Stop continuous recording & simplify into smooth waypoints", () => {
        state.pathRec.active = false;
        if (state.pathRec.rawPoints.length < 2) {
            mirv.warning("[FluentObserver] Too few sampled points.\n");
            emitRecorderState("path_rec_failed", "连续采样点数不足（请先按 F11 并移动镜头）", { key: "F12", tone: "warn" });
            return;
        }
        const rawCount = state.pathRec.rawPoints.length;
        const simplified = simplifyPath(state.pathRec.rawPoints, 32);
        state.waypoints = simplified.slice(0, 14);
        syncCampathToHlae(state.waypoints, Math.max(3.5, rawCount * 0.25));
        sendWs("waypoints_updated", state.waypoints);
        mirv.message(`[FluentObserver] Path simplified from ${rawCount} samples to ${state.waypoints.length} smooth waypoints! Run fo_smooth_play or fo_save_preset.\n`);
        emitRecorderState("path_rec_stopped", `连续采样完成：已抽稀为 ${state.waypoints.length} 个平滑路径点`, { key: "F12", tone: "success" });
    });

    registerCmd("fo_save_preset", "Save current waypoints as a NEW FluentObserver preset or append camera: fo_save_preset [id] [name]", (args) => {
        if (state.waypoints.length < 2) {
            mirv.warning("[FluentObserver] Need at least 2 waypoints to save preset.\n");
            emitRecorderState("preset_save_rejected", "保存失败：至少需要先打点 2 个路径点 (F5)", { key: "F8", tone: "warn" });
            return;
        }
        state.savePresetSeq = (state.savePresetSeq || 0) + 1;
        const rawArg1 = args.argC() >= 2 ? String(args.argV(1) || "").trim() : "";
        const isAutoDefault = !rawArg1 || rawArg1 === "custom_hlae_cam";
        const id = isAutoDefault ? `hlae_cam_${Date.now()}_${state.savePresetSeq}` : rawArg1;
        const name = args.argC() >= 3 ? String(args.argV(2) || "").trim() : (isAutoDefault ? "" : id);
        const recDur = Number(state.recorderPrefs?.durationSec || state.playback.camera.durationSec || 5.5);
        const recLookAt = state.recorderPrefs?.lookAtMode || state.playback.camera.lookAtMode || "blend";
        sendWs("save_preset_request", {
            id,
            name,
            waypoints: state.waypoints,
            durationSec: recDur,
            camera: { durationSec: recDur, lookAtMode: recLookAt },
        });
        mirv.message(`[FluentObserver] Sent NEW preset '${name || id}' (${state.waypoints.length} waypoints) to FluentObserver Director!\n`);
    });

    // In-game Recording Overlay Menu commands (active only inside F4 Recording Mode)
    registerCmd("fo_menu_prev", "Recording menu: previous row", () => {
        if (!state.recordingMode) return;
        sendWs("recorder_menu_action", { action: "prev_row", key: "F1" });
    });
    registerCmd("fo_menu_next", "Recording menu: next row", () => {
        if (!state.recordingMode) return;
        sendWs("recorder_menu_action", { action: "next_row", key: "F2" });
    });
    registerCmd("fo_menu_val_next", "Recording menu: cycle current row value forward", () => {
        if (!state.recordingMode) return;
        sendWs("recorder_menu_action", { action: "val_next", key: "F3" });
    });
    registerCmd("fo_menu_val_prev", "Recording menu: cycle current row value backward", () => {
        if (!state.recordingMode) return;
        sendWs("recorder_menu_action", { action: "val_prev", key: "F3" });
    });
    registerCmd("fo_menu_target_prev", "Recording menu: previous target zone", () => {
        if (!state.recordingMode) return;
        sendWs("recorder_menu_action", { action: "target_prev", key: "[" });
    });
    registerCmd("fo_menu_target_next", "Recording menu: next target zone", () => {
        if (!state.recordingMode) return;
        sendWs("recorder_menu_action", { action: "target_next", key: "]" });
    });
    registerCmd("fo_menu_toggle", "Recording menu: collapse or expand menu", () => {
        if (!state.recordingMode) return;
        sendWs("recorder_menu_action", { action: "toggle_menu", key: "\\" });
    });

    // Manual 1-10 spectator key suppression
    registerCmd("fo_manual_spec", "Select a spectator slot: fo_manual_spec 1-10", (args) => {
        const slot = args.argC() >= 2 ? Number(args.argV(1)) : 0;
        if (!Number.isInteger(slot) || slot < 1 || slot > 10) return;
        selectManualPlayer(slot);
    });
    for (let slot = 1; slot <= 10; slot++) mirv.exec(`bind ${slot % 10} "fo_manual_spec ${slot}"`);

    registerCmd("fo_stop", "Stop smooth playback (stays in free-cam when Config Mode or Recording Mode is enabled)", () => {
        stopCinematic(true);
    });

    registerCmd("fo_auto", "Pause or resume AI auto-observer when enabled in Fluent Studio: fo_auto 0|1", (args) => {
        const value = args.argC() >= 2 ? args.argV(1) : (state.localAutoObserve ? "0" : "1");
        if (value === "0") state.localAutoObserve = false;
        else if (value === "1" && state.autoObserve) state.localAutoObserve = true;
        else if (value === "1") {
            mirv.message("[FluentObserver] Enable automatic POV switching in Fluent Studio first.\n");
            return;
        }
        mirv.message(`[FluentObserver] autoObserve = ${state.autoObserve && state.localAutoObserve ? 1 : 0}\n`);
    });

    globalThis[SCRIPT_ID] = {
        // 脚本热重载前释放旧连接并注销回调和命令，避免两份脚本同时处理镜头。
        cleanup() {
            state.disposed = true;
            if (state.peer) closePeer(state.peer);
            mirv.events.cViewRenderSetupView.off(SCRIPT_ID);
            mirv.events.clientFrameStageNotify.off(SCRIPT_ID);
            mirv.events.gameEvent.off(SCRIPT_ID);
            for (const c of state.commands) {
                try { c.unregister(); } catch (_) {}
            }
        },
    };

    mirv.message("[FluentObserver] Loaded. Automatic camera controls follow the settings in Fluent Studio.\n");
}
