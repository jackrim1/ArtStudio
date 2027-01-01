/**
 * Line Drawing Workspace controller — ports mdia's line-drawing extraction tool
 * (Edge sensitivity, Shape focus, Thin lines, Subject prompt) into Art Studio.
 */

import * as api from './api.js';
import { createLayerSimulatorController } from './layerSimulator.js';
import { createPaintByNumbersController } from './paintByNumbers.js';

const SETTINGS_KEY = 'art-studio-line-drawing-settings';
const LEGACY_SETTINGS_KEY = 'line-drawing-settings';

const LEGACY_PORTRAIT_DEFAULT = 'person . face . body . clothing';

const DEFAULT_SETTINGS = {
  edgeThreshold: 80,
  featureFocus: 40,
  thinLines: false,
  subjectPrompt: '',
  settingsVersion: 2,
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function loadSavedSettings() {
  try {
    const raw =
      localStorage.getItem(SETTINGS_KEY) || localStorage.getItem(LEGACY_SETTINGS_KEY) || '{}';
    const parsed = JSON.parse(raw);
    const savedPrompt =
      typeof parsed.subjectPrompt === 'string' ? parsed.subjectPrompt : DEFAULT_SETTINGS.subjectPrompt;
    // One-time migration: old installs persisted the legacy portrait prompt by default, which
    // unexpectedly masked out whole streetscapes when a tiny background figure was detected.
    const isOldDefault =
      (!parsed.settingsVersion || parsed.settingsVersion < 2) &&
      savedPrompt.trim().toLowerCase() === LEGACY_PORTRAIT_DEFAULT;
    return {
      edgeThreshold:
        parsed.edgeThreshold !== undefined ? clamp(Number(parsed.edgeThreshold) || 0, 0, 100) : DEFAULT_SETTINGS.edgeThreshold,
      featureFocus:
        parsed.featureFocus !== undefined ? clamp(Number(parsed.featureFocus) || 0, 0, 100) : DEFAULT_SETTINGS.featureFocus,
      thinLines: Boolean(parsed.thinLines),
      subjectPrompt: isOldDefault ? '' : savedPrompt,
      settingsVersion: 2,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function persistSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

/**
 * Lightweight browser-side Sobel edge preview used ONLY when the user explicitly
 * clicks "Try quick local edge preview" after a GPU service error (e.g. Modal paused).
 */
async function generateLocalEdgePreviewBlob(photoSrc, { edgeThreshold, featureFocus, thinLines }) {
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not load reference image for preview.'));
    el.src = photoSrc;
  });

  const maxDim = 960;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(32, Math.round(img.naturalWidth * scale));
  const h = Math.max(32, Math.round(img.naturalHeight * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const src = ctx.getImageData(0, 0, w, h).data;

  // Luminance buffer
  let gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    gray[i] = 0.299 * src[p] + 0.587 * src[p + 1] + 0.114 * src[p + 2];
  }

  // Separable box-blur passes driven by Shape focus (0 = fine detail, 100 = big shapes)
  const passes = Math.max(1, Math.round(1 + (featureFocus / 100) * 5));
  const radius = Math.max(1, Math.round(1 + (featureFocus / 100) * 3));
  const tmp = new Float32Array(w * h);

  for (let pass = 0; pass < passes; pass++) {
    // Horizontal
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      let count = 0;
      for (let x = 0; x <= radius && x < w; x++) {
        sum += gray[row + x];
        count++;
      }
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / count;
        const addX = x + radius + 1;
        const remX = x - radius;
        if (addX < w) {
          sum += gray[row + addX];
          count++;
        }
        if (remX >= 0) {
          sum -= gray[row + remX];
          count--;
        }
      }
    }
    // Vertical
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let count = 0;
      for (let y = 0; y <= radius && y < h; y++) {
        sum += tmp[y * w + x];
        count++;
      }
      for (let y = 0; y < h; y++) {
        gray[y * w + x] = sum / count;
        const addY = y + radius + 1;
        const remY = y - radius;
        if (addY < h) {
          sum += tmp[addY * w + x];
          count++;
        }
        if (remY >= 0) {
          sum -= tmp[remY * w + x];
          count--;
        }
      }
    }
  }

  // Sobel gradient magnitude + direction
  const mag = new Float32Array(w * h);
  const gxBuf = new Float32Array(w * h);
  const gyBuf = new Float32Array(w * h);
  let maxMag = 1;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx =
        -gray[i - w - 1] + gray[i - w + 1] -
        2 * gray[i - 1] + 2 * gray[i + 1] -
        gray[i + w - 1] + gray[i + w + 1];
      const gy =
        -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1] +
        gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1];
      const m = Math.hypot(gx, gy);
      mag[i] = m;
      gxBuf[i] = gx;
      gyBuf[i] = gy;
      if (m > maxMag) maxMag = m;
    }
  }

  // Threshold: edgeThreshold 0 = strong edges only (high cutoff), 100 = all edges (low cutoff)
  const cutoff = (0.34 - (edgeThreshold / 100) * 0.29) * maxMag;
  const out = ctx.createImageData(w, h);
  const outData = out.data;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const p = i * 4;
      let m = mag[i];

      // Optional non-maximum suppression when Thin lines is enabled
      if (thinLines && m >= cutoff && x > 0 && x < w - 1 && y > 0 && y < h - 1) {
        const angle = ((Math.atan2(gyBuf[i], gxBuf[i]) * 180) / Math.PI + 180) % 180;
        let n1 = 0;
        let n2 = 0;
        if (angle < 22.5 || angle >= 157.5) {
          n1 = mag[i - 1];
          n2 = mag[i + 1];
        } else if (angle < 67.5) {
          n1 = mag[i - w + 1];
          n2 = mag[i + w - 1];
        } else if (angle < 112.5) {
          n1 = mag[i - w];
          n2 = mag[i + w];
        } else {
          n1 = mag[i - w - 1];
          n2 = mag[i + w + 1];
        }
        if (m < n1 || m < n2) m = 0;
      }

      const ink = m >= cutoff ? clamp(255 - ((m - cutoff) / (maxMag - cutoff + 1e-3)) * 520, 18, 255) : 255;
      const v = Math.round(ink);
      outData[p] = v;
      outData[p + 1] = v;
      outData[p + 2] = v;
      outData[p + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);

  return new Promise((resolve, reject) => {
    c.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not encode local preview PNG.'));
    }, 'image/png');
  });
}

function formatSettingsBadge(settings) {
  if (!settings || typeof settings !== 'object') return '';
  if (settings.kind === 'paint_by_numbers') {
    const parts = ['PBN'];
    if (settings.num_colors !== undefined) parts.push(`${settings.num_colors} cols`);
    if (settings.simplicity !== undefined) parts.push(`Simp ${settings.simplicity}`);
    return parts.join(' · ');
  }
  const parts = [];
  if (settings.stage_index !== undefined && settings.stage_index !== null) {
    parts.push(`S${settings.stage_index}`);
  }
  if (settings.edge_threshold !== undefined) parts.push(`Edge ${settings.edge_threshold}`);
  if (settings.feature_focus !== undefined) parts.push(`Focus ${settings.feature_focus}`);
  if (settings.thin_lines) parts.push('Thin');
  if (settings.source === 'local_preview') parts.push('Local preview');
  return parts.join(' · ');
}

function safeDownloadName(title) {
  const slug = (title || 'line-drawing')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${slug || 'line-drawing'}-lines.png`;
}

export function createLineDrawingController({
  onBack,
  onStepChange,
  onSaveDrawing,
  onDeleteDrawing,
  onInspectImage,
  onOpenInMixer,
  onPromoteArtwork,
  onJobStateChange,
}) {
  const dom = {
    refTitle: document.getElementById('ld-ref-title'),
    titleKicker: document.getElementById('ld-title-kicker'),
    btnBack: document.getElementById('ld-btn-back'),
    ldWorkspace: document.getElementById('ld-workspace'),
    pbnWorkspace: document.getElementById('pbn-workspace'),
    layerSimWorkspace: document.getElementById('layer-sim-workspace'),
    stepLinesBtn: document.getElementById('ld-step-lines'),
    stepPbnBtn: document.getElementById('ld-step-pbn'),
    stepLayersBtn: document.getElementById('ld-step-layers'),
    btnPbn: document.getElementById('ld-btn-pbn'),
    btnLayers: document.getElementById('ld-btn-layers'),
    btnPbnLayers: document.getElementById('pbn-btn-layers'),

    modeGroup: document.getElementById('ld-view-modes'),
    btnPeekOrig: document.getElementById('ld-btn-peek-orig'),
    overlayOpacityWrap: document.getElementById('ld-overlay-opacity-wrap'),
    overlayOpacity: document.getElementById('ld-overlay-opacity'),
    overlayOpacityVal: document.getElementById('ld-overlay-opacity-val'),

    stageWell: document.getElementById('ld-stage-well'),
    refPane: document.getElementById('ld-ref-pane'),
    refCaption: document.getElementById('ld-ref-caption'),
    refImg: document.getElementById('ld-ref-img'),
    stageSourceBanner: document.getElementById('ld-stage-source-banner'),
    stageSourceLabel: document.getElementById('ld-stage-source-label'),
    btnBackToStage: document.getElementById('ld-btn-back-to-stage'),
    btnResetSource: document.getElementById('ld-btn-reset-source'),
    resultPane: document.getElementById('ld-result-pane'),
    resultImg: document.getElementById('ld-result-img'),
    resultCaption: document.getElementById('ld-result-caption'),
    overlayPane: document.getElementById('ld-overlay-pane'),
    overlayBaseImg: document.getElementById('ld-overlay-base-img'),
    overlayLinesImg: document.getElementById('ld-overlay-lines-img'),
    swipeBar: document.getElementById('ld-swipe-bar'),
    swipeDots: document.getElementById('ld-swipe-dots'),
    stageHint: document.getElementById('ld-stage-hint'),

    savedCount: document.getElementById('ld-saved-count'),
    savedList: document.getElementById('ld-saved-list'),

    controlsFold: document.getElementById('ld-controls-fold'),
    foldMeta: document.getElementById('ld-fold-meta'),
    threshold: document.getElementById('ld-threshold'),
    thresholdVal: document.getElementById('ld-threshold-val'),
    focus: document.getElementById('ld-focus'),
    focusVal: document.getElementById('ld-focus-val'),
    thinLines: document.getElementById('ld-thin-lines'),
    subject: document.getElementById('ld-subject'),
    promptPresets: document.getElementById('ld-prompt-presets'),

    btnGenerate: document.getElementById('ld-btn-generate'),
    status: document.getElementById('ld-status'),
    progressWrap: document.getElementById('ld-progress-wrap'),
    progressLabel: document.getElementById('ld-progress-label'),
    progressBar: document.getElementById('ld-progress-bar'),
    localPreviewRow: document.getElementById('ld-local-preview-row'),
    btnLocalPreview: document.getElementById('ld-btn-local-preview'),

    resultActions: document.getElementById('ld-result-actions'),
    btnSave: document.getElementById('ld-btn-save'),
    downloadLink: document.getElementById('ld-download-link'),
    saveHint: document.getElementById('ld-save-hint'),
  };

  let currentRef = null; // { artworkId, localId, sampleKey, title, imageSrc }
  let stageSource = null; // { stageIndex, stageTitle, imageSrc } | null
  let layerSimLoadedKey = null;
  let savedDrawings = []; // LineDrawingOut[]
  let activeResultUrl = null; // currently shown line drawing URL (generated blob URL or saved image_path)
  let activeResultCaption = 'Line Drawing';
  let activeSavedId = null; // id of selected saved drawing if viewing a saved one
  let pendingBlob = null; // unsaved generated Blob
  let pendingBlobUrl = null;
  let pendingSettings = null;
  let viewMode = 'side-by-side'; // 'side-by-side' | 'lines' | 'overlay' | 'original'
  let overlayOpacity = 75;
  let isGenerating = false;
  let activeLdRunSeq = 0;
  let activeStep = 'lines'; // 'lines' | 'pbn' | 'layers'
  let currentSignedIn = false;
  let peekingOriginal = false;

  const isMobileViewport = () => window.matchMedia('(max-width: 768px)').matches;
  const isStackedViewport = () => window.matchMedia('(max-width: 900px)').matches;
  const MOBILE_LD_MODES = ['lines', 'overlay', 'original'];

  const settings = loadSavedSettings();

  function syncFoldMeta() {
    if (!dom.foldMeta) return;
    dom.foldMeta.textContent = `Edge ${settings.edgeThreshold} · Focus ${settings.featureFocus}${
      settings.thinLines ? ' · Thin' : ''
    }`;
  }

  function syncControlsFold(preferCollapsedOnMobile = false) {
    if (!dom.controlsFold) return;
    if (!isStackedViewport()) {
      dom.controlsFold.open = true;
    } else if (preferCollapsedOnMobile) {
      dom.controlsFold.open = false;
    }
  }

  function setStep(step) {
    activeStep = step === 'pbn' ? 'pbn' : step === 'layers' ? 'layers' : 'lines';
    const isPbn = activeStep === 'pbn';
    const isLayers = activeStep === 'layers';
    const isLines = activeStep === 'lines';
    dom.ldWorkspace.classList.toggle('hidden', !isLines);
    dom.pbnWorkspace.classList.toggle('hidden', !isPbn);
    dom.layerSimWorkspace?.classList.toggle('hidden', !isLayers);
    dom.stepLinesBtn.classList.toggle('active', isLines);
    dom.stepPbnBtn.classList.toggle('active', isPbn);
    dom.stepLayersBtn?.classList.toggle('active', isLayers);
    pbnCtrl.setActive(isPbn);
    layerSimCtrl.setActive(isLayers);
    if (dom.titleKicker) {
      dom.titleKicker.textContent = isLayers
        ? 'Layer Simulator'
        : isPbn
          ? 'Paint-by-Numbers'
          : 'Line Drawing';
    }
    onStepChange?.(activeStep, currentRef);
    if (isStackedViewport()) {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  const layerSimCtrl = createLayerSimulatorController({
    onBackToLines: () => setStep('lines'),
    onStageToLineDrawing: ({ stageIndex, stageTitle, imageSrc }) => {
      openStageAsLineDrawing({ stageIndex, stageTitle, imageSrc });
    },
    onOpenInMixer,
    onPromoteArtwork,
    onJobStateChange,
  });

  const pbnCtrl = createPaintByNumbersController({
    onBackToLines: () => setStep('lines'),
    onJobStateChange,
    onSaveSheet: async (blob, pbnSettings) => {
      if (!currentRef || !onSaveDrawing) return;
      const saved = await onSaveDrawing(currentRef, blob, pbnSettings);
      if (saved) {
        if (saved.artwork_id && !currentRef.artworkId) {
          currentRef.artworkId = saved.artwork_id;
        }
        savedDrawings = [saved, ...savedDrawings.filter((item) => item.id !== saved.id)];
        renderSavedStrip();
      }
      return saved;
    },
  });

  async function openPaintByNumbers() {
    if (!currentRef) return;
    setStep('pbn');
    await pbnCtrl.open({
      title: currentRef.title,
      imageSrc: currentRef.imageSrc,
      lineDrawingUrl: activeResultUrl || null,
      subjectPrompt: settings.subjectPrompt,
    });
  }

  function getRefKey(ref) {
    if (!ref) return null;
    return `${ref.artworkId ?? ''}|${ref.localId ?? ''}|${ref.sampleKey ?? ''}|${ref.imageSrc ?? ''}`;
  }

  function getActiveSourceImageSrc() {
    return stageSource?.imageSrc || currentRef?.imageSrc || '';
  }

  async function openLayerSimulator() {
    if (!currentRef) return;
    setStep('layers');
    const key = getRefKey(currentRef);
    if (layerSimLoadedKey === key) {
      layerSimCtrl.resumeIfActive?.();
      return;
    }
    layerSimLoadedKey = key;
    await layerSimCtrl.open({
      ...currentRef,
      lineDrawingUrl: activeResultUrl,
      isSignedIn: currentSignedIn,
    });
  }

  async function openStageAsLineDrawing({ stageIndex, stageTitle, imageSrc }) {
    if (!currentRef || !imageSrc) return;
    stageSource = {
      stageIndex,
      stageTitle: stageTitle || `Stage ${stageIndex}`,
      imageSrc,
    };
    settings.edgeThreshold = 99;
    settings.featureFocus = 1;
    settings.thinLines = false;
    settings.subjectPrompt = '';
    applySettingsToDom();
    setStep('lines');
    renderStage();
    await runGenerate();
  }

  function syncPromptPresetPills() {
    if (!dom.promptPresets) return;
    const cur = settings.subjectPrompt.trim().toLowerCase();
    dom.promptPresets.querySelectorAll('.pill').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.prompt || '').trim().toLowerCase() === cur);
    });
  }

  function applySettingsToDom() {
    dom.threshold.value = String(settings.edgeThreshold);
    dom.thresholdVal.textContent = String(settings.edgeThreshold);
    dom.focus.value = String(settings.featureFocus);
    dom.focusVal.textContent = String(settings.featureFocus);
    dom.thinLines.setAttribute('aria-checked', String(settings.thinLines));
    dom.thinLines.classList.toggle('checked', settings.thinLines);
    dom.subject.value = settings.subjectPrompt;
    syncPromptPresetPills();
    syncFoldMeta();
  }

  function revokePendingUrl() {
    if (pendingBlobUrl) {
      URL.revokeObjectURL(pendingBlobUrl);
      pendingBlobUrl = null;
    }
  }

  function setStatus(text, kind = '') {
    dom.status.textContent = text;
    dom.status.className = `ld-status ${kind}`.trim();
    dom.status.classList.toggle('hidden', !text);
  }

  function renderStage() {
    if (!currentRef) return;
    const hasResult = Boolean(activeResultUrl);
    const activeSrc = getActiveSourceImageSrc();

    dom.refImg.src = activeSrc;
    dom.overlayBaseImg.src = activeSrc;
    if (dom.refCaption) {
      dom.refCaption.textContent = stageSource ? stageSource.stageTitle : 'Artwork';
    }
    if (dom.stageSourceBanner) {
      dom.stageSourceBanner.classList.toggle('hidden', !stageSource);
      if (stageSource && dom.stageSourceLabel) {
        dom.stageSourceLabel.textContent = stageSource.stageTitle;
      }
    }

    // On compact mobile screens replace cramped side-by-side with full-width Lines view
    const rawMode = hasResult ? viewMode : 'original';
    const baseMode = isMobileViewport() && rawMode === 'side-by-side' ? (hasResult ? 'lines' : 'original') : rawMode;
    const effectiveMode = peekingOriginal && hasResult ? 'original' : baseMode;

    // Disable result-only modes when no line drawing exists yet
    dom.modeGroup.querySelectorAll('.seg').forEach((btn) => {
      const m = btn.dataset.mode;
      const needsResult = m !== 'original';
      btn.disabled = needsResult && !hasResult;
      btn.classList.toggle('active', m === baseMode);
    });

    dom.overlayOpacityWrap.classList.toggle('hidden', baseMode !== 'overlay');
    dom.btnPeekOrig?.classList.toggle('hidden', !hasResult || baseMode === 'original');
    dom.btnPeekOrig?.classList.toggle('active', peekingOriginal);
    dom.swipeBar?.classList.toggle('hidden', !hasResult);
    dom.swipeDots?.querySelectorAll('.swipe-dot').forEach((dot) => {
      dot.classList.toggle('active', dot.dataset.mode === baseMode);
    });

    dom.stageWell.classList.toggle('mode-side-by-side', effectiveMode === 'side-by-side');
    dom.refPane.classList.toggle('hidden', effectiveMode === 'lines' || effectiveMode === 'overlay');
    dom.resultPane.classList.toggle('hidden', effectiveMode === 'original' || effectiveMode === 'overlay');
    dom.overlayPane.classList.toggle('hidden', effectiveMode !== 'overlay');
    dom.stageHint.classList.toggle('hidden', hasResult);

    if (hasResult) {
      dom.resultImg.src = activeResultUrl;
      dom.overlayLinesImg.src = activeResultUrl;
      dom.overlayLinesImg.style.opacity = String(overlayOpacity / 100);
      dom.resultCaption.textContent = activeResultCaption;
      dom.downloadLink.href = activeResultUrl;
      const dlTitle = stageSource
        ? `${currentRef.title || 'artwork'}-stage-${stageSource.stageIndex}`
        : currentRef.title;
      dom.downloadLink.download = safeDownloadName(dlTitle);
    }

    // Show result actions whenever a drawing is displayed (Save enabled only for unsaved blobs)
    dom.resultActions.classList.toggle('hidden', !hasResult);
    dom.stepPbnBtn.disabled = false;
    dom.btnSave.classList.toggle('hidden', !pendingBlob);
    if (pendingBlob) {
      dom.btnSave.disabled = false;
      dom.btnSave.textContent = 'Save to artwork';
    }
  }

  function renderSavedStrip() {
    dom.savedCount.textContent = savedDrawings.length ? `(${savedDrawings.length})` : '';
    dom.savedList.innerHTML = '';

    if (!savedDrawings.length) {
      dom.savedList.innerHTML =
        '<p class="tiny muted ld-saved-empty">No saved line drawings for this artwork yet. Generate one and click <strong>Save to artwork</strong> to keep it here.</p>';
      return;
    }

    for (const d of savedDrawings) {
      const card = document.createElement('div');
      card.className = `ld-saved-card${activeSavedId === d.id ? ' active' : ''}`;
      const badge = formatSettingsBadge(d.settings_json);

      card.innerHTML = `
        <button type="button" class="ld-saved-thumb-btn" title="View this line drawing">
          <img src="${d.image_path}" alt="Saved line drawing" />
        </button>
        <div class="ld-saved-meta">
          <span class="ld-saved-badge" title="${badge}">${badge || 'Saved guide'}</span>
          <div class="ld-saved-card-actions">
            <button type="button" class="ld-icon-btn act-inspect" title="Inspect large">⤢</button>
            <a class="ld-icon-btn" href="${d.image_path}" download="${safeDownloadName(currentRef?.title)}" title="Download PNG">↓</a>
            <button type="button" class="ld-icon-btn act-del" title="Delete">&times;</button>
          </div>
        </div>
      `;

      card.querySelector('.ld-saved-thumb-btn').addEventListener('click', () => {
        activeSavedId = d.id;
        activeResultUrl = d.image_path;
        activeResultCaption = badge ? `Saved · ${badge}` : 'Saved Line Drawing';
        pendingBlob = null;
        if (viewMode === 'original') viewMode = 'side-by-side';
        renderStage();
        renderSavedStrip();
      });

      card.querySelector('.act-inspect').addEventListener('click', () => {
        onInspectImage?.(d.image_path, `${currentRef?.title || 'Artwork'} · Line Drawing`);
      });

      card.querySelector('.act-del').addEventListener('click', async () => {
        if (!confirm('Delete this saved line drawing?')) return;
        try {
          await onDeleteDrawing?.(currentRef, d.id);
          savedDrawings = savedDrawings.filter((item) => item.id !== d.id);
          if (activeSavedId === d.id) {
            activeSavedId = null;
            if (savedDrawings.length > 0) {
              const next = savedDrawings[0];
              activeSavedId = next.id;
              activeResultUrl = next.image_path;
              const nextBadge = formatSettingsBadge(next.settings_json);
              activeResultCaption = nextBadge ? `Saved · ${nextBadge}` : 'Saved Line Drawing';
            } else {
              activeResultUrl = null;
            }
          }
          renderStage();
          renderSavedStrip();
        } catch (err) {
          setStatus(`Could not delete: ${err.message}`, 'error');
        }
      });

      dom.savedList.appendChild(card);
    }
  }

  function setProgress(active, pct = 0, label = '') {
    if (!dom.progressWrap) return;
    dom.progressWrap.classList.toggle('hidden', !active);
    if (active) {
      if (dom.progressLabel && label) dom.progressLabel.textContent = label;
      if (dom.progressBar) dom.progressBar.style.width = `${Math.max(4, Math.min(100, pct))}%`;
    }
  }

  function toServerSourcePath(url) {
    const clean = String(url || '').trim();
    if (clean.startsWith('/api/media/') || clean.startsWith('./assets/') || clean.startsWith('/assets/')) {
      return clean;
    }
    if (clean.startsWith('assets/')) return `/${clean}`;
    return null;
  }

  async function runGenerate() {
    if (!currentRef || isGenerating) return;
    const mySeq = ++activeLdRunSeq;
    const targetRefKey = getRefKey(currentRef);
    isGenerating = true;
    dom.btnGenerate.disabled = true;
    dom.localPreviewRow.classList.add('hidden');
    setProgress(true, 6, 'Starting line extractor…');
    setStatus('Starting background line extractor…', 'busy');

    try {
      const sourceUrl = getActiveSourceImageSrc();
      const serverPath = toServerSourcePath(sourceUrl);
      let blob = null;
      if (!serverPath) {
        setStatus('Uploading artwork…', 'busy');
        const imgRes = await fetch(sourceUrl, { credentials: 'same-origin' });
        if (!imgRes.ok) throw new Error(`Could not fetch artwork image (${imgRes.status}).`);
        blob = await imgRes.blob();
      }

      const initialLabel = stageSource
        ? `Extracting lines from ${stageSource.stageTitle}…`
        : settings.subjectPrompt.trim()
          ? 'Detecting subject & extracting lines…'
          : 'Extracting full-image lines…';
      setStatus(initialLabel, 'busy');
      setProgress(true, 10, initialLabel);

      const t0 = performance.now();
      const started = await api.startLineDrawingJob({
        blob,
        sourcePath: serverPath,
        artworkId: currentRef.artworkId ?? null,
        title: currentRef.title || 'Line Drawing',
        edgeThreshold: settings.edgeThreshold,
        featureFocus: settings.featureFocus,
        subjectPrompt: settings.subjectPrompt,
        thinLines: settings.thinLines,
      });
      onJobStateChange?.({ active: true, job: started });

      const watched = await api.watchBackgroundJob(started.job_id, {
        resultType: 'blob',
        onProgress: (snap) => {
          if (mySeq !== activeLdRunSeq) return;
          const pct = snap?.progress_pct ?? 15;
          const lbl = snap?.label || initialLabel;
          setProgress(true, pct, lbl);
          setStatus(lbl, 'busy');
        },
      });
      onJobStateChange?.({ active: false, job: watched.job, event: 'complete' });

      if (mySeq !== activeLdRunSeq || getRefKey(currentRef) !== targetRefKey) {
        return;
      }

      const resultBlob = watched.blob;
      const meta = watched.meta || {};
      const elapsedSec = ((meta.elapsedMs ?? (performance.now() - t0)) / 1000).toFixed(2);

      revokePendingUrl();
      pendingBlob = resultBlob;
      pendingBlobUrl = URL.createObjectURL(resultBlob);
      pendingSettings = {
        edge_threshold: settings.edgeThreshold,
        feature_focus: settings.featureFocus,
        thin_lines: settings.thinLines,
        subject_prompt: settings.subjectPrompt,
        source: meta.engine || 'onnx-cpu',
        ...(stageSource
          ? { stage_index: stageSource.stageIndex, stage_title: stageSource.stageTitle }
          : {}),
      };
      activeSavedId = null;
      activeResultUrl = pendingBlobUrl;
      const stagePrefix = stageSource ? `S${stageSource.stageIndex} · ` : '';
      activeResultCaption = `${stagePrefix}Edge ${settings.edgeThreshold} · Focus ${settings.featureFocus}${
        settings.thinLines ? ' · Thin' : ''
      }`;
      if (viewMode === 'original') viewMode = isMobileViewport() ? 'lines' : 'side-by-side';

      let maskNote = ' · full scene';
      if (meta.usedMask) {
        maskNote = ` · isolated ${meta.boxes} ${meta.boxes === 1 ? 'subject' : 'subjects'}`;
      } else if (meta.boxes > 0) {
        maskNote = ` · matched ${meta.boxes} ${meta.boxes === 1 ? 'subject' : 'subjects'} (full scene)`;
      } else if (settings.subjectPrompt.trim()) {
        maskNote = ' · no subject match (showing full scene)';
      }
      const cacheNote = meta.cacheHit ? ' (cached)' : '';
      setStatus(`Done in ${elapsedSec}s${maskNote}${cacheNote}`, 'ok');
      syncControlsFold(true);
      renderStage();
      renderSavedStrip();
      if (isStackedViewport()) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (err) {
      if (err?.code === 'detached') return;
      onJobStateChange?.({ active: false, event: 'error' });
      if (mySeq === activeLdRunSeq) {
        setStatus(err.message || 'Line drawing generation failed.', 'error');
        dom.localPreviewRow.classList.remove('hidden');
      }
    } finally {
      if (mySeq === activeLdRunSeq) {
        isGenerating = false;
        dom.btnGenerate.disabled = false;
        setProgress(false);
      }
    }
  }

  async function runLocalPreview() {
    if (!currentRef || isGenerating) return;
    isGenerating = true;
    dom.btnGenerate.disabled = true;
    dom.btnLocalPreview.disabled = true;
    setStatus('Tracing edges locally in browser…', 'busy');

    try {
      const resultBlob = await generateLocalEdgePreviewBlob(getActiveSourceImageSrc(), settings);
      revokePendingUrl();
      pendingBlob = resultBlob;
      pendingBlobUrl = URL.createObjectURL(resultBlob);
      pendingSettings = {
        edge_threshold: settings.edgeThreshold,
        feature_focus: settings.featureFocus,
        thin_lines: settings.thinLines,
        subject_prompt: settings.subjectPrompt,
        source: 'local_preview',
        ...(stageSource
          ? { stage_index: stageSource.stageIndex, stage_title: stageSource.stageTitle }
          : {}),
      };
      activeSavedId = null;
      activeResultUrl = pendingBlobUrl;
      activeResultCaption = `Local preview · Edge ${settings.edgeThreshold} · Focus ${settings.featureFocus}${
        settings.thinLines ? ' · Thin' : ''
      }`;
      if (viewMode === 'original') viewMode = 'side-by-side';
      setStatus('Showing quick browser edge preview (server line extractor was unavailable).', 'info');
      renderStage();
      renderSavedStrip();
    } catch (err) {
      setStatus(`Local preview failed: ${err.message}`, 'error');
    } finally {
      isGenerating = false;
      dom.btnGenerate.disabled = false;
      dom.btnLocalPreview.disabled = false;
    }
  }

  async function runSave() {
    if (!currentRef || !pendingBlob) return;
    dom.btnSave.disabled = true;
    dom.btnSave.textContent = 'Saving…';

    try {
      const saved = await onSaveDrawing(currentRef, pendingBlob, pendingSettings || {});
      if (saved) {
        if (saved.artwork_id && !currentRef.artworkId) {
          currentRef.artworkId = saved.artwork_id;
        }
        savedDrawings = [saved, ...savedDrawings.filter((item) => item.id !== saved.id)];
        pendingBlob = null;
        revokePendingUrl();
        activeSavedId = saved.id;
        activeResultUrl = saved.image_path;
        const badge = formatSettingsBadge(saved.settings_json);
        activeResultCaption = badge ? `Saved · ${badge}` : 'Saved Line Drawing';
        setStatus('Saved to artwork.', 'ok');
        renderStage();
        renderSavedStrip();
      }
    } catch (err) {
      setStatus(`Save failed: ${err.message}`, 'error');
      dom.btnSave.disabled = false;
      dom.btnSave.textContent = 'Save to artwork';
    }
  }

  // Bind control events once
  applySettingsToDom();

  dom.btnBack.addEventListener('click', () => onBack?.());

  dom.threshold.addEventListener('input', () => {
    settings.edgeThreshold = Number(dom.threshold.value);
    dom.thresholdVal.textContent = String(settings.edgeThreshold);
    syncFoldMeta();
    persistSettings(settings);
  });

  dom.focus.addEventListener('input', () => {
    settings.featureFocus = Number(dom.focus.value);
    dom.focusVal.textContent = String(settings.featureFocus);
    syncFoldMeta();
    persistSettings(settings);
  });

  dom.thinLines.addEventListener('click', () => {
    settings.thinLines = !settings.thinLines;
    dom.thinLines.setAttribute('aria-checked', String(settings.thinLines));
    dom.thinLines.classList.toggle('checked', settings.thinLines);
    syncFoldMeta();
    persistSettings(settings);
  });

  dom.subject.addEventListener('input', () => {
    settings.subjectPrompt = dom.subject.value;
    syncPromptPresetPills();
    persistSettings(settings);
  });

  dom.promptPresets?.addEventListener('click', (e) => {
    const btn = e.target.closest('.pill');
    if (!btn) return;
    settings.subjectPrompt = btn.dataset.prompt ?? '';
    dom.subject.value = settings.subjectPrompt;
    syncPromptPresetPills();
    persistSettings(settings);
  });

  dom.modeGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg');
    if (!btn || btn.disabled) return;
    viewMode = btn.dataset.mode;
    renderStage();
  });

  dom.overlayOpacity.addEventListener('input', () => {
    overlayOpacity = Number(dom.overlayOpacity.value);
    dom.overlayOpacityVal.textContent = `${overlayOpacity}%`;
    dom.overlayLinesImg.style.opacity = String(overlayOpacity / 100);
  });

  dom.btnGenerate.addEventListener('click', runGenerate);
  dom.btnLocalPreview.addEventListener('click', runLocalPreview);
  dom.btnSave.addEventListener('click', runSave);
  dom.btnBackToStage?.addEventListener('click', () => openLayerSimulator());
  dom.btnResetSource?.addEventListener('click', () => {
    stageSource = null;
    renderStage();
    setStatus('Switched back to original artwork.', 'info');
  });
  dom.btnPbn.addEventListener('click', openPaintByNumbers);
  dom.btnLayers?.addEventListener('click', openLayerSimulator);
  dom.btnPbnLayers?.addEventListener('click', openLayerSimulator);
  dom.stepLinesBtn.addEventListener('click', () => setStep('lines'));
  dom.stepPbnBtn.addEventListener('click', openPaintByNumbers);
  dom.stepLayersBtn?.addEventListener('click', openLayerSimulator);

  dom.resultImg.addEventListener('click', () => {
    if (activeResultUrl) {
      onInspectImage?.(activeResultUrl, `${currentRef?.title || 'Artwork'} · Line Drawing`);
    }
  });

  // Mobile press-and-hold peek at original artwork (prevents iOS text selection & callout)
  if (dom.btnPeekOrig) {
    const startPeek = (e) => {
      if (e.button && e.button !== 0) return;
      e.preventDefault();
      window.getSelection?.()?.removeAllRanges?.();
      try {
        dom.btnPeekOrig.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore if pointer capture is unsupported for this event type
      }
      if (peekingOriginal) return;
      peekingOriginal = true;
      renderStage();
    };
    const endPeek = () => {
      if (!peekingOriginal) return;
      peekingOriginal = false;
      renderStage();
    };
    dom.btnPeekOrig.addEventListener('pointerdown', startPeek);
    dom.btnPeekOrig.addEventListener('pointerup', endPeek);
    dom.btnPeekOrig.addEventListener('pointercancel', endPeek);
    dom.btnPeekOrig.addEventListener('lostpointercapture', endPeek);
    dom.btnPeekOrig.addEventListener('pointerleave', (e) => {
      if (dom.btnPeekOrig.hasPointerCapture?.(e.pointerId)) return;
      endPeek();
    });
    dom.btnPeekOrig.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        window.getSelection?.()?.removeAllRanges?.();
        if (!peekingOriginal) {
          peekingOriginal = true;
          renderStage();
        }
      },
      { passive: false }
    );
    dom.btnPeekOrig.addEventListener('touchend', (e) => {
      e.preventDefault();
      endPeek();
    });
    dom.btnPeekOrig.addEventListener('touchcancel', (e) => {
      e.preventDefault();
      endPeek();
    });
    dom.btnPeekOrig.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.btnPeekOrig.addEventListener('selectstart', (e) => e.preventDefault());
    window.addEventListener('blur', endPeek);
  }

  // Mobile horizontal swipe on stage cycles Lines <-> Overlay <-> Original cleanly
  let ldSwipeStart = null;
  dom.stageWell.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1 || !activeResultUrl) return;
      ldSwipeStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    },
    { passive: true }
  );
  dom.stageWell.addEventListener(
    'touchend',
    (e) => {
      if (!ldSwipeStart || !activeResultUrl || !isMobileViewport()) {
        ldSwipeStart = null;
        return;
      }
      const t = e.changedTouches[0];
      const dx = t.clientX - ldSwipeStart.x;
      const dy = t.clientY - ldSwipeStart.y;
      ldSwipeStart = null;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        const cur = MOBILE_LD_MODES.includes(viewMode) ? viewMode : 'lines';
        const idx = MOBILE_LD_MODES.indexOf(cur);
        const nextIdx = (idx + (dx < 0 ? 1 : -1) + MOBILE_LD_MODES.length) % MOBILE_LD_MODES.length;
        viewMode = MOBILE_LD_MODES[nextIdx];
        renderStage();
      }
    },
    { passive: true }
  );

  // Keep layout synced if viewport resizes across mobile/desktop breakpoint
  window.matchMedia('(max-width: 900px)').addEventListener('change', () => {
    syncControlsFold(false);
    renderStage();
  });
  window.matchMedia('(max-width: 768px)').addEventListener('change', () => renderStage());

  return {
    async open(ref, drawings = [], { isSignedIn = false, initialStep = 'lines' } = {}) {
      revokePendingUrl();
      activeLdRunSeq += 1;
      isGenerating = false;
      dom.btnGenerate.disabled = false;
      setProgress(false);
      currentRef = { ...ref };
      stageSource = null;
      layerSimLoadedKey = null;
      currentSignedIn = Boolean(isSignedIn);
      savedDrawings = Array.isArray(drawings) ? [...drawings] : [];
      pendingBlob = null;
      pendingSettings = null;
      activeSavedId = null;
      activeResultUrl = null;
      dom.localPreviewRow.classList.add('hidden');
      setStatus('');
      pbnCtrl.reset();
      layerSimCtrl.reset();

      dom.refTitle.textContent = currentRef.title || 'Artwork';
      dom.saveHint.textContent = isSignedIn
        ? 'Saves directly onto this artwork.'
        : 'Sign in with Google to persist saved drawings across sessions (saved for this session only while signed out).';

      // Auto-select latest saved drawing if present so user sees it right away
      if (savedDrawings.length > 0) {
        const latest = savedDrawings[0];
        activeSavedId = latest.id;
        activeResultUrl = latest.image_path;
        const badge = formatSettingsBadge(latest.settings_json);
        activeResultCaption = badge ? `Saved · ${badge}` : 'Saved Line Drawing';
        viewMode = isMobileViewport() ? 'lines' : 'side-by-side';
        syncControlsFold(true);
      } else {
        viewMode = 'original';
        if (dom.controlsFold) dom.controlsFold.open = true;
      }
      peekingOriginal = false;

      renderStage();
      renderSavedStrip();

      if (initialStep === 'pbn') {
        await openPaintByNumbers();
      } else if (initialStep === 'layers') {
        await openLayerSimulator();
      } else {
        setStep('lines');
      }
    },

    updateSavedDrawings(drawings = []) {
      if (!currentRef) return;
      savedDrawings = Array.isArray(drawings) ? [...drawings] : [];
      const wasPlaceholder = activeSavedId === 0;
      if ((wasPlaceholder || (!activeResultUrl && !pendingBlob)) && savedDrawings.length > 0) {
        const latest = savedDrawings[0];
        activeSavedId = latest.id;
        activeResultUrl = latest.image_path;
        const badge = formatSettingsBadge(latest.settings_json);
        activeResultCaption = badge ? `Saved · ${badge}` : 'Saved Line Drawing';
        if (viewMode === 'original') {
          viewMode = isMobileViewport() ? 'lines' : 'side-by-side';
        }
        renderStage();
      } else if (wasPlaceholder && savedDrawings.length === 0) {
        activeSavedId = null;
        if (!pendingBlob) {
          activeResultUrl = null;
          viewMode = 'original';
        }
        renderStage();
      }
      renderSavedStrip();
    },

    getCurrentRef() {
      return currentRef;
    },

    setSignedIn(isSignedIn) {
      currentSignedIn = Boolean(isSignedIn);
      dom.saveHint.textContent = isSignedIn
        ? 'Saves directly onto this artwork.'
        : 'Sign in with Google to persist saved drawings across sessions (saved for this session only while signed out).';
    },
  };
}
