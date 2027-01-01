/**
 * Lightweight Fetch client for Colour Eye's FastAPI CRUD & Google Auth backend.
 */

function _formatHttpError(status, detail, requestId) {
  let msg = detail;
  if (!msg) {
    if (status === 504) msg = 'Server timed out waiting on an upstream response (504).';
    else if (status === 502) msg = 'Server gateway error (502) — the machine may be restarting or upstream failed.';
    else if (status === 503) msg = 'Service temporarily unavailable (503).';
    else if (status === 401) msg = 'Session expired — please sign in with Google again.';
    else msg = `Request failed (${status})`;
  }
  const err = new Error(msg);
  err.status = status;
  if (requestId) err.requestId = requestId;
  return err;
}

async function request(url, options = {}) {
  const {
    timeoutMs = 20000,
    signal: externalSignal,
    retries,
    ...fetchOpts
  } = options;
  const method = (fetchOpts.method || 'GET').toUpperCase();
  const maxRetries = retries !== undefined ? retries : method === 'GET' ? 1 : 0;

  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let controller = null;
    let timer = null;
    let signal = externalSignal;
    let didTimeout = false;

    if (timeoutMs > 0) {
      controller = new AbortController();
      signal = controller.signal;
      if (externalSignal) {
        if (externalSignal.aborted) controller.abort(externalSignal.reason);
        else externalSignal.addEventListener('abort', () => controller.abort(externalSignal.reason), { once: true });
      }
      timer = setTimeout(() => {
        didTimeout = true;
        const timeoutErr = new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s — server may be waking up.`);
        timeoutErr.code = 'client_timeout';
        controller.abort(timeoutErr);
      }, timeoutMs);
    }

    let res;
    try {
      res = await fetch(url, {
        credentials: 'same-origin',
        ...fetchOpts,
        signal,
      });
    } catch (err) {
      if (timer) clearTimeout(timer);
      if (externalSignal?.aborted) throw err;
      const retryableNetwork = !didTimeout && err?.name !== 'AbortError';
      if (retryableNetwork && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      if (didTimeout && controller?.signal?.reason instanceof Error) {
        throw controller.signal.reason;
      }
      lastErr = new Error('Could not reach server — connection was reset or offline. Please try again.');
      lastErr.code = 'network_error';
      throw lastErr;
    } finally {
      if (timer) clearTimeout(timer);
    }

    const requestId = res.headers.get('x-request-id') || null;
    if (attempt < maxRetries && (res.status === 502 || res.status === 503 || res.status === 504)) {
      await new Promise((r) => setTimeout(r, 700));
      continue;
    }
    if (res.status === 204) return null;
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json().catch(() => null) : null;
    if (!res.ok) {
      if (res.status === 401 && url !== '/api/me' && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('artstudio:auth-expired'));
      }
      const detail = typeof data?.detail === 'string' ? data.detail : null;
      throw _formatHttpError(res.status, detail, data?.request_id || requestId);
    }
    return data;
  }
  throw lastErr || new Error('Request failed.');
}

export async function pingHealth() {
  try {
    await fetch('/healthz', { method: 'GET', cache: 'no-store', credentials: 'same-origin' });
    return true;
  } catch {
    return false;
  }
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

export function createStudy(payload, { keepalive = false } = {}) {
  const body = JSON.stringify(payload);
  return request('/api/studies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: Boolean(keepalive && body.length < 55000),
  });
}

export function updateStudy(id, payload, { keepalive = false } = {}) {
  const body = JSON.stringify(payload);
  return request(`/api/studies/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: Boolean(keepalive && body.length < 55000),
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

export function dispenseMixerSession(
  sessionId,
  { dispenseMode = 'remote_tray', stepOnly = false, background = false } = {}
) {
  const qs = new URLSearchParams({
    dispense_mode: dispenseMode,
    step_only: stepOnly ? 'true' : 'false',
    background: background ? 'true' : 'false',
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

export function analyzeArtworkLayers(artworkId, { qualityTier = 'standard', targetStages = 7, signal } = {}) {
  return request(`/api/artworks/${artworkId}/layer-plans/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quality_tier: qualityTier,
      target_stages: Number(targetStages),
    }),
    signal,
    timeoutMs: 110000,
  });
}

async function readSseStream(
  url,
  {
    method = 'POST',
    headers = {},
    body = undefined,
    signal = undefined,
    idleTimeoutMs = 45000,
    requirePlan = true,
    onEvent,
  } = {}
) {
  const controller = new AbortController();
  let timedOut = false;
  let idleTimer = null;

  const armIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, idleTimeoutMs);
    }
  };

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  armIdleTimer();
  let res;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers,
      body,
      signal: controller.signal,
    });
  } catch (err) {
    if (idleTimer) clearTimeout(idleTimer);
    signal?.removeEventListener('abort', onExternalAbort);
    if (timedOut) {
      const e = new Error('Connection stalled (no server update for 45s).');
      e.code = 'stream_idle_timeout';
      e.retryable = true;
      throw e;
    }
    if (signal?.aborted) {
      const e = new Error('Operation cancelled.');
      e.code = 'cancelled';
      throw e;
    }
    throw err;
  }

  const requestId = res.headers.get('x-request-id') || null;
  if (!res.ok) {
    if (idleTimer) clearTimeout(idleTimer);
    signal?.removeEventListener('abort', onExternalAbort);
    let detail = null;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data = await res.json().catch(() => null);
      if (typeof data?.detail === 'string') detail = data.detail;
    }
    throw _formatHttpError(res.status, detail, requestId);
  }

  const reader = res.body?.getReader();
  if (!reader) {
    if (idleTimer) clearTimeout(idleTimer);
    signal?.removeEventListener('abort', onExternalAbort);
    throw new Error('Streaming response is not available in this browser.');
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let completedPayload = null;

  const processBlock = (rawBlock) => {
    for (const line of rawBlock.split('\n')) {
      if (!line.startsWith('data: ')) continue;
      const rawJson = line.slice(6).trim();
      if (!rawJson) continue;
      let payload;
      try {
        payload = JSON.parse(rawJson);
      } catch {
        continue;
      }
      onEvent?.(payload);
      if (payload.event === 'error') {
        const err = new Error(payload.detail || 'Layer simulator operation failed.');
        err.code = payload.code || 'layer_sim_error';
        err.retryable = Boolean(payload.retryable);
        err.stageIndex = payload.stage_index ?? null;
        err.plan = payload.plan || null;
        err.requestId = payload.request_id || requestId;
        throw err;
      }
      if (payload.event === 'cancelled') {
        const err = new Error(payload.detail || 'Operation cancelled.');
        err.code = 'cancelled';
        err.plan = payload.plan || null;
        err.requestId = payload.request_id || requestId;
        throw err;
      }
      if (payload.event === 'complete') {
        completedPayload = payload;
      }
    }
  };

  try {
    while (true) {
      armIdleTimer();
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const rawBlock = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        processBlock(rawBlock);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      processBlock(buffer);
    }
  } catch (err) {
    if (timedOut) {
      const e = new Error('Stream stalled — no progress or heartbeat received for 45s.');
      e.code = 'stream_idle_timeout';
      e.retryable = true;
      e.requestId = requestId;
      throw e;
    }
    if (signal?.aborted && err?.code !== 'cancelled') {
      const e = new Error('Operation cancelled.');
      e.code = 'cancelled';
      e.requestId = requestId;
      throw e;
    }
    throw err;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    signal?.removeEventListener('abort', onExternalAbort);
    reader.releaseLock?.();
  }

  if (!completedPayload || (requirePlan && !completedPayload.plan)) {
    const err = new Error('Stream closed before completion — checking saved server progress.');
    err.code = 'stream_closed_early';
    err.retryable = true;
    err.requestId = requestId;
    throw err;
  }
  return completedPayload;
}

export async function analyzeArtworkLayersStream(
  artworkId,
  { qualityTier = 'standard', targetStages = 7, signal, onEvent } = {}
) {
  const done = await readSseStream(`/api/artworks/${artworkId}/layer-plans/analyze-stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quality_tier: qualityTier,
      target_stages: Number(targetStages),
    }),
    signal,
    idleTimeoutMs: 45000,
    onEvent,
  });
  return done;
}

export function updateLayerPlan(planId, payload) {
  return request(`/api/layer-plans/${planId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 30000,
  });
}

export async function renderLayerPlanStream(planId, { resume = false, signal, onEvent } = {}) {
  const qs = resume ? '?resume=true' : '';
  const done = await readSseStream(`/api/layer-plans/${planId}/render-stream${qs}`, {
    method: 'POST',
    signal,
    idleTimeoutMs: 45000,
    onEvent,
  });
  return done.plan;
}

export function fetchLayerPlanJob(planId) {
  return request(`/api/layer-plans/${planId}/job`, { timeoutMs: 15000 });
}

export function startLayerAnalyzeJob(
  artworkId,
  { qualityTier = 'standard', targetStages = 7, autoRender = false } = {}
) {
  return request(`/api/artworks/${artworkId}/layer-plans/analyze-job`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quality_tier: qualityTier,
      target_stages: Number(targetStages),
      auto_render: Boolean(autoRender),
    }),
    timeoutMs: 30000,
  });
}

export function startLayerRenderJob(planId, { resume = false } = {}) {
  const qs = resume ? '?resume=true' : '';
  return request(`/api/layer-plans/${planId}/render-job${qs}`, {
    method: 'POST',
    timeoutMs: 30000,
  });
}

export function startLayerRepeelJob(planId, stageIndex, payload = {}) {
  return request(`/api/layer-plans/${planId}/stages/${stageIndex}/repeel-job`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 30000,
  });
}

export function streamLayerPlanJob(planId, { signal, onEvent } = {}) {
  return readSseStream(`/api/layer-plans/${planId}/job-stream`, {
    method: 'GET',
    signal,
    idleTimeoutMs: 45000,
    requirePlan: true,
    onEvent,
  });
}

export function cancelLayerPlanRender(planId) {
  return request(`/api/layer-plans/${planId}/cancel`, { method: 'POST', timeoutMs: 15000 });
}

export function repeelLayerStage(planId, stageIndex, payload = {}, { signal } = {}) {
  return request(`/api/layer-plans/${planId}/stages/${stageIndex}/repeel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
    timeoutMs: 120000,
  });
}

export function deleteLayerPlan(planId) {
  return request(`/api/layer-plans/${planId}`, { method: 'DELETE' });
}

// --- Unified Background Jobs API ---

export function fetchActiveJobs() {
  return request('/api/jobs', { timeoutMs: 12000 });
}

export function fetchBackgroundJob(jobId) {
  return request(`/api/jobs/${encodeURIComponent(jobId)}`, { timeoutMs: 12000 });
}

export function cancelBackgroundJob(jobId) {
  return request(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', timeoutMs: 12000 });
}

export async function fetchBackgroundJobResult(jobId, { resultType = 'json', signal } = {}) {
  const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/result`, {
    method: 'GET',
    credentials: 'same-origin',
    signal,
  });
  const requestId = res.headers.get('x-request-id') || null;
  if (!res.ok) {
    let detail = null;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data = await res.json().catch(() => null);
      if (typeof data?.detail === 'string') detail = data.detail;
    }
    throw _formatHttpError(res.status, detail, requestId);
  }
  if (resultType === 'blob') {
    const blob = await res.blob();
    return { blob, headers: res.headers };
  }
  const data = await res.json();
  return { data, headers: res.headers };
}

export function startLineDrawingJob({
  blob = null,
  sourcePath = null,
  artworkId = null,
  title = '',
  edgeThreshold = 80,
  featureFocus = 40,
  subjectPrompt = '',
  thinLines = false,
} = {}) {
  const params = new URLSearchParams({
    edge_threshold: String(edgeThreshold),
    feature_focus: String(featureFocus),
    subject_prompt: subjectPrompt,
    thin_lines: String(Boolean(thinLines)),
  });
  if (artworkId != null) params.set('artwork_id', String(artworkId));
  if (title) params.set('title', String(title));

  const fd = new FormData();
  if (sourcePath) {
    fd.append('source_path', sourcePath);
  } else if (blob) {
    const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
    fd.append('file', blob, `reference.${ext}`);
  } else {
    throw new Error('Provide an image blob or source path for line drawing.');
  }

  return request(`/api/line-drawing/jobs?${params.toString()}`, {
    method: 'POST',
    body: fd,
    timeoutMs: 30000,
  });
}

export function startPaintByNumbersJob({
  artworkBlob = null,
  sourcePath = null,
  lineDrawingBlob = null,
  lineDrawingPath = null,
  artworkId = null,
  title = '',
  numColors = 10,
  simplicity = 55,
  subjectPrompt = '',
} = {}) {
  const params = new URLSearchParams({
    num_colors: String(numColors),
    simplicity: String(simplicity),
    subject_prompt: subjectPrompt,
  });
  if (artworkId != null) params.set('artwork_id', String(artworkId));
  if (title) params.set('title', String(title));

  const fd = new FormData();
  if (sourcePath) {
    fd.append('source_path', sourcePath);
  } else if (artworkBlob) {
    const ext =
      artworkBlob.type === 'image/png' ? 'png' : artworkBlob.type === 'image/webp' ? 'webp' : 'jpg';
    fd.append('file', artworkBlob, `artwork.${ext}`);
  } else {
    throw new Error('Provide an artwork image blob or source path for Paint-by-Numbers.');
  }

  if (lineDrawingPath) {
    fd.append('line_drawing_path', lineDrawingPath);
  } else if (lineDrawingBlob) {
    fd.append('line_drawing', lineDrawingBlob, 'line-drawing.png');
  }

  return request(`/api/paint-by-numbers/jobs?${params.toString()}`, {
    method: 'POST',
    body: fd,
    timeoutMs: 30000,
  });
}

function _isTransientJobError(err) {
  if (!err) return false;
  if (err.code === 'stream_closed_early' || err.code === 'stream_idle_timeout' || err.code === 'network_error' || err.code === 'client_timeout') {
    return true;
  }
  const msg = String(err.message || '');
  return err.name === 'TypeError' || /load failed|failed to fetch|networkerror|connection/i.test(msg);
}

/**
 * Watch a server-side ComputeJob via SSE with automatic polling fallback and tab-visibility resilience.
 * Never cancels the backend job when the browser drops its socket or backgrounds the tab.
 */
export async function watchBackgroundJob(
  jobId,
  { resultType = 'json', signal, onProgress } = {}
) {
  let lastSnap = null;
  let pollTimer = null;
  let streamCtrl = null;
  let stopped = false;
  let wakeResolve = null;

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
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      wake();
    }
  };
  const onPageShow = () => wake();
  const onOnline = () => wake();
  const onExternalAbort = () => {
    stopped = true;
    streamCtrl?.abort();
    wake();
  };

  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  if (typeof window !== 'undefined') {
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onPageShow);
    window.addEventListener('online', onOnline);
  }
  if (signal) {
    if (signal.aborted) {
      const e = new Error('Detached from job watcher.');
      e.code = 'detached';
      throw e;
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const cleanup = () => {
    stopped = true;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    streamCtrl?.abort();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    if (typeof window !== 'undefined') {
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onPageShow);
      window.removeEventListener('online', onOnline);
    }
    signal?.removeEventListener('abort', onExternalAbort);
  };

  const finalizeReady = async (snap) => {
    const fetched = await fetchBackgroundJobResult(jobId, { resultType, signal });
    const headers = fetched.headers;
    const meta =
      resultType === 'blob'
        ? {
            engine: headers.get('x-line-drawing-engine') || snap?.meta?.engine || 'onnx-cpu',
            elapsedMs: Number(headers.get('x-line-drawing-elapsed-ms')) || snap?.meta?.elapsedMs || null,
            cacheHit: headers.get('x-line-drawing-cache-hit') === 'true' || Boolean(snap?.meta?.cacheHit),
            usedMask: headers.get('x-line-drawing-used-mask') === 'true' || Boolean(snap?.meta?.usedMask),
            boxes: Number(headers.get('x-line-drawing-boxes')) || snap?.meta?.boxes || 0,
          }
        : snap?.meta || {};
    return {
      job: snap,
      blob: fetched.blob || null,
      data: fetched.data || null,
      headers,
      meta,
    };
  };

  try {
    let transientFailures = 0;
    let trySse = true;

    while (!stopped) {
      if (trySse) {
        trySse = false;
        streamCtrl = new AbortController();
        try {
          const done = await readSseStream(`/api/jobs/${encodeURIComponent(jobId)}/stream`, {
            method: 'GET',
            signal: streamCtrl.signal,
            idleTimeoutMs: 45000,
            requirePlan: false,
            onEvent: (ev) => {
              if (ev.event === 'progress' || ev.event === 'heartbeat' || ev.event === 'complete') {
                lastSnap = {
                  ...(lastSnap || {}),
                  job_id: jobId,
                  progress_pct: ev.progress_pct ?? lastSnap?.progress_pct ?? 0,
                  label: ev.label || lastSnap?.label || '',
                  meta: ev.meta || lastSnap?.meta || {},
                  active: ev.event !== 'complete',
                  status: ev.event === 'complete' ? 'ready' : 'running',
                };
                onProgress?.(lastSnap, ev);
              }
            },
          });
          transientFailures = 0;
          return await finalizeReady(done || lastSnap);
        } catch (err) {
          if (stopped || signal?.aborted) {
            const e = new Error('Detached from job watcher.');
            e.code = 'detached';
            throw e;
          }
          if (err?.code === 'cancelled') throw err;
          if (err?.code && !_isTransientJobError(err) && err.code !== 'stream_closed_early') {
            throw err;
          }
          if (err?.status && err.status < 500 && err.status !== 408 && err.status !== 429) {
            throw err;
          }
          // Fall through to polling reconciliation
        } finally {
          streamCtrl = null;
        }
      }

      if (stopped) break;
      try {
        const snap = await fetchBackgroundJob(jobId);
        lastSnap = snap;
        transientFailures = 0;
        onProgress?.(snap, null);

        if (!snap.active || snap.status === 'ready' || snap.status === 'complete') {
          if (snap.status === 'cancelled') {
            const err = new Error(snap.error_detail || 'Job cancelled.');
            err.code = 'cancelled';
            throw err;
          }
          if (snap.status === 'failed' || snap.status === 'error') {
            const err = new Error(snap.error_detail || 'Background job failed.');
            err.code = snap.error_code || 'job_error';
            throw err;
          }
          return await finalizeReady(snap);
        }
      } catch (err) {
        if (err?.code === 'cancelled' || err?.code === 'job_error' || err?.status === 404 || err?.status === 401) {
          throw err;
        }
        const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (!isHidden) {
          transientFailures += 1;
          if (transientFailures >= 15) {
            throw err;
          }
        }
      }

      const waitMs =
        typeof document !== 'undefined' && document.visibilityState === 'hidden' ? 4000 : 1800;
      await sleepOrWake(waitMs);
      if (!stopped && transientFailures === 0 && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
        // Stay on lightweight polling once we fell back unless still waiting long
        trySse = false;
      }
    }

    const e = new Error('Detached from job watcher.');
    e.code = 'detached';
    throw e;
  } finally {
    cleanup();
  }
}

// --- Quick-Ingest & Apple Shortcuts Share Sheet API ---

export function fetchIngestTokenStatus() {
  return request('/api/ingest/token', { timeoutMs: 12000 });
}

export function rotateIngestToken() {
  return request('/api/ingest/token', { method: 'POST', timeoutMs: 12000 });
}

export function revokeIngestToken() {
  return request('/api/ingest/token', { method: 'DELETE', timeoutMs: 12000 });
}

export async function ingestArtworkQuick(
  blob,
  { title = '', mode = 'layers', tier = 'standard', filename = 'midjourney.png' } = {}
) {
  const qs = new URLSearchParams({
    mode,
    tier,
    title,
    reply: 'json',
  });
  const fd = new FormData();
  const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
  const safeName = filename && filename.includes('.') ? filename : `midjourney.${ext}`;
  fd.append('file', blob, safeName);
  return request(`/api/ingest/artwork?${qs.toString()}`, {
    method: 'POST',
    body: fd,
    timeoutMs: 30000,
  });
}
