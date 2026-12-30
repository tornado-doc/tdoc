#!/usr/bin/env node
// tdoc-publish's half of doc images (worker "doc assets"): a version made by
// tdoc-new --from-pdf names its page images as pdf-pages/p-<n>.jpg, files
// beside its index.html. Before the HTML is published, each one is stored
// with the doc (PUT /api/doc/asset?slug=, the account token) and the HTML
// sent names it where the server keeps it, /d/<slug>/assets/<sha256>.jpg.
// An image the doc already stores (HEAD answers 200) is not sent again, so a
// republish costs one small request a page. The local file is left as it is
// (the local server shows the pages from pdf-pages/).
//
//   TDOC_ASSET_TOKEN=<token> node bin/lib/doc-assets.mjs --base <url> --slug <slug> --html <index.html> --out <file>
//
// Writes the HTML to --out and prints how many images were sent; exits 1
// with a sentence for a person when the server refuses (a server that keeps
// no doc images says so: republish with tdoc-new --from-pdf --inline-images).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const PAGE_REF_RE = /(["'])pdf-pages\/(p-\d{1,5}\.jpg)\1/g;
const IN_FLIGHT = 4;

export function pageRefs(html) {
  return [...new Set([...String(html).matchAll(PAGE_REF_RE)].map((m) => m[2]))];
}

export class DocAssetError extends Error {
  constructor(message, code) { super(message); this.name = 'DocAssetError'; this.code = code || 'upload_failed'; }
}

// Stores the pages `html` names (files in `dir`/pdf-pages) for `slug` on
// `base`; returns { html, sent, kept }.
export async function storePageImages({ base, token, slug, html, dir, fetchImpl = fetch, log = () => {} }) {
  const names = pageRefs(html);
  if (!names.length) return { html, sent: 0, kept: 0 };
  const auth = { Authorization: `Bearer ${token}` };
  const info = await fetchImpl(`${base}/api/doc/asset`, { headers: auth }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!info || info.available !== true) {
    throw new DocAssetError(`${base} does not store doc images, so this PDF's pages cannot be published as files. Make the doc again with tdoc-new --from-pdf <file> --inline-images (up to 50 pages, inlined), then publish.`, 'doc_assets_unavailable');
  }
  const urls = new Map();
  let sent = 0, kept = 0;
  const one = async (name) => {
    const file = path.join(dir, 'pdf-pages', name);
    if (!fs.existsSync(file)) throw new DocAssetError(`the page image ${path.join('pdf-pages', name)} is missing beside the doc; make the doc again with tdoc-new --from-pdf.`, 'missing_file');
    const bytes = fs.readFileSync(file);
    const stored = `/d/${slug}/assets/${crypto.createHash('sha256').update(bytes).digest('hex')}.jpg`;
    const head = await fetchImpl(`${base}${stored}`, { method: 'HEAD', headers: auth }).catch(() => null);
    if (head && head.status === 200) { urls.set(name, stored); kept++; return; }
    const r = await fetchImpl(`${base}/api/doc/asset?slug=${encodeURIComponent(slug)}`, {
      method: 'PUT', headers: { ...auth, 'Content-Type': 'image/jpeg' }, body: bytes,
    });
    const body = await r.json().catch(() => null);
    if (!r.ok || !body || !body.url) {
      throw new DocAssetError(`page image ${name} was not stored (${r.status}${body && body.error ? ` ${body.error}` : ''})${body && body.message ? `: ${body.message}` : '.'}`, (body && body.error) || 'upload_failed');
    }
    urls.set(name, body.url);
    sent++;
    if ((sent + kept) % 25 === 0) log(`${sent + kept} of ${names.length} page images`);
  };
  for (let i = 0; i < names.length; i += IN_FLIGHT) await Promise.all(names.slice(i, i + IN_FLIGHT).map(one));
  const out = String(html).replace(PAGE_REF_RE, (m, q, name) => `${q}${urls.get(name)}${q}`);
  return { html: out, sent, kept };
}

async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i === -1 ? '' : argv[i + 1] || ''; };
  const base = arg('--base').replace(/\/+$/, '');
  const slug = arg('--slug');
  const htmlPath = arg('--html');
  const out = arg('--out');
  const token = process.env.TDOC_ASSET_TOKEN || '';
  const fail = (message) => { process.stderr.write(`[tdoc] ${message}\n`); process.exit(1); };
  if (!base || !slug || !htmlPath || !out) fail('doc-assets: --base, --slug, --html and --out are required');
  if (!token) fail('doc-assets: no account token (TDOC_ASSET_TOKEN)');
  try {
    const r = await storePageImages({
      base, token, slug, html: fs.readFileSync(htmlPath, 'utf8'), dir: path.dirname(htmlPath),
      log: (m) => process.stderr.write(`[tdoc] ${m}\n`),
    });
    fs.writeFileSync(out, r.html);
    if (r.sent || r.kept) process.stdout.write(`${r.sent} page image${r.sent === 1 ? '' : 's'} stored${r.kept ? `, ${r.kept} already there` : ''}\n`);
  } catch (error) {
    fail(error && error.name === 'DocAssetError' ? error.message : `page images not stored: ${error && error.message}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) main(process.argv.slice(2));
