/**
 * Step 3: Interactive Layered Painting Simulator Controller.
 *
 * Supports:
 *  - Bundled $0 pre-rendered London · Sunset Terrace demo (works signed out!)
 *  - Phase 1 Gemini VLM Master Painter Strategist (SSE with heartbeats) + editable stage plan
 *  - Phase 2 Geometry-Locked Reverse Peel background job SSE + Cancel + Resume + single-stage re-peel
 *  - Clear recoverable error banners, live elapsed timer, bounded auto-reattach, and Run Diagnostics drawer
 *  - 4 HTML5 Canvas 2D viewing modes:
 *      1. Stage View (plus Space / button hold-to-peek finished painting)
 *      2. Split Wipe (Prev | Current draggable curtain, touch + mouse)
 *      3. New Paint Highlight (cached perceptual OKLab ΔE field -> sub-3ms threshold scrubbing)
 *      4. Line Drawing Registration Overlay (0–80%, using Step 1 lines / demo lines / Sobel fallback)
 *  - 1-click "Mix in Shed →" routing into Art Studio's Paint Mixer tab with targetHex
 */

import * as api from './api.js';
import { hexToRgb, rgbToOklab, rgbToOklch } from './color.js';

const DRYING_LABELS = {
  wet_on_wet: { label: 'Wet-on-Wet', cls: 'dry-wet' },
  tacky_lean: { label: 'Tacky Lean', cls: 'dry-tacky' },
  let_dry: { label: 'Let Touch-Dry', cls: 'dry-break' },
};

const TECHNIQUE_LABELS = {
  toned_ground: 'Toned Ground',
  underdrawing_wash: 'Line Drawing & Wash',
  thin_wash: 'Thin Wash',
  wet_on_wet: 'Wet-on-Wet',
  dry_brush_scumble: 'Dry-Brush Scumble',
  opaque_block_in: 'Opaque Block-In',
  linear_overstroke: 'Linear Over-Stroke',
  impasto_accent: 'Impasto Accent',
};

const SPATIAL_SCHEME_LABELS = {
  back_to_front: 'Back → Front',
  left_to_right: 'Left → Middle → Right',
  right_to_left: 'Right → Middle → Left',
  top_to_bottom: 'Top → Middle → Bottom',
  surroundings_to_focal: 'Surroundings → Focal',
};

const DIFF_MAX_DIM = 960;
const MAX_STREAM_RECONNECTS = 2;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatElapsed(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function loadImg(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load image: ${src}`));
    img.src = src;
  });
}

function hexValueStep(hex) {
  try {
    const { r, g, b } = hexToRgb(hex);
    const { L } = rgbToOklch(r, g, b);
    return Math.max(1, Math.min(9, Math.round((L * 8 + 1) * 10) / 10)).toFixed(1);
  } catch {
    return '—';
  }
}

function buildFallbackLineCanvas(srcImg, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(srcImg, 0, 0, w, h);
  const src = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    gray[i] = 0.299 * src[p] + 0.587 * src[p + 1] + 0.114 * src[p + 2];
  }
  const out = ctx.createImageData(w, h);
  const d = out.data;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = -gray[i - w - 1] + gray[i - w + 1] - 2 * gray[i - 1] + 2 * gray[i + 1] - gray[i + w - 1] + gray[i + w + 1];
      const gy = -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1] + gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1];
      const mag = Math.hypot(gx, gy);
      const v = mag > 38 ? Math.max(20, Math.round(255 - (mag - 38) * 3.0)) : 255;
      const p = i * 4;
      d[p] = v;
      d[p + 1] = v;
      d[p + 2] = v;
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  return c;
}

export function createLayerSimulatorController({
  onBackToLines,
  onStageToLineDrawing,
  onOpenInMixer,
  onPromoteArtwork,
  onJobStateChange,
} = {}) {
  const dom = {
    workspace: document.getElementById('layer-sim-workspace'),
    modeGroup: document.getElementById('ls-view-modes'),
    btnStageLines: document.getElementById('ls-btn-stage-lines'),
    btnPeekFinal: document.getElementById('ls-btn-peek-final'),
    lineOpacityWrap: document.getElementById('ls-line-opacity-wrap'),
    lineOpacity: document.getElementById('ls-line-opacity'),
    lineOpacityVal: document.getElementById('ls-line-opacity-val'),
    diffThreshWrap: document.getElementById('ls-diff-thresh-wrap'),
    diffThresh: document.getElementById('ls-diff-thresh'),
    diffThreshVal: document.getElementById('ls-diff-thresh-val'),

    stageWell: document.getElementById('ls-stage-well'),
    canvasFrame: document.getElementById('ls-canvas-frame'),
    canvas: document.getElementById('ls-canvas'),
    wipeHandle: document.getElementById('ls-wipe-handle'),
    wipeLabels: document.getElementById('ls-wipe-labels'),
    wipePrevLabel: document.getElementById('ls-wipe-prev-label'),
    wipeCurrLabel: document.getElementById('ls-wipe-curr-label'),
    stageBadge: document.getElementById('ls-stage-badge'),
    loadingScrim: document.getElementById('ls-loading-scrim'),
    progressText: document.getElementById('ls-progress-text'),
    progressSub: document.getElementById('ls-progress-sub'),
    progressBar: document.getElementById('ls-progress-bar'),
    btnCancelOp: document.getElementById('ls-btn-cancel-op'),

    emptyCard: document.getElementById('ls-empty-card'),
    emptyTier: document.getElementById('ls-empty-tier'),
    btnAnalyzeRender: document.getElementById('ls-btn-analyze-render'),
    btnAnalyze: document.getElementById('ls-btn-analyze'),
    btnLoadDemo: document.getElementById('ls-btn-load-demo'),
    emptyNote: document.getElementById('ls-empty-note'),

    filmstripBar: document.getElementById('ls-filmstrip-bar'),
    btnPrev: document.getElementById('ls-prev-stage'),
    btnNext: document.getElementById('ls-next-stage'),
    stageIndicator: document.getElementById('ls-stage-indicator'),
    swipeHint: document.getElementById('ls-swipe-hint'),
    filmstrip: document.getElementById('ls-filmstrip'),

    btnBackLines: document.getElementById('ls-btn-back-lines'),
    planSubtitle: document.getElementById('ls-plan-subtitle'),
    demoPill: document.getElementById('ls-demo-pill'),
    panelTabs: document.getElementById('ls-panel-tabs'),
    status: document.getElementById('ls-status'),

    errorBanner: document.getElementById('ls-error-banner'),
    errorTitle: document.getElementById('ls-error-title'),
    errorDetail: document.getElementById('ls-error-detail'),
    btnErrorResume: document.getElementById('ls-btn-error-resume'),
    btnErrorRetry: document.getElementById('ls-btn-error-retry'),
    btnErrorDismiss: document.getElementById('ls-btn-error-dismiss'),

    strategyFold: document.getElementById('ls-strategy-fold'),
    groundMeta: document.getElementById('ls-ground-meta'),
    artistSummary: document.getElementById('ls-artist-summary'),
    groundChip: document.getElementById('ls-ground-chip'),
    groundName: document.getElementById('ls-ground-name'),
    groundEvidence: document.getElementById('ls-ground-evidence'),
    btnMixGround: document.getElementById('ls-btn-mix-ground'),
    briefCard: document.getElementById('ls-brief-card'),
    briefGenre: document.getElementById('ls-brief-genre'),
    briefOverlaysPill: document.getElementById('ls-brief-overlays-pill'),
    briefSubject: document.getElementById('ls-brief-subject'),
    briefLists: document.getElementById('ls-brief-lists'),

    studioPane: document.getElementById('ls-studio-pane'),
    stageBadges: document.getElementById('ls-stage-badges'),
    cardTitle: document.getElementById('ls-card-title'),
    cardBrush: document.getElementById('ls-card-brush'),
    aidBanner: document.getElementById('ls-aid-banner'),
    aidNote: document.getElementById('ls-aid-note'),
    btnApplyLines: document.getElementById('ls-btn-apply-lines'),
    cardNotes: document.getElementById('ls-card-notes'),
    btnSaveNotes: document.getElementById('ls-btn-save-notes'),
    mixesList: document.getElementById('ls-mixes-list'),
    repeelFold: document.getElementById('ls-repeel-fold'),
    repeelPrompt: document.getElementById('ls-repeel-prompt'),
    repeelCascade: document.getElementById('ls-repeel-cascade'),
    btnRepeel: document.getElementById('ls-btn-repeel'),

    plannerPane: document.getElementById('ls-planner-pane'),
    planTier: document.getElementById('ls-plan-tier'),
    briefEditFold: document.getElementById('ls-brief-edit-fold'),
    briefEditMeta: document.getElementById('ls-brief-edit-meta'),
    editBriefAreas: document.getElementById('ls-edit-brief-areas'),
    editBriefKeep: document.getElementById('ls-edit-brief-keep'),
    editBriefOverlays: document.getElementById('ls-edit-brief-overlays'),
    editBriefForbid: document.getElementById('ls-edit-brief-forbid'),
    planStagesList: document.getElementById('ls-plan-stages-list'),
    btnAddStage: document.getElementById('ls-btn-add-stage'),
    btnSavePlan: document.getElementById('ls-btn-save-plan'),
    btnResume: document.getElementById('ls-btn-resume'),
    btnRender: document.getElementById('ls-btn-render'),
    btnReanalyze: document.getElementById('ls-btn-reanalyze'),
    btnDeletePlan: document.getElementById('ls-btn-delete-plan'),

    diagFold: document.getElementById('ls-diag-fold'),
    diagMeta: document.getElementById('ls-diag-meta'),
    diagLog: document.getElementById('ls-diag-log'),
    btnCopyDiag: document.getElementById('ls-btn-copy-diag'),
  };

  let ctxRef = null; // { artworkId, localId, sampleKey, title, imageSrc, lineDrawingUrl, isSignedIn }
  let isActiveView = false;
  let simStatus = { gemini_configured: false, daily_limit: 30, unavailable: false };
  let plan = null;
  let activeStageIdx = 0;
  let viewMode = 'stage'; // 'stage' | 'wipe' | 'diff' | 'lines'
  let panelTab = 'studio'; // 'studio' | 'planner'
  let wipePct = 50;
  let lineOpacityPct = 45;
  let diffThreshold = 6; // OKLab ΔE * 100 units (approx 0.06)
  let qualityTier = 'standard';
  let peekingFinal = false;
  let isBusy = false;

  // Active background job monitor tracking (detaching never cancels server job!)
  let monitorToken = 0;
  let detachAbortCtrl = null;
  let activeMonitorPlanId = null;
  let activeOpKind = null; // 'analyze' | 'analyze_render' | 'render' | 'repeel' | null
  let busyStartedAt = 0;
  let busySubNote = '';
  let busyTimer = null;
  let retryAction = null;

  // Diagnostics ring buffer
  let diagEntries = [];
  let lastRequestId = null;

  // Caches & render scheduling
  const imgCache = new Map();
  let lineOverlaySource = null;
  let fallbackLineKey = null;
  let filmstripSig = '';
  let renderSeq = 0;
  let scheduledRenderRaf = null;
  const pixelBufA = document.createElement('canvas');
  const pixelBufB = document.createElement('canvas');
  const diffOutCanvas = document.createElement('canvas');
  let diffFieldCache = null; // { key, dw, dh, dE, prevLum, currRgb }

  const isMobileViewport = () => window.matchMedia('(max-width: 768px)').matches;

  function renderDiagLog() {
    if (!dom.diagFold || !dom.diagLog) return;
    if (!diagEntries.length) {
      dom.diagFold.classList.add('hidden');
      return;
    }
    dom.diagFold.classList.remove('hidden');
    if (dom.diagMeta) {
      const refPart = lastRequestId ? ` · ref ${lastRequestId}` : '';
      dom.diagMeta.textContent = `${diagEntries.length} events${refPart}`;
    }
    dom.diagLog.textContent = diagEntries.join('\n');
  }

  function recordDiag(msg, { requestId = null } = {}) {
    if (requestId) lastRequestId = requestId;
    const now = new Date();
    const ts = now.toTimeString().slice(0, 8);
    diagEntries.push(`[${ts}] ${msg}`);
    if (diagEntries.length > 60) diagEntries = diagEntries.slice(-60);
    renderDiagLog();
  }

  function setStatus(msg, kind = 'info') {
    if (!dom.status) return;
    if (!msg) {
      dom.status.classList.add('hidden');
      dom.status.textContent = '';
      dom.status.className = 'ld-status hidden';
      return;
    }
    dom.status.textContent = msg;
    dom.status.className = `ld-status ${kind}`;
    dom.status.classList.remove('hidden');
  }

  function clearErrorBanner() {
    retryAction = null;
    dom.errorBanner?.classList.add('hidden');
  }

  function hasMissingIntermediateStages(p = plan) {
    if (!p || p.is_demo || !Array.isArray(p.stages_json) || p.stages_json.length < 3) return false;
    for (let i = 1; i < p.stages_json.length - 1; i++) {
      if (!p.stages_json[i]?.image_path) return true;
    }
    return false;
  }

  function hasSomeRenderedIntermediateStages(p = plan) {
    if (!p || p.is_demo || !Array.isArray(p.stages_json) || p.stages_json.length < 3) return false;
    for (let i = 1; i < p.stages_json.length - 1; i++) {
      if (p.stages_json[i]?.image_path) return true;
    }
    return false;
  }

  function showErrorBanner({ title = 'Layer Simulator Error', detail = '', requestId = null, canResume = false, onRetry = null } = {}) {
    if (!dom.errorBanner) return;
    if (requestId) lastRequestId = requestId;
    dom.errorTitle.textContent = title;
    const suffix = requestId ? ` (ref ${requestId})` : '';
    dom.errorDetail.textContent = `${detail || 'Something went wrong.'}${suffix}`;
    const showResume = Boolean(canResume && plan && !plan.is_demo && hasMissingIntermediateStages(plan));
    dom.btnErrorResume?.classList.toggle('hidden', !showResume);
    retryAction = onRetry;
    dom.btnErrorRetry?.classList.toggle('hidden', !onRetry || showResume);
    dom.errorBanner.classList.remove('hidden');
  }

  function updateBusySubText() {
    if (!dom.progressSub || !isBusy) return;
    const elapsed = (Date.now() - busyStartedAt) / 1000;
    dom.progressSub.textContent = busySubNote
      ? `Elapsed ${formatElapsed(elapsed)} · ${busySubNote}`
      : `Elapsed ${formatElapsed(elapsed)}`;
  }

  function setBusy(busy, label = '', pct = 0, { sub = null, canCancel = true, opKind = undefined } = {}) {
    const wasBusy = isBusy;
    isBusy = busy;
    if (opKind !== undefined) activeOpKind = opKind;
    if (busy) {
      if (!wasBusy) {
        busyStartedAt = Date.now();
        busySubNote = '';
        if (busyTimer) clearInterval(busyTimer);
        busyTimer = setInterval(updateBusySubText, 1000);
      }
      if (sub !== null) busySubNote = sub;
      updateBusySubText();
    } else {
      activeOpKind = null;
      busySubNote = '';
      if (busyTimer) {
        clearInterval(busyTimer);
        busyTimer = null;
      }
    }

    dom.loadingScrim?.classList.toggle('hidden', !busy);
    dom.btnCancelOp?.classList.toggle('hidden', !busy || !canCancel);
    if (dom.progressText && label) dom.progressText.textContent = label;
    if (dom.progressBar && busy) dom.progressBar.style.width = `${Math.max(4, Math.min(100, pct))}%`;
    if (dom.btnAnalyze) dom.btnAnalyze.disabled = busy;
    if (dom.btnAnalyzeRender) dom.btnAnalyzeRender.disabled = busy;
    if (dom.btnRender) dom.btnRender.disabled = busy;
    if (dom.btnResume) dom.btnResume.disabled = busy;
    if (dom.btnRepeel) dom.btnRepeel.disabled = busy;
    if (dom.btnSavePlan) dom.btnSavePlan.disabled = busy;
    if (dom.btnReanalyze) dom.btnReanalyze.disabled = busy;
    if (dom.btnStageLines) {
      const currStage = getDisplayStages()[activeStageIdx];
      dom.btnStageLines.disabled = busy || !currStage?.image_path;
    }
  }

  function syncTierButtons() {
    [dom.emptyTier, dom.planTier].forEach((group) => {
      if (!group) return;
      group.querySelectorAll('.seg').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tier === qualityTier);
      });
    });
  }

  function syncModeButtons() {
    dom.modeGroup?.querySelectorAll('.seg').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === viewMode);
    });
    dom.lineOpacityWrap?.classList.toggle('hidden', viewMode !== 'lines');
    dom.diffThreshWrap?.classList.toggle('hidden', viewMode !== 'diff');
    dom.wipeHandle?.classList.toggle('hidden', viewMode !== 'wipe' || peekingFinal);
    dom.wipeLabels?.classList.toggle('hidden', viewMode !== 'wipe' || peekingFinal);
    dom.canvasFrame?.classList.toggle('is-wipe', viewMode === 'wipe' && !peekingFinal);
    if (dom.swipeHint) {
      dom.swipeHint.textContent = viewMode === 'wipe' ? 'Drag painting to wipe' : 'Swipe painting to step';
    }
    dom.btnPeekFinal?.classList.toggle('active', peekingFinal);
  }

  function syncPanelTabs() {
    dom.panelTabs?.querySelectorAll('.seg').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === panelTab);
    });
    const hasPlan = Boolean(plan);
    dom.studioPane?.classList.toggle('hidden', !hasPlan || panelTab !== 'studio');
    dom.plannerPane?.classList.toggle('hidden', !hasPlan || panelTab !== 'planner');
  }

  async function ensureImage(src) {
    if (!src) return null;
    if (imgCache.has(src)) return imgCache.get(src);
    const img = await loadImg(src);
    imgCache.set(src, img);
    return img;
  }

  async function ensureLineOverlay(w, h) {
    const ldUrl = ctxRef?.lineDrawingUrl || plan?.line_drawing_path || null;
    if (ldUrl) {
      try {
        lineOverlaySource = await ensureImage(ldUrl);
        fallbackLineKey = null;
        return lineOverlaySource;
      } catch (err) {
        recordDiag(`Line overlay image failed (${ldUrl}): ${err.message}; using Sobel fallback`);
      }
    }
    const finalStage = plan?.stages_json?.[plan.stages_json.length - 1];
    const baseSrc = finalStage?.image_path || ctxRef?.imageSrc;
    if (!baseSrc) return null;
    const key = `${baseSrc}:${w}x${h}`;
    if (fallbackLineKey === key && lineOverlaySource) return lineOverlaySource;
    const baseImg = await ensureImage(baseSrc);
    lineOverlaySource = buildFallbackLineCanvas(baseImg, w, h);
    fallbackLineKey = key;
    return lineOverlaySource;
  }

  function getDisplayStages() {
    return Array.isArray(plan?.stages_json) ? plan.stages_json : [];
  }

  function renderStrategyHeader() {
    if (!plan) {
      dom.strategyFold?.classList.add('hidden');
      dom.demoPill?.classList.add('hidden');
      dom.planSubtitle.textContent = 'Interactive studio progression';
      return;
    }
    dom.strategyFold?.classList.remove('hidden');
    if (isMobileViewport() && dom.strategyFold) {
      dom.strategyFold.open = false;
    }
    dom.demoPill?.classList.toggle('hidden', !plan.is_demo);
    dom.planSubtitle.textContent = plan.is_demo
      ? 'Pre-rendered London Sunset Terrace demo'
      : `${plan.quality_tier === 'pro' ? 'Studio Pro' : 'Standard'} · ${plan.status}`;

    const g = plan.ground_json || {};
    const gHex = g.hex || '#C99A6E';
    dom.groundMeta.textContent = g.name || gHex;
    dom.artistSummary.textContent = plan.artist_summary || 'Plan your oil painting sequence stage by stage.';
    dom.groundChip.style.background = gHex;
    dom.groundName.textContent = `${g.name || 'Toned Ground'} (${gHex.toUpperCase()})`;
    dom.groundEvidence.textContent = g.visible_evidence || '';

    const brief = plan.strategy_brief_json;
    if (brief && typeof brief === 'object' && dom.briefCard) {
      dom.briefCard.classList.remove('hidden');
      const genreLabel = String(brief.genre || 'painting')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
      dom.briefGenre.textContent = genreLabel;
      const overlays = Array.isArray(brief.true_thin_overlays) ? brief.true_thin_overlays : [];
      const schemeLbl = SPATIAL_SCHEME_LABELS[brief.spatial_scheme] || '3 areas';
      dom.briefOverlaysPill.textContent = overlays.length
        ? `${schemeLbl} · ${overlays.length} thin overlay${overlays.length === 1 ? '' : 's'}`
        : `${schemeLbl} · 3 areas`;
      dom.briefSubject.textContent = brief.subject_summary || '';
      const areas = Array.isArray(brief.spatial_areas) ? brief.spatial_areas : [];
      const keep = Array.isArray(brief.integral_elements_keep_intact) ? brief.integral_elements_keep_intact : [];
      const forbid = Array.isArray(brief.peel_do_not_invent) ? brief.peel_do_not_invent : [];
      const sections = [];
      if (areas.length) {
        sections.push(
          `<div><strong>Areas (S3→S5):</strong> ${esc(areas.map((a, i) => `S${i + 3} ${a.label || `Area ${i + 1}`}`).join(' → '))}</div>`
        );
      }
      if (keep.length) {
        sections.push(`<div><strong>Keep intact:</strong> ${esc(keep.join(' · '))}</div>`);
      }
      if (overlays.length) {
        sections.push(`<div><strong>Final overlays (S6):</strong> ${esc(overlays.join(' · '))}</div>`);
      }
      if (forbid.length) {
        sections.push(`<div><strong>Guardrails:</strong> ${esc(forbid.join(' · '))}</div>`);
      }
      dom.briefLists.innerHTML = sections.join('');
    } else {
      dom.briefCard?.classList.add('hidden');
    }
  }

  function updateThumbImage(card, st) {
    const imgWrap = card.querySelector('.ls-thumb-img');
    if (!imgWrap) return;
    const desiredSrc = st.image_path || '';
    if (imgWrap.dataset.src === desiredSrc) return;
    imgWrap.dataset.src = desiredSrc;
    if (desiredSrc) {
      const img = document.createElement('img');
      img.crossOrigin = 'anonymous';
      img.loading = 'lazy';
      img.alt = st.title || `Stage ${st.stage_index}`;
      img.src = desiredSrc;
      imgWrap.innerHTML = '';
      imgWrap.appendChild(img);
    } else {
      imgWrap.innerHTML = '<span class="ls-thumb-pending">Not rendered</span>';
    }
  }

  function renderFilmstrip() {
    const stages = getDisplayStages();
    if (!stages.length) {
      dom.filmstripBar?.classList.add('hidden');
      filmstripSig = '';
      return;
    }
    dom.filmstripBar?.classList.remove('hidden');
    activeStageIdx = Math.max(0, Math.min(stages.length - 1, activeStageIdx));
    dom.stageIndicator.textContent = `Stage ${activeStageIdx} / ${stages.length - 1}`;
    dom.btnPrev.disabled = activeStageIdx <= 0;
    dom.btnNext.disabled = activeStageIdx >= stages.length - 1;

    const sig = `${plan?.id ?? 'demo'}:${stages
      .map((s, i) => `${i}:${s.drying_before || ''}:${s.title || ''}`)
      .join('|')}`;

    if (sig !== filmstripSig) {
      filmstripSig = sig;
      const prevScroll = dom.filmstrip.scrollLeft;
      dom.filmstrip.innerHTML = '';
      stages.forEach((st, idx) => {
        if (idx > 0) {
          const dry = DRYING_LABELS[st.drying_before] || DRYING_LABELS.wet_on_wet;
          const divider = document.createElement('div');
          divider.className = `ls-dry-divider ${dry.cls}`;
          divider.title = `${dry.label} before ${st.title}`;
          divider.innerHTML = `<span>${esc(dry.label)}</span>`;
          dom.filmstrip.appendChild(divider);
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ls-thumb-card${idx === activeStageIdx ? ' active' : ''}`;
        btn.dataset.idx = String(idx);
        const shortTitle = String(st.title || `Stage ${idx}`).replace(/^Stage\s+\d+\s*[·:-]?\s*/i, '');
        btn.innerHTML = `
          <div class="ls-thumb-img"></div>
          <div class="ls-thumb-meta">
            <span class="ls-thumb-num">S${idx}</span>
            <span class="ls-thumb-title">${esc(shortTitle || `Stage ${idx}`)}</span>
          </div>
        `;
        updateThumbImage(btn, st);
        btn.addEventListener('click', () => selectStage(idx));
        dom.filmstrip.appendChild(btn);
      });
      dom.filmstrip.scrollLeft = prevScroll;
    } else {
      dom.filmstrip.querySelectorAll('.ls-thumb-card').forEach((card) => {
        const idx = Number(card.dataset.idx);
        card.classList.toggle('active', idx === activeStageIdx);
        const st = stages[idx];
        if (st) updateThumbImage(card, st);
      });
    }

    const activeBtn = dom.filmstrip.querySelector('.ls-thumb-card.active');
    if (activeBtn) {
      const stripWidth = dom.filmstrip.clientWidth;
      const btnLeft = activeBtn.offsetLeft;
      const btnRight = btnLeft + activeBtn.offsetWidth;
      if (btnLeft < dom.filmstrip.scrollLeft) {
        dom.filmstrip.scrollTo({ left: Math.max(0, btnLeft - 12), behavior: 'smooth' });
      } else if (btnRight > dom.filmstrip.scrollLeft + stripWidth) {
        dom.filmstrip.scrollTo({ left: btnRight - stripWidth + 12, behavior: 'smooth' });
      }
    }
  }

  function renderStudioCard() {
    const stages = getDisplayStages();
    const st = stages[activeStageIdx];
    if (dom.btnStageLines) {
      const hasStageImg = Boolean(plan && st?.image_path);
      dom.btnStageLines.classList.toggle('hidden', !hasStageImg);
      dom.btnStageLines.disabled = isBusy || !hasStageImg;
    }
    if (!st) return;

    const dry = DRYING_LABELS[st.drying_before] || DRYING_LABELS.wet_on_wet;
    const tech = TECHNIQUE_LABELS[st.technique] || st.technique || 'Block-In';
    dom.stageBadges.innerHTML = `
      <span class="ls-badge ls-badge-session">${esc(st.session || 'Studio Session')}</span>
      <span class="ls-badge ${dry.cls}">${esc(dry.label)}</span>
      <span class="ls-badge">${esc(tech)}</span>
    `;
    dom.cardTitle.textContent = st.title || `Stage ${activeStageIdx}`;
    dom.cardBrush.textContent = st.brush_suggestion ? `Brush: ${st.brush_suggestion}` : '';

    const aid = st.line_drawing_aid || {};
    if (aid.recommended) {
      dom.aidBanner.classList.remove('hidden');
      dom.aidNote.textContent = aid.note || `Recommended at ${aid.opacity_pct || 40}% opacity.`;
      dom.btnApplyLines.textContent = viewMode === 'lines' ? 'Hide Lines' : `Overlay (${aid.opacity_pct || 40}%)`;
    } else {
      dom.aidBanner.classList.add('hidden');
    }

    dom.cardNotes.value = st.artist_notes || '';
    dom.btnSaveNotes.textContent = plan?.is_demo ? 'Save Note (Session)' : 'Save Note';

    const mixes = Array.isArray(st.palette_mixes) ? st.palette_mixes : [];
    dom.mixesList.innerHTML = '';
    if (!mixes.length) {
      dom.mixesList.innerHTML = '<p class="tiny muted">No specific mixes listed for this stage.</p>';
    } else {
      for (const mx of mixes) {
        const hex = (mx.hex || '#8C857B').toUpperCase();
        const row = document.createElement('div');
        row.className = 'ls-mix-row';
        row.innerHTML = `
          <span class="ls-color-chip" style="background:${esc(hex)}"></span>
          <div class="ls-mix-info">
            <strong>${esc(mx.name || hex)} <span class="tiny muted">Val ${hexValueStep(hex)}/9</span></strong>
            <span class="tiny muted">${esc(mx.mix_recipe || mx.role || hex)}</span>
          </div>
          <button type="button" class="btn btn-xs btn-subtle ls-mix-btn" data-hex="${esc(hex)}">Mix in Shed →</button>
        `;
        row.querySelector('.ls-mix-btn').addEventListener('click', () => onOpenInMixer?.(hex));
        dom.mixesList.appendChild(row);
      }
    }

    const canRepeel = Boolean(plan && !plan.is_demo && activeStageIdx >= 1 && activeStageIdx < stages.length - 1);
    dom.repeelFold.classList.toggle('hidden', !canRepeel);
    if (canRepeel) {
      const isStage1Underdrawing = activeStageIdx === 1 && st.technique === 'underdrawing_wash';
      const summaryEl = dom.repeelFold.querySelector('summary');
      if (summaryEl) {
        summaryEl.textContent = isStage1Underdrawing
          ? 'Rebuild lines & wash from Stage 2'
          : 'Re-peel this stage from above';
      }
      dom.repeelPrompt.classList.toggle('hidden', isStage1Underdrawing);
      dom.repeelCascade?.parentElement?.classList.toggle('hidden', isStage1Underdrawing);
      dom.btnRepeel.textContent = isStage1Underdrawing ? 'Rebuild Lines & Wash from S2' : 'Re-Peel Stage';
      const upper = stages[activeStageIdx + 1];
      if (isStage1Underdrawing) {
        dom.btnRepeel.disabled = !stages[2]?.image_path || isBusy;
      } else {
        dom.repeelPrompt.value = upper?.reverse_peel_prompt || '';
        dom.btnRepeel.disabled = !upper?.image_path || isBusy;
      }
    }
  }

  function renderPlannerPane() {
    const stages = getDisplayStages();
    if (!plan) return;
    dom.btnDeletePlan.classList.toggle('hidden', Boolean(plan.is_demo));
    dom.btnRender.classList.toggle('hidden', Boolean(plan.is_demo));
    const canResume = !plan.is_demo && hasMissingIntermediateStages(plan) && hasSomeRenderedIntermediateStages(plan);
    dom.btnResume?.classList.toggle('hidden', !canResume);
    dom.btnRender.textContent = canResume ? 'Re-Render All Stages From Scratch' : 'Render Visual Progression';
    dom.btnSavePlan.textContent = plan.is_demo ? 'Apply Edits (Session)' : 'Save Plan Edits';
    dom.btnReanalyze.textContent = plan.is_demo ? 'Plan My Artwork' : 'New AI Plan';
    syncTierButtons();

    const brief = plan.strategy_brief_json;
    if (brief && typeof brief === 'object' && dom.briefEditFold) {
      dom.briefEditFold.classList.remove('hidden');
      const areas = Array.isArray(brief.spatial_areas) ? brief.spatial_areas : [];
      const keep = Array.isArray(brief.integral_elements_keep_intact) ? brief.integral_elements_keep_intact : [];
      const overlays = Array.isArray(brief.true_thin_overlays) ? brief.true_thin_overlays : [];
      const forbid = Array.isArray(brief.peel_do_not_invent) ? brief.peel_do_not_invent : [];
      const schemeLbl = SPATIAL_SCHEME_LABELS[brief.spatial_scheme] || '';
      if (dom.briefEditMeta) {
        const schemePart = schemeLbl ? `${schemeLbl} · ` : '';
        dom.briefEditMeta.textContent = `${String(brief.genre || 'painting').replace(/_/g, ' ')} · ${schemePart}${forbid.length} guardrails`;
      }
      if (dom.editBriefAreas) {
        dom.editBriefAreas.value = areas
          .map((a) => `${a.label || 'Area'}: ${a.zone_elements || ''}`.trim())
          .join('\n');
      }
      if (dom.editBriefKeep) dom.editBriefKeep.value = keep.join('\n');
      if (dom.editBriefOverlays) dom.editBriefOverlays.value = overlays.join('\n');
      if (dom.editBriefForbid) dom.editBriefForbid.value = forbid.join('\n');
    } else {
      dom.briefEditFold?.classList.add('hidden');
    }

    const hasUnderdrawing = stages[1]?.technique === 'underdrawing_wash';
    const peelMinIdx = hasUnderdrawing ? 3 : 2;
    dom.planStagesList.innerHTML = '';
    stages.forEach((st, idx) => {
      const card = document.createElement('div');
      card.className = `ls-plan-stage-card${idx === activeStageIdx ? ' active' : ''}`;
      const isEdge = idx === 0 || idx === stages.length - 1;
      card.innerHTML = `
        <div class="ls-plan-stage-head">
          <span class="ls-thumb-num">S${idx}</span>
          <input type="text" class="ls-plan-input ls-edit-title" value="${esc(st.title || '')}" placeholder="Stage title" />
          <div class="ls-plan-move">
            <button type="button" class="ld-icon-btn ls-move-up" title="Move up" ${idx <= 1 || idx === stages.length - 1 ? 'disabled' : ''}>↑</button>
            <button type="button" class="ld-icon-btn ls-move-down" title="Move down" ${idx === 0 || idx >= stages.length - 2 ? 'disabled' : ''}>↓</button>
            <button type="button" class="ld-icon-btn act-del ls-remove-stage" title="Remove stage" ${isEdge || stages.length <= 3 ? 'disabled' : ''}>×</button>
          </div>
        </div>
        <div class="ls-plan-grid">
          <select class="ls-plan-select ls-edit-drying" aria-label="Drying before stage">
            <option value="wet_on_wet"${st.drying_before === 'wet_on_wet' ? ' selected' : ''}>Wet-on-Wet</option>
            <option value="tacky_lean"${st.drying_before === 'tacky_lean' ? ' selected' : ''}>Tacky Lean</option>
            <option value="let_dry"${st.drying_before === 'let_dry' ? ' selected' : ''}>Let Touch-Dry</option>
          </select>
          <select class="ls-plan-select ls-edit-tech" aria-label="Technique">
            ${Object.entries(TECHNIQUE_LABELS)
              .map(([k, v]) => `<option value="${k}"${st.technique === k ? ' selected' : ''}>${v}</option>`)
              .join('')}
          </select>
        </div>
        <input type="text" class="ls-plan-input ls-edit-brush" value="${esc(st.brush_suggestion || '')}" placeholder="Brush suggestion" />
        <textarea class="ls-textarea ls-edit-notes" rows="2" placeholder="Artist notes…">${esc(st.artist_notes || '')}</textarea>
        ${
          idx === 1 && hasUnderdrawing
            ? '<p class="tiny muted ls-auto-stage-note">Auto-generated from S2: extracts clean block-in line drawing + thin placement wash onto S0 ground.</p>'
            : ''
        }
        ${
          idx >= peelMinIdx
            ? `<textarea class="ls-textarea ls-edit-peel" rows="2" placeholder="Reverse-peel instruction (what to subtract from S${idx} and simplify in its vacated space — never invent or alter structure)…">${esc(st.reverse_peel_prompt || '')}</textarea>`
            : ''
        }
      `;
      card.querySelector('.ls-edit-title').addEventListener('input', (e) => {
        st.title = e.target.value;
      });
      card.querySelector('.ls-edit-drying').addEventListener('change', (e) => {
        st.drying_before = e.target.value;
      });
      card.querySelector('.ls-edit-tech').addEventListener('change', (e) => {
        st.technique = e.target.value;
      });
      card.querySelector('.ls-edit-brush').addEventListener('input', (e) => {
        st.brush_suggestion = e.target.value;
      });
      card.querySelector('.ls-edit-notes').addEventListener('input', (e) => {
        st.artist_notes = e.target.value;
      });
      const peelEl = card.querySelector('.ls-edit-peel');
      if (peelEl) {
        peelEl.addEventListener('input', (e) => {
          st.reverse_peel_prompt = e.target.value;
        });
      }
      card.querySelector('.ls-move-up').addEventListener('click', () => {
        if (idx <= 1 || idx >= stages.length - 1) return;
        const arr = plan.stages_json;
        [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
        arr.forEach((s, i) => (s.stage_index = i));
        renderAll();
      });
      card.querySelector('.ls-move-down').addEventListener('click', () => {
        if (idx === 0 || idx >= stages.length - 2) return;
        const arr = plan.stages_json;
        [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
        arr.forEach((s, i) => (s.stage_index = i));
        renderAll();
      });
      card.querySelector('.ls-remove-stage').addEventListener('click', () => {
        if (isEdge || stages.length <= 3) return;
        plan.stages_json.splice(idx, 1);
        plan.stages_json.forEach((s, i) => (s.stage_index = i));
        activeStageIdx = Math.min(activeStageIdx, plan.stages_json.length - 1);
        renderAll();
      });
      dom.planStagesList.appendChild(card);
    });
  }

  function ensureDiffField(prevImg, currImg, prevKey, currKey, w, h) {
    const scale = Math.min(1, DIFF_MAX_DIM / Math.max(1, Math.max(w, h)));
    const dw = Math.max(32, Math.round(w * scale));
    const dh = Math.max(32, Math.round(h * scale));
    const key = `${prevKey}|${currKey}|${dw}x${dh}`;
    if (diffFieldCache && diffFieldCache.key === key) {
      return diffFieldCache;
    }

    pixelBufA.width = dw;
    pixelBufA.height = dh;
    pixelBufB.width = dw;
    pixelBufB.height = dh;
    const aCtx = pixelBufA.getContext('2d', { willReadFrequently: true });
    const bCtx = pixelBufB.getContext('2d', { willReadFrequently: true });
    aCtx.drawImage(prevImg, 0, 0, dw, dh);
    bCtx.drawImage(currImg, 0, 0, dw, dh);
    const aData = aCtx.getImageData(0, 0, dw, dh).data;
    const bData = bCtx.getImageData(0, 0, dw, dh).data;

    const nPix = dw * dh;
    const dE = new Float32Array(nPix);
    const prevLum = new Uint8Array(nPix);
    for (let px = 0; px < nPix; px++) {
      const i = px * 4;
      const la = rgbToOklab(aData[i], aData[i + 1], aData[i + 2]);
      const lb = rgbToOklab(bData[i], bData[i + 1], bData[i + 2]);
      dE[px] = Math.hypot(lb.L - la.L, lb.a - la.a, lb.b - la.b);
      prevLum[px] = Math.round((0.299 * aData[i] + 0.587 * aData[i + 1] + 0.114 * aData[i + 2]) * 0.38);
    }

    diffFieldCache = {
      key,
      dw,
      dh,
      dE,
      prevLum,
      currRgb: bData,
    };
    return diffFieldCache;
  }

  function scheduleCanvasRender() {
    if (scheduledRenderRaf !== null) return;
    scheduledRenderRaf = requestAnimationFrame(() => {
      scheduledRenderRaf = null;
      renderCanvas();
    });
  }

  async function renderCanvas() {
    const seq = ++renderSeq;
    const stages = getDisplayStages();
    if (!plan || !stages.length) {
      dom.canvasFrame?.classList.add('hidden');
      dom.emptyCard?.classList.remove('hidden');
      return;
    }
    dom.canvasFrame?.classList.remove('hidden');
    dom.emptyCard?.classList.add('hidden');
    syncModeButtons();

    const currIdx = peekingFinal ? stages.length - 1 : activeStageIdx;
    const prevIdx = Math.max(0, currIdx - 1);
    const currStage = stages[currIdx];
    const prevStage = stages[prevIdx];
    const fallbackFinal = stages[stages.length - 1];

    const imgSrc = currStage?.image_path || fallbackFinal?.image_path || ctxRef?.imageSrc;
    if (!imgSrc) return;

    let currImg;
    try {
      currImg = await ensureImage(imgSrc);
    } catch (err) {
      if (seq !== renderSeq) return;
      recordDiag(`Failed to load stage ${currIdx} image: ${err.message}`);
      dom.stageBadge.textContent = `Could not load Stage ${currIdx} image — try refreshing`;
      dom.stageBadge.classList.remove('hidden');
      return;
    }
    if (seq !== renderSeq) return;

    const w = currImg.naturalWidth || 734;
    const h = currImg.naturalHeight || 528;
    const canvas = dom.canvas;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      dom.canvasFrame.style.setProperty('--ls-ar', String(w / Math.max(1, h)));
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, w, h);

    if (peekingFinal) {
      dom.stageBadge.textContent = `Finished Painting (Stage ${stages.length - 1})`;
      dom.stageBadge.classList.remove('hidden');
      ctx.drawImage(currImg, 0, 0, w, h);
      return;
    }
    if (!currStage?.image_path) {
      ctx.globalAlpha = 0.25;
      ctx.drawImage(currImg, 0, 0, w, h);
      ctx.globalAlpha = 1;
      dom.stageBadge.textContent = `Stage ${currIdx} not rendered yet — open Stage Plan & click Render`;
      dom.stageBadge.classList.remove('hidden');
      return;
    }
    dom.stageBadge.classList.add('hidden');

    if (viewMode === 'stage') {
      ctx.drawImage(currImg, 0, 0, w, h);
      return;
    }

    if (viewMode === 'wipe') {
      const prevSrc = prevStage?.image_path || imgSrc;
      let prevImg;
      try {
        prevImg = await ensureImage(prevSrc);
      } catch (err) {
        if (seq !== renderSeq) return;
        recordDiag(`Could not load previous stage for wipe: ${err.message}`);
        ctx.drawImage(currImg, 0, 0, w, h);
        return;
      }
      if (seq !== renderSeq) return;

      const splitX = Math.round((wipePct / 100) * w);
      ctx.drawImage(currImg, 0, 0, w, h);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, h);
      ctx.clip();
      ctx.drawImage(prevImg, 0, 0, w, h);
      ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,0.88)';
      ctx.lineWidth = Math.max(2, Math.round(w / 320));
      ctx.beginPath();
      ctx.moveTo(splitX, 0);
      ctx.lineTo(splitX, h);
      ctx.stroke();

      dom.wipeHandle.style.left = `${wipePct}%`;
      dom.wipeHandle.setAttribute('aria-valuenow', String(Math.round(wipePct)));
      dom.wipePrevLabel.textContent = currIdx === 0 ? 'S0' : `Prev · S${prevIdx}`;
      dom.wipeCurrLabel.textContent = `Current · S${currIdx}`;
      return;
    }

    if (viewMode === 'diff') {
      if (currIdx === 0 || !prevStage?.image_path) {
        ctx.drawImage(currImg, 0, 0, w, h);
        dom.stageBadge.textContent = 'Stage 0 is the bare toned linen ground (no previous layer to diff)';
        dom.stageBadge.classList.remove('hidden');
        return;
      }
      let prevImg;
      try {
        prevImg = await ensureImage(prevStage.image_path);
      } catch (err) {
        if (seq !== renderSeq) return;
        recordDiag(`Could not load previous stage for diff: ${err.message}`);
        ctx.drawImage(currImg, 0, 0, w, h);
        return;
      }
      if (seq !== renderSeq) return;

      const field = ensureDiffField(prevImg, currImg, prevStage.image_path, currStage.image_path, w, h);
      const { dw, dh, dE, prevLum, currRgb } = field;
      if (diffOutCanvas.width !== dw || diffOutCanvas.height !== dh) {
        diffOutCanvas.width = dw;
        diffOutCanvas.height = dh;
      }
      const dCtx = diffOutCanvas.getContext('2d');
      const outImg = dCtx.createImageData(dw, dh);
      const out = outImg.data;
      const thr = diffThreshold / 100;
      const invSpan = 1 / Math.max(0.06, thr * 1.6);
      const nPix = dw * dh;

      for (let px = 0; px < nPix; px++) {
        const i = px * 4;
        const delta = dE[px];
        const lum = prevLum[px];
        if (delta < thr) {
          out[i] = lum;
          out[i + 1] = lum;
          out[i + 2] = Math.min(255, Math.round(lum * 1.04));
        } else {
          const boost = Math.min(1, (delta - thr) * invSpan);
          if (boost < 0.35) {
            const m = boost / 0.35;
            const invM = 1 - m;
            out[i] = Math.round(lum * invM + currRgb[i] * m);
            out[i + 1] = Math.round(lum * invM + currRgb[i + 1] * m);
            out[i + 2] = Math.round(lum * 1.05 * invM + currRgb[i + 2] * m);
          } else {
            out[i] = currRgb[i];
            out[i + 1] = currRgb[i + 1];
            out[i + 2] = currRgb[i + 2];
          }
        }
        out[i + 3] = 255;
      }
      dCtx.putImageData(outImg, 0, 0);
      ctx.drawImage(diffOutCanvas, 0, 0, w, h);
      dom.stageBadge.textContent = `New paint added in S${currIdx} vs S${prevIdx} (OKLab ΔE)`;
      dom.stageBadge.classList.remove('hidden');
      return;
    }

    if (viewMode === 'lines') {
      ctx.drawImage(currImg, 0, 0, w, h);
      const overlay = await ensureLineOverlay(w, h);
      if (seq !== renderSeq) return;
      if (overlay && lineOpacityPct > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = lineOpacityPct / 100;
        ctx.drawImage(overlay, 0, 0, w, h);
        ctx.restore();
      }
    }
  }

  function renderAll() {
    renderStrategyHeader();
    renderFilmstrip();
    syncPanelTabs();
    renderStudioCard();
    renderPlannerPane();
    renderCanvas();
  }

  function selectStage(idx) {
    const stages = getDisplayStages();
    if (!stages.length) return;
    activeStageIdx = Math.max(0, Math.min(stages.length - 1, idx));
    peekingFinal = false;
    dom.planStagesList?.querySelectorAll('.ls-plan-stage-card').forEach((card, i) => {
      card.classList.toggle('active', i === activeStageIdx);
    });
    renderFilmstrip();
    renderStudioCard();
    renderCanvas();
  }

  async function loadDemoPlan() {
    clearErrorBanner();
    setStatus('Loading pre-rendered London demo…', 'busy');
    try {
      plan = await api.fetchDemoLayerPlan();
      qualityTier = plan.quality_tier || 'pro';
      activeStageIdx = 1;
      viewMode = 'stage';
      panelTab = 'studio';
      diffFieldCache = null;
      lineOverlaySource = null;
      fallbackLineKey = null;
      filmstripSig = '';
      setStatus('Loaded London · Sunset Terrace demo ($0 API cost).', 'ok');
      renderAll();
    } catch (err) {
      recordDiag(`Demo load failed: ${err.message}`, { requestId: err.requestId });
      setStatus(`Could not load demo: ${err.message}`, 'error');
      showErrorBanner({
        title: 'Could not load demo',
        detail: err.message,
        requestId: err.requestId,
        onRetry: () => loadDemoPlan(),
      });
    }
  }

  function _isTransientStreamErr(err) {
    if (!err) return false;
    if (
      err.code === 'stream_closed_early' ||
      err.code === 'stream_idle_timeout' ||
      err.code === 'network_error' ||
      err.code === 'client_timeout'
    ) {
      return true;
    }
    const msg = String(err.message || '');
    return err.name === 'TypeError' || /load failed|failed to fetch|networkerror|connection/i.test(msg);
  }

  function detachJobMonitor() {
    monitorToken += 1;
    detachAbortCtrl?.abort();
    detachAbortCtrl = null;
    activeMonitorPlanId = null;
  }

  function applyJobEvent(ev, { opHint = null } = {}) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.request_id) lastRequestId = ev.request_id;
    if (ev.event === 'analyzing') {
      setBusy(true, ev.label || 'Analysing painting stages…', ev.progress_pct || 20, {
        sub: 'Runs in background — safe to switch tabs',
        canCancel: true,
        opKind: opHint || activeOpKind || 'analyze',
      });
    } else if (ev.event === 'brief_ready') {
      const b = ev.brief || {};
      const gLbl = String(b.genre || 'painting').replace(/_/g, ' ');
      const schemeLbl = SPATIAL_SCHEME_LABELS[b.spatial_scheme] || '3 areas';
      const ovCnt = Array.isArray(b.true_thin_overlays) ? b.true_thin_overlays.length : 0;
      const guardCnt = Array.isArray(b.peel_do_not_invent) ? b.peel_do_not_invent.length : 0;
      const bMs = ev.meta?.elapsed_ms ? ` (${(ev.meta.elapsed_ms / 1000).toFixed(1)}s)` : '';
      setBusy(true, ev.label || 'Step 2/2: Building 7-stage plan…', ev.progress_pct || 32, {
        sub: `Detected ${gLbl} · ${schemeLbl} · ${guardCnt} guardrails`,
        canCancel: true,
      });
      recordDiag(`Phase 0 brief ready: ${gLbl} (${schemeLbl}, ${ovCnt} overlays, ${guardCnt} guardrails)${bMs}`, {
        requestId: ev.request_id,
      });
    } else if (ev.event === 'plan_ready') {
      if (ev.plan) {
        plan = ev.plan;
        diffFieldCache = null;
        lineOverlaySource = null;
        fallbackLineKey = null;
        filmstripSig = '';
        activeStageIdx = 0;
        renderAll();
      }
      setBusy(true, ev.label || 'Stage plan ready — starting reverse peel…', ev.progress_pct || 40, {
        sub: 'Rendering geometry-locked stages in background…',
        canCancel: true,
        opKind: 'analyze_render',
      });
      recordDiag(`Plan #${ev.plan?.id ?? plan?.id} ready — continuing to render`, {
        requestId: ev.request_id,
      });
      onJobStateChange?.({ active: true, plan });
    } else if (ev.event === 'peeling') {
      setBusy(true, ev.label || 'Peeling stage…', ev.progress_pct || 15, {
        sub: ev.stage_index != null ? `Stage ${ev.stage_index} in progress` : 'Working in background…',
        canCancel: true,
      });
    } else if (ev.event === 'retrying') {
      const curPct = dom.progressBar ? parseInt(dom.progressBar.style.width, 10) || 25 : 25;
      setBusy(true, ev.label || 'Retrying Gemini stage…', ev.progress_pct || curPct, {
        sub: `Retry ${ev.attempt || '?'}/${ev.max_attempts || '?'} (${ev.reason || 'transient'})`,
        canCancel: true,
      });
      recordDiag(`Stage ${ev.stage_index ?? '?'} retry: ${ev.label}`, { requestId: ev.request_id });
    } else if (ev.event === 'heartbeat') {
      const curPct = dom.progressBar ? parseInt(dom.progressBar.style.width, 10) || 20 : 20;
      setBusy(true, ev.label || dom.progressText?.textContent || 'Working in background…', ev.progress_pct || curPct, {
        sub: 'Server still working — safe to switch tabs',
        canCancel: true,
      });
    } else if (ev.event === 'stage_ready' && plan) {
      const target = plan.stages_json?.[ev.stage_index];
      if (target && ev.image_path) {
        target.image_path = ev.image_path;
        imgCache.delete(ev.image_path);
        if (ev.line_drawing_path) {
          target.line_drawing_path = ev.line_drawing_path;
          plan.line_drawing_path = ev.line_drawing_path;
          lineOverlaySource = null;
          fallbackLineKey = null;
        }
      }
      activeStageIdx = ev.stage_index;
      diffFieldCache = null;
      const meta = ev.meta || {};
      const ms = meta.timings_ms?.total;
      const align = meta.alignment;
      const alignTxt = align?.applied ? ` dx=${align.dx} dy=${align.dy} cc=${align.cc}` : '';
      const skippedTxt = meta.skipped_resume ? ' (reused)' : '';
      const durTxt = ms ? ` ${(ms / 1000).toFixed(1)}s` : '';
      const modelTxt = meta.model ? ` ${meta.model}` : '';
      recordDiag(`Stage ${ev.stage_index} ready${skippedTxt}${durTxt}${modelTxt}${alignTxt}`, {
        requestId: ev.request_id,
      });
      setBusy(
        true,
        meta.skipped_resume ? `Reused saved Stage ${ev.stage_index}` : `Stage ${ev.stage_index} aligned & saved`,
        ev.progress_pct || 50,
        { sub: ms ? `Last stage: ${(ms / 1000).toFixed(1)}s` : 'Saved to studio', canCancel: true }
      );
      renderFilmstrip();
      renderCanvas();
    }
  }

  function _stagePathsSig(p) {
    if (!p || !Array.isArray(p.stages_json)) return '';
    return p.stages_json.map((s) => `${s.image_path || ''}|${s.line_drawing_path || ''}`).join(',');
  }

  function _finishMonitoredSuccess(updatedPlan, { opHint = null, meta = null, requestId = null } = {}) {
    plan = updatedPlan;
    lineOverlaySource = null;
    fallbackLineKey = null;
    diffFieldCache = null;
    filmstripSig = '';
    imgCache.clear();
    if (plan.status === 'planned') {
      panelTab = 'planner';
      activeStageIdx = 0;
      const timingSummary = meta?.elapsed_ms ? ` (${(meta.elapsed_ms / 1000).toFixed(1)}s via ${meta.model || 'Gemini'})` : '';
      recordDiag(`Analyze complete: plan #${plan.id}, ${plan.stages_json?.length || 0} stages${timingSummary}`, {
        requestId,
      });
      setStatus(`Plan ready${timingSummary}! Review stages below, then click Render Visual Progression.`, 'ok');
    } else {
      panelTab = 'studio';
      activeStageIdx = Math.min(Math.max(1, activeStageIdx || 1), Math.max(0, (plan.stages_json?.length || 2) - 1));
      if (opHint === 'repeel') {
        recordDiag(`Stage ${activeStageIdx} re-peeled successfully`, { requestId });
        setStatus(`Stage ${activeStageIdx} updated.`, 'ok');
      } else {
        recordDiag(`Render complete for plan #${plan.id}`, { requestId });
        setStatus('All painting stages rendered & locked!', 'ok');
      }
    }
    setBusy(false);
    renderAll();
    onJobStateChange?.({ active: false, plan, event: 'complete' });
  }

  function _finishMonitoredError(err, { opHint = null } = {}) {
    if (err?.plan) {
      plan = err.plan;
      diffFieldCache = null;
      filmstripSig = '';
    }
    setBusy(false);
    const isAnalysisFail =
      plan?.status === 'analysis_failed' || opHint === 'analyze' || opHint === 'analyze_render';
    if (err?.code === 'cancelled') {
      recordDiag(`Job cancelled (${opHint || 'op'})`, { requestId: err.requestId });
      setStatus(
        isAnalysisFail && !plan?.stages_json?.length
          ? 'Analysis cancelled.'
          : 'Cancelled. Any completed stages were saved.',
        'info'
      );
      showErrorBanner({
        title: isAnalysisFail && !plan?.stages_json?.length ? 'Analysis Cancelled' : 'Render Cancelled',
        detail:
          isAnalysisFail && !plan?.stages_json?.length
            ? 'No charges for unfinished stages. Try again whenever you like.'
            : 'Already-rendered stages are saved. You can resume whenever you like.',
        requestId: err.requestId,
        canResume: !isAnalysisFail && Boolean(plan?.stages_json?.length),
        onRetry:
          isAnalysisFail && !plan?.stages_json?.length
            ? () => runAnalyze({ autoRender: opHint === 'analyze_render' })
            : null,
      });
    } else {
      const msg = err?.message || 'Background job failed.';
      recordDiag(`Job failed [${err?.code || err?.status || 'err'}]: ${msg}`, { requestId: err?.requestId });
      setStatus(msg, 'error');
      const canResume = Boolean(plan && !plan.is_demo && hasMissingIntermediateStages(plan));
      showErrorBanner({
        title: isAnalysisFail
          ? 'Phase 1 Analysis Failed'
          : err?.stageIndex != null
            ? `Render Stopped at Stage ${err.stageIndex}`
            : opHint === 'repeel'
              ? `Re-Peel Failed (Stage ${activeStageIdx})`
              : 'Layer Rendering Failed',
        detail: msg,
        requestId: err?.requestId,
        canResume,
        onRetry: () => {
          if (isAnalysisFail && !plan?.stages_json?.length) {
            runAnalyze({ autoRender: opHint === 'analyze_render' });
          } else if (opHint === 'repeel') {
            runRepeelActiveStage();
          } else {
            runRenderProgression({ resume: hasSomeRenderedIntermediateStages(plan), skipSave: true });
          }
        },
      });
    }
    renderAll();
    onJobStateChange?.({ active: false, plan, event: err?.code === 'cancelled' ? 'cancelled' : 'error' });
  }

  async function monitorPlanJob(planId, { opHint = null, initialLabel = '', initialPct = 8 } = {}) {
    detachJobMonitor();
    const myToken = monitorToken;
    const ctrl = new AbortController();
    detachAbortCtrl = ctrl;
    activeMonitorPlanId = planId;

    setBusy(true, initialLabel || 'Running in background…', initialPct, {
      sub: 'Safe to switch browser tabs — progress keeps running',
      canCancel: true,
      opKind: opHint || 'render',
    });
    onJobStateChange?.({ active: true, plan });

    let wakeResolve = null;
    let pollTimer = null;
    const wake = () => {
      if (wakeResolve) {
        const fn = wakeResolve;
        wakeResolve = null;
        fn();
      }
    };
    const sleepOrWake = (ms) =>
      new Promise((resolve) => {
        wakeResolve = resolve;
        pollTimer = setTimeout(() => {
          pollTimer = null;
          if (wakeResolve === resolve) wakeResolve = null;
          resolve();
        }, ms);
      });

    const onVisibility = () => {
      if (document.visibilityState === 'visible') wake();
    };
    const onWakeEvent = () => wake();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onWakeEvent);
    window.addEventListener('focus', onWakeEvent);
    window.addEventListener('online', onWakeEvent);

    try {
      let trySse = true;
      let transientFailures = 0;

      while (myToken === monitorToken && !ctrl.signal.aborted) {
        if (trySse) {
          trySse = false;
          try {
            const done = await api.streamLayerPlanJob(planId, {
              signal: ctrl.signal,
              onEvent: (ev) => {
                if (myToken !== monitorToken) return;
                applyJobEvent(ev, { opHint });
              },
            });
            if (myToken !== monitorToken) return;
            _finishMonitoredSuccess(done.plan, {
              opHint,
              meta: done.meta || null,
              requestId: done.request_id || lastRequestId,
            });
            return;
          } catch (err) {
            if (myToken !== monitorToken || ctrl.signal.aborted) return;
            if (!_isTransientStreamErr(err)) {
              _finishMonitoredError(err, { opHint });
              return;
            }
            recordDiag(`Stream interrupted (${err.code || err.message}); reconciling with server…`, {
              requestId: err.requestId,
            });
          }
        }

        // Fallback / reconciliation poll loop
        try {
          const snap = await api.fetchLayerPlanJob(planId);
          if (myToken !== monitorToken) return;
          transientFailures = 0;

          if (snap?.plan) {
            const prevSig = _stagePathsSig(plan);
            plan = snap.plan;
            const nextSig = _stagePathsSig(plan);
            if (nextSig !== prevSig) {
              diffFieldCache = null;
              lineOverlaySource = null;
              fallbackLineKey = null;
              filmstripSig = '';
              renderAll();
            }
          }

          const job = snap?.job;
          if (job?.active) {
            setBusy(
              true,
              job.label || dom.progressText?.textContent || 'Working in background…',
              job.progress_pct || (dom.progressBar ? parseInt(dom.progressBar.style.width, 10) || 18 : 18),
              { sub: 'Reconnected — server still working', canCancel: true, opKind: opHint || job.op_kind || 'render' }
            );
          } else {
            const status = snap?.plan?.status || job?.status;
            if (status === 'ready' || status === 'planned') {
              _finishMonitoredSuccess(snap.plan, { opHint, requestId: job?.request_id || lastRequestId });
              return;
            }
            if (status === 'cancelled') {
              const e = new Error(snap?.plan?.error_message || job?.error_detail || 'Cancelled by user.');
              e.code = 'cancelled';
              e.plan = snap?.plan || plan;
              _finishMonitoredError(e, { opHint });
              return;
            }
            const e = new Error(
              snap?.plan?.error_message || job?.error_detail || 'Previous background job stopped unexpectedly.'
            );
            e.code = job?.error_code || 'layer_sim_error';
            e.plan = snap?.plan || plan;
            _finishMonitoredError(e, { opHint });
            return;
          }
        } catch (pollErr) {
          if (myToken !== monitorToken || ctrl.signal.aborted) return;
          if (pollErr?.status && pollErr.status < 500 && pollErr.status !== 408 && pollErr.status !== 429) {
            _finishMonitoredError(pollErr, { opHint });
            return;
          }
          if (document.visibilityState === 'visible') {
            transientFailures += 1;
            if (transientFailures >= 14) {
              _finishMonitoredError(pollErr, { opHint });
              return;
            }
          }
        }

        const waitMs = document.visibilityState === 'hidden' ? 4000 : 2500;
        await sleepOrWake(waitMs);
      }
    } finally {
      if (pollTimer) clearTimeout(pollTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onWakeEvent);
      window.removeEventListener('focus', onWakeEvent);
      window.removeEventListener('online', onWakeEvent);
      if (myToken === monitorToken) {
        detachAbortCtrl = null;
        activeMonitorPlanId = null;
      }
    }
  }

  async function runAnalyze({ autoRender = false } = {}) {
    if (!ctxRef || isBusy) return;
    if (!ctxRef.isSignedIn) {
      setStatus('Sign in with Google to generate custom AI layer plans, or try the $0 London demo.', 'error');
      return;
    }
    clearErrorBanner();
    const opKind = autoRender ? 'analyze_render' : 'analyze';
    setBusy(
      true,
      autoRender
        ? 'Starting background plan & render…'
        : 'Analysing brushwork & planning 7 painting stages…',
      10,
      {
        sub: 'Launching server job…',
        canCancel: true,
        opKind,
      }
    );
    setStatus(autoRender ? 'Starting Plan & Render background job…' : 'Starting Phase 1 VLM strategist…', 'busy');
    recordDiag(`Analyze started (tier=${qualityTier}, autoRender=${autoRender})`);

    try {
      if (!ctxRef.artworkId && onPromoteArtwork) {
        setBusy(true, 'Uploading artwork to your studio library…', 6, {
          sub: 'Saving source image…',
          canCancel: false,
          opKind,
        });
        const promoted = await onPromoteArtwork(ctxRef);
        if (promoted?.artworkId) {
          ctxRef.artworkId = promoted.artworkId;
          if (promoted.imageSrc) ctxRef.imageSrc = promoted.imageSrc;
        }
      }
      if (!ctxRef.artworkId) {
        throw new Error('Save or upload this artwork while signed in before analysing.');
      }

      const started = await api.startLayerAnalyzeJob(ctxRef.artworkId, {
        qualityTier,
        targetStages: 7,
        autoRender,
      });
      plan = started.plan;
      renderAll();
      await monitorPlanJob(plan.id, {
        opHint: opKind,
        initialLabel: started.job?.label || 'Analysing painting stages…',
        initialPct: started.job?.progress_pct || 10,
      });
    } catch (err) {
      setBusy(false);
      recordDiag(`Analyze start failed [${err.code || err.status || 'err'}]: ${err.message}`, {
        requestId: err.requestId,
      });
      setStatus(err.message || 'Analysis failed.', 'error');
      showErrorBanner({
        title: 'Phase 1 Analysis Failed',
        detail: err.message || 'Gemini could not analyse this painting.',
        requestId: err.requestId,
        canResume: false,
        onRetry: () => runAnalyze({ autoRender }),
      });
    }
  }

  async function savePlanEdits() {
    if (!plan || isBusy) return false;
    if (plan.is_demo) {
      renderAll();
      setStatus('Updated demo plan for this session.', 'ok');
      return true;
    }
    setStatus('Saving plan edits…', 'busy');
    try {
      plan = await api.updateLayerPlan(plan.id, {
        title: plan.title,
        quality_tier: qualityTier,
        artist_summary: plan.artist_summary,
        ground_json: plan.ground_json,
        strategy_brief_json: plan.strategy_brief_json || undefined,
        stages_json: plan.stages_json,
      });
      diffFieldCache = null;
      setStatus('Saved stage plan.', 'ok');
      renderAll();
      return true;
    } catch (err) {
      recordDiag(`Save plan failed: ${err.message}`, { requestId: err.requestId });
      setStatus(err.message || 'Could not save plan.', 'error');
      showErrorBanner({
        title: 'Could Not Save Plan Edits',
        detail: err.message || 'Failed to save changes before rendering.',
        requestId: err.requestId,
        onRetry: () => savePlanEdits(),
      });
      return false;
    }
  }

  async function runRenderProgression({ resume = false, skipSave = false } = {}) {
    if (!plan || plan.is_demo || isBusy) return;
    clearErrorBanner();

    if (!skipSave) {
      const saved = await savePlanEdits();
      if (!saved) return;
    }

    setBusy(
      true,
      resume ? 'Resuming remaining painting stages…' : 'Starting reverse-peel chain…',
      6,
      {
        sub: 'Launching background job…',
        canCancel: true,
        opKind: 'render',
      }
    );
    setStatus(resume ? 'Resuming remaining geometry-locked stages…' : 'Rendering geometry-locked stages…', 'busy');
    recordDiag(`Render ${resume ? 'resumed' : 'started'} for plan #${plan.id} (tier=${qualityTier})`);

    try {
      const started = await api.startLayerRenderJob(plan.id, { resume });
      plan = started.plan;
      await monitorPlanJob(plan.id, {
        opHint: 'render',
        initialLabel: started.job?.label || (resume ? 'Resuming remaining stages…' : 'Starting reverse-peel chain…'),
        initialPct: started.job?.progress_pct || 8,
      });
    } catch (err) {
      setBusy(false);
      const msg = err?.message || 'Rendering failed.';
      recordDiag(`Render start failed [${err?.code || err?.status || 'err'}]: ${msg}`, {
        requestId: err?.requestId,
      });
      setStatus(msg, 'error');
      showErrorBanner({
        title: 'Layer Rendering Failed',
        detail: msg,
        requestId: err?.requestId,
        canResume: hasMissingIntermediateStages(plan),
        onRetry: () => runRenderProgression({ resume: hasSomeRenderedIntermediateStages(plan), skipSave: true }),
      });
      renderAll();
    }
  }

  async function cancelActiveOperation() {
    if (!isBusy) return;
    recordDiag(`User requested cancel (${activeOpKind || 'op'})`);
    setBusy(true, 'Cancelling…', 100, { sub: 'Stopping active server job…', canCancel: false });
    try {
      if (plan && !plan.is_demo) {
        await api.cancelLayerPlanRender(plan.id).catch(() => null);
      }
    } finally {
      detachJobMonitor();
      if (plan && !plan.is_demo) {
        const snap = await api.fetchLayerPlanJob(plan.id).catch(() => null);
        if (snap?.plan) plan = snap.plan;
      }
      setBusy(false);
      setStatus('Cancelled. Any completed stages were saved.', 'info');
      renderAll();
      onJobStateChange?.({ active: false, plan, event: 'cancelled' });
    }
  }

  async function runRepeelActiveStage() {
    if (!plan || plan.is_demo || isBusy) return;
    const stages = getDisplayStages();
    if (activeStageIdx < 1 || activeStageIdx >= stages.length - 1) return;
    clearErrorBanner();
    const isStage1Underdrawing = activeStageIdx === 1 && stages[1]?.technique === 'underdrawing_wash';
    const busyLabel = isStage1Underdrawing
      ? 'Rebuilding Stage 1 lines & wash from Stage 2…'
      : `Re-peeling Stage ${activeStageIdx}…`;
    setBusy(true, busyLabel, 20, { sub: 'Starting background job…', canCancel: true, opKind: 'repeel' });
    setStatus(busyLabel, 'busy');
    recordDiag(`Re-peel started on Stage ${activeStageIdx} (cascade=${Boolean(dom.repeelCascade?.checked)})`);
    try {
      const payload = isStage1Underdrawing
        ? { quality_tier: qualityTier, cascade: false }
        : {
            reverse_peel_prompt: dom.repeelPrompt.value.trim(),
            quality_tier: qualityTier,
            cascade: Boolean(dom.repeelCascade.checked),
          };
      const started = await api.startLayerRepeelJob(plan.id, activeStageIdx, payload);
      plan = started.plan;
      await monitorPlanJob(plan.id, {
        opHint: 'repeel',
        initialLabel: started.job?.label || busyLabel,
        initialPct: started.job?.progress_pct || 25,
      });
    } catch (err) {
      setBusy(false);
      recordDiag(`Re-peel start failed on Stage ${activeStageIdx}: ${err.message}`, { requestId: err.requestId });
      setStatus(err.message || 'Re-peel failed.', 'error');
      showErrorBanner({
        title: `Re-Peel Failed (Stage ${activeStageIdx})`,
        detail: err.message || 'Could not re-peel this stage.',
        requestId: err.requestId,
        onRetry: () => runRepeelActiveStage(),
      });
    }
  }

  async function runDeletePlan() {
    if (!plan || plan.is_demo || isBusy) return;
    if (!confirm('Delete this layer plan and its rendered stages?')) return;
    clearErrorBanner();
    try {
      await api.deleteLayerPlan(plan.id);
      plan = null;
      activeStageIdx = 0;
      diffFieldCache = null;
      lineOverlaySource = null;
      fallbackLineKey = null;
      filmstripSig = '';
      setStatus('Deleted layer plan.', 'info');
      renderAll();
    } catch (err) {
      recordDiag(`Delete plan failed: ${err.message}`, { requestId: err.requestId });
      setStatus(err.message || 'Delete failed.', 'error');
      showErrorBanner({
        title: 'Delete Failed',
        detail: err.message,
        requestId: err.requestId,
      });
    }
  }

  function updateEmptyNote() {
    if (!dom.emptyNote) return;
    if (simStatus.unavailable) {
      dom.emptyNote.textContent = 'Could not reach the server to check Layer Simulator status — try refreshing or use the offline London demo.';
    } else if (!ctxRef?.isSignedIn) {
      dom.emptyNote.textContent = 'Signed out: try the pre-rendered London demo ($0) right away, or sign in with Google to analyse your own paintings.';
    } else if (!simStatus.gemini_configured) {
      dom.emptyNote.textContent = 'Server note: GEMINI_API_KEY is not configured yet — use the pre-rendered London demo ($0) to test the simulator.';
    } else {
      dom.emptyNote.textContent = `Daily quota: ${simStatus.daily_limit}/day per signed-in artist. Saved permanently on this artwork.`;
    }
  }

  // --- Bind UI events once ---
  dom.btnBackLines?.addEventListener('click', () => onBackToLines?.());
  dom.btnStageLines?.addEventListener('click', () => {
    const stages = getDisplayStages();
    const st = stages[activeStageIdx];
    if (!st?.image_path || isBusy) return;
    onStageToLineDrawing?.({
      stageIndex: activeStageIdx,
      stageTitle: st.title || `Stage ${activeStageIdx}`,
      imageSrc: st.image_path,
    });
  });
  dom.btnLoadDemo?.addEventListener('click', loadDemoPlan);
  dom.btnAnalyzeRender?.addEventListener('click', () => runAnalyze({ autoRender: true }));
  dom.btnAnalyze?.addEventListener('click', () => runAnalyze({ autoRender: false }));
  dom.btnSavePlan?.addEventListener('click', savePlanEdits);
  dom.btnRender?.addEventListener('click', () => runRenderProgression({ resume: false }));
  dom.btnResume?.addEventListener('click', () => runRenderProgression({ resume: true }));
  dom.btnReanalyze?.addEventListener('click', () => runAnalyze({ autoRender: false }));
  dom.btnDeletePlan?.addEventListener('click', runDeletePlan);
  dom.btnRepeel?.addEventListener('click', runRepeelActiveStage);
  dom.btnCancelOp?.addEventListener('click', cancelActiveOperation);

  dom.btnErrorDismiss?.addEventListener('click', clearErrorBanner);
  dom.btnErrorResume?.addEventListener('click', () => runRenderProgression({ resume: true, skipSave: true }));
  dom.btnErrorRetry?.addEventListener('click', () => {
    const fn = retryAction;
    clearErrorBanner();
    fn?.();
  });

  dom.btnCopyDiag?.addEventListener('click', async () => {
    const txt = diagEntries.join('\n') || 'No diagnostics recorded yet.';
    try {
      await navigator.clipboard.writeText(txt);
      setStatus('Copied diagnostics log to clipboard.', 'ok');
    } catch {
      setStatus('Select and copy the log text manually.', 'info');
    }
  });

  const parseLines = (text) =>
    String(text || '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

  dom.editBriefAreas?.addEventListener('input', (e) => {
    if (!plan?.strategy_brief_json) return;
    plan.strategy_brief_json.spatial_areas = parseLines(e.target.value)
      .slice(0, 3)
      .map((line, i) => {
        const colonIdx = line.indexOf(':');
        if (colonIdx === -1) {
          return { label: `Area ${i + 1}`, zone_elements: line };
        }
        return {
          label: line.slice(0, colonIdx).trim() || `Area ${i + 1}`,
          zone_elements: line.slice(colonIdx + 1).trim(),
        };
      });
  });
  dom.editBriefKeep?.addEventListener('input', (e) => {
    if (!plan?.strategy_brief_json) return;
    plan.strategy_brief_json.integral_elements_keep_intact = parseLines(e.target.value);
  });
  dom.editBriefOverlays?.addEventListener('input', (e) => {
    if (!plan?.strategy_brief_json) return;
    plan.strategy_brief_json.true_thin_overlays = parseLines(e.target.value);
  });
  dom.editBriefForbid?.addEventListener('input', (e) => {
    if (!plan?.strategy_brief_json) return;
    plan.strategy_brief_json.peel_do_not_invent = parseLines(e.target.value);
  });

  dom.btnMixGround?.addEventListener('click', () => {
    const hex = plan?.ground_json?.hex || '#C99A6E';
    onOpenInMixer?.(hex);
  });

  dom.btnApplyLines?.addEventListener('click', () => {
    const aid = plan?.stages_json?.[activeStageIdx]?.line_drawing_aid;
    if (viewMode === 'lines') {
      viewMode = 'stage';
    } else {
      viewMode = 'lines';
      if (aid?.opacity_pct !== undefined) {
        lineOpacityPct = Math.max(0, Math.min(80, Number(aid.opacity_pct)));
        dom.lineOpacity.value = String(lineOpacityPct);
        dom.lineOpacityVal.textContent = `${lineOpacityPct}%`;
      }
    }
    renderStudioCard();
    renderCanvas();
  });

  dom.btnSaveNotes?.addEventListener('click', async () => {
    const st = plan?.stages_json?.[activeStageIdx];
    if (!st) return;
    st.artist_notes = dom.cardNotes.value;
    await savePlanEdits();
  });

  dom.btnAddStage?.addEventListener('click', () => {
    if (!plan) return;
    const arr = plan.stages_json;
    const insertAt = Math.max(1, arr.length - 1);
    arr.splice(insertAt, 0, {
      stage_index: insertAt,
      key: `stage_custom_${Date.now()}`,
      title: `Stage ${insertAt} · Intermediate Pass`,
      session: 'Session 2: Masses',
      drying_before: 'tacky_lean',
      technique: 'opaque_block_in',
      brush_suggestion: '#6 filbert',
      line_drawing_aid: { recommended: false, opacity_pct: 35, note: '' },
      palette_mixes: [],
      artist_notes: '',
      reverse_peel_prompt: 'Subtract ONLY the brushstrokes added in this intermediate pass and simplify the vacated space into the underlying paint—never invent, add, or change structure.',
      image_path: null,
    });
    arr.forEach((s, i) => (s.stage_index = i));
    renderAll();
  });

  dom.modeGroup?.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg');
    if (!btn) return;
    viewMode = btn.dataset.mode;
    peekingFinal = false;
    renderStudioCard();
    renderCanvas();
  });

  dom.panelTabs?.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg');
    if (!btn) return;
    panelTab = btn.dataset.tab;
    syncPanelTabs();
  });

  [dom.emptyTier, dom.planTier].forEach((group) => {
    group?.addEventListener('click', (e) => {
      const btn = e.target.closest('.seg');
      if (!btn) return;
      qualityTier = btn.dataset.tier;
      syncTierButtons();
    });
  });

  dom.lineOpacity?.addEventListener('input', () => {
    lineOpacityPct = Number(dom.lineOpacity.value);
    dom.lineOpacityVal.textContent = `${lineOpacityPct}%`;
    scheduleCanvasRender();
  });

  dom.diffThresh?.addEventListener('input', () => {
    diffThreshold = Number(dom.diffThresh.value);
    dom.diffThreshVal.textContent = String(diffThreshold);
    scheduleCanvasRender();
  });

  dom.btnPrev?.addEventListener('click', () => selectStage(activeStageIdx - 1));
  dom.btnNext?.addEventListener('click', () => selectStage(activeStageIdx + 1));

  // Hold-to-peek finished painting (pointer + mobile, prevents iOS text selection & callout)
  if (dom.btnPeekFinal) {
    const startPeek = (e) => {
      if (e.button && e.button !== 0) return;
      e.preventDefault();
      window.getSelection?.()?.removeAllRanges?.();
      try {
        dom.btnPeekFinal.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore if pointer capture is unsupported for this event type
      }
      if (peekingFinal) return;
      peekingFinal = true;
      renderCanvas();
    };
    const endPeek = () => {
      if (!peekingFinal) return;
      peekingFinal = false;
      renderCanvas();
    };
    dom.btnPeekFinal.addEventListener('pointerdown', startPeek);
    dom.btnPeekFinal.addEventListener('pointerup', endPeek);
    dom.btnPeekFinal.addEventListener('pointercancel', endPeek);
    dom.btnPeekFinal.addEventListener('lostpointercapture', endPeek);
    dom.btnPeekFinal.addEventListener('pointerleave', (e) => {
      if (dom.btnPeekFinal.hasPointerCapture?.(e.pointerId)) return;
      endPeek();
    });
    dom.btnPeekFinal.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        window.getSelection?.()?.removeAllRanges?.();
        if (!peekingFinal) {
          peekingFinal = true;
          renderCanvas();
        }
      },
      { passive: false }
    );
    dom.btnPeekFinal.addEventListener('touchend', (e) => {
      e.preventDefault();
      endPeek();
    });
    dom.btnPeekFinal.addEventListener('touchcancel', (e) => {
      e.preventDefault();
      endPeek();
    });
    dom.btnPeekFinal.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.btnPeekFinal.addEventListener('selectstart', (e) => e.preventDefault());
    window.addEventListener('blur', endPeek);
  }

  // Split Wipe dragging (mouse + touch)
  let draggingWipe = false;
  function moveWipeFromClientX(clientX) {
    const rect = dom.canvas.getBoundingClientRect();
    if (rect.width <= 0) return;
    wipePct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    scheduleCanvasRender();
  }
  dom.wipeHandle?.addEventListener('pointerdown', (e) => {
    draggingWipe = true;
    dom.wipeHandle.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });
  dom.canvas?.addEventListener('pointerdown', (e) => {
    if (viewMode !== 'wipe' || peekingFinal) return;
    draggingWipe = true;
    moveWipeFromClientX(e.clientX);
  });
  window.addEventListener('pointermove', (e) => {
    if (!draggingWipe || viewMode !== 'wipe') return;
    moveWipeFromClientX(e.clientX);
  });
  window.addEventListener('pointerup', () => {
    draggingWipe = false;
  });

  // Mobile/touch horizontal swipe on the painting stage steps between stages (clamped, no wraparound)
  let lsSwipeStart = null;
  let lsSwipeMultiTouch = false;
  let lsSwipeAxis = null; // 'x' | 'y' | null

  dom.stageWell?.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length > 1) {
        lsSwipeMultiTouch = true;
        lsSwipeStart = null;
        return;
      }
      lsSwipeMultiTouch = false;
      lsSwipeAxis = null;
      if (
        e.touches.length !== 1 ||
        !plan ||
        isBusy ||
        peekingFinal ||
        draggingWipe ||
        viewMode === 'wipe' ||
        e.target?.closest?.('button, input, a, select, textarea, .ls-wipe-handle')
      ) {
        lsSwipeStart = null;
        return;
      }
      const t = e.touches[0];
      lsSwipeStart = { x: t.clientX, y: t.clientY, lastX: t.clientX, lastY: t.clientY, t: performance.now() };
    },
    { passive: true }
  );

  dom.stageWell?.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1) {
        lsSwipeMultiTouch = true;
        lsSwipeStart = null;
        return;
      }
      if (!lsSwipeStart || lsSwipeMultiTouch || viewMode === 'wipe' || draggingWipe || peekingFinal) {
        return;
      }
      const t = e.touches[0];
      lsSwipeStart.lastX = t.clientX;
      lsSwipeStart.lastY = t.clientY;
      const dx = lsSwipeStart.lastX - lsSwipeStart.x;
      const dy = lsSwipeStart.lastY - lsSwipeStart.y;
      if (!lsSwipeAxis && Math.hypot(dx, dy) > 12) {
        lsSwipeAxis = Math.abs(dx) > Math.abs(dy) * 1.3 ? 'x' : 'y';
      }
      if (lsSwipeAxis === 'x' && e.cancelable) {
        e.preventDefault();
      }
    },
    { passive: false }
  );

  dom.stageWell?.addEventListener(
    'touchcancel',
    () => {
      lsSwipeStart = null;
      lsSwipeMultiTouch = false;
      lsSwipeAxis = null;
    },
    { passive: true }
  );

  dom.stageWell?.addEventListener(
    'touchend',
    (e) => {
      if (
        !lsSwipeStart ||
        lsSwipeMultiTouch ||
        lsSwipeAxis === 'y' ||
        !plan ||
        isBusy ||
        peekingFinal ||
        draggingWipe ||
        viewMode === 'wipe'
      ) {
        lsSwipeStart = null;
        lsSwipeAxis = null;
        if (!e.touches?.length) lsSwipeMultiTouch = false;
        return;
      }
      const start = lsSwipeStart;
      lsSwipeStart = null;
      lsSwipeAxis = null;
      if (!e.touches?.length) lsSwipeMultiTouch = false;

      const stages = getDisplayStages();
      if (stages.length < 2) return;

      const t = e.changedTouches?.[0];
      const dx = (t ? t.clientX : start.lastX) - start.x;
      const dy = (t ? t.clientY : start.lastY) - start.y;
      const dt = performance.now() - start.t;
      if (dt < 900 && Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.35) {
        const nextIdx = Math.max(0, Math.min(stages.length - 1, activeStageIdx + (dx < 0 ? 1 : -1)));
        if (nextIdx !== activeStageIdx) {
          selectStage(nextIdx);
        }
      }
    },
    { passive: true }
  );

  // Keyboard navigation while Layer Simulator is active
  window.addEventListener('keydown', (e) => {
    if (!isActiveView || !plan) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      selectStage(activeStageIdx - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      selectStage(activeStageIdx + 1);
    } else if (e.code === 'Space' && !peekingFinal) {
      e.preventDefault();
      peekingFinal = true;
      renderCanvas();
    }
  });
  window.addEventListener('keyup', (e) => {
    if (!isActiveView) return;
    if (e.code === 'Space' && peekingFinal) {
      peekingFinal = false;
      renderCanvas();
    }
  });

  return {
    async open(ref) {
      ctxRef = { ...ref };
      plan = null;
      activeStageIdx = 0;
      viewMode = 'stage';
      panelTab = 'studio';
      peekingFinal = false;
      diffFieldCache = null;
      lineOverlaySource = null;
      fallbackLineKey = null;
      filmstripSig = '';
      clearErrorBanner();
      setStatus('');

      try {
        const fetched = await api.fetchLayerSimStatus();
        simStatus = { ...fetched, unavailable: false };
      } catch (err) {
        simStatus = { gemini_configured: false, daily_limit: 30, unavailable: true };
        recordDiag(`Status check failed: ${err.message}`, { requestId: err.requestId });
      }
      updateEmptyNote();

      const isDemoArt =
        ref.sampleKey === 'london-sunset-terrace' ||
        String(ref.imageSrc || '').includes('demos/layer_sim');
      if (isDemoArt) {
        await loadDemoPlan();
        return;
      }

      if (ref.isSignedIn && ref.artworkId) {
        try {
          const existing = await api.listArtworkLayerPlans(ref.artworkId);
          if (existing.length > 0) {
            plan = existing[0];
            qualityTier = plan.quality_tier || 'standard';
            activeStageIdx = plan.status === 'ready' ? 1 : 0;
            panelTab = plan.status === 'ready' ? 'studio' : 'planner';

            if (plan.status === 'analysis_failed') {
              showErrorBanner({
                title: 'Previous Analysis Failed',
                detail: plan.error_message || 'Gemini could not finish planning stages. Try again anytime.',
                canResume: false,
                onRetry: () => runAnalyze({ autoRender: false }),
              });
            } else if (plan.status === 'failed' || plan.status === 'cancelled') {
              showErrorBanner({
                title: plan.status === 'cancelled' ? 'Previous Render Cancelled' : 'Previous Render Stopped',
                detail: plan.error_message || 'Some stages were not finished. Click Resume to finish remaining stages.',
                canResume: hasMissingIntermediateStages(plan),
                onRetry: hasMissingIntermediateStages(plan)
                  ? () => runRenderProgression({ resume: true, skipSave: true })
                  : () => runAnalyze({ autoRender: false }),
              });
            } else if (
              plan.status === 'rendering' ||
              plan.status === 'analyzing' ||
              plan.status === 'repeeling'
            ) {
              renderAll();
              try {
                const snap = await api.fetchLayerPlanJob(plan.id);
                if (snap?.plan) plan = snap.plan;
                if (snap?.job?.active) {
                  recordDiag(`Re-attaching to active ${snap.job.op_kind || plan.status} job for plan #${plan.id}`);
                  monitorPlanJob(plan.id, {
                    opHint: snap.job.op_kind || plan.status,
                    initialLabel: snap.job.label || 'Reconnecting to background job…',
                    initialPct: snap.job.progress_pct || 18,
                  });
                  return;
                }
                showErrorBanner({
                  title:
                    plan.status === 'analyzing'
                      ? 'Previous Analysis Interrupted'
                      : 'Previous Render Interrupted',
                  detail:
                    plan.status === 'analyzing'
                      ? 'A previous analysis stopped before finishing. Click Retry to run again.'
                      : 'A previous render appears stuck. Click Resume to continue from saved stages.',
                  canResume: hasMissingIntermediateStages(plan),
                  onRetry:
                    plan.status === 'analyzing'
                      ? () => runAnalyze({ autoRender: false })
                      : () => runRenderProgression({ resume: true, skipSave: true }),
                });
              } catch (jobErr) {
                recordDiag(`Could not inspect active plan #${plan.id}: ${jobErr.message}`);
              }
            }
          }
        } catch (err) {
          recordDiag(`Could not load saved layer plans: ${err.message}`, { requestId: err.requestId });
          showErrorBanner({
            title: 'Could Not Load Saved Plans',
            detail: err.message || 'Failed to fetch saved layer plans for this artwork.',
            requestId: err.requestId,
            onRetry: () => this.open(ref),
          });
        }
      }
      renderAll();
    },

    async resumeIfActive() {
      if (!plan || plan.is_demo || !ctxRef?.isSignedIn) return;
      if (activeMonitorPlanId === plan.id) return;
      try {
        const snap = await api.fetchLayerPlanJob(plan.id);
        if (snap?.plan) {
          plan = snap.plan;
          diffFieldCache = null;
          filmstripSig = '';
          renderAll();
        }
        if (snap?.job?.active) {
          monitorPlanJob(plan.id, {
            opHint: snap.job.op_kind || plan.status,
            initialLabel: snap.job.label || 'Reconnecting to background job…',
            initialPct: snap.job.progress_pct || 18,
          });
        }
      } catch {
        // ignore transient resume check error
      }
    },

    setActive(active) {
      isActiveView = Boolean(active);
      if (active) {
        renderCanvas();
        if (plan && !plan.is_demo && !activeMonitorPlanId) {
          this.resumeIfActive();
        }
      } else {
        // Detach SSE listener only — keep server background job running!
        detachJobMonitor();
      }
    },

    reset() {
      // Never cancel the backend job on SPA navigation or reset
      detachJobMonitor();
      setBusy(false);
      plan = null;
      ctxRef = null;
      activeStageIdx = 0;
      peekingFinal = false;
      diffFieldCache = null;
      lineOverlaySource = null;
      fallbackLineKey = null;
      filmstripSig = '';
      clearErrorBanner();
      setStatus('');
      dom.btnStageLines?.classList.add('hidden');
      renderAll();
    },
  };
}
