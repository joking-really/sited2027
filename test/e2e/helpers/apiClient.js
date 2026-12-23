// Test HTTP client helper for E2E suites.
// Changes: Moved loginAs non-JSON response handling natively into helper instead of monkey-patching production lib/auth.js.
class ApiClient {
  constructor(baseUrl, options = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.cookie = options.cookie || null;
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.user = options.user || null;
    this.defaultHeaders = options.headers || {};
    this.createdAsAnonymous = Boolean(options.createdAsAnonymous);
  }

  async request(method, endpoint, { body, headers = {}, raw = false } = {}) {
    const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    const url = `${this.baseUrl}${cleanEndpoint}`;
    const reqHeaders = { ...this.defaultHeaders, ...headers };

    if (this.cookie && !reqHeaders['cookie']) {
      reqHeaders['cookie'] = this.cookie;
    }

    let payload = body;
    if (
      body &&
      !(typeof FormData !== 'undefined' && body instanceof FormData) &&
      !(typeof Blob !== 'undefined' && body instanceof Blob) &&
      !Buffer.isBuffer(body) &&
      typeof body === 'object'
    ) {
      if (!reqHeaders['content-type'] && !reqHeaders['Content-Type']) {
        reqHeaders['content-type'] = 'application/json';
      }
      payload = JSON.stringify(body);
    }

    const res = await this.fetchFn(url, { method, headers: reqHeaders, body: payload });

    const setCookie = res.headers.get('set-cookie');
    if (setCookie && !(this.createdAsAnonymous && cleanEndpoint.includes('/register'))) {
      const parts = String(setCookie).split(';');
      if (parts[0]) {
        this.cookie = parts[0].trim();
      }
    }

    if (raw) return res;

    let data = null;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      data = await res.json().catch(() => null);
    } else {
      data = await res.text().catch(() => null);
    }

    return {
      status: res.status,
      ok: res.ok,
      headers: res.headers,
      body: data,
      cookie: this.cookie
    };
  }

  get(endpoint, options = {}) {
    return this.request('GET', endpoint, options);
  }

  post(endpoint, body = null, options = {}) {
    return this.request('POST', endpoint, { ...options, body });
  }

  put(endpoint, body = null, options = {}) {
    return this.request('PUT', endpoint, { ...options, body });
  }

  delete(endpoint, options = {}) {
    return this.request('DELETE', endpoint, options);
  }

  async postMultipart(endpoint, fields = {}, files = {}, options = {}) {
    const form = new FormData();

    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== null) {
        if (Array.isArray(value)) {
          for (const item of value) {
            form.append(key, String(item));
          }
        } else {
          form.append(key, String(value));
        }
      }
    }

    for (const [key, fileSpec] of Object.entries(files)) {
      if (fileSpec) {
        if (Array.isArray(fileSpec)) {
          const [data, filename, mimeType] = fileSpec;
          const blob = (typeof Blob !== 'undefined' && data instanceof Blob)
            ? data
            : new Blob([data], { type: mimeType || 'application/octet-stream' });
          form.append(key, blob, filename || 'file');
        } else if (fileSpec && fileSpec.buffer) {
          const blob = new Blob([fileSpec.buffer], { type: fileSpec.type || 'application/octet-stream' });
          form.append(key, blob, fileSpec.name || 'file');
        } else {
          form.append(key, fileSpec);
        }
      }
    }

    return this.post(endpoint, form, options);
  }

  static asAnonymous(baseUrl, fetchFn) {
    return new ApiClient(baseUrl, { fetchFn, createdAsAnonymous: true });
  }

  static async createForRole(baseUrl, role, credentials, fetchFn) {
    const client = new ApiClient(baseUrl, { fetchFn });
    if (role === 'anonymous') return client;

    const res = await client.post('/api/auth/login', credentials);
    if (!res.ok) {
      throw new Error(`Failed to login as ${role}: ${res.body?.error || res.status}`);
    }
    client.user = res.body?.user || res.body;
    return client;
  }

  static async asAdmin(baseUrl, fetchFn) {
    const password = process.env.ADMIN_PASSWORD || 'cited-admin-2027';
    return this.createForRole(baseUrl, 'admin', { username: 'admin', password, role: 'admin' }, fetchFn);
  }

  static async asTrackChair(baseUrl, username = 'chair_ai', fetchFn) {
    return this.createForRole(baseUrl, 'track_chair', { username, password: 'chair-pass-27', role: 'track_chair' }, fetchFn);
  }

  static async asReviewer(baseUrl, username = 'reviewer1', fetchFn) {
    const password = username === 'reviewer2' ? 'review-two-27' : 'review-one-27';
    return this.createForRole(baseUrl, 'reviewer', { username, password, role: 'reviewer' }, fetchFn);
  }

  static async asAuthor(baseUrl, username = 'author1', fetchFn) {
    return this.createForRole(baseUrl, 'author', { username, password: 'author-pass-27', role: 'author' }, fetchFn);
  }
}

module.exports = { ApiClient };
