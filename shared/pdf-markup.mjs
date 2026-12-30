// PDFs: the markup of a doc made from a PDF. bin/tdoc-new --from-pdf
// (bin/lib/pdf-to-html.mjs, poppler on the author's machine) and the
// browser's PDF import (shell/src/pdf-import.js, pdf.js in the tab) both
// write it from here, so a doc is the same whichever made it: one
// <section class="tdoc-pdf-page" data-tdoc-pdf-page="N"> per page holding
// the page as an image and, over it, the page's words as transparent text
// placed where the PDF has them. A reader selects and comments on the page
// as in a PDF viewer, the comment anchors by quote like any other text, and
// the server reads the section back to tell an agent which page a comment is
// on (worker pdfPageMarks).
//
// Everything here is plain string work on numbers and text: no DOM, no I/O.
// PDF text is untrusted and always goes through escapeHtml.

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

// With the page images stored beside the doc (worker "doc assets": PUT
// /api/doc/asset, the HTML naming /d/<slug>/assets/<sha256>.jpg), the 2 MB
// version holds only the words, so a doc takes more pages and sharper
// images. MAX_PAGES and RENDER_STEPS above stay the rule for inlined images
// (a server without the store). The worker's own limits: STORE_FILE_MAX a
// file, 1000 files and 250 MB a doc; one import keeps to STORE_MAX_BYTES so
// a second import into the same doc still fits.
export const MAX_PAGES_STORED = 300;
export const STORE_RENDER_STEPS = [
  { dpi: 150, quality: 75 },
  { dpi: 120, quality: 70 },
  { dpi: 96, quality: 62 },
  { dpi: 72, quality: 55 },
];
export const STORE_FILE_MAX = 4 * 1024 * 1024;
export const STORE_MAX_BYTES = 100 * 1024 * 1024;
// What one page's image may weigh when `count` pages share STORE_MAX_BYTES:
// a page over it is drawn again a step lower (the last step is kept).
export function storePageBudget(count) {
  return Math.min(STORE_FILE_MAX, Math.floor(STORE_MAX_BYTES / Math.max(1, Number(count) || 1)));
}
// A stored page image's path is as long as this one; the words-only HTML is
// measured with it before anything is drawn or uploaded.
export const STORED_PATH_SAMPLE = `/d/${'s'.repeat(64)}/assets/${'0'.repeat(64)}.jpg`;

export class PdfImportError extends Error {
  constructor(message, code) { super(message); this.name = 'PdfImportError'; this.code = code || 'import_failed'; }
}

export function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// PDF text as HTML text. Escaped, and the two names the server's browser-save
// check refuses anywhere in a document (worker browserSaveHtmlRefusal:
// provider markup) get their hyphens as &#45;, so a PDF that merely mentions
// them still saves. The text reads, selects and quotes the same.
export function escapeText(s) {
  return escapeHtml(s).replace(/data-tdoc-provider|tdoc-frame-probe/gi, (m) => m.replace(/-/g, '&#45;'));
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
const finite = (n, d = 0) => (Number.isFinite(n) ? n : d);

// One page's section. `page` is { width, height, lines: [{ x0, y0, x1, y1,
// text }] } in PDF points, origin top-left. Each line of words is its own
// absolutely placed span followed by a <br> (so a selection and the frame's
// text model see a line break between lines), sized from the line's box in
// units of the page's width so it scales with the image. `imageUri` is a
// data: URI the caller made (a JPEG), or the path of the page's stored image;
// it is written as an attribute value. `lazy`: the image loads as the reader
// scrolls to it (stored images; a 300-page doc does not fetch 300 at once).
export function pageSection(n, page, imageUri, { lazy = false } = {}) {
  const W = finite(page.width) > 0 ? page.width : 612;
  const H = finite(page.height) > 0 ? page.height : 792;
  const lines = page.lines.map((l) => {
    const h = Math.max(1, finite(l.y1) - finite(l.y0));
    const w = Math.max(1, finite(l.x1) - finite(l.x0));
    // As tall as the line's box, unless that sets wider than the box.
    const size = Math.min(h, w / Math.max(0.5, textEms(l.text)));
    const style = `left:${pct((finite(l.x0) / W) * 100)};top:${pct((finite(l.y0) / H) * 100)};width:${pct((w / W) * 100)};height:${pct((h / H) * 100)};line-height:${cq((h / W) * 100)};font-size:${cq((size / W) * 100)}`;
    // The <br> is the line break a selection's text and the frame's text
    // model see between two lines: placed spans alone run their words
    // together ("quarter.Costs").
    return `<span style="${style}">${escapeText(l.text)}</span><br>`;
  });
  // The id is what a comment on the whole page (the section's hover pill, or
  // a box drawn on it) is anchored by; the server reads the page from it.
  return `<section id="pdf-page-${n}" class="tdoc-pdf-page" data-tdoc-pdf-page="${n}" style="aspect-ratio:${Math.round(W * 100) / 100}/${Math.round(H * 100) / 100}">\n`
    + `<img src="${escapeHtml(imageUri)}" alt="Page ${n}"${lazy ? ' loading="lazy" decoding="async"' : ''} width="${Math.round(W)}" height="${Math.round(H)}">\n`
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

// The whole document. data-tdoc-design="custom": pages are images on a grey
// desk, not prose in the house column (tdoc-new sets the same for
// --from-pdf; a browser save keeps it as written).
export function documentHtml(title, sections) {
  return `<!doctype html>
<html lang="en" data-tdoc-design="custom">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeText(title)}</title>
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

// What to tell the author about the text layer of the pages chosen
// (`pages` as pageSection takes them, the first numbered `first`).
export function textLayerWarnings(pages, first = 1) {
  const words = countWords(pages);
  if (!words) {
    return ['no text layer (a scanned PDF?): the pages publish as images, and comments can only be on a whole page image, not on its words. Run OCR first (e.g. `ocrmypdf in.pdf out.pdf`) to comment on the text.'];
  }
  const blank = pages.map((p, i) => (p.lines.length ? 0 : first + i)).filter(Boolean);
  return blank.length ? [`no text on page${blank.length === 1 ? '' : 's'} ${blank.join(', ')}: comments there can only be on the page image.`] : [];
}

export function countWords(pages) {
  return pages.reduce((n, p) => n + p.lines.reduce((k, l) => k + l.text.split(' ').length, 0), 0);
}

// pdf.js text content -> the page's lines, as poppler's -bbox-layout gives
// them (pdf-to-html.mjs parseBboxLayout): [{ x0, y0, x1, y1, text }] in
// points, origin top-left. `items` are getTextContent().items, `styles` its
// .styles (a font's ascent and descent), `transform` the page's viewport
// transform at scale 1 (PDF space -> top-left space).
//
// pdf.js gives runs of text, not lines: a run ends a line where it says so
// (hasEOL) or where the next one does not sit on the same baseline. A wide
// gap on one baseline (table columns, two-column layouts) also starts a new
// line, as poppler's blocks do, so a justified span never stretches across
// the gutter. Rotated runs keep their start point and length: selection
// still works there, the highlight is approximate (as with poppler).
export function linesFromTextItems(items, styles = {}, transform = [1, 0, 0, -1, 0, 0]) {
  const [ta, tb, tc, td, te, tf] = transform;
  const lines = [];
  let line = null;
  let breakNext = false;
  const flush = () => {
    if (line) {
      const text = line.text.replace(/\s+/g, ' ').trim();
      if (text) lines.push({ x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1, text });
    }
    line = null;
  };
  for (const item of items || []) {
    if (!item || typeof item.str !== 'string') continue;
    const m = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
    // The run's matrix in top-left space: viewport transform x item transform.
    const a = ta * m[0] + tc * m[1];
    const b = tb * m[0] + td * m[1];
    const c = ta * m[2] + tc * m[3];
    const d = tb * m[2] + td * m[3];
    const x = ta * m[4] + tc * m[5] + te;
    const y = tb * m[4] + td * m[5] + tf;
    const size = Math.hypot(c, d) || Math.hypot(a, b) || finite(item.height, 0);
    const scaleX = Math.hypot(ta, tb) || 1;
    const width = Math.abs(finite(item.width)) * scaleX;
    const style = styles[item.fontName] || {};
    const ascent = Number.isFinite(style.ascent) && style.ascent > 0 ? style.ascent : (Number.isFinite(style.descent) && style.descent < 0 ? 1 + style.descent : 0.8);
    const descent = Number.isFinite(style.descent) && style.descent < 0 ? -style.descent : 0.2;
    const str = item.str;
    const blankRun = !str.trim();
    if (!(size > 0) || !Number.isFinite(x) || !Number.isFinite(y)) { if (item.hasEOL) breakNext = true; continue; }
    const top = y - ascent * size;
    const bottom = y + descent * size;
    const x1 = x + width;
    if (line && !breakNext) {
      const sameBaseline = Math.abs(y - line.baseline) <= Math.max(line.size, size) * 0.35;
      const gap = x - line.x1;
      // Back over the line, or past a gutter: not the same line.
      const apart = gap > Math.max(line.size, size) * 2.2 || gap < -Math.max(line.size, size) * 0.6;
      if (!sameBaseline || (apart && !blankRun)) flush();
    } else if (breakNext) {
      flush();
    }
    breakNext = Boolean(item.hasEOL);
    if (blankRun) {
      // A space run separates words; it never starts or places a line.
      if (line && str.length) line.text += ' ';
      continue;
    }
    if (!line) {
      line = { x0: x, y0: top, x1, y1: bottom, baseline: y, size, text: str };
      continue;
    }
    // Runs that do not touch get a space between them, as a reader sees one.
    const gap = x - line.x1;
    if (gap > Math.min(line.size, size) * 0.15 && !/\s$/.test(line.text) && !/^\s/.test(str)) line.text += ' ';
    line.text += str;
    line.x0 = Math.min(line.x0, x);
    line.x1 = Math.max(line.x1, x1);
    line.y0 = Math.min(line.y0, top);
    line.y1 = Math.max(line.y1, bottom);
  }
  flush();
  return lines.map((l) => ({
    x0: round2(l.x0), y0: round2(l.y0), x1: round2(l.x1), y1: round2(l.y1), text: l.text,
  }));
}

const round2 = (n) => Math.round(n * 100) / 100;
