import { createDocument, renameDocument, saveDocumentVersion } from './document/api.js';

// Import a PDF as a doc (flag pdfImport): the conversion and the publish.
// The dialog and the file chooser are pdf-import.jsx.
//
// The same doc `tdoc-new --from-pdf` makes (one section per page: the page
// as a JPEG and its words as a transparent, selectable layer over it;
// shared/pdf-markup.mjs writes both), so quote comments, box comments and
// the page numbers agents read work unchanged.
//
// The PDF is read in this tab by pdf.js, loaded only when a PDF is chosen
// (its own chunk, and its parser in a worker on this origin). Nothing about
// the PDF is trusted: no PDF script runs (pdf.js never runs a PDF's
// JavaScript, this build has no eval path, and there is no scripting
// sandbox or XFA), its text reaches the doc only through escapeHtml, and the
// doc is a whole new HTML file that the server checks and the reader
// sandboxes like any other version.
//
// Then the sheet import's path: create a doc, its first save replaces the
// blank scaffold (so the import is v1), and the doc is named after the file.
// The images are inlined (a version is one self-contained file of at most
// 2 MB), so the resolution steps down until the pages fit, and a PDF that
// does not fit even at the lowest step is refused with what fits.

export const PDF_ACCEPT = '.pdf,application/pdf';
// Read into memory before anything else is done with it.
export const PDF_MAX_FILE_BYTES = 50 * 1024 * 1024;

export function isPdfFile(file) {
  if (!file) return false;
  return /\.pdf$/i.test(String(file.name || '')) || file.type === 'application/pdf';
}

// pdf.js's legacy build: the modern one needs this year's browsers (it calls
// Map.prototype.getOrInsertComputed unpolyfilled). The parser runs in a
// module worker that Vite builds next to the chunk, on this origin.
async function loadPdfjs() {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker'),
  ]);
  return { pdfjs, PdfWorker: worker.default };
}

const KB = (n) => `${Math.round(n / 1024)} KB`;
const MB = (n) => `${Math.round(n / 1024 / 1024)} MB`;

function blobToDataUri(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('could not read the page image'));
    reader.readAsDataURL(blob);
  });
}

async function renderPageJpeg(page, step) {
  const viewport = page.getViewport({ scale: step.dpi / 72 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false });
  try {
    // Appearance streams (stamps, filled fields) are drawn, as poppler does;
    // nothing interactive is: the doc gets a picture.
    await page.render({ canvasContext: ctx, canvas, viewport, background: '#ffffff' }).promise;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', step.quality / 100));
    if (!blob) throw new Error('the browser could not encode a page image');
    return await blobToDataUri(blob);
  } finally {
    // A full-page canvas is megabytes; let it go now, not at GC.
    canvas.width = 0;
    canvas.height = 0;
  }
}

const utf8 = (s) => new TextEncoder().encode(s).byteLength;

// The whole conversion, in the browser. Returns { html, title, pages, words,
// step, warnings, bytes }. `onProgress({ page, pages, pass })` follows the
// rendering; `load` (pdf.js) and `render` (a page -> a JPEG data: URI) are
// for a test to pass its own.
export async function pdfFileToDocHtml(file, { title = '', maxBytes, maxPages, onProgress = () => {}, load = loadPdfjs, render = renderPageJpeg } = {}) {
  const M = await import('../../shared/pdf-markup.mjs');
  const limitBytes = maxBytes || M.DEFAULT_MAX_BYTES;
  const limitPages = maxPages || M.MAX_PAGES;
  const name = String(file.name || 'document.pdf');
  if (file.size > PDF_MAX_FILE_BYTES) {
    throw new M.PdfImportError(`That file is ${MB(file.size)}. PDFs up to ${MB(PDF_MAX_FILE_BYTES)} can be imported.`, 'too_large');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  // A PDF says so in its first kilobyte.
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  if (!head.includes('%PDF-')) throw new M.PdfImportError(`${name} is not a PDF.`, 'not_pdf');

  const { pdfjs, PdfWorker } = await load();
  const port = new PdfWorker();
  const worker = new pdfjs.PDFWorker({ port });
  let task = null;
  try {
    let pdf;
    try {
      task = pdfjs.getDocument({
        data: bytes,
        worker,
        // No XFA forms, no WebAssembly decoders fetched, nothing evaluated
        // (this pdf.js has no eval path; the flag is for older builds).
        enableXfa: false,
        isEvalSupported: false,
        useWasm: false,
        stopAtErrors: false,
      });
      pdf = await task.promise;
    } catch (error) {
      if (error && error.name === 'PasswordException') throw new M.PdfImportError(`${name} is password-protected. Save a copy without the password, then import that.`, 'password');
      throw new M.PdfImportError(`${name} could not be read as a PDF${error && error.message ? ` (${error.message})` : ''}.`, 'unreadable');
    }
    const count = pdf.numPages;
    if (!count) throw new M.PdfImportError(`${name} has no pages.`, 'unreadable');
    if (count > limitPages) {
      throw new M.PdfImportError(`${name} has ${count} pages; one doc takes up to ${limitPages}. Split the PDF and import the parts as separate docs.`, 'too_many_pages');
    }

    // The words first: they are the same at every resolution.
    const pages = [];
    const handles = [];
    for (let n = 1; n <= count; n++) {
      const page = await pdf.getPage(n);
      handles.push(page);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      pages.push({ width: viewport.width, height: viewport.height, lines: M.linesFromTextItems(content.items, content.styles, viewport.transform) });
    }
    const words = M.countWords(pages);
    const warnings = M.textLayerWarnings(pages, 1);
    const docTitle = String(title || name.replace(/\.pdf$/i, '')).trim() || 'PDF';

    // Then the images, best resolution first. A pass stops as soon as its
    // pages are over the budget, so a big PDF does not render every page
    // at every step before it fits.
    const frame = utf8(M.documentHtml(docTitle, [])) + count;
    let measured = { bytes: 0, pages: 0 };
    for (let s = 0; s < M.RENDER_STEPS.length; s++) {
      const step = M.RENDER_STEPS[s];
      const sections = [];
      let total = frame;
      let over = false;
      for (let i = 0; i < count; i++) {
        onProgress({ page: i + 1, pages: count, pass: s });
        const uri = await render(handles[i], step);
        const section = M.pageSection(i + 1, pages[i], uri);
        total += utf8(section);
        sections.push(section);
        if (total > limitBytes) { over = true; measured = { bytes: total - frame, pages: i + 1 }; break; }
      }
      if (!over) {
        const html = M.documentHtml(docTitle, sections);
        if (s > 0) warnings.push(`pages rendered at ${step.dpi} dpi to fit one version (${KB(limitBytes)}).`);
        return { html, title: docTitle, pages: count, words, step, warnings, bytes: utf8(html) };
      }
    }
    // Even the lowest step is over: say about how many pages would fit.
    const perPage = measured.bytes / Math.max(1, measured.pages);
    const fit = Math.max(1, Math.floor((limitBytes - frame) / perPage));
    throw new M.PdfImportError(`${name} is too large for one doc: its ${count} pages come to more than ${KB(limitBytes)} even at ${M.RENDER_STEPS[M.RENDER_STEPS.length - 1].dpi} dpi, and a doc holds about ${fit} page${fit === 1 ? '' : 's'} like these. Split the PDF into parts of about ${fit} pages and import each.`, 'too_large');
  } finally {
    if (task) Promise.resolve(task.destroy()).catch(() => {});
    worker.destroy();
    // pdf.js leaves a worker it was handed running.
    port.terminate();
  }
}

export async function importPdfDocument(file, team, { onProgress } = {}) {
  const made = await pdfFileToDocHtml(file, { onProgress });
  const created = await createDocument(team || '');
  const saved = await saveDocumentVersion(created.slug, created.version || 1, made.html);
  // A blank doc is titled from its first heading; a PDF has none, so it is
  // named after the file. A failed rename leaves "Untitled", not a failed
  // import: the doc is there.
  // Titles hold 120 characters (worker /api/doc/title).
  try { await renameDocument(created.slug, [...made.title].slice(0, 120).join('').trim()); } catch {}
  return { url: saved.url || created.url, warnings: made.warnings, pages: made.pages, words: made.words };
}

export function pdfErrorText(error) {
  if (!error) return '';
  if (error.name === 'PdfImportError') return error.message;
  if (error.body?.error === 'quota_docs') return 'You have reached your plan\'s doc limit. Delete a doc or upgrade, then import again.';
  if (error.body?.error === 'payload_too_large') return 'This PDF is larger than a doc can be. Split it into smaller parts and import each.';
  if (error.status === 401) return 'Sign in to import a PDF.';
  return error.message || 'The import failed. Try again.';
}
