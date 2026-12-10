const http = require('http');
const crypto = require('crypto');

function createTestServer(app) {
  const isWindows = process.platform === 'win32';
  const pipe = isWindows ? `\\\\.\\pipe\\sited_e2e_${Date.now()}_${crypto.randomBytes(4).toString('hex')}` : null;
  let server;
  let base;
  const origFetch = globalThis.fetch;

  async function serverFetch(url, options = {}) {
    const fullUrl = url.startsWith('http') ? url : (base + (url.startsWith('/') ? '' : '/') + url);
    if (!pipe) {
      return origFetch(fullUrl, options);
    }

    const u = new URL(fullUrl);
    const method = (options.method || 'GET').toUpperCase();
    const headers = { ...(options.headers || {}) };

    let bodyBuffer = null;
    if (options.body) {
      if (typeof options.body === 'string') {
        bodyBuffer = Buffer.from(options.body, 'utf8');
        if (!headers['content-type'] && !headers['Content-Type']) {
          headers['content-type'] = 'application/json';
        }
      } else if (Buffer.isBuffer(options.body)) {
        bodyBuffer = options.body;
      } else if (options.body instanceof FormData || options.body instanceof Blob) {
        const dummy = new Response(options.body);
        bodyBuffer = Buffer.from(await dummy.arrayBuffer());
        if (!headers['content-type'] && !headers['Content-Type']) {
          headers['content-type'] = dummy.headers.get('content-type');
        }
      }
      if (bodyBuffer) {
        headers['content-length'] = bodyBuffer.length;
      }
    }

    if (options.signal?.aborted) {
      const abortErr = options.signal.reason || (typeof DOMException !== 'undefined'
        ? new DOMException('The operation was aborted', 'AbortError')
        : new Error('The operation was aborted'));
      return Promise.reject(abortErr);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const abortListener = () => {
        if (settled) return;
        settled = true;
        const abortErr = options.signal?.reason || (typeof DOMException !== 'undefined'
          ? new DOMException('The operation was aborted', 'AbortError')
          : new Error('The operation was aborted'));
        req.destroy(abortErr);
        reject(abortErr);
      };

      if (options.signal) {
        options.signal.addEventListener('abort', abortListener, { once: true });
      }

      const reqOpts = {
        socketPath: pipe,
        path: u.pathname + u.search,
        method,
        headers
      };
      if (options.signal) {
        reqOpts.signal = options.signal;
      }

      const req = http.request(reqOpts, res => {
        if (options.signal) {
          options.signal.removeEventListener('abort', abortListener);
        }
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          settled = true;
          const raw = Buffer.concat(chunks);
          const rawText = raw.toString('utf8');
          resolve({
            status: res.statusCode,
            ok: res.statusCode >= 200 && res.statusCode < 300,
            headers: {
              get(h) {
                const val = res.headers[h.toLowerCase()];
                if (Array.isArray(val)) return val.join(', ');
                return val || null;
              },
              raw() {
                return res.headers;
              }
            },
            text: async () => rawText,
            json: async () => {
              try {
                return JSON.parse(rawText);
              } catch (e) {
                return null;
              }
            },
            arrayBuffer: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
            buffer: async () => raw
          });
        });
      });
      req.on('error', err => {
        if (!settled) {
          settled = true;
          if (options.signal) {
            options.signal.removeEventListener('abort', abortListener);
          }
          reject(err);
        }
      });
      if (bodyBuffer) req.write(bodyBuffer);
      req.end();
    });
  }

  function start() {
    return new Promise((resolve, reject) => {
      if (pipe) globalThis.fetch = serverFetch;
      const listenTarget = pipe || 0;
      server = app.listen(listenTarget, () => {
        base = pipe ? 'http://localhost' : `http://localhost:${server.address().port}`;
        resolve({ server, base, fetch: serverFetch });
      });
      server.on('error', reject);
    });
  }

  function close() {
    return new Promise((resolve) => {
      if (server) {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        server.close(() => {
          if (origFetch) globalThis.fetch = origFetch;
          resolve();
        });
      } else {
        if (origFetch) globalThis.fetch = origFetch;
        resolve();
      }
    });
  }

  return { start, close, fetch: serverFetch, getBase: () => base };
}

module.exports = { createTestServer };
