/**
 * Web Worker running SegFormer (ADE20K) semantic segmentation off the main thread
 * so Art Tutor stays responsive while loading weights and segmenting photos.
 */

const SEM = {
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

const SEM_NAMES = {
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
  ['sky', SEM.SKY],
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
  ['grass', SEM.GRASS],
  ['field', SEM.GRASS],
  ['tree', SEM.FOLIAGE],
  ['plant', SEM.FOLIAGE],
  ['palm', SEM.FOLIAGE],
  ['flower', SEM.FOLIAGE],
  ['bush', SEM.FOLIAGE],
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
  ['water', SEM.WATER],
  ['sea', SEM.WATER],
  ['river', SEM.WATER],
  ['lake', SEM.WATER],
  ['pool', SEM.WATER],
  ['fountain', SEM.WATER],
  ['waterfall', SEM.WATER],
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

const PRIORITY = {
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

let segmenterPromise = null;

async function getSegmenter(reqId) {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      self.postMessage({ type: 'progress', reqId, message: 'Loading scene model (cached after first run)…' });
      const { pipeline, env } = await import(
        'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1'
      );
      env.allowLocalModels = false;
      env.useBrowserCache = true;
      return pipeline(
        'image-segmentation',
        'Xenova/segformer-b0-finetuned-ade-512-512',
        {
          progress_callback: (info) => {
            if (info?.status === 'progress' && typeof info.progress === 'number') {
              self.postMessage({
                type: 'progress',
                reqId,
                message: `Loading scene model… ${Math.round(info.progress)}%`,
              });
            }
          },
        }
      );
    })().catch((err) => {
      segmenterPromise = null;
      throw err;
    });
  }
  return segmenterPromise;
}

self.onmessage = async (evt) => {
  const { reqId, photoDataUrl, targetW, targetH } = evt.data || {};
  try {
    const segmenter = await getSegmenter(reqId);
    self.postMessage({ type: 'progress', reqId, message: 'Detecting sky, walls, grass & trees…' });
    const results = await segmenter(photoDataUrl);

    const map = new Uint8Array(targetW * targetH);
    const detected = new Set();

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
            if (PRIORITY[semId] >= PRIORITY[cur]) {
              map[rowOut + x] = semId;
            }
          }
        }
      }
    }

    self.postMessage(
      {
        type: 'done',
        reqId,
        buffer: map.buffer,
        detectedClasses: [...detected],
      },
      [map.buffer]
    );
  } catch (err) {
    self.postMessage({
      type: 'error',
      reqId,
      error: err?.message || String(err),
    });
  }
};
