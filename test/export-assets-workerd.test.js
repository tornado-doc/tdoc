// A downloaded PDF doc on the real runtime: the deploy bundle in workerd,
// with the SQLite-backed ledger (CommentsStore) and the real upload and
// publish routes. /export streams the doc's page images into the file as
// data: URIs (ReadableStream pull, R2 reads a few ahead), byte for byte; a
// reader who may not read the doc gets nothing. KV and R2 are in-memory
// fakes inside the isolate.
//
// Run with: node test/export-assets-workerd.test.js   (part of npm run test:workerd)
require('./helpers/temp-dirs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');

(async () => {
  const root = path.join(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdoc-export-workerd-'));
  const binary = path.join(root, 'node_modules', '.bin', 'workerd');
  assert.ok(fs.existsSync(binary), 'workerd devDependency is required');
  execFileSync(process.execPath, [path.join(root, 'bin', 'tdoc-bundle')], { env: { ...process.env, OUT_DIR: dir }, stdio: 'pipe' });
  const previewDir = path.join(root, 'server', 'preview');
  for (const name of ['resvg.wasm', 'NotoSansSC-Regular.ttf', 'NotoSansSC-Bold.ttf']) {
    fs.copyFileSync(path.join(previewDir, name), path.join(dir, name));
  }
  fs.mkdirSync(path.join(dir, 'do'));
  fs.writeFileSync(path.join(dir, 'worker.mjs'), `import worker, { CommentsStore } from './_worker.bundled.js';
class KV {
  constructor() { this.map = new Map(); this.meta = new Map(); }
  async get(k) { return this.map.has(k) ? this.map.get(k) : null; }
  async getWithMetadata(k) { return { value: this.map.has(k) ? this.map.get(k) : null, metadata: this.meta.get(k) ?? null }; }
  async put(k, v, o) { this.map.set(k, String(v)); if (o && o.metadata !== undefined) this.meta.set(k, o.metadata); else this.meta.delete(k); }
  async delete(k) { this.map.delete(k); this.meta.delete(k); }
  async list({ prefix = '' } = {}) { return { keys: [...this.map.keys()].filter((k) => k.startsWith(prefix)).map((name) => (this.meta.has(name) ? { name, metadata: this.meta.get(name) } : { name })), list_complete: true }; }
}
class R2 {
  constructor() { this.map = new Map(); }
  async put(k, v) { this.map.set(k, typeof v === 'string' ? v : new Uint8Array(v instanceof ArrayBuffer ? v : v.buffer || v)); }
  async get(k) { if (!this.map.has(k)) return null; const v = this.map.get(k); return { text: async () => (typeof v === 'string' ? v : new TextDecoder().decode(v)), arrayBuffer: async () => (typeof v === 'string' ? new TextEncoder().encode(v).buffer : v.buffer), size: v.length }; }
  async head(k) { return this.map.has(k) ? { size: this.map.get(k).length } : null; }
  async delete(k) { for (const key of Array.isArray(k) ? k : [k]) this.map.delete(key); }
  async list({ prefix = '' } = {}) { return { objects: [...this.map.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }; }
}
const fake = globalThis.__tdocFake || (globalThis.__tdocFake = { META: new KV(), DOCS: new R2() });
const envFor = (env) => ({ META: fake.META, DOCS: fake.DOCS, COMMENTS: env.COMMENTS, TDOC_HOSTED_REGISTRATION: '1', TDOC_SEARCH_CACHE_MS: '0', TDOC_EMAIL_ALIAS_SECRET: 'x' });
export class TestStore extends CommentsStore { constructor(state, env) { super(state, envFor(env)); } }
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === '/__seed-session') {
      const { id, login } = await req.json();
      await fake.META.put('session:' + id, JSON.stringify({ login, name: login, avatar_url: '', created: new Date().toISOString() }));
      return new Response('ok');
    }
    return worker.fetch(req, envFor(env), ctx);
  },
};
`);
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  fs.writeFileSync(path.join(dir, 'config.capnp'), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (services = [(name = "main", worker = .w), (name = "do-disk", disk = (path = ${JSON.stringify(path.join(dir, 'do'))}, writable = true))], sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "main")]);
const w :Workerd.Worker = (modules = [(name = "worker", esModule = embed "worker.mjs"), (name = "_worker.bundled.js", esModule = embed "_worker.bundled.js"), (name = "resvg.wasm", wasm = embed "resvg.wasm"), (name = "NotoSansSC-Regular.ttf", data = embed "NotoSansSC-Regular.ttf"), (name = "NotoSansSC-Bold.ttf", data = embed "NotoSansSC-Bold.ttf")], compatibilityDate = "2025-01-01", durableObjectNamespaces = [(className = "TestStore", uniqueKey = "tdoc-search-test", enableSql = true)], durableObjectStorage = (localDisk = "do-disk"), bindings = [(name = "COMMENTS", durableObjectNamespace = "TestStore")]);
`);
  const child = spawn(binary, ['serve', 'config.capnp', '--experimental'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const base = `http://127.0.0.1:${port}`;
  // workerd sees plain http; the worker's cookie and origin checks expect
  // tdoc.dev, so every request names it.
  const call = async (pathname, { method = 'GET', cookie = '', token = '', body } = {}) => {
    const r = await fetch(base + pathname, {
      method,
      headers: {
        Host: 'tdoc.dev', 'X-Forwarded-Proto': 'https',
        ...(cookie ? { Cookie: cookie } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body && !(body instanceof Uint8Array) ? { 'Content-Type': 'application/json' } : {}),
        ...(body instanceof Uint8Array ? { 'Content-Type': 'image/jpeg' } : {}),
      },
      body: body instanceof Uint8Array ? body : (body ? JSON.stringify(body) : undefined),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, text, body: json, headers: r.headers };
  };
  try {
    for (let i = 0; i < 50; i++) {
      try { await fetch(base + '/__ping'); break; } catch { await new Promise((resolve) => setTimeout(resolve, 100)); }
    }
    const person = async (login) => {
      const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
      await fetch(base + '/__seed-session', { method: 'POST', body: JSON.stringify({ id, login }) });
      const cookie = `tdoc_sid=${id}`;
      const minted = await call('/api/hosted/token', { method: 'POST', cookie, body: { label: login } });
      assert.equal(minted.status, 200, `token for ${login}: ${minted.text} ${stderr}`);
      return { cookie, token: minted.body.token };
    };

    const alice = await person('alice');
    const eve = await person('eve');
    const nodeCrypto = require('node:crypto');
    const N = 40, SIZE = 400 * 1024;
    const urls = [], blobs = [];
    for (let i = 0; i < N; i++) {
      const b = nodeCrypto.randomBytes(SIZE);
      b.set([0xff, 0xd8, 0xff, 0xe0], 0);
      blobs.push(b);
      const r = await call('/api/doc/asset?slug=big-pdf', { method: 'PUT', token: alice.token, body: new Uint8Array(b) });
      assert.equal(r.status, 200, `asset ${i}: ${r.text}`);
      urls.push(r.body.url);
    }
    const html = `<!doctype html><html><head><title>Big</title></head><body><main class="tdoc-pdf">${urls.map((u, i) => `<section><img src="${u}" alt="Page ${i + 1}"></section>`).join('\n')}</main></body></html>`;
    const pub = await call('/api/upload', { method: 'POST', token: alice.token, body: { slug: 'big-pdf', version: 1, html, meta: { title: 'Big', access: { visibility: 'private' } } } });
    assert.equal(pub.status, 200, `publish: ${pub.text}`);
    const t0 = Date.now();
    const exp = await call('/d/big-pdf/v/1/export', { cookie: alice.cookie });
    const ms = Date.now() - t0;
    assert.equal(exp.status, 200, exp.text.slice(0, 300) + stderr);
    assert.equal(exp.headers.get('x-tdoc-export-images'), 'inline');
    const uris = [...exp.text.matchAll(/src="data:image\/jpeg;base64,([A-Za-z0-9+/=]+)"/g)].map((m) => m[1]);
    assert.equal(uris.length, N);
    uris.forEach((u, i) => assert.ok(Buffer.from(u, 'base64').equals(blobs[i]), `page ${i + 1} bytes`));
    assert.ok(!exp.text.includes('?k=') && !exp.text.includes('/d/big-pdf/assets/'));
    console.log(`  ✓ workerd: ${N} pages (${(N * SIZE / 1048576).toFixed(1)} MB) inlined and byte-identical; file ${(exp.text.length / 1048576).toFixed(1)} MB in ${ms} ms`);
    for (const o of [{}, { cookie: eve.cookie }]) {
      const denied = await call('/d/big-pdf/v/1/export', o);
      assert.ok([401, 403, 404].includes(denied.status) && !denied.text.includes('base64,'), `denied ${denied.status}`);
    }
    console.log('  ✓ workerd: logged out and another account get no download');
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
