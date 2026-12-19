'use strict';

// Reverse proxy for a Wachtwerk instance mounted under a URL prefix.
//
// The Wachtwerk app serves absolute paths (/api/..., /styles.css, /app, ...).
// Behind https://host/apleona/ this proxy strips the prefix for the request,
// injects an X-Forwarded-Prefix header and rewrites absolute references in
// HTML/JS/CSS responses back to the prefix, so the app itself needs no
// sub-path support.
//
//   NODE_ENV=development UPSTREAM_PORT=8096 URL_PREFIX=/apleona node scripts/prefix-proxy.js
//
// It binds to 127.0.0.1 only; nginx terminates TLS and forwards to it.

const http = require('http');

const UPSTREAM_HOST = process.env.UPSTREAM_HOST || '127.0.0.1';
const UPSTREAM_PORT = Number(process.env.UPSTREAM_PORT || 8096);
const PORT = Number(process.env.PREFIX_PROXY_PORT || 8097);
const HOST = process.env.PREFIX_PROXY_HOST || '127.0.0.1';
const rawPrefix = String(process.env.URL_PREFIX || '/apleona').trim();
const PREFIX = ('/' + rawPrefix.replace(/^\/+|\/+$/g, '')).toLowerCase() === '/'
  ? ''
  : '/' + rawPrefix.replace(/^\/+|\/+$/g, '');
const prefixPattern = PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Absolute references the app emits: attributes and JS fetch/location strings.
const REWRITE = new RegExp(`(href|src|action)=(["'])\\/(?!\\/|${prefixPattern.slice(1)})([^"']*)`, 'g');
const REWRITE_JS = new RegExp(`(["'\`])\\/(?!\\/|${prefixPattern.slice(1)})(api\\/|app\\b|main-app\\.js|styles\\.css|login\\.js|favicon|fonts\\/|legal-content)`, 'g');

function rewriteBody(buffer, contentType) {
  if (!PREFIX) return buffer;
  const type = String(contentType || '').toLowerCase();
  const isText = type.includes('text/html') || type.includes('javascript') || type.includes('text/css') ||
    type.includes('application/json') || type.includes('text/plain');
  if (!isText) return buffer;
  let text = buffer.toString('utf8');
  text = text.replace(REWRITE, `$1=$2${PREFIX}/$3`);
  text = text.replace(REWRITE_JS, `$1${PREFIX}/$2`);
  return Buffer.from(text, 'utf8');
}

const server = http.createServer((req, res) => {
  const originalUrl = req.url || '/';
  const [rawPath, rawQuery] = originalUrl.split('?');
  const path = decodeURIComponent(rawPath || '/');
  const hasPrefix = PREFIX && (path === PREFIX || path.startsWith(PREFIX + '/'));
  if (PREFIX && !hasPrefix) {
    res.writeHead(302, { Location: `${PREFIX}/` });
    return res.end();
  }
  let upstreamPath = PREFIX ? (path.slice(PREFIX.length) || '/') : path;
  if (!upstreamPath.startsWith('/')) upstreamPath = '/' + upstreamPath;
  const upstreamUrl = upstreamPath + (rawQuery ? `?${rawQuery}` : '');

  const headers = { ...req.headers, host: `${UPSTREAM_HOST}:${UPSTREAM_PORT}` };
  headers['x-forwarded-prefix'] = PREFIX;
  headers['x-forwarded-host'] = req.headers.host || '';
  headers['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || 'https';

  const upstream = http.request(
    { host: UPSTREAM_HOST, port: UPSTREAM_PORT, method: req.method, path: upstreamUrl, headers },
    (upstreamRes) => {
      const responseHeaders = { ...upstreamRes.headers };
      const location = responseHeaders.location;
      if (location && PREFIX && location.startsWith('/') && !location.startsWith('//')) {
        responseHeaders.location = `${PREFIX}${location}`;
      }
      const chunks = [];
      upstreamRes.on('data', (chunk) => chunks.push(chunk));
      upstreamRes.on('end', () => {
        const body = rewriteBody(Buffer.concat(chunks), upstreamRes.headers['content-type']);
        delete responseHeaders['content-length'];
        delete responseHeaders['transfer-encoding'];
        responseHeaders['content-length'] = Buffer.byteLength(body);
        res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
        res.end(body);
      });
    }
  );
  upstream.on('error', (error) => {
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`Upstream nicht erreichbar: ${error.message}`);
  });
  req.pipe(upstream);
});

server.listen(PORT, HOST, () => {
  console.log(`Prefix-Proxy ${HOST}:${PORT} -> ${UPSTREAM_HOST}:${UPSTREAM_PORT} unter ${PREFIX || '/'}`);
});
