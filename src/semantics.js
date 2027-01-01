/**
 * In-browser semantic segmentation using SegFormer (ADE20K) via Transformers.js.
 *
 * Groups ADE20K's 150 scene labels into painterly semantic super-classes
 * (sky, architecture, grass, foliage, ground/path, stone/objects, water, figures)
 * so our form merger never fuses crushed-dark walls into grass or trees.
 *
 * Loads lazily on demand from CDN (cached in browser after first run) and falls
 * back gracefully if offline.
 */

export const SEM = {
  OTHER: 0,
  SKY: 1,
  ARCH: 2,
  GRASS: 3,
  FOLIAGE: 4,
  GROUND: 5,
  STONE: 6,
  WATER: 7,
  FIGURE: 8,
};

export const SEM_NAMES = {
  [SEM.OTHER]: 'Form',
  [SEM.SKY]: 'Sky',
  [SEM.ARCH]: 'Building / Wall',
  [SEM.GRASS]: 'Grass / Lawn',
  [SEM.FOLIAGE]: 'Trees / Foliage',
  [SEM.GROUND]: 'Path / Ground',
  [SEM.STONE]: 'Stone / Detail',
  [SEM.WATER]: 'Water',
  [SEM.FIGURE]: 'Figure / Vehicle',
};

const LABEL_TO_SEM = new Map([
  // Sky
  ['sky', SEM.SKY],

  // Architecture / walls / roofs
  ['building', SEM.ARCH],
  ['house', SEM.ARCH],
  ['wall', SEM.ARCH],
  ['skyscraper', SEM.ARCH],
  ['hovel', SEM.ARCH],
  ['booth', SEM.ARCH],
  ['awning', SEM.ARCH],
  ['canopy', SEM.ARCH],
  ['windowpane', SEM.ARCH],
  ['door', SEM.ARCH],
  ['column', SEM.ARCH],
  ['pillar', SEM.ARCH],
  ['bridge', SEM.ARCH],
  ['stairs', SEM.ARCH],
  ['stairway', SEM.ARCH],
  ['step', SEM.ARCH],
  ['balcony', SEM.ARCH],
  ['tower', SEM.ARCH],
  ['roof', SEM.ARCH],
  ['tent', SEM.ARCH],
  ['pier', SEM.ARCH],

  // Grass & fields
  ['grass', SEM.GRASS],
  ['field', SEM.GRASS],

  // Trees & foliage
  ['tree', SEM.FOLIAGE],
  ['plant', SEM.FOLIAGE],
  ['palm', SEM.FOLIAGE],
  ['flower', SEM.FOLIAGE],
  ['bush', SEM.FOLIAGE],

  // Paths, roads & bare ground
  ['path', SEM.GROUND],
  ['sidewalk', SEM.GROUND],
  ['road', SEM.GROUND],
  ['earth', SEM.GROUND],
  ['dirt track', SEM.GROUND],
  ['sand', SEM.GROUND],
  ['land', SEM.GROUND],
  ['floor', SEM.GROUND],
  ['runway', SEM.GROUND],
  ['hill', SEM.GROUND],
  ['mountain', SEM.GROUND],

  // Stone, railings, gravestones, street furniture
  ['rock', SEM.STONE],
  ['sculpture', SEM.STONE],
  ['statue', SEM.STONE],
  ['fence', SEM.STONE],
  ['railing', SEM.STONE],
  ['bannister', SEM.STONE],
  ['bench', SEM.STONE],
  ['signboard', SEM.STONE],
  ['streetlight', SEM.STONE],
  ['pole', SEM.STONE],
  ['ashcan', SEM.STONE],

  // Water
  ['water', SEM.WATER],
  ['sea', SEM.WATER],
  ['river', SEM.WATER],
  ['lake', SEM.WATER],
  ['pool', SEM.WATER],
  ['fountain', SEM.WATER],
  ['waterfall', SEM.WATER],

  // People & vehicles
  ['person', SEM.FIGURE],
  ['car', SEM.FIGURE],
  ['bus', SEM.FIGURE],
  ['truck', SEM.FIGURE],
  ['van', SEM.FIGURE],
  ['bicycle', SEM.FIGURE],
  ['minibike', SEM.FIGURE],
  ['boat', SEM.FIGURE],
  ['ship', SEM.FIGURE],
  ['animal', SEM.FIGURE],
]);

function mapLabelToSem(label) {
  if (!label) return SEM.OTHER;
  const key = label.toLowerCase().trim();
  if (LABEL_TO_SEM.has(key)) return LABEL_TO_SEM.get(key);
  if (key.includes('sky')) return SEM.SKY;
  if (key.includes('grass') || key.includes('lawn')) return SEM.GRASS;
  if (key.includes('tree') || key.includes('plant') || key.includes('foliage')) return SEM.FOLIAGE;
  if (key.includes('wall') || key.includes('build') || key.includes('house') || key.includes('roof')) {
    return SEM.ARCH;
  }
  if (key.includes('path') || key.includes('road') || key.includes('sidewalk') || key.includes('earth')) {
    return SEM.GROUND;
  }
  if (key.includes('rock') || key.includes('stone') || key.includes('fence')) return SEM.STONE;
  return SEM.OTHER;
}

let segmenterPromise = null;
let semWorker = null;
let semWorkerFailed = false;
let semReqSeq = 0;
const semPending = new Map();

function ensureWorker() {
  if (semWorkerFailed || typeof Worker === 'undefined') return null;
  if (semWorker) return semWorker;
  try {
    semWorker = new Worker(new URL('./semanticsWorker.js', import.meta.url), { type: 'module' });
    semWorker.onmessage = (evt) => {
      const msg = evt.data || {};
      const entry = semPending.get(msg.reqId);
      if (!entry) return;
      if (msg.type === 'progress') {
        entry.onProgress?.(msg.message);
      } else if (msg.type === 'done') {
        semPending.delete(msg.reqId);
        entry.resolve({
          map: new Uint8Array(msg.buffer),
          detectedClasses: msg.detectedClasses || [],
        });
      } else if (msg.type === 'error') {
        semPending.delete(msg.reqId);
        entry.reject(new Error(msg.error || 'Semantic worker failed.'));
      }
    };
    semWorker.onerror = (err) => {
      semWorkerFailed = true;
      for (const [, entry] of semPending) {
        entry.reject(new Error(err?.message || 'Semantic worker error.'));
      }
      semPending.clear();
      semWorker?.terminate();
      semWorker = null;
    };
    return semWorker;
  } catch {
    semWorkerFailed = true;
    return null;
  }
}

async function computeSemanticMapMainThread(photoDataUrl, targetW, targetH, onProgress) {
  const segmenter = await getSegmenter(onProgress);
  onProgress?.('Detecting sky, walls, grass & trees…');
  const results = await segmenter(photoDataUrl);

  const map = new Uint8Array(targetW * targetH);
  const detected = new Set();

  const priority = {
    [SEM.OTHER]: 0,
    [SEM.GROUND]: 1,
    [SEM.SKY]: 2,
    [SEM.GRASS]: 3,
    [SEM.FOLIAGE]: 4,
    [SEM.ARCH]: 5,
    [SEM.STONE]: 6,
    [SEM.WATER]: 6,
    [SEM.FIGURE]: 7,
  };

  for (const item of results || []) {
    const semId = mapLabelToSem(item.label);
    if (semId === SEM.OTHER || !item.mask) continue;
    detected.add(SEM_NAMES[semId]);

    const mw = item.mask.width;
    const mh = item.mask.height;
    const mdata = item.mask.data;
    const channels = item.mask.channels || 1;

    for (let y = 0; y < targetH; y++) {
      const sy = Math.min(mh - 1, Math.floor((y / targetH) * mh));
      const rowOut = y * targetW;
      const rowIn = sy * mw;
      for (let x = 0; x < targetW; x++) {
        const sx = Math.min(mw - 1, Math.floor((x / targetW) * mw));
        const val = mdata[(rowIn + sx) * channels];
        if (val > 127) {
          const cur = map[rowOut + x];
          if (priority[semId] >= priority[cur]) {
            map[rowOut + x] = semId;
          }
        }
      }
    }
  }

  return {
    map,
    detectedClasses: [...detected],
  };
}

async function getSegmenter(onProgress) {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      onProgress?.('Loading scene model (cached after first run)…');
      const { pipeline, env } = await import(
        'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1'
      );
      env.allowLocalModels = false;
      env.useBrowserCache = true;

      const pipe = await pipeline(
        'image-segmentation',
        'Xenova/segformer-b0-finetuned-ade-512-512',
        {
          progress_callback: (info) => {
            if (info?.status === 'progress' && typeof info.progress === 'number') {
              onProgress?.(`Loading scene model… ${Math.round(info.progress)}%`);
            }
          },
        }
      );
      return pipe;
    })().catch((err) => {
      segmenterPromise = null;
      throw err;
    });
  }
  return segmenterPromise;
}

/**
 * Runs ADE20K semantic segmentation on a photo data URL and resamples the result
 * cleanly onto the working grid (targetW x targetH).
 *
 * Returns { map: Uint8Array, detectedClasses: string[] }
 */
export async function computeSemanticMap(photoDataUrl, targetW, targetH, onProgress) {
  const worker = ensureWorker();
  if (worker) {
    try {
      return await new Promise((resolve, reject) => {
        const reqId = ++semReqSeq;
        semPending.set(reqId, { resolve, reject, onProgress });
        worker.postMessage({ reqId, photoDataUrl, targetW, targetH });
      });
    } catch {
      // Fall back cleanly to main-thread execution if Web Worker module import fails
    }
  }
  return computeSemanticMapMainThread(photoDataUrl, targetW, targetH, onProgress);
}
