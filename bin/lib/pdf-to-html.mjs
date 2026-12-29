#!/usr/bin/env node
// tdoc-new --from-pdf: a PDF -> the HTML of a doc on stdout. Each page is a
// <section class="tdoc-pdf-page" data-tdoc-pdf-page="N"> holding the page as
// an image and, over it, the page's words as transparent text placed where
// the PDF has them, so a reader selects and comments on the page as in a PDF
// viewer and the comment anchors by quote like any other text. The server
// reads the section back to tell an agent which page a comment is on.
//
// Poppler does the reading (pdftoppm renders, pdftotext -bbox-layout gives
// the words and their boxes); nothing is uploaded from here. The images are
// inlined (data: URIs) because a version is one self-contained HTML file of
// at most 2 MB: the resolution and JPEG quality step down until the pages
// fit, and a PDF that does not fit even at the lowest step is refused with
// what to do instead (--pages).
//
//   node bin/lib/pdf-to-html.mjs [--title T] [--pages A-B] [--max-bytes N] [--quiet] <file.pdf>
//
// Warnings go to stderr; a refusal exits 1 with a message for a person.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const MAX_PAGES = 50;
// A hosted version holds 2 MB (worker hostedBaseUploadBytes); the reader
// template bake adds its own bytes, so the pages get a little less.
export const DEFAULT_MAX_BYTES = 1900 * 1024;
// Resolution (dpi) and JPEG quality, best first. 110 dpi is a sharp page at
// reading width; 60 dpi is still legible for a slide deck.
export const RENDER_STEPS = [
  { dpi: 110, quality: 72 },
  { dpi: 96, quality: 62 },
  { dpi: 84, quality: 55 },
  { dpi: 72, quality: 48 },
  { dpi: 60, quality: 42 },
];

export class PdfImportError extends Error {
  constructor(message) { super(message); this.name = 'PdfImportError'; }
}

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
export function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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

// About how wide `text` sets in Helvetica/Arial, in ems: a little over, so
// a line sized from it fits its box and justification spreads it to the
// PDF's width (white-space: pre would otherwise let it run past the box).
export function textEms(text) {
  let w = 0;
  for (const ch of text) {
    if (ch === ' ') w += 0.28;
    else if (/[ilIjtf.,;:'!|()[\]]/.test(ch)) w += 0.3;
    else if (/[mwMW]/.test(ch)) w += 0.86;
    else if (/[A-Z0-9%&@#]/.test(ch)) w += 0.66;
    else w += 0.54;
  }
  return w;
}

const pct = (n) => `${(Math.round(n * 1000) / 1000).toString()}%`;
const cq = (n) => `${(Math.round(n * 1000) / 1000).toString()}cqw`;

// One page's section. Each line of words is its own absolutely placed span
// followed by a <br> (so a selection and the frame's text model see a line
// break between lines), sized from the line's box in units of the page's
// width so it scales with the image.
export function pageSection(n, page, imageUri) {
  const W = page.width || 612;
  const H = page.height || 792;
  const lines = page.lines.map((l) => {
    const h = Math.max(1, l.y1 - l.y0);
    const w = Math.max(1, l.x1 - l.x0);
    // As tall as the line's box, unless that sets wider than the box.
    const size = Math.min(h, w / Math.max(0.5, textEms(l.text)));
    const style = `left:${pct((l.x0 / W) * 100)};top:${pct((l.y0 / H) * 100)};width:${pct((w / W) * 100)};height:${pct((h / H) * 100)};line-height:${cq((h / W) * 100)};font-size:${cq((size / W) * 100)}`;
    // The <br> is the line break a selection's text and the frame's text
    // model see between two lines: placed spans alone run their words
    // together ("quarter.Costs").
    return `<span style="${style}">${escapeHtml(l.text)}</span><br>`;
  });
  // The id is what a comment on the whole page (the section's hover pill, or
  // a box drawn on it) is anchored by; the server reads the page from it.
  return `<section id="pdf-page-${n}" class="tdoc-pdf-page" data-tdoc-pdf-page="${n}" style="aspect-ratio:${Math.round(W * 100) / 100}/${Math.round(H * 100) / 100}">\n`
    + `<img src="${imageUri}" alt="Page ${n}" width="${Math.round(W)}" height="${Math.round(H)}">\n`
    + `<div class="tdoc-pdf-text">\n${lines.join('\n')}\n</div>\n</section>`;
}

export const PDF_CSS = `
html,body{margin:0;background:#f0f0ee}
.tdoc-pdf{max-width:900px;margin:0 auto;padding:24px 16px 48px}
.tdoc-pdf-page{position:relative;container-type:inline-size;margin:0 0 28px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.18)}
.tdoc-pdf-page::after{content:attr(data-tdoc-pdf-page);position:absolute;right:0;bottom:-21px;font:12px/1 system-ui,sans-serif;color:#6b6a66;user-select:none}
.tdoc-pdf .tdoc-pdf-page>img{position:absolute;inset:0;display:block;width:100%;height:100%;max-width:none;margin:0!important;padding:0;border:0;border-radius:0;box-shadow:none}
.tdoc-pdf-text{position:absolute;inset:0;overflow:hidden;line-height:1}
.tdoc-pdf-text>span{position:absolute;color:transparent;white-space:pre;font-family:Helvetica,Arial,sans-serif;text-align:justify;text-align-last:justify;cursor:text}
.tdoc-pdf-text>span::selection{background:rgba(22,82,240,.28);color:transparent}
`.trim();

export function documentHtml(title, sections) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
${PDF_CSS}
</style>
</head>
<body>
<main class="tdoc-pdf" data-tdoc-pdf="${sections.length}">
${sections.join('\n')}
</main>
</body>
</html>
`;
}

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

// The whole conversion. Returns { html, pages, words, step, warnings, bytes }.
export function convertPdf(file, { title = '', pages: pageSpec = '', maxBytes = DEFAULT_MAX_BYTES, maxPages = MAX_PAGES } = {}) {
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
  const words = chosen.reduce((n, p) => n + p.lines.reduce((k, l) => k + l.text.split(' ').length, 0), 0);
  const warnings = [];
  if (!words) {
    warnings.push('no text layer (a scanned PDF?): the pages publish as images, and comments can only be on a whole page image, not on its words. Run OCR first (e.g. `ocrmypdf in.pdf out.pdf`) to comment on the text.');
  } else {
    const blank = chosen.map((p, i) => (p.lines.length ? 0 : range.first + i)).filter(Boolean);
    if (blank.length) warnings.push(`no text on page${blank.length === 1 ? '' : 's'} ${blank.join(', ')}: comments there can only be on the page image.`);
  }

  const docTitle = title || path.basename(file).replace(/\.pdf$/i, '');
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

function main(argv) {
  let title = '', pages = '', file = '', quiet = false, maxBytes = DEFAULT_MAX_BYTES;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--title') title = argv[++i] || '';
    else if (argv[i] === '--pages') pages = argv[++i] || '';
    else if (argv[i] === '--max-bytes') maxBytes = Number(argv[++i]) || DEFAULT_MAX_BYTES;
    else if (argv[i] === '--quiet') quiet = true;
    else file = argv[i];
  }
  const fail = (message) => { process.stderr.write(`tdoc-new: ${message}\n`); process.exit(1); };
  if (!file) fail('a PDF file is required');
  try {
    const out = convertPdf(file, { title, pages, maxBytes });
    for (const w of out.warnings) process.stderr.write(`tdoc-new: ${w}\n`);
    if (!quiet) process.stderr.write(`[tdoc-new] pdf: ${out.pages} page${out.pages === 1 ? '' : 's'} from page ${out.first}, ${out.words} words, ${out.step.dpi} dpi, ${Math.round(out.bytes / 1024)} KB\n`);
    process.stdout.write(out.html);
  } catch (error) {
    fail(error && error.name === 'PdfImportError' ? error.message : `could not import ${file}: ${error && error.message}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) main(process.argv.slice(2));
