import { cacheClear } from './lib/offlineCache.js';

async function request(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    credentials: 'include',
    // Plan-Schema-Stand dieses Clients: Server lehnt sonst v1-Schreibzugriffe über v2-Pläne ab.
    headers: { 'X-Plan-Schema': '2', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...options,
  });

  if (res.status === 204) return null;

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // Nicht mehr eingeloggt: gecachte Daten dürfen nicht stehen bleiben.
    if (res.status === 401) cacheClear();
    const error = new Error(data?.error || 'request failed');
    error.status = res.status;
    error.details = data?.details;
    error.data = data;
    throw error;
  }
  return data;
}

export const api = {
  get: (path) => request(path),
  post: (path, body) => request(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
  put: (path, body) => request(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined }),
  delete: (path, body) => request(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined }),
};
