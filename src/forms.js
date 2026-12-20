/**
 * Painterly Main-Form Segmentation & Reference Value Extraction.
 *
 * Pipeline:
 *  1. Edge-preserving bilateral filter in OKLab (flattens lichen, twigs & noise)
 *  2. SLIC superpixels in OKLab + spatial + optional semantic class space
 *  3. Semantic boundary splitting (ensures dark walls & dark grass never share a superpixel)
 *  4. Cached hierarchical RAG merge tree (Ward area weighting + OKLab hue/value
 *     + strong semantic class barriers when semanticMap is available)
 *  5. Instant replay at any target form count (6–20) + user custom Merges & 1-stroke Splits
 */

import { rgbToOklab, oklabToOklch, oklabToRgb, rgbToHex, clamp } from './color.js';
import { SEM, SEM_NAMES } from './semantics.js';

export function computePhotoStats(imageData) {
  const { data, width, height } = imageData;
  const total = width * height;
  const step = Math.max(1, Math.floor(Math.sqrt(total / 16000)));
  const Ls = [];
  let dark = 0;
  let mid = 0;
  let light = 0;
  let grey = 0;
  let medC = 0;
  let highC = 0;

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      const lab = rgbToOklab(data[i], data[i + 1], data[i + 2]);
      const lch = oklabToOklch(lab);
      Ls.push(lab.L);
      if (lab.L < 0.36) dark++;
      else if (lab.L < 0.78) mid++;
      else light++;
      if (lch.C < 0.036) grey++;
      else if (lch.C < 0.11) medC++;
      else highC++;
    }
  }

  Ls.sort((a, b) => a - b);
  const n = Ls.length || 1;
  return {
    darkPct: Math.round((dark / n) * 100),
    midPct: Math.round((mid / n) * 100),
    lightPct: Math.round((light / n) * 100),
    greyPct: Math.round((grey / n) * 100),
    medChromaPct: Math.round((medC / n) * 100),
    sparkPct: Math.round((highC / n) * 100),
    shadowFloorL: Ls[Math.floor(n * 0.05)] ?? 0.1,
    medianL: Ls[Math.floor(n * 0.5)] ?? 0.5,
  };
}

function bilateralSmoothLab(L, a, b, w, h, radius = 3, sigmaColor = 0.085, sigmaSpace = 2.6) {
  const n = w * h;
  const outL = new Float32Array(n);
  const outA = new Float32Array(n);
  const outB = new Float32Array(n);

  const inv2SC = -0.5 / (sigmaColor * sigmaColor);
  const inv2SS = -0.5 / (sigmaSpace * sigmaSpace);

  const spaceWeights = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      spaceWeights.push({ dx, dy, w: Math.exp((dx * dx + dy * dy) * inv2SS) });
    }
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const cL = L[idx];
      const cA = a[idx];
      const cB = b[idx];
      let sumW = 0;
      let sL = 0;
      let sA = 0;
      let sB = 0;

      for (let k = 0; k < spaceWeights.length; k++) {
        const sw = spaceWeights[k];
        const nx = x + sw.dx;
        const ny = y + sw.dy;
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const nIdx = ny * w + nx;
        const dL = L[nIdx] - cL;
        const dA = a[nIdx] - cA;
        const dB = b[nIdx] - cB;
        const dist2 = dL * dL + 3.2 * (dA * dA + dB * dB);
        const wt = sw.w * Math.exp(dist2 * inv2SC);
        sumW += wt;
        sL += L[nIdx] * wt;
        sA += a[nIdx] * wt;
        sB += b[nIdx] * wt;
      }
      outL[idx] = sL / sumW;
      outA[idx] = sA / sumW;
      outB[idx] = sB / sumW;
    }
  }
  return { L: outL, a: outA, b: outB };
}

function runSlic(L, a, b, semMap, w, h, targetK = 175, compactness = 0.16) {
  const n = w * h;
  const S = Math.max(8, Math.round(Math.sqrt(n / targetK)));
  const centers = [];

  for (let y = Math.floor(S / 2); y < h; y += S) {
    for (let x = Math.floor(S / 2); x < w; x += S) {
      let bestX = x;
      let bestY = y;
      let minGrad = Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const cx = clamp(x + dx, 1, w - 2);
          const cy = clamp(y + dy, 1, h - 2);
          const gx = L[cy * w + cx + 1] - L[cy * w + cx - 1];
          const gy = L[(cy + 1) * w + cx] - L[(cy - 1) * w + cx];
          const g = gx * gx + gy * gy;
          if (g < minGrad) {
            minGrad = g;
            bestX = cx;
            bestY = cy;
          }
        }
      }
      const idx = bestY * w + bestX;
      centers.push({
        L: L[idx],
        a: a[idx],
        b: b[idx],
        x: bestX,
        y: bestY,
        sem: semMap ? semMap[idx] : 0,
      });
    }
  }

  const K = centers.length;
  const labels = new Int32Array(n).fill(-1);
  const dists = new Float32Array(n);
  const spatialScale = (compactness * compactness) / (S * S);

  for (let iter = 0; iter < 6; iter++) {
    dists.fill(Infinity);
    for (let k = 0; k < K; k++) {
      const c = centers[k];
      const x0 = Math.max(0, Math.floor(c.x - S));
      const x1 = Math.min(w - 1, Math.ceil(c.x + S));
      const y0 = Math.max(0, Math.floor(c.y - S));
      const y1 = Math.min(h - 1, Math.ceil(c.y + S));

      for (let y = y0; y <= y1; y++) {
        const dy = y - c.y;
        const rowOff = y * w;
        for (let x = x0; x <= x1; x++) {
          const idx = rowOff + x;
          const dL = L[idx] - c.L;
          const dA = a[idx] - c.a;
          const dB = b[idx] - c.b;
          const dx = x - c.x;
          let d = dL * dL + 3.5 * (dA * dA + dB * dB) + (dx * dx + dy * dy) * spatialScale;
          // Encourage superpixels to snap along semantic wall/grass/sky boundaries too
          if (semMap && c.sem !== 0 && semMap[idx] !== 0 && semMap[idx] !== c.sem) {
            d += 0.045;
          }
          if (d < dists[idx]) {
            dists[idx] = d;
            labels[idx] = k;
          }
        }
      }
    }

    const sumL = new Float64Array(K);
    const sumA = new Float64Array(K);
    const sumB = new Float64Array(K);
    const sumX = new Float64Array(K);
    const sumY = new Float64Array(K);
    const counts = new Int32Array(K);
    const semVotes = semMap ? new Int32Array(K * 9) : null;

    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const idx = rowOff + x;
        const k = labels[idx];
        if (k < 0) continue;
        sumL[k] += L[idx];
        sumA[k] += a[idx];
        sumB[k] += b[idx];
        sumX[k] += x;
        sumY[k] += y;
        counts[k]++;
        if (semVotes) semVotes[k * 9 + semMap[idx]]++;
      }
    }
    for (let k = 0; k < K; k++) {
      if (counts[k] > 0) {
        centers[k].L = sumL[k] / counts[k];
        centers[k].a = sumA[k] / counts[k];
        centers[k].b = sumB[k] / counts[k];
        centers[k].x = sumX[k] / counts[k];
        centers[k].y = sumY[k] / counts[k];
        if (semVotes) {
          let bestS = 0;
          let bestV = 0;
          for (let s = 1; s < 9; s++) {
            const v = semVotes[k * 9 + s];
            if (v > bestV) {
              bestV = v;
              bestS = s;
            }
          }
          centers[k].sem = bestS;
        }
      }
    }
  }

  // If semanticMap is present, encode (superpixel, semClass) before connectivity
  // so no single superpixel ever straddles a wall/grass boundary.
  if (semMap) {
    for (let i = 0; i < n; i++) {
      labels[i] = labels[i] * 10 + semMap[i];
    }
  }

  return enforceConnectivity(labels, w, h, Math.max(18, Math.floor(S * S * 0.2)));
}

function enforceConnectivity(labels, w, h, minSize) {
  const n = w * h;
  const newLabels = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  let nextLabel = 0;

  for (let i = 0; i < n; i++) {
    if (newLabels[i] !== -1) continue;
    const orig = labels[i];
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    newLabels[i] = nextLabel;

    let adjLabel = -1;
    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % w;
      const cy = (cur - cx) / w;

      if (cx > 0) {
        const ni = cur - 1;
        if (newLabels[ni] === -1 && labels[ni] === orig) {
          newLabels[ni] = nextLabel;
          queue[tail++] = ni;
        } else if (newLabels[ni] !== -1 && newLabels[ni] !== nextLabel) {
          adjLabel = newLabels[ni];
        }
      }
      if (cx < w - 1) {
        const ni = cur + 1;
        if (newLabels[ni] === -1 && labels[ni] === orig) {
          newLabels[ni] = nextLabel;
          queue[tail++] = ni;
        } else if (newLabels[ni] !== -1 && newLabels[ni] !== nextLabel) {
          adjLabel = newLabels[ni];
        }
      }
      if (cy > 0) {
        const ni = cur - w;
        if (newLabels[ni] === -1 && labels[ni] === orig) {
          newLabels[ni] = nextLabel;
          queue[tail++] = ni;
        } else if (newLabels[ni] !== -1 && newLabels[ni] !== nextLabel) {
          adjLabel = newLabels[ni];
        }
      }
      if (cy < h - 1) {
        const ni = cur + w;
        if (newLabels[ni] === -1 && labels[ni] === orig) {
          newLabels[ni] = nextLabel;
          queue[tail++] = ni;
        } else if (newLabels[ni] !== -1 && newLabels[ni] !== nextLabel) {
          adjLabel = newLabels[ni];
        }
      }
    }

    if (tail < minSize && adjLabel !== -1) {
      for (let j = 0; j < tail; j++) newLabels[queue[j]] = adjLabel;
    } else {
      nextLabel++;
    }
  }

  return { labels: newLabels, count: nextLabel };
}

/**
 * Builds the cached hierarchical RAG merge tree.
 * When `semanticMap` is provided (from SegFormer ADE20K), acts as a semantic barrier
 * keeping walls, grass, trees, paths, and sky distinct even in crushed shadows.
 */
export function buildFormHierarchy(imageData, semanticMap = null) {
  const { data, width: w, height: h } = imageData;
  const n = w * h;

  const rawL = new Float32Array(n);
  const rawA = new Float32Array(n);
  const rawB = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const lab = rgbToOklab(data[p], data[p + 1], data[p + 2]);
    rawL[i] = lab.L;
    rawA[i] = lab.a;
    rawB[i] = lab.b;
  }

  const pass1 = bilateralSmoothLab(rawL, rawA, rawB, w, h, 3, 0.09, 2.6);
  const smoothed = bilateralSmoothLab(pass1.L, pass1.a, pass1.b, w, h, 3, 0.085, 2.6);

  const slic = runSlic(smoothed.L, smoothed.a, smoothed.b, semanticMap, w, h, 175, 0.16);
  const baseLabels = slic.labels;
  const R = slic.count;

  const regions = [];
  for (let i = 0; i < R; i++) {
    regions.push({
      id: i,
      alive: true,
      count: 0,
      sumL: 0,
      sumA: 0,
      sumB: 0,
      sumX: 0,
      sumY: 0,
      semVotes: new Int32Array(9),
      semClass: SEM.OTHER,
      neighbors: new Set(),
    });
  }

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const idx = rowOff + x;
      const r = baseLabels[idx];
      const reg = regions[r];
      reg.count++;
      reg.sumL += smoothed.L[idx];
      reg.sumA += smoothed.a[idx];
      reg.sumB += smoothed.b[idx];
      reg.sumX += x;
      reg.sumY += y;
      if (semanticMap) reg.semVotes[semanticMap[idx]]++;

      if (x + 1 < w) {
        const r2 = baseLabels[idx + 1];
        if (r2 !== r) {
          reg.neighbors.add(r2);
          regions[r2].neighbors.add(r);
        }
      }
      if (y + 1 < h) {
        const r2 = baseLabels[idx + w];
        if (r2 !== r) {
          reg.neighbors.add(r2);
          regions[r2].neighbors.add(r);
        }
      }
    }
  }

  const refreshSemClass = (reg) => {
    if (!semanticMap) {
      reg.semClass = SEM.OTHER;
      return;
    }
    let bestS = SEM.OTHER;
    let bestV = 0;
    for (let s = 1; s < 9; s++) {
      if (reg.semVotes[s] > bestV) {
        bestV = reg.semVotes[s];
        bestS = s;
      }
    }
    reg.semClass = bestV > reg.count * 0.25 ? bestS : SEM.OTHER;
  };
  for (const reg of regions) refreshSemClass(reg);

  const mergeCost = (u, v) => {
    const Lu = u.sumL / u.count;
    const Au = u.sumA / u.count;
    const Bu = u.sumB / u.count;
    const Lv = v.sumL / v.count;
    const Av = v.sumA / v.count;
    const Bv = v.sumB / v.count;

    const dL = Lu - Lv;
    const dA = Au - Av;
    const dB = Bu - Bv;
    const colorDist2 = 1.0 * dL * dL + 6.0 * (dA * dA + dB * dB);

    const dx = u.sumX / u.count / w - v.sumX / v.count / w;
    const dy = u.sumY / u.count / h - v.sumY / v.count / h;
    const spatialFactor = 1 + 1.4 * (dx * dx + dy * dy);
    const wardArea = (u.count * v.count) / (u.count + v.count);

    let semFactor = 1.0;
    if (semanticMap && u.semClass !== SEM.OTHER && v.semClass !== SEM.OTHER) {
      if (u.semClass !== v.semClass) {
        // Strong barrier keeping distinct real-world painterly subjects apart
        // (walls vs grass, walls vs foliage, sky vs architecture, etc.)
        const pair = [u.semClass, v.semClass].sort().join('-');
        const isCritical =
          pair === `${SEM.ARCH}-${SEM.GRASS}` ||
          pair === `${SEM.ARCH}-${SEM.FOLIAGE}` ||
          pair === `${SEM.SKY}-${SEM.ARCH}` ||
          pair === `${SEM.SKY}-${SEM.FOLIAGE}` ||
          pair === `${SEM.GRASS}-${SEM.FOLIAGE}` ||
          pair === `${SEM.ARCH}-${SEM.GROUND}`;
        semFactor = isCritical ? 34.0 : 18.0;
      } else if (u.semClass === SEM.SKY) {
        // Encourage sky patches broken by bare twigs to unify cleanly
        semFactor = 0.22;
      }
    }

    return wardArea * (colorDist2 + 0.0004) * spatialFactor * semFactor;
  };

  const merges = [];
  let aliveCount = R;

  while (aliveCount > 2) {
    let bestU = -1;
    let bestV = -1;
    let bestCost = Infinity;

    for (let i = 0; i < R; i++) {
      const u = regions[i];
      if (!u.alive || u.count === 0) continue;
      for (const j of u.neighbors) {
        if (j <= i) continue;
        const v = regions[j];
        if (!v.alive || v.count === 0) continue;
        const c = mergeCost(u, v);
        if (c < bestCost) {
          bestCost = c;
          bestU = i;
          bestV = j;
        }
      }
    }

    if (bestU === -1) break;

    let keep = bestU;
    let absorb = bestV;
    if (regions[absorb].count > regions[keep].count) {
      keep = bestV;
      absorb = bestU;
    }

    const rk = regions[keep];
    const ra = regions[absorb];
    rk.count += ra.count;
    rk.sumL += ra.sumL;
    rk.sumA += ra.sumA;
    rk.sumB += ra.sumB;
    rk.sumX += ra.sumX;
    rk.sumY += ra.sumY;
    for (let s = 0; s < 9; s++) rk.semVotes[s] += ra.semVotes[s];
    refreshSemClass(rk);
    ra.alive = false;

    for (const nb of ra.neighbors) {
      if (nb === keep) continue;
      regions[nb].neighbors.delete(absorb);
      if (regions[nb].alive) {
        regions[nb].neighbors.add(keep);
        rk.neighbors.add(nb);
      }
    }
    rk.neighbors.delete(absorb);
    ra.neighbors.clear();

    merges.push({ keep, absorb, cost: bestCost });
    aliveCount--;
  }

  return {
    width: w,
    height: h,
    baseLabels,
    baseCount: R,
    rawL,
    rawA,
    rawB,
    semanticMap,
    merges,
    photoStats: computePhotoStats(imageData),
  };
}

/**
 * Rasterizes user 1-stroke cut lines into a thin barrier mask and splits any
 * forms separated by those cuts into distinct connected components.
 */
function applyCustomSplits(labelMap, rootIdsByIdx, w, h, customSplits) {
  if (!customSplits || customSplits.length === 0) {
    return { labelMap, keysByIdx: rootIdsByIdx.map((r) => String(r)) };
  }

  const n = w * h;
  const cutMask = new Uint8Array(n);

  const stampPoint = (px, py) => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = px + dx;
        const ny = py + dy;
        if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
          cutMask[ny * w + nx] = 1;
        }
      }
    }
  };

  for (const stroke of customSplits) {
    if (!stroke || stroke.length < 2) continue;
    for (let s = 0; s < stroke.length - 1; s++) {
      const a = stroke[s];
      const b = stroke[s + 1];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 1.5));
      for (let t = 0; t <= steps; t++) {
        const x = Math.round(a.x + ((b.x - a.x) * t) / steps);
        const y = Math.round(a.y + ((b.y - a.y) * t) / steps);
        stampPoint(x, y);
      }
    }
  }

  // BFS connected components inside each existing label, blocked by cutMask
  const newLabel = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  const keysByIdx = [];
  const subCountPerOrig = new Map();

  for (let i = 0; i < n; i++) {
    if (cutMask[i] || newLabel[i] !== -1) continue;
    const orig = labelMap[i];
    const nextIdx = keysByIdx.length;

    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    newLabel[i] = nextIdx;

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % w;
      const cy = (cur - cx) / w;

      if (cx > 0) {
        const ni = cur - 1;
        if (!cutMask[ni] && newLabel[ni] === -1 && labelMap[ni] === orig) {
          newLabel[ni] = nextIdx;
          queue[tail++] = ni;
        }
      }
      if (cx < w - 1) {
        const ni = cur + 1;
        if (!cutMask[ni] && newLabel[ni] === -1 && labelMap[ni] === orig) {
          newLabel[ni] = nextIdx;
          queue[tail++] = ni;
        }
      }
      if (cy > 0) {
        const ni = cur - w;
        if (!cutMask[ni] && newLabel[ni] === -1 && labelMap[ni] === orig) {
          newLabel[ni] = nextIdx;
          queue[tail++] = ni;
        }
      }
      if (cy < h - 1) {
        const ni = cur + w;
        if (!cutMask[ni] && newLabel[ni] === -1 && labelMap[ni] === orig) {
          newLabel[ni] = nextIdx;
          queue[tail++] = ni;
        }
      }
    }

    const sc = subCountPerOrig.get(orig) || 0;
    subCountPerOrig.set(orig, sc + 1);
    const baseRoot = rootIdsByIdx[orig];
    keysByIdx.push(sc === 0 ? String(baseRoot) : `${baseRoot}_s${sc}`);
  }

  // Fill cutMask barrier pixels from their immediate non-cut neighbor so there are no gaps
  for (let pass = 0; pass < 4; pass++) {
    let remaining = 0;
    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const idx = rowOff + x;
        if (newLabel[idx] !== -1) continue;
        const orig = labelMap[idx];
        let picked = -1;
        const nbs = [];
        if (x > 0) nbs.push(idx - 1);
        if (x < w - 1) nbs.push(idx + 1);
        if (y > 0) nbs.push(idx - w);
        if (y < h - 1) nbs.push(idx + w);
        for (const ni of nbs) {
          if (newLabel[ni] !== -1 && labelMap[ni] === orig) {
            picked = newLabel[ni];
            break;
          }
        }
        if (picked === -1) {
          for (const ni of nbs) {
            if (newLabel[ni] !== -1) {
              picked = newLabel[ni];
              break;
            }
          }
        }
        if (picked !== -1) newLabel[idx] = picked;
        else remaining++;
      }
    }
    if (remaining === 0) break;
  }

  // Safety fallback for any completely covered tiny speck
  for (let i = 0; i < n; i++) {
    if (newLabel[i] === -1) newLabel[i] = 0;
  }

  return { labelMap: newLabel, keysByIdx };
}

/**
 * Replays the cached merge tree to produce `targetCount` clean painterly forms,
 * then applies any custom user Merges and 1-stroke Splits.
 */
export function extractForms(hierarchy, targetCount = 12, customMerges = [], customSplits = []) {
  const { width: w, height: h, baseLabels, baseCount, rawL, rawA, rawB, semanticMap, merges } =
    hierarchy;
  const n = w * h;

  const parent = new Int32Array(baseCount);
  for (let i = 0; i < baseCount; i++) parent[i] = i;
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };

  const stepsNeeded = Math.max(0, Math.min(merges.length, baseCount - targetCount));
  for (let i = 0; i < stepsNeeded; i++) {
    const m = merges[i];
    const rk = find(m.keep);
    const ra = find(m.absorb);
    if (rk !== ra) parent[ra] = rk;
  }

  // Pre-split custom merges (on integer base roots)
  const postKeyMerges = [];
  for (const [keyA, keyB] of customMerges) {
    const strA = String(keyA);
    const strB = String(keyB);
    if (!strA.includes('_') && !strB.includes('_')) {
      const a = Number(strA);
      const b = Number(strB);
      if (a >= 0 && a < baseCount && b >= 0 && b < baseCount) {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[rb] = ra;
      }
    } else {
      postKeyMerges.push([strA, strB]);
    }
  }

  const rootToIdx = new Map();
  const rootIdsByIdx = [];
  let labelMap = new Int32Array(n);

  for (let i = 0; i < n; i++) {
    const root = find(baseLabels[i]);
    let fi = rootToIdx.get(root);
    if (fi === undefined) {
      fi = rootIdsByIdx.length;
      rootToIdx.set(root, fi);
      rootIdsByIdx.push(root);
    }
    labelMap[i] = fi;
  }

  // Apply 1-stroke manual splits
  const splitRes = applyCustomSplits(labelMap, rootIdsByIdx, w, h, customSplits);
  labelMap = splitRes.labelMap;
  const keysByIdx = splitRes.keysByIdx;

  // Apply any merges involving split sub-forms
  if (postKeyMerges.length > 0) {
    const keyRemap = new Map();
    for (const [kA, kB] of postKeyMerges) {
      keyRemap.set(kB, kA);
    }
    const resolveKey = (k) => {
      let cur = k;
      const seen = new Set();
      while (keyRemap.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        cur = keyRemap.get(cur);
      }
      return cur;
    };
    const denseMap = new Map();
    const newKeys = [];
    for (let i = 0; i < n; i++) {
      const rk = resolveKey(keysByIdx[labelMap[i]]);
      let ni = denseMap.get(rk);
      if (ni === undefined) {
        ni = newKeys.length;
        denseMap.set(rk, ni);
        newKeys.push(rk);
      }
      labelMap[i] = ni;
    }
    keysByIdx.length = 0;
    keysByIdx.push(...newKeys);
  }

  // Gather per-form stats
  const forms = keysByIdx.map((key, idx) => ({
    index: idx,
    key,
    rootId: key,
    count: 0,
    sumL: 0,
    sumA: 0,
    sumB: 0,
    sumX: 0,
    sumY: 0,
    minX: w,
    maxX: 0,
    minY: h,
    maxY: 0,
    semVotes: new Int32Array(9),
    semClass: SEM.OTHER,
    lSamples: [],
  }));

  for (let i = 0; i < n; i++) {
    const fi = labelMap[i];
    const f = forms[fi];
    const x = i % w;
    const y = (i - x) / w;
    f.count++;
    f.sumL += rawL[i];
    f.sumA += rawA[i];
    f.sumB += rawB[i];
    f.sumX += x;
    f.sumY += y;
    if (x < f.minX) f.minX = x;
    if (x > f.maxX) f.maxX = x;
    if (y < f.minY) f.minY = y;
    if (y > f.maxY) f.maxY = y;
    if (semanticMap) f.semVotes[semanticMap[i]]++;
    if ((i & 3) === 0) f.lSamples.push(rawL[i]);
  }

  // Drop any zero-pixel forms
  const nonEmpty = forms.filter((f) => f.count > 0);
  const oldToDense = new Int32Array(forms.length).fill(-1);
  nonEmpty.forEach((f, idx) => {
    oldToDense[f.index] = idx;
    f.index = idx;
  });
  for (let i = 0; i < n; i++) labelMap[i] = oldToDense[labelMap[i]];

  // Clean 1px border mask + shared-border adjacency between distinct forms
  const borderMask = new Uint8Array(n);
  const adjCounts = nonEmpty.map(() => new Map());
  const addAdj = (a, b) => {
    adjCounts[a].set(b, (adjCounts[a].get(b) || 0) + 1);
    adjCounts[b].set(a, (adjCounts[b].get(a) || 0) + 1);
  };

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const idx = rowOff + x;
      const cur = labelMap[idx];
      if (x + 1 < w) {
        const right = labelMap[idx + 1];
        if (right !== cur) {
          borderMask[idx] = 1;
          addAdj(cur, right);
        }
      }
      if (y + 1 < h) {
        const down = labelMap[idx + w];
        if (down !== cur) {
          borderMask[idx] = 1;
          addAdj(cur, down);
        }
      }
    }
  }

  for (const f of nonEmpty) {
    const avgL = f.sumL / f.count;
    const avgA = f.sumA / f.count;
    const avgB = f.sumB / f.count;
    const lch = oklabToOklch({ L: avgL, a: avgA, b: avgB });
    const rgb = oklabToRgb(avgL, avgA, avgB);

    f.lSamples.sort((a, b) => a - b);
    const sn = f.lSamples.length || 1;
    f.photoL = f.lSamples[Math.floor(sn * 0.5)] ?? avgL;
    f.photoL10 = f.lSamples[Math.floor(sn * 0.1)] ?? avgL;
    f.photoL90 = f.lSamples[Math.floor(sn * 0.9)] ?? avgL;
    f.photoOklch = { L: f.photoL, C: lch.C, H: lch.H };
    f.photoHex = rgbToHex(rgb.r, rgb.g, rgb.b);
    f.areaPct = Math.round((f.count / n) * 1000) / 10;
    f.isCrushedDark = f.photoL < 0.26;

    if (semanticMap) {
      let bestS = SEM.OTHER;
      let bestV = 0;
      for (let s = 1; s < 9; s++) {
        if (f.semVotes[s] > bestV) {
          bestV = f.semVotes[s];
          bestS = s;
        }
      }
      f.semClass = bestV > f.count * 0.22 ? bestS : SEM.OTHER;
    }

    // Well-centred interior point for clean number badge placement
    let cx = Math.round(f.sumX / f.count);
    let cy = Math.round(f.sumY / f.count);
    const step = Math.max(2, Math.floor(Math.sqrt(f.count) / 10));
    let bestScore = -1;
    const pad = 12;

    for (let y = f.minY; y <= f.maxY; y += step) {
      for (let x = f.minX; x <= f.maxX; x += step) {
        if (labelMap[y * w + x] !== f.index) continue;
        let left = 0,
          right = 0,
          up = 0,
          down = 0;
        while (x - left > 0 && labelMap[y * w + (x - left - 1)] === f.index && left < 40) left++;
        while (x + right < w - 1 && labelMap[y * w + (x + right + 1)] === f.index && right < 40) right++;
        while (y - up > 0 && labelMap[(y - up - 1) * w + x] === f.index && up < 40) up++;
        while (y + down < h - 1 && labelMap[(y + down + 1) * w + x] === f.index && down < 40) down++;
        const edgeClear = Math.min(x, w - 1 - x, y, h - 1 - y, pad);
        const clearance = Math.min(left, right, up, down, edgeClear);
        const score = clearance * 2 + Math.min(left + right, up + down) * 0.2;
        if (score > bestScore) {
          bestScore = score;
          cx = x;
          cy = y;
        }
      }
    }
    f.cx = clamp(cx, 11, w - 12);
    f.cy = clamp(cy, 11, h - 12);
    f.normX = f.cx / w;
    f.normY = f.cy / h;
    f.autoName = guessFormName(f, w, h);
    delete f.lSamples;
    delete f.semVotes;
  }

  // Sort forms largest-first for tidy UI numbering and preserve adjacency with remapped indices
  const sorted = [...nonEmpty].sort((a, b) => b.count - a.count);
  const remap = new Int32Array(nonEmpty.length);
  sorted.forEach((f, newIdx) => {
    remap[f.index] = newIdx;
    f.oldIndex = f.index;
    f.index = newIdx;
  });
  for (let i = 0; i < n; i++) labelMap[i] = remap[labelMap[i]];

  sorted.forEach((f) => {
    const map = adjCounts[f.oldIndex];
    f.neighbors = [...map.entries()]
      .map(([oldNb, px]) => ({ index: remap[oldNb], key: sorted[remap[oldNb]].key, borderPx: px }))
      .sort((a, b) => b.borderPx - a.borderPx);
    delete f.oldIndex;
  });

  return { width: w, height: h, labelMap, borderMask, forms: sorted };
}

function guessFormName(f, w, h) {
  const { L, C, H } = f.photoOklch;

  if (f.semClass !== SEM.OTHER) {
    if (f.semClass === SEM.SKY) return 'Sky';
    if (f.semClass === SEM.ARCH) {
      if (f.isCrushedDark) return 'Building · Shaded wall';
      if (L > 0.62) return 'Building · Lit plane';
      if (H < 58 && C > 0.032) return 'Roof / Warm masonry';
      return 'Building · Mid plane';
    }
    if (f.semClass === SEM.GRASS) {
      return f.isCrushedDark ? 'Grass · Deep shadow' : 'Grass / Lawn';
    }
    if (f.semClass === SEM.FOLIAGE) {
      return f.isCrushedDark ? 'Trees · Dark foliage' : 'Trees / Foliage';
    }
    return SEM_NAMES[f.semClass] || 'Form';
  }

  const topTouch = f.minY < h * 0.08;
  const botTouch = f.maxY > h * 0.90;
  if (topTouch && L > 0.62 && (C < 0.05 || (H > 195 && H < 275))) return 'Sky mass';
  if (botTouch && H >= 85 && H <= 155) return 'Foreground ground / grass';
  if (botTouch && L < 0.34) return 'Dark foreground anchor';
  if (L < 0.26) return 'Crushed shadow mass';
  if (H >= 95 && H <= 155 && C > 0.03) return 'Foliage mass';
  if (L > 0.66 && (H < 95 || H > 340)) return 'Sunlit warm plane';
  if (L < 0.48) return 'Shaded mid-dark mass';
  return 'Mid-tone plane';
}
