/**
 * Paint-by-Numbers Follow-on Controller.
 *
 * Painter-first UX following directly from an approved Line Drawing:
 *  - Borderless Colour Masses by default (zero cluttered outlines)
 *  - Hover any section on EITHER the Colour Masses canvas OR the Original Artwork
 *    to reveal its crisp double-contrast outline, centered # pill, and colour/value readout
 *  - Click any section or swatch to isolate all regions of that colour + step with ← / →
 *  - Instant client-side Swatch Merge + Hide colour + Reset (zero server round-trip)
 *  - 4 views: Side-by-Side | Colour Masses | Overlay (blend) | Print Sheet (ink darkness)
 *  - Save printable sheet directly to Artwork + Download Print Sheet PNG & Colour Key Card
 */

import * as api from './api.js';

function loadImageFromSrc(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image.'));
    img.src = src;
  });
}

function safeFileSlug(title) {
  return (
    (title || 'artwork')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'artwork'
  );
}

export function createPaintByNumbersController({ onBackToLines, onSaveSheet, onJobStateChange } = {}) {
  const dom = {
    workspace: document.getElementById('pbn-workspace'),
    modeGroup: document.getElementById('pbn-view-modes'),
    btnPeekOrig: document.getElementById('pbn-btn-peek-orig'),
    overlayWrap: document.getElementById('pbn-overlay-opacity-wrap'),
    overlaySlider: document.getElementById('pbn-overlay-opacity'),
    overlayVal: document.getElementById('pbn-overlay-opacity-val'),
    inkWrap: document.getElementById('pbn-ink-opacity-wrap'),
    inkSlider: document.getElementById('pbn-ink-opacity'),
    inkVal: document.getElementById('pbn-ink-opacity-val'),

    stepper: document.getElementById('pbn-stepper'),
    stepPrev: document.getElementById('pbn-step-prev'),
    stepNext: document.getElementById('pbn-step-next'),
    stepClear: document.getElementById('pbn-step-clear'),
    stepDot: document.getElementById('pbn-step-dot'),
    stepText: document.getElementById('pbn-step-text'),

    stageWell: document.getElementById('pbn-stage-well'),
    refPane: document.getElementById('pbn-ref-pane'),
    refImg: document.getElementById('pbn-ref-img'),
    canvasPane: document.getElementById('pbn-canvas-pane'),
    canvasFrame: document.getElementById('pbn-canvas-frame'),
    canvasCaption: document.getElementById('pbn-canvas-caption'),
    canvas: document.getElementById('pbn-canvas'),
    loadingScrim: document.getElementById('pbn-loading-scrim'),
    progressText: document.getElementById('pbn-progress-text'),
    progressSub: document.getElementById('pbn-progress-sub'),
    progressBar: document.getElementById('pbn-progress-bar'),
    swipeDots: document.getElementById('pbn-swipe-dots'),

    inspectorIdle: document.getElementById('pbn-inspector-idle'),
    inspectorActive: document.getElementById('pbn-inspector-active'),
    inspSwatch: document.getElementById('pbn-insp-swatch'),
    inspNum: document.getElementById('pbn-insp-num'),
    inspDesc: document.getElementById('pbn-insp-desc'),
    inspMeta: document.getElementById('pbn-insp-meta'),
    inspIsolate: document.getElementById('pbn-insp-isolate'),

    summaryLine: document.getElementById('pbn-summary-line'),
    presets: document.getElementById('pbn-presets'),
    tuneFold: document.getElementById('pbn-tune-fold'),
    foldMeta: document.getElementById('pbn-fold-meta'),
    colorsSlider: document.getElementById('pbn-colors'),
    colorsVal: document.getElementById('pbn-colors-val'),
    simplicitySlider: document.getElementById('pbn-simplicity'),
    simplicityVal: document.getElementById('pbn-simplicity-val'),
    toggleNumbers: document.getElementById('pbn-show-numbers'),
    toggleOutlines: document.getElementById('pbn-show-outlines'),
    toggleDrawing: document.getElementById('pbn-show-drawing'),

    btnBackLines: document.getElementById('pbn-btn-back-lines'),
    status: document.getElementById('pbn-status'),

    paletteHeading: document.getElementById('pbn-palette-heading'),
    btnMerge: document.getElementById('pbn-btn-merge'),
    btnResetMerges: document.getElementById('pbn-btn-reset-merges'),
    mergeBanner: document.getElementById('pbn-merge-banner'),
    paletteList: document.getElementById('pbn-palette-list'),

    btnSave: document.getElementById('pbn-btn-save'),
    btnDownloadSheet: document.getElementById('pbn-download-sheet'),
    btnDownloadKey: document.getElementById('pbn-download-key'),
  };

  // Workspace state
  let context = null; // { title, imageSrc, lineDrawingUrl, subjectPrompt }
  let isActiveView = false;
  let viewMode = 'side-by-side'; // 'side-by-side' | 'painted' | 'original' | 'overlay' | 'sheet'
  let lastNonOriginalMode = 'painted';
  let peekingOriginal = false;
  let numColors = 10;
  let simplicity = 55;
  let overlayOpacity = 65;
  let inkDarkness = 50; // 20..90 (% darkness on white oil paper)
  let showNumbers = false;
  let showOutlines = false;
  let showDrawing = false;

  const isMobileViewport = () => window.matchMedia('(max-width: 768px)').matches;
  const isStackedViewport = () => window.matchMedia('(max-width: 900px)').matches;
  const MOBILE_PBN_MODES = ['painted', 'original', 'overlay', 'sheet'];

  // Raw server payload & decoded pixel maps
  let pbnData = null;
  let regionIds = null; // Uint32Array(w * h)
  let rawColorIds = null; // Uint8Array(w * h) — original server palette indices (1..K)
  let regionById = new Map();
  let origArtImg = null;
  let lineDrawingImg = null;

  // Client-side interactive palette overrides (instant merge & hide without re-running backend!)
  let mergeTargets = new Map(); // rawColorIdx -> targetRawColorIdx
  let hiddenRawColors = new Set(); // rawColorIdx values hidden from canvas/print
  let mergeMode = false;
  let mergeFirstDisplayIdx = 0;

  // Derived active palette + pixel color map (1..M)
  let activePalette = []; // [{ index: 1..M, rawIdx, hex, rgb, oklch, value_step, value_label, chroma_label, area_pct, region_count, hidden }]
  let rawToDisplayIdx = new Uint8Array(64);
  let effectiveColorIds = null; // Uint8Array(w * h) storing 0 (bg/hidden) or 1..M
  let paletteByDisplayIdx = new Map();

  // Cached base canvas so mousemove hover redraws in <0.5ms
  const baseCanvas = document.createElement('canvas');
  let baseDirty = true;

  // Hover & step-isolation state
  let hoveredRegionId = 0;
  let hoveredSwatchIdx = 0; // display index 1..M when hovering palette list
  let lockedColorIdx = 0; // display index 1..M when isolated
  let isGenerating = false;
  let pendingRegen = false;
  let activeJobId = null;
  let activeRunSeq = 0;

  function toServerSourcePath(url) {
    const clean = String(url || '').trim();
    if (clean.startsWith('/api/media/') || clean.startsWith('./assets/') || clean.startsWith('/assets/')) {
      return clean;
    }
    if (clean.startsWith('assets/')) return `/${clean}`;
    return null;
  }

  function setProgress(pct = 8, label = 'Extracting main colour masses…', sub = 'Runs in the background — safe to switch tabs') {
    if (dom.progressText && label) dom.progressText.textContent = label;
    if (dom.progressSub && sub) dom.progressSub.textContent = sub;
    if (dom.progressBar) dom.progressBar.style.width = `${Math.max(4, Math.min(100, pct))}%`;
  }

  function setStatus(text, kind = '') {
    dom.status.textContent = text;
    dom.status.className = `ld-status ${kind}`.trim();
    dom.status.classList.toggle('hidden', !text);
  }

  function resetSaveButton() {
    if (!pbnData) return;
    dom.btnSave.disabled = false;
    dom.btnSave.textContent = 'Save to artwork';
  }

  function syncPresetPills() {
    dom.presets?.querySelectorAll('.pill').forEach((btn) => {
      const c = Number(btn.dataset.colors);
      const s = Number(btn.dataset.simplicity);
      btn.classList.toggle('active', c === numColors && s === simplicity);
    });
    if (dom.foldMeta) {
      dom.foldMeta.textContent = `${numColors} colours · Simplicity ${simplicity}`;
    }
  }

  function syncTuneFold(collapseOnMobile = false) {
    if (!dom.tuneFold) return;
    if (!isStackedViewport()) {
      dom.tuneFold.open = true;
    } else if (collapseOnMobile) {
      dom.tuneFold.open = false;
    }
  }

  function getEffectiveViewMode() {
    if (peekingOriginal) return 'original';
    if (isMobileViewport() && viewMode === 'side-by-side') return 'painted';
    if (!isMobileViewport() && viewMode === 'original') return 'side-by-side';
    return viewMode;
  }

  function resolveRawRoot(rawIdx) {
    let cur = rawIdx;
    const seen = new Set();
    while (mergeTargets.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = mergeTargets.get(cur);
    }
    return cur;
  }

  function rebuildDerivedPalette() {
    if (!pbnData || !rawColorIds) return;
    const { width: w, height: h } = pbnData;

    // Group raw palette entries by their merge root
    const groups = new Map();
    for (const sw of pbnData.palette) {
      const root = resolveRawRoot(sw.index);
      if (!groups.has(root)) {
        const rootSw = pbnData.palette.find((s) => s.index === root) || sw;
        groups.set(root, {
          rawIdx: root,
          hex: rootSw.hex,
          rgb: rootSw.rgb,
          oklch: rootSw.oklch,
          value_step: rootSw.value_step,
          value_label: rootSw.value_label,
          chroma_label: rootSw.chroma_label,
          area_pct: 0,
          region_count: 0,
          mergedCount: 0,
          hidden: hiddenRawColors.has(root),
        });
      }
      const g = groups.get(root);
      g.area_pct += sw.area_pct;
      g.region_count += sw.region_count;
      g.mergedCount += 1;
    }

    // Sort Light -> Dark cleanly
    const list = [...groups.values()].sort((a, b) => b.oklch.L - a.oklch.L);
    rawToDisplayIdx = new Uint8Array(pbnData.palette.length + 2);
    paletteByDisplayIdx = new Map();

    activePalette = list.map((g, i) => {
      const dispIdx = i + 1;
      const entry = {
        ...g,
        index: dispIdx,
        area_pct: Math.round(g.area_pct * 10) / 10,
      };
      paletteByDisplayIdx.set(dispIdx, entry);
      return entry;
    });

    const rootToDisp = new Map(activePalette.map((e) => [e.rawIdx, e.index]));
    for (const sw of pbnData.palette) {
      const root = resolveRawRoot(sw.index);
      rawToDisplayIdx[sw.index] = hiddenRawColors.has(root) ? 0 : rootToDisp.get(root) || 0;
    }

    if (!effectiveColorIds || effectiveColorIds.length !== w * h) {
      effectiveColorIds = new Uint8Array(w * h);
    }
    for (let i = 0; i < w * h; i++) {
      const rc = rawColorIds[i];
      effectiveColorIds[i] = rc ? rawToDisplayIdx[rc] : 0;
    }

    // Keep lockedColorIdx valid
    if (lockedColorIdx > activePalette.length) lockedColorIdx = 0;
    if (lockedColorIdx && paletteByDisplayIdx.get(lockedColorIdx)?.hidden) lockedColorIdx = 0;

    const hasEdits = mergeTargets.size > 0 || hiddenRawColors.size > 0;
    dom.btnResetMerges.classList.toggle('hidden', !hasEdits);
    dom.paletteHeading.textContent = `Palette (${activePalette.length}) · Light → Dark`;
    dom.summaryLine.textContent = `${activePalette.length} colours · ${pbnData.region_count} main forms`;
    baseDirty = true;
  }

  function syncModeUI() {
    const eff = getEffectiveViewMode();
    dom.modeGroup.querySelectorAll('.seg').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === eff);
    });
    const isSide = eff === 'side-by-side';
    const isOrig = eff === 'original';
    const isOverlay = eff === 'overlay';
    const isSheet = eff === 'sheet';

    dom.stageWell.classList.toggle('mode-side-by-side', isSide);
    dom.refPane.classList.toggle('hidden', !isSide && !isOrig);
    dom.canvasPane.classList.toggle('hidden', isOrig);
    dom.overlayWrap.classList.toggle('hidden', !isOverlay);
    dom.inkWrap.classList.toggle('hidden', !isSheet);
    dom.canvasFrame.classList.toggle('is-sheet', isSheet);
    dom.btnPeekOrig?.classList.toggle('active', isOrig || peekingOriginal);
    dom.swipeDots?.querySelectorAll('.swipe-dot').forEach((dot) => {
      dot.classList.toggle('active', dot.dataset.mode === eff);
    });

    syncStepperUI();
  }

  function syncStepperUI() {
    if (!lockedColorIdx || !activePalette.length) {
      dom.stepper.classList.add('hidden');
      return;
    }
    const sw = paletteByDisplayIdx.get(lockedColorIdx);
    if (!sw) {
      dom.stepper.classList.add('hidden');
      return;
    }
    dom.stepDot.style.background = sw.hex;
    dom.stepText.textContent = `#${sw.index} of ${activePalette.length}`;
    dom.stepper.classList.remove('hidden');
  }

  async function decodeLabelMap(b64, w, h) {
    const img = await loadImageFromSrc(`data:image/png;base64,${b64}`);
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.drawImage(img, 0, 0, w, h);
    const data = octx.getImageData(0, 0, w, h).data;
    const rids = new Uint32Array(w * h);
    const cids = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const p = i * 4;
      rids[i] = data[p] | (data[p + 1] << 8);
      cids[i] = data[p + 2];
    }
    return { rids, cids };
  }

  function drawAllRegionNumbers(ctx, { isSheet = false, inkAlpha = 0.55 } = {}) {
    if (!pbnData) return;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const activeColor = lockedColorIdx || hoveredSwatchIdx;

    for (const reg of pbnData.regions) {
      if (reg.label_radius < 7) continue;
      const dispIdx = rawToDisplayIdx[reg.color_index];
      if (!dispIdx) continue;
      if (activeColor && dispIdx !== activeColor) continue;

      const fsize = Math.max(9, Math.min(18, Math.round(reg.label_radius * 0.68)));
      ctx.font = `600 ${fsize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

      if (isSheet) {
        const gray = Math.round(255 * (1 - inkAlpha));
        ctx.fillStyle = `rgb(${gray}, ${gray}, ${gray})`;
      } else {
        const sw = paletteByDisplayIdx.get(dispIdx);
        const isLightBg = sw && sw.oklch.L > 0.56;
        ctx.fillStyle = isLightBg ? 'rgba(18, 20, 24, 0.82)' : 'rgba(248, 249, 252, 0.9)';
      }
      ctx.fillText(String(dispIdx), reg.label_x, reg.label_y);
    }
    ctx.restore();
  }

  function rebuildBaseCanvas() {
    if (!pbnData || !effectiveColorIds) return;
    const { width: w, height: h } = pbnData;
    if (baseCanvas.width !== w || baseCanvas.height !== h) {
      baseCanvas.width = w;
      baseCanvas.height = h;
    }
    const ctx = baseCanvas.getContext('2d', { willReadFrequently: true });
    const effMode = getEffectiveViewMode();
    const isSheet = effMode === 'sheet';
    const isOverlay = effMode === 'overlay';
    const activeColor = lockedColorIdx || hoveredSwatchIdx;
    const inkAlpha = inkDarkness / 100;

    // Build flat raster into ImageData directly from effectiveColorIds (handles merges & hides instantly!)
    const imgData = ctx.createImageData(w, h);
    const out = imgData.data;

    // LUT for fast pixel rendering
    const lutR = new Uint8Array(activePalette.length + 1);
    const lutG = new Uint8Array(activePalette.length + 1);
    const lutB = new Uint8Array(activePalette.length + 1);
    lutR[0] = 255;
    lutG[0] = 255;
    lutB[0] = 255;
    for (const sw of activePalette) {
      lutR[sw.index] = sw.rgb[0];
      lutG[sw.index] = sw.rgb[1];
      lutB[sw.index] = sw.rgb[2];
    }

    const drawZoneLines = showOutlines || (isSheet && !showDrawing);
    const borderGray = Math.round(255 * (1 - inkAlpha * 0.48)); // whisper-light outlines on print sheet

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const idx = row + x;
        const c = effectiveColorIds[idx];
        const p = idx * 4;

        let r, g, b;
        if (isSheet) {
          if (activeColor && c === activeColor) {
            // Soft tint on Print Sheet when spotlighting one colour
            r = Math.round(lutR[c] * 0.35 + 255 * 0.65);
            g = Math.round(lutG[c] * 0.35 + 255 * 0.65);
            b = Math.round(lutB[c] * 0.35 + 255 * 0.65);
          } else {
            r = 255;
            g = 255;
            b = 255;
          }
        } else if (c === 0) {
          r = 248;
          g = 248;
          b = 248;
        } else if (activeColor && c !== activeColor) {
          // Gently dim non-matching colours when isolating one mix
          r = Math.round(lutR[c] * 0.3 + 22 * 0.7);
          g = Math.round(lutG[c] * 0.3 + 23 * 0.7);
          b = Math.round(lutB[c] * 0.3 + 27 * 0.7);
        } else {
          r = lutR[c];
          g = lutG[c];
          b = lutB[c];
        }

        // Optional zone outlines (OFF by default in Colour Masses / Side-by-Side / Overlay!)
        if (drawZoneLines && c > 0) {
          const isEdge =
            (x + 1 < w && effectiveColorIds[idx + 1] !== c) ||
            (y + 1 < h && effectiveColorIds[idx + w] !== c);
          if (isEdge) {
            if (isSheet) {
              r = borderGray;
              g = borderGray;
              b = borderGray;
            } else {
              r = Math.round(r * 0.72 + 18 * 0.28);
              g = Math.round(g * 0.72 + 19 * 0.28);
              b = Math.round(b * 0.72 + 22 * 0.28);
            }
          }
        }

        // Crisp highlight ring around isolated colour shapes
        if (activeColor && c === activeColor) {
          const isActiveEdge =
            x === 0 ||
            y === 0 ||
            x === w - 1 ||
            y === h - 1 ||
            effectiveColorIds[idx - 1] !== activeColor ||
            effectiveColorIds[idx + 1] !== activeColor ||
            effectiveColorIds[idx - w] !== activeColor ||
            effectiveColorIds[idx + w] !== activeColor;
          if (isActiveEdge) {
            if (isSheet) {
              r = 180;
              g = 118;
              b = 86;
            } else {
              r = 255;
              g = 252;
              b = 246;
            }
          }
        }

        out[p] = r;
        out[p + 1] = g;
        out[p + 2] = b;
        out[p + 3] = 255;
      }
    }

    if (isOverlay && origArtImg) {
      // Draw original artwork underneath, then blend Colour Masses over it
      const tmp = document.createElement('canvas');
      tmp.width = w;
      tmp.height = h;
      tmp.getContext('2d').putImageData(imgData, 0, 0);
      ctx.drawImage(origArtImg, 0, 0, w, h);
      ctx.save();
      ctx.globalAlpha = overlayOpacity / 100;
      ctx.drawImage(tmp, 0, 0, w, h);
      ctx.restore();
    } else {
      ctx.putImageData(imgData, 0, 0);
    }

    // Optional Step 1 line drawing overlay
    if (showDrawing && lineDrawingImg) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = isSheet ? Math.min(0.85, inkAlpha + 0.15) : 0.42;
      ctx.drawImage(lineDrawingImg, 0, 0, w, h);
      ctx.restore();
    }

    // Numbers: always visible on Print Sheet, optional on Colour Masses / Side-by-Side / Overlay
    if (showNumbers || isSheet) {
      drawAllRegionNumbers(ctx, { isSheet, inkAlpha });
    }

    baseDirty = false;
  }

  function drawHoveredSectionOverlay(ctx, w, h) {
    if (!hoveredRegionId || !regionIds) return;
    const reg = regionById.get(hoveredRegionId);
    if (!reg) return;
    const dispIdx = rawToDisplayIdx[reg.color_index];
    if (!dispIdx) return;

    const [bx1, by1, bx2, by2] = reg.bbox;
    const x0 = Math.max(0, bx1 - 2);
    const y0 = Math.max(0, by1 - 2);
    const x1 = Math.min(w - 1, bx2 + 2);
    const y1 = Math.min(h - 1, by2 + 2);
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    if (bw <= 0 || bh <= 0) return;

    const isSheet = getEffectiveViewMode() === 'sheet';
    const imgData = ctx.getImageData(x0, y0, bw, bh);
    const data = imgData.data;
    const rid = hoveredRegionId;

    // Fast double-contrast 2px outline strictly inside the hovered region's tight bbox!
    for (let ly = 0; ly < bh; ly++) {
      const gy = y0 + ly;
      const gRow = gy * w;
      const lRow = ly * bw;
      for (let lx = 0; lx < bw; lx++) {
        const gx = x0 + lx;
        const gIdx = gRow + gx;
        const p = (lRow + lx) * 4;
        if (regionIds[gIdx] === rid) {
          // Inner edge pixel -> bright crisp highlight (or warm accent on white sheet)
          const innerEdge =
            gx === 0 ||
            gy === 0 ||
            gx === w - 1 ||
            gy === h - 1 ||
            regionIds[gIdx - 1] !== rid ||
            regionIds[gIdx + 1] !== rid ||
            regionIds[gIdx - w] !== rid ||
            regionIds[gIdx + w] !== rid;
          if (innerEdge) {
            data[p] = isSheet ? 196 : 255;
            data[p + 1] = isSheet ? 124 : 250;
            data[p + 2] = isSheet ? 86 : 240;
            data[p + 3] = 255;
          }
        } else {
          // Outer halo pixel (1px outside region) -> dark contrast ring so outline pops on bright pink/white
          const outerEdge =
            (gx > 0 && regionIds[gIdx - 1] === rid) ||
            (gx < w - 1 && regionIds[gIdx + 1] === rid) ||
            (gy > 0 && regionIds[gIdx - w] === rid) ||
            (gy < h - 1 && regionIds[gIdx + w] === rid);
          if (outerEdge) {
            data[p] = isSheet ? 235 : 22;
            data[p + 1] = isSheet ? 202 : 24;
            data[p + 2] = isSheet ? 184 : 28;
            data[p + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(imgData, x0, y0);

    // Pop a crisp floating circular # pill right at the hovered section's Pole of Inaccessibility!
    if (!showNumbers && !isSheet) {
      const sw = paletteByDisplayIdx.get(dispIdx);
      const pillR = Math.max(11, Math.min(15, Math.round(reg.label_radius * 0.48) + 7));
      ctx.save();
      ctx.beginPath();
      ctx.arc(reg.label_x, reg.label_y, pillR, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(20, 21, 25, 0.88)';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = sw ? sw.hex : '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(dispIdx), reg.label_x, reg.label_y + 0.5);
      ctx.restore();
    }
  }

  function renderCanvas() {
    if (!pbnData || !effectiveColorIds) return;
    const { width: w, height: h } = pbnData;
    if (dom.canvas.width !== w || dom.canvas.height !== h) {
      dom.canvas.width = w;
      dom.canvas.height = h;
    }
    if (baseDirty) rebuildBaseCanvas();

    const ctx = dom.canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(baseCanvas, 0, 0);
    drawHoveredSectionOverlay(ctx, w, h);

    const effMode = getEffectiveViewMode();
    if (effMode === 'sheet') {
      dom.canvasCaption.textContent = `Print Sheet · Pure grayscale (${inkDarkness}% ink) · ${pbnData.labeled_count} labels`;
    } else if (effMode === 'overlay') {
      dom.canvasCaption.textContent = `Overlay · ${overlayOpacity}% blend over artwork`;
    } else {
      dom.canvasCaption.textContent = isMobileViewport()
        ? `Colour Masses · ${activePalette.length} mixes · tap any section`
        : `Colour Masses · ${activePalette.length} mixes · hover any section`;
    }
  }

  function renderInspectorBar() {
    const reg = hoveredRegionId ? regionById.get(hoveredRegionId) : null;
    const regDispIdx = reg ? rawToDisplayIdx[reg.color_index] : 0;
    const cIdx = regDispIdx || lockedColorIdx || hoveredSwatchIdx;
    const sw = cIdx ? paletteByDisplayIdx.get(cIdx) : null;

    if (!sw) {
      dom.inspectorIdle.classList.remove('hidden');
      dom.inspectorActive.classList.add('hidden');
      return;
    }

    dom.inspectorIdle.classList.add('hidden');
    dom.inspectorActive.classList.remove('hidden');
    dom.inspSwatch.style.background = sw.hex;
    dom.inspNum.textContent = `#${sw.index}`;
    dom.inspDesc.textContent = `Val ${sw.value_step.toFixed(1)}/9 (${sw.value_label}) · ${sw.chroma_label}`;
    const extra = reg
      ? `This shape ${reg.area_pct}% · Total ${sw.area_pct}% (${sw.hex})`
      : `${sw.region_count} shapes · ${sw.area_pct}% of canvas (${sw.hex})`;
    dom.inspMeta.textContent = lockedColorIdx === sw.index ? `Isolated · ${extra}` : extra;
    if (dom.inspIsolate) {
      const isIso = lockedColorIdx === sw.index;
      dom.inspIsolate.textContent = isIso ? 'Show all' : 'Isolate';
      dom.inspIsolate.classList.toggle('active', isIso);
    }
  }

  function syncPaletteHighlight() {
    const reg = hoveredRegionId ? regionById.get(hoveredRegionId) : null;
    const regDisp = reg ? rawToDisplayIdx[reg.color_index] : 0;
    const active = lockedColorIdx || hoveredSwatchIdx || regDisp;

    dom.paletteList.querySelectorAll('.pbn-swatch-row').forEach((row) => {
      const idx = Number(row.dataset.dispIdx);
      row.classList.toggle('active', active === idx);
      row.classList.toggle('locked', lockedColorIdx === idx);
      row.classList.toggle('merge-pick', mergeMode && mergeFirstDisplayIdx === idx);
    });
  }

  function renderPaletteList() {
    dom.paletteList.innerHTML = '';
    for (const sw of activePalette) {
      const row = document.createElement('div');
      row.className = `pbn-swatch-row${sw.hidden ? ' is-hidden' : ''}`;
      row.dataset.dispIdx = String(sw.index);
      const fg = sw.oklch.L > 0.56 ? '#18191c' : '#f4f5f7';

      row.innerHTML = `
        <button type="button" class="pbn-swatch-main" title="${
          mergeMode ? 'Click to merge this mix' : 'Click to isolate this colour on the canvas'
        }">
          <span class="pbn-swatch-chip" style="background:${sw.hex};color:${fg}">${sw.index}</span>
          <span class="pbn-swatch-info">
            <strong>Val ${sw.value_step.toFixed(1)} · ${sw.value_label}</strong>
            <span class="tiny muted">${sw.chroma_label} · ${sw.area_pct}%</span>
          </span>
        </button>
        <button type="button" class="pbn-swatch-eye" title="${
          sw.hidden ? 'Show this colour' : 'Hide this colour'
        }" aria-label="${sw.hidden ? 'Show colour' : 'Hide colour'}">${sw.hidden ? '○' : '◉'}</button>
      `;

      const mainBtn = row.querySelector('.pbn-swatch-main');
      mainBtn.addEventListener('mouseenter', () => {
        if (performance.now() - recentTouchAt < 700) return;
        if (!lockedColorIdx && !mergeMode && !sw.hidden) {
          hoveredSwatchIdx = sw.index;
          baseDirty = true;
          renderCanvas();
          renderInspectorBar();
          syncPaletteHighlight();
        }
      });
      mainBtn.addEventListener('mouseleave', () => {
        if (performance.now() - recentTouchAt < 700) return;
        if (!lockedColorIdx && !mergeMode) {
          hoveredSwatchIdx = 0;
          baseDirty = true;
          renderCanvas();
          renderInspectorBar();
          syncPaletteHighlight();
        }
      });
      mainBtn.addEventListener('click', () => {
        if (mergeMode) {
          handleMergeClick(sw);
          return;
        }
        if (sw.hidden) return;
        if (getEffectiveViewMode() === 'original') {
          peekingOriginal = false;
          viewMode = lastNonOriginalMode === 'side-by-side' ? 'painted' : lastNonOriginalMode;
          syncModeUI();
        }
        lockedColorIdx = lockedColorIdx === sw.index ? 0 : sw.index;
        hoveredRegionId = 0;
        hoveredSwatchIdx = 0;
        baseDirty = true;
        syncStepperUI();
        renderCanvas();
        renderInspectorBar();
        syncPaletteHighlight();
        if (lockedColorIdx) scrollSwatchIntoView(lockedColorIdx);
      });

      row.querySelector('.pbn-swatch-eye').addEventListener('click', (e) => {
        e.stopPropagation();
        if (hiddenRawColors.has(sw.rawIdx)) hiddenRawColors.delete(sw.rawIdx);
        else hiddenRawColors.add(sw.rawIdx);
        rebuildDerivedPalette();
        resetSaveButton();
        syncStepperUI();
        renderPaletteList();
        renderCanvas();
        renderInspectorBar();
      });

      dom.paletteList.appendChild(row);
    }
    syncPaletteHighlight();
  }

  function setMergeMode(enabled) {
    mergeMode = Boolean(enabled);
    mergeFirstDisplayIdx = 0;
    dom.btnMerge.classList.toggle('active', mergeMode);
    dom.mergeBanner.classList.toggle('hidden', !mergeMode);
    dom.mergeBanner.textContent = 'Click the first colour swatch to keep, then the second to merge into it.';
    if (mergeMode) {
      lockedColorIdx = 0;
      hoveredSwatchIdx = 0;
      baseDirty = true;
      syncStepperUI();
      renderCanvas();
    }
    renderPaletteList();
  }

  function handleMergeClick(sw) {
    if (!mergeFirstDisplayIdx) {
      mergeFirstDisplayIdx = sw.index;
      dom.mergeBanner.textContent = `Keep #${sw.index} (${sw.value_label}) — now click the colour to merge into it.`;
      syncPaletteHighlight();
      return;
    }
    if (mergeFirstDisplayIdx === sw.index) {
      mergeFirstDisplayIdx = 0;
      dom.mergeBanner.textContent = 'Click the first colour swatch to keep, then the second to merge into it.';
      syncPaletteHighlight();
      return;
    }
    const targetSw = paletteByDisplayIdx.get(mergeFirstDisplayIdx);
    if (targetSw && targetSw.rawIdx !== sw.rawIdx) {
      mergeTargets.set(sw.rawIdx, targetSw.rawIdx);
      mergeFirstDisplayIdx = 0;
      rebuildDerivedPalette();
      resetSaveButton();
      dom.mergeBanner.textContent = `Merged! Pick another pair or click Merge again when done.`;
      renderPaletteList();
      renderCanvas();
      renderInspectorBar();
    }
  }

  function stepIsolatedColor(delta) {
    const visible = activePalette.filter((s) => !s.hidden);
    if (!visible.length) return;
    if (!lockedColorIdx) {
      lockedColorIdx = delta > 0 ? visible[0].index : visible[visible.length - 1].index;
    } else {
      const pos = visible.findIndex((s) => s.index === lockedColorIdx);
      const nextPos = (pos + delta + visible.length) % visible.length;
      lockedColorIdx = visible[nextPos].index;
    }
    hoveredRegionId = 0;
    hoveredSwatchIdx = 0;
    baseDirty = true;
    syncStepperUI();
    renderCanvas();
    renderInspectorBar();
    syncPaletteHighlight();
    scrollSwatchIntoView(lockedColorIdx);
  }

  async function runGenerate() {
    if (!context) return;
    if (isGenerating) {
      pendingRegen = true;
      if (activeJobId) {
        api.cancelBackgroundJob(activeJobId).catch(() => {});
      }
      return;
    }
    const mySeq = ++activeRunSeq;
    const targetContext = { ...context };
    isGenerating = true;
    pendingRegen = false;
    activeJobId = null;
    dom.loadingScrim.classList.remove('hidden');
    setProgress(8, 'Starting colour mass extraction…', 'Runs in the background — safe to switch tabs');
    setStatus('');

    try {
      const sourcePath = toServerSourcePath(targetContext.imageSrc);
      let artBlob = null;
      if (!sourcePath) {
        const artRes = await fetch(targetContext.imageSrc, { credentials: 'same-origin' });
        if (!artRes.ok) throw new Error(`Could not fetch artwork (${artRes.status})`);
        artBlob = await artRes.blob();
      }

      const lineDrawingPath = targetContext.lineDrawingUrl ? toServerSourcePath(targetContext.lineDrawingUrl) : null;
      let ldBlob = null;
      if (targetContext.lineDrawingUrl && !lineDrawingPath) {
        const ldRes = await fetch(targetContext.lineDrawingUrl, { credentials: 'same-origin' });
        if (ldRes.ok) ldBlob = await ldRes.blob();
      }

      const started = await api.startPaintByNumbersJob({
        artworkBlob: artBlob,
        sourcePath,
        lineDrawingBlob: ldBlob,
        lineDrawingPath,
        artworkId: targetContext.artworkId ?? null,
        title: targetContext.title || 'Paint-by-Numbers',
        numColors,
        simplicity,
        subjectPrompt: targetContext.subjectPrompt || '',
      });
      activeJobId = started.job_id;
      onJobStateChange?.({ active: true, job: started });

      const watched = await api.watchBackgroundJob(started.job_id, {
        resultType: 'json',
        onProgress: (snap) => {
          if (mySeq !== activeRunSeq) return;
          setProgress(snap?.progress_pct ?? 20, snap?.label || 'Extracting main colour masses…');
        },
      });
      onJobStateChange?.({ active: false, job: watched.job, event: 'complete' });

      if (mySeq !== activeRunSeq || !context) return;
      const data = watched.data;

      pbnData = data;
      regionById = new Map(data.regions.map((r) => [r.id, r]));
      mergeTargets.clear();
      hiddenRawColors.clear();
      if (mergeMode) setMergeMode(false);
      hoveredRegionId = 0;
      hoveredSwatchIdx = 0;
      lockedColorIdx = 0;

      const [{ rids, cids }, artImg] = await Promise.all([
        decodeLabelMap(data.label_map_png_b64, data.width, data.height),
        loadImageFromSrc(targetContext.imageSrc),
      ]);
      if (mySeq !== activeRunSeq) return;
      regionIds = rids;
      rawColorIds = cids;
      origArtImg = artImg;
      dom.stageWell.style.setProperty('--pbn-ar', String(data.width / data.height));

      if (targetContext.lineDrawingUrl) {
        try {
          lineDrawingImg = await loadImageFromSrc(targetContext.lineDrawingUrl);
        } catch {
          lineDrawingImg = null;
        }
      }

      rebuildDerivedPalette();
      syncModeUI();
      renderPaletteList();
      renderCanvas();
      renderInspectorBar();
      dom.btnSave.disabled = false;
      dom.btnSave.textContent = 'Save to artwork';
    } catch (err) {
      if (err?.code === 'cancelled' && pendingRegen) {
        // Superseded by newer slider change
      } else if (err?.code !== 'detached') {
        onJobStateChange?.({ active: false, event: 'error' });
        if (mySeq === activeRunSeq) {
          setStatus(err.message || 'Paint-by-numbers generation failed.', 'error');
        }
      }
    } finally {
      if (mySeq === activeRunSeq) {
        isGenerating = false;
        activeJobId = null;
        dom.loadingScrim.classList.add('hidden');
        if (pendingRegen) {
          pendingRegen = false;
          runGenerate();
        }
      }
    }
  }

  function renderPrintableSheetCanvas() {
    const { width: w, height: h } = pbnData;
    const prevMode = viewMode;
    const prevLocked = lockedColorIdx;
    const prevHovered = hoveredSwatchIdx;

    // Render clean pure-grayscale oil-paper Print Sheet without UI spotlight tint
    viewMode = 'sheet';
    lockedColorIdx = 0;
    hoveredSwatchIdx = 0;
    rebuildBaseCanvas();

    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    out.getContext('2d').drawImage(baseCanvas, 0, 0);

    viewMode = prevMode;
    lockedColorIdx = prevLocked;
    hoveredSwatchIdx = prevHovered;
    baseDirty = true;
    renderCanvas();
    return out;
  }

  function downloadPrintableSheet() {
    if (!pbnData) return;
    const c = renderPrintableSheetCanvas();
    const a = document.createElement('a');
    a.href = c.toDataURL('image/png');
    a.download = `${safeFileSlug(context?.title)}-paint-by-numbers.png`;
    a.click();
  }

  async function savePrintableSheet() {
    if (!pbnData || !onSaveSheet) return;
    dom.btnSave.disabled = true;
    dom.btnSave.textContent = 'Saving…';
    try {
      const c = renderPrintableSheetCanvas();
      const blob = await new Promise((resolve, reject) =>
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode PNG'))), 'image/png')
      );
      await onSaveSheet(blob, {
        kind: 'paint_by_numbers',
        num_colors: activePalette.length,
        simplicity,
        ink_darkness: inkDarkness,
        subject_prompt: context?.subjectPrompt || '',
      });
      dom.btnSave.textContent = 'Saved ✓';
      setStatus('Saved print sheet to artwork.', 'ok');
    } catch (err) {
      setStatus(`Save failed: ${err.message}`, 'error');
      dom.btnSave.disabled = false;
      dom.btnSave.textContent = 'Save to artwork';
    }
  }

  function downloadColourKey() {
    if (!pbnData || !activePalette.length) return;
    const visiblePal = activePalette.filter((s) => !s.hidden);
    const pad = 32;
    const rowH = 54;
    const listColW = 350;
    const mapMaxW = 360;
    const mapScale = Math.min(1, mapMaxW / pbnData.width, 520 / pbnData.height);
    const mapW = Math.round(pbnData.width * mapScale);
    const mapH = Math.round(pbnData.height * mapScale);

    const listH = visiblePal.length * rowH;
    const bodyH = Math.max(listH, mapH + 28);
    const w = pad * 3 + listColW + mapW;
    const h = 86 + bodyH + pad;

    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#1d1f24';
    ctx.font = '600 20px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(`${context?.title || 'Artwork'} — Colour Key (${visiblePal.length} mixes)`, pad, 42);
    ctx.fillStyle = '#626670';
    ctx.font = '13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('Sorted Light → Dark · Values on 1–9 scale', pad, 64);

    // Left column: numbered swatches
    visiblePal.forEach((sw, i) => {
      const y = 86 + i * rowH;
      ctx.fillStyle = sw.hex;
      ctx.fillRect(pad, y + 4, 44, 44);
      ctx.strokeStyle = '#c8cbd2';
      ctx.strokeRect(pad + 0.5, y + 4.5, 43, 43);

      ctx.fillStyle = sw.oklch.L > 0.56 ? '#18191c' : '#ffffff';
      ctx.font = '700 17px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(sw.index), pad + 22, y + 26);

      ctx.textAlign = 'left';
      ctx.fillStyle = '#1d1f24';
      ctx.font = '600 13.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(`#${sw.index} · Val ${sw.value_step.toFixed(1)}/9 (${sw.value_label})`, pad + 56, y + 19);
      ctx.fillStyle = '#5c606b';
      ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(`${sw.chroma_label} · ${sw.hex} · ${sw.area_pct}%`, pad + 56, y + 37);
    });

    // Right column: clean mini colour-masses map with numbers
    const mx = pad * 2 + listColW;
    const my = 86;
    const prevMode = viewMode;
    const prevNums = showNumbers;
    const prevLocked = lockedColorIdx;
    const prevHovered = hoveredSwatchIdx;
    viewMode = 'painted';
    showNumbers = true;
    lockedColorIdx = 0;
    hoveredSwatchIdx = 0;
    rebuildBaseCanvas();
    ctx.drawImage(baseCanvas, mx, my, mapW, mapH);
    ctx.strokeStyle = '#d0d3da';
    ctx.strokeRect(mx + 0.5, my + 0.5, mapW - 1, mapH - 1);
    ctx.fillStyle = '#626670';
    ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('Colour masses key', mx, my + mapH + 18);

    viewMode = prevMode;
    showNumbers = prevNums;
    lockedColorIdx = prevLocked;
    hoveredSwatchIdx = prevHovered;
    baseDirty = true;
    renderCanvas();

    const a = document.createElement('a');
    a.href = c.toDataURL('image/png');
    a.download = `${safeFileSlug(context?.title)}-colour-key.png`;
    a.click();
  }

  // Hit-test helper shared by BOTH #pbn-canvas AND #pbn-ref-img (mouse hover + touch tap!)
  function hitTestElement(el, clientX, clientY) {
    if (!pbnData || !regionIds) return 0;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return 0;
    const x = Math.floor(((clientX - rect.left) / rect.width) * pbnData.width);
    const y = Math.floor(((clientY - rect.top) / rect.height) * pbnData.height);
    if (x < 0 || y < 0 || x >= pbnData.width || y >= pbnData.height) return 0;
    return regionIds[y * pbnData.width + x];
  }

  function scrollSwatchIntoView(dispIdx) {
    if (!dispIdx || !isStackedViewport()) return;
    const row = dom.paletteList.querySelector(`.pbn-swatch-row[data-disp-idx="${dispIdx}"]`);
    row?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }

  let recentTouchAt = 0;

  function handlePointerMoveOnElement(el, evt) {
    if (performance.now() - recentTouchAt < 700) return;
    const rid = hitTestElement(el, evt.clientX, evt.clientY);
    if (rid !== hoveredRegionId) {
      hoveredRegionId = rid;
      renderCanvas();
      renderInspectorBar();
      syncPaletteHighlight();
    }
  }

  function handlePointerLeaveElement() {
    if (performance.now() - recentTouchAt < 700) return;
    if (hoveredRegionId !== 0) {
      hoveredRegionId = 0;
      renderCanvas();
      renderInspectorBar();
      syncPaletteHighlight();
    }
  }

  function handlePointerClickElement() {
    if (performance.now() - recentTouchAt < 700) return;
    if (!hoveredRegionId || mergeMode) return;
    const reg = regionById.get(hoveredRegionId);
    const dispIdx = reg ? rawToDisplayIdx[reg.color_index] : 0;
    if (!dispIdx) return;
    lockedColorIdx = lockedColorIdx === dispIdx ? 0 : dispIdx;
    hoveredRegionId = 0;
    hoveredSwatchIdx = 0;
    baseDirty = true;
    syncStepperUI();
    renderCanvas();
    renderInspectorBar();
    syncPaletteHighlight();
    scrollSwatchIntoView(lockedColorIdx);
  }

  function handleTouchTapOnElement(el, clientX, clientY) {
    const rid = hitTestElement(el, clientX, clientY);
    if (!rid) return;
    const reg = regionById.get(rid);
    const dispIdx = reg ? rawToDisplayIdx[reg.color_index] : 0;
    if (!dispIdx) return;

    if (mergeMode) {
      const sw = paletteByDisplayIdx.get(dispIdx);
      if (sw) handleMergeClick(sw);
      return;
    }

    // First tap inspects that shape (outline + # pill + inspector bar); tapping the same shape again isolates its colour
    if (hoveredRegionId === rid && !lockedColorIdx) {
      lockedColorIdx = dispIdx;
      baseDirty = true;
      syncStepperUI();
    } else if (lockedColorIdx && lockedColorIdx === dispIdx && hoveredRegionId === rid) {
      lockedColorIdx = 0;
      baseDirty = true;
      syncStepperUI();
    } else {
      hoveredRegionId = rid;
    }
    hoveredSwatchIdx = 0;
    renderCanvas();
    renderInspectorBar();
    syncPaletteHighlight();
    scrollSwatchIntoView(dispIdx);
  }

  // Bind controls
  dom.presets?.addEventListener('click', (e) => {
    const btn = e.target.closest('.pill');
    if (!btn) return;
    numColors = Number(btn.dataset.colors) || 10;
    simplicity = Number(btn.dataset.simplicity) || 55;
    dom.colorsSlider.value = String(numColors);
    dom.colorsVal.textContent = String(numColors);
    dom.simplicitySlider.value = String(simplicity);
    dom.simplicityVal.textContent = String(simplicity);
    syncPresetPills();
    runGenerate();
  });

  dom.colorsSlider.addEventListener('input', () => {
    numColors = Number(dom.colorsSlider.value);
    dom.colorsVal.textContent = String(numColors);
    syncPresetPills();
  });
  dom.colorsSlider.addEventListener('change', runGenerate);

  dom.simplicitySlider.addEventListener('input', () => {
    simplicity = Number(dom.simplicitySlider.value);
    dom.simplicityVal.textContent = String(simplicity);
    syncPresetPills();
  });
  dom.simplicitySlider.addEventListener('change', runGenerate);

  dom.overlaySlider.addEventListener('input', () => {
    overlayOpacity = Number(dom.overlaySlider.value);
    dom.overlayVal.textContent = `${overlayOpacity}%`;
    baseDirty = true;
    renderCanvas();
  });

  dom.inkSlider.addEventListener('input', () => {
    inkDarkness = Number(dom.inkSlider.value);
    dom.inkVal.textContent = `${inkDarkness}%`;
    resetSaveButton();
    baseDirty = true;
    renderCanvas();
  });

  dom.toggleNumbers.addEventListener('change', () => {
    showNumbers = dom.toggleNumbers.checked;
    baseDirty = true;
    renderCanvas();
  });

  dom.toggleOutlines.addEventListener('change', () => {
    showOutlines = dom.toggleOutlines.checked;
    baseDirty = true;
    renderCanvas();
  });

  dom.toggleDrawing.addEventListener('change', () => {
    showDrawing = dom.toggleDrawing.checked;
    resetSaveButton();
    baseDirty = true;
    renderCanvas();
  });

  dom.modeGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg');
    if (!btn) return;
    peekingOriginal = false;
    viewMode = btn.dataset.mode;
    if (viewMode !== 'original') lastNonOriginalMode = viewMode;
    if (viewMode === 'sheet') hoveredRegionId = 0;
    baseDirty = true;
    syncModeUI();
    renderCanvas();
    renderInspectorBar();
    syncPaletteHighlight();
  });

  // Mobile smart Original button: quick tap toggles Original view; hold (>240ms) peeks Original and snaps back
  if (dom.btnPeekOrig) {
    let peekDownAt = 0;
    let wasOrigBefore = false;
    const armPeek = () => {
      if (peekDownAt) return;
      peekDownAt = performance.now();
      wasOrigBefore = getEffectiveViewMode() === 'original';
      if (!wasOrigBefore) {
        peekingOriginal = true;
        syncModeUI();
      }
    };
    dom.btnPeekOrig.addEventListener('pointerdown', (e) => {
      if (e.button && e.button !== 0) return;
      e.preventDefault();
      window.getSelection?.()?.removeAllRanges?.();
      try {
        dom.btnPeekOrig.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore if pointer capture is unsupported for this event type
      }
      armPeek();
    });
    const finishPeek = (cancelled = false) => {
      if (!peekDownAt) return;
      const heldMs = performance.now() - peekDownAt;
      peekDownAt = 0;
      peekingOriginal = false;
      if (!cancelled && heldMs < 240) {
        if (wasOrigBefore) {
          viewMode = lastNonOriginalMode === 'side-by-side' ? 'painted' : lastNonOriginalMode;
        } else {
          const cur = getEffectiveViewMode();
          if (cur !== 'original') lastNonOriginalMode = cur;
          viewMode = 'original';
        }
      }
      baseDirty = true;
      syncModeUI();
      renderCanvas();
    };
    dom.btnPeekOrig.addEventListener('pointerup', () => finishPeek(false));
    dom.btnPeekOrig.addEventListener('pointercancel', () => finishPeek(true));
    dom.btnPeekOrig.addEventListener('lostpointercapture', () => finishPeek(true));
    dom.btnPeekOrig.addEventListener(
      'touchstart',
      (e) => {
        e.preventDefault();
        window.getSelection?.()?.removeAllRanges?.();
        armPeek();
      },
      { passive: false }
    );
    dom.btnPeekOrig.addEventListener('touchend', (e) => {
      e.preventDefault();
      finishPeek(false);
    });
    dom.btnPeekOrig.addEventListener('touchcancel', (e) => {
      e.preventDefault();
      finishPeek(true);
    });
    dom.btnPeekOrig.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.btnPeekOrig.addEventListener('selectstart', (e) => e.preventDefault());
    window.addEventListener('blur', () => finishPeek(true));
  }

  dom.inspIsolate?.addEventListener('click', () => {
    const reg = hoveredRegionId ? regionById.get(hoveredRegionId) : null;
    const regDispIdx = reg ? rawToDisplayIdx[reg.color_index] : 0;
    const targetIdx = regDispIdx || lockedColorIdx;
    if (!targetIdx) return;
    lockedColorIdx = lockedColorIdx === targetIdx ? 0 : targetIdx;
    hoveredSwatchIdx = 0;
    baseDirty = true;
    syncStepperUI();
    renderCanvas();
    renderInspectorBar();
    syncPaletteHighlight();
    if (lockedColorIdx) scrollSwatchIntoView(lockedColorIdx);
  });

  dom.stepPrev.addEventListener('click', () => stepIsolatedColor(-1));
  dom.stepNext.addEventListener('click', () => stepIsolatedColor(1));
  dom.stepClear.addEventListener('click', () => {
    lockedColorIdx = 0;
    hoveredRegionId = 0;
    baseDirty = true;
    syncStepperUI();
    renderCanvas();
    renderInspectorBar();
    syncPaletteHighlight();
  });

  dom.btnMerge.addEventListener('click', () => setMergeMode(!mergeMode));
  dom.btnResetMerges.addEventListener('click', () => {
    mergeTargets.clear();
    hiddenRawColors.clear();
    setMergeMode(false);
    rebuildDerivedPalette();
    resetSaveButton();
    syncStepperUI();
    renderPaletteList();
    renderCanvas();
    renderInspectorBar();
  });

  dom.btnBackLines.addEventListener('click', () => onBackToLines?.());
  dom.btnSave.addEventListener('click', savePrintableSheet);
  dom.btnDownloadSheet.addEventListener('click', downloadPrintableSheet);
  dom.btnDownloadKey.addEventListener('click', downloadColourKey);

  // Synchronized hover & click on BOTH #pbn-canvas and #pbn-ref-img
  dom.canvas.addEventListener('mousemove', (e) => handlePointerMoveOnElement(dom.canvas, e));
  dom.canvas.addEventListener('mouseleave', handlePointerLeaveElement);
  dom.canvas.addEventListener('click', handlePointerClickElement);

  dom.refImg.addEventListener('mousemove', (e) => handlePointerMoveOnElement(dom.refImg, e));
  dom.refImg.addEventListener('mouseleave', handlePointerLeaveElement);
  dom.refImg.addEventListener('click', handlePointerClickElement);

  // Mobile touch tap (inspect/isolate) + horizontal swipe (switch view mode) without hijacking vertical scroll
  function bindMobileTouchStage(el) {
    let start = null;
    el.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length !== 1) return;
        recentTouchAt = performance.now();
        start = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: performance.now() };
      },
      { passive: true }
    );
    el.addEventListener(
      'touchend',
      (e) => {
        if (!start) return;
        recentTouchAt = performance.now();
        const touch = e.changedTouches[0];
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        const dt = performance.now() - start.t;
        start = null;

        if (isMobileViewport() && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          const cur = MOBILE_PBN_MODES.includes(getEffectiveViewMode()) ? getEffectiveViewMode() : 'painted';
          const idx = MOBILE_PBN_MODES.indexOf(cur);
          const next = MOBILE_PBN_MODES[(idx + (dx < 0 ? 1 : -1) + MOBILE_PBN_MODES.length) % MOBILE_PBN_MODES.length];
          peekingOriginal = false;
          viewMode = next;
          if (next !== 'original') lastNonOriginalMode = next;
          baseDirty = true;
          syncModeUI();
          renderCanvas();
          return;
        }

        if (Math.abs(dx) < 14 && Math.abs(dy) < 14 && dt < 450) {
          handleTouchTapOnElement(el, touch.clientX, touch.clientY);
        }
      },
      { passive: true }
    );
  }
  bindMobileTouchStage(dom.canvas);
  bindMobileTouchStage(dom.refImg);

  // Keep layout synced if viewport resizes across mobile/desktop breakpoints
  window.matchMedia('(max-width: 900px)').addEventListener('change', () => {
    syncTuneFold(false);
    baseDirty = true;
    syncModeUI();
    renderCanvas();
  });
  window.matchMedia('(max-width: 768px)').addEventListener('change', () => {
    baseDirty = true;
    syncModeUI();
    renderCanvas();
  });

  // Keyboard shortcuts when PBN workspace is active: Left/Right step colours, Esc clears isolate/merge
  window.addEventListener('keydown', (e) => {
    if (!isActiveView || dom.workspace.classList.contains('hidden')) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepIsolatedColor(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepIsolatedColor(-1);
    } else if (e.key === 'Escape') {
      if (mergeMode) {
        setMergeMode(false);
      } else if (lockedColorIdx) {
        lockedColorIdx = 0;
        baseDirty = true;
        syncStepperUI();
        renderCanvas();
        renderInspectorBar();
        syncPaletteHighlight();
      }
    }
  });

  return {
    async open(nextContext) {
      const sameContext =
        pbnData &&
        context &&
        context.imageSrc === nextContext.imageSrc &&
        context.lineDrawingUrl === nextContext.lineDrawingUrl &&
        (context.subjectPrompt || '') === (nextContext.subjectPrompt || '');

      context = { ...nextContext };
      isActiveView = true;
      dom.refImg.src = context.imageSrc;
      dom.colorsSlider.value = String(numColors);
      dom.colorsVal.textContent = String(numColors);
      dom.simplicitySlider.value = String(simplicity);
      dom.simplicityVal.textContent = String(simplicity);
      dom.overlaySlider.value = String(overlayOpacity);
      dom.overlayVal.textContent = `${overlayOpacity}%`;
      dom.inkSlider.value = String(inkDarkness);
      dom.inkVal.textContent = `${inkDarkness}%`;
      dom.toggleNumbers.checked = showNumbers;
      dom.toggleOutlines.checked = showOutlines;
      dom.toggleDrawing.checked = showDrawing;
      peekingOriginal = false;
      syncPresetPills();
      syncTuneFold(true);
      syncModeUI();
      if (sameContext) {
        renderCanvas();
        renderInspectorBar();
        return;
      }
      await runGenerate();
    },

    setActive(active) {
      isActiveView = Boolean(active);
    },

    reset() {
      isActiveView = false;
      activeRunSeq += 1;
      isGenerating = false;
      pendingRegen = false;
      activeJobId = null;
      dom.loadingScrim.classList.add('hidden');
      pbnData = null;
      regionIds = null;
      rawColorIds = null;
      effectiveColorIds = null;
      activePalette = [];
      mergeTargets.clear();
      hiddenRawColors.clear();
      mergeMode = false;
      hoveredRegionId = 0;
      hoveredSwatchIdx = 0;
      lockedColorIdx = 0;
      dom.paletteList.innerHTML = '';
      dom.stepper.classList.add('hidden');
      dom.inspectorIdle.classList.remove('hidden');
      dom.inspectorActive.classList.add('hidden');
      setStatus('');
    },
  };
}
