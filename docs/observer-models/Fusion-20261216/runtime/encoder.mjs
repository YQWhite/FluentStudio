// Frozen encoder from YQWhite/FluentStudio at 331935ab45f57b4a7918df215b202f2c19d64763 (server/observer/models/demo-training-worker.mjs).
import {MAX_PLAYERS, NUM_FEATURES} from "./features.mjs";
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


export {encode,linearVec,gelu,sigmoid};
