import http from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore, BadInput } from './db.js';
import { openAuth } from './auth.js';

const PUBLIC = join(import.meta.dirname, '../public');
const FILES = ['index.html', 'app.js', 'money.js', 'quick.js', 'style.css', 'icon.svg', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'no-cache',
};

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function body(req) {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
  let s = '';
  req.setEncoding('utf8');
  for await (const part of req) { s += part; if (s.length > 16_000) throw new HttpError(413, 'Too much data.'); }
  let v;
  try { v = JSON.parse(s); } catch { throw new HttpError(400, 'Invalid JSON.'); }
  if (!v || typeof v !== 'object') throw new HttpError(400, 'Invalid JSON.');
  return v;
}

export function createApp({ store, auth, secure }) {
  const cookieName = secure ? '__Host-budget' : 'budget';
  const cookie = (value, age) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;
  const files = Object.fromEntries(FILES.map((f) => [f === 'index.html' ? '/' : `/${f}`, { type: TYPES[extname(f)], data: readFileSync(join(PUBLIC, f)) }]));

  const routes = {
    'PUT people': (_, b) => store.savePeople(b),
    'POST categories': (_, b) => store.addCategory(b),
    'PUT categories/:id': store.editCategory,
    'DELETE categories/:id': store.removeCategory,
    'POST entries': (_, b) => store.addEntry(b),
    'PUT entries/:id': store.editEntry,
    'DELETE entries/:id': store.removeEntry,
    'POST settle': (_, b) => store.settle(b),
    'POST goals': (_, b) => store.addGoal(b),
    'PUT goals': (_, b) => store.planSaving(b),
    'PUT goals/:id': store.editGoal,
    'DELETE goals/:id': store.removeGoal,
    'POST goals/:id/deposit': store.deposit,
  };

  async function handle(req, res) {
    const path = req.url.split('?')[0];
    const json = (status, v, extra = {}) => res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra }).end(JSON.stringify(v));

    if (!path.startsWith('/api/')) {
      const f = files[path];
      if (!f || !['GET', 'HEAD'].includes(req.method)) return json(404, { error: 'Not found.' });
      return res.writeHead(200, { ...HEADERS, 'Content-Type': f.type }).end(req.method === 'HEAD' ? undefined : f.data);
    }

    const write = req.method !== 'GET';
    // Browsers always send Origin on writes; one from another site is refused.
    if (write && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw new HttpError(403, 'Wrong origin.');
    const name = path.slice(5);

    if (req.method === 'POST' && name === 'login') {
      const { password } = await body(req);
      if (typeof password !== 'string' || password.length > 500) throw new HttpError(400, 'Enter the password.');
      const r = auth.login(password, req.headers['x-real-ip'] ?? req.socket.remoteAddress);
      if (r === 'locked') throw new HttpError(429, 'Too many wrong tries. Wait 15 minutes, then try again.');
      if (r === 'wrong') throw new HttpError(401, "That password isn't right.");
      return json(200, store.state(), { 'Set-Cookie': cookie(auth.issue(), auth.maxAge) });
    }

    const token = (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    if (!auth.valid(token)) throw new HttpError(401, 'Sign in first.');
    if (req.method === 'POST' && name === 'logout') return json(200, {}, { 'Set-Cookie': cookie('', 0) });
    if (req.method === 'GET' && name === 'state') return json(200, store.state());

    let id;
    const key = `${req.method} ${name.replace(/\/([1-9]\d{0,8})(?=\/|$)/, (_, n) => { id = Number(n); return '/:id'; })}`;
    if (!Object.hasOwn(routes, key)) throw new HttpError(404, 'Not found.');
    const b = req.method === 'DELETE' ? undefined : await body(req);
    b === undefined ? routes[key](id) : routes[key](id, b);
    json(200, store.state());
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      const status = e.status ?? (e instanceof BadInput ? 400 : 500);
      if (status === 500) console.error(e);
      if (res.headersSent) return res.end();
      res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json' }).end(JSON.stringify({ error: status === 500 ? 'Something went wrong on the server.' : e.message }));
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const dir = process.env.DATA_DIR ?? join(import.meta.dirname, '../data');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const pw = join(dir, 'password.json');
  if (!existsSync(pw)) { console.error('No password yet. Run: npm run set-password'); process.exit(1); }
  const port = Number(process.env.PORT ?? 3011);
  // Set SECURE_COOKIE=1 when serving over HTTPS.
  createApp({ store: openStore(join(dir, 'budget.db')), auth: openAuth(pw), secure: process.env.SECURE_COOKIE === '1' })
    .listen(port, '127.0.0.1', () => console.log(`Budget running at http://localhost:${port}`));
}
