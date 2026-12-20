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
