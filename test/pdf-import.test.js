// Import a PDF in the browser (PDF phase 2, step 2), offline: the conversion
// the shell runs (shell/src/pdf-import.js) with the real pdf.js reading the
// PDF in node and a stand-in for the canvas.
//   - pdf.js text runs become lines as poppler gives them (same line, line
//     ends, gutters, spaces between runs, the ascent/descent box), and on a
//     generated PDF the lines land where poppler puts them (when installed);
//   - the doc is the markup tdoc-new --from-pdf writes (shared/pdf-markup.mjs):
//     one section per page, its image, its words escaped, custom design;
//   - limits: not a PDF, over 50 pages, a file over 50 MB, and a PDF too big
//     for one version even at the lowest resolution are refused with what to
//     do; a big one steps the resolution down and says so;
//   - CJK text in non-embedded fonts (predefined CMaps: UniGB-UCS2-H,
//     GBK-EUC-H, Identity-H) is read through the bundled CMaps; a CMap that
//     is not there says "Some text … couldn't be read" instead of dropping
//     the text silently;
//   - a huge page (14400 pt) renders on a capped canvas; a page pdf.js cannot
//     read or draw is one sentence; a failed save sends the blank doc to the
//     Trash; PDF text naming provider markup still saves;
//   - the pdf.js the shell ships (the built chunks) has no eval path.
// Run with: node test/pdf-import.test.js
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { root } = require('./helpers/temp-dirs');
const { makePdf, makeCjkPdf } = require('./helpers/make-pdf');

const ROOT = path.join(__dirname, '..');
const hasPoppler = ['pdftoppm', 'pdftotext'].every((cmd) => !spawnSync(cmd, ['-v'], { stdio: 'ignore' }).error);

(async () => {
  const M = await import(path.join(ROOT, 'shared/pdf-markup.mjs'));
  const CLI = await import(path.join(ROOT, 'bin/lib/pdf-to-html.mjs'));
  const IMP = await import(path.join(ROOT, 'shell/src/pdf-import.js'));
  let pdfjs = null;
  try { pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs'); } catch {}
  let failed = 0;
  const t = async (name, fn) => { try { await fn(); console.log(`  ✓ ${name}`); } catch (error) { failed++; console.log(`  ✗ ${name}\n    ${String(error.stack || error.message).split('\n').slice(0, 8).join('\n    ')}`); } };

  // pdf.js in node: the fake worker, no canvas. `render` stands in for the
  // canvas: a JPEG-sized data: URI per page that shrinks with the step.
  // The CMaps the shell bundles: the file names its glob patterns
  // (shell/src/pdf-cmaps.js) match in pdfjs-dist/cmaps, read from disk.
  const cmapDir = path.join(ROOT, 'node_modules/pdfjs-dist/cmaps');
  const globs = [...fs.readFileSync(path.join(ROOT, 'shell/src/pdf-cmaps.js'), 'utf8').matchAll(/'\.\.\/\.\.\/node_modules\/pdfjs-dist\/cmaps\/([^']+)'/g)].map((m) => new RegExp(`^${m[1].replace(/[.]/g, '\\.').replace(/\*/g, '.*')}$`));
  const bundled = fs.existsSync(cmapDir) ? fs.readdirSync(cmapDir).filter((f) => globs.some((g) => g.test(f))) : [];
  class DiskCMaps {
    async fetch({ kind, filename }) {
      if (kind !== 'cMapUrl' || !bundled.includes(filename)) throw new Error(`not bundled: ${filename}`);
      return new Uint8Array(fs.readFileSync(path.join(cmapDir, filename)));
    }
  }
  class NoCMaps { async fetch({ filename }) { throw new Error(`not bundled: ${filename}`); } }
  const nodeLoad = async (CMaps = DiskCMaps) => ({
    pdfjs: { ...pdfjs, PDFWorker: class { destroy() {} }, getDocument: (src) => pdfjs.getDocument({ ...src, worker: undefined, verbosity: 0 }) },
    PdfWorker: class { terminate() {} },
    CMaps,
  });
  const renderOf = (bytesAt) => async (_page, step) => `data:image/jpeg;base64,${'A'.repeat(bytesAt(step))}`;
  const smallRender = renderOf(() => 8);
  const fileOf = (name, bytes, type = 'application/pdf') => new File([bytes], name, { type });

  console.log('PDF import: pdf.js text runs -> lines');
  const flip = [1, 0, 0, -1, 0, 792];
  const run = (str, x, y, size, width, extra = {}) => ({ str, transform: [size, 0, 0, size, x, y], width, height: size, fontName: 'f1', hasEOL: false, ...extra });
  await t('runs on one baseline join with a space where they do not touch; hasEOL ends the line', async () => {
    const lines = M.linesFromTextItems([
      run('Revenue', 72, 700, 12, 46),
      run('grew', 121, 700, 12, 26, { hasEOL: true }),
      run('Costs', 72, 682, 12, 30),
    ], { f1: { ascent: 0.75, descent: -0.25 } }, flip);
    assert.deepEqual(lines.map((l) => l.text), ['Revenue grew', 'Costs']);
    // Top-left origin, the box from the font's ascent and descent.
    assert.deepEqual(lines[0], { x0: 72, y0: 83, x1: 147, y1: 95, text: 'Revenue grew' });
  });
  await t('a new baseline, a gutter, or a step back starts a new line; touching runs join without a space', async () => {
    const lines = M.linesFromTextItems([
      run('Rev', 72, 700, 12, 20), run('enue', 92, 700, 12, 26),
      run('Column two', 300, 700, 12, 60),
      run('Next', 72, 680, 12, 24),
      run('Back', 40, 680, 12, 24),
    ], {}, flip);
    assert.deepEqual(lines.map((l) => l.text), ['Revenue', 'Column two', 'Next', 'Back']);
  });
  await t('space runs separate words but never place a line; empty and odd items are skipped', async () => {
    const lines = M.linesFromTextItems([
      run(' ', 10, 700, 12, 3),
      run('a', 72, 700, 12, 6), run(' ', 78, 700, 12, 3), run('b', 81, 700, 12, 6),
      { str: 'x', transform: [0, 0, 0, 0, 0, 0], width: 1 },
      null, { nope: 1 },
    ], {}, flip);
    assert.deepEqual(lines.map((l) => [l.text, l.x0]), [['a b', 72]]);
  });

  if (!pdfjs) {
    console.log('  SKIP pdf.js cases: pdfjs-dist not installed (npm ci)');
  } else {
    const report = makePdf([
      ['Quarterly report', 'Revenue grew 12% in the third quarter.', 'Costs (fixed & variable) were <flat>.'],
      [],
      ['Appendix', 'Revenue grew again in the fourth quarter.'],
    ]);

    console.log('PDF import: the doc');
    await t('a 3-page PDF: the --from-pdf markup, one section per page, words escaped, a warning for the page with none', async () => {
      const progress = [];
      const out = await IMP.pdfFileToDocHtml(fileOf('Q3 <report>.pdf', report), { load: nodeLoad, render: smallRender, onProgress: (p) => progress.push(p) });
      assert.equal(out.pages, 3);
      assert.equal(out.title, 'Q3 <report>');
      assert.deepEqual([...out.html.matchAll(/<section id="pdf-page-(\d+)" class="tdoc-pdf-page" data-tdoc-pdf-page="\1"/g)].map((m) => m[1]), ['1', '2', '3']);
      assert.equal((out.html.match(/<img src="data:image\/jpeg;base64,/g) || []).length, 3);
      assert.ok(out.html.includes('>Revenue grew 12% in the third quarter.</span><br>'), 'line text missing');
      assert.ok(out.html.includes('>Costs (fixed &amp; variable) were &lt;flat&gt;.</span><br>'), 'text not escaped');
      assert.ok(out.html.includes('<title>Q3 &lt;report&gt;</title>'));
      assert.match(out.html, /<html lang="en" data-tdoc-design="custom">/);
      assert.match(out.html, /<main class="tdoc-pdf" data-tdoc-pdf="3">/);
      assert.ok(!/<script/i.test(out.html));
      assert.ok(out.warnings.some((w) => /no text on page 2/.test(w)), out.warnings.join('\n'));
      assert.equal(out.step.dpi, M.RENDER_STEPS[0].dpi);
      assert.deepEqual(progress.map((p) => p.page), [1, 2, 3]);
      assert.equal(out.bytes, Buffer.byteLength(out.html));
    });

    await t('the CLI writes through the same markup module', async () => {
      for (const name of ['pageSection', 'documentHtml', 'PDF_CSS', 'RENDER_STEPS', 'MAX_PAGES', 'DEFAULT_MAX_BYTES', 'PdfImportError', 'escapeHtml', 'textEms']) {
        assert.equal(CLI[name], M[name], name);
      }
    });

    if (!hasPoppler) {
      console.log('  SKIP poppler parity: poppler (pdftoppm, pdftotext) not installed');
    } else {
      await t('lines land where poppler puts them (same text, boxes within 2 pt)', async () => {
        const file = path.join(root, 'parity.pdf');
        fs.writeFileSync(file, report);
        const xml = spawnSync('pdftotext', ['-bbox-layout', '-enc', 'UTF-8', file, '-']).stdout.toString('utf8');
        const poppler = CLI.parseBboxLayout(xml);
        const task = pdfjs.getDocument({ data: new Uint8Array(report), verbosity: 0 });
        const doc = await task.promise;
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n);
          const vp = page.getViewport({ scale: 1 });
          const tc = await page.getTextContent();
          const ours = M.linesFromTextItems(tc.items, tc.styles, vp.transform);
          const theirs = poppler[n - 1].lines;
          assert.deepEqual(ours.map((l) => l.text), theirs.map((l) => l.text), `page ${n} text`);
          ours.forEach((l, i) => {
            for (const k of ['x0', 'x1', 'y0', 'y1']) assert.ok(Math.abs(l[k] - theirs[i][k]) <= 2, `page ${n} line ${i} ${k}: ${l[k]} vs ${theirs[i][k]}`);
          });
          assert.equal(vp.width, poppler[n - 1].width);
          assert.equal(vp.height, poppler[n - 1].height);
        }
        await task.destroy();
      });
    }

    console.log('PDF import: limits');
    await t('not a PDF (whatever its name): refused before pdf.js loads', async () => {
      let loaded = false;
      await assert.rejects(IMP.pdfFileToDocHtml(fileOf('notes.pdf', '<html>no</html>'), { load: async () => { loaded = true; return nodeLoad(); }, render: smallRender }),
        (e) => e.name === 'PdfImportError' && e.code === 'not_pdf' && /notes\.pdf is not a PDF/.test(e.message));
      assert.equal(loaded, false);
    });
    await t('over 50 MB: refused before it is read', async () => {
      const huge = { name: 'big.pdf', size: IMP.PDF_MAX_FILE_BYTES + 1, type: 'application/pdf', arrayBuffer: () => { throw new Error('read'); } };
      await assert.rejects(IMP.pdfFileToDocHtml(huge, { load: nodeLoad, render: smallRender }), (e) => e.code === 'too_large' && /50 MB/.test(e.message));
    });
    await t('more pages than a doc takes: refused, saying how many it takes', async () => {
      await assert.rejects(IMP.pdfFileToDocHtml(fileOf('r.pdf', report), { load: nodeLoad, render: smallRender, maxPages: 2 }),
        (e) => e.code === 'too_many_pages' && /has 3 pages; one doc takes up to 2/.test(e.message));
    });
    await t('a big PDF steps the resolution down until it fits, and says so', async () => {
      // 40 KB a page at the top step, 10 KB at the next: three pages fit 60 KB only at step 2.
      const render = renderOf((step) => (step.dpi === M.RENDER_STEPS[0].dpi ? 40000 : 10000));
      const out = await IMP.pdfFileToDocHtml(fileOf('r.pdf', report), { load: nodeLoad, render, maxBytes: 60000 });
      assert.equal(out.step.dpi, M.RENDER_STEPS[1].dpi);
      assert.ok(out.bytes <= 60000, out.bytes);
      assert.ok(out.warnings.some((w) => /rendered at 96 dpi to fit/.test(w)), out.warnings.join('\n'));
    });
    await t('too large even at the lowest resolution: refused with about how many pages fit; a pass stops at the budget', async () => {
      let rendered = 0;
      const render = async () => { rendered++; return `data:image/jpeg;base64,${'A'.repeat(30000)}`; };
      await assert.rejects(IMP.pdfFileToDocHtml(fileOf('r.pdf', report), { load: nodeLoad, render, maxBytes: 50000 }),
        (e) => e.code === 'too_large' && /too large for one doc/.test(e.message) && /about 1 page like these/.test(e.message) && /Split the PDF/.test(e.message));
      // Each of the five passes stops at its second page.
      assert.equal(rendered, 2 * M.RENDER_STEPS.length);
    });
    await t('a password-protected or broken PDF: a sentence, not a stack', async () => {
      const broken = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('garbage '.repeat(20))]);
      await assert.rejects(IMP.pdfFileToDocHtml(fileOf('b.pdf', broken), { load: nodeLoad, render: smallRender }),
        (e) => e.name === 'PdfImportError' && /b\.pdf/.test(e.message));
    });
    await t('error text: import errors as written, quota and size refusals in words', async () => {
      assert.equal(IMP.pdfErrorText(new M.PdfImportError('x.pdf is not a PDF.')), 'x.pdf is not a PDF.');
      assert.match(IMP.pdfErrorText({ body: { error: 'payload_too_large' } }), /larger than a doc can be/);
      assert.match(IMP.pdfErrorText({ body: { error: 'quota_docs' } }), /doc limit/);
      assert.match(IMP.pdfErrorText({ status: 401 }), /Sign in/);
    });
    await t('a PDF file is known by its name or its type', async () => {
      assert.ok(IMP.isPdfFile({ name: 'A.PDF' }));
      assert.ok(IMP.isPdfFile({ name: 'scan', type: 'application/pdf' }));
      assert.ok(!IMP.isPdfFile({ name: 'a.csv', type: 'text/csv' }));
      assert.ok(!IMP.isPdfFile(null));
    });
  }

  if (pdfjs) {
    console.log('PDF import: CJK text');
    await t('the bundle has the Chinese CMaps, and the Japanese and Korean UCS-2 ones', async () => {
      for (const f of ['UniGB-UCS2-H.bcmap', 'GBK-EUC-H.bcmap', 'GB-EUC-H.bcmap', 'UniCNS-UCS2-H.bcmap', 'ETen-B5-H.bcmap', 'B5pc-H.bcmap', 'Adobe-GB1-UCS2.bcmap', 'Adobe-CNS1-UCS2.bcmap', 'Adobe-Japan1-UCS2.bcmap', 'Adobe-Korea1-UCS2.bcmap', 'UniJIS-UCS2-H.bcmap', 'UniKS-UCS2-H.bcmap']) {
        assert.ok(bundled.includes(f), f);
      }
      assert.ok(!bundled.includes('Adobe-Japan1-0.bcmap') && !bundled.some((f) => /^Uni(GB|CNS)-UTF/.test(f)) && bundled.length < 60, `${bundled.length} files`);
    });
    for (const enc of ['UniGB-UCS2-H', 'GBK-EUC-H']) {
      await t(`${enc} (non-embedded STSong-Light): 中文文档 is in the text layer, no notice`, async () => {
        const out = await IMP.pdfFileToDocHtml(fileOf(`cjk-${enc}.pdf`, makeCjkPdf(enc)), { load: () => nodeLoad(), render: smallRender });
        assert.ok(out.html.includes('>中文文档</span><br>'), out.html.slice(out.html.indexOf('tdoc-pdf-text'), out.html.indexOf('tdoc-pdf-text') + 400));
        assert.ok(out.html.includes('>ascii line</span><br>'));
        assert.equal(out.notice, '');
      });
    }
    await t('Identity-H on Adobe-GB1 with no ToUnicode: read through Adobe-GB1-UCS2', async () => {
      const out = await IMP.pdfFileToDocHtml(fileOf('cjk-identity.pdf', makeCjkPdf('Identity-H')), { load: () => nodeLoad(), render: smallRender });
      const first = /<span style="[^"]*">([^<]*)<\/span><br>/.exec(out.html)[1];
      assert.match(first, /^[\u4e00-\u9fff]{4}$/, first);
      assert.equal(out.notice, '');
    });
    await t('a CMap that is not bundled: the import says some text could not be read', async () => {
      const out = await IMP.pdfFileToDocHtml(fileOf('cjk.pdf', makeCjkPdf('UniGB-UCS2-H')), { load: () => nodeLoad(NoCMaps), render: smallRender });
      assert.ok(!out.html.includes('中文文档'));
      assert.equal(out.notice, IMP.UNREAD_TEXT_NOTICE);
      assert.match(out.notice, /couldn't be read; it may be missing from the pages/);
    });

    console.log('PDF import: pages that are too big or broken');
    await t('a 14400 pt page renders on a canvas of at most 4096 px a side and 16 MP; a Letter page keeps its dpi', async () => {
      const s = IMP.renderScale(14400, 14400, 110);
      assert.ok(14400 * s <= IMP.MAX_CANVAS_SIDE + 0.001 && (14400 * s) ** 2 <= IMP.MAX_CANVAS_PIXELS + 1, String(s));
      const wide = IMP.renderScale(14400, 200, 110);
      assert.ok(14400 * wide <= IMP.MAX_CANVAS_SIDE + 0.001);
      assert.equal(IMP.renderScale(612, 792, 110), 110 / 72);
      // And end to end: the huge page imports, its words placed as on any page.
      let asked = null;
      const big = makePdf([['A very large page', 'with two lines']], { width: 14400, height: 14400 });
      const out = await IMP.pdfFileToDocHtml(fileOf('huge.pdf', big), { load: () => nodeLoad(), render: async (page, step) => { const v = page.getViewport({ scale: 1 }); asked = IMP.renderScale(v.width, v.height, step.dpi) * v.width; return 'data:image/jpeg;base64,AAAA'; } });
      assert.ok(asked <= IMP.MAX_CANVAS_SIDE, String(asked));
      assert.match(out.html, /aspect-ratio:14400\/14400/);
      assert.ok(out.html.includes('>A very large page</span><br>'));
    });
    await t('a page pdf.js cannot draw: one plain sentence, not its internals', async () => {
      const render = async () => { throw new Error('Invalid canvas size: 22000x22000 (internal)'); };
      await assert.rejects(IMP.pdfFileToDocHtml(fileOf('r.pdf', makePdf([['one'], ['two']])), { load: () => nodeLoad(), render }),
        (e) => e.name === 'PdfImportError' && e.message === 'Page 1 of r.pdf could not be read. The PDF may be damaged; try saving a fresh copy from the app that made it.');
    });
    await t('PDF text that names provider markup is written so the browser save takes it, and still reads the same', async () => {
      const out = await IMP.pdfFileToDocHtml(fileOf('x.pdf', makePdf([["see data-tdoc-provider and id='tdoc-frame-probe'"]])), { load: () => nodeLoad(), render: smallRender });
      // worker browserSaveHtmlRefusal's test, verbatim.
      assert.ok(!/data-tdoc-provider|id=["']tdoc-frame-probe["']/i.test(out.html));
      assert.ok(out.html.includes('see data&#45;tdoc&#45;provider and id=\'tdoc&#45;frame&#45;probe\''), out.html.match(/<span[^>]*>see[^<]*/)[0]);
    });

    console.log('PDF import: the publish');
    await t('a save that fails sends the blank doc to the Trash, and the error comes through', async () => {
      const calls = [];
      const realFetch = globalThis.fetch;
      globalThis.fetch = async (url, options = {}) => {
        calls.push(`${options.method || 'GET'} ${String(url).split('?')[0]}`);
        const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
        if (String(url).startsWith('/api/doc/create')) return json(200, { ok: true, slug: 'd1', version: 1, url: '/d/d1/v/1?edit=1' });
        if (String(url).startsWith('/api/doc/versions')) return json(413, { error: 'payload_too_large' });
        if (String(url).startsWith('/api/doc?')) return json(200, { ok: true });
        return json(404, {});
      };
      try {
        await assert.rejects(IMP.importPdfDocument(fileOf('r.pdf', makePdf([['one']])), '', { load: () => nodeLoad(), render: smallRender }),
          (e) => IMP.pdfErrorText(e) === 'This PDF is larger than a doc can be. Split it into smaller parts and import each.');
      } finally { globalThis.fetch = realFetch; }
      // A server without doc images (the 404 here): the pages are inlined, as before.
      assert.deepEqual(calls, ['GET /api/doc/asset', 'POST /api/doc/create', 'POST /api/doc/versions', 'DELETE /api/doc']);
    });

    console.log('PDF import: page images stored beside the doc');
    const blobRender = (bytesAt) => async (_page, step, asBlob) => {
      assert.equal(asBlob, true, 'stored pages are drawn as Blobs');
      return new Blob([new Uint8Array(bytesAt(step)).fill(0xff)], { type: 'image/jpeg' });
    };
    const threePages = makePdf([['Quarterly report', 'Revenue grew.'], [], ['Appendix']]);
    const stubStorage = (log) => ({
      available: async () => true,
      open: async () => { log.push('open'); let n = 0; return async (blob) => { log.push(`up ${blob.size}`); n += 1; return `/d/d1/assets/${String(n).padStart(64, '0')}.jpg`; }; },
    });
    await t('stored: past 50 pages, at 150 dpi, each page uploaded and named by its path (lazy); the doc made only after the PDF was read', async () => {
      const log = [];
      const sixty = makePdf(Array.from({ length: 60 }, (_, i) => [`Page ${i + 1} words`]));
      const out = await IMP.pdfFileToDocHtml(fileOf('sixty.pdf', sixty), { load: nodeLoad, render: blobRender(() => 5000), storage: stubStorage(log) });
      assert.equal(out.stored, true);
      assert.equal(out.pages, 60);
      assert.equal(out.step.dpi, 150);
      assert.equal(log[0], 'open');
      assert.equal(log.filter((l) => l.startsWith('up ')).length, 60);
      assert.equal((out.html.match(/<img src="\/d\/d1\/assets\/\d{64}\.jpg" alt="Page \d+" loading="lazy" decoding="async"/g) || []).length, 60);
      assert.ok(!out.html.includes('data:image'), 'nothing inlined');
      // Same markup otherwise: the sections, the words, the page numbers.
      assert.deepEqual([...out.html.matchAll(/data-tdoc-pdf-page="(\d+)"/g)].slice(0, 3).map((m) => m[1]), ['1', '2', '3']);
      // Inlined, the same PDF is too many pages.
      await assert.rejects(IMP.pdfFileToDocHtml(fileOf('sixty.pdf', sixty), { load: nodeLoad, render: smallRender }), (e) => e.code === 'too_many_pages' && /up to 50/.test(e.message));
    });
    await t('stored: a page over its share of the budget is drawn again lower; words over the version cap refused before a doc is made', async () => {
      const log = [];
      const big = (step) => (step.dpi >= 120 ? 5 * 1024 * 1024 : 100 * 1024);
      const out = await IMP.pdfFileToDocHtml(fileOf('r.pdf', threePages), { load: nodeLoad, render: blobRender(big), storage: stubStorage(log) });
      assert.equal(out.step.dpi, 96);
      assert.ok(out.warnings.some((w) => /96 dpi/.test(w)), out.warnings.join());
      assert.ok(log.filter((l) => l.startsWith('up ')).every((l) => l === `up ${100 * 1024}`));
      const none = [];
      await assert.rejects(IMP.pdfFileToDocHtml(fileOf('r.pdf', threePages), { load: nodeLoad, render: blobRender(() => 10), storage: stubStorage(none), maxBytes: 1500 }),
        (e) => e.code === 'too_large' && /more text than one doc holds/.test(e.message));
      assert.deepEqual(none, [], 'no doc made, nothing uploaded');
    });
    await t('stored: the publish uploads each page to the new doc with its session; a refused upload trashes the doc', async () => {
      const realFetch = globalThis.fetch;
      const run = async (assetStatus) => {
        const calls = [];
        globalThis.fetch = async (url, options = {}) => {
          calls.push(`${options.method || 'GET'} ${String(url).split('?')[0]}`);
          const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
          const u = String(url);
          if (u === '/api/doc/asset') return json(200, { ok: true, available: true });
          if (u.startsWith('/api/doc/create')) return json(200, { ok: true, slug: 'd1', version: 1, url: '/d/d1/v/1?edit=1' });
          if (u.startsWith('/api/doc/asset?slug=d1')) {
            assert.equal(options.headers['Content-Type'], 'image/jpeg');
            return assetStatus === 200 ? json(200, { ok: true, url: `/d/d1/assets/${'1'.repeat(64)}.jpg` }) : json(assetStatus, { error: 'doc_assets_full', message: 'This doc already stores 1000 images.' });
          }
          if (u.startsWith('/api/doc/versions')) return json(200, { ok: true, version: 1, url: '/d/d1/v/1' });
          if (u.startsWith('/api/doc/title')) return json(200, { ok: true });
          if (u.startsWith('/api/doc?')) return json(200, { ok: true });
          return json(404, {});
        };
        try {
          const out = await IMP.importPdfDocument(fileOf('r.pdf', threePages), '', { load: () => nodeLoad(), render: blobRender(() => 100) });
          return { calls, out };
        } catch (error) { return { calls, error }; } finally { globalThis.fetch = realFetch; }
      };
      const ok = await run(200);
      assert.ok(!ok.error, ok.error && ok.error.stack);
      assert.deepEqual(ok.calls.slice(0, 5), ['GET /api/doc/asset', 'POST /api/doc/create', 'PUT /api/doc/asset', 'PUT /api/doc/asset', 'PUT /api/doc/asset']);
      assert.ok(ok.calls.includes('POST /api/doc/versions'));
      const refused = await run(413);
      assert.equal(IMP.pdfErrorText(refused.error), 'This doc already stores 1000 images.');
      assert.ok(refused.calls.includes('DELETE /api/doc') && !refused.calls.includes('POST /api/doc/versions'), refused.calls.join());
    });
  }

  console.log('PDF import: the pdf.js the shell ships');
  await t('the built pdf.js chunk and its worker have no eval path (no eval(, no new Function()', async () => {
    const dir = path.join(ROOT, 'server/runtime/assets');
    const shipped = fs.readdirSync(dir).filter((f) => /^pdf(\.worker\.min)?-[\w-]+\.js$/.test(f) && !/^pdf-(markup|cmaps)-/.test(f));
    // The library chunk, the worker's loader and the worker itself.
    assert.ok(shipped.filter((f) => /^pdf-/.test(f)).length === 1 && shipped.filter((f) => /^pdf\.worker/.test(f)).length === 2, shipped.join());
    assert.ok(shipped.some((f) => fs.statSync(path.join(dir, f)).size > 1e6), 'the worker is among them');
    for (const file of shipped) {
      const src = fs.readFileSync(path.join(dir, file), 'utf8');
      assert.ok(!/\beval\s*\(/.test(src), `${file}: eval(`);
      assert.ok(!/new Function\s*\(/.test(src), `${file}: new Function(`);
    }
  });

  if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
  console.log('\nall passed');
})();
