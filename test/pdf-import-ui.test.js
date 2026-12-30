// Import a PDF in the browser (PDF phase 2, step 2), end to end against the
// local server (its real Content-Security-Policy) and the built shell:
//   - with the pdfImport flag, New › Doc lists "Import a PDF"; a PDF chosen
//     there becomes a doc of page images with their words over them, the
//     markup tdoc-new --from-pdf writes (lines where the CLI puts them when
//     poppler is installed), v1 over the blank scaffold, named after the file;
//   - pdf.js is not part of the page until a PDF is chosen, and its worker
//     runs under the CSP with no violation;
//   - a PDF dropped on My docs: the hint, "Import PDF", then the doc;
//   - a file named .pdf that is not one: the dialog says so, no doc;
//   - Chinese in a non-embedded font (UniGB-UCS2-H): 中文文档 in the text
//     layer, its CMap chunk fetched only then; a 14400 pt page renders on a
//     canvas of at most 4096 px;
//   - flag off: no "Import a PDF" row.
// Screenshots for the PR: TDOC_TEST_SCREENSHOTS=<dir>.
// Run with: node test/pdf-import-ui.test.js
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { root: tmp } = require('./helpers/temp-dirs');
const { requirePlaywrightOrSkip, reservePort } = require('./helpers/fixture-server');
const { makePdf, makeCjkPdf } = require('./helpers/make-pdf');
const { chromium } = requirePlaywrightOrSkip('pdf-import-ui.test.js');
const SHOTS = process.env.TDOC_TEST_SCREENSHOTS || '';
const ROOT = path.join(__dirname, '..');
const hasPoppler = ['pdftoppm', 'pdftotext'].every((cmd) => !spawnSync(cmd, ['-v'], { stdio: 'ignore' }).error);

let pass = 0, fail = 0;
async function test(name, fn) {
  if (process.env.TDOC_TEST_FILTER && !name.includes(process.env.TDOC_TEST_FILTER)) return;
  try { await fn(); console.log(`  ✓ ${name}`); pass++; } catch (error) { console.log(`  ✗ ${name}\n    ${error.stack || error.message}`); fail++; }
}
function assert(condition, message) { if (!condition) throw new Error(message); }
function waitForServer(port, timeout = 8000) {
  const deadline = Date.now() + timeout;
  return new Promise((resolve, reject) => {
    (function poll() {
      const req = http.get({ host: '127.0.0.1', port, path: '/' }, (res) => { res.resume(); resolve(); });
      req.on('error', () => { if (Date.now() > deadline) reject(new Error('server did not start')); else setTimeout(poll, 80); });
    })();
  });
}
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
// left/top/width of each line span, by its text.
function spanBoxes(html) {
  const out = new Map();
  for (const m of html.matchAll(/<span style="left:([\d.]+)%;top:([\d.]+)%;width:([\d.]+)%[^"]*">([^<]*)<\/span><br>/g)) {
    out.set(m[4], { left: Number(m[1]), top: Number(m[2]), width: Number(m[3]) });
  }
  return out;
}

(async () => {
  const docs = fs.mkdtempSync(path.join(tmp, 'pdf-import-docs-'));
  const files = fs.mkdtempSync(path.join(tmp, 'pdf-import-files-'));
  const PAGES = [
    ['Quarterly report', 'Revenue grew 12% in the third quarter.', 'Costs (fixed & variable) were <flat>.'],
    [],
    ['Appendix', 'Revenue grew again in the fourth quarter.'],
  ];
  const pdfBytes = makePdf(PAGES);
  const reportPdf = path.join(files, 'report.pdf');
  fs.writeFileSync(reportPdf, pdfBytes);
  const cjkPdf = path.join(files, '中文.pdf');
  fs.writeFileSync(cjkPdf, makeCjkPdf('UniGB-UCS2-H'));
  const hugePdf = path.join(files, 'poster.pdf');
  fs.writeFileSync(hugePdf, makePdf([['A poster', 'fourteen thousand points wide']], { width: 14400, height: 14400 }));

  const port = await reservePort();
  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js')], {
    env: { ...process.env, TDOC_DIR: docs, TDOC_PORT: String(port), TDOC_E2E_USER: 'owner' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const base = `http://127.0.0.1:${port}`;
  let browser;
  console.log('import a PDF in the browser');
  try {
    await waitForServer(port);
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await context.addInitScript(() => {
      window.__TDOC_FLAGS__ = { ...(window.__TDOC_FLAGS__ || {}), pdfImport: true };
      try { localStorage.setItem('tdoc-save-notice-dismissed', '1'); } catch {}
    });
    const page = await context.newPage();
    const errors = [];
    const csp = [];
    const pdfRequests = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) csp.push(m.text()); });
    const cmapRequests = [];
    page.on('request', (r) => {
      if (/\/assets\/pdf(\.worker)?[.-]/.test(r.url())) pdfRequests.push(r.url());
      if (/\/assets\/(UniGB|Adobe-GB1)-/.test(r.url())) cmapRequests.push(r.url());
    });
    const frameLoc = () => page.frameLocator('iframe[aria-label="Document content"]');
    const docFrame = () => page.frames().find((f) => f.url().includes('/frame'));
    const slugOf = () => new URL(page.url()).pathname.split('/')[2];
    const stored = (slug) => fs.readFileSync(path.join(docs, slug, 'v1', 'index.html'), 'utf8');
    const metaOf = (slug) => JSON.parse(fs.readFileSync(path.join(docs, slug, 'meta.json'), 'utf8'));

    await test('New › Doc › Import a PDF: the PDF becomes the --from-pdf doc, v1, named after the file; pdf.js loads only now, under the CSP', async () => {
      await page.goto(`${base}/`);
      await page.getByRole('button', { name: 'New', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Doc', exact: true }).click();
      const row = page.getByRole('menuitem', { name: /Import a PDF/ });
      await row.waitFor();
      await shot(page, 'hub-new-doc-menu-desktop');
      assert(!pdfRequests.length, `pdf.js is not part of the page before a PDF is chosen: ${pdfRequests}`);
      await page.keyboard.press('Escape');
      await page.setInputFiles('[data-testid="pdf-import-input"]', reportPdf);
      await page.waitForURL(/\/d\/[^/]+\/v\/\d+/, { timeout: 30000 });
      await frameLoc().locator('section.tdoc-pdf-page').nth(2).waitFor({ timeout: 15000 });
      assert(pdfRequests.some((u) => /pdf\.worker/.test(u)) && pdfRequests.some((u) => /\/pdf-/.test(u)), `pdf.js and its worker were fetched: ${pdfRequests}`);
      assert(!csp.length, `no CSP violation: ${csp.join(' | ')}`);
      assert(!/[?&]edit=1/.test(page.url()), `a PDF doc opens to read, not in Edit mode: ${page.url()}`);
      const slug = slugOf();
      const html = stored(slug);
      assert((html.match(/<section id="pdf-page-\d" class="tdoc-pdf-page" data-tdoc-pdf-page="\d"/g) || []).length === 3, 'three page sections');
      // The page images are stored beside the doc (the local twin of the
      // worker's doc assets), named by path, loaded lazily; nothing inlined.
      const paths = [...html.matchAll(/<img src="(\/d\/[^/]+\/assets\/([0-9a-f]{64})\.jpg)" alt="Page \d" loading="lazy" decoding="async"/g)];
      assert(paths.length === 3 && !html.includes('src="data:image'), 'three stored JPEG pages');
      for (const m of paths) assert(fs.existsSync(path.join(docs, slug, 'assets', `${m[2]}.jpg`)), `stored: ${m[1]}`);
      assert(html.includes('>Revenue grew 12% in the third quarter.</span><br>'), 'the words are in the doc');
      assert(html.includes('>Costs (fixed &amp; variable) were &lt;flat&gt;.</span><br>'), 'escaped');
      assert(/<html[^>]*data-tdoc-design="custom"/.test(html), 'custom design');
      const meta = metaOf(slug);
      assert(meta.versions.length === 1 && !meta.versions[0].blank, `the import replaced the blank scaffold: ${JSON.stringify(meta.versions)}`);
      assert(meta.title === 'report', `named after the file: ${meta.title}`);
      // The page images load in the (opaque-origin) frame and decode at the
      // stored top step (150 dpi of a 612 pt page).
      const frame = docFrame();
      const img = await frame.evaluate(async () => {
        const el = document.querySelector('#pdf-page-1 img');
        await el.decode();
        return { w: el.naturalWidth, h: el.naturalHeight, shown: el.getBoundingClientRect().width };
      });
      assert(Math.abs(img.w - Math.ceil(612 * 150 / 72)) <= 1 && img.shown > 300, JSON.stringify(img));
      // The words sit over the printed line: the span's box is where the
      // CLI (poppler) puts it.
      if (hasPoppler) {
        const cli = await import(path.join(ROOT, 'bin/lib/pdf-to-html.mjs'));
        const theirs = spanBoxes(cli.convertPdf(reportPdf).html);
        const ours = spanBoxes(html);
        assert(ours.size === theirs.size && ours.size === 5, `same lines: ${[...ours.keys()]} vs ${[...theirs.keys()]}`);
        for (const [text, box] of ours) {
          const other = theirs.get(text);
          assert(other, `poppler has "${text}"`);
          for (const k of ['left', 'top', 'width']) assert(Math.abs(box[k] - other[k]) <= 0.5, `"${text}" ${k}: ${box[k]}% vs ${other[k]}%`);
        }
      }
      await shot(page, 'pdf-doc-desktop');
      assert(!errors.length, errors.join('\n'));
    });

    await test('a PDF dropped on My docs: the hint, "Import PDF", then the doc', async () => {
      await page.goto(`${base}/`);
      await page.getByRole('button', { name: 'New', exact: true }).waitFor();
      const b64 = pdfBytes.toString('base64');
      const drag = (type) => page.evaluate(([data, kind]) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], 'dropped deck.pdf', { type: 'application/pdf' }));
        if (kind === 'enter') {
          window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
          window.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
        } else {
          window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        }
      }, [b64, type]);
      await drag('enter');
      const hint = page.locator('.sheet-drop-hint');
      await hint.waitFor();
      const hintText = await hint.textContent();
      assert(/Drop to import/.test(hintText) && /A PDF becomes a doc/.test(hintText), hintText);
      await shot(page, 'hub-drop-pdf-desktop');
      await drag('drop');
      const dialog = page.getByRole('dialog', { name: 'Import PDF' });
      await dialog.waitFor();
      assert(/dropped deck\.pdf/.test(await dialog.textContent()), 'the dialog names the file');
      await shot(page, 'hub-import-pdf-dialog-desktop');
      await dialog.getByRole('button', { name: 'Import PDF' }).click();
      await page.waitForURL(/\/d\/[^/]+\/v\/\d+/, { timeout: 30000 });
      await frameLoc().locator('section.tdoc-pdf-page').first().waitFor({ timeout: 15000 });
      assert(metaOf(slugOf()).title === 'dropped deck', 'named after the dropped file');
      assert(!csp.length, `no CSP violation: ${csp.join(' | ')}`);
    });

    await test('a file named .pdf that is not a PDF: the dialog says so and no doc is made', async () => {
      await page.goto(`${base}/`);
      await page.getByRole('button', { name: 'New', exact: true }).waitFor();
      const before = fs.readdirSync(docs).length;
      await page.evaluate(() => {
        const dt = new DataTransfer();
        dt.items.add(new File(['<html>not a pdf</html>'], 'fake.pdf', { type: 'application/pdf' }));
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      });
      const dialog = page.getByRole('dialog', { name: 'Import PDF' });
      await dialog.waitFor();
      await dialog.getByRole('button', { name: 'Import PDF' }).click();
      const failed = page.getByRole('dialog', { name: 'Could not import this PDF' });
      await failed.waitFor();
      assert(/fake\.pdf is not a PDF/.test(await failed.getByRole('alert').textContent()), 'says why');
      await shot(page, 'hub-import-pdf-error-desktop');
      assert(fs.readdirSync(docs).length === before, 'no doc made');
      await failed.getByRole('button', { name: 'Cancel' }).click();
      await failed.waitFor({ state: 'detached' });
    });

    await test('Chinese in a non-embedded font: 中文文档 is in the text layer; its CMaps load only for it', async () => {
      assert(!cmapRequests.length, `no CMap before a CJK PDF: ${cmapRequests}`);
      await page.goto(`${base}/`);
      await page.getByRole('button', { name: 'New', exact: true }).waitFor();
      await page.setInputFiles('[data-testid="pdf-import-input"]', cjkPdf);
      await page.waitForURL(/\/d\/[^/]+\/v\/\d+/, { timeout: 30000 });
      await frameLoc().locator('section.tdoc-pdf-page').first().waitFor({ timeout: 15000 });
      const html = stored(slugOf());
      assert(html.includes('>中文文档</span><br>') && html.includes('>ascii line</span><br>'), 'the Chinese words are in the doc');
      assert(cmapRequests.some((u) => /UniGB-UCS2-H/.test(u)) && cmapRequests.some((u) => /Adobe-GB1-UCS2/.test(u)), `CMaps fetched: ${cmapRequests}`);
      assert(metaOf(slugOf()).title === '中文', 'named after the file');
      // The page image has the characters too: the top of the page is not blank.
      // Read on the page's own origin (in the opaque frame the stored image
      // is cross-origin and would taint the canvas).
      const src = await docFrame().evaluate(() => document.querySelector('#pdf-page-1 img').getAttribute('src'));
      const inked = await page.evaluate(async (url) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        // 中文文档 sits at x 72-168 pt, y 68-98 pt from the top.
        const k = img.naturalWidth / 612;
        const d = g.getImageData(Math.round(72 * k), Math.round(66 * k), Math.round(96 * k), Math.round(34 * k)).data;
        let dark = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] < 128) dark++;
        return dark;
      }, src);
      assert(inked > 200, `the characters are drawn on the page image (${inked} dark pixels)`);
      assert(!csp.length, `no CSP violation: ${csp.join(' | ')}`);
      await shot(page, 'pdf-doc-cjk-desktop');
    });

    await test('text pdf.js cannot read (a CMap not bundled): the dialog says so before the doc opens', async () => {
      await page.goto(`${base}/`);
      await page.getByRole('button', { name: 'New', exact: true }).waitFor();
      const b64 = makeCjkPdf('90ms-RKSJ-H').toString('base64');
      await page.evaluate((data) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], 'sjis.pdf', { type: 'application/pdf' }));
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      }, b64);
      const dialog = page.getByRole('dialog', { name: 'Import PDF' });
      await dialog.getByRole('button', { name: 'Import PDF' }).click();
      await dialog.getByRole('status').filter({ hasText: "Some text in this PDF couldn't be read; it may be missing from the pages." }).waitFor({ timeout: 30000 });
      await shot(page, 'hub-import-pdf-notice-desktop');
      await dialog.getByRole('button', { name: 'Open doc' }).click();
      await page.waitForURL(/\/d\/[^/]+\/v\/\d+/, { timeout: 15000 });
      assert(stored(slugOf()).includes('>ascii line</span><br>'), 'the rest of the page imported');
    });

    await test('a 14400 pt page imports on a capped canvas (at most 4096 px a side)', async () => {
      await page.goto(`${base}/`);
      await page.getByRole('button', { name: 'New', exact: true }).waitFor();
      await page.setInputFiles('[data-testid="pdf-import-input"]', hugePdf);
      await page.waitForURL(/\/d\/[^/]+\/v\/\d+/, { timeout: 60000 });
      await frameLoc().locator('#pdf-page-1 img').waitFor({ timeout: 15000 });
      const img = await docFrame().evaluate(async () => { const el = document.querySelector('#pdf-page-1 img'); await el.decode(); return { w: el.naturalWidth, h: el.naturalHeight }; });
      assert(img.w <= 4096 && img.h <= 4096 && img.w * img.h <= 16e6 && img.w > 1000, JSON.stringify(img));
      assert(stored(slugOf()).includes('>fourteen thousand points wide</span><br>'), 'its words');
      assert(!errors.length, errors.join('\n'));
    });

    await test('the doc on a phone: pages fit the width, words over them', async () => {
      const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
      const p = await phone.newPage();
      const slug = fs.readdirSync(docs).find((s) => fs.existsSync(path.join(docs, s, 'meta.json')) && metaOf(s).title === 'report');
      await p.goto(`${base}/d/${slug}/v/1`);
      const frame = p.frameLocator('iframe[aria-label="Document content"]');
      await frame.locator('#pdf-page-1 img').waitFor();
      await p.waitForFunction(() => document.body.dataset.tdocReady === '1');
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'pdf-doc-phone.png') });
      const fit = await frame.locator('#pdf-page-1').evaluate((el) => ({ w: el.getBoundingClientRect().width, vw: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 }));
      assert(fit.w <= fit.vw && fit.w > 300 && !fit.overflow, JSON.stringify(fit));
      await phone.close();
    });

    await test('flag off: New › Doc has no "Import a PDF"', async () => {
      const plain = await browser.newContext({ viewport: { width: 1280, height: 860 } });
      await plain.addInitScript(() => { window.__TDOC_FLAGS__ = { pdfImport: false }; });
      const p = await plain.newPage();
      await p.goto(`${base}/`);
      await p.getByRole('button', { name: 'New', exact: true }).click();
      await p.getByRole('menuitem', { name: 'Doc', exact: true }).click();
      await p.getByRole('menuitem', { name: /Blank doc/ }).waitFor();
      assert(await p.getByRole('menuitem', { name: /Import a PDF/ }).count() === 0, 'no PDF row');
      assert(await p.locator('[data-testid="pdf-import-input"]').count() === 0, 'no PDF chooser');
      await plain.close();
    });
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
