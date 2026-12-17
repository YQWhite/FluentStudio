import fs from "node:fs";
import path from "node:path";
import {
  buildTickFeatures,
  classifyUtilityWeapon,
  DEFAULT_UTILITY_HEAD,
  isFirearmWeapon,
  isRealEnemyHurt,
  isRealEnemyKill,
  MAX_PLAYERS,
  NUM_FEATURES,
  clamp,
} from "./models/features.mjs";

function erf(x) {
  const sign = x >= 0 ? 1 : -1;
  const ax = Math.abs(x);
  const t = 1.0 / (1.0 + 0.3275911 * ax);
  const y =
    1.0 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

function gelu(x) {
  return 0.5 * x * (1.0 + erf(x * Math.SQRT1_2));
}

function sigmoid(x) {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

function layerNormRow(x, offset, len, norm) {
  let mean = 0;
  for (let i = 0; i < len; i++) mean += x[offset + i];
  mean /= len;
  let variance = 0;
  for (let i = 0; i < len; i++) {
    const d = x[offset + i] - mean;
    variance += d * d;
  }
  const invStd = 1 / Math.sqrt(variance / len + 1e-5);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = ((x[offset + i] - mean) * invStd) * norm.w[i] + norm.b[i];
  }
  return out;
}

function linearVec(input, inOffset, inDim, layer) {
  const outDim = layer.b.length;
  const out = new Float32Array(outDim);
  const W = layer.w;
  const b = layer.b;
  for (let o = 0; o < outDim; o++) {
    let sum = b[o];
    const row = W[o];
    for (let i = 0; i < inDim; i++) {
      sum += row[i] * input[inOffset + i];
    }
    out[o] = sum;
  }
  return out;
}

export class KillPredictor {
  constructor(checkpointsDir, builtInCheckpoints = checkpointsDir) {
    this.checkpointsDir = path.resolve(checkpointsDir);
    this.builtInCheckpoints = path.resolve(builtInCheckpoints);
    this.model = null;
    this.activeModelFile = null;
    this.strategy = {
      autoSwitchEnabled: false,
      manualSuppressEnabled: false,
      manualSuppressMs: 1000,
      hardMinHoldMs: 3200, // True unbreakable hard lock while current player lives
      minHoldMs: 5000,
      overrideDelta: 0.28,
      postKillHoldMs: 2200,
      postCombatHoldMs: 2200, // ~2s survival hold after observed player's combat ends
      postDeathHoldMs: 1800, // Hold death cam ~1.8s if observed player loses a gunfight
      postCombatBreakThreshold: 0.78, // Legacy threshold (inactive while breakHoldOnRealFireOnly is enabled)
      breakHoldOnRealFireOnly: true, // Break post-combat / post-utility-throw locks ONLY on real enemy damage/kill
      activeCombatCommitThreshold: 0.45, // Commit to current active fight even if a 2nd fight starts elsewhere
      duelPairLockMs: 8000, // Prevent A <-> B flipping during mutual/sequential gunfights
      abReturnLockMs: 6000, // Prevent bouncing straight back to previously left player
      asymmetricDuelFlipEnabled: true, // Allow one-time flip in A <-> B duel when flanked/backstabbed (e.g. 10% vs 80%)
      duelAsymmetricMinProb: 0.72,
      duelAsymmetricMaxCurrentProb: 0.25,
      duelAsymmetricMinDelta: 0.45,
      idleSwitchEnabled: true, // Periodically rotate POV when match is quiet
      idleProbThreshold: 0.25,
      idleSwitchIntervalMs: 8500,
      confirmTicks: 6, // Candidate must beat threshold for N consecutive frames
      emaAlpha: 0.22, // Temporal smoothing alpha (0.1 = smooth, 1.0 = raw)
      antiPingpongEnabled: true, // Prevent A <-> B flipping during mutual gunfights
      sniperBonus: 0.08,
      clutchBonus: 0.12,
      duelLockThreshold: 0.62,
      utilityPriorityEnabled: true, // Calm-window Utility Observer Head
      utilityWeight: 0.22, // Max calm-window observeScore bonus for utility holders (never added to killProb)
      utilityCalmCeiling: 0.25, // Disable utility bonus once match combat heat hits >= 25%
      utilityDwellMs: 650, // Ignore brief scroll-wheel passes through grenades
      utilityMinHoldMs: 4500, // Minimum hold before proactively switching to utility holder
      utilitySwitchCooldownMs: 7000, // Minimum interval between utility-driven switches
      utilityRevisitCooldownMs: 14000, // Avoid cycling repeatedly back to the same utility player
      utilityThrowGraceMs: 2200, // Hold POV briefly after observed player throws utility
      featureWeights: {
        aim: 1.0,
        proximity: 1.0,
        duel: 1.0,
        weapon: 1.0,
      },
    };
    this.emaProbs = new Map();
    this.pendingCandidate = { steamid: null, streak: 0 };
    this.lastViewedAt = new Map();
    this.prevHealthMap = new Map();
    this.activeDuelPeers = new Map();
    this.asymmetricDuelFlippedPairs = new Map();
    this.lastLeftTarget = { steamid: null, leftAt: 0 };
    this.deathState = { steamid: null, diedAt: 0, killerSteamId: null };
    this.lastRoundPhase = null;
    this.utilityHoldSince = new Map();
    this.lastUtilitySwitchAt = 0;
    this.utilityThrowGraceUntil = 0;
    this.prevObservedUtility = { steamid: null, holding: false };
    this.combatState = {
      observedSteamId: null,
      engagedAt: 0,
      lastCombatAt: 0,
      peakProb: 0,
      holdUntil: 0,
      realCombatHoldUntil: 0,
    };
    this.observerState = {
      observedSteamId: null,
      observedSlot: 1,
      observedName: "",
      lastSwitchAt: 0,
      lastKillAt: 0,
      lastKillerSteamId: null,
      switchReason: "STANDBY",
      lockContext: "normal",
      switchHistory: [],
    };
    this.loadLatestModel();
  }

  // 内置和自定义检查点按文件名合并，同名以本地文件为准，无法读取的检查点不阻塞列表。
  listCheckpoints() {
    const files = new Set([this.builtInCheckpoints, this.checkpointsDir].flatMap(dir =>
      fs.existsSync(dir) ? fs.readdirSync(dir).filter(file => /^[\w.-]+\.json$/i.test(file)) : []));
    return [...files]
      .map((f) => {
        const full = this.checkpointPath(f);
        try {
          const parsed = JSON.parse(fs.readFileSync(full, "utf-8"));
          const ptPath = full.replace(/\.json$/i, ".pt");
          return {
            id: f,
            filename: f,
            hasPt: fs.existsSync(ptPath),
            name: parsed.metadata?.name || f,
            trainedAt: parsed.metadata?.trained_at || "",
            bestAuc: parsed.metadata?.best_auc || 0,
            top1Acc: parsed.metadata?.best_top1_acc || 0,
            top2Acc: parsed.metadata?.best_top2_acc || 0,
            samples: parsed.metadata?.samples || 0,
            demos: parsed.metadata?.demos || [],
            featureImportance: parsed.metadata?.feature_importance || [],
            history: parsed.metadata?.history || [],
            active: this.activeModelFile === f,
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  checkpointPath(filename) {
    if (typeof filename !== 'string' || !/^[\w.-]+\.json$/i.test(filename)) throw new Error('无效的模型名称');
    const local = path.join(this.checkpointsDir, filename);
    return fs.existsSync(local) ? local : path.join(this.builtInCheckpoints, filename);
  }

  loadModel(filename) {
    return this.useModel(filename, this.readModel(filename));
  }

  readModel(filename) {
    const full = this.checkpointPath(filename);
    if (!fs.existsSync(full)) {
      throw new Error(`Model file not found: ${full}`);
    }
    const raw = JSON.parse(fs.readFileSync(full, "utf-8"));
    if (raw.format !== "fluent-kill-transformer-v1") {
      throw new Error(`Unsupported model format: ${raw.format}`);
    }
    return raw;
  }

  useModel(filename, raw) {
    this.model = raw;
    this.activeModelFile = filename;
    return this.getModelInfo();
  }

  loadLatestModel() {
    const preferred = this.checkpointPath("fluent_kill_transformer.json");
    if (fs.existsSync(preferred)) {
      this.loadModel(path.basename(preferred));
      return;
    }
    const list = this.listCheckpoints();
    if (list.length > 0) {
      this.loadModel(list[0].filename);
    }
  }

  getModelInfo() {
    if (!this.model) return null;
    return {
      filename: this.activeModelFile,
      arch: this.model.arch,
      metadata: this.model.metadata,
    };
  }

  // 兼容旧的交火打断开关字段，关闭自动切人时清除正在确认和已选中的目标。
  updateStrategy(patch) {
    const normalizedPatch = { ...(patch || {}) };
    if (
      normalizedPatch.breakHoldOnRealDamageOnly !== undefined &&
      normalizedPatch.breakHoldOnRealFireOnly === undefined
    ) {
      normalizedPatch.breakHoldOnRealFireOnly = normalizedPatch.breakHoldOnRealDamageOnly;
    }
    this.strategy = {
      ...this.strategy,
      ...normalizedPatch,
      featureWeights: {
        ...this.strategy.featureWeights,
        ...(normalizedPatch?.featureWeights || {}),
      },
    };
    if (normalizedPatch.autoSwitchEnabled === false) {
      this.pendingCandidate = { steamid: null, streak: 0 };
      this.observerState.observedSteamId = null;
      this.observerState.observedName = "";
      this.observerState.switchReason = "AUTO_SWITCH_DISABLED";
    } else if (
      normalizedPatch.autoSwitchEnabled === true &&
      this.observerState.switchReason === "AUTO_SWITCH_DISABLED"
    ) {
      this.observerState.switchReason = "STANDBY";
    }
    return this.strategy;
  }

  duelPairKey(a, b) {
    const sa = String(a || "");
    const sb = String(b || "");
    return sa < sb ? `${sa}|${sb}` : `${sb}|${sa}`;
  }

  hasAsymmetricFlippedPair(a, b, nowMs) {
    for (const [k, exp] of this.asymmetricDuelFlippedPairs.entries()) {
      if (exp <= nowMs) this.asymmetricDuelFlippedPairs.delete(k);
    }
    const exp = this.asymmetricDuelFlippedPairs.get(this.duelPairKey(a, b));
    return Boolean(exp && exp > nowMs);
  }

  // 默认清理逐帧统计。切换数据源时额外清掉观战目标、交火锁定和防回切状态。
  resetSmoothing(clearObserved = false) {
    this.emaProbs.clear();
    this.pendingCandidate = { steamid: null, streak: 0 };
    this.prevHealthMap.clear();
    this.utilityHoldSince.clear();
    if (clearObserved) {
      this.lastViewedAt.clear();
      this.activeDuelPeers.clear();
      this.asymmetricDuelFlippedPairs.clear();
      this.lastLeftTarget = { steamid: null, leftAt: 0 };
      this.deathState = { steamid: null, diedAt: 0, killerSteamId: null };
      this.lastRoundPhase = null;
      this.lastUtilitySwitchAt = 0;
      this.utilityThrowGraceUntil = 0;
      this.prevObservedUtility = { steamid: null, holding: false };
      this.combatState = {
        observedSteamId: null,
        engagedAt: 0,
        lastCombatAt: 0,
        peakProb: 0,
        holdUntil: 0,
        realCombatHoldUntil: 0,
      };
      this.observerState.observedSteamId = null;
      this.observerState.observedSlot = 1;
      this.observerState.observedName = "";
      this.observerState.lastSwitchAt = 0;
      this.observerState.lastKillAt = 0;
      this.observerState.lastKillerSteamId = null;
      this.observerState.switchReason = "STANDBY";
      this.observerState.lockContext = "normal";
    }
  }

  /**
   * Pure JS forward pass identical to PyTorch FluentKillTransformer
   */
  forwardTransformer(features, aliveMask, teamIds) {
    if (!this.model) {
      const probs = new Float32Array(MAX_PLAYERS);
      for (let i = 0; i < MAX_PLAYERS; i++) {
        if (!aliveMask[i]) continue;
        const b = i * NUM_FEATURES;
        const z = -2.2 + 2.6 * features[b + 1] + 2.0 * features[b + 2] + 1.8 * features[b + 6] + 0.8 * features[b + 12];
        probs[i] = sigmoid(z);
      }
      return probs;
    }

    const { d_model: D, nhead: H } = this.model.arch;
    const hd = D / H;
    const W = this.model.weights;

    let hidden = new Float32Array(MAX_PLAYERS * D);
    for (let s = 0; s < MAX_PLAYERS; s++) {
      const proj = linearVec(features, s * NUM_FEATURES, NUM_FEATURES, W.in_proj);
      const tid = teamIds[s] < 0 ? 2 : Math.min(2, teamIds[s]);
      const emb = W.team_emb[tid];
      const summed = new Float32Array(D);
      for (let d = 0; d < D; d++) summed[d] = proj[d] + emb[d];
      const normed = layerNormRow(summed, 0, D, W.in_norm);
      for (let d = 0; d < D; d++) hidden[s * D + d] = gelu(normed[d]);
    }

    for (const blk of W.blocks) {
      const Q = new Float32Array(MAX_PLAYERS * D);
      const K = new Float32Array(MAX_PLAYERS * D);
      const V = new Float32Array(MAX_PLAYERS * D);

      for (let s = 0; s < MAX_PLAYERS; s++) {
        const nr = layerNormRow(hidden, s * D, D, blk.norm1);
        Q.set(linearVec(nr, 0, D, blk.q_proj), s * D);
        K.set(linearVec(nr, 0, D, blk.k_proj), s * D);
        V.set(linearVec(nr, 0, D, blk.v_proj), s * D);
      }

      const attnCtx = new Float32Array(MAX_PLAYERS * D);
      const scale = 1.0 / Math.sqrt(hd);

      for (let s = 0; s < MAX_PLAYERS; s++) {
        for (let h = 0; h < H; h++) {
          const hOff = h * hd;
          const scores = new Float32Array(MAX_PLAYERS);
          let maxScore = -1e9;
          for (let t = 0; t < MAX_PLAYERS; t++) {
            if (!aliveMask[t]) {
              scores[t] = -1e9;
              continue;
            }
            let dot = 0;
            for (let k = 0; k < hd; k++) {
              dot += Q[s * D + hOff + k] * K[t * D + hOff + k];
            }
            scores[t] = dot * scale;
            if (scores[t] > maxScore) maxScore = scores[t];
          }
          let expSum = 0;
          for (let t = 0; t < MAX_PLAYERS; t++) {
            if (!aliveMask[t]) {
              scores[t] = 0;
              continue;
            }
            const e = Math.exp(scores[t] - maxScore);
            scores[t] = e;
            expSum += e;
          }
          const invSum = expSum > 0 ? 1 / expSum : 0;
          for (let k = 0; k < hd; k++) {
            let acc = 0;
            for (let t = 0; t < MAX_PLAYERS; t++) {
              if (!aliveMask[t]) continue;
              acc += scores[t] * invSum * V[t * D + hOff + k];
            }
            attnCtx[s * D + hOff + k] = acc;
          }
        }
      }

      const postAttn = new Float32Array(MAX_PLAYERS * D);
      for (let s = 0; s < MAX_PLAYERS; s++) {
        const proj = linearVec(attnCtx, s * D, D, blk.out_proj);
        for (let d = 0; d < D; d++) {
          postAttn[s * D + d] = hidden[s * D + d] + proj[d];
        }
      }

      const nextHidden = new Float32Array(MAX_PLAYERS * D);
      for (let s = 0; s < MAX_PLAYERS; s++) {
        const nr2 = layerNormRow(postAttn, s * D, D, blk.norm2);
        const f1 = linearVec(nr2, 0, D, blk.ff1);
        for (let i = 0; i < f1.length; i++) f1[i] = gelu(f1[i]);
        const f2 = linearVec(f1, 0, f1.length, blk.ff2);
        for (let d = 0; d < D; d++) {
          nextHidden[s * D + d] = postAttn[s * D + d] + f2[d];
        }
      }
      hidden = nextHidden;
    }

    const probs = new Float32Array(MAX_PLAYERS);
    for (let s = 0; s < MAX_PLAYERS; s++) {
      if (!aliveMask[s]) {
        probs[s] = 0;
        continue;
      }
      const h1 = linearVec(hidden, s * D, D, W.head_fc1);
      for (let i = 0; i < h1.length; i++) h1[i] = gelu(h1[i]);
      const out = linearVec(h1, 0, h1.length, W.head_fc2);
      probs[s] = sigmoid(out[0]);
    }
    return probs;
  }

  /**
   * Calm-Window Utility Observer Head (runs on Transformer inputs/model config):
   * scores alive players holding smoke/molotov/flash/HE/decoy during quiet windows
   * using hold dwell time + lineup stance + tactical proximity + freshness.
   * Never alters killProb or rawProb so combat thresholds & 3D cinematics remain pure.
   */
  forwardUtilityHead(players, features, aliveMask, combatHeat, roundPhase, hasCombatEvent, nowMs) {
    const head = this.model?.utility_head || DEFAULT_UTILITY_HEAD;
    const enabled = this.strategy.utilityPriorityEnabled !== false;
    const utilityWeight = clamp(Number(this.strategy.utilityWeight ?? 0.22), 0, 0.4);
    const calmCeiling = clamp(Number(this.strategy.utilityCalmCeiling ?? 0.25), 0.1, 0.45);
    const dwellMs = Math.max(0, Number(this.strategy.utilityDwellMs ?? 650));
    const revisitMs = Math.max(0, Number(this.strategy.utilityRevisitCooldownMs ?? 14000));

    let calmGate = 0;
    if (enabled && roundPhase === "live" && !hasCombatEvent && combatHeat < calmCeiling) {
      const fullCalmLimit = calmCeiling * 0.55;
      calmGate =
        combatHeat <= fullCalmLimit
          ? 1.0
          : clamp((calmCeiling - combatHeat) / Math.max(0.02, calmCeiling - fullCalmLimit), 0, 1);
    }

    const activeSteamIds = new Set();
    const results = new Array(players.length);

    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      const sid = String(p.steamid || i);
      activeSteamIds.add(sid);

      if (!aliveMask[i]) {
        this.utilityHoldSince.delete(sid);
        results[i] = {
          holdingUtility: false,
          utilityKind: null,
          utilityLabel: "",
          utilityHoldMs: 0,
          utilityBonus: 0,
        };
        continue;
      }

      const info = classifyUtilityWeapon(p.weapon ?? p.active_weapon_name, p.weaponType, head);
      if (!info.isUtility) {
        this.utilityHoldSince.delete(sid);
        results[i] = {
          holdingUtility: false,
          utilityKind: null,
          utilityLabel: "",
          utilityHoldMs: 0,
          utilityBonus: 0,
        };
        continue;
      }

      let holdRec = this.utilityHoldSince.get(sid);
      if (!holdRec || holdRec.kind !== info.kind) {
        holdRec = { sinceMs: nowMs, kind: info.kind };
        this.utilityHoldSince.set(sid, holdRec);
      }
      const holdMs = Math.max(0, nowMs - holdRec.sinceMs);

      let bonus = 0;
      if (calmGate > 0 && utilityWeight > 0 && holdMs >= dwellMs) {
        const dwellFactor = clamp(0.4 + ((holdMs - dwellMs) / 450) * 0.6, 0.4, 1.0);
        const b = i * NUM_FEATURES;
        const speedNorm = features[b + 7] ?? 0;
        const proxNorm = features[b + 2] ?? 0;
        const pitchBoost = Number(p.pitch || 0) < -8 ? Number(head.pitchLineupBoost ?? 0.12) : 0;
        const stanceBoost = speedNorm < 0.45 ? Number(head.steadyStanceBoost ?? 0.08) : 0;
        const proxBoost =
          proxNorm >= 0.14 && proxNorm <= 0.62 ? Number(head.proximitySweetSpotBoost ?? 0.08) : 0;
        const contextMult = clamp(1.0 + pitchBoost + stanceBoost + proxBoost, 0.85, 1.25);

        const lastViewed = this.lastViewedAt.get(sid) || 0;
        const isCurrentObserved = sid === this.observerState.observedSteamId;
        const freshMult =
          !isCurrentObserved && lastViewed > 0 && nowMs - lastViewed < revisitMs ? 0.25 : 1.0;

        const utilScore = clamp(info.tierWeight * dwellFactor * contextMult * freshMult, 0, 1.25);
        bonus = clamp(utilityWeight * utilScore * calmGate, 0, 0.45);
      }

      results[i] = {
        holdingUtility: true,
        utilityKind: info.kind,
        utilityLabel: info.label,
        utilityHoldMs: holdMs,
        utilityBonus: Number(bonus.toFixed(4)),
      };
    }

    for (const sid of this.utilityHoldSince.keys()) {
      if (!activeSteamIds.has(sid)) this.utilityHoldSince.delete(sid);
    }

    return results;
  }

  /**
   * Evaluate live game frame with EMA smoothing + Hard Hold + Anti-Pingpong + Confirm Streak
   */
  evaluate(frame, nowMs = Date.now()) {
    const players = (frame.players || []).slice(0, MAX_PLAYERS);
    const { features, aliveMask, teamIds } = buildTickFeatures(players, Boolean(frame.bombPlanted));

    const fw = this.strategy.featureWeights;
    if (fw.aim !== 1 || fw.proximity !== 1 || fw.duel !== 1 || fw.weapon !== 1) {
      for (let i = 0; i < players.length; i++) {
        const b = i * NUM_FEATURES;
        features[b + 1] = clamp(features[b + 1] * fw.aim, 0, 1);
        features[b + 2] = clamp(features[b + 2] * fw.proximity, 0, 1);
        features[b + 6] = clamp(features[b + 6] * fw.duel, 0, 1);
        features[b + 12] = clamp(features[b + 12] * fw.weapon, 0, 1);
      }
    }

    const rawProbs = this.forwardTransformer(features, aliveMask, teamIds);

    let aliveCT = 0;
    let aliveT = 0;
    for (let i = 0; i < players.length; i++) {
      if (!aliveMask[i]) continue;
      if (teamIds[i] === 0) aliveCT++;
      else if (teamIds[i] === 1) aliveT++;
    }

    const alpha = clamp(Number(this.strategy.emaAlpha ?? 0.22), 0.05, 1.0);
    const damagedDropMap = new Map();
    const predictions = [];

    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      const sid = String(p.steamid || i);
      const hp = Number(p.health || 0);
      const prevHp = this.prevHealthMap.get(sid);
      const hpDrop = prevHp !== undefined ? prevHp - hp : 0;
      if (aliveMask[i] && prevHp !== undefined && hpDrop >= 8) {
        damagedDropMap.set(sid, hpDrop);
      }
      this.prevHealthMap.set(sid, hp);

      let duelOpponent = null;
      let duelOpponentSteamId = null;
      let minDist = 1e9;
      if (aliveMask[i]) {
        for (let j = 0; j < players.length; j++) {
          if (i === j || !aliveMask[j] || teamIds[j] === teamIds[i]) continue;
          const q = players[j];
          const d = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
          if (d < minDist) {
            minDist = d;
            duelOpponent = q.name;
            duelOpponentSteamId = String(q.steamid || j);
          }
        }
      }

      const myTeamCount = teamIds[i] === 0 ? aliveCT : aliveT;
      const enemyCount = teamIds[i] === 0 ? aliveT : aliveCT;
      const wepStr = String(p.weapon || p.active_weapon_name || "");
      const wepType = String(p.weaponType || "");
      const utilInfo = classifyUtilityWeapon(wepStr, wepType);
      const isUtilOrC4 = utilInfo.isUtility || wepStr.toLowerCase().includes("c4");
      const hasFirearm = (!wepStr && !wepType) || isFirearmWeapon(wepStr, wepType);

      let baseProb = aliveMask[i] && enemyCount > 0 ? Number(rawProbs[i] || 0) : 0;
      let adjProb = baseProb;
      const b = i * NUM_FEATURES;

      if (aliveMask[i] && enemyCount > 0) {
        if (isUtilOrC4) {
          baseProb = Math.min(baseProb, 0.14);
          adjProb = Math.min(adjProb, 0.14);
        } else if (!hasFirearm && minDist > 220) {
          baseProb = Math.min(baseProb, 0.16);
          adjProb = Math.min(adjProb, 0.16);
        } else {
          if (p.scoped) adjProb = clamp(adjProb + this.strategy.sniperBonus, 0, 0.99);
          if (myTeamCount === 1 && enemyCount >= 1 && baseProb >= 0.15) {
            adjProb = clamp(adjProb + this.strategy.clutchBonus, 0, 0.99);
          }
        }
      } else {
        baseProb = 0;
        adjProb = 0;
      }

      // Apply EMA temporal smoothing per steamid
      const prevEma = this.emaProbs.get(sid);
      const smoothedProb = aliveMask[i]
        ? prevEma === undefined
          ? adjProb
          : prevEma * (1 - alpha) + adjProb * alpha
        : 0;
      this.emaProbs.set(sid, smoothedProb);

      predictions.push({
        slot: p.slot ?? i + 1,
        steamid: sid,
        name: p.name || `Player ${i + 1}`,
        team: teamIds[i] === 0 ? "CT" : "T",
        alive: Boolean(aliveMask[i]),
        health: hp,
        weapon: p.weapon || "",
        weaponType: wepType,
        hasFirearm,
        scoped: Boolean(p.scoped),
        rawProb: Number(baseProb.toFixed(4)),
        killProb: Number(smoothedProb.toFixed(4)),
        aimAlign: Number(features[b + 1].toFixed(3)),
        proximity: Number(features[b + 2].toFixed(3)),
        mutualDuel: Number(features[b + 6].toFixed(3)),
        nearestDist: minDist < 1e8 ? Math.round(minDist) : null,
        duelOpponent,
        duelOpponentSteamId,
        holdingUtility: false,
        utilityKind: null,
        utilityLabel: "",
        utilityHoldMs: 0,
        utilityBonus: 0,
        observeScore: Number(smoothedProb.toFixed(4)),
      });
    }

    const roundPhase =
      frame.roundPhase || (frame.isFreezePeriod ? "freezetime" : frame.isRoundOver ? "over" : "live");
    if (roundPhase === "freezetime" && this.lastRoundPhase !== "freezetime") {
      this.deathState = { steamid: null, diedAt: 0, killerSteamId: null };
      this.combatState.holdUntil = 0;
      this.combatState.realCombatHoldUntil = 0;
      this.activeDuelPeers.clear();
      this.asymmetricDuelFlippedPairs.clear();
      this.lastLeftTarget = { steamid: null, leftAt: 0 };
      this.utilityHoldSince.clear();
      this.lastUtilitySwitchAt = 0;
      this.utilityThrowGraceUntil = 0;
      this.prevObservedUtility = { steamid: null, holding: false };
      this.observerState.lockContext = "normal";
    }
    this.lastRoundPhase = roundPhase;

    const posMap = new Map();
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      posMap.set(String(p.steamid || i), {
        x: Number(p.x || 0),
        y: Number(p.y || 0),
        z: Number(p.z || 0),
        pitch: Number(p.pitch || 0),
        yaw: Number(p.yaw || 0),
      });
    }
    const distBetween = (sidA, sidB) => {
      const pa = posMap.get(sidA);
      const pb = posMap.get(sidB);
      if (!pa || !pb) return 1e9;
      return Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z);
    };
    const aimCosBetween = (sidFrom, sidTo) => {
      const a = posMap.get(sidFrom);
      const b = posMap.get(sidTo);
      if (!a || !b) return -1;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-3) return 1;
      const yawR = (a.yaw * Math.PI) / 180;
      const pitchR = (a.pitch * Math.PI) / 180;
      const fx = Math.cos(yawR) * Math.cos(pitchR);
      const fy = Math.sin(yawR) * Math.cos(pitchR);
      const fz = -Math.sin(pitchR);
      return (fx * dx + fy * dy + fz * dz) / len;
    };

    const rawAlivePreds = predictions.filter((p) => p.alive);
    const validRecentKill = isRealEnemyKill(frame.recentKill, players) ? frame.recentKill : null;
    const validRecentHurt = isRealEnemyHurt(frame.recentHurt, players, {
      minFirearmDmg: 8,
      minUtilityDmg: 25,
    })
      ? frame.recentHurt
      : null;
    if (frame.recentHurt && !validRecentHurt && frame.recentHurt.victimSteamId) {
      damagedDropMap.delete(String(frame.recentHurt.victimSteamId));
    }

    const pureMaxKillProb = rawAlivePreds.length > 0 ? Math.max(...rawAlivePreds.map((p) => p.killProb)) : 0;
    const pureMaxRawProb = rawAlivePreds.length > 0 ? Math.max(...rawAlivePreds.map((p) => p.rawProb)) : 0;
    const hasCombatHpDrop = [...damagedDropMap.keys()].some((sid) => {
      const p = predictions.find((x) => x.alive && x.steamid === sid);
      return Boolean(p && (p.nearestDist ?? 9999) <= 2200);
    });
    const hasAnyCombatEvent = Boolean(validRecentKill || validRecentHurt || hasCombatHpDrop);
    const combatHeat = Math.max(pureMaxKillProb, pureMaxRawProb);

    const utilityScores = this.forwardUtilityHead(
      players,
      features,
      aliveMask,
      combatHeat,
      roundPhase,
      hasAnyCombatEvent,
      nowMs
    );
    for (let i = 0; i < predictions.length; i++) {
      const u = utilityScores[i];
      if (!u) continue;
      predictions[i].holdingUtility = u.holdingUtility;
      predictions[i].utilityKind = u.utilityKind;
      predictions[i].utilityLabel = u.utilityLabel;
      predictions[i].utilityHoldMs = u.utilityHoldMs;
      predictions[i].utilityBonus = u.utilityBonus;
      predictions[i].observeScore = Number(
        clamp(predictions[i].killProb + u.utilityBonus, 0, 0.99).toFixed(4)
      );
    }

    predictions.sort((a, b) =>
      b.killProb !== a.killProb ? b.killProb - a.killProb : b.observeScore - a.observeScore
    );
    const alivePreds = predictions.filter((p) => p.alive);
    const topCandidate = alivePreds[0] || predictions[0] || null;
    const maxKillProb = topCandidate && topCandidate.alive ? topCandidate.killProb : 0;
    const maxRawProb = alivePreds.length > 0 ? Math.max(...alivePreds.map((p) => p.rawProb)) : 0;

    if (validRecentKill && validRecentKill.attackerSteamId) {
      this.observerState.lastKillAt = nowMs;
      this.observerState.lastKillerSteamId = String(validRecentKill.attackerSteamId);
    }

    const currentAlive = predictions.find(
      (p) => p.alive && p.steamid === this.observerState.observedSteamId
    );

    const throwGraceMs = Math.max(0, Number(this.strategy.utilityThrowGraceMs ?? 2200));
    if (
      currentAlive &&
      this.prevObservedUtility.steamid === currentAlive.steamid &&
      this.prevObservedUtility.holding &&
      !currentAlive.holdingUtility &&
      roundPhase === "live" &&
      throwGraceMs > 0
    ) {
      this.utilityThrowGraceUntil = Math.max(this.utilityThrowGraceUntil, nowMs + throwGraceMs);
    }
    this.prevObservedUtility = currentAlive
      ? { steamid: currentAlive.steamid, holding: Boolean(currentAlive.holdingUtility) }
      : { steamid: null, holding: false };

    if (this.combatState.observedSteamId !== (currentAlive?.steamid || null)) {
      this.combatState = {
        observedSteamId: currentAlive?.steamid || null,
        engagedAt: 0,
        lastCombatAt: 0,
        peakProb: 0,
        holdUntil: 0,
        realCombatHoldUntil: 0,
      };
    }

    const postCombatMs = Math.max(
      0,
      Number(this.strategy.postCombatHoldMs ?? this.strategy.postKillHoldMs ?? 2200)
    );
    if (currentAlive) {
      const killerIsCurrent = Boolean(
        validRecentKill?.attackerSteamId &&
          String(validRecentKill.attackerSteamId) === currentAlive.steamid
      );
      const hurtInvolvesCurrent = Boolean(
        validRecentHurt &&
          (String(validRecentHurt.attackerSteamId) === currentAlive.steamid ||
            String(validRecentHurt.victimSteamId) === currentAlive.steamid)
      );
      const tookDamageCurrent =
        damagedDropMap.has(currentAlive.steamid) && (currentAlive.nearestDist ?? 9999) <= 2200;

      if (killerIsCurrent || hurtInvolvesCurrent || tookDamageCurrent) {
        this.combatState.engagedAt = this.combatState.engagedAt || nowMs;
        this.combatState.lastCombatAt = nowMs;
        this.combatState.holdUntil = Math.max(this.combatState.holdUntil, nowMs + postCombatMs);
        this.combatState.realCombatHoldUntil = Math.max(
          this.combatState.realCombatHoldUntil || 0,
          nowMs + postCombatMs
        );
      }

      if (currentAlive.killProb >= 0.55) {
        this.combatState.engagedAt = this.combatState.engagedAt || nowMs;
        this.combatState.lastCombatAt = nowMs;
        this.combatState.peakProb = Math.max(this.combatState.peakProb, currentAlive.killProb);
      } else if (this.combatState.peakProb >= 0.55 && currentAlive.killProb < 0.42) {
        this.combatState.holdUntil = Math.max(this.combatState.holdUntil, nowMs + postCombatMs);
        this.combatState.peakProb = 0;
      }
    }

    // Track active A <-> B duel peers & block bouncing back to duel opponent or recently left target
    for (const [sid, exp] of this.activeDuelPeers.entries()) {
      if (exp <= nowMs) this.activeDuelPeers.delete(sid);
    }
    const duelLockMs = Math.max(1000, Number(this.strategy.duelPairLockMs ?? 8000));
    const abReturnLockMs = Math.max(0, Number(this.strategy.abReturnLockMs ?? 6000));

    const currentEngaged = Boolean(
      currentAlive &&
        (currentAlive.killProb >= 0.3 ||
          currentAlive.rawProb >= 0.36 ||
          nowMs - this.combatState.lastCombatAt < 2500)
    );

    const isHurtPairWithCurrent = (cand) =>
      Boolean(
        currentAlive &&
          cand &&
          validRecentHurt &&
          ((String(validRecentHurt.attackerSteamId) === currentAlive.steamid &&
            String(validRecentHurt.victimSteamId) === cand.steamid) ||
            (String(validRecentHurt.victimSteamId) === currentAlive.steamid &&
              String(validRecentHurt.attackerSteamId) === cand.steamid))
      );

    const isCandidateFightingSomeoneElse = (cand) => {
      if (!currentAlive || !cand || cand.team === currentAlive.team) return false;
      if (validRecentHurt) {
        const hAtt = String(validRecentHurt.attackerSteamId || "");
        const hVic = String(validRecentHurt.victimSteamId || "");
        if (
          (hAtt === cand.steamid && hVic && hVic !== currentAlive.steamid) ||
          (hVic === cand.steamid && hAtt && hAtt !== currentAlive.steamid)
        ) {
          return true;
        }
      }
      const dToCurrent = distBetween(cand.steamid, currentAlive.steamid);
      const cosCandToCurrent = aimCosBetween(cand.steamid, currentAlive.steamid);
      for (const other of alivePreds) {
        if (other.team !== currentAlive.team || other.steamid === currentAlive.steamid) continue;
        const dToOther = distBetween(cand.steamid, other.steamid);
        const cosCandToOther = aimCosBetween(cand.steamid, other.steamid);
        if (
          dToOther < dToCurrent &&
          cosCandToOther >= 0.78 &&
          cosCandToOther > cosCandToCurrent + 0.12
        ) {
          return true;
        }
      }
      return false;
    };

    const isActualDuelWithCurrent = (cand) => {
      if (!currentAlive || !cand || cand.team === currentAlive.team) return false;
      if (isHurtPairWithCurrent(cand)) return true;
      if (isCandidateFightingSomeoneElse(cand)) return false;
      const d = distBetween(currentAlive.steamid, cand.steamid);
      if (d > 1650) return false;
      if (!currentEngaged) return false;
      const cosCurToCand = aimCosBetween(currentAlive.steamid, cand.steamid);
      const cosCandToCur = aimCosBetween(cand.steamid, currentAlive.steamid);
      return (
        d <= 450 ||
        (cosCurToCand >= 0.78 && cosCandToCur >= 0.45) ||
        (cosCandToCur >= 0.88 && cosCurToCand >= 0.25) ||
        (cosCandToCur >= 0.88 && cand.killProb >= 0.35)
      );
    };

    if (currentAlive) {
      for (const q of alivePreds) {
        if (q.team === currentAlive.team) continue;
        if (isActualDuelWithCurrent(q)) {
          this.activeDuelPeers.set(q.steamid, nowMs + duelLockMs);
        } else if (!currentEngaged && isCandidateFightingSomeoneElse(q)) {
          this.activeDuelPeers.delete(q.steamid);
        }
      }
    }

    const isDuelPeer = (cand) => {
      if (!this.strategy.antiPingpongEnabled || !currentAlive || !cand) return false;
      if (cand.team === currentAlive.team) return false;
      if ((this.activeDuelPeers.get(cand.steamid) || 0) > nowMs) return true;
      return isActualDuelWithCurrent(cand);
    };

    const isRecentlyLeftReturn = (cand) => {
      if (!this.strategy.antiPingpongEnabled || !cand || !this.lastLeftTarget.steamid) return false;
      return (
        this.lastLeftTarget.steamid === cand.steamid &&
        nowMs - this.lastLeftTarget.leftAt < abReturnLockMs
      );
    };

    const isBlockedSwitchTarget = (cand) => isDuelPeer(cand) || isRecentlyLeftReturn(cand);

    const commitThresh = Number(this.strategy.activeCombatCommitThreshold ?? 0.45);
    const hasNearbyAliveEnemy = currentAlive
      ? alivePreds.some(
          (q) => q.team !== currentAlive.team && distBetween(currentAlive.steamid, q.steamid) <= 1600
        )
      : false;
    const currentInActiveCombat = Boolean(
      currentAlive &&
        (currentAlive.killProb >= commitThresh ||
          currentAlive.rawProb >= commitThresh + 0.08 ||
          (nowMs - this.combatState.lastCombatAt < 1800 &&
            hasNearbyAliveEnemy &&
            currentAlive.killProb >= 0.3))
    );

    let liveOtherCombatTarget = null;
    let extremeOtherCandidate = null;
    if (currentAlive) {
      const otherKillAttacker =
        validRecentKill?.attackerSteamId &&
        String(validRecentKill.attackerSteamId) !== currentAlive.steamid
          ? predictions.find(
              (p) =>
                p.alive &&
                p.steamid === String(validRecentKill.attackerSteamId) &&
                !isBlockedSwitchTarget(p)
            )
          : null;

      let otherHurtTarget = null;
      if (validRecentHurt) {
        const hAtt = String(validRecentHurt.attackerSteamId || "");
        const hVic = String(validRecentHurt.victimSteamId || "");
        const attPred = hAtt ? predictions.find((p) => p.steamid === hAtt) : null;
        const vicPred = hVic ? predictions.find((p) => p.steamid === hVic) : null;
        if (
          hAtt !== currentAlive.steamid &&
          hVic !== currentAlive.steamid &&
          !isDuelPeer(attPred) &&
          !isDuelPeer(vicPred)
        ) {
          const cand =
            (attPred && attPred.alive && !isBlockedSwitchTarget(attPred) ? attPred : null) ||
            (vicPred && vicPred.alive && !isBlockedSwitchTarget(vicPred) ? vicPred : null);
          otherHurtTarget = cand;
        }
      }

      const otherDamagedFighter =
        [...damagedDropMap.keys()]
          .filter((sid) => sid !== currentAlive.steamid)
          .map((sid) => predictions.find((p) => p.alive && p.steamid === sid))
          .find(
            (p) =>
              p &&
              !isBlockedSwitchTarget(p) &&
              !isDuelPeer(p) &&
              p.killProb >= 0.45 &&
              (p.nearestDist ?? 9999) <= 2200
          ) || null;
      liveOtherCombatTarget = otherKillAttacker || otherHurtTarget || otherDamagedFighter;

      const breakThresh = Number(this.strategy.postCombatBreakThreshold ?? 0.78);
      extremeOtherCandidate =
        this.strategy.breakHoldOnRealFireOnly === false
          ? predictions.find(
              (p) =>
                p.alive &&
                p.steamid !== currentAlive.steamid &&
                !isBlockedSwitchTarget(p) &&
                p.killProb >= breakThresh
            ) || null
          : null;
    }

    let nextTarget = currentAlive || topCandidate;
    let reason = this.observerState.switchReason;

    const calmCeiling = clamp(Number(this.strategy.utilityCalmCeiling ?? 0.25), 0.1, 0.45);
    const utilityMinHoldMs = Math.max(0, Number(this.strategy.utilityMinHoldMs ?? 4500));
    const utilitySwitchCdMs = Math.max(0, Number(this.strategy.utilitySwitchCooldownMs ?? 7000));
    const utilityDwellMs = Math.max(0, Number(this.strategy.utilityDwellMs ?? 650));
    const utilityRevisitMs = Math.max(0, Number(this.strategy.utilityRevisitCooldownMs ?? 14000));
    const isCalmMatch = roundPhase === "live" && !hasAnyCombatEvent && combatHeat < calmCeiling;
    const isQualifiedUtilityHolder = (p) => {
      if (!p || !p.alive || !p.holdingUtility) return false;
      if ((p.utilityHoldMs ?? 0) < utilityDwellMs || (p.utilityBonus ?? 0) < 0.08) return false;
      const lv = this.lastViewedAt.get(p.steamid) || 0;
      if (lv > 0 && nowMs - lv < utilityRevisitMs) return false;
      return true;
    };
    const pickInitialOrDeathTarget = (fallbackCand) => {
      if (!isCalmMatch || this.strategy.utilityPriorityEnabled === false) return fallbackCand;
      const utilPool = alivePreds
        .filter((p) => p.steamid !== currentAlive?.steamid && !isBlockedSwitchTarget(p) && isQualifiedUtilityHolder(p))
        .sort((a, b) => b.observeScore - a.observeScore);
      return utilPool[0] || fallbackCand;
    };

    if (this.strategy.autoSwitchEnabled && topCandidate) {
      const elapsedHold = nowMs - this.observerState.lastSwitchAt;
      const hardMinHoldMs = Math.max(0, Number(this.strategy.hardMinHoldMs ?? 3200));
      const confirmReq = Math.max(1, Number(this.strategy.confirmTicks ?? 6));
      const postKillMs = Math.max(0, Number(this.strategy.postKillHoldMs ?? 2200));
      const postDeathMs = Math.max(0, Number(this.strategy.postDeathHoldMs ?? 1800));
      const inPostCombatHold =
        Boolean(currentAlive) &&
        (nowMs < this.combatState.holdUntil ||
          (nowMs - this.observerState.lastKillAt < postKillMs &&
            currentAlive.steamid === this.observerState.lastKillerSteamId));
      const inRealPostCombatHold =
        Boolean(currentAlive) &&
        (nowMs < (this.combatState.realCombatHoldUntil || 0) ||
          (nowMs - this.observerState.lastKillAt < postKillMs &&
            currentAlive.steamid === this.observerState.lastKillerSteamId));
      const isIdleWindow =
        Boolean(currentAlive) &&
        roundPhase !== "over" &&
        this.strategy.idleSwitchEnabled !== false &&
        maxKillProb < Number(this.strategy.idleProbThreshold ?? 0.25) &&
        !(
          isCalmMatch &&
          (currentAlive.holdingUtility || nowMs < this.utilityThrowGraceUntil) &&
          elapsedHold < Number(this.strategy.idleSwitchIntervalMs ?? 8500) + 4000
        ) &&
        elapsedHold >= Number(this.strategy.idleSwitchIntervalMs ?? 8500);

      const inUtilityLock =
        Boolean(currentAlive) &&
        (this.observerState.lockContext === "utility" ||
          Boolean(currentAlive.holdingUtility) ||
          nowMs < this.utilityThrowGraceUntil);

      const minFlankerProb = clamp(Number(this.strategy.duelAsymmetricMinProb ?? 0.72), 0.55, 0.95);
      const maxCurProb = clamp(Number(this.strategy.duelAsymmetricMaxCurrentProb ?? 0.25), 0.05, 0.45);
      const minDelta = clamp(Number(this.strategy.duelAsymmetricMinDelta ?? 0.45), 0.25, 0.8);
      const asymmetricDuelFlipCand =
        this.strategy.asymmetricDuelFlipEnabled !== false &&
        currentAlive &&
        roundPhase === "live" &&
        !currentInActiveCombat &&
        !inRealPostCombatHold &&
        elapsedHold >= 800 &&
        currentAlive.killProb <= maxCurProb &&
        currentAlive.rawProb <= maxCurProb + 0.08
          ? alivePreds
              .filter((p) => {
                if (p.team === currentAlive.team) return false;
                const d = distBetween(currentAlive.steamid, p.steamid);
                if (d > 1650) return false;
                const cosBtoA = aimCosBetween(p.steamid, currentAlive.steamid);
                const isFlankOrDuelPeer = isDuelPeer(p) || (d <= 1200 && cosBtoA >= 0.88);
                if (!isFlankOrDuelPeer || cosBtoA < 0.85) return false;
                if (!p.hasFirearm && d > 220) return false;
                if (isRecentlyLeftReturn(p)) return false;
                if (this.hasAsymmetricFlippedPair(currentAlive.steamid, p.steamid, nowMs)) return false;
                if (p.killProb < minFlankerProb || p.rawProb < minFlankerProb - 0.06) return false;
                return p.killProb - currentAlive.killProb >= minDelta;
              })
              .sort((a, b) => b.killProb - a.killProb)[0] || null
          : null;

      const applyAsymmetricDuelFlip = () => {
        const flipConfirmReq = Math.min(confirmReq, 3);
        if (this.pendingCandidate.steamid === asymmetricDuelFlipCand.steamid) {
          this.pendingCandidate.streak++;
        } else {
          this.pendingCandidate = { steamid: asymmetricDuelFlipCand.steamid, streak: 1 };
        }
        if (this.pendingCandidate.streak >= flipConfirmReq) {
          nextTarget = asymmetricDuelFlipCand;
          reason = "DUEL_ASYMMETRIC_FLIP";
          this.combatState.holdUntil = 0;
          this.combatState.realCombatHoldUntil = 0;
          this.utilityThrowGraceUntil = 0;
          this.pendingCandidate = { steamid: null, streak: 0 };
        } else {
          nextTarget = currentAlive;
          reason = "CONFIRMING_DUEL_FLIP";
        }
      };

      // Optional handoff before the normal target commit. The original bookkeeping,
      // switch history and native selection path remain shared across policies.
      const planned = this.chooseCamera?.(predictions, validRecentHurt, validRecentKill, nowMs);
      if (planned) {
        nextTarget = planned.target;
        reason = planned.reason;
        this.pendingCandidate = { steamid: null, streak: 0 };
        this.deathState = { steamid: null, diedAt: 0, killerSteamId: null };
        if (reason === 'UTILITY_IDLE_ROTATION') this.lastUtilitySwitchAt = nowMs;
      } else if (!currentAlive) {
        const currentDead = this.observerState.observedSteamId
          ? predictions.find((p) => p.steamid === this.observerState.observedSteamId)
          : null;
        if (currentDead && postDeathMs > 0 && roundPhase !== "freezetime") {
          if (this.deathState.steamid !== currentDead.steamid) {
            this.deathState = {
              steamid: currentDead.steamid,
              diedAt: nowMs,
              killerSteamId:
                validRecentKill && String(validRecentKill.victimSteamId) === currentDead.steamid
                  ? String(validRecentKill.attackerSteamId || "")
                  : null,
            };
          }
          const deathElapsed = nowMs - this.deathState.diedAt;
          const separateKill =
            deathElapsed >= 600 &&
            validRecentKill?.attackerSteamId &&
            String(validRecentKill.attackerSteamId) !== this.deathState.killerSteamId &&
            String(validRecentKill.attackerSteamId) !== currentDead.steamid
              ? predictions.find(
                  (p) => p.alive && p.steamid === String(validRecentKill.attackerSteamId)
                )
              : null;

          if (deathElapsed < postDeathMs && !separateKill) {
            nextTarget = currentDead;
            reason = "POST_DEATH_HOLD";
            this.pendingCandidate = { steamid: null, streak: 0 };
          } else {
            this.deathState = { steamid: null, diedAt: 0, killerSteamId: null };
            const deathReplacement = separateKill || pickInitialOrDeathTarget(topCandidate);
            nextTarget = deathReplacement;
            reason = "POST_DEATH_SWITCH";
            if (!separateKill && deathReplacement?.holdingUtility && (deathReplacement.utilityBonus ?? 0) >= 0.08) {
              this.lastUtilitySwitchAt = nowMs;
            }
            this.pendingCandidate = { steamid: null, streak: 0 };
          }
        } else {
          this.deathState = { steamid: null, diedAt: 0, killerSteamId: null };
          const initReplacement = pickInitialOrDeathTarget(topCandidate);
          nextTarget = initReplacement;
          reason = this.observerState.observedSteamId
            ? "TARGET_ELIMINATED"
            : initReplacement !== topCandidate
              ? "UTILITY_SETUP_FOCUS"
              : "INITIAL_LOCK";
          if (initReplacement && initReplacement.holdingUtility && (initReplacement.utilityBonus ?? 0) >= 0.08) {
            this.lastUtilitySwitchAt = nowMs;
          }
          this.pendingCandidate = { steamid: null, streak: 0 };
        }
      } else if (roundPhase === "over") {
        nextTarget = currentAlive;
        reason = "ROUND_OVER_HOLD";
        this.pendingCandidate = { steamid: null, streak: 0 };
      } else if (currentInActiveCombat) {
        // Simultaneous dual-site fight commitment + A <-> B duel lock
        nextTarget = currentAlive;
        reason = topCandidate && isDuelPeer(topCandidate) ? "DUEL_AB_LOCK" : "ACTIVE_FIGHT_COMMIT";
        this.pendingCandidate = { steamid: null, streak: 0 };
      } else if (inPostCombatHold) {
        if (liveOtherCombatTarget) {
          nextTarget = liveOtherCombatTarget;
          reason = "POST_COMBAT_BREAK_LIVE_FIGHT";
          this.combatState.holdUntil = 0;
          this.combatState.realCombatHoldUntil = 0;
          this.utilityThrowGraceUntil = 0;
          this.pendingCandidate = { steamid: null, streak: 0 };
        } else if (asymmetricDuelFlipCand) {
          applyAsymmetricDuelFlip();
        } else if (extremeOtherCandidate) {
          nextTarget = extremeOtherCandidate;
          reason = "POST_COMBAT_BREAK_EXTREME_PROB";
          this.combatState.holdUntil = 0;
          this.combatState.realCombatHoldUntil = 0;
          this.utilityThrowGraceUntil = 0;
          this.pendingCandidate = { steamid: null, streak: 0 };
        } else {
          nextTarget = currentAlive;
          reason = "POST_COMBAT_HOLD";
          this.pendingCandidate = { steamid: null, streak: 0 };
        }
      } else if (liveOtherCombatTarget && (inUtilityLock || elapsedHold >= 600)) {
        nextTarget = liveOtherCombatTarget;
        reason = inUtilityLock ? "UTILITY_BREAK_LIVE_FIGHT" : "LIVE_FIGHT_SWITCH";
        this.utilityThrowGraceUntil = 0;
        this.pendingCandidate = { steamid: null, streak: 0 };
      } else if (asymmetricDuelFlipCand) {
        applyAsymmetricDuelFlip();
      } else if (elapsedHold < hardMinHoldMs) {
        // True unbreakable hard lock while current player is alive
        nextTarget = currentAlive;
        reason = "HARD_HOLD_LOCK";
        this.pendingCandidate = { steamid: null, streak: 0 };
      } else if (isIdleWindow) {
        const pool = alivePreds.filter((p) => p.steamid !== currentAlive.steamid);
        if (pool.length > 0) {
          pool.sort((a, b) => {
            const au = isCalmMatch && isQualifiedUtilityHolder(a) ? 1 : 0;
            const bu = isCalmMatch && isQualifiedUtilityHolder(b) ? 1 : 0;
            if (bu !== au) return bu - au;
            if (au === 1 && b.utilityBonus !== a.utilityBonus) return b.utilityBonus - a.utilityBonus;
            const va = this.lastViewedAt.get(a.steamid) ?? 0;
            const vb = this.lastViewedAt.get(b.steamid) ?? 0;
            if (va !== vb) return va - vb;
            if (b.observeScore !== a.observeScore) return b.observeScore - a.observeScore;
            return a.slot - b.slot;
          });
          nextTarget = pool[0];
          const pickedUtil = isCalmMatch && isQualifiedUtilityHolder(nextTarget);
          reason = pickedUtil ? "UTILITY_IDLE_ROTATION" : "IDLE_ROTATION";
          if (pickedUtil) this.lastUtilitySwitchAt = nowMs;
        } else {
          nextTarget = currentAlive;
          reason = "HOLDING_POV";
        }
        this.pendingCandidate = { steamid: null, streak: 0 };
      } else if (liveOtherCombatTarget) {
        nextTarget = liveOtherCombatTarget;
        reason = "LIVE_FIGHT_SWITCH";
        this.pendingCandidate = { steamid: null, streak: 0 };
      } else {
        const bestSwitchCand =
          predictions.find(
            (p) => p.alive && p.steamid !== currentAlive.steamid && !isBlockedSwitchTarget(p)
          ) || null;

        let handledSwitch = false;
        if (bestSwitchCand) {
          const diff = bestSwitchCand.killProb - currentAlive.killProb;
          const diffObs = bestSwitchCand.observeScore - currentAlive.observeScore;
          const urgentDuel = bestSwitchCand.killProb >= this.strategy.duelLockThreshold && diff > 0.1;
          const spikeSwitch = diff >= this.strategy.overrideDelta;
          const utilityShieldActive =
            isCalmMatch &&
            (nowMs < this.utilityThrowGraceUntil ||
              (currentAlive.holdingUtility && (bestSwitchCand.holdingUtility || diffObs <= 0.06)));
          const normalSwitch =
            elapsedHold >= this.strategy.minHoldMs && diff > 0.06 && !utilityShieldActive;

          if (normalSwitch || spikeSwitch || urgentDuel) {
            handledSwitch = true;
            if (this.pendingCandidate.steamid === bestSwitchCand.steamid) {
              this.pendingCandidate.streak++;
            } else {
              this.pendingCandidate = { steamid: bestSwitchCand.steamid, streak: 1 };
            }

            if (this.pendingCandidate.streak >= confirmReq) {
              nextTarget = bestSwitchCand;
              reason = urgentDuel
                ? "DUEL_OVERRIDE"
                : spikeSwitch
                  ? "HIGH_PROB_SPIKE"
                  : "AI_PREDICTED_KILL";
              this.pendingCandidate = { steamid: null, streak: 0 };
            } else {
              reason = "CONFIRMING_SWITCH";
            }
          }
        }

        if (!handledSwitch) {
          // Calm-Window Utility Observer Head proactive focus (never steals combat, anti-flicker gated)
          const canUtilityFocus =
            isCalmMatch &&
            this.strategy.utilityPriorityEnabled !== false &&
            !currentAlive.holdingUtility &&
            nowMs >= this.utilityThrowGraceUntil &&
            currentAlive.killProb < 0.2 &&
            currentAlive.rawProb < 0.24 &&
            elapsedHold >= Math.max(hardMinHoldMs, utilityMinHoldMs) &&
            (this.lastUtilitySwitchAt === 0 || nowMs - this.lastUtilitySwitchAt >= utilitySwitchCdMs);

          const uCand = canUtilityFocus
            ? alivePreds
                .filter(
                  (p) =>
                    p.steamid !== currentAlive.steamid &&
                    !isBlockedSwitchTarget(p) &&
                    isQualifiedUtilityHolder(p) &&
                    p.observeScore - currentAlive.observeScore >= 0.08
                )
                .sort((a, b) => b.observeScore - a.observeScore)[0] || null
            : null;

          if (uCand) {
            if (this.pendingCandidate.steamid === uCand.steamid) {
              this.pendingCandidate.streak++;
            } else {
              this.pendingCandidate = { steamid: uCand.steamid, streak: 1 };
            }

            if (this.pendingCandidate.streak >= confirmReq) {
              nextTarget = uCand;
              reason = "UTILITY_SETUP_FOCUS";
              this.lastUtilitySwitchAt = nowMs;
              this.pendingCandidate = { steamid: null, streak: 0 };
            } else {
              reason = "CONFIRMING_UTILITY_SWITCH";
            }
          } else {
            this.pendingCandidate = { steamid: null, streak: 0 };
            reason =
              topCandidate.steamid !== currentAlive.steamid && isBlockedSwitchTarget(topCandidate)
                ? "DUEL_AB_LOCK"
                : currentAlive.killProb >= 0.45
                  ? "ACTIVE_DUEL_LOCK"
                  : isCalmMatch && (currentAlive.holdingUtility || nowMs < this.utilityThrowGraceUntil)
                    ? "UTILITY_HOLD_LOCK"
                    : "HOLDING_POV";
          }
        }
      }

      if (nextTarget && nextTarget.steamid !== this.observerState.observedSteamId) {
        const prevSid = this.observerState.observedSteamId;
        if (prevSid) {
          this.lastViewedAt.set(prevSid, nowMs);
          const leavingCalmForUtility =
            reason === "UTILITY_SETUP_FOCUS" || reason === "UTILITY_IDLE_ROTATION";
          if (currentAlive && !leavingCalmForUtility) {
            this.lastLeftTarget = { steamid: prevSid, leftAt: nowMs };
          }
        }
        this.lastViewedAt.set(nextTarget.steamid, nowMs);
        this.activeDuelPeers.clear();
        if (reason === "DUEL_ASYMMETRIC_FLIP" && prevSid) {
          this.asymmetricDuelFlippedPairs.set(
            this.duelPairKey(prevSid, nextTarget.steamid),
            nowMs + Math.max(duelLockMs, 10000)
          );
          this.activeDuelPeers.set(prevSid, nowMs + duelLockMs);
        }
        this.deathState = { steamid: null, diedAt: 0, killerSteamId: null };
        this.combatState = {
          observedSteamId: nextTarget.steamid,
          engagedAt: 0,
          lastCombatAt: 0,
          peakProb: 0,
          holdUntil: 0,
          realCombatHoldUntil: 0,
        };
        this.observerState.observedSteamId = nextTarget.steamid;
        this.observerState.observedSlot = nextTarget.slot;
        this.observerState.observedName = nextTarget.name;
        this.observerState.lastSwitchAt = nowMs;
        this.observerState.switchReason = reason;
        this.utilityThrowGraceUntil = 0;
        this.observerState.lockContext =
          reason === "UTILITY_SETUP_FOCUS" || reason === "UTILITY_IDLE_ROTATION"
            ? "utility"
            : reason.includes("FIGHT") ||
                reason.includes("KILL") ||
                reason.includes("DUEL") ||
                reason.includes("SPIKE") ||
                reason.includes("POST_DEATH")
              ? "combat"
              : "normal";
        this.observerState.switchHistory.unshift({
          at: new Date(nowMs).toLocaleTimeString("zh-CN", { hour12: false }),
          player: nextTarget.name,
          team: nextTarget.team,
          prob: nextTarget.killProb,
          opponent: nextTarget.duelOpponent,
          reason,
        });
        this.observerState.switchHistory = this.observerState.switchHistory.slice(0, 20);
      } else {
        this.observerState.switchReason = reason;
      }
    } else if (!this.strategy.autoSwitchEnabled) {
      this.pendingCandidate = { steamid: null, streak: 0 };
      this.observerState.switchReason = "AUTO_SWITCH_DISABLED";
      nextTarget = null;
    } else if (players.length === 0) {
      this.pendingCandidate = { steamid: null, streak: 0 };
      this.observerState.observedSteamId = null;
      this.observerState.observedName = "";
      this.observerState.switchReason = "STANDBY";
      nextTarget = null;
    }

    const postCombatRemainingMs =
      nextTarget && this.combatState.observedSteamId === nextTarget.steamid
        ? Math.max(0, Math.round(this.combatState.holdUntil - nowMs))
        : 0;
    const postDeathRemainingMs =
      this.deathState.steamid && this.observerState.switchReason === "POST_DEATH_HOLD"
        ? Math.max(
            0,
            Math.round(Math.max(0, Number(this.strategy.postDeathHoldMs ?? 1800)) - (nowMs - this.deathState.diedAt))
          )
        : 0;

    return {
      autoSwitchEnabled: Boolean(this.strategy.autoSwitchEnabled),
      maxKillProb: Number(maxKillProb.toFixed(4)),
      maxRawProb: Number(maxRawProb.toFixed(4)),
      predictions,
      observed: nextTarget
        ? {
            slot: nextTarget.slot,
            steamid: nextTarget.steamid,
            name: nextTarget.name,
            team: nextTarget.team,
            alive: Boolean(nextTarget.alive),
            weapon: nextTarget.weapon,
            killProb: nextTarget.killProb,
            holdingUtility: Boolean(nextTarget.holdingUtility),
            utilityLabel: nextTarget.utilityLabel || "",
            utilityBonus: Number(nextTarget.utilityBonus || 0),
            observeScore: Number(nextTarget.observeScore ?? nextTarget.killProb),
            duelOpponent: nextTarget.duelOpponent,
            nearestDist: nextTarget.nearestDist,
            reason: this.observerState.switchReason,
            holdMs: nowMs - this.observerState.lastSwitchAt,
            postCombatRemainingMs,
            postDeathRemainingMs,
            duelLockCount: this.activeDuelPeers.size,
          }
        : null,
      history: this.observerState.switchHistory,
    };
  }
}
