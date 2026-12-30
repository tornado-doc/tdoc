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
// with a sentence for a person when the server refuses.
//
// A server that keeps no doc images (an older one, one without the store, or
// a store that answers 503 while uploading): the pages are inlined instead,
// as tdoc-new --inline-images would, with a one-line notice. As they are
// when they fit one version; else, when the HTML is still what tdoc-new made,
// made again from the PDF (pdf-pages/source.json) at the resolution that
// fits; else refused with what to do. Past 50 pages (what an inlined doc
// holds), refused with --pages.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MAX_PAGES, DEFAULT_MAX_BYTES } from '../../shared/pdf-markup.mjs';

export const PAGE_REF_RE = /(["'])pdf-pages\/(p-\d{1,5}\.jpg)\1/g;
const IN_FLIGHT = 4;

export function pageRefs(html) {
  return [...new Set([...String(html).matchAll(PAGE_REF_RE)].map((m) => m[2]))];
}

export class DocAssetError extends Error {
  constructor(message, code) { super(message); this.name = 'DocAssetError'; this.code = code || 'upload_failed'; }
}

const pageFile = (dir, name) => {
  const file = path.join(dir, 'pdf-pages', name);
  if (!fs.existsSync(file)) throw new DocAssetError(`the page image ${path.join('pdf-pages', name)} is missing beside the doc; make the doc again with tdoc-new --from-pdf.`, 'missing_file');
  return file;
};

// The pages inlined (data: URIs), for a server that does not store them.
export async function inlinePageImages({ base, html, dir, log = () => {} }) {
  const names = pageRefs(html);
  const unstored = `${base} does not store page images`;
  if (names.length > MAX_PAGES) {
    throw new DocAssetError(`${unstored}, and a doc with its pages inlined holds at most ${MAX_PAGES} pages; this one has ${names.length} pages. Publish it in parts of up to ${MAX_PAGES} pages: tdoc-new --from-pdf <file> --pages 1-${MAX_PAGES} --inline-images, then the next range as a second doc.`, 'doc_assets_unavailable');
  }
  const inline = String(html).replace(PAGE_REF_RE, (m, q, name) => `${q}data:image/jpeg;base64,${fs.readFileSync(pageFile(dir, name)).toString('base64')}${q}`);
  if (Buffer.byteLength(inline) <= DEFAULT_MAX_BYTES) {
    log(`${unstored}; inlining the ${names.length} page image${names.length === 1 ? '' : 's'} into the HTML instead.`);
    return { html: inline, inlined: names.length };
  }
  // Too big as they are: made again from the PDF at a resolution that fits,
  // if the HTML is still the one tdoc-new made from it.
  // source.json is a file in the doc's folder like any other: the PDF it
  // names is read only from inside that folder; one elsewhere is named for
  // the person to confirm, never opened on the file's word.
  let source = null;
  try { source = JSON.parse(fs.readFileSync(path.join(dir, 'pdf-pages', 'source.json'), 'utf8')); } catch {}
  const same = source && typeof source.pdf === 'string' && source.pdf
    && source.sha === crypto.createHash('sha256').update(String(html)).digest('hex');
  const pdf = same ? path.resolve(dir, source.pdf) : '';
  let inside = false;
  if (pdf && fs.existsSync(pdf)) {
    const folder = fs.realpathSync(path.dirname(path.resolve(dir)));
    inside = fs.realpathSync(pdf).startsWith(folder + path.sep);
  }
  if (pdf && !inside) {
    throw new DocAssetError(`${unstored}, and these ${names.length} pages inlined come to ${(Buffer.byteLength(inline) / 1024 / 1024).toFixed(1)} MB, over the ${Math.round(DEFAULT_MAX_BYTES / 1024)} KB a version holds. The doc was made from ${pdf}${fs.existsSync(pdf) ? '' : ' (no longer there)'}, outside the doc's folder: if that is the right PDF, make the doc again inlined from it: tdoc-new --from-pdf ${JSON.stringify(pdf)} --inline-images, then publish.`, 'doc_assets_unavailable');
  }
  if (inside) {
    source.pdf = pdf;
    const { convertPdf } = await import('./pdf-to-html.mjs');
    let out;
    try { out = convertPdf(source.pdf, { title: source.title || '', pages: source.pages || '' }); } catch (error) {
      throw new DocAssetError(`${unstored}, and the pages inlined do not fit one version: ${error && error.message}`, 'doc_assets_unavailable');
    }
    log(`${unstored}; inlining the ${out.pages} pages instead, at ${out.step.dpi} dpi to fit one version.`);
    return { html: out.html, inlined: out.pages };
  }
  throw new DocAssetError(`${unstored}, and these ${names.length} pages inlined come to ${(Buffer.byteLength(inline) / 1024 / 1024).toFixed(1)} MB, over the ${Math.round(DEFAULT_MAX_BYTES / 1024)} KB a version holds. Make the doc again with tdoc-new --from-pdf <file> --inline-images (the resolution steps down to fit), then publish.`, 'doc_assets_unavailable');
}

// Stores the pages `html` names (files in `dir`/pdf-pages) for `slug` on
// `base`; returns { html, sent, kept, inlined }.
export async function storePageImages({ base, token, slug, html, dir, fetchImpl = fetch, log = () => {} }) {
  const names = pageRefs(html);
  if (!names.length) return { html, sent: 0, kept: 0, inlined: 0 };
  const auth = { Authorization: `Bearer ${token}` };
  let info;
  try {
    const r = await fetchImpl(`${base}/api/doc/asset`, { headers: auth });
    info = r.ok ? await r.json().catch(() => null) : null;
  } catch (error) {
    throw new DocAssetError(`could not reach ${base} to store the page images (${error && error.message}).`, 'network');
  }
  if (!info || info.available !== true) return { ...(await inlinePageImages({ base, html, dir, log })), sent: 0, kept: 0 };
  try {
    return { ...(await uploadPages({ base, auth, slug, html, dir, names, fetchImpl, log })), inlined: 0 };
  } catch (error) {
    // The store went away part way (503): inline instead.
    if (error && error.code === 'doc_assets_unavailable') return { ...(await inlinePageImages({ base, html, dir, log })), sent: 0, kept: 0 };
    throw error;
  }
}

async function uploadPages({ base, auth, slug, html, dir, names, fetchImpl, log }) {
  const urls = new Map();
  let sent = 0, kept = 0;
  const one = async (name) => {
    const bytes = fs.readFileSync(pageFile(dir, name));
    const stored = `/d/${slug}/assets/${crypto.createHash('sha256').update(bytes).digest('hex')}.jpg`;
    const head = await fetchImpl(`${base}${stored}`, { method: 'HEAD', headers: auth }).catch(() => null);
    if (head && head.status === 200) { urls.set(name, stored); kept++; return; }
    let r, body;
    // 409 doc_asset_busy: the same image from an older upload is being
    // cleaned up just now; it is free again in a moment.
    for (let attempt = 0; ; attempt++) {
      r = await fetchImpl(`${base}/api/doc/asset?slug=${encodeURIComponent(slug)}`, {
        method: 'PUT', headers: { ...auth, 'Content-Type': 'image/jpeg' }, body: bytes,
      });
      body = await r.json().catch(() => null);
      if (!(r.status === 409 && body && body.error === 'doc_asset_busy' && attempt < 4)) break;
      await new Promise((done) => setTimeout(done, 15000));
    }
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
    if (r.inlined) process.stdout.write(`${r.inlined} page image${r.inlined === 1 ? '' : 's'} inlined (this server does not store them)\n`);
    else if (r.sent || r.kept) process.stdout.write(`${r.sent} page image${r.sent === 1 ? '' : 's'} stored${r.kept ? `, ${r.kept} already there` : ''}\n`);
  } catch (error) {
    fail(error && error.name === 'DocAssetError' ? error.message : `page images not stored: ${error && error.message}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) main(process.argv.slice(2));
