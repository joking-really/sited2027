const http = require('http');
const crypto = require('crypto');

function setupTestServer(app) {
  const isWindows = process.platform === 'win32';
  const pipe = isWindows ? `\\\\.\\pipe\\sited_test_${Date.now()}_${crypto.randomBytes(4).toString('hex')}` : null;
  let server;
  let base;
  const origFetch = globalThis.fetch;

  async function testFetch(url, options = {}) {
    if (!pipe) return origFetch(url, options);
    const u = new URL(url, base);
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

    return new Promise((resolve, reject) => {
      const req = http.request({
        socketPath: pipe,
        path: u.pathname + u.search,
        method,
        headers
      }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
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
              }
            },
            text: async () => rawText,
            json: async () => JSON.parse(rawText),
            arrayBuffer: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
          });
        });
      });
      req.on('error', reject);
      if (bodyBuffer) req.write(bodyBuffer);
      req.end();
    });
  }

  function start() {
    return new Promise((resolve, reject) => {
      if (pipe) globalThis.fetch = testFetch;
      const listenTarget = pipe || 0;
      server = app.listen(listenTarget, () => {
        base = pipe ? 'http://localhost' : `http://localhost:${server.address().port}`;
        resolve({ server, base });
      });
      server.on('error', reject);
    });
  }

  function close() {
    if (server) server.close();
    if (origFetch) globalThis.fetch = origFetch;
  }

  return { start, close, testFetch, getBase: () => base };
}

module.exports = { setupTestServer };

