import {
  clamp,
  hexToRgb,
  hexToOklch,
  oklchToHex,
  oklchToOklab,
  oklabDistance,
  rgbToOklab,
  oklabToRgb,
  nudgeOklch,
  valueStep,
  valueLabel,
  chromaLabel,
  contrastTextColor,
} from './color.js';
import {
  extractStyleProfile,
  generateBasePalette,
  describeFormValueComparison,
} from './styleEngine.js';
import { buildFormHierarchy, extractForms } from './forms.js';
import { computeSemanticMap } from './semantics.js';
import { analyzeStudy } from './studioGuide.js';
import * as api from './api.js';

const DEFAULT_STYLES = [
  {
    key: 'builtin:london-winter-sun',
    name: 'London · Winter Sun',
    src: './assets/styles/london-winter-sun.jpg',
    isBuiltIn: true,
  },
  {
    key: 'builtin:london-overcast-brick',
    name: 'London · Overcast Brick',
    src: './assets/styles/london-overcast-brick.jpg',
    isBuiltIn: true,
  },
];

const DEMO_PHOTO = {
  src: './assets/samples/church-winter-sun.jpg',
  name: 'Church · Winter Sun',
  mood: { season: 'winter', lightColor: 'warm', overcast: 'clear' },
};

const WORK_MAX_DIM = 380;

const state = {
  // Auth & persisted studies (FastAPI backend)
  authUser: null,
  googleOauthConfigured: false,
  backendAvailable: true,
  studies: [], // StudySummary[]
  currentStudyId: null,
  studyTitle: 'Untitled Study',
  isHydrating: false,
  autosaveTimer: null,
  autosaveInFlight: false,
  autosavePendingAgain: false,

  // Style reference library (per-study active flag)
  styleRefs: [], // { id, key, serverId?, isBuiltIn, active, name, src, imageData, dataUrl }
  styleProfile: null,

  // Target photo & segmentation
  photoSrc: null,
  photoImg: null,
  photoName: '',
  photoWorkData: null, // ImageData at working resolution
  photoWorkDataUrl: null,
  photoGrayCanvas: null,
  useSemantics: true,
  semanticCache: new Map(), // photoSrc -> Uint8Array
  activeSemToken: 0,
  hierarchy: null,
  formCount: 12,
  customMerges: [], // [keyA, keyB]
  customSplits: [], // [[{x, y}, ...]]
  formsData: null, // { width, height, labelMap, borderMask, forms }

  // Mood & generated base palette + spare custom mix wells (18 initial, 6 per row)
  mood: { season: 'winter', lightColor: 'warm', overcast: 'clear' },
  palette: null,
  customMixes: Array(18).fill(null), // { id, hex, oklch, name, role: 'mix', hint, sourceFormKey }
  nextMixNum: 1,

  // Visual Colour Picker / Two-Swatch Mixer state
  mixerOpen: false,
  mixerTargetSlot: null,
  mixerLch: { L: 0.62, C: 0.055, H: 220 },
  blendA: '#d9a98e',
  blendB: '#6a84a8',
  activeBlendSlot: 'a', // 'a' | 'b'

  // Explicit colour-first brush mode (null = safe Select/Inspect mode!)
  brushSwatchId: null,

  // Study colours: map form key -> { hex, oklch, baseOklch, tempShift }
  groundHex: '#d8b49b',
  formFills: new Map(),
  undoStack: [],

  // View & interaction state
  selectedFormIdx: null,
  hoveredFormIdx: null,
  photoFade: 0,
  peekPhoto: false,
  showOutlines: true,
  sideBySide: false,
  squintBW: false,

  // Form editing modes: 'none' | 'merge' | 'split'
  editMode: 'none',
  mergeFirstKey: null,
  activeSplitStroke: null, // [{x, y}, ...] while dragging

  // Studio Guide & Live Critique state
  guideBarVisible: true,
  critiqueOpen: false,
  studioAnalysis: null,
  guideHighlightKeys: new Set(),
  spotlightTimer: null,
};

// DOM Elements
const el = {
  accountSignedOut: document.getElementById('account-signed-out'),
  accountSignedIn: document.getElementById('account-signed-in'),
  btnGoogleSignin: document.getElementById('btn-google-signin'),
  userAvatar: document.getElementById('user-avatar'),
  userName: document.getElementById('user-name'),
  btnLogout: document.getElementById('btn-logout'),
  btnOpenWorks: document.getElementById('btn-open-works'),
  worksCountBadge: document.getElementById('works-count-badge'),
  btnNewStudy: document.getElementById('btn-new-study'),
  authNotice: document.getElementById('auth-notice'),

  studyTitleInput: document.getElementById('study-title-input'),
  saveStatusPill: document.getElementById('save-status-pill'),
  worksModal: document.getElementById('works-modal'),
  worksGrid: document.getElementById('works-grid'),
  worksModalClose: document.getElementById('works-modal-close'),
  btnModalNewStudy: document.getElementById('btn-modal-new-study'),

  stage: document.getElementById('stage'),
  studioEmptyCard: document.getElementById('studio-empty-card'),
  emptyPhotoDrop: document.getElementById('empty-photo-drop'),
  emptyStyleNote: document.getElementById('empty-style-note'),
  btnTryDemo: document.getElementById('btn-try-demo'),
  btnEmptyWorks: document.getElementById('btn-empty-works'),
  photoStatusName: document.getElementById('photo-status-name'),
  styleHint: document.getElementById('style-hint'),

  samplePhotos: document.getElementById('sample-photos'),
  photoUpload: document.getElementById('photo-upload'),
  toggleSemantics: document.getElementById('toggle-semantics'),
  semStatus: document.getElementById('sem-status'),
  styleUpload: document.getElementById('style-upload'),
  styleThumbs: document.getElementById('style-thumbs'),
  styleDnaSwatches: document.getElementById('style-dna-swatches'),
  styleDnaMetrics: document.getElementById('style-dna-metrics'),

  photoFade: document.getElementById('photo-fade'),
  photoFadeVal: document.getElementById('photo-fade-val'),
  formCount: document.getElementById('form-count'),
  formCountVal: document.getElementById('form-count-val'),

  btnMergeMode: document.getElementById('btn-merge-mode'),
  btnSplitMode: document.getElementById('btn-split-mode'),
  btnOutlines: document.getElementById('btn-outlines'),
  btnSideBySide: document.getElementById('btn-side-by-side'),
  btnSquint: document.getElementById('btn-squint'),
  btnUndo: document.getElementById('btn-undo'),
  btnClearStudy: document.getElementById('btn-clear-study'),
  btnGuideToggle: document.getElementById('btn-guide-toggle'),

  modeBanner: document.getElementById('mode-banner'),
  modeSwatch: document.getElementById('mode-swatch'),
  modeBannerText: document.getElementById('mode-banner-text'),
  btnResetEdits: document.getElementById('btn-reset-edits'),
  btnExitMode: document.getElementById('btn-exit-mode'),

  guideBar: document.getElementById('guide-bar'),
  guideStagePill: document.getElementById('guide-stage-pill'),
  guideText: document.getElementById('guide-text'),
  guideSwatches: document.getElementById('guide-swatches'),
  btnGuideAction: document.getElementById('btn-guide-action'),
  btnCritiquePopover: document.getElementById('btn-critique-popover'),
  critiqueBtnLabel: document.getElementById('critique-btn-label'),
  critiquePopover: document.getElementById('critique-popover'),
  critiqueSubtitle: document.getElementById('critique-subtitle'),
  critiqueList: document.getElementById('critique-list'),
  btnCloseCritique: document.getElementById('btn-close-critique'),
  btnSquintTest: document.getElementById('btn-squint-test'),
  toggleGuideBar: document.getElementById('toggle-guide-bar'),
  infoPopover: document.getElementById('info-popover'),

  canvasWell: document.getElementById('canvas-well'),
  refWrap: document.getElementById('ref-wrap'),
  studyWrap: document.getElementById('study-wrap'),
  refCanvas: document.getElementById('ref-canvas'),
  studyCanvas: document.getElementById('study-canvas'),
  studyTag: document.getElementById('study-tag'),
  loadingOverlay: document.getElementById('loading-overlay'),

  vsPhoto: document.getElementById('vs-photo'),
  vsPhotoNums: document.getElementById('vs-photo-nums'),
  vsStudy: document.getElementById('vs-study'),
  vsStudyNums: document.getElementById('vs-study-nums'),
  vsStyle: document.getElementById('vs-style'),
  vsStyleNums: document.getElementById('vs-style-nums'),

  btnDeselectSwatch: document.getElementById('btn-deselect-swatch'),
  paletteGroups: document.getElementById('palette-groups'),
  mixesCount: document.getElementById('mixes-count'),
  mixesGrid: document.getElementById('mixes-grid'),
  btnNewColor: document.getElementById('btn-new-color'),
  btnSaveMix: document.getElementById('btn-save-mix'),
  btnClearMixes: document.getElementById('btn-clear-mixes'),
  swatchReadout: document.getElementById('swatch-readout'),

  mixerPopover: document.getElementById('mixer-popover'),
  mixerTitle: document.getElementById('mixer-title'),
  btnCloseMixer: document.getElementById('btn-close-mixer'),
  mixerPlane: document.getElementById('mixer-plane'),
  mixerH: document.getElementById('mixer-H'),
  mixerHVal: document.getElementById('mixer-H-val'),
  blendWellA: document.getElementById('blend-well-a'),
  blendWellB: document.getElementById('blend-well-b'),
  blendDotA: document.getElementById('blend-dot-a'),
  blendDotB: document.getElementById('blend-dot-b'),
  blenderRatio: document.getElementById('blender-ratio'),
  blenderSwatches: document.getElementById('blender-swatches'),
  mixerPreviewHex: document.getElementById('mixer-preview-hex'),
  mixerPreviewVal: document.getElementById('mixer-preview-val'),
  mixerPreviewDesc: document.getElementById('mixer-preview-desc'),
  btnMixerAdd: document.getElementById('btn-mixer-add'),
  btnMixerApply: document.getElementById('btn-mixer-apply'),
  btnMixerPaint: document.getElementById('btn-mixer-paint'),

  inspectorTitle: document.getElementById('inspector-title'),
  btnClearForm: document.getElementById('btn-clear-form'),
  btnDeselectForm: document.getElementById('btn-deselect-form'),
  inspectorEmpty: document.getElementById('inspector-empty'),
  inspectorActive: document.getElementById('inspector-active'),
  chipPhoto: document.getElementById('chip-photo'),
  chipPhotoMeta: document.getElementById('chip-photo-meta'),
  chipPainted: document.getElementById('chip-painted'),
  chipPaintedLabel: document.getElementById('chip-painted-label'),
  chipPaintedMeta: document.getElementById('chip-painted-meta'),

  crushedPill: document.getElementById('crushed-pill'),
  markerPhoto: document.getElementById('marker-photo'),
  markerPainted: document.getElementById('marker-painted'),
  rulerCaption: document.getElementById('ruler-caption'),
  btnMatchVal: document.getElementById('btn-match-val'),
  btnLiftVal: document.getElementById('btn-lift-val'),

  sliderL: document.getElementById('slider-L'),
  sliderC: document.getElementById('slider-C'),
  sliderTemp: document.getElementById('slider-temp'),
  sliderH: document.getElementById('slider-H'),
  valL: document.getElementById('val-L'),
  valC: document.getElementById('val-C'),
  valTemp: document.getElementById('val-temp'),
  valH: document.getElementById('val-H'),
  formCoachNote: document.getElementById('form-coach-note'),

  styleModal: document.getElementById('style-modal'),
  modalTitle: document.getElementById('modal-title'),
  modalImg: document.getElementById('modal-img'),
  modalClose: document.getElementById('modal-close'),
};

// ---------- Image Helpers ----------

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${src}`));
    img.src = src;
  });
}

function imageToCanvasData(img, maxDim = 360) {
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(16, Math.round(img.naturalWidth * scale));
  const h = Math.max(16, Math.round(img.naturalHeight * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  return {
    canvas: c,
    imageData: ctx.getImageData(0, 0, w, h),
    dataUrl: c.toDataURL('image/jpeg', 0.88),
  };
}

function buildPerceptualGrayCanvas(imageData) {
  const { width, height, data } = imageData;
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  const out = ctx.createImageData(width, height);
  for (let i = 0; i < data.length; i += 4) {
    const lab = rgbToOklab(data[i], data[i + 1], data[i + 2]);
    const g = oklabToRgb(lab.L, 0, 0);
    out.data[i] = g.r;
    out.data[i + 1] = g.g;
    out.data[i + 2] = g.b;
    out.data[i + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  return c;
}

// ---------- Style References (Per-Study Toggleable Library) ----------

async function addStyleReference(
  src,
  name,
  { serverId = null, key = null, isBuiltIn = false, active = true } = {}
) {
  const img = await loadImage(src);
  const { imageData, dataUrl } = imageToCanvasData(img, 360);
  const id = `style-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const stableKey = key || (serverId ? `server:${serverId}` : `local:${id}`);
  state.styleRefs.push({
    id,
    key: stableKey,
    serverId,
    isBuiltIn,
    active,
    name,
    src,
    imageData,
    dataUrl,
  });
  recomputeStyleProfile();
}

function getActiveStyleRefs() {
  return state.styleRefs.filter((s) => s.active);
}

function recomputeStyleProfile() {
  const activeImages = getActiveStyleRefs().map((s) => s.imageData);
  state.styleProfile = extractStyleProfile(activeImages);
  renderStylePanel();
  regenerateLocalPalette();
  renderValueStrip();
  renderStudioGuide();
}

function renderStylePanel() {
  el.styleThumbs.innerHTML = '';
  const activeRefs = getActiveStyleRefs();

  if (el.styleHint) {
    el.styleHint.textContent =
      activeRefs.length > 0
        ? `${activeRefs.length} active for this study · click to toggle`
        : '0 selected · using London Plein-Air baseline';
  }
  if (el.emptyStyleNote) {
    if (activeRefs.length > 0) {
      const names = activeRefs.map((r) => r.name).join(' + ');
      el.emptyStyleNote.textContent = `Style target: ${names} — toggle or + Add paintings on the left.`;
    } else {
      el.emptyStyleNote.textContent =
        'Style target: London Plein-Air baseline — toggle or + Add paintings on the left.';
    }
  }

  for (const ref of state.styleRefs) {
    const card = document.createElement('div');
    card.className = `style-thumb ${ref.active ? 'active' : 'inactive'}`;
    card.title = ref.active
      ? `${ref.name} (active) — click to toggle off for this study`
      : `${ref.name} (off) — click to activate for this study`;
    card.innerHTML = `
      <img src="${ref.src}" alt="${ref.name}" />
      <span class="thumb-check" aria-hidden="true">${ref.active ? '✓' : ''}</span>
      <span class="thumb-label">${ref.name}</span>
      <div class="thumb-actions">
        <button type="button" class="thumb-btn thumb-inspect" title="Inspect full painting">⤢</button>
        ${
          ref.isBuiltIn
            ? ''
            : '<button type="button" class="thumb-btn thumb-remove" title="Delete from Style Library">&times;</button>'
        }
      </div>
    `;
    card.addEventListener('click', async (e) => {
      if (e.target.closest('.thumb-inspect')) {
        el.modalTitle.textContent = ref.name;
        el.modalImg.src = ref.src;
        el.styleModal.classList.remove('hidden');
        return;
      }
      if (e.target.closest('.thumb-remove')) {
        if (ref.serverId && state.authUser) {
          try {
            await api.deleteStyleRef(ref.serverId);
          } catch (err) {
            console.warn('Could not delete style reference on server:', err);
          }
        }
        state.styleRefs = state.styleRefs.filter((s) => s.id !== ref.id);
        recomputeStyleProfile();
        scheduleAutosave();
        return;
      }
      ref.active = !ref.active;
      recomputeStyleProfile();
      scheduleAutosave();
    });
    el.styleThumbs.appendChild(card);
  }

  const sp = state.styleProfile;
  if (!sp) return;
  el.styleDnaSwatches.innerHTML = sp.extractedSwatches
    .map((s) => `<span style="background:${s.hex}" title="${s.label} (${s.hex})"></span>`)
    .join('');
  el.styleDnaMetrics.innerHTML = `
    <span>Mid-tones: <strong>${sp.valueSplit.midPct}%</strong></span>
    <span>Quiet greys: <strong>${sp.chromaSplit.greyPct}%</strong></span>
  `;
}

// ---------- Target Photo, Semantic Detection & Forms ----------

function setSemStatus(text, kind = '') {
  el.semStatus.textContent = text;
  el.semStatus.className = `sem-status ${kind}`.trim();
}

async function loadTargetPhoto(src, name, { resetStudyId = true } = {}) {
  el.loadingOverlay.classList.remove('hidden');
  state.photoSrc = src;
  state.photoName = name;
  if (resetStudyId) {
    state.currentStudyId = null;
    state.studyTitle = name;
    el.studyTitleInput.value = name;
    setSaveStatus('Unsaved', '');
  }
  const token = ++state.activeSemToken;

  await new Promise((r) => requestAnimationFrame(r));

  try {
    const img = await loadImage(src);
    if (token !== state.activeSemToken) return;
    state.photoImg = img;
    const { imageData, dataUrl } = imageToCanvasData(img, WORK_MAX_DIM);
    state.photoWorkData = imageData;
    state.photoWorkDataUrl = dataUrl;
    state.photoGrayCanvas = buildPerceptualGrayCanvas(imageData);

    state.customMerges = [];
    state.customSplits = [];
    state.formFills.clear();
    state.undoStack = [];
    state.selectedFormIdx = null;
    state.hoveredFormIdx = null;
    state.brushSwatchId = null;
    state.editMode = 'none';
    state.mergeFirstKey = null;
    state.activeSplitStroke = null;

    // Use cached semantic map right away if we already computed it for this photo
    const cachedSem = state.useSemantics ? state.semanticCache.get(src) : null;
    state.hierarchy = buildFormHierarchy(imageData, cachedSem || null);
    rebuildForms();
    regenerateLocalPalette();
    renderAll();

    if (state.useSemantics) {
      if (cachedSem) {
        setSemStatus('Active', 'ready');
      } else {
        runSemanticsInBackground(src, imageData, dataUrl, token);
      }
    } else {
      setSemStatus('Off');
    }
  } finally {
    el.loadingOverlay.classList.add('hidden');
  }
}

async function runSemanticsInBackground(src, imageData, dataUrl, token) {
  setSemStatus('Loading model…', 'busy');
  try {
    const { map } = await computeSemanticMap(
      dataUrl,
      imageData.width,
      imageData.height,
      (msg) => {
        if (token === state.activeSemToken) {
          const short = msg.includes('%')
            ? msg.replace('Loading scene model… ', 'Model ')
            : msg.includes('Detecting')
            ? 'Detecting…'
            : 'Loading…';
          setSemStatus(short, 'busy');
        }
      }
    );
    state.semanticCache.set(src, map);
    if (token !== state.activeSemToken || !state.useSemantics) return;

    state.hierarchy = buildFormHierarchy(imageData, map);
    state.customMerges = [];
    state.customSplits = [];
    state.selectedFormIdx = null;
    rebuildForms();
    setSemStatus('Active', 'ready');
    renderAll();
  } catch (err) {
    console.warn('Semantic segmentation unavailable, falling back to colour/value forms:', err);
    if (token === state.activeSemToken) {
      setSemStatus('Offline (colour only)');
    }
  }
}

function rebuildForms() {
  if (!state.hierarchy) return;
  const prevKey =
    state.selectedFormIdx !== null && state.formsData?.forms[state.selectedFormIdx]
      ? state.formsData.forms[state.selectedFormIdx].key
      : null;

  state.formsData = extractForms(
    state.hierarchy,
    state.formCount,
    state.customMerges,
    state.customSplits
  );

  if (prevKey !== null) {
    const found = state.formsData.forms.findIndex((f) => f.key === prevKey);
    state.selectedFormIdx = found >= 0 ? found : null;
  }

  updateModeBanner();
}

// ---------- Palette Generation ----------

function getAllSwatches() {
  const base = state.palette?.allSwatches || [];
  const mixes = state.customMixes.filter(Boolean);
  return [...base, ...mixes];
}

function getBrushSwatch() {
  if (!state.brushSwatchId) return null;
  return getAllSwatches().find((s) => s.id === state.brushSwatchId) || null;
}

function regenerateLocalPalette() {
  const pal = generateBasePalette({
    styleProfile: state.styleProfile,
    photoStats: state.hierarchy?.photoStats,
    ...state.mood,
  });
  state.palette = pal;
  const gSwatches = pal.groups[0]?.swatches || [];
  state.groundHex = (gSwatches[1] || gSwatches[0])?.hex || '#d8b49b';
  if (state.brushSwatchId && !getAllSwatches().some((s) => s.id === state.brushSwatchId)) {
    state.brushSwatchId = null;
  }
  renderPalette();
  renderStudyCanvas();
  renderInspector();
  renderValueStrip();
  updateModeBanner();
  if (state.mixerOpen) renderMixer();
}

function setSwatchReadout(swatch, emptySlot = false) {
  if (emptySlot) {
    el.swatchReadout.innerHTML =
      state.selectedFormIdx !== null
        ? '<span>Empty well — click to save selected form’s colour here</span>'
        : '<span>Empty well — click to mix a new colour from scratch here</span>';
    return;
  }
  if (!swatch) {
    el.swatchReadout.textContent = 'Hover any hexagon to inspect · click to apply';
    return;
  }
  const lch = swatch.oklch || hexToOklch(swatch.hex);
  const detail = swatch.hint || `Val ${valueStep(lch.L).toFixed(1)} · ${chromaLabel(lch.C)}`;
  el.swatchReadout.innerHTML = `<span class="mini-swatch" style="background:${swatch.hex}"></span><strong>${swatch.name}</strong><span>· ${detail}</span>`;
}

function createHexButton({ swatch = null, slotIndex = null } = {}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = swatch ? 'hex-btn' : 'hex-btn empty';

  if (swatch) {
    if (state.brushSwatchId === swatch.id) btn.classList.add('active');
    btn.title = `${swatch.name} (${swatch.hex})${swatch.hint ? ` — ${swatch.hint}` : ''}`;
    btn.innerHTML = `
      <svg viewBox="0 0 100 108" aria-hidden="true">
        <polygon class="hex-poly" points="50,3 95,29 95,79 50,105 5,79 5,29" fill="${swatch.hex}" />
      </svg>
      ${slotIndex !== null ? '<span class="hex-remove" title="Clear well">&times;</span>' : ''}
    `;

    btn.addEventListener('mouseenter', () => setSwatchReadout(swatch));
    btn.addEventListener('mouseleave', () => setSwatchReadout(null));

    if (slotIndex !== null) {
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        clearCustomMixSlot(slotIndex);
      });
    }

    btn.addEventListener('click', (e) => {
      if (slotIndex !== null && e.target.closest('.hex-remove')) {
        e.stopPropagation();
        clearCustomMixSlot(slotIndex);
        return;
      }
      handleSwatchClick(swatch);
    });
    btn.addEventListener('dblclick', () => handleSwatchDoubleClick(swatch));
  } else {
    btn.title = 'Empty spare well — click to save selected form or mix a new colour';
    btn.innerHTML = `
      <svg viewBox="0 0 100 108" aria-hidden="true">
        <polygon class="hex-poly" points="50,3 95,29 95,79 50,105 5,79 5,29" />
      </svg>
      <span class="hex-plus" aria-hidden="true">+</span>
    `;
    btn.addEventListener('mouseenter', () => setSwatchReadout(null, true));
    btn.addEventListener('mouseleave', () => setSwatchReadout(null));
    btn.addEventListener('click', () => {
      if (state.selectedFormIdx !== null) {
        saveSelectedFormToSlot(slotIndex);
      } else {
        openMixer({ targetSlot: slotIndex });
      }
    });
  }

  return btn;
}

function makeGroupEl(group, compactTitle) {
  const wrap = document.createElement('div');
  wrap.className = 'pal-group-wrap';
  wrap.dataset.groupId = group.id;
  wrap.innerHTML = `
    <div class="pal-group-head">
      <span class="pal-group-title">${compactTitle || group.title}</span>
      ${compactTitle ? '' : `<span class="pal-group-sub">${group.subtitle}</span>`}
    </div>
    <div class="hex-row"></div>
  `;
  const row = wrap.querySelector('.hex-row');
  for (const sw of group.swatches) {
    row.appendChild(createHexButton({ swatch: sw }));
  }
  return wrap;
}

function renderPalette() {
  if (!state.palette) return;
  el.btnDeselectSwatch.classList.toggle('hidden', !state.brushSwatchId);

  el.paletteGroups.innerHTML = '';
  const byId = Object.fromEntries(state.palette.groups.map((g) => [g.id, g]));

  // Row 1: Compact pair — Warm Ground (2) + Darks & Sparks (3) side by side
  if (byId.ground && byId.accents) {
    const pair = document.createElement('div');
    pair.className = 'pal-top-pair';
    pair.appendChild(makeGroupEl(byId.ground, 'Ground'));
    pair.appendChild(makeGroupEl(byId.accents, 'Darks & Sparks'));
    el.paletteGroups.appendChild(pair);
  }

  // Row 2: Quiet Chromatic Greys (4)
  if (byId.greys) {
    el.paletteGroups.appendChild(makeGroupEl(byId.greys));
  }

  // Row 3: Light & Shadow Chord (4)
  if (byId.chord) {
    el.paletteGroups.appendChild(makeGroupEl(byId.chord));
  }

  renderCustomMixes();
}

function renderCustomMixes() {
  const filledCount = state.customMixes.filter(Boolean).length;
  el.mixesCount.textContent = `${filledCount}/${state.customMixes.length}`;
  el.btnClearMixes.classList.toggle('hidden', filledCount === 0);
  el.btnSaveMix.classList.toggle('hidden', state.selectedFormIdx === null);

  el.mixesGrid.innerHTML = '';
  const perRow = 6;
  for (let start = 0; start < state.customMixes.length; start += perRow) {
    const rowIdx = start / perRow;
    const row = document.createElement('div');
    const rowClass =
      rowIdx === 0
        ? 'hex-hc-row'
        : rowIdx % 2 === 1
        ? 'hex-hc-row stagger'
        : 'hex-hc-row even-after-stagger';
    row.className = rowClass;
    for (let i = start; i < Math.min(start + perRow, state.customMixes.length); i++) {
      row.appendChild(createHexButton({ swatch: state.customMixes[i], slotIndex: i }));
    }
    el.mixesGrid.appendChild(row);
  }
}

function describeCustomMixName(lch, num) {
  const v = valueStep(lch.L);
  const tone = v < 3.4 ? 'Dark' : v > 6.6 ? 'Light' : 'Mid';
  if (lch.C < 0.036) return `Mix ${num} · ${tone} grey`;
  const rad = (lch.H * Math.PI) / 180;
  const warmth = Math.cos(rad - (55 * Math.PI) / 180);
  const temp = warmth > 0.25 ? 'warm' : warmth < -0.25 ? 'cool' : 'muted';
  return `Mix ${num} · ${tone} ${temp}`;
}

/**
 * Captures an adjusted colour into Your Mixes:
 *  - Updates the form's existing custom mix slot in-place while refining that shape
 *  - Skips near-duplicates already in Base Palette or Your Mixes
 *  - Auto-expands by 4 spare wells (up to 16) if all 8 fill up
 */
function captureCustomMix(hex, sourceFormKey = null, { forceNew = false, targetSlot = null } = {}) {
  const lch = hexToOklch(hex);
  const lab = oklchToOklab(lch);

  if (targetSlot !== null && targetSlot >= 0 && targetSlot < state.customMixes.length) {
    const num = state.nextMixNum++;
    const created = {
      id: `mix-${Date.now()}-${num}`,
      hex,
      oklch: lch,
      role: 'mix',
      name: describeCustomMixName(lch, num),
      hint: `Val ${valueStep(lch.L).toFixed(1)} · ${chromaLabel(lch.C)}`,
      sourceFormKey,
    };
    state.customMixes[targetSlot] = created;
    renderCustomMixes();
    return created;
  }

  // Update this form's existing custom well in-place so tweaking sliders doesn't spam slots
  if (!forceNew && sourceFormKey !== null) {
    const existingIdx = state.customMixes.findIndex(
      (m) => m && m.sourceFormKey === sourceFormKey
    );
    if (existingIdx >= 0) {
      const prev = state.customMixes[existingIdx];
      const updated = {
        ...prev,
        hex,
        oklch: lch,
        hint: `Val ${valueStep(lch.L).toFixed(1)} · ${chromaLabel(lch.C)}`,
      };
      state.customMixes[existingIdx] = updated;
      renderCustomMixes();
      return updated;
    }
  }

  // Skip near-identical duplicates already present in Base Palette or Your Mixes
  if (!forceNew) {
    for (const sw of getAllSwatches()) {
      const otherLab = oklchToOklab(sw.oklch || hexToOklch(sw.hex));
      if (oklabDistance(lab, otherLab) < 0.022) return sw;
    }
  }

  let emptyIdx = state.customMixes.findIndex((m) => m === null);
  if (emptyIdx === -1) {
    if (state.customMixes.length < 36) {
      emptyIdx = state.customMixes.length;
      state.customMixes.push(null, null, null, null, null, null);
    } else {
      emptyIdx = 0;
    }
  }

  const num = state.nextMixNum++;
  const created = {
    id: `mix-${Date.now()}-${num}`,
    hex,
    oklch: lch,
    role: 'mix',
    name: describeCustomMixName(lch, num),
    hint: `Val ${valueStep(lch.L).toFixed(1)} · ${chromaLabel(lch.C)}`,
    sourceFormKey,
  };
  state.customMixes[emptyIdx] = created;
  renderCustomMixes();
  return created;
}

function saveSelectedFormToSlot(slotIndex = null) {
  if (state.selectedFormIdx === null || !state.formsData) return;
  const form = state.formsData.forms[state.selectedFormIdx];
  if (!form) return;
  const hex = getEffectiveFormHex(form);
  captureCustomMix(hex, form.key, { forceNew: slotIndex === null, targetSlot: slotIndex });
  scheduleAutosave();
}

function clearCustomMixSlot(slotIndex) {
  const existing = state.customMixes[slotIndex];
  if (!existing) return;
  if (state.brushSwatchId === existing.id) {
    state.brushSwatchId = null;
    updateModeBanner();
  }
  state.customMixes[slotIndex] = null;
  setSwatchReadout(null);
  renderCustomMixes();
  scheduleAutosave();
}

/**
 * Unambiguous swatch click behaviour:
 *  - If this swatch is ALREADY the active brush colour -> DESELECT it cleanly!
 *  - If a form is currently selected -> colour ONLY that form (do NOT arm sticky brush!)
 *  - If NO form is selected:
 *      - Warm Ground swatch -> updates the canvas ground undertone
 *      - Any other swatch -> arms explicit Colour-First Paint mode (shown clearly in top banner)
 */
function handleSwatchClick(swatch) {
  // Clicking the currently armed brush swatch deselects it
  if (state.brushSwatchId === swatch.id) {
    state.brushSwatchId = null;
    updateModeBanner();
    renderPalette();
    return;
  }

  // Exit Merge/Split if picking a colour
  if (state.editMode !== 'none') {
    state.editMode = 'none';
    state.mergeFirstKey = null;
    state.activeSplitStroke = null;
  }

  // Area-first workflow: colour ONLY the currently selected form, keep Select mode safe
  if (state.selectedFormIdx !== null && state.formsData && !state.brushSwatchId) {
    const form = state.formsData.forms[state.selectedFormIdx];
    if (form) {
      pushUndo();
      setFormFill(form.key, swatch.hex);
      updateModeBanner();
      renderPalette();
      renderStudyCanvas();
      renderInspector();
      renderValueStrip();
      renderStudioGuide();
      scheduleAutosave();
      return;
    }
  }

  // No form selected + Warm Ground -> update ground undertone
  if (swatch.role === 'ground' && state.selectedFormIdx === null && !state.brushSwatchId) {
    pushUndo();
    state.groundHex = swatch.hex;
    updateModeBanner();
    renderPalette();
    renderStudyCanvas();
    renderValueStrip();
    renderStudioGuide();
    scheduleAutosave();
    return;
  }

  // Otherwise arm explicit Colour-First Paint mode
  state.selectedFormIdx = null;
  state.brushSwatchId = swatch.id;
  updateModeBanner();
  renderPalette();
  renderStudyCanvas();
  renderInspector();
}

function handleSwatchDoubleClick(swatch) {
  // Double-clicking any swatch (even while a form is selected) arms Paint mode for multi-form filling
  state.editMode = 'none';
  state.mergeFirstKey = null;
  state.selectedFormIdx = null;
  state.brushSwatchId = swatch.id;
  updateModeBanner();
  renderPalette();
  renderStudyCanvas();
  renderInspector();
}

// ---------- Mode Banner (Merge / Split / Paint Brush) ----------

function updateModeBanner() {
  const hasEdits = state.customMerges.length > 0 || state.customSplits.length > 0;
  el.btnMergeMode.classList.toggle('active', state.editMode === 'merge');
  el.btnSplitMode.classList.toggle('active', state.editMode === 'split');

  const brush = getBrushSwatch();
  const isPaint = state.editMode === 'none' && brush !== null;
  const visible = state.editMode !== 'none' || isPaint;

  el.modeBanner.classList.toggle('hidden', !visible);
  el.modeBanner.classList.toggle('paint-active', isPaint);
  el.studyCanvas.classList.toggle(
    'cursor-crosshair',
    state.editMode === 'split' || isPaint
  );

  if (state.editMode === 'merge') {
    el.modeSwatch.classList.add('hidden');
    el.btnResetEdits.classList.toggle('hidden', !hasEdits);
    el.btnExitMode.textContent = 'Done (Esc)';
    el.modeBannerText.textContent =
      state.mergeFirstKey === null
        ? 'Merge mode: click a first form, then click a second form to combine them.'
        : 'First form picked — now click a second form to merge them together.';
  } else if (state.editMode === 'split') {
    el.modeSwatch.classList.add('hidden');
    el.btnResetEdits.classList.toggle('hidden', !hasEdits);
    el.btnExitMode.textContent = 'Done (Esc)';
    el.modeBannerText.textContent =
      'Split mode: drag a line across any form to cut it into two shapes.';
  } else if (isPaint) {
    el.modeSwatch.style.background = brush.hex;
    el.modeSwatch.classList.remove('hidden');
    el.btnResetEdits.classList.add('hidden');
    el.btnExitMode.textContent = '× Deselect colour (Esc)';
    el.modeBannerText.textContent = `Painting with ${brush.name} — click forms to fill. Click swatch again or press Esc to return to Select mode.`;
  }
}

function exitAllModes() {
  let changed = false;
  if (state.mixerOpen) {
    closeMixer();
    changed = true;
  }
  if (state.critiqueOpen) {
    setCritiqueOpen(false);
    changed = true;
  }
  if (state.brushSwatchId !== null) {
    state.brushSwatchId = null;
    changed = true;
  }
  if (state.editMode !== 'none') {
    state.editMode = 'none';
    state.mergeFirstKey = null;
    state.activeSplitStroke = null;
    changed = true;
  }
  if (!changed && state.selectedFormIdx !== null) {
    state.selectedFormIdx = null;
    changed = true;
  }
  if (changed) {
    updateModeBanner();
    renderPalette();
    renderStudyCanvas();
    renderInspector();
  }
}

// ---------- Form Fill & Undo Helpers ----------

function pushUndo() {
  const snapshot = {
    groundHex: state.groundHex,
    fills: new Map(
      [...state.formFills.entries()].map(([k, v]) => [
        k,
        { ...v, oklch: { ...v.oklch }, baseOklch: { ...v.baseOklch } },
      ])
    ),
  };
  state.undoStack.push(snapshot);
  if (state.undoStack.length > 40) state.undoStack.shift();
  el.btnUndo.disabled = state.undoStack.length === 0;
}

function undo() {
  const snap = state.undoStack.pop();
  if (!snap) return;
  state.groundHex = snap.groundHex;
  state.formFills = snap.fills;
  el.btnUndo.disabled = state.undoStack.length === 0;
  renderAll();
  scheduleAutosave();
}

function setFormFill(key, hex) {
  const lch = hexToOklch(hex);
  state.formFills.set(key, {
    hex,
    oklch: { ...lch },
    baseOklch: { ...lch },
    tempShift: 0,
  });
}

function getEffectiveFormHex(form) {
  const fill = state.formFills.get(form.key);
  return fill ? fill.hex : state.groundHex;
}

// ---------- Canvas Rendering ----------

function syncStageEmptyState() {
  const hasPhoto = Boolean(state.photoImg && state.formsData);
  el.stage.classList.toggle('no-photo', !hasPhoto);
  el.studioEmptyCard.classList.toggle('hidden', hasPhoto);
  el.studyWrap.hidden = !hasPhoto;
  el.refWrap.hidden = !hasPhoto || !state.sideBySide;

  if (el.photoStatusName) {
    el.photoStatusName.textContent = hasPhoto
      ? state.photoName || 'Loaded photo'
      : 'Drop, paste (⌘V), or upload a photo';
    el.photoStatusName.classList.toggle('has-photo', hasPhoto);
    el.photoStatusName.classList.toggle('muted', !hasPhoto);
  }

  if (el.btnEmptyWorks) {
    const showWorksBtn = Boolean(state.authUser && state.studies.length > 0);
    el.btnEmptyWorks.classList.toggle('hidden', !showWorksBtn);
    if (showWorksBtn) {
      el.btnEmptyWorks.textContent = `Open My Works (${state.studies.length})`;
    }
  }
}

function renderAll() {
  syncStageEmptyState();
  renderRefCanvas();
  renderStudyCanvas();
  renderPalette();
  renderInspector();
  renderValueStrip();
  renderStudioGuide();
  updateModeBanner();
  el.btnUndo.disabled = state.undoStack.length === 0;
}

function renderRefCanvas() {
  el.refWrap.hidden = !state.sideBySide || !state.photoWorkData;
  if (!state.sideBySide || !state.photoWorkData) return;

  const { width, height } = state.photoWorkData;
  const c = el.refCanvas;
  if (c.width !== width || c.height !== height) {
    c.width = width;
    c.height = height;
  }
  const ctx = c.getContext('2d');
  if (state.squintBW && state.photoGrayCanvas) {
    ctx.drawImage(state.photoGrayCanvas, 0, 0);
  } else {
    ctx.putImageData(state.photoWorkData, 0, 0);
  }
}

function renderStudyCanvas() {
  if (!state.formsData || !state.photoWorkData) return;
  const { width: w, height: h, labelMap, borderMask, forms } = state.formsData;
  const c = el.studyCanvas;
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const ctx = c.getContext('2d');

  const formRgb = forms.map((f) => {
    const hex = getEffectiveFormHex(f);
    if (state.squintBW) {
      const { L } = hexToOklch(hex);
      return oklabToRgb(L, 0, 0);
    }
    return hexToRgb(hex);
  });

  const imgOut = ctx.createImageData(w, h);
  const out = imgOut.data;
  const showBorders = state.showOutlines && !state.peekPhoto && state.photoFade < 92;

  for (let i = 0; i < w * h; i++) {
    const fi = labelMap[i];
    const rgb = formRgb[fi];
    const p = i * 4;
    let r = rgb.r;
    let g = rgb.g;
    let b = rgb.b;

    if (showBorders && borderMask[i]) {
      const lum = r * 0.3 + g * 0.59 + b * 0.11;
      const delta = lum > 110 ? -36 : 36;
      r = clamp(r + delta, 0, 255);
      g = clamp(g + delta, 0, 255);
      b = clamp(b + delta, 0, 255);
    }

    out[p] = r;
    out[p + 1] = g;
    out[p + 2] = b;
    out[p + 3] = 255;
  }

  ctx.putImageData(imgOut, 0, 0);

  const fadeAlpha = state.peekPhoto ? 1 : state.photoFade / 100;
  if (fadeAlpha > 0) {
    ctx.save();
    ctx.globalAlpha = fadeAlpha;
    if (state.squintBW && state.photoGrayCanvas) {
      ctx.drawImage(state.photoGrayCanvas, 0, 0);
    } else {
      const tmp = document.createElement('canvas');
      tmp.width = w;
      tmp.height = h;
      tmp.getContext('2d').putImageData(state.photoWorkData, 0, 0);
      ctx.drawImage(tmp, 0, 0);
    }
    ctx.restore();
  }

  if (!state.peekPhoto) {
    // Warm-gold spotlight when hovering a Studio Guide cue or Critique check
    if (state.guideHighlightKeys.size > 0) {
      for (let idx = 0; idx < forms.length; idx++) {
        if (state.guideHighlightKeys.has(forms[idx].key)) {
          drawFormSpotlight(ctx, labelMap, w, h, idx);
        }
      }
    }
    if (state.hoveredFormIdx !== null && state.hoveredFormIdx !== state.selectedFormIdx) {
      drawFormContour(ctx, labelMap, w, h, state.hoveredFormIdx, 'rgba(255,255,255,0.45)');
    }
    if (state.selectedFormIdx !== null) {
      drawFormContour(ctx, labelMap, w, h, state.selectedFormIdx, 'rgba(255,255,255,0.92)');
    }
    if (state.editMode === 'merge' && state.mergeFirstKey !== null) {
      const firstIdx = forms.findIndex((f) => f.key === state.mergeFirstKey);
      if (firstIdx >= 0) {
        drawFormContour(ctx, labelMap, w, h, firstIdx, '#e6a87c');
      }
    }
  }

  // Live dashed cut line while dragging in Split mode
  if (state.activeSplitStroke && state.activeSplitStroke.length > 1) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(state.activeSplitStroke[0].x, state.activeSplitStroke[0].y);
    for (let i = 1; i < state.activeSplitStroke.length; i++) {
      ctx.lineTo(state.activeSplitStroke[i].x, state.activeSplitStroke[i].y);
    }
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.restore();
  }

  if (showBorders) {
    ctx.save();
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let idx = 0; idx < forms.length; idx++) {
      const f = forms[idx];
      if (f.areaPct < 1.0) continue;
      const isSelected = idx === state.selectedFormIdx;
      const isFilled = state.formFills.has(f.key);
      const fillHex = getEffectiveFormHex(f);
      const txtCol = contrastTextColor(fillHex);

      ctx.beginPath();
      ctx.arc(f.cx, f.cy, isSelected ? 9 : 7.5, 0, Math.PI * 2);
      ctx.fillStyle = isSelected
        ? '#ffffff'
        : isFilled
        ? 'rgba(24, 25, 28, 0.35)'
        : 'rgba(24, 25, 28, 0.22)';
      ctx.fill();

      ctx.fillStyle = isSelected ? '#1a1b1e' : isFilled ? '#f4f4f6' : txtCol;
      ctx.fillText(String(idx + 1), f.cx, f.cy + 0.5);
    }
    ctx.restore();
  }

  const filledCount = forms.filter((f) => state.formFills.has(f.key)).length;
  el.studyTag.textContent = state.peekPhoto
    ? `Peeking Reference Photo (${state.photoName})`
    : `${state.photoName} · ${filledCount}/${forms.length} forms coloured${
        state.squintBW ? ' · Squint B&W' : ''
      }`;
}

function drawFormSpotlight(ctx, labelMap, w, h, targetIdx) {
  ctx.save();
  ctx.fillStyle = 'rgba(243, 193, 140, 0.22)';
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      if (labelMap[rowOff + x] === targetIdx) {
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }
  ctx.restore();
  drawFormContour(ctx, labelMap, w, h, targetIdx, '#f3c18c');
}

function drawFormContour(ctx, labelMap, w, h, targetIdx, strokeStyle) {
  ctx.save();
  ctx.fillStyle = strokeStyle;
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const i = rowOff + x;
      if (labelMap[i] !== targetIdx) continue;
      const isEdge =
        x === 0 ||
        x === w - 1 ||
        y === 0 ||
        y === h - 1 ||
        labelMap[i - 1] !== targetIdx ||
        labelMap[i + 1] !== targetIdx ||
        labelMap[i - w] !== targetIdx ||
        labelMap[i + w] !== targetIdx;
      if (isEdge) {
        ctx.fillRect(x, y, 1.5, 1.5);
      }
    }
  }
  ctx.restore();
}

// ---------- Selected Form Inspector ----------

function renderInspector() {
  if (state.selectedFormIdx === null || !state.formsData) {
    el.inspectorTitle.textContent = 'Selected Form';
    el.btnClearForm.hidden = true;
    el.btnDeselectForm.hidden = true;
    el.inspectorEmpty.classList.remove('hidden');
    el.inspectorActive.classList.add('hidden');
    return;
  }

  const form = state.formsData.forms[state.selectedFormIdx];
  if (!form) return;

  const name = form.autoName;
  const fill = state.formFills.get(form.key);
  const curHex = fill ? fill.hex : state.groundHex;
  const curLch = fill ? fill.oklch : hexToOklch(state.groundHex);

  el.inspectorTitle.textContent = `Form ${state.selectedFormIdx + 1} · ${name}`;
  el.btnClearForm.hidden = !fill;
  el.btnDeselectForm.hidden = false;
  el.inspectorEmpty.classList.add('hidden');
  el.inspectorActive.classList.remove('hidden');

  el.chipPhoto.style.background = form.photoHex;
  el.chipPhotoMeta.textContent = `Val ${valueStep(form.photoL).toFixed(1)} · ${form.areaPct}% area`;

  el.chipPainted.style.background = curHex;
  el.chipPaintedLabel.textContent = fill ? 'Your colour' : 'Blank (Ground)';
  el.chipPaintedMeta.textContent = `Val ${valueStep(curLch.L).toFixed(1)} · ${chromaLabel(curLch.C)}`;

  el.crushedPill.classList.toggle('hidden', !form.isCrushedDark);
  el.markerPhoto.style.left = `${clamp(form.photoL * 100, 3, 97)}%`;
  el.markerPainted.style.left = `${clamp(curLch.L * 100, 3, 97)}%`;
  el.rulerCaption.textContent = describeFormValueComparison(form.photoL, curLch.L);
  el.btnLiftVal.hidden = !form.isCrushedDark;

  el.sliderL.value = Math.round(curLch.L * 100);
  el.sliderC.value = Math.round(curLch.C * 1000);
  el.sliderTemp.value = Math.round((fill?.tempShift || 0) * 100);
  el.sliderH.value = Math.round(curLch.H || 0);

  el.valL.textContent = `${valueStep(curLch.L).toFixed(1)} / 9 (${valueLabel(curLch.L)})`;
  el.valC.textContent = chromaLabel(curLch.C);
  const tVal = Math.round((fill?.tempShift || 0) * 100);
  el.valTemp.textContent = tVal === 0 ? 'Neutral' : tVal > 0 ? `+${tVal} Warmer` : `${tVal} Cooler`;
  el.valH.textContent = `${Math.round(curLch.H || 0)}°`;

  el.sliderL.style.background = `linear-gradient(90deg, ${oklchToHex(0.14, curLch.C, curLch.H)}, ${oklchToHex(
    0.55,
    curLch.C,
    curLch.H
  )}, ${oklchToHex(0.92, curLch.C, curLch.H)})`;

  el.sliderC.style.background = `linear-gradient(90deg, ${oklchToHex(curLch.L, 0, curLch.H)}, ${oklchToHex(
    curLch.L,
    0.055,
    curLch.H
  )} 25%, ${oklchToHex(curLch.L, 0.16, curLch.H)} 75%, ${oklchToHex(curLch.L, 0.22, curLch.H)})`;

  const hueStops = [];
  const hueC = Math.max(curLch.C, 0.08);
  const hueL = clamp(curLch.L, 0.42, 0.78);
  for (let deg = 0; deg <= 360; deg += 45) {
    hueStops.push(`${oklchToHex(hueL, hueC, deg)} ${(deg / 360) * 100}%`);
  }
  el.sliderH.style.background = `linear-gradient(90deg, ${hueStops.join(', ')})`;

  if (form.isCrushedDark) {
    el.formCoachNote.textContent =
      'Camera shadows here are crushed dark. Try lifting this form into a mid-dark cool shadow or quiet chromatic grey rather than painting black.';
    el.formCoachNote.classList.remove('hidden');
  } else {
    el.formCoachNote.classList.add('hidden');
  }
}

// ---------- Value Compression Strip ----------

function renderBar(container, numsEl, split) {
  if (!split) return;
  container.innerHTML = `
    <span class="seg-dark" style="width:${split.darkPct}%" title="Dark: ${split.darkPct}%"></span>
    <span class="seg-mid" style="width:${split.midPct}%" title="Mid-tone: ${split.midPct}%"></span>
    <span class="seg-light" style="width:${split.lightPct}%" title="Light: ${split.lightPct}%"></span>
  `;
  numsEl.textContent = `${split.darkPct}D · ${split.midPct}M · ${split.lightPct}L`;
}

function renderValueStrip() {
  if (state.hierarchy?.photoStats) {
    renderBar(el.vsPhoto, el.vsPhotoNums, state.hierarchy.photoStats);
  } else {
    el.vsPhoto.innerHTML = '';
    el.vsPhotoNums.textContent = '—';
  }
  if (state.styleProfile?.valueSplit) {
    renderBar(el.vsStyle, el.vsStyleNums, state.styleProfile.valueSplit);
  }
  if (state.formsData) {
    let dark = 0,
      mid = 0,
      light = 0,
      total = 0;
    for (const f of state.formsData.forms) {
      const hex = getEffectiveFormHex(f);
      const { L } = hexToOklch(hex);
      total += f.count;
      if (L < 0.36) dark += f.count;
      else if (L < 0.78) mid += f.count;
      else light += f.count;
    }
    if (total > 0) {
      renderBar(el.vsStudy, el.vsStudyNums, {
        darkPct: Math.round((dark / total) * 100),
        midPct: Math.round((mid / total) * 100),
        lightPct: Math.round((light / total) * 100),
      });
    }
  } else {
    el.vsStudy.innerHTML = '';
    el.vsStudyNums.textContent = '—';
  }
}

// ---------- Canvas Coordinates & Interactions ----------

function getCanvasPoint(evt) {
  if (!state.formsData) return null;
  const rect = el.studyCanvas.getBoundingClientRect();
  const x = clamp(
    Math.floor(((evt.clientX - rect.left) / rect.width) * state.formsData.width),
    0,
    state.formsData.width - 1
  );
  const y = clamp(
    Math.floor(((evt.clientY - rect.top) / rect.height) * state.formsData.height),
    0,
    state.formsData.height - 1
  );
  return { x, y };
}

function getCanvasFormAtEvent(evt) {
  if (!state.formsData) return null;
  const rect = el.studyCanvas.getBoundingClientRect();
  const x = Math.floor(((evt.clientX - rect.left) / rect.width) * state.formsData.width);
  const y = Math.floor(((evt.clientY - rect.top) / rect.height) * state.formsData.height);
  if (x < 0 || x >= state.formsData.width || y < 0 || y >= state.formsData.height) return null;
  return state.formsData.labelMap[y * state.formsData.width + x];
}

function handleCanvasClick(evt) {
  if (state.editMode === 'split') return; // handled by pointer drag
  const fi = getCanvasFormAtEvent(evt);
  if (fi === null) return;
  const form = state.formsData.forms[fi];
  if (!form) return;

  // Merge mode or Shift+click quick merge
  if (state.editMode === 'merge' || evt.shiftKey) {
    if (state.mergeFirstKey === null) {
      state.mergeFirstKey = form.key;
      state.selectedFormIdx = fi;
      updateModeBanner();
      renderStudyCanvas();
      renderInspector();
    } else if (state.mergeFirstKey === form.key) {
      state.mergeFirstKey = null;
      updateModeBanner();
      renderStudyCanvas();
    } else {
      state.customMerges.push([state.mergeFirstKey, form.key]);
      state.mergeFirstKey = null;
      rebuildForms();
      renderAll();
      scheduleAutosave();
    }
    return;
  }

  // Explicit Colour-First Paint Mode (banner visibly armed)
  const brush = getBrushSwatch();
  if (brush) {
    pushUndo();
    setFormFill(form.key, brush.hex);
    renderStudyCanvas();
    renderValueStrip();
    renderStudioGuide();
    scheduleAutosave();
    return;
  }

  // Default Safe Select Mode: clicking a form ONLY selects/inspects it, NEVER paints by accident!
  state.selectedFormIdx = fi;
  renderPalette();
  renderStudyCanvas();
  renderInspector();
}

// ---------- Slider Live Nudging ----------

let sliderUndoArmed = false;

function ensureFormFillForEdit() {
  if (state.selectedFormIdx === null || !state.formsData) return null;
  const form = state.formsData.forms[state.selectedFormIdx];
  if (!form) return null;
  if (!sliderUndoArmed) {
    pushUndo();
    sliderUndoArmed = true;
  }
  if (!state.formFills.has(form.key)) {
    setFormFill(form.key, state.groundHex);
  }
  return { form, fill: state.formFills.get(form.key) };
}

function applyDirectLchSlider() {
  const ctx = ensureFormFillForEdit();
  if (!ctx) return;
  const L = Number(el.sliderL.value) / 100;
  const C = Number(el.sliderC.value) / 1000;
  const H = Number(el.sliderH.value);
  const hex = oklchToHex(L, C, H);
  const lch = hexToOklch(hex);
  ctx.fill.hex = hex;
  ctx.fill.oklch = lch;
  ctx.fill.baseOklch = { ...lch };
  ctx.fill.tempShift = 0;
  renderStudyCanvas();
  renderInspector();
  renderValueStrip();
  renderStudioGuide();
}

function applyTempSlider() {
  const ctx = ensureFormFillForEdit();
  if (!ctx) return;
  const temp = Number(el.sliderTemp.value) / 100;
  const res = nudgeOklch(ctx.fill.baseOklch, { temp });
  ctx.fill.hex = res.hex;
  ctx.fill.oklch = res.oklch;
  ctx.fill.tempShift = temp;
  renderStudyCanvas();
  renderInspector();
  renderValueStrip();
  renderStudioGuide();
}

// ---------- Studio Guide, Live Critique & Contextual Info ----------

const GUIDE_VIS_KEY = 'colour-eye-guide-visible';

function setGuideBarVisible(visible) {
  state.guideBarVisible = visible;
  el.guideBar.classList.toggle('hidden', !visible);
  el.btnGuideToggle.classList.toggle('active', visible || state.critiqueOpen);
  el.toggleGuideBar.checked = visible;
  try {
    localStorage.setItem(GUIDE_VIS_KEY, String(visible));
  } catch {
    // ignore
  }
}

function setCritiqueOpen(open) {
  if (open && state.mixerOpen) closeMixer();
  state.critiqueOpen = open;
  el.critiquePopover.classList.toggle('hidden', !open);
  el.btnCritiquePopover.classList.toggle('open', open);
  el.btnGuideToggle.classList.toggle('active', state.guideBarVisible || open);
  if (!open && state.guideHighlightKeys.size > 0) {
    state.guideHighlightKeys.clear();
    renderStudyCanvas();
  }
}

function setGuideHighlights(keys) {
  const next = new Set(keys || []);
  const same =
    next.size === state.guideHighlightKeys.size &&
    [...next].every((k) => state.guideHighlightKeys.has(k));
  if (same) return;
  state.guideHighlightKeys = next;
  renderStudyCanvas();
}

function expandSectionIfCollapsed(sectionId) {
  const sec = document.querySelector(`.section.collapsible[data-section-id="${sectionId}"]`);
  if (!sec || !sec.classList.contains('collapsed')) return;
  sec.querySelector('.section-toggle')?.click();
}

function pulseSpotlight({ paletteGroup = null, sliderHint = null } = {}) {
  clearTimeout(state.spotlightTimer);
  document.querySelectorAll('.spotlight').forEach((n) => n.classList.remove('spotlight'));

  if (paletteGroup) {
    expandSectionIfCollapsed('base-palette');
    const grp = el.paletteGroups.querySelector(`.pal-group-wrap[data-group-id="${paletteGroup}"]`);
    if (grp) {
      grp.classList.add('spotlight');
      grp.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }
  if (sliderHint) {
    expandSectionIfCollapsed('selected-form');
    const row = document.querySelector(`.nudge-row[data-slider-row="${sliderHint}"]`);
    if (row) {
      row.classList.add('spotlight');
      row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  state.spotlightTimer = setTimeout(() => {
    document.querySelectorAll('.spotlight').forEach((n) => n.classList.remove('spotlight'));
  }, 2600);
}

function focusGuidedTarget({ formKeys = [], paletteGroup = null, sliderHint = null } = {}) {
  if (!state.formsData) return;
  state.editMode = 'none';
  state.mergeFirstKey = null;
  state.brushSwatchId = null;

  if (formKeys.length > 0) {
    const idx = state.formsData.forms.findIndex((f) => f.key === formKeys[0]);
    if (idx >= 0) {
      state.selectedFormIdx = idx;
    }
  }

  setCritiqueOpen(false);
  state.guideHighlightKeys.clear();
  updateModeBanner();
  renderPalette();
  renderStudyCanvas();
  renderInspector();
  pulseSpotlight({ paletteGroup, sliderHint });
}

function renderMiniSwatchesHtml(swatches) {
  if (!swatches || swatches.length === 0) return '';
  return swatches
    .map(
      (s, i) =>
        `${i > 0 ? `<span class="muted">${s.sep || '→'}</span>` : ''}<span class="mini-swatch-pair"><span class="mini-swatch" style="background:${s.hex}"></span><span>${s.label}</span></span>`
    )
    .join('');
}

function renderStudioGuide() {
  if (!state.formsData) return;
  const analysis = analyzeStudy({
    formsData: state.formsData,
    formFills: state.formFills,
    groundHex: state.groundHex,
    styleProfile: state.styleProfile,
    mood: state.mood,
    showOutlines: state.showOutlines,
    squintBW: state.squintBW,
  });
  state.studioAnalysis = analysis;

  // Update slim Guide Bar
  const cue = analysis.nextCue;
  if (cue) {
    el.guideStagePill.textContent = cue.badge;
    el.guideStagePill.classList.toggle('stage-good', cue.stage === 'done' || cue.stage === 'squint');
    el.guideText.textContent = cue.text;
    el.guideText.title = cue.text;

    if (cue.swatches && cue.swatches.length) {
      el.guideSwatches.innerHTML = renderMiniSwatchesHtml(cue.swatches);
      el.guideSwatches.classList.remove('hidden');
    } else {
      el.guideSwatches.classList.add('hidden');
    }

    if (cue.actionLabel) {
      el.btnGuideAction.textContent = cue.actionLabel;
      el.btnGuideAction.classList.remove('hidden');
    } else {
      el.btnGuideAction.classList.add('hidden');
    }
  }

  // Update Critique button label & status dot
  if (analysis.nudgeCount > 0) {
    el.critiqueBtnLabel.textContent =
      analysis.goodCount > 0
        ? `${analysis.goodCount} ✓ · ${analysis.nudgeCount} nudge${analysis.nudgeCount > 1 ? 's' : ''}`
        : `${analysis.nudgeCount} nudge${analysis.nudgeCount > 1 ? 's' : ''}`;
    el.btnCritiquePopover.classList.add('has-nudges');
  } else if (analysis.goodCount > 0) {
    el.critiqueBtnLabel.textContent = `${analysis.goodCount} ✓ good`;
    el.btnCritiquePopover.classList.remove('has-nudges');
  } else {
    el.critiqueBtnLabel.textContent = 'Critique';
    el.btnCritiquePopover.classList.remove('has-nudges');
  }

  // Update Critique Popover contents
  el.critiqueSubtitle.textContent = `${analysis.filledAreaPct}% of canvas blocked in · hover any item to spotlight on canvas`;
  el.btnSquintTest.textContent =
    state.squintBW && !state.showOutlines
      ? 'Exit Squint Test (show colour + outlines)'
      : 'Test: Squint B&W + No Outlines';

  el.critiqueList.innerHTML = '';
  for (const chk of analysis.checks) {
    const item = document.createElement('div');
    const hasTarget = Boolean(chk.formKeys && chk.formKeys.length > 0);
    item.className = `critique-item status-${chk.status}${hasTarget ? ' clickable' : ''}`;
    const icon = chk.status === 'good' ? '✓' : chk.status === 'nudge' ? '●' : '○';
    const cta =
      chk.status === 'nudge' && hasTarget
        ? chk.sliderHint === 'L'
          ? 'Focus · Value →'
          : chk.sliderHint === 'C'
          ? 'Focus · Chroma →'
          : chk.sliderHint === 'temp'
          ? 'Focus · Warm/Cool →'
          : 'Focus shape →'
        : '';

    item.innerHTML = `
      <span class="critique-icon" aria-hidden="true">${icon}</span>
      <div class="critique-body">
        <div class="critique-title-row">
          <span class="critique-title">${chk.title}</span>
          ${cta ? `<span class="critique-cta">${cta}</span>` : ''}
        </div>
        <div class="critique-desc">${chk.summary}</div>
        ${
          chk.swatches && chk.swatches.length
            ? `<div class="critique-swatches">${renderMiniSwatchesHtml(chk.swatches)}</div>`
            : ''
        }
      </div>
    `;

    if (hasTarget) {
      item.addEventListener('mouseenter', () => setGuideHighlights(chk.formKeys));
      item.addEventListener('mouseleave', () => setGuideHighlights([]));
      item.addEventListener('click', () => {
        focusGuidedTarget({
          formKeys: chk.formKeys,
          sliderHint: chk.sliderHint || null,
        });
      });
    }
    el.critiqueList.appendChild(item);
  }
}

// ---------- Visual OKLCH Colour Picker & Two-Swatch Mixer ----------

const MIXER_MAX_C = 0.22;
const MIXER_MIN_L = 0.08;
const MIXER_MAX_L = 0.96;

function openMixer({ targetSlot = null } = {}) {
  setCritiqueOpen(false);
  state.mixerOpen = true;
  state.mixerTargetSlot = targetSlot;

  // Seed picker from selected form (if any) or a calm mid-tone
  if (state.selectedFormIdx !== null && state.formsData) {
    const f = state.formsData.forms[state.selectedFormIdx];
    const hex = f ? getEffectiveFormHex(f) : state.groundHex;
    state.mixerLch = hexToOklch(hex);
  } else if (state.palette) {
    const chord = state.palette.groups.find((g) => g.id === 'chord')?.swatches || [];
    state.blendA = chord[0]?.hex || state.groundHex;
    state.blendB = chord[2]?.hex || '#6a84a8';
  }

  el.mixerTitle.textContent =
    targetSlot !== null ? `Mix Colour for Well ${targetSlot + 1}` : 'Mix New Colour';
  el.mixerPopover.classList.remove('hidden');
  renderMixer();
}

function closeMixer() {
  state.mixerOpen = false;
  state.mixerTargetSlot = null;
  el.mixerPopover.classList.add('hidden');
}

function getMixerHex() {
  const { L, C, H } = state.mixerLch;
  return oklchToHex(L, C, H);
}

function blendTwoHexInOklab(hexA, hexB, ratio) {
  const a = oklchToOklab(hexToOklch(hexA));
  const b = oklchToOklab(hexToOklch(hexB));
  const t = clamp(ratio, 0, 1);
  const L = a.L + (b.L - a.L) * t;
  const la = a.a + (b.a - a.a) * t;
  const lb = a.b + (b.b - a.b) * t;
  const rgb = oklabToRgb(L, la, lb);
  const hex =
    '#' +
    [rgb.r, rgb.g, rgb.b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
  return { hex, oklch: hexToOklch(hex) };
}

function renderMixerPlane() {
  const c = el.mixerPlane;
  const w = c.width;
  const h = c.height;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  const out = img.data;
  const H = state.mixerLch.H || 0;
  const rad = (H * Math.PI) / 180;
  const cosH = Math.cos(rad);
  const sinH = Math.sin(rad);

  for (let y = 0; y < h; y++) {
    const L = MIXER_MAX_L - (y / (h - 1)) * (MIXER_MAX_L - MIXER_MIN_L);
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x++) {
      const C = (x / (w - 1)) * MIXER_MAX_C;
      const rgb = oklabToRgb(L, C * cosH, C * sinH);
      const p = rowOff + x * 4;
      out[p] = rgb.r;
      out[p + 1] = rgb.g;
      out[p + 2] = rgb.b;
      out[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Dashed guide marking the quiet-chromatic-grey zone (C = 0.044)
  const quietX = Math.round((0.044 / MIXER_MAX_C) * (w - 1));
  ctx.save();
  ctx.strokeStyle = 'rgba(243, 215, 198, 0.5)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(quietX + 0.5, 0);
  ctx.lineTo(quietX + 0.5, h);
  ctx.stroke();
  ctx.restore();

  // Reticle at current (C, L)
  const rx = clamp((state.mixerLch.C / MIXER_MAX_C) * (w - 1), 6, w - 7);
  const ry = clamp(
    ((MIXER_MAX_L - state.mixerLch.L) / (MIXER_MAX_L - MIXER_MIN_L)) * (h - 1),
    6,
    h - 7
  );
  ctx.save();
  ctx.beginPath();
  ctx.arc(rx, ry, 6.5, 0, Math.PI * 2);
  ctx.strokeStyle = '#18191c';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.restore();
}

function renderMixer() {
  const hex = getMixerHex();
  const { L, C, H } = state.mixerLch;

  renderMixerPlane();

  el.mixerH.value = Math.round(H || 0);
  el.mixerHVal.textContent = `${Math.round(H || 0)}°`;
  const hueStops = [];
  for (let deg = 0; deg <= 360; deg += 45) {
    hueStops.push(`${oklchToHex(0.68, 0.13, deg)} ${(deg / 360) * 100}%`);
  }
  el.mixerH.style.background = `linear-gradient(90deg, ${hueStops.join(', ')})`;

  // Blender wells & gradient
  el.blendDotA.style.background = state.blendA;
  el.blendDotB.style.background = state.blendB;
  el.blendWellA.classList.toggle('active', state.activeBlendSlot === 'a');
  el.blendWellB.classList.toggle('active', state.activeBlendSlot === 'b');
  const midBlend = blendTwoHexInOklab(state.blendA, state.blendB, 0.5).hex;
  el.blenderRatio.style.background = `linear-gradient(90deg, ${state.blendA} 0%, ${midBlend} 50%, ${state.blendB} 100%)`;

  // Quick swatch chips for A/B picking
  el.blenderSwatches.innerHTML = '';
  for (const sw of getAllSwatches()) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'blend-chip';
    chip.style.background = sw.hex;
    chip.title = `${sw.name} — set as colour ${state.activeBlendSlot.toUpperCase()}`;
    chip.addEventListener('click', () => {
      if (state.activeBlendSlot === 'a') state.blendA = sw.hex;
      else state.blendB = sw.hex;
      const t = Number(el.blenderRatio.value) / 100;
      state.mixerLch = blendTwoHexInOklab(state.blendA, state.blendB, t).oklch;
      renderMixer();
    });
    el.blenderSwatches.appendChild(chip);
  }

  // Preview hexagon & metadata
  el.mixerPreviewHex.innerHTML = `
    <svg viewBox="0 0 100 108" aria-hidden="true">
      <polygon points="50,3 95,29 95,79 50,105 5,79 5,29" fill="${hex}" stroke="rgba(255,255,255,0.28)" stroke-width="3" />
    </svg>
  `;
  el.mixerPreviewVal.textContent = `Val ${valueStep(L).toFixed(1)} / 9 · ${valueLabel(L)}`;
  el.mixerPreviewDesc.textContent = `${chromaLabel(C)} · ${hex}`;

  el.btnMixerApply.classList.toggle('hidden', state.selectedFormIdx === null);
}

function pickFromMixerPlane(evt) {
  const rect = el.mixerPlane.getBoundingClientRect();
  const nx = clamp((evt.clientX - rect.left) / rect.width, 0, 1);
  const ny = clamp((evt.clientY - rect.top) / rect.height, 0, 1);
  state.mixerLch = {
    L: MIXER_MAX_L - ny * (MIXER_MAX_L - MIXER_MIN_L),
    C: nx * MIXER_MAX_C,
    H: state.mixerLch.H || 0,
  };
  renderMixer();
}

function initInfoPopovers() {
  const pop = el.infoPopover;
  let activeBtn = null;

  const showTip = (btn) => {
    const tip = btn.dataset.tip;
    if (!tip) return;
    if (activeBtn) activeBtn.classList.remove('active');
    activeBtn = btn;
    btn.classList.add('active');
    pop.textContent = tip;
    pop.classList.remove('hidden');

    const br = btn.getBoundingClientRect();
    const pw = pop.offsetWidth || 240;
    const ph = pop.offsetHeight || 60;
    const left = clamp(br.left + br.width / 2 - pw / 2, 10, window.innerWidth - pw - 10);
    const top = br.top - ph - 8 > 8 ? br.top - ph - 8 : br.bottom + 8;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  };

  const hideTip = () => {
    if (activeBtn) activeBtn.classList.remove('active');
    activeBtn = null;
    pop.classList.add('hidden');
  };

  document.querySelectorAll('.info-btn[data-tip]').forEach((btn) => {
    btn.addEventListener('mouseenter', () => showTip(btn));
    btn.addEventListener('mouseleave', hideTip);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (activeBtn === btn) hideTip();
      else showTip(btn);
    });
  });

  document.addEventListener('click', (e) => {
    if (activeBtn && !e.target.closest('.info-btn')) hideTip();
  });
}

// ---------- Auth, Autosave & My Works Gallery ----------

function setSaveStatus(label, kind = '') {
  if (!state.authUser) {
    el.saveStatusPill.classList.add('hidden');
    return;
  }
  el.saveStatusPill.textContent = label;
  el.saveStatusPill.className = `save-pill ${kind}`.trim();
}

function renderAuthUI() {
  const signedIn = Boolean(state.authUser);
  el.accountSignedOut.classList.toggle('hidden', signedIn);
  el.accountSignedIn.classList.toggle('hidden', !signedIn);
  el.studyTitleInput.classList.toggle('hidden', !signedIn);
  el.saveStatusPill.classList.toggle('hidden', !signedIn);

  if (signedIn) {
    el.userName.textContent = state.authUser.name || state.authUser.email;
    if (state.authUser.avatar_url) {
      el.userAvatar.src = state.authUser.avatar_url;
      el.userAvatar.classList.remove('hidden');
    } else {
      el.userAvatar.classList.add('hidden');
    }
    el.worksCountBadge.textContent = state.studies.length ? `(${state.studies.length})` : '';
  }

  // Show helpful one-line notice if OAuth redirect returned an error
  const params = new URLSearchParams(window.location.search);
  const authErr = params.get('auth_error');
  if (authErr && !signedIn) {
    const msgs = {
      not_configured: 'Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env, then restart uvicorn.',
      oauth_failed: 'Google sign-in was cancelled or failed. Try again.',
      missing_profile: 'Google did not return an email/profile for this account.',
    };
    el.authNotice.textContent = msgs[authErr] || 'Sign-in could not be completed.';
    el.authNotice.classList.remove('hidden');
    window.history.replaceState({}, '', '/');
  } else {
    el.authNotice.classList.add('hidden');
  }
}

function renderStudyThumbnailDataUrl() {
  if (!state.formsData) return null;
  const { width: w, height: h, labelMap, forms } = state.formsData;
  const scale = Math.min(1, 260 / Math.max(w, h));
  const tw = Math.max(24, Math.round(w * scale));
  const th = Math.max(24, Math.round(h * scale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = w;
  srcCanvas.height = h;
  const sctx = srcCanvas.getContext('2d');
  const img = sctx.createImageData(w, h);
  const rgbs = forms.map((f) => hexToRgb(getEffectiveFormHex(f)));
  for (let i = 0; i < w * h; i++) {
    const c = rgbs[labelMap[i]];
    const p = i * 4;
    img.data[p] = c.r;
    img.data[p + 1] = c.g;
    img.data[p + 2] = c.b;
    img.data[p + 3] = 255;
  }
  sctx.putImageData(img, 0, 0);

  const thumb = document.createElement('canvas');
  thumb.width = tw;
  thumb.height = th;
  thumb.getContext('2d').drawImage(srcCanvas, 0, 0, tw, th);
  return thumb.toDataURL('image/png');
}

function buildStudyPayload() {
  const fillsObj = {};
  for (const [k, v] of state.formFills.entries()) {
    fillsObj[k] = {
      hex: v.hex,
      tempShift: v.tempShift || 0,
    };
  }
  const mixesArr = state.customMixes.map((m) =>
    m
      ? {
          id: m.id,
          hex: m.hex,
          name: m.name,
          hint: m.hint || '',
          sourceFormKey: m.sourceFormKey ?? null,
        }
      : null
  );

  return {
    title: (state.studyTitle || state.photoName || 'Untitled Study').trim() || 'Untitled Study',
    photo_path: state.photoSrc || DEMO_PHOTO.src,
    mood_json: { ...state.mood },
    form_count: state.formCount,
    use_semantics: state.useSemantics,
    ground_hex: state.groundHex,
    state_json: {
      formFills: fillsObj,
      customMixes: mixesArr,
      customMerges: state.customMerges,
      customSplits: state.customSplits,
      nextMixNum: state.nextMixNum,
      activeStyleKeys: state.styleRefs.filter((s) => s.active).map((s) => s.key),
    },
    thumbnail_data_url: renderStudyThumbnailDataUrl(),
  };
}

function scheduleAutosave() {
  if (!state.authUser || state.isHydrating || !state.formsData || !state.photoSrc) return;
  // Don't persist temporary blob: URLs if upload hasn't succeeded
  if (state.photoSrc.startsWith('blob:')) return;

  setSaveStatus('Saving…', 'saving');
  clearTimeout(state.autosaveTimer);
  state.autosaveTimer = setTimeout(() => {
    flushAutosave();
  }, 1100);
}

async function flushAutosave() {
  clearTimeout(state.autosaveTimer);
  state.autosaveTimer = null;
  if (!state.authUser || state.isHydrating || !state.formsData || !state.photoSrc) return;
  if (state.photoSrc.startsWith('blob:')) return;

  if (state.autosaveInFlight) {
    state.autosavePendingAgain = true;
    return;
  }

  state.autosaveInFlight = true;
  setSaveStatus('Saving…', 'saving');
  try {
    const payload = buildStudyPayload();
    let saved;
    if (state.currentStudyId) {
      saved = await api.updateStudy(state.currentStudyId, payload);
    } else {
      saved = await api.createStudy(payload);
      state.currentStudyId = saved.id;
    }

    // Update local studies list cache cleanly
    const summary = {
      id: saved.id,
      title: saved.title,
      photo_path: saved.photo_path,
      thumbnail_path: saved.thumbnail_path,
      mood_json: saved.mood_json,
      form_count: saved.form_count,
      ground_hex: saved.ground_hex,
      created_at: saved.created_at,
      updated_at: saved.updated_at,
    };
    state.studies = [summary, ...state.studies.filter((s) => s.id !== saved.id)];
    el.worksCountBadge.textContent = `(${state.studies.length})`;
    setSaveStatus('Saved ✓', 'saved');
    if (!el.worksModal.classList.contains('hidden')) renderWorksModal();
  } catch (err) {
    console.warn('Autosave failed:', err);
    setSaveStatus('Save failed', 'error');
  } finally {
    state.autosaveInFlight = false;
    if (state.autosavePendingAgain) {
      state.autosavePendingAgain = false;
      flushAutosave();
    }
  }
}

function syncMoodControlButtons() {
  document.querySelectorAll('.seg-group').forEach((group) => {
    const key = group.dataset.control;
    const val = state.mood[key];
    group.querySelectorAll('.seg').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.val === val);
    });
  });
}

function syncSamplePhotoPills(photoPath) {
  el.samplePhotos.querySelectorAll('.pill').forEach((p) => {
    p.classList.toggle('active', p.dataset.src === photoPath);
  });
}

async function openSavedStudy(studyId) {
  if (!state.authUser) return;
  if (state.autosaveTimer) await flushAutosave();

  el.loadingOverlay.classList.remove('hidden');
  state.isHydrating = true;
  const token = ++state.activeSemToken;

  try {
    const study = await api.getStudy(studyId);
    if (token !== state.activeSemToken) return;

    state.currentStudyId = study.id;
    state.studyTitle = study.title;
    state.photoSrc = study.photo_path;
    state.photoName = study.title;
    el.studyTitleInput.value = study.title;
    syncSamplePhotoPills(study.photo_path);

    state.mood = {
      season: study.mood_json?.season || 'winter',
      lightColor: study.mood_json?.lightColor || 'warm',
      overcast: study.mood_json?.overcast || 'clear',
    };
    syncMoodControlButtons();

    state.formCount = clamp(Number(study.form_count) || 12, 6, 40);
    el.formCount.value = String(state.formCount);
    el.formCountVal.textContent = String(state.formCount);

    state.useSemantics = Boolean(study.use_semantics);
    el.toggleSemantics.checked = state.useSemantics;

    const img = await loadImage(study.photo_path);
    if (token !== state.activeSemToken) return;
    state.photoImg = img;
    const { imageData, dataUrl } = imageToCanvasData(img, WORK_MAX_DIM);
    state.photoWorkData = imageData;
    state.photoWorkDataUrl = dataUrl;
    state.photoGrayCanvas = buildPerceptualGrayCanvas(imageData);

    // Ensure semantic map matches what the study was saved with so form keys align 1:1
    let semMap = null;
    if (state.useSemantics) {
      semMap = state.semanticCache.get(study.photo_path) || null;
      if (!semMap) {
        setSemStatus('Loading model…', 'busy');
        try {
          const semRes = await computeSemanticMap(dataUrl, imageData.width, imageData.height, (msg) => {
            if (token === state.activeSemToken) {
              setSemStatus(msg.includes('%') ? msg.replace('Loading scene model… ', 'Model ') : 'Detecting…', 'busy');
            }
          });
          semMap = semRes.map;
          state.semanticCache.set(study.photo_path, semMap);
          setSemStatus('Active', 'ready');
        } catch {
          setSemStatus('Offline (colour only)');
        }
      } else {
        setSemStatus('Active', 'ready');
      }
    } else {
      setSemStatus('Off');
    }

    if (token !== state.activeSemToken) return;
    state.hierarchy = buildFormHierarchy(imageData, semMap);

    const savedState = study.state_json || {};
    if (Array.isArray(savedState.activeStyleKeys)) {
      const savedSet = new Set(savedState.activeStyleKeys);
      for (const ref of state.styleRefs) {
        ref.active = savedSet.has(ref.key);
      }
      state.styleProfile = extractStyleProfile(getActiveStyleRefs().map((s) => s.imageData));
      renderStylePanel();
    }

    state.customMerges = Array.isArray(savedState.customMerges) ? savedState.customMerges : [];
    state.customSplits = Array.isArray(savedState.customSplits) ? savedState.customSplits : [];
    state.selectedFormIdx = null;
    state.hoveredFormIdx = null;
    state.brushSwatchId = null;
    state.editMode = 'none';
    state.mergeFirstKey = null;
    state.undoStack = [];

    rebuildForms();

    // Restore base palette for saved mood, then override ground & custom mixes & form fills
    state.palette = generateBasePalette({
      styleProfile: state.styleProfile,
      photoStats: state.hierarchy?.photoStats,
      ...state.mood,
    });
    state.groundHex = study.ground_hex || state.groundHex;

    state.formFills.clear();
    const fillsObj = savedState.formFills || {};
    for (const [key, val] of Object.entries(fillsObj)) {
      if (val && typeof val.hex === 'string') {
        const lch = hexToOklch(val.hex);
        state.formFills.set(key, {
          hex: val.hex,
          oklch: { ...lch },
          baseOklch: { ...lch },
          tempShift: Number(val.tempShift) || 0,
        });
      }
    }

    const rawMixes = Array.isArray(savedState.customMixes) ? savedState.customMixes : [];
    const targetLen = Math.max(18, Math.ceil(rawMixes.length / 6) * 6);
    state.customMixes = Array.from({ length: targetLen }, (_, idx) => {
      const m = rawMixes[idx];
      if (!m || !m.hex) return null;
      return {
        id: m.id || `mix-restored-${idx}`,
        hex: m.hex,
        oklch: hexToOklch(m.hex),
        role: 'mix',
        name: m.name || `Mix ${idx + 1}`,
        hint: m.hint || '',
        sourceFormKey: m.sourceFormKey ?? null,
      };
    });
    state.nextMixNum = Number(savedState.nextMixNum) || state.customMixes.filter(Boolean).length + 1;

    setSaveStatus('Saved ✓', 'saved');
    el.worksModal.classList.add('hidden');
    renderAll();
  } catch (err) {
    console.error('Could not open study:', err);
    setSaveStatus('Load failed', 'error');
  } finally {
    state.isHydrating = false;
    el.loadingOverlay.classList.add('hidden');
  }
}

async function startFreshStudy() {
  if (state.autosaveTimer) await flushAutosave();
  state.activeSemToken++;
  state.currentStudyId = null;
  state.studyTitle = 'Untitled Study';
  el.studyTitleInput.value = state.studyTitle;
  state.photoSrc = null;
  state.photoImg = null;
  state.photoName = '';
  state.photoWorkData = null;
  state.photoWorkDataUrl = null;
  state.photoGrayCanvas = null;
  state.hierarchy = null;
  state.formsData = null;
  state.formFills.clear();
  state.customMerges = [];
  state.customSplits = [];
  state.customMixes = Array(18).fill(null);
  state.nextMixNum = 1;
  state.undoStack = [];
  state.selectedFormIdx = null;
  state.hoveredFormIdx = null;
  state.brushSwatchId = null;
  state.editMode = 'none';
  state.mergeFirstKey = null;
  state.activeSplitStroke = null;
  syncSamplePhotoPills('');
  setSemStatus('Ready');
  setSaveStatus('New study', '');
  setCritiqueOpen(false);
  closeMixer();
  el.worksModal.classList.add('hidden');
  regenerateLocalPalette();
  renderAll();
}

async function loadDemoStudy() {
  for (const ref of state.styleRefs) {
    if (ref.isBuiltIn) ref.active = true;
  }
  state.mood = { ...DEMO_PHOTO.mood };
  syncMoodControlButtons();
  recomputeStyleProfile();
  syncSamplePhotoPills(DEMO_PHOTO.src);
  await loadTargetPhoto(DEMO_PHOTO.src, DEMO_PHOTO.name);
}

async function handleIncomingPhotoFile(file, fallbackName = 'Uploaded Photo') {
  if (!file || !file.type.startsWith('image/')) return;
  syncSamplePhotoPills('');
  const rawName = file.name ? file.name.replace(/\.[^.]+$/, '') : '';
  const cleanName = rawName && rawName.toLowerCase() !== 'image' ? rawName : fallbackName;
  let url = URL.createObjectURL(file);
  if (state.authUser) {
    try {
      const uploaded = await api.uploadPhotoFile(file);
      url = uploaded.path;
    } catch (err) {
      console.warn('Photo upload failed, using local preview only:', err);
    }
  }
  await loadTargetPhoto(url, cleanName);
}

function formatRelativeTime(isoStr) {
  if (!isoStr) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(isoStr).getTime()) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(isoStr).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function renderWorksModal() {
  el.worksGrid.innerHTML = '';
  if (!state.studies.length) {
    el.worksGrid.innerHTML = `
      <div class="works-empty">
        <p><strong>No saved studies yet</strong></p>
        <p class="tiny muted">Colour any shape on the canvas and your study will autosave here with a thumbnail.</p>
      </div>
    `;
    return;
  }

  for (const s of state.studies) {
    const isCurrent = s.id === state.currentStudyId;
    const mood = s.mood_json || {};
    const moodLabel = [mood.season, mood.lightColor, mood.overcast].filter(Boolean).join(' · ');

    const card = document.createElement('div');
    card.className = `work-card${isCurrent ? ' current' : ''}`;
    card.innerHTML = `
      <button type="button" class="work-thumb-btn" title="Open ${s.title}">
        ${
          s.thumbnail_path
            ? `<img src="${s.thumbnail_path}?v=${encodeURIComponent(s.updated_at)}" alt="${s.title}" />`
            : `<div class="work-thumb-fallback" style="background:${s.ground_hex}">No preview</div>`
        }
        ${isCurrent ? '<span class="work-active-tag">Open now</span>' : ''}
      </button>
      <div class="work-info">
        <div class="work-title" title="${s.title}">${s.title}</div>
        <div class="work-meta">${moodLabel || 'Study'} · ${formatRelativeTime(s.updated_at)}</div>
        <div class="work-actions">
          <button type="button" class="btn btn-xs btn-subtle act-open">Open</button>
          <button type="button" class="btn btn-xs btn-subtle act-dup">Duplicate</button>
          <button type="button" class="btn btn-xs btn-subtle act-del">Delete</button>
        </div>
      </div>
    `;

    const doOpen = () => openSavedStudy(s.id);
    card.querySelector('.work-thumb-btn').addEventListener('click', doOpen);
    card.querySelector('.act-open').addEventListener('click', doOpen);

    card.querySelector('.act-dup').addEventListener('click', async () => {
      try {
        const copy = await api.duplicateStudy(s.id);
        state.studies = await api.listStudies();
        el.worksCountBadge.textContent = `(${state.studies.length})`;
        await openSavedStudy(copy.id);
      } catch (err) {
        console.warn('Duplicate failed:', err);
      }
    });

    card.querySelector('.act-del').addEventListener('click', async () => {
      if (!confirm(`Delete "${s.title}"?`)) return;
      try {
        await api.deleteStudy(s.id);
        state.studies = state.studies.filter((item) => item.id !== s.id);
        el.worksCountBadge.textContent = state.studies.length ? `(${state.studies.length})` : '';
        if (state.currentStudyId === s.id) {
          state.currentStudyId = null;
          setSaveStatus('Unsaved', '');
        }
        renderWorksModal();
        syncStageEmptyState();
      } catch (err) {
        console.warn('Delete failed:', err);
      }
    });

    el.worksGrid.appendChild(card);
  }
}

async function openWorksModal() {
  if (!state.authUser) return;
  if (state.autosaveTimer) await flushAutosave();
  try {
    state.studies = await api.listStudies();
    el.worksCountBadge.textContent = state.studies.length ? `(${state.studies.length})` : '';
  } catch (err) {
    console.warn('Could not fetch studies:', err);
  }
  renderWorksModal();
  el.worksModal.classList.remove('hidden');
}

// ---------- Collapsible Sidebar Sections (Persisted) ----------

const SECTION_STORAGE_KEY = 'colour-eye-collapsed-sections';

function initCollapsibleSections() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(SECTION_STORAGE_KEY) || '{}') || {};
  } catch {
    saved = {};
  }

  document.querySelectorAll('.section.collapsible[data-section-id]').forEach((section) => {
    const id = section.dataset.sectionId;
    const toggle = section.querySelector('.section-toggle');
    if (!toggle) return;

    const applyCollapsed = (collapsed) => {
      section.classList.toggle('collapsed', collapsed);
      toggle.setAttribute('aria-expanded', String(!collapsed));
    };

    if (typeof saved[id] === 'boolean') {
      applyCollapsed(saved[id]);
    }

    toggle.addEventListener('click', () => {
      const next = !section.classList.contains('collapsed');
      applyCollapsed(next);
      saved[id] = next;
      try {
        localStorage.setItem(SECTION_STORAGE_KEY, JSON.stringify(saved));
      } catch {
        // ignore storage errors
      }
    });
  });
}

// ---------- Wire Events & Bootstrap ----------

function bindEvents() {
  el.samplePhotos.addEventListener('click', (e) => {
    const btn = e.target.closest('.pill');
    if (!btn) return;
    el.samplePhotos.querySelectorAll('.pill').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    loadTargetPhoto(btn.dataset.src, btn.dataset.name);
  });

  // Upload target photo (persists to FastAPI when signed in so studies reload cleanly)
  el.photoUpload.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await handleIncomingPhotoFile(file);
    e.target.value = '';
  });

  // Start screen Demo & Works buttons
  el.btnTryDemo.addEventListener('click', loadDemoStudy);
  el.btnEmptyWorks.addEventListener('click', openWorksModal);

  // Drag & drop any reference photo onto the studio stage
  let dragDepth = 0;
  el.canvasWell.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    el.canvasWell.classList.add('drag-over');
  });
  el.canvasWell.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  el.canvasWell.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) el.canvasWell.classList.remove('drag-over');
  });
  el.canvasWell.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    el.canvasWell.classList.remove('drag-over');
    const file = [...(e.dataTransfer?.files || [])].find((f) => f.type.startsWith('image/'));
    if (file) await handleIncomingPhotoFile(file);
  });

  // Clipboard paste (Cmd+V / Ctrl+V) anywhere outside text inputs
  window.addEventListener('paste', async (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const items = [...(e.clipboardData?.items || [])];
    const imgItem = items.find((item) => item.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (file) {
      e.preventDefault();
      await handleIncomingPhotoFile(file, 'Pasted Photo');
    }
  });

  el.toggleSemantics.addEventListener('change', () => {
    state.useSemantics = el.toggleSemantics.checked;
    if (!state.photoWorkData) return;
    if (state.useSemantics) {
      const cached = state.semanticCache.get(state.photoSrc);
      if (cached) {
        state.hierarchy = buildFormHierarchy(state.photoWorkData, cached);
        state.customMerges = [];
        state.customSplits = [];
        rebuildForms();
        setSemStatus('Active', 'ready');
        renderAll();
      } else {
        runSemanticsInBackground(
          state.photoSrc,
          state.photoWorkData,
          state.photoWorkDataUrl,
          state.activeSemToken
        );
      }
    } else {
      state.hierarchy = buildFormHierarchy(state.photoWorkData, null);
      state.customMerges = [];
      state.customSplits = [];
      rebuildForms();
      setSemStatus('Off');
      renderAll();
    }
    scheduleAutosave();
  });

  el.styleUpload.addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    for (const file of files) {
      const cleanName = file.name.replace(/\.[^.]+$/, '');
      if (state.authUser) {
        try {
          const saved = await api.uploadStyleRefFile(file, cleanName);
          await addStyleReference(saved.image_path, saved.name, {
            serverId: saved.id,
            active: true,
          });
          continue;
        } catch (err) {
          console.warn('Style ref upload failed, adding locally:', err);
        }
      }
      const url = URL.createObjectURL(file);
      await addStyleReference(url, cleanName, { active: true });
    }
    scheduleAutosave();
    e.target.value = '';
  });

  document.querySelectorAll('.seg-group').forEach((group) => {
    group.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg');
      if (!btn) return;
      group.querySelectorAll('.seg').forEach((s) => s.classList.remove('active'));
      btn.classList.add('active');
      state.mood[group.dataset.control] = btn.dataset.val;
      regenerateLocalPalette();
      scheduleAutosave();
    });
  });

  // Auth & Works modal wiring
  el.btnLogout.addEventListener('click', async () => {
    if (state.autosaveTimer) await flushAutosave();
    try {
      await api.logout();
    } finally {
      window.location.reload();
    }
  });
  el.btnOpenWorks.addEventListener('click', openWorksModal);
  el.worksModalClose.addEventListener('click', () => el.worksModal.classList.add('hidden'));
  el.worksModal.addEventListener('click', (e) => {
    if (e.target === el.worksModal) el.worksModal.classList.add('hidden');
  });
  el.btnNewStudy.addEventListener('click', startFreshStudy);
  el.btnModalNewStudy.addEventListener('click', startFreshStudy);

  el.studyTitleInput.addEventListener('input', () => {
    state.studyTitle = el.studyTitleInput.value;
    scheduleAutosave();
  });

  el.photoFade.addEventListener('input', () => {
    state.photoFade = Number(el.photoFade.value);
    el.photoFadeVal.textContent = `${state.photoFade}%`;
    renderStudyCanvas();
  });

  el.formCount.addEventListener('input', () => {
    state.formCount = Number(el.formCount.value);
    el.formCountVal.textContent = String(state.formCount);
    rebuildForms();
    renderAll();
    scheduleAutosave();
  });

  el.btnMergeMode.addEventListener('click', () => {
    state.editMode = state.editMode === 'merge' ? 'none' : 'merge';
    state.brushSwatchId = null;
    state.mergeFirstKey = null;
    state.activeSplitStroke = null;
    updateModeBanner();
    renderPalette();
    renderStudyCanvas();
  });

  el.btnSplitMode.addEventListener('click', () => {
    state.editMode = state.editMode === 'split' ? 'none' : 'split';
    state.brushSwatchId = null;
    state.mergeFirstKey = null;
    state.activeSplitStroke = null;
    updateModeBanner();
    renderPalette();
    renderStudyCanvas();
  });

  el.btnExitMode.addEventListener('click', exitAllModes);
  el.btnDeselectSwatch.addEventListener('click', () => {
    state.brushSwatchId = null;
    updateModeBanner();
    renderPalette();
  });

  el.btnResetEdits.addEventListener('click', () => {
    state.customMerges = [];
    state.customSplits = [];
    state.mergeFirstKey = null;
    rebuildForms();
    renderAll();
    scheduleAutosave();
  });

  el.btnOutlines.addEventListener('click', () => {
    state.showOutlines = !state.showOutlines;
    el.btnOutlines.classList.toggle('active', state.showOutlines);
    renderStudyCanvas();
    renderStudioGuide();
  });

  el.btnSideBySide.addEventListener('click', () => {
    state.sideBySide = !state.sideBySide;
    el.btnSideBySide.classList.toggle('active', state.sideBySide);
    el.canvasWell.classList.toggle('side-by-side', state.sideBySide);
    renderRefCanvas();
  });

  el.btnSquint.addEventListener('click', () => {
    state.squintBW = !state.squintBW;
    el.btnSquint.classList.toggle('active', state.squintBW);
    renderRefCanvas();
    renderStudyCanvas();
    renderStudioGuide();
  });

  // Studio Guide & Critique events
  el.btnGuideToggle.addEventListener('click', () => {
    if (!state.guideBarVisible) {
      setGuideBarVisible(true);
    } else {
      setCritiqueOpen(!state.critiqueOpen);
    }
  });

  el.toggleGuideBar.addEventListener('change', () => {
    setGuideBarVisible(el.toggleGuideBar.checked);
  });

  el.btnCritiquePopover.addEventListener('click', (e) => {
    e.stopPropagation();
    setCritiqueOpen(!state.critiqueOpen);
  });

  el.btnCloseCritique.addEventListener('click', () => setCritiqueOpen(false));

  el.guideBar.addEventListener('mouseenter', () => {
    const cue = state.studioAnalysis?.nextCue;
    if (cue?.formKeys?.length) setGuideHighlights(cue.formKeys);
  });
  el.guideBar.addEventListener('mouseleave', () => setGuideHighlights([]));

  const toggleSquintTest = () => {
    const inTest = state.squintBW && !state.showOutlines;
    state.squintBW = !inTest;
    state.showOutlines = inTest;
    el.btnSquint.classList.toggle('active', state.squintBW);
    el.btnOutlines.classList.toggle('active', state.showOutlines);
    setCritiqueOpen(false);
    renderRefCanvas();
    renderStudyCanvas();
    renderStudioGuide();
  };

  el.btnSquintTest.addEventListener('click', toggleSquintTest);

  el.btnGuideAction.addEventListener('click', () => {
    const cue = state.studioAnalysis?.nextCue;
    if (!cue) return;
    if (cue.stage === 'squint') {
      toggleSquintTest();
      return;
    }
    focusGuidedTarget({
      formKeys: cue.formKeys || [],
      paletteGroup: cue.paletteGroup || null,
      sliderHint: cue.sliderHint || null,
    });
  });

  document.addEventListener('click', (e) => {
    if (
      state.critiqueOpen &&
      !e.target.closest('#critique-popover') &&
      !e.target.closest('#btn-critique-popover') &&
      !e.target.closest('#btn-guide-toggle')
    ) {
      setCritiqueOpen(false);
    }
    if (
      state.mixerOpen &&
      !e.target.closest('#mixer-popover') &&
      !e.target.closest('#btn-new-color') &&
      !e.target.closest('.hex-btn.empty')
    ) {
      closeMixer();
    }
  });

  el.btnUndo.addEventListener('click', undo);

  el.btnClearStudy.addEventListener('click', () => {
    if (state.formFills.size === 0) return;
    pushUndo();
    state.formFills.clear();
    renderAll();
    scheduleAutosave();
  });

  // Clicking empty dark area around the canvas deselects the selected form
  el.canvasWell.addEventListener('click', (e) => {
    if (e.target === el.canvasWell && state.selectedFormIdx !== null) {
      state.selectedFormIdx = null;
      renderStudyCanvas();
      renderInspector();
      renderPalette();
    }
  });

  // Canvas interactions (click + 1-stroke split drag)
  el.studyCanvas.addEventListener('click', handleCanvasClick);

  el.studyCanvas.addEventListener('pointerdown', (e) => {
    if (state.editMode !== 'split') return;
    const pt = getCanvasPoint(e);
    if (!pt) return;
    el.studyCanvas.setPointerCapture(e.pointerId);
    state.activeSplitStroke = [pt];
    renderStudyCanvas();
  });

  el.studyCanvas.addEventListener('pointermove', (e) => {
    if (state.editMode === 'split' && state.activeSplitStroke) {
      const pt = getCanvasPoint(e);
      if (pt) {
        const last = state.activeSplitStroke[state.activeSplitStroke.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) {
          state.activeSplitStroke.push(pt);
          renderStudyCanvas();
        }
      }
      return;
    }
    const fi = getCanvasFormAtEvent(e);
    if (fi !== state.hoveredFormIdx) {
      state.hoveredFormIdx = fi;
      renderStudyCanvas();
    }
  });

  const finishSplitStroke = () => {
    if (state.editMode !== 'split' || !state.activeSplitStroke) return;
    const stroke = state.activeSplitStroke;
    state.activeSplitStroke = null;
    if (stroke.length >= 2) {
      const first = stroke[0];
      const last = stroke[stroke.length - 1];
      if (Math.hypot(last.x - first.x, last.y - first.y) >= 8) {
        state.customSplits.push(stroke);
        rebuildForms();
        renderAll();
        scheduleAutosave();
        return;
      }
    }
    renderStudyCanvas();
  };

  el.studyCanvas.addEventListener('pointerup', finishSplitStroke);
  el.studyCanvas.addEventListener('pointercancel', finishSplitStroke);

  el.studyCanvas.addEventListener('mouseleave', () => {
    if (state.hoveredFormIdx !== null) {
      state.hoveredFormIdx = null;
      renderStudyCanvas();
    }
  });

  // Inspector buttons
  el.btnDeselectForm.addEventListener('click', () => {
    state.selectedFormIdx = null;
    renderStudyCanvas();
    renderInspector();
    renderPalette();
  });

  el.btnClearForm.addEventListener('click', () => {
    if (state.selectedFormIdx === null || !state.formsData) return;
    const form = state.formsData.forms[state.selectedFormIdx];
    if (!form || !state.formFills.has(form.key)) return;
    pushUndo();
    state.formFills.delete(form.key);
    renderAll();
    scheduleAutosave();
  });

  el.btnMatchVal.addEventListener('click', () => {
    if (state.selectedFormIdx === null || !state.formsData) return;
    const form = state.formsData.forms[state.selectedFormIdx];
    const fill = state.formFills.get(form.key);
    const cur = fill ? fill.oklch : hexToOklch(state.groundHex);
    const nextHex = oklchToHex(form.photoL, cur.C, cur.H);
    pushUndo();
    setFormFill(form.key, nextHex);
    captureCustomMix(nextHex, form.key);
    renderAll();
    scheduleAutosave();
  });

  el.btnLiftVal.addEventListener('click', () => {
    if (state.selectedFormIdx === null || !state.formsData) return;
    const form = state.formsData.forms[state.selectedFormIdx];
    const fill = state.formFills.get(form.key);
    const cur = fill ? fill.oklch : hexToOklch(state.groundHex);
    const liftedL = clamp(form.photoL + 0.2, 0.34, 0.65);
    const nextHex = oklchToHex(liftedL, cur.C, cur.H);
    pushUndo();
    setFormFill(form.key, nextHex);
    captureCustomMix(nextHex, form.key);
    renderAll();
    scheduleAutosave();
  });

  const commitSliderMix = () => {
    sliderUndoArmed = false;
    if (state.selectedFormIdx === null || !state.formsData) return;
    const form = state.formsData.forms[state.selectedFormIdx];
    const fill = form && state.formFills.get(form.key);
    if (fill) captureCustomMix(fill.hex, form.key);
    scheduleAutosave();
  };

  [el.sliderL, el.sliderC, el.sliderH].forEach((sl) => {
    sl.addEventListener('pointerdown', () => (sliderUndoArmed = false));
    sl.addEventListener('input', applyDirectLchSlider);
    sl.addEventListener('change', commitSliderMix);
  });

  el.sliderTemp.addEventListener('pointerdown', () => (sliderUndoArmed = false));
  el.sliderTemp.addEventListener('input', applyTempSlider);
  el.sliderTemp.addEventListener('change', commitSliderMix);

  el.btnNewColor.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.mixerOpen && state.mixerTargetSlot === null) closeMixer();
    else openMixer({ targetSlot: null });
  });
  el.btnCloseMixer.addEventListener('click', closeMixer);

  let draggingPlane = false;
  el.mixerPlane.addEventListener('pointerdown', (e) => {
    draggingPlane = true;
    el.mixerPlane.setPointerCapture(e.pointerId);
    pickFromMixerPlane(e);
  });
  el.mixerPlane.addEventListener('pointermove', (e) => {
    if (!draggingPlane) return;
    pickFromMixerPlane(e);
  });
  el.mixerPlane.addEventListener('pointerup', () => (draggingPlane = false));
  el.mixerPlane.addEventListener('pointercancel', () => (draggingPlane = false));

  el.mixerH.addEventListener('input', () => {
    state.mixerLch = { ...state.mixerLch, H: Number(el.mixerH.value) };
    renderMixer();
  });

  el.blendWellA.addEventListener('click', () => {
    state.activeBlendSlot = 'a';
    renderMixer();
  });
  el.blendWellB.addEventListener('click', () => {
    state.activeBlendSlot = 'b';
    renderMixer();
  });
  el.blenderRatio.addEventListener('input', () => {
    const t = Number(el.blenderRatio.value) / 100;
    state.mixerLch = blendTwoHexInOklab(state.blendA, state.blendB, t).oklch;
    renderMixer();
  });

  el.btnMixerAdd.addEventListener('click', () => {
    const hex = getMixerHex();
    captureCustomMix(hex, null, { forceNew: true, targetSlot: state.mixerTargetSlot });
    closeMixer();
    scheduleAutosave();
  });

  el.btnMixerApply.addEventListener('click', () => {
    const hex = getMixerHex();
    if (state.selectedFormIdx !== null && state.formsData) {
      const form = state.formsData.forms[state.selectedFormIdx];
      if (form) {
        pushUndo();
        setFormFill(form.key, hex);
        captureCustomMix(hex, form.key, { forceNew: true, targetSlot: state.mixerTargetSlot });
        closeMixer();
        renderAll();
        scheduleAutosave();
        return;
      }
    }
    captureCustomMix(hex, null, { forceNew: true, targetSlot: state.mixerTargetSlot });
    closeMixer();
    scheduleAutosave();
  });

  el.btnMixerPaint.addEventListener('click', () => {
    const hex = getMixerHex();
    const created = captureCustomMix(hex, null, {
      forceNew: true,
      targetSlot: state.mixerTargetSlot,
    });
    closeMixer();
    if (created) {
      state.editMode = 'none';
      state.mergeFirstKey = null;
      state.selectedFormIdx = null;
      state.brushSwatchId = created.id;
      updateModeBanner();
      renderPalette();
      renderStudyCanvas();
      renderInspector();
    }
    scheduleAutosave();
  });

  el.btnSaveMix.addEventListener('click', () => {
    saveSelectedFormToSlot(null);
    scheduleAutosave();
  });
  el.btnClearMixes.addEventListener('click', () => {
    const activeMix = state.customMixes.some((m) => m && m.id === state.brushSwatchId);
    if (activeMix) {
      state.brushSwatchId = null;
      updateModeBanner();
    }
    state.customMixes = Array(18).fill(null);
    state.nextMixNum = 1;
    renderCustomMixes();
    scheduleAutosave();
  });

  el.modalClose.addEventListener('click', () => el.styleModal.classList.add('hidden'));
  el.styleModal.addEventListener('click', (e) => {
    if (e.target === el.styleModal) el.styleModal.classList.add('hidden');
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') {
      return;
    }
    if (e.key === 'Escape') {
      exitAllModes();
    } else if (e.code === 'Space' && !state.peekPhoto) {
      e.preventDefault();
      state.peekPhoto = true;
      renderStudyCanvas();
    } else if (e.key === 'g' || e.key === 'G') {
      el.btnSquint.click();
    } else if (e.key === 'o' || e.key === 'O') {
      el.btnOutlines.click();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undo();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && state.peekPhoto) {
      state.peekPhoto = false;
      renderStudyCanvas();
    }
  });
}

async function init() {
  initCollapsibleSections();
  initInfoPopovers();
  try {
    const savedGuide = localStorage.getItem(GUIDE_VIS_KEY);
    if (savedGuide === 'false') setGuideBarVisible(false);
  } catch {
    // ignore
  }
  bindEvents();

  // Check FastAPI auth status cleanly
  const auth = await api.fetchAuthStatus();
  state.authUser = auth.user || null;
  state.googleOauthConfigured = Boolean(auth.google_oauth_configured);
  state.backendAvailable = !auth.offlineBackend;
  renderAuthUI();

  for (const s of DEFAULT_STYLES) {
    await addStyleReference(s.src, s.name, {
      key: s.key,
      isBuiltIn: true,
      active: true,
    });
  }

  // If signed in, load saved custom style references & resume latest saved study
  if (state.authUser) {
    try {
      const userStyles = await api.listStyleRefs();
      for (const sr of userStyles) {
        await addStyleReference(sr.image_path, sr.name, {
          serverId: sr.id,
          active: false,
        });
      }
      state.studies = await api.listStudies();
      renderAuthUI();
      if (state.studies.length > 0) {
        await openSavedStudy(state.studies[0].id);
        return;
      }
    } catch (err) {
      console.warn('Could not load saved user data:', err);
    }
  }

  // Start on the clean Start a New Study screen (with London Plein-Air style active & Demo 1 click away)
  renderAll();
}

init();
