// Comment on PDFs (phase 1): tdoc-new --from-pdf turns a PDF into a doc with
// one section per page (the page image, its words as transparent text over
// it), and a comment read tells an agent which page each comment is on.
//   - converter: poppler's word boxes parsed, text escaped, page ranges, the
//     50-page cap and the 2 MB version cap refused with what to do instead,
//     a scanned PDF (no text) published as images with a warning, not-a-PDF
//     refused; tdoc-new --from-pdf scaffolds a valid custom-design doc;
//   - server: GET /api/comments?version=all carries anchor_page for a quote
//     on a page (a repeated quote placed by its context), and for a comment
//     on a whole page (the section); get_comments shows "[PDF page N]" and pdf_page; a
//     doc that is not a PDF gets neither.
// The converter cases need poppler (pdftoppm, pdftotext) and say SKIP
// without it; the server cases build their HTML without poppler.
// Run with: node test/pdf-docs.test.js
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { root } = require('./helpers/temp-dirs');
const { makePdf } = require('./helpers/make-pdf');
const { loadWorker, makeEnv, issue, req } = require('./helpers/worker-harness');
const { guard } = require('./helpers/perf-budget');

const ROOT = path.join(__dirname, '..');
const hasPoppler = ['pdftoppm', 'pdftotext'].every((cmd) => {
  const r = spawnSync(cmd, ['-v'], { stdio: 'ignore' });
  return !r.error;
});

(async () => {
  const pdf = await import(path.join(ROOT, 'bin/lib/pdf-to-html.mjs'));
  let failed = 0;
  const t = async (name, fn) => { try { await fn(); console.log(`  ✓ ${name}`); } catch (error) { failed++; console.log(`  ✗ ${name}\n    ${String(error.stack || error.message).split('\n').slice(0, 6).join('\n    ')}`); } };
  const write = (name, pages) => { const file = path.join(root, name); fs.writeFileSync(file, makePdf(pages)); return file; };

  console.log('PDF docs: converter');
  await t('poppler word boxes: lines in order, words joined, entities decoded, empty pages kept', async () => {
    const xml = `<doc><page width="612.000000" height="792.000000"><flow><block><line xMin="72.0" yMin="57.6" xMax="212.0" yMax="76.1"><word xMin="72" yMin="57" xMax="154" yMax="76">Costs</word><word xMin="1" yMin="1" xMax="2" yMax="2">&amp;</word><word xMin="1" yMin="1" xMax="2" yMax="2">&lt;b&gt;</word></line></block></flow></page><page width="300.5" height="400.25"></page></doc>`;
    const pages = pdf.parseBboxLayout(xml);
    assert.equal(pages.length, 2);
    assert.deepEqual(pages[0].lines, [{ x0: 72, y0: 57.6, x1: 212, y1: 76.1, text: 'Costs & <b>' }]);
    assert.deepEqual(pages[1], { width: 300.5, height: 400.25, lines: [] });
  });

  await t('a page section: escaped text placed in % of the page, image id per page, nothing scriptable', async () => {
    const html = pdf.pageSection(4, { width: 612, height: 792, lines: [{ x0: 61.2, y0: 79.2, x1: 306, y1: 99.2, text: '<script>alert(1)</script> & "x"' }] }, 'data:image/jpeg;base64,AAAA');
    assert.match(html, /^<section id="pdf-page-4" class="tdoc-pdf-page" data-tdoc-pdf-page="4" style="aspect-ratio:612\/792">/);
    assert.match(html, /<img src="data:image\/jpeg;base64,AAAA" alt="Page 4"/);
    assert.match(html, /left:10%;top:10%;width:40%/);
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;'), html);
    assert.ok(!/<script/i.test(html));
  });

  await t('page ranges: one page, a range, open-ended; nonsense and out-of-range refused', async () => {
    assert.deepEqual(pdf.parsePageRange('', 9), { first: 1, last: 9 });
    assert.deepEqual(pdf.parsePageRange('3', 9), { first: 3, last: 3 });
    assert.deepEqual(pdf.parsePageRange('2-4', 9), { first: 2, last: 4 });
    assert.deepEqual(pdf.parsePageRange('5-', 9), { first: 5, last: 9 });
    assert.deepEqual(pdf.parsePageRange('5-99', 9), { first: 5, last: 9 });
    for (const bad of ['x', '0', '4-2', '10']) assert.throws(() => pdf.parsePageRange(bad, 9), /--pages/);
  });

  if (!hasPoppler) {
    console.log('  SKIP converter runs: poppler (pdftoppm, pdftotext) not installed');
  } else {
    const report = write('report.pdf', [
      ['Quarterly report', 'Revenue grew 12% in the third quarter.', 'Costs (fixed & variable) were flat.'],
      [],
      ['Appendix', 'Revenue grew again in the fourth quarter.'],
    ]);

    await t('a 3-page PDF: three sections in order, its words as text, a warning for the page with none', async () => {
      const out = pdf.convertPdf(report, { title: 'Q3 <report>' });
      assert.equal(out.pages, 3);
      assert.deepEqual([...out.html.matchAll(/data-tdoc-pdf-page="(\d+)"/g)].map((m) => m[1]), ['1', '2', '3']);
      assert.equal((out.html.match(/<img src="data:image\/jpeg;base64,/g) || []).length, 3);
      assert.ok(out.html.includes('>Revenue grew 12% in the third quarter.</span>'), 'line text missing');
      assert.ok(out.html.includes('>Costs (fixed &amp; variable) were flat.</span>'), 'text not escaped');
      assert.ok(out.html.includes('<title>Q3 &lt;report&gt;</title>'));
      assert.equal(out.step.dpi, pdf.RENDER_STEPS[0].dpi);
      assert.ok(out.warnings.some((w) => /no text on page 2/.test(w)), out.warnings.join('\n'));
      assert.ok(!/<script/i.test(out.html));
    });

    await t('--pages: only those pages, numbered as in the PDF', async () => {
      const out = pdf.convertPdf(report, { pages: '3' });
      assert.deepEqual([...out.html.matchAll(/data-tdoc-pdf-page="(\d+)"/g)].map((m) => m[1]), ['3']);
      assert.ok(out.html.includes('Appendix'));
    });

    await t('a scanned PDF (no text layer) still publishes its pages, with a warning', async () => {
      const out = pdf.convertPdf(write('scan.pdf', [[], []]));
      assert.equal(out.pages, 2);
      assert.equal(out.words, 0);
      assert.ok(out.warnings.some((w) => /no text layer/.test(w) && /whole page/.test(w)), out.warnings.join('\n'));
    });

    await t('too many pages: refused with the --pages way out', async () => {
      assert.throws(() => pdf.convertPdf(report, { maxPages: 2 }), (e) => e.name === 'PdfImportError' && /3 pages/.test(e.message) && /--pages 1-2/.test(e.message));
    });

    await t('too large for one version even at the lowest resolution: refused with how many pages fit', async () => {
      assert.throws(() => pdf.convertPdf(report, { maxBytes: 9000 }), (e) => e.name === 'PdfImportError' && /too large for one doc/.test(e.message) && /--pages/.test(e.message));
    });

    await t('a larger PDF steps the resolution down until it fits, and says so', async () => {
      const big = pdf.convertPdf(report);
      const out = pdf.convertPdf(report, { maxBytes: big.bytes - 1 });
      assert.ok(out.bytes < big.bytes);
      assert.ok(out.step.dpi < pdf.RENDER_STEPS[0].dpi);
      assert.ok(out.warnings.some((w) => /dpi to fit/.test(w)));
    });

    await t('not a PDF: refused', async () => {
      const file = path.join(root, 'fake.pdf');
      fs.writeFileSync(file, '<html>no</html>');
      assert.throws(() => pdf.convertPdf(file), /is not a PDF/);
    });

    await t('tdoc-new --from-pdf scaffolds a custom-design doc titled after the file; --pages without it is refused', async () => {
      const tdocs = path.join(root, 'tdocs');
      const env = { ...process.env, TDOC_DIR: tdocs };
      const out = execFileSync(path.join(ROOT, 'bin/tdoc-new'), ['--slug', 'q3-report', '--from-pdf', report, '--no-server', '--quiet'], { env, stdio: 'pipe' }).toString();
      const html = fs.readFileSync(path.join(tdocs, 'q3-report/v1/index.html'), 'utf8');
      assert.ok(out.trim().endsWith('q3-report/v1/index.html'), out);
      assert.match(html, /<html[^>]*data-tdoc-design="custom"/);
      assert.equal((html.match(/data-tdoc-pdf-page="/g) || []).length, 3);
      assert.equal(JSON.parse(fs.readFileSync(path.join(tdocs, 'q3-report/meta.json'), 'utf8')).title, 'report');
      const bad = spawnSync(path.join(ROOT, 'bin/tdoc-new'), ['--slug', 'x', '--html-file', report, '--pages', '1', '--no-server'], { env });
      assert.notEqual(bad.status, 0);
      assert.match(String(bad.stderr), /--pages goes with --from-pdf/);
    });
  }

  console.log('PDF docs: the page a comment is on');
  const mod = await loadWorker();
  const worker = mod.default;
  const env = makeEnv(mod.CommentsStore, { PUBLIC_HOST: 'tdoc.dev', TDOC_REMOTE_MCP: '1' });
  const O = { Origin: 'https://tdoc.dev' };
  const call = async (p, o = {}) => {
    const r = await worker.fetch(req(p, o), env, { waitUntil() {} });
    const text = await r.text();
    let body = null; try { body = JSON.parse(text); } catch {}
    return { status: r.status, body, text };
  };
  const julie = await issue(worker, env, 'julie');
  const upload = async (slug, version, html) => {
    const r = await call('/api/upload', { method: 'POST', token: julie.token, body: { slug, version, html, meta: { title: slug } } });
    assert.equal(r.status, 200, r.text);
  };
  const post = async (slug, text, anchor, version = 1) => {
    const r = await call('/api/comments', { method: 'POST', cookie: julie.cookie, headers: O, body: { slug, version, text, anchor } });
    assert.equal(r.status, 200, r.text);
    return r.body.id;
  };
  const mcp = async (name, args) => {
    const r = await call('/mcp', { method: 'POST', token: julie.token, headers: { Accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
    return (r.body || JSON.parse(/data: (.*)/.exec(r.text)[1])).result;
  };
  const line = (page, y, text) => ({ x0: 72, y0: y, x1: 400, y1: y + 12, text });
  const IMG = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
  const PAGES = [
    { width: 612, height: 792, lines: [line(1, 60, 'Quarterly report'), line(1, 90, 'Revenue grew 12% in the third quarter.')] },
    { width: 612, height: 792, lines: [] },
    { width: 612, height: 792, lines: [line(3, 60, 'Appendix'), line(3, 90, 'Revenue grew again in the fourth quarter.'), line(3, 110, 'Margins & cash <held>.')] },
  ];
  // A trailing script/style after the last page is not page text.
  const pdfHtml = pdf.documentHtml('Report', PAGES.map((p, i) => pdf.pageSection(i + 1, p, IMG))).replace('</main>', '</main><style>.x{content:"Revenue grew"}</style><p>Trailing words</p>');

  await upload('pdf-report', 1, pdfHtml);
  await upload('plain-doc', 1, '<!doctype html><html><body><h1>Plain</h1><p>Revenue grew 12% in the third quarter.</p></body></html>');
  const ids = {
    unique: await post('pdf-report', 'Source?', { kind: 'text', text: 'Margins & cash <held>.', context_before: 'in the fourth quarter. ', context_after: '' }),
    first: await post('pdf-report', 'Which revenue?', { kind: 'text', text: 'Revenue grew', context_before: 'Quarterly report ', context_after: ' 12% in the' }),
    later: await post('pdf-report', 'Again?', { kind: 'text', text: 'Revenue grew', context_before: 'third quarter. Appendix ', context_after: ' again in the' }),
    across: await post('pdf-report', 'Spans', { kind: 'text', text: 'third quarter. Appendix', context_before: '12% in the ', context_after: ' Revenue' }),
    image: await post('pdf-report', 'Blank page?', { kind: 'element', selector: '#pdf-page-2', label: 'section', tag: 'section' }),
    // A box past the page's right and bottom edges is cut at them.
    edge: await post('pdf-report', 'Corner', { kind: 'element', selector: '#pdf-page-1', label: 'Area', tag: 'section', region: { frac: { x: 0.8, y: 0.9, width: 0.5, height: 0.4 } } }),
    // A box drawn on page 3 (the shell's anchorFromSelection for a region).
    box: await post('pdf-report', 'This figure?', { kind: 'element', selector: '#pdf-page-3', label: 'Area 220×90 · “Revenue grew again”', tag: 'section', text: 'Revenue grew again', region: { frac: { x: 0.12, y: 0.3, width: 0.36, height: 0.25 }, container_text: 'Appendix' } }),
    gone: await post('pdf-report', 'Lost', { kind: 'text', text: 'not in the document', context_before: '', context_after: '' }),
    trailing: await post('pdf-report', 'After the pages', { kind: 'text', text: 'Trailing words', context_before: '', context_after: '' }),
    whole: await post('pdf-report', 'Overall fine', { kind: 'document' }),
  };
  const plainId = await post('plain-doc', 'Plain comment', { kind: 'text', text: 'Revenue grew', context_before: 'Plain ', context_after: ' 12%' });

  await t('the doc is stamped as a PDF with its page count; a plain doc is not', async () => {
    const meta = async (slug) => JSON.parse(await env.META.get(`meta:${slug}`));
    assert.equal((await meta('pdf-report')).preview.pdf_pages, 3);
    assert.equal('pdf_pages' in (await meta('plain-doc')).preview, false);
  });

  await t('GET /api/comments?version=all: anchor_page for quotes (repeats placed by context), page images, and none otherwise', async () => {
    const r = await call('/api/comments?slug=pdf-report&version=all', { token: julie.token });
    assert.equal(r.status, 200, r.text);
    const page = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, r.body.find((c) => c.id === id).anchor_page]));
    assert.deepEqual(page, { unique: 3, first: 1, later: 3, across: 1, image: 2, edge: 1, box: 3, gone: undefined, trailing: undefined, whole: undefined });
    // The box itself is kept on the anchor, as fractions of the page.
    assert.deepEqual(r.body.find((c) => c.id === ids.box).anchor.region.frac, { x: 0.12, y: 0.3, width: 0.36, height: 0.25 });
    const plain = (await call('/api/comments?slug=plain-doc&version=all', { token: julie.token })).body;
    assert.equal(plain.find((c) => c.id === plainId).anchor_page, undefined);
  });

  await t('the browser\'s per-version read is unchanged (no page lookup there)', async () => {
    const r = await call('/api/comments?slug=pdf-report&version=1', { cookie: julie.cookie, headers: O });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.every((c) => c.anchor_page === undefined));
  });

  await t('get_comments: "[PDF page N]" after the quote, pdf_page in the data', async () => {
    const result = await mcp('get_comments', { slug: 'pdf-report' });
    const text = result.content.map((c) => c.text || '').join('\n');
    const lineOf = (id) => text.split('\n').find((l) => l.startsWith(`[${id}]`));
    assert.match(lineOf(ids.unique), / on "Margins & cash <held>\." \[PDF page 3\] \(open\): Source\?/);
    assert.match(lineOf(ids.first), /\[PDF page 1\]/);
    assert.match(lineOf(ids.image), /\[PDF page 2\] \(open\)/);
    assert.match(lineOf(ids.box), / on "Revenue grew again" \[PDF page 3, region x 12–48%, y 30–55% of the page\] \(open\): This figure\?/);
    assert.doesNotMatch(lineOf(ids.gone), /PDF page/);
    const data = result.structuredContent.comments;
    assert.equal(data.find((c) => c.id === ids.later).pdf_page, 3);
    assert.equal('pdf_page' in data.find((c) => c.id === ids.whole), false);
    assert.deepEqual(data.find((c) => c.id === ids.box).pdf_region, { x: 0.12, y: 0.3, width: 0.36, height: 0.25 });
    assert.equal(data.find((c) => c.id === ids.box).pdf_page, 3);
    assert.equal('pdf_region' in data.find((c) => c.id === ids.image), false);
    assert.deepEqual(data.find((c) => c.id === ids.edge).pdf_region, { x: 0.8, y: 0.9, width: 0.2, height: 0.1 });
    assert.match(lineOf(ids.edge), /\[PDF page 1, region x 80–100%, y 90–100% of the page\]/);
    const plain = await mcp('get_comments', { slug: 'plain-doc' });
    assert.doesNotMatch(plain.content.map((c) => c.text || '').join('\n'), /PDF page/);
  });

  await t('a new version that is no longer a PDF stops the lookup', async () => {
    await upload('pdf-report', 2, '<!doctype html><html><body><h1>Rewritten</h1><p>Prose now.</p></body></html>');
    const r = await call('/api/comments?slug=pdf-report&version=all', { token: julie.token });
    assert.ok(r.body.every((c) => c.anchor_page === undefined));
  });

  await t('crafted markup stays linear: 500 KB of unclosed <section tags, and of page sections full of unclosed tags, publish and read fast', async () => {
    // A regex over the tags (<section\b[^>]*?...) took 6.5 s on 200 KB of
    // unclosed tags; every publish runs this scan (the preview stamp).
    const unclosed = `<!doctype html><html><body><p>data-tdoc-pdf-page="1"</p>${'<section data-x '.repeat(32000)}</body></html>`;
    const pages = `<!doctype html><html><body>${'<section data-tdoc-pdf-page="7"><span>w <'.repeat(12000)}</body></html>`;
    assert.ok(unclosed.length > 500000 && pages.length > 450000);
    let t0 = Date.now();
    await upload('hostile-unclosed', 1, unclosed);
    const unclosedMs = Date.now() - t0;
    t0 = Date.now();
    await upload('hostile-pages', 1, pages);
    const pagesMs = Date.now() - t0;
    const stamp = JSON.parse(await env.META.get('meta:hostile-pages')).preview.pdf_pages;
    assert.equal(stamp, 1000, 'pages are capped at 1000');
    assert.equal('pdf_pages' in JSON.parse(await env.META.get('meta:hostile-unclosed')).preview, false);
    await post('hostile-pages', 'Hostile', { kind: 'text', text: 'w', context_before: '', context_after: '' });
    t0 = Date.now();
    const r = await call('/api/comments?slug=hostile-pages&version=all', { token: julie.token });
    const readMs = Date.now() - t0;
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body[0].anchor_page, 7);
    // Whole routes (upload does far more than this scan); a quadratic scan
    // would take tens of seconds here.
    guard('pdf pages: publish 500 KB of unclosed <section tags', unclosedMs, 1500);
    guard('pdf pages: publish 470 KB of page sections with unclosed tags', pagesMs, 1500);
    guard('pdf pages: version=all read of that doc', readMs, 600);
  });

  if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
  console.log('\nall passed');
})().catch((error) => { console.error(error); process.exit(1); });
