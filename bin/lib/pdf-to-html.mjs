#!/usr/bin/env node
// tdoc-new --from-pdf: a PDF -> the HTML of a doc on stdout. Each page is a
// <section class="tdoc-pdf-page" data-tdoc-pdf-page="N"> holding the page as
// an image and, over it, the page's words as transparent text placed where
// the PDF has them, so a reader selects and comments on the page as in a PDF
// viewer and the comment anchors by quote like any other text. The server
// reads the section back to tell an agent which page a comment is on.
//
// Poppler does the reading (pdftoppm renders, pdftotext -bbox-layout gives
// the words and their boxes); nothing is uploaded from here.
//
// With --assets-dir (tdoc-new's default) each page is a JPEG file in that
// directory, named in the HTML as pdf-pages/p-<n>.jpg; tdoc-new puts the
// directory beside the version, the local server shows it, and tdoc-publish
// uploads the files as the doc's stored images (worker "doc assets") and
// publishes the HTML naming them there. The version then holds only the
// words: up to 300 pages, at up to 150 dpi.
//
// Without it (--inline-images in tdoc-new) the images are inlined (data:
// URIs), because a version is one self-contained HTML file of at most 2 MB:
// the resolution and JPEG quality step down until the pages fit, and a PDF
// that does not fit even at the lowest step is refused with what to do
// instead (--pages).
//
//   node bin/lib/pdf-to-html.mjs [--title T] [--pages A-B] [--max-bytes N] [--assets-dir D] [--quiet] <file.pdf>
//
// Warnings go to stderr; a refusal exits 1 with a message for a person.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  MAX_PAGES, DEFAULT_MAX_BYTES, RENDER_STEPS, PdfImportError, escapeHtml, textEms,
  pageSection, PDF_CSS, documentHtml, textLayerWarnings, countWords,
  MAX_PAGES_STORED, STORE_RENDER_STEPS, STORE_FILE_MAX, STORE_MAX_BYTES, storePageBudget, STORED_PATH_SAMPLE,
} from '../../shared/pdf-markup.mjs';

// The markup (and the limits) live in shared/pdf-markup.mjs, which the
// browser's PDF import writes through too; re-exported for callers here.
export { MAX_PAGES, DEFAULT_MAX_BYTES, RENDER_STEPS, PdfImportError, escapeHtml, textEms, pageSection, PDF_CSS, documentHtml };

const POPPLER_HINT = 'it needs poppler: `brew install poppler` (macOS) or `apt-get install poppler-utils` (Linux)';

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { maxBuffer: 256 * 1024 * 1024, ...opts });
  if (r.error && r.error.code === 'ENOENT') throw new PdfImportError(`${cmd} not found; ${POPPLER_HINT}.`);
  if (r.status !== 0) {
    const err = String(r.stderr || '').trim().split('\n').slice(-2).join(' ');
    throw new PdfImportError(`${cmd} could not read the PDF${err ? `: ${err}` : ''}.`);
  }
  return r.stdout;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXml(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch { return m; }
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// pdftotext -bbox-layout output -> [{ width, height, lines: [{ x0, y0, x1, y1, text }] }]
// in PDF points. Only the tags poppler writes are read, one pass each.
export function parseBboxLayout(xml) {
  const pages = [];
  const pageRe = /<page\s+width="([\d.]+)"\s+height="([\d.]+)"\s*>([\s\S]*?)<\/page>/g;
  for (let m; (m = pageRe.exec(xml));) {
    const page = { width: Number(m[1]), height: Number(m[2]), lines: [] };
    const lineRe = /<line\s+xMin="([\d.-]+)"\s+yMin="([\d.-]+)"\s+xMax="([\d.-]+)"\s+yMax="([\d.-]+)"\s*>([\s\S]*?)<\/line>/g;
    for (let l; (l = lineRe.exec(m[3]));) {
      const words = [];
      const wordRe = /<word\b[^>]*>([\s\S]*?)<\/word>/g;
      for (let w; (w = wordRe.exec(l[5]));) {
        const t = decodeXml(w[1]).replace(/\s+/g, ' ').trim();
        if (t) words.push(t);
      }
      if (!words.length) continue;
      page.lines.push({ x0: Number(l[1]), y0: Number(l[2]), x1: Number(l[3]), y1: Number(l[4]), text: words.join(' ') });
    }
    pages.push(page);
  }
  // Pages with no text at all come out self-closed or empty.
  return pages;
}

export function parsePageRange(spec, count) {
  if (!spec) return { first: 1, last: count };
  const m = /^\s*(\d+)\s*(?:-\s*(\d+)?\s*)?$/.exec(String(spec));
  if (!m) throw new PdfImportError(`--pages takes a page or a range like 1-20 (got "${spec}").`);
  const first = Number(m[1]);
  const last = m[2] ? Number(m[2]) : (/-/.test(spec) ? count : first);
  if (first < 1 || last < first || first > count) throw new PdfImportError(`--pages ${spec}: the PDF has ${count} page${count === 1 ? '' : 's'}.`);
  return { first, last: Math.min(last, count) };
}

// Where tdoc-new puts the page files, relative to the version's index.html.
export const PAGES_DIR = 'pdf-pages';

function renderPages(file, range, step, dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  run('pdftoppm', ['-r', String(step.dpi), '-jpeg', '-jpegopt', `quality=${step.quality},optimize=y`, '-f', String(range.first), '-l', String(range.last), path.resolve(file), path.join(dir, 'p')]);
  // pdftoppm pads the page number to the width of the last one: p-1, p-01, p-001.
  const out = new Map();
  for (const name of fs.readdirSync(dir)) {
    const m = /^p-0*(\d+)\.jpg$/.exec(name);
    if (m) out.set(Number(m[1]), path.join(dir, name));
  }
  return out;
}

// The whole conversion. Returns { html, pages, words, step, warnings, bytes }
// (and `stored: true`, `images: [file]` with `assetsDir`).
export function convertPdf(file, { title = '', pages: pageSpec = '', maxBytes = DEFAULT_MAX_BYTES, maxPages, assetsDir = '' } = {}) {
  if (!maxPages) maxPages = assetsDir ? MAX_PAGES_STORED : MAX_PAGES;
  if (!fs.existsSync(file)) throw new PdfImportError(`file not found: ${file}`);
  const head = Buffer.alloc(5);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, 5, 0); } finally { fs.closeSync(fd); }
  if (head.toString('latin1') !== '%PDF-') throw new PdfImportError(`${path.basename(file)} is not a PDF.`);

  const layout = parseBboxLayout(run('pdftotext', ['-bbox-layout', '-enc', 'UTF-8', path.resolve(file), '-']).toString('utf8'));
  if (!layout.length) throw new PdfImportError(`${path.basename(file)} has no pages poppler can read.`);
  const range = parsePageRange(pageSpec, layout.length);
  const count = range.last - range.first + 1;
  if (count > maxPages) {
    throw new PdfImportError(`${path.basename(file)} has ${count} pages${pageSpec ? ' in that range' : ''}; one doc takes up to ${maxPages}. Publish part of it with --pages (e.g. --pages ${range.first}-${range.first + maxPages - 1}), and the rest as a second doc.`);
  }
  const chosen = layout.slice(range.first - 1, range.last);
  const words = countWords(chosen);
  const warnings = textLayerWarnings(chosen, range.first);

  const docTitle = title || path.basename(file).replace(/\.pdf$/i, '');
  if (assetsDir) return storedPdf(file, { range, chosen, count, words, warnings, docTitle, maxBytes, assetsDir, pageSpec });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdoc-pdf-'));
  try {
    let lastBytes = 0;
    for (const step of RENDER_STEPS) {
      const images = renderPages(file, range, step, path.join(tmp, 'img'));
      const sections = [];
      for (let i = 0; i < chosen.length; i++) {
        const n = range.first + i;
        const img = images.get(n);
        if (!img) throw new PdfImportError(`pdftoppm did not render page ${n}.`);
        sections.push(pageSection(n, chosen[i], `data:image/jpeg;base64,${fs.readFileSync(img).toString('base64')}`));
      }
      const html = documentHtml(docTitle, sections);
      lastBytes = Buffer.byteLength(html);
      if (lastBytes <= maxBytes) {
        if (step !== RENDER_STEPS[0]) warnings.push(`pages rendered at ${step.dpi} dpi to fit one version (${Math.round(maxBytes / 1024)} KB).`);
        return { html, pages: count, first: range.first, words, step, warnings, bytes: lastBytes };
      }
    }
    const perPage = lastBytes / count;
    const fit = Math.max(1, Math.floor(maxBytes / perPage));
    throw new PdfImportError(`${path.basename(file)} is too large for one doc: ${count} page${count === 1 ? '' : 's'} come to about ${Math.round(lastBytes / 1024)} KB even at ${RENDER_STEPS[RENDER_STEPS.length - 1].dpi} dpi, and a version holds ${Math.round(maxBytes / 1024)} KB. Publish about ${fit} page${fit === 1 ? '' : 's'} per doc with --pages (e.g. --pages ${range.first}-${range.first + fit - 1}).`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// The pages as files in `assetsDir` (p-<n>.jpg), the HTML naming them as
// pdf-pages/p-<n>.jpg. The words-only HTML must fit the version cap; the
// images are rendered at the best step, and a page whose JPEG is over its
// share of STORE_MAX_BYTES is drawn again lower, alone.
function storedPdf(file, { range, chosen, count, words, warnings, docTitle, maxBytes, assetsDir, pageSpec }) {
  const frame = Buffer.byteLength(documentHtml(docTitle, [])) + count;
  let textBytes = frame;
  chosen.forEach((p, i) => { textBytes += Buffer.byteLength(pageSection(range.first + i, p, STORED_PATH_SAMPLE, { lazy: true })); });
  if (textBytes > maxBytes) {
    const fit = Math.max(1, Math.floor((maxBytes - frame) / ((textBytes - frame) / count)));
    throw new PdfImportError(`${path.basename(file)} has more text than one doc holds: ${count} page${count === 1 ? '' : 's'} of words come to about ${Math.round(textBytes / 1024)} KB, and a version holds ${Math.round(maxBytes / 1024)} KB. Publish about ${fit} page${fit === 1 ? '' : 's'} per doc with --pages (e.g. --pages ${range.first}-${range.first + fit - 1}).`);
  }
  fs.rmSync(assetsDir, { recursive: true, force: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdoc-pdf-'));
  const budget = storePageBudget(count);
  let lowest = 0;
  try {
    const top = renderPages(file, range, STORE_RENDER_STEPS[0], path.join(tmp, 'img'));
    const images = [];
    const sections = [];
    let total = 0;
    for (let i = 0; i < chosen.length; i++) {
      const n = range.first + i;
      let img = top.get(n);
      if (!img) throw new PdfImportError(`pdftoppm did not render page ${n}.`);
      for (let s = 1; s < STORE_RENDER_STEPS.length && fs.statSync(img).size > budget; s++) {
        img = renderPages(file, { first: n, last: n }, STORE_RENDER_STEPS[s], path.join(tmp, `p${n}`)).get(n);
        if (!img) throw new PdfImportError(`pdftoppm did not render page ${n}.`);
        lowest = Math.max(lowest, s);
      }
      const size = fs.statSync(img).size;
      if (size > STORE_FILE_MAX) throw new PdfImportError(`page ${n} is too large an image even at ${STORE_RENDER_STEPS[STORE_RENDER_STEPS.length - 1].dpi} dpi (${Math.round(size / 1024)} KB; a page holds ${STORE_FILE_MAX / 1024 / 1024} MB).`);
      total += size;
      const name = `p-${n}.jpg`;
      fs.copyFileSync(img, path.join(assetsDir, name));
      images.push(path.join(assetsDir, name));
      sections.push(pageSection(n, chosen[i], `${PAGES_DIR}/${name}`, { lazy: true }));
    }
    const html = documentHtml(docTitle, sections);
    // Where the pages came from: on a server that stores no doc images,
    // tdoc-publish makes them again inlined (bin/lib/doc-assets.mjs), if the
    // HTML is still this one.
    fs.writeFileSync(path.join(assetsDir, 'source.json'), JSON.stringify({ pdf: path.resolve(file), pages: pageSpec || '', title: docTitle, sha: crypto.createHash('sha256').update(html).digest('hex') }));
    const step = STORE_RENDER_STEPS[lowest];
    if (lowest) warnings.push(`some pages rendered at ${step.dpi} dpi to keep the doc's images under ${STORE_MAX_BYTES / 1024 / 1024} MB.`);
    return { html, pages: count, first: range.first, words, step, warnings, bytes: Buffer.byteLength(html), stored: true, images, imageBytes: total };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main(argv) {
  let title = '', pages = '', file = '', quiet = false, maxBytes = DEFAULT_MAX_BYTES, assetsDir = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--title') title = argv[++i] || '';
    else if (argv[i] === '--assets-dir') assetsDir = argv[++i] || '';
    else if (argv[i] === '--pages') pages = argv[++i] || '';
    else if (argv[i] === '--max-bytes') maxBytes = Number(argv[++i]) || DEFAULT_MAX_BYTES;
    else if (argv[i] === '--quiet') quiet = true;
    else file = argv[i];
  }
  const fail = (message) => { process.stderr.write(`tdoc-new: ${message}\n`); process.exit(1); };
  if (!file) fail('a PDF file is required');
  try {
    const out = convertPdf(file, { title, pages, maxBytes, assetsDir });
    for (const w of out.warnings) process.stderr.write(`tdoc-new: ${w}\n`);
    if (!quiet) process.stderr.write(`[tdoc-new] pdf: ${out.pages} page${out.pages === 1 ? '' : 's'} from page ${out.first}, ${out.words} words, ${out.step.dpi} dpi, ${Math.round(out.bytes / 1024)} KB${out.stored ? ` + ${Math.round(out.imageBytes / 1024)} KB of page images` : ''}\n`);
    process.stdout.write(out.html);
  } catch (error) {
    fail(error && error.name === 'PdfImportError' ? error.message : `could not import ${file}: ${error && error.message}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) main(process.argv.slice(2));
