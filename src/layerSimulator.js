/**
 * Step 3: Interactive Layered Painting Simulator Controller.
 *
 * Supports:
 *  - Bundled $0 pre-rendered London · Sunset Terrace demo (works signed out!)
 *  - Phase 1 Gemini VLM Master Painter Strategist + human-in-the-loop editable stage plan
 *  - Phase 2 Geometry-Locked Reverse Peel SSE streaming + single-stage re-peel
 *  - 4 HTML5 Canvas 2D viewing modes:
 *      1. Stage View (plus Space / button hold-to-peek finished painting)
 *      2. Split Wipe (Prev | Current draggable curtain, touch + mouse)
 *      3. New Paint Highlight (live perceptual OKLab ΔE diff over dimmed prev stage)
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

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
  onOpenInMixer,
  onPromoteArtwork,
} = {}) {
  const dom = {
    workspace: document.getElementById('layer-sim-workspace'),
    modeGroup: document.getElementById('ls-view-modes'),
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
    progressBar: document.getElementById('ls-progress-bar'),

    emptyCard: document.getElementById('ls-empty-card'),
    emptyTier: document.getElementById('ls-empty-tier'),
    btnAnalyze: document.getElementById('ls-btn-analyze'),
    btnLoadDemo: document.getElementById('ls-btn-load-demo'),
    emptyNote: document.getElementById('ls-empty-note'),

    filmstripBar: document.getElementById('ls-filmstrip-bar'),
    btnPrev: document.getElementById('ls-prev-stage'),
    btnNext: document.getElementById('ls-next-stage'),
    stageIndicator: document.getElementById('ls-stage-indicator'),
    filmstrip: document.getElementById('ls-filmstrip'),

    btnBackLines: document.getElementById('ls-btn-back-lines'),
    planSubtitle: document.getElementById('ls-plan-subtitle'),
    demoPill: document.getElementById('ls-demo-pill'),
    panelTabs: document.getElementById('ls-panel-tabs'),
    status: document.getElementById('ls-status'),

    strategyFold: document.getElementById('ls-strategy-fold'),
    groundMeta: document.getElementById('ls-ground-meta'),
    artistSummary: document.getElementById('ls-artist-summary'),
    groundChip: document.getElementById('ls-ground-chip'),
    groundName: document.getElementById('ls-ground-name'),
    groundEvidence: document.getElementById('ls-ground-evidence'),
    btnMixGround: document.getElementById('ls-btn-mix-ground'),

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
    planStagesList: document.getElementById('ls-plan-stages-list'),
    btnAddStage: document.getElementById('ls-btn-add-stage'),
    btnSavePlan: document.getElementById('ls-btn-save-plan'),
    btnRender: document.getElementById('ls-btn-render'),
    btnReanalyze: document.getElementById('ls-btn-reanalyze'),
    btnDeletePlan: document.getElementById('ls-btn-delete-plan'),
  };

  let ctxRef = null; // { artworkId, localId, sampleKey, title, imageSrc, lineDrawingUrl, isSignedIn }
  let isActiveView = false;
  let simStatus = { gemini_configured: false, daily_limit: 15 };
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

  const imgCache = new Map();
  let lineOverlaySource = null; // HTMLImageElement | HTMLCanvasElement | null
  let fallbackLineKey = null;
  let pixelBufA = document.createElement('canvas');
  let pixelBufB = document.createElement('canvas');
  let lastDiffCache = { key: null, data: null };

  const isMobileViewport = () => window.matchMedia('(max-width: 768px)').matches;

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

  function setBusy(busy, label = '', pct = 0) {
    isBusy = busy;
    dom.loadingScrim?.classList.toggle('hidden', !busy);
    if (dom.progressText && label) dom.progressText.textContent = label;
    if (dom.progressBar) dom.progressBar.style.width = `${Math.max(4, Math.min(100, pct))}%`;
    dom.btnAnalyze.disabled = busy;
    dom.btnRender.disabled = busy;
    dom.btnRepeel.disabled = busy;
    dom.btnSavePlan.disabled = busy;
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
      } catch {
        // fall through to Sobel fallback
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
  }

  function renderFilmstrip() {
    const stages = getDisplayStages();
    if (!stages.length) {
      dom.filmstripBar?.classList.add('hidden');
      return;
    }
    dom.filmstripBar?.classList.remove('hidden');
    activeStageIdx = Math.max(0, Math.min(stages.length - 1, activeStageIdx));
    dom.stageIndicator.textContent = `Stage ${activeStageIdx} / ${stages.length - 1}`;
    dom.btnPrev.disabled = activeStageIdx <= 0;
    dom.btnNext.disabled = activeStageIdx >= stages.length - 1;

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
      const imgHtml = st.image_path
        ? `<img src="${esc(st.image_path)}" alt="${esc(st.title)}" loading="lazy" />`
        : `<span class="ls-thumb-pending">Not rendered</span>`;
      btn.innerHTML = `
        <div class="ls-thumb-img">${imgHtml}</div>
        <div class="ls-thumb-meta">
          <span class="ls-thumb-num">S${idx}</span>
          <span class="ls-thumb-title">${esc(shortTitle || `Stage ${idx}`)}</span>
        </div>
      `;
      btn.addEventListener('click', () => selectStage(idx));
      dom.filmstrip.appendChild(btn);
    });
    dom.filmstrip.scrollLeft = prevScroll;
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

    // Single-stage re-peel panel (owned plans only, intermediate stages 1..N-1)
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
    dom.btnSavePlan.textContent = plan.is_demo ? 'Apply Edits (Session)' : 'Save Plan Edits';
    dom.btnReanalyze.textContent = plan.is_demo ? 'Plan My Artwork' : 'New AI Plan';
    syncTierButtons();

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
            ? `<textarea class="ls-textarea ls-edit-peel" rows="2" placeholder="Reverse-peel instruction (what to remove from S${idx} to reveal S${idx - 1})…">${esc(st.reverse_peel_prompt || '')}</textarea>`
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

  async function renderCanvas() {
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
    } catch {
      return;
    }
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

    // Badge when peeking or viewing an unrendered stage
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
      const prevImg = await ensureImage(prevSrc);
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
      dom.wipePrevLabel.textContent = currIdx === 0 ? `S0` : `Prev · S${prevIdx}`;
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
      const prevImg = await ensureImage(prevStage.image_path);
      const cacheKey = `${prevStage.image_path}|${currStage.image_path}|${w}x${h}|${diffThreshold}`;
      let imgData = lastDiffCache.key === cacheKey ? lastDiffCache.data : null;

      if (!imgData) {
        pixelBufA.width = w;
        pixelBufA.height = h;
        pixelBufB.width = w;
        pixelBufB.height = h;
        const aCtx = pixelBufA.getContext('2d', { willReadFrequently: true });
        const bCtx = pixelBufB.getContext('2d', { willReadFrequently: true });
        aCtx.drawImage(prevImg, 0, 0, w, h);
        bCtx.drawImage(currImg, 0, 0, w, h);
        const aData = aCtx.getImageData(0, 0, w, h).data;
        const bImg = bCtx.getImageData(0, 0, w, h);
        const bData = bImg.data;
        const thr = diffThreshold / 100;

        for (let i = 0; i < bData.length; i += 4) {
          const la = rgbToOklab(aData[i], aData[i + 1], aData[i + 2]);
          const lb = rgbToOklab(bData[i], bData[i + 1], bData[i + 2]);
          const dE = Math.hypot(lb.L - la.L, lb.a - la.a, lb.b - la.b);
          if (dE < thr) {
            // Dim unchanged previous layer into calm warm monochrome
            const lum = Math.round((0.299 * aData[i] + 0.587 * aData[i + 1] + 0.114 * aData[i + 2]) * 0.38);
            bData[i] = lum;
            bData[i + 1] = lum;
            bData[i + 2] = Math.round(lum * 1.04);
          } else {
            // Gently accentuate newly painted strokes
            const boost = Math.min(1, (dE - thr) / Math.max(0.06, thr * 1.6));
            if (boost < 0.35) {
              const lum = 0.299 * aData[i] + 0.587 * aData[i + 1] + 0.114 * aData[i + 2];
              const m = boost / 0.35;
              bData[i] = Math.round(lum * 0.38 * (1 - m) + bData[i] * m);
              bData[i + 1] = Math.round(lum * 0.38 * (1 - m) + bData[i + 1] * m);
              bData[i + 2] = Math.round(lum * 0.4 * (1 - m) + bData[i + 2] * m);
            }
          }
          bData[i + 3] = 255;
        }
        imgData = bImg;
        lastDiffCache = { key: cacheKey, data: imgData };
      }
      ctx.putImageData(imgData, 0, 0);
      dom.stageBadge.textContent = `New paint added in S${currIdx} vs S${prevIdx} (OKLab ΔE)`;
      dom.stageBadge.classList.remove('hidden');
      return;
    }

    if (viewMode === 'lines') {
      ctx.drawImage(currImg, 0, 0, w, h);
      const overlay = await ensureLineOverlay(w, h);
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
    renderFilmstrip();
    renderStudioCard();
    renderCanvas();
  }

  async function loadDemoPlan() {
    setStatus('Loading pre-rendered London demo…', 'busy');
    try {
      plan = await api.fetchDemoLayerPlan();
      qualityTier = plan.quality_tier || 'pro';
      activeStageIdx = 1;
      viewMode = 'stage';
      panelTab = 'studio';
      lastDiffCache = { key: null, data: null };
      lineOverlaySource = null;
      fallbackLineKey = null;
      setStatus('Loaded London · Sunset Terrace demo ($0 API cost).', 'ok');
      renderAll();
    } catch (err) {
      setStatus(`Could not load demo: ${err.message}`, 'error');
    }
  }

  async function runAnalyze() {
    if (!ctxRef || isBusy) return;
    if (!ctxRef.isSignedIn) {
      setStatus('Sign in with Google to generate custom AI layer plans, or try the $0 London demo.', 'error');
      return;
    }
    setBusy(true, 'Analysing brushwork & planning painting stages…', 20);
    setStatus('Running Phase 1 VLM strategist…', 'busy');
    try {
      if (!ctxRef.artworkId && onPromoteArtwork) {
        const promoted = await onPromoteArtwork(ctxRef);
        if (promoted?.artworkId) {
          ctxRef.artworkId = promoted.artworkId;
          if (promoted.imageSrc) ctxRef.imageSrc = promoted.imageSrc;
        }
      }
      if (!ctxRef.artworkId) {
        throw new Error('Save or upload this artwork while signed in before analysing.');
      }
      plan = await api.analyzeArtworkLayers(ctxRef.artworkId, {
        qualityTier,
        targetStages: 7,
      });
      activeStageIdx = 0;
      panelTab = 'planner';
      lastDiffCache = { key: null, data: null };
      lineOverlaySource = null;
      fallbackLineKey = null;
      setStatus('Plan ready! Review or tweak stages below, then click Render Visual Progression.', 'ok');
      renderAll();
    } catch (err) {
      setStatus(err.message || 'Analysis failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function savePlanEdits() {
    if (!plan || isBusy) return;
    if (plan.is_demo) {
      renderAll();
      setStatus('Updated demo plan for this session.', 'ok');
      return;
    }
    setStatus('Saving plan edits…', 'busy');
    try {
      plan = await api.updateLayerPlan(plan.id, {
        title: plan.title,
        quality_tier: qualityTier,
        artist_summary: plan.artist_summary,
        ground_json: plan.ground_json,
        stages_json: plan.stages_json,
      });
      lastDiffCache = { key: null, data: null };
      setStatus('Saved stage plan.', 'ok');
      renderAll();
    } catch (err) {
      setStatus(err.message || 'Could not save plan.', 'error');
    }
  }

  async function runRenderProgression() {
    if (!plan || plan.is_demo || isBusy) return;
    await savePlanEdits();
    setBusy(true, 'Starting reverse-peel chain…', 6);
    setStatus('Rendering geometry-locked stages…', 'busy');
    try {
      const updated = await api.renderLayerPlanStream(plan.id, {
        onEvent: (ev) => {
          if (ev.event === 'peeling') {
            setBusy(true, ev.label || 'Peeling stage…', ev.progress_pct || 10);
          } else if (ev.event === 'stage_ready') {
            const target = plan.stages_json?.[ev.stage_index];
            if (target) {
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
            lastDiffCache = { key: null, data: null };
            setBusy(true, `Stage ${ev.stage_index} aligned & saved`, ev.progress_pct || 50);
            renderFilmstrip();
            renderCanvas();
          }
        },
      });
      if (updated) {
        plan = updated;
        lineOverlaySource = null;
        fallbackLineKey = null;
      }
      panelTab = 'studio';
      activeStageIdx = 1;
      setStatus('All painting stages rendered & locked!', 'ok');
      renderAll();
    } catch (err) {
      setStatus(err.message || 'Rendering failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function runRepeelActiveStage() {
    if (!plan || plan.is_demo || isBusy) return;
    const stages = getDisplayStages();
    if (activeStageIdx < 1 || activeStageIdx >= stages.length - 1) return;
    const isStage1Underdrawing = activeStageIdx === 1 && stages[1]?.technique === 'underdrawing_wash';
    const busyLabel = isStage1Underdrawing
      ? 'Rebuilding Stage 1 lines & wash from Stage 2…'
      : `Re-peeling Stage ${activeStageIdx}…`;
    setBusy(true, busyLabel, 45);
    setStatus(busyLabel, 'busy');
    try {
      const payload = isStage1Underdrawing
        ? { quality_tier: qualityTier, cascade: false }
        : {
            reverse_peel_prompt: dom.repeelPrompt.value.trim(),
            quality_tier: qualityTier,
            cascade: Boolean(dom.repeelCascade.checked),
          };
      plan = await api.repeelLayerStage(plan.id, activeStageIdx, payload);
      lastDiffCache = { key: null, data: null };
      lineOverlaySource = null;
      fallbackLineKey = null;
      imgCache.clear();
      setStatus(`Stage ${activeStageIdx} updated.`, 'ok');
      renderAll();
    } catch (err) {
      setStatus(err.message || 'Re-peel failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function runDeletePlan() {
    if (!plan || plan.is_demo || isBusy) return;
    if (!confirm('Delete this layer plan and its rendered stages?')) return;
    try {
      await api.deleteLayerPlan(plan.id);
      plan = null;
      activeStageIdx = 0;
      lastDiffCache = { key: null, data: null };
      lineOverlaySource = null;
      fallbackLineKey = null;
      setStatus('Deleted layer plan.', 'info');
      renderAll();
    } catch (err) {
      setStatus(err.message || 'Delete failed.', 'error');
    }
  }

  function updateEmptyNote() {
    if (!dom.emptyNote) return;
    if (!ctxRef?.isSignedIn) {
      dom.emptyNote.textContent = 'Signed out: try the pre-rendered London demo ($0) right away, or sign in with Google to analyse your own paintings.';
    } else if (!simStatus.gemini_configured) {
      dom.emptyNote.textContent = 'Server note: GEMINI_API_KEY is not configured yet — use the pre-rendered London demo ($0) to test the simulator.';
    } else {
      dom.emptyNote.textContent = `Daily quota: ${simStatus.daily_limit}/day per signed-in artist. Saved permanently on this artwork.`;
    }
  }

  // --- Bind UI events once ---
  dom.btnBackLines?.addEventListener('click', () => onBackToLines?.());
  dom.btnLoadDemo?.addEventListener('click', loadDemoPlan);
  dom.btnAnalyze?.addEventListener('click', runAnalyze);
  dom.btnSavePlan?.addEventListener('click', savePlanEdits);
  dom.btnRender?.addEventListener('click', runRenderProgression);
  dom.btnReanalyze?.addEventListener('click', runAnalyze);
  dom.btnDeletePlan?.addEventListener('click', runDeletePlan);
  dom.btnRepeel?.addEventListener('click', runRepeelActiveStage);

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
      reverse_peel_prompt: 'Remove only the brushstrokes painted in this intermediate pass.',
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
    renderCanvas();
  });

  dom.diffThresh?.addEventListener('input', () => {
    diffThreshold = Number(dom.diffThresh.value);
    dom.diffThreshVal.textContent = String(diffThreshold);
    renderCanvas();
  });

  dom.btnPrev?.addEventListener('click', () => selectStage(activeStageIdx - 1));
  dom.btnNext?.addEventListener('click', () => selectStage(activeStageIdx + 1));

  // Hold-to-peek finished painting (pointer + mobile)
  if (dom.btnPeekFinal) {
    const startPeek = (e) => {
      e.preventDefault();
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
    dom.btnPeekFinal.addEventListener('pointerleave', endPeek);
  }

  // Split Wipe dragging (mouse + touch)
  let draggingWipe = false;
  function moveWipeFromClientX(clientX) {
    const rect = dom.canvas.getBoundingClientRect();
    if (rect.width <= 0) return;
    wipePct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    renderCanvas();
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
      lastDiffCache = { key: null, data: null };
      lineOverlaySource = null;
      fallbackLineKey = null;
      setStatus('');

      try {
        simStatus = await api.fetchLayerSimStatus();
      } catch {
        simStatus = { gemini_configured: false, daily_limit: 15 };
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
          }
        } catch {
          // show empty card
        }
      }
      renderAll();
    },

    setActive(active) {
      isActiveView = Boolean(active);
      if (active) renderCanvas();
    },

    reset() {
      plan = null;
      ctxRef = null;
      activeStageIdx = 0;
      peekingFinal = false;
      lastDiffCache = { key: null, data: null };
      lineOverlaySource = null;
      fallbackLineKey = null;
      setStatus('');
      renderAll();
    },
  };
}
