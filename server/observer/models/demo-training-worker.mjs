import fs from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { FEATURE_NAMES, MAX_PLAYERS, NUM_FEATURES } from "./features.mjs";
import { loadDemoParser, observerAssetsDir } from "./demo-parser.mjs";
import { extractDatasetFromDemos } from "./extract_demo_dataset.mjs";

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

// Match the runtime Transformer up to the two trainable output layers.
function encode(model, features, aliveMask, teamIds) {
  const { d_model: D, nhead: H } = model.arch;
  const hd = D / H;
  const W = model.weights;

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
  return hidden;
}

// 多份录像时将整份录像留作验证，避免相邻帧混入训练和验证。只有一份时按样本顺序留出末段。
function validationRows(dataset) {
  if (dataset.count < 20) {
    throw new Error(`有效训练样本不足 (${dataset.count})，请选择包含完整击杀回合的 CS2 Demo。`);
  }
  const byDemo = new Map();
  for (let i = 0; i < dataset.count; i++) {
    const key = dataset.meta[i]?.demo ?? "";
    if (!byDemo.has(key)) byDemo.set(key, []);
    byDemo.get(key).push(i);
  }
  const groups = [...byDemo.values()];
  if (groups.length > 1) {
    const target = Math.max(1, Math.floor(dataset.count * 0.2));
    const chosen = groups.reduce((a, b) => Math.abs(a.length - target) <= Math.abs(b.length - target) ? a : b);
    return new Set(chosen);
  }
  const split = Math.floor(dataset.count * 0.8);
  return new Set(groups[0].slice(split));
}

function encodeDataset(model, dataset, progress) {
  const validation = validationRows(dataset);
  const train = [];
  const test = [];
  const dimensions = model.arch.d_model;
  for (let i = 0; i < dataset.count; i++) {
    if (i % 100 === 0) progress({ event: "encode_progress", processed: i, total: dataset.count });
    const { X, alive, team, y } = dataset;
    const encoded = encode(model, X[i], alive[i], team[i]);
    const players = [];
    for (let p = 0; p < MAX_PLAYERS; p++) {
      if (alive[i][p]) players.push({ x: encoded.subarray(p * dimensions, (p + 1) * dimensions), y: y[i][p] });
    }
    if (players.length >= 2) (validation.has(i) ? test : train).push(players);
  }
  return { train, test };
}

function rocAuc(scores) {
  // ROC AUC with average ranks for equal scores.
  const sorted = scores.toSorted((a, b) => a.p - b.p);
  let positive = 0;
  let positiveRanks = 0;
  for (let i = 0; i < sorted.length;) {
    let end = i + 1;
    while (end < sorted.length && sorted[end].p === sorted[i].p) end++;
    const rank = (i + 1 + end) / 2;
    for (; i < end; i++) {
      positive += sorted[i].y;
      positiveRanks += rank * sorted[i].y;
    }
  }
  const negative = sorted.length - positive;
  return positive && negative ? (positiveRanks - positive * (positive + 1) / 2) / (positive * negative) : 0.5;
}

const round = (value) => Number(value.toFixed(4));
const sigmoidLoss = (z, y, weight) =>
  (Math.max(z, 0) - y * z + Math.log1p(Math.exp(-Math.abs(z)))) * weight;

// AUC 统计所有选手预测，Top 1 和 Top 2 只在预测窗口内确有击杀的样本帧上统计。
function evaluate(rows, first, last, positiveWeight) {
  const scores = [];
  let top1 = 0, top2 = 0, killRows = 0, loss = 0;
  for (const row of rows) {
    const ranked = row.map(({ x, y }) => {
      const hidden = linearVec(x, 0, x.length, first).map(gelu);
      const logit = linearVec(hidden, 0, hidden.length, last)[0];
      loss += sigmoidLoss(logit, y, y ? positiveWeight : 1);
      return { p: sigmoid(logit), y };
    }).sort((a, b) => b.p - a.p);
    scores.push(...ranked);
    if (ranked.some(({ y }) => y)) {
      killRows++;
      top1 += ranked[0].y;
      top2 += Number(ranked[0].y || ranked[1].y);
    }
  }
  return {
    val_loss: round(loss / Math.max(1, scores.length)),
    val_auc: round(rocAuc(scores)),
    top1_acc: round(top1 / Math.max(1, killRows)),
    top2_acc: round(top2 / Math.max(1, killRows)),
  };
}

function optimizerGroup(values) {
  return { values, grad: new Float64Array(values.length), m: new Float64Array(values.length), v: new Float64Array(values.length) };
}

function update(groups, samples, step, rate) {
  const correction1 = 1 - 0.9 ** step, correction2 = 1 - 0.999 ** step;
  for (const { values, grad, m, v } of groups) {
    for (let i = 0; i < values.length; i++) {
      const g = Math.max(-1, Math.min(1, grad[i] / samples));
      m[i] = 0.9 * m[i] + 0.1 * g;
      v[i] = 0.999 * v[i] + 0.001 * g * g;
      values[i] -= rate * m[i] / correction1 / (Math.sqrt(v[i] / correction2) + 1e-8);
      grad[i] = 0;
    }
  }
}

function geluDerivative(x) {
  return 0.5 * (1 + erf(x * Math.SQRT1_2)) + x * Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
}

// 冻结 Transformer 编码层，仅微调两层输出头。保存验证 AUC 最优的一轮，同分时按损失选择。
function fineTune(model, dataset, options, progress) {
  const started = performance.now();
  const { train, test } = encodeDataset(model, dataset, progress);
  const examples = train.flat();
  const positives = examples.reduce((sum, x) => sum + x.y, 0);
  if (!test.length || !positives || positives === examples.length) {
    throw new Error("录像需包含不同回合的有效击杀与非击杀样本。");
  }
  const positiveWeight = Math.min(8, Math.max(1.5, 0.45 * (examples.length - positives) / positives));
  progress({
    event: "train_init", samples: dataset.count, train_samples: train.length, val_samples: test.length,
    positive_labels: positives, pos_weight: round(positiveWeight), device: "cpu", demos: dataset.demos,
  });
  const first = model.weights.head_fc1, last = model.weights.head_fc2;
  const firstRows = first.w.map(optimizerGroup);
  const firstBias = optimizerGroup(first.b);
  const lastRow = optimizerGroup(last.w[0]);
  const lastBias = optimizerGroup(last.b);
  const parameters = [...firstRows, firstBias, lastRow, lastBias];
  const history = [];
  let step = 0;
  const baseline = evaluate(test, first, last, positiveWeight);
  let best;
  let bestHead;
  let seed = 42;
  for (let epoch = 1; epoch <= options.epochs; epoch++) {
    for (let i = examples.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = seed % (i + 1);
      [examples[i], examples[j]] = [examples[j], examples[i]];
    }
    let loss = 0;
    for (let i = 0; i < examples.length;) {
      const end = Math.min(examples.length, i + 128);
      const batchSize = end - i;
      for (; i < end; i++) {
        const { x, y } = examples[i];
        const raw = linearVec(x, 0, x.length, first);
        const hidden = raw.map(gelu);
        const logit = linearVec(hidden, 0, hidden.length, last)[0];
        const weight = y ? positiveWeight : 1;
        const dLogit = (sigmoid(logit) - y) * weight;
        loss += sigmoidLoss(logit, y, weight);
        lastBias.grad[0] += dLogit;
        for (let j = 0; j < hidden.length; j++) {
          lastRow.grad[j] += dLogit * hidden[j];
          const gradient = dLogit * last.w[0][j] * geluDerivative(raw[j]);
          firstBias.grad[j] += gradient;
          for (let k = 0; k < x.length; k++) firstRows[j].grad[k] += gradient * x[k];
        }
      }
      const rate = options.lr * (1 + Math.cos(Math.PI * (epoch - 1) / options.epochs)) / 2;
      update(parameters, batchSize, ++step, rate);
    }
    const row = { epoch, train_loss: round(loss / examples.length), ...evaluate(test, first, last, positiveWeight) };
    history.push(row);
    if (!best || row.val_auc > best.val_auc || (row.val_auc === best.val_auc && row.val_loss <= best.val_loss)) {
      bestHead = structuredClone({ first, last });
      best = row;
    }
    progress({ event: "epoch", total_epochs: options.epochs, ...row });
  }
  model.weights.head_fc1 = bestHead.first;
  model.weights.head_fc2 = bestHead.last;
  model.metadata = {
    name: options.modelName,
    trained_at: new Date().toISOString(),
    duration_sec: round((performance.now() - started) / 1000),
    samples: dataset.count,
    demos: dataset.demos,
    best_auc: best.val_auc,
    best_top1_acc: best.top1_acc,
    best_top2_acc: best.top2_acc,
    epochs: options.epochs,
    history,
    training_backend: "node-transformer-head",
    baseline_auc: baseline.val_auc,
    improved_over_builtin: best.val_auc > baseline.val_auc ||
      (best.val_auc === baseline.val_auc && best.val_loss <= baseline.val_loss),
  };
  return model.metadata;
}

// 先确认内置模型的特征顺序与数据维度，再训练。检查点写入完成后才通知主线程加载。
function run(options, progress) {
  const assets = observerAssetsDir(options.resourcesDir);
  const dataset = options.useBuiltInDataset
    ? JSON.parse(fs.readFileSync(path.join(assets, "data", "datasets", "default_pro_dataset.json"), "utf8"))
    : extractDatasetFromDemos(options.demoPaths, {
      parser: loadDemoParser(options),
      lookaheadTicks: options.lookaheadTicks,
      onProgress: (payload) => progress({ event: "extract_progress", ...payload }),
    });
  progress({ event: "extract_done", samples: dataset.count, demos: dataset.demos });
  const model = JSON.parse(fs.readFileSync(path.join(assets, "models", "checkpoints", "fluent_kill_transformer.json"), "utf8"));
  if (
    model.format !== "fluent-kill-transformer-v1" ||
    model.feature_names?.join(",") !== FEATURE_NAMES.join(",") ||
    dataset.numFeatures !== NUM_FEATURES || dataset.maxPlayers !== MAX_PLAYERS
  ) throw new Error("训练数据与内置模型格式不匹配。");
  const metadata = fineTune(model, dataset, options, progress);
  fs.mkdirSync(path.dirname(options.outJson), { recursive: true });
  const temp = options.outJson + ".tmp";
  try {
    fs.writeFileSync(temp, JSON.stringify(model), { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, options.outJson);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  progress({ event: "train_done", out_json: options.outJson, metadata });
}

if (parentPort) {
  const progress = (payload) => parentPort.postMessage(payload);
  try {
    run(workerData, progress);
  } catch (error) {
    progress({ event: "train_error", message: error.message || "Demo 解析或训练失败。" });
  }
}
