/**
 * Lightweight Fetch client for Colour Eye's FastAPI CRUD & Google Auth backend.
 */

async function request(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...options,
  });
  if (res.status === 204) return null;
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : null;
  if (!res.ok) {
    const msg = data?.detail || `Request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function fetchAuthStatus() {
  try {
    return await request('/api/me');
  } catch {
    // Graceful fallback if opened via plain static server without FastAPI
    return { user: null, google_oauth_configured: false, offlineBackend: true };
  }
}

export function logout() {
  return request('/auth/logout', { method: 'POST' });
}

export function listStudies() {
  return request('/api/studies');
}

export function getStudy(id) {
  return request(`/api/studies/${id}`);
}

export function createStudy(payload) {
  return request('/api/studies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function updateStudy(id, payload) {
  return request(`/api/studies/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function duplicateStudy(id) {
  return request(`/api/studies/${id}/duplicate`, { method: 'POST' });
}

export function deleteStudy(id) {
  return request(`/api/studies/${id}`, { method: 'DELETE' });
}

export function uploadPhotoFile(file) {
  const fd = new FormData();
  fd.append('file', file);
  return request('/api/uploads/photo', { method: 'POST', body: fd });
}

export function listStyleRefs() {
  return request('/api/styles');
}

export function uploadStyleRefFile(file, name) {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('name', name || '');
  return request('/api/styles', { method: 'POST', body: fd });
}

export function deleteStyleRef(id) {
  return request(`/api/styles/${id}`, { method: 'DELETE' });
}

export async function generateLineDrawing(
  blob,
  { edgeThreshold = 80, featureFocus = 40, subjectPrompt = '', thinLines = false } = {}
) {
  const params = new URLSearchParams({
    edge_threshold: String(edgeThreshold),
    feature_focus: String(featureFocus),
    subject_prompt: subjectPrompt,
    thin_lines: String(Boolean(thinLines)),
  });
  const fd = new FormData();
  const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
  fd.append('file', blob, `reference.${ext}`);

  const res = await fetch(`/api/line-drawing/generate?${params}`, {
    method: 'POST',
    credentials: 'same-origin',
    body: fd,
  });

  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data = await res.json().catch(() => null);
      if (data?.detail) msg = data.detail;
    } else {
      const text = await res.text().catch(() => '');
      if (text.trim()) msg = text.trim().slice(0, 240);
    }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }

  const outBlob = await res.blob();
  if (!outBlob.type.startsWith('image/')) {
    const text = await outBlob.text().catch(() => '');
    throw new Error(`API returned ${outBlob.type || 'unknown'} instead of an image: ${text.slice(0, 160)}`);
  }
  return {
    blob: outBlob,
    meta: {
      engine: res.headers.get('x-line-drawing-engine') || 'remote',
      elapsedMs: Number(res.headers.get('x-line-drawing-elapsed-ms')) || null,
      cacheHit: res.headers.get('x-line-drawing-cache-hit') === 'true',
      usedMask: res.headers.get('x-line-drawing-used-mask') === 'true',
      boxes: Number(res.headers.get('x-line-drawing-boxes')) || 0,
    },
  };
}

export function listArtworks() {
  return request('/api/artworks');
}

export function getArtwork(id) {
  return request(`/api/artworks/${id}`);
}

export function createArtwork(payload) {
  return request('/api/artworks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function updateArtwork(id, payload) {
  return request(`/api/artworks/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function deleteArtwork(id) {
  return request(`/api/artworks/${id}`, { method: 'DELETE' });
}

export function listLineDrawings(artworkId) {
  return request(`/api/artworks/${artworkId}/line-drawings`);
}

export function saveLineDrawing(artworkId, blob, settings = {}) {
  const fd = new FormData();
  const ext = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/webp' ? 'webp' : 'png';
  fd.append('file', blob, `line-drawing.${ext}`);
  fd.append('settings_json', JSON.stringify(settings));
  return request(`/api/artworks/${artworkId}/line-drawings`, {
    method: 'POST',
    body: fd,
  });
}

export function deleteLineDrawing(artworkId, drawingId) {
  return request(`/api/artworks/${artworkId}/line-drawings/${drawingId}`, {
    method: 'DELETE',
  });
}

export async function generatePaintByNumbers(
  artworkBlob,
  { lineDrawingBlob = null, numColors = 10, simplicity = 55, subjectPrompt = '' } = {}
) {
  const qs = new URLSearchParams({
    num_colors: String(numColors),
    simplicity: String(simplicity),
    subject_prompt: subjectPrompt,
  });
  const fd = new FormData();
  const ext =
    artworkBlob.type === 'image/png' ? 'png' : artworkBlob.type === 'image/webp' ? 'webp' : 'jpg';
  fd.append('file', artworkBlob, `artwork.${ext}`);
  if (lineDrawingBlob) {
    fd.append('line_drawing', lineDrawingBlob, 'line-drawing.png');
  }

  const res = await fetch(`/api/paint-by-numbers/generate?${qs.toString()}`, {
    method: 'POST',
    credentials: 'same-origin',
    body: fd,
  });
  if (!res.ok) {
    let msg = `Paint-by-numbers generation failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) msg = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
    } catch {
      // ignore non-JSON body
    }
    throw new Error(msg);
  }
  return res.json();
}

// --- Paint Mixer API ---

export function fetchMixerBootstrap() {
  return request('/api/mixer/bootstrap');
}

export function previewMixerRecipe({ targetHex, volumeMl = 1.0, illuminant = 'D65' }) {
  return request('/api/mixer/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      target_hex: targetHex,
      volume_ml: Number(volumeMl),
      illuminant,
    }),
  });
}

export function createMixerSession(payload) {
  return request('/api/mixer/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function dispenseMixerSession(sessionId, { dispenseMode = 'remote_tray', stepOnly = false } = {}) {
  const qs = new URLSearchParams({
    dispense_mode: dispenseMode,
    step_only: stepOnly ? 'true' : 'false',
  });
  return request(`/api/mixer/sessions/${sessionId}/dispense?${qs.toString()}`, { method: 'POST' });
}

export function toggleStarMixerSession(sessionId) {
  return request(`/api/mixer/sessions/${sessionId}/star`, { method: 'POST' });
}

export function collectPaletteMixerSession(sessionId) {
  return request(`/api/mixer/sessions/${sessionId}/collect`, { method: 'POST' });
}

export function updateMixerChannel(channelId, payload) {
  return request(`/api/mixer/channels/${channelId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function homeMixerChannel(channelId) {
  return request(`/api/mixer/channels/${channelId}/home`, { method: 'POST' });
}

export function jogMixerChannel(channelId, deltaMm) {
  return request(`/api/mixer/channels/${channelId}/jog?delta_mm=${encodeURIComponent(deltaMm)}`, {
    method: 'POST',
  });
}

export function refillMixerChannel(channelId) {
  return request(`/api/mixer/channels/${channelId}/refill`, { method: 'POST' });
}

export function createMixerPigment(payload) {
  return request('/api/mixer/pigments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function updateMixerConfig(payload) {
  return request('/api/mixer/config', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function armMixerShed() {
  return request('/api/mixer/hardware/arm', { method: 'POST' });
}

export function disarmMixerShed() {
  return request('/api/mixer/hardware/disarm', { method: 'POST' });
}

export function abortMixerHardware() {
  return request('/api/mixer/hardware/abort', { method: 'POST' });
}

export function rotateMixerAgentToken() {
  return request('/api/mixer/hardware/agent-token', { method: 'POST' });
}

export function toggleSimCap(channelId) {
  return request(`/api/mixer/simulator/toggle-cap/${channelId}`, { method: 'POST' });
}

export function toggleSimWifi() {
  return request('/api/mixer/simulator/toggle-wifi', { method: 'POST' });
}

export function clearSimPalette() {
  return request('/api/mixer/simulator/clear-palette', { method: 'POST' });
}

export function clearSimLog() {
  return request('/api/mixer/simulator/clear-log', { method: 'POST' });
}

export function simulateMixerScaleShot(channelId, volumeMl) {
  return request('/api/mixer/calibrations/simulate-scale', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel_id: channelId, volume_ml: Number(volumeMl) }),
  });
}

export function applyMixerGravimetric(payload) {
  return request('/api/mixer/calibrations/gravimetric', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function applyMixerManualTinting(payload) {
  return request('/api/mixer/calibrations/manual-tinting', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function applyMixerPostMixFeedback(payload) {
  return request('/api/mixer/calibrations/post-mix-feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function applyMixerSpectralImport(payload) {
  return request('/api/mixer/calibrations/spectral-import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function rollbackMixerCalibration(calibrationId) {
  return request(`/api/mixer/calibrations/${calibrationId}/rollback`, { method: 'POST' });
}

// --- Layered Painting Simulator API (Step 3) ---

export function fetchLayerSimStatus() {
  return request('/api/layer-plans/status');
}

export function fetchDemoLayerPlan() {
  return request('/api/layer-plans/demo');
}

export function listArtworkLayerPlans(artworkId) {
  return request(`/api/artworks/${artworkId}/layer-plans`);
}

export function analyzeArtworkLayers(artworkId, { qualityTier = 'standard', targetStages = 5 } = {}) {
  return request(`/api/artworks/${artworkId}/layer-plans/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quality_tier: qualityTier,
      target_stages: Number(targetStages),
    }),
  });
}

export function updateLayerPlan(planId, payload) {
  return request(`/api/layer-plans/${planId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function renderLayerPlanStream(planId, { onEvent } = {}) {
  const res = await fetch(`/api/layer-plans/${planId}/render-stream`, {
    method: 'POST',
    credentials: 'same-origin',
  });
  if (!res.ok) {
    let msg = `Render failed (${res.status})`;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data = await res.json().catch(() => null);
      if (data?.detail) msg = data.detail;
    }
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error('Streaming response is not available in this browser.');
  const decoder = new TextDecoder();
  let buffer = '';
  let finalPlan = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const rawBlock = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      for (const line of rawBlock.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        const payload = JSON.parse(line.slice(6).trim());
        onEvent?.(payload);
        if (payload.event === 'error') {
          throw new Error(payload.detail || 'Layer rendering failed.');
        }
        if (payload.event === 'complete' && payload.plan) {
          finalPlan = payload.plan;
        }
      }
    }
  }
  return finalPlan;
}

export function repeelLayerStage(planId, stageIndex, payload = {}) {
  return request(`/api/layer-plans/${planId}/stages/${stageIndex}/repeel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function deleteLayerPlan(planId) {
  return request(`/api/layer-plans/${planId}`, { method: 'DELETE' });
}
