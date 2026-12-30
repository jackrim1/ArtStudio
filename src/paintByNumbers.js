/**
 * Paint-by-Numbers Follow-on Controller.
 *
 * Launches directly from an approved Line Drawing:
 *  - Shows clean borderless colour masses by default (no cluttered outlines visible)
 *  - Hover over any section to reveal its crisp outline + colour #, Value (1-9), chroma note
 *  - Hover or click any palette swatch to spotlight all sections of that colour
 *  - Toggle Numbered Sheet (printable grayscale for oil paper), faint zone outlines, or line drawing
 *  - Download Printable Sheet PNG and Colour Key Card PNG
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

export function createPaintByNumbersController({ onBackToLines } = {}) {
  const dom = {
    workspace: document.getElementById('pbn-workspace'),
    modeGroup: document.getElementById('pbn-view-modes'),
    stageWell: document.getElementById('pbn-stage-well'),
    refPane: document.getElementById('pbn-ref-pane'),
    refImg: document.getElementById('pbn-ref-img'),
    canvasPane: document.getElementById('pbn-canvas-pane'),
    canvasCaption: document.getElementById('pbn-canvas-caption'),
    canvas: document.getElementById('pbn-canvas'),
    hoverBadge: document.getElementById('pbn-hover-badge'),

    colorsSlider: document.getElementById('pbn-colors'),
    colorsVal: document.getElementById('pbn-colors-val'),
    simplicitySlider: document.getElementById('pbn-simplicity'),
    simplicityVal: document.getElementById('pbn-simplicity-val'),
    toggleNumbers: document.getElementById('pbn-show-numbers'),
    toggleOutlines: document.getElementById('pbn-show-outlines'),
    toggleDrawing: document.getElementById('pbn-show-drawing'),

    btnGenerate: document.getElementById('pbn-btn-generate'),
    btnBackLines: document.getElementById('pbn-btn-back-lines'),
    status: document.getElementById('pbn-status'),
    engineTag: document.getElementById('pbn-engine-tag'),

    paletteList: document.getElementById('pbn-palette-list'),
    btnDownloadSheet: document.getElementById('pbn-download-sheet'),
    btnDownloadKey: document.getElementById('pbn-download-key'),
  };

  let context = null; // { title, imageSrc, lineDrawingUrl, subjectPrompt }
  let viewMode = 'side-by-side'; // 'side-by-side' | 'painted' | 'sheet'
  let numColors = 10;
  let simplicity = 55;
  let showNumbers = false; // clean borderless masses by default; Sheet mode always shows numbers
  let showOutlines = false; // hidden by default; hovering reveals section outline
  let showDrawing = false;

  let pbnData = null; // raw API JSON response
  let regionIds = null; // Uint32Array(w * h)
  let colorIds = null; // Uint8Array(w * h)
  let regionById = new Map();
  let paletteByIdx = new Map();
  let paintedImg = null;
  let sheetImg = null;
  let lineDrawingImg = null;

  let hoveredRegionId = 0;
  let hoveredColorIdx = 0;
  let lockedColorIdx = 0;
  let isGenerating = false;

  function setStatus(text, kind = '') {
    dom.status.textContent = text;
    dom.status.className = `ld-status ${kind}`.trim();
    dom.status.classList.toggle('hidden', !text);
  }

  function syncModeButtons() {
    dom.modeGroup.querySelectorAll('.seg').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === viewMode);
    });
    dom.stageWell.classList.toggle('mode-side-by-side', viewMode === 'side-by-side');
    dom.refPane.classList.toggle('hidden', viewMode !== 'side-by-side');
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

  function drawRegionNumbers(ctx, { dark = false } = {}) {
    if (!pbnData) return;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const reg of pbnData.regions) {
      if (reg.label_radius < 7) continue;
      const fsize = Math.max(9, Math.min(18, Math.round(reg.label_radius * 0.7)));
      ctx.font = `600 ${fsize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      const sw = paletteByIdx.get(reg.color_index);
      const isLightBg = viewMode === 'sheet' || (sw && sw.oklch.L > 0.56);
      if (dark || viewMode === 'sheet') {
        ctx.fillStyle = 'rgba(72, 74, 82, 0.85)';
      } else {
        ctx.fillStyle = isLightBg ? 'rgba(20, 22, 26, 0.78)' : 'rgba(248, 249, 252, 0.88)';
      }
      ctx.fillText(String(reg.color_index), reg.label_x, reg.label_y);
    }
    ctx.restore();
  }

  function drawBoundaryPixels(ctx, w, h, predicate, rgba) {
    const imgData = ctx.getImageData(0, 0, w, h);
    const out = imgData.data;
    const [r, g, b, a] = rgba;
    const alpha = a / 255;
    const inv = 1 - alpha;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const idx = row + x;
        if (!predicate(idx, x, y)) continue;
        const p = idx * 4;
        out[p] = Math.round(out[p] * inv + r * alpha);
        out[p + 1] = Math.round(out[p + 1] * inv + g * alpha);
        out[p + 2] = Math.round(out[p + 2] * inv + b * alpha);
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  function renderCanvas() {
    if (!pbnData || !paintedImg) return;
    const { width: w, height: h } = pbnData;
    if (dom.canvas.width !== w || dom.canvas.height !== h) {
      dom.canvas.width = w;
      dom.canvas.height = h;
    }
    const ctx = dom.canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, w, h);

    const activeColor = lockedColorIdx || hoveredColorIdx;
    const isSheet = viewMode === 'sheet';

    if (isSheet) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
    } else {
      ctx.drawImage(paintedImg, 0, 0, w, h);
    }

    // Optional faint zone outlines (off by default on Colour Masses, optional on Sheet)
    if ((showOutlines || isSheet) && colorIds) {
      const outlineRgba = isSheet ? [190, 193, 200, 255] : [20, 22, 26, 75];
      drawBoundaryPixels(
        ctx,
        w,
        h,
        (idx, x, y) => {
          const c = colorIds[idx];
          if (c === 0) return false;
          if (x + 1 < w && colorIds[idx + 1] !== c) return true;
          if (y + 1 < h && colorIds[idx + w] !== c) return true;
          return false;
        },
        outlineRgba
      );
    }

    // Optional original line drawing peek
    if (showDrawing && lineDrawingImg) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = isSheet ? 0.65 : 0.45;
      ctx.drawImage(lineDrawingImg, 0, 0, w, h);
      ctx.restore();
    }

    // Spotlight all regions of a hovered/locked palette swatch
    if (activeColor && colorIds) {
      const imgData = ctx.getImageData(0, 0, w, h);
      const data = imgData.data;
      const sw = paletteByIdx.get(activeColor);
      const [sr, sg, sb] = sw ? sw.rgb : [212, 149, 116];
      for (let i = 0; i < w * h; i++) {
        const c = colorIds[i];
        const p = i * 4;
        if (c === activeColor) {
          if (isSheet) {
            data[p] = Math.round(sr * 0.45 + 255 * 0.55);
            data[p + 1] = Math.round(sg * 0.45 + 255 * 0.55);
            data[p + 2] = Math.round(sb * 0.45 + 255 * 0.55);
          }
        } else if (c > 0 && !isSheet) {
          // Gently dim non-matching colours so active colour pops
          data[p] = Math.round(data[p] * 0.42 + 24 * 0.58);
          data[p + 1] = Math.round(data[p + 1] * 0.42 + 25 * 0.58);
          data[p + 2] = Math.round(data[p + 2] * 0.42 + 28 * 0.58);
        }
      }
      ctx.putImageData(imgData, 0, 0);

      // Draw crisp highlight boundary around active colour regions
      drawBoundaryPixels(
        ctx,
        w,
        h,
        (idx, x, y) => {
          if (colorIds[idx] !== activeColor) return false;
          if (x === 0 || y === 0 || x === w - 1 || y === h - 1) return true;
          return (
            colorIds[idx - 1] !== activeColor ||
            colorIds[idx + 1] !== activeColor ||
            colorIds[idx - w] !== activeColor ||
            colorIds[idx + w] !== activeColor
          );
        },
        [255, 255, 255, 235]
      );
    }

    // Hover-to-reveal single region boundary (even when all lines are hidden!)
    if (hoveredRegionId && regionIds) {
      const rid = hoveredRegionId;
      drawBoundaryPixels(
        ctx,
        w,
        h,
        (idx, x, y) => {
          if (regionIds[idx] !== rid) return false;
          if (x === 0 || y === 0 || x === w - 1 || y === h - 1) return true;
          return (
            regionIds[idx - 1] !== rid ||
            regionIds[idx + 1] !== rid ||
            regionIds[idx - w] !== rid ||
            regionIds[idx + w] !== rid
          );
        },
        isSheet ? [212, 149, 116, 255] : [255, 245, 230, 245]
      );
    }

    if (showNumbers || isSheet) {
      drawRegionNumbers(ctx, { dark: isSheet });
    }

    dom.canvasCaption.textContent = isSheet
      ? `Printable Numbered Sheet · ${pbnData.labeled_count} labels`
      : `Colour Masses · ${pbnData.palette.length} colours · ${pbnData.region_count} forms (hover any section)`;
  }

  function renderHoverBadge() {
    const rid = hoveredRegionId;
    const reg = rid ? regionById.get(rid) : null;
    const cIdx = reg ? reg.color_index : lockedColorIdx || hoveredColorIdx;
    const sw = cIdx ? paletteByIdx.get(cIdx) : null;

    if (!sw) {
      dom.hoverBadge.classList.add('hidden');
      return;
    }
    const regionNote = reg ? ` · section ${reg.area_pct}%` : ` · ${sw.region_count} forms (${sw.area_pct}%)`;
    dom.hoverBadge.innerHTML = `
      <span class="pbn-badge-dot" style="background:${sw.hex}"></span>
      <strong>#${sw.index}</strong>
      <span>Val ${sw.value_step.toFixed(1)}/9 · ${sw.value_label} · ${sw.chroma_label}</span>
      <span class="muted">${sw.hex}${regionNote}</span>
    `;
    dom.hoverBadge.classList.remove('hidden');
  }

  function renderPalette() {
    dom.paletteList.innerHTML = '';
    if (!pbnData) return;
    const activeColor = lockedColorIdx || hoveredColorIdx;
    for (const sw of pbnData.palette) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `pbn-swatch-row${activeColor === sw.index ? ' active' : ''}${
        lockedColorIdx === sw.index ? ' locked' : ''
      }`;
      const fg = sw.oklch.L > 0.56 ? '#18191c' : '#f4f5f7';
      btn.innerHTML = `
        <span class="pbn-swatch-chip" style="background:${sw.hex};color:${fg}">${sw.index}</span>
        <span class="pbn-swatch-info">
          <strong>Val ${sw.value_step.toFixed(1)} · ${sw.value_label}</strong>
          <span class="tiny muted">${sw.chroma_label} · ${sw.hex} · ${sw.area_pct}%</span>
        </span>
      `;
      btn.addEventListener('mouseenter', () => {
        if (!lockedColorIdx) {
          hoveredColorIdx = sw.index;
          renderCanvas();
          renderHoverBadge();
          syncPaletteHighlight();
        }
      });
      btn.addEventListener('mouseleave', () => {
        if (!lockedColorIdx) {
          hoveredColorIdx = 0;
          renderCanvas();
          renderHoverBadge();
          syncPaletteHighlight();
        }
      });
      btn.addEventListener('click', () => {
        lockedColorIdx = lockedColorIdx === sw.index ? 0 : sw.index;
        hoveredColorIdx = lockedColorIdx;
        renderCanvas();
        renderHoverBadge();
        syncPaletteHighlight();
      });
      dom.paletteList.appendChild(btn);
    }
  }

  function syncPaletteHighlight() {
    const activeColor = lockedColorIdx || hoveredColorIdx;
    dom.paletteList.querySelectorAll('.pbn-swatch-row').forEach((row, idx) => {
      const cIdx = pbnData?.palette[idx]?.index;
      row.classList.toggle('active', activeColor === cIdx);
      row.classList.toggle('locked', lockedColorIdx === cIdx);
    });
  }

  async function runGenerate() {
    if (!context || isGenerating) return;
    isGenerating = true;
    dom.btnGenerate.disabled = true;
    setStatus('Building colour masses & regions…', 'busy');

    try {
      const artRes = await fetch(context.imageSrc, { credentials: 'same-origin' });
      if (!artRes.ok) throw new Error(`Could not fetch artwork (${artRes.status})`);
      const artBlob = await artRes.blob();

      let ldBlob = null;
      if (context.lineDrawingUrl) {
        const ldRes = await fetch(context.lineDrawingUrl, { credentials: 'same-origin' });
        if (ldRes.ok) ldBlob = await ldRes.blob();
      }

      const data = await api.generatePaintByNumbers(artBlob, {
        lineDrawingBlob: ldBlob,
        numColors,
        simplicity,
        subjectPrompt: context.subjectPrompt || '',
      });

      pbnData = data;
      regionById = new Map(data.regions.map((r) => [r.id, r]));
      paletteByIdx = new Map(data.palette.map((s) => [s.index, s]));
      hoveredRegionId = 0;
      hoveredColorIdx = 0;
      lockedColorIdx = 0;

      const [{ rids, cids }, pImg, sImg] = await Promise.all([
        decodeLabelMap(data.label_map_png_b64, data.width, data.height),
        loadImageFromSrc(`data:image/png;base64,${data.painted_preview_png_b64}`),
        loadImageFromSrc(`data:image/png;base64,${data.numbered_sheet_png_b64}`),
      ]);
      regionIds = rids;
      colorIds = cids;
      paintedImg = pImg;
      sheetImg = sImg;

      if (context.lineDrawingUrl) {
        try {
          lineDrawingImg = await loadImageFromSrc(context.lineDrawingUrl);
        } catch {
          lineDrawingImg = null;
        }
      }

      dom.engineTag.textContent = `Method: ${data.engine}`;
      const sec = (data.elapsed_ms / 1000).toFixed(2);
      setStatus(
        `Ready in ${sec}s · ${data.palette.length} colours · ${data.region_count} forms (val r=${data.metrics.value_corr.toFixed(
          2
        )}, ΔE=${data.metrics.mean_oklab_de.toFixed(3)})`,
        'ok'
      );

      syncModeButtons();
      renderPalette();
      renderCanvas();
      renderHoverBadge();
    } catch (err) {
      setStatus(err.message || 'Paint-by-numbers generation failed.', 'error');
    } finally {
      isGenerating = false;
      dom.btnGenerate.disabled = false;
    }
  }

  function downloadPrintableSheet() {
    if (!pbnData || !sheetImg) return;
    // Render crisp pure-grayscale sheet (Pigment Black friendly for oil paper!)
    const { width: w, height: h } = pbnData;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.drawImage(sheetImg, 0, 0, w, h);
    if (showDrawing && lineDrawingImg) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = 0.65;
      ctx.drawImage(lineDrawingImg, 0, 0, w, h);
      ctx.restore();
    }
    const a = document.createElement('a');
    a.href = c.toDataURL('image/png');
    a.download = `${safeFileSlug(context?.title)}-paint-by-numbers.png`;
    a.click();
  }

  function downloadColourKey() {
    if (!pbnData) return;
    const cols = 2;
    const rows = Math.ceil(pbnData.palette.length / cols);
    const pad = 28;
    const rowH = 64;
    const colW = 340;
    const w = pad * 2 + cols * colW;
    const h = 84 + rows * rowH + pad;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#1d1f24';
    ctx.font = '600 20px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(`${context?.title || 'Artwork'} — Colour Key (${pbnData.palette.length} mixes)`, pad, 42);
    ctx.fillStyle = '#626670';
    ctx.font = '13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(`Sorted Light → Dark · Method: ${pbnData.engine}`, pad, 64);

    pbnData.palette.forEach((sw, i) => {
      const col = Math.floor(i / rows);
      const row = i % rows;
      const x = pad + col * colW;
      const y = 84 + row * rowH;

      ctx.fillStyle = sw.hex;
      ctx.fillRect(x, y + 6, 48, 48);
      ctx.strokeStyle = '#c8cbd2';
      ctx.strokeRect(x + 0.5, y + 6.5, 47, 47);

      ctx.fillStyle = sw.oklch.L > 0.56 ? '#18191c' : '#ffffff';
      ctx.font = '700 18px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(sw.index), x + 24, y + 30);

      ctx.textAlign = 'left';
      ctx.fillStyle = '#1d1f24';
      ctx.font = '600 14px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(`#${sw.index} · Val ${sw.value_step.toFixed(1)}/9 (${sw.value_label})`, x + 60, y + 22);
      ctx.fillStyle = '#5c606b';
      ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(`${sw.chroma_label} · ${sw.hex} · ${sw.area_pct}%`, x + 60, y + 42);
    });

    const a = document.createElement('a');
    a.href = c.toDataURL('image/png');
    a.download = `${safeFileSlug(context?.title)}-colour-key.png`;
    a.click();
  }

  // Bind UI events
  dom.colorsSlider.addEventListener('input', () => {
    numColors = Number(dom.colorsSlider.value);
    dom.colorsVal.textContent = String(numColors);
  });

  dom.simplicitySlider.addEventListener('input', () => {
    simplicity = Number(dom.simplicitySlider.value);
    dom.simplicityVal.textContent = String(simplicity);
  });

  dom.toggleNumbers.addEventListener('change', () => {
    showNumbers = dom.toggleNumbers.checked;
    renderCanvas();
  });

  dom.toggleOutlines.addEventListener('change', () => {
    showOutlines = dom.toggleOutlines.checked;
    renderCanvas();
  });

  dom.toggleDrawing.addEventListener('change', () => {
    showDrawing = dom.toggleDrawing.checked;
    renderCanvas();
  });

  dom.modeGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg');
    if (!btn) return;
    viewMode = btn.dataset.mode;
    syncModeButtons();
    renderCanvas();
  });

  dom.btnGenerate.addEventListener('click', runGenerate);
  dom.btnBackLines.addEventListener('click', () => onBackToLines?.());
  dom.btnDownloadSheet.addEventListener('click', downloadPrintableSheet);
  dom.btnDownloadKey.addEventListener('click', downloadColourKey);

  // Instant hover-to-reveal region outline & info on the PBN canvas
  dom.canvas.addEventListener('mousemove', (e) => {
    if (!pbnData || !regionIds || !colorIds) return;
    const rect = dom.canvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * pbnData.width);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * pbnData.height);
    if (x < 0 || y < 0 || x >= pbnData.width || y >= pbnData.height) return;
    const idx = y * pbnData.width + x;
    const rid = regionIds[idx];
    const cid = colorIds[idx];
    if (rid !== hoveredRegionId || (!lockedColorIdx && cid !== hoveredColorIdx)) {
      hoveredRegionId = rid;
      if (!lockedColorIdx) hoveredColorIdx = 0;
      renderCanvas();
      renderHoverBadge();
      if (!lockedColorIdx) {
        const reg = regionById.get(rid);
        const activeC = reg ? reg.color_index : 0;
        dom.paletteList.querySelectorAll('.pbn-swatch-row').forEach((row, i) => {
          row.classList.toggle('active', pbnData.palette[i]?.index === activeC);
        });
      }
    }
  });

  dom.canvas.addEventListener('mouseleave', () => {
    if (hoveredRegionId !== 0) {
      hoveredRegionId = 0;
      renderCanvas();
      renderHoverBadge();
      syncPaletteHighlight();
    }
  });

  dom.canvas.addEventListener('click', () => {
    if (!hoveredRegionId) return;
    const reg = regionById.get(hoveredRegionId);
    if (!reg) return;
    lockedColorIdx = lockedColorIdx === reg.color_index ? 0 : reg.color_index;
    hoveredColorIdx = lockedColorIdx;
    renderCanvas();
    renderHoverBadge();
    syncPaletteHighlight();
  });

  return {
    async open(nextContext) {
      context = { ...nextContext };
      dom.refImg.src = context.imageSrc;
      dom.colorsSlider.value = String(numColors);
      dom.colorsVal.textContent = String(numColors);
      dom.simplicitySlider.value = String(simplicity);
      dom.simplicityVal.textContent = String(simplicity);
      dom.toggleNumbers.checked = showNumbers;
      dom.toggleOutlines.checked = showOutlines;
      dom.toggleDrawing.checked = showDrawing;
      syncModeButtons();
      await runGenerate();
    },

    reset() {
      pbnData = null;
      regionIds = null;
      colorIds = null;
      hoveredRegionId = 0;
      hoveredColorIdx = 0;
      lockedColorIdx = 0;
      dom.paletteList.innerHTML = '';
      dom.hoverBadge.classList.add('hidden');
      setStatus('');
    },
  };
}
