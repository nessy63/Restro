// API client — all data now lives on the server (PostgreSQL).
// Sessions are HttpOnly cookies; the browser never sees tokens or hashes.
// Format an amount in Nepalese Rupees (Rs.), e.g. Rs. 1,250
function formatPrice(value) {
  const n = Number(value || 0);
  return 'Rs. ' + n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

const Api = {
  async request(path, opts = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    let data = null;
    try { data = await res.json(); } catch (_) { data = { success: false, message: 'Server returned an invalid response.' }; }
    if (!res.ok && !data.success) {
      // normalize error shape for callers
      if (!data.message) data.message = `Request failed (${res.status}).`;
    }
    return { ok: res.ok, status: res.status, data };
  },
  get(p) { return this.request(p, { method: 'GET' }); },
  post(p, body) { return this.request(p, { method: 'POST', body: JSON.stringify(body || {}) }); },
  put(p, body) { return this.request(p, { method: 'PUT', body: JSON.stringify(body || {}) }); },
  patch(p, body) { return this.request(p, { method: 'PATCH', body: JSON.stringify(body || {}) }); },
  del(p) { return this.request(p, { method: 'DELETE' }); },
};
