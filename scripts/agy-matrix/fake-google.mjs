// A loopback stand-in for Google's OAuth token endpoint, for Antigravity CLI's Google sign-in in tests (account
// switching: tests/accounts-agy.test.ts, scripts/accounts-e2e.mjs). `agy login --status` checks a saved sign-in by
// refreshing its token (POST https://oauth2.googleapis.com/token, grant_type=refresh_token) and then names the email
// of the id_token saved with it. This server is agy's HTTPS proxy: it ends TLS for oauth2.googleapis.com with a
// throwaway CA (AGY_CA_CERT) and answers refreshes, a refresh token in `revoked` with invalid_grant; every other host
// is refused, so nothing leaves the machine. googleToken() writes a sign-in file as agy saves one (unsigned id_token,
// made-up tokens: no real credential).
import { createServer } from 'node:http';
import { TLSSocket } from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const GOOGLE_HOSTS = ['oauth2.googleapis.com'];
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');

/** The content of ~/.gemini/antigravity-cli/antigravity-oauth-token for `email` (its refresh token `refresh`). */
export function googleToken({ email, refresh = `refresh-${email}` }) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const idToken = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ email, email_verified: true, exp, iss: 'https://accounts.google.com', sub: email })}.c2ln`;
  return JSON.stringify({ token: { access_token: `access-${email}`, token_type: 'Bearer', refresh_token: refresh, expiry: new Date(exp * 1000).toISOString() },
    auth_method: 'consumer', id_token: idToken });
}

function certificates(dir) {
  const file = name => join(dir, name), openssl = (...args) => execFileSync('openssl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  writeFileSync(file('ca.ext'), 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n');
  writeFileSync(file('server.ext'), `basicConstraints=CA:FALSE\nsubjectAltName=${GOOGLE_HOSTS.map(host => `DNS:${host}`).join(',')}\nextendedKeyUsage=serverAuth\n`);
  openssl('genrsa', '-out', file('ca.key'), '2048');
  openssl('req', '-new', '-key', file('ca.key'), '-subj', '/CN=Lectern Google test CA', '-out', file('ca.csr'));
  openssl('x509', '-req', '-in', file('ca.csr'), '-signkey', file('ca.key'), '-days', '2', '-extfile', file('ca.ext'), '-out', file('ca.pem'));
  openssl('genrsa', '-out', file('server.key'), '2048');
  openssl('req', '-new', '-key', file('server.key'), '-subj', `/CN=${GOOGLE_HOSTS[0]}`, '-out', file('server.csr'));
  openssl('x509', '-req', '-in', file('server.csr'), '-CA', file('ca.pem'), '-CAkey', file('ca.key'), '-CAcreateserial', '-days', '2',
    '-extfile', file('server.ext'), '-out', file('server.pem'));
  return { ca: file('ca.pem'), key: readFileSync(file('server.key')), cert: readFileSync(file('server.pem')) };
}

/** Start the fake on 127.0.0.1. `url`: the proxy for HTTPS_PROXY; `ca`: for AGY_CA_CERT; `env`: both, for agy's
 * environment; `revoked`: refresh tokens to refuse; `refreshes`: how many were answered (no token kept); close() also
 * removes the CA. */
export function startFakeGoogle() {
  const dir = mkdtempSync(join(tmpdir(), 'lectern-google-ca-')), certs = certificates(dir);
  const revoked = new Set(), refused = [], external = [], sockets = new Set();
  let refreshes = 0;
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const body = Object.fromEntries(new URLSearchParams(Buffer.concat(parts).toString('utf8')));
    if (!(req.socket instanceof TLSSocket) || req.method !== 'POST' || !/^\/token(?:\?|$)/.test(req.url) || body.grant_type !== 'refresh_token') {
      external.push(`${req.method} ${req.headers.host ?? ''}${req.url}`);
      res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not_found"}'); return;
    }
    if (revoked.has(body.refresh_token)) {
      refused.push(new Date().toISOString());
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }));
      return;
    }
    refreshes++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ access_token: `access-${refreshes}`, expires_in: 3599, token_type: 'Bearer', scope: 'openid email' }));
  });
  server.on('connect', (req, socket) => {
    socket.on('error', () => {});
    const [host, port = '443'] = String(req.url).split(':');
    if (port !== '443' || !GOOGLE_HOSTS.includes(host)) { external.push(`CONNECT ${req.url}`); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n', () => server.emit('connection', new TLSSocket(socket, { isServer: true, key: certs.key, cert: certs.cert })));
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}`;
    resolve({
      url, ca: certs.ca, revoked, refused, external, get refreshes() { return refreshes; },
      env: { HTTPS_PROXY: url, HTTP_PROXY: url, https_proxy: url, http_proxy: url, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', AGY_CA_CERT: certs.ca },
      close: () => new Promise(done => { for (const socket of sockets) socket.destroy(); server.close(() => { rmSync(dir, { recursive: true, force: true }); done(); }); }),
    });
  }));
}
