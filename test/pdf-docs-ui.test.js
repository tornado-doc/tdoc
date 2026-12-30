// Comment on PDFs (phase 1), in a browser: a doc made by tdoc-new --from-pdf
// shows each page as an image with its words over it; a drag over those
// words is an ordinary quote comment, saved with the words selected,
// marked on the page after a reload, and read back with its page number.
// A drag across two lines quotes both, with a space between them; the
// page's hover pill comments on the whole page; a box drawn on a page off
// its words is an area comment on that page, drawn again when opened. Desktop
// and phone widths. Real worker routes behind a local server, the built
// runtimes, chromium. The PDF comes from poppler when it is installed;
// without it the same markup is built from fixed word boxes.
// With poppler, every case runs twice: on the doc with its page images
// inlined, and on the doc with them stored beside it (doc assets, uploaded
// through tdoc-publish's helper, read by the sandboxed frame with its key).
// Then, stored images only: a private doc's pages load for its owner in the
// opaque-origin frame (and a path without the key does not, the session
// cookie staying home), not for another account or a stranger, and for
// anyone once the doc is shared by link.
// Run with: node test/pdf-docs-ui.test.js
const assert = require('assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawnSync } = require('child_process');
const { requirePlaywrightOrSkip } = require('./helpers/fixture-server');
const { root } = require('./helpers/temp-dirs');
const { makePdf } = require('./helpers/make-pdf');
const { loadWorker, makeEnv } = require('./helpers/worker-harness');
const { loadRuntimeAssets } = require('../server/runtime-assets');

const pw = requirePlaywrightOrSkip('pdf-docs-ui.test.js');
const SHOTS = process.env.TDOC_UI_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const TDOC = 'https://tdoc.dev';
const ROOT = path.join(__dirname, '..');
const PAGES = [
  ['Quarterly report', 'Revenue grew 12% in the third quarter.', 'Costs were flat across every region.'],
  ['Appendix', 'Revenue grew again in the fourth quarter.', 'Margins held at forty percent.'],
];

async function startServer(worker, env) {
  const assets = loadRuntimeAssets();
  const byPath = new Map(assets.all.map((a) => [a.path, a]));
  const server = http.createServer(async (request, res) => {
    const pathname = request.url.split('?')[0];
    const asset = byPath.get(pathname);
    if (asset) { res.setHeader('content-type', asset.type); return res.end(fs.readFileSync(asset.file)); }
    const chunks = [];
    try { for await (const chunk of request) chunks.push(chunk); } catch { return; }
    const headers = { ...request.headers, host: 'tdoc.dev' };
    if (headers.origin) headers.origin = TDOC;
    delete headers.referer;
    const response = await worker.fetch(new Request(`${TDOC}${request.url}`, {
      method: request.method, headers, redirect: 'manual',
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : Buffer.concat(chunks),
    }), env, { waitUntil() {} });
    const type = response.headers.get('content-type') || '';
    let body = Buffer.from(await response.arrayBuffer());
    if (type.includes('text/html')) {
      body = Buffer.from(body.toString('utf8')
        .replaceAll('__TDOC_SHELL_RUNTIME_JS_PATH__', assets.js.path)
        .replaceAll('__TDOC_SHELL_RUNTIME_CSS_PATH__', assets.css.path));
    }
    response.headers.forEach((value, key) => {
      if (['content-length', 'content-encoding', 'content-security-policy'].includes(key)) return;
      res.setHeader(key, key === 'location' ? value.replace(TDOC, '') : value);
    });
    res.statusCode = response.status;
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function pdfDocHtml() {
  const pdf = await import(path.join(ROOT, 'bin/lib/pdf-to-html.mjs'));
  const poppler = !spawnSync('pdftoppm', ['-v'], { stdio: 'ignore' }).error && !spawnSync('pdftotext', ['-v'], { stdio: 'ignore' }).error;
  if (poppler) {
    const file = path.join(root, 'report.pdf');
    fs.writeFileSync(file, makePdf(PAGES));
    // The stored form: the pages as files (tdoc-new --from-pdf), stored per
    // slug at upload time below.
    const storedDir = path.join(root, 'stored-report');
    fs.mkdirSync(storedDir, { recursive: true });
    const storedHtml = pdf.convertPdf(file, { title: 'Report', assetsDir: path.join(storedDir, 'pdf-pages') }).html;
    return { html: pdf.convertPdf(file, { title: 'Report' }).html, poppler, storedHtml, storedDir };
  }
  // The boxes make-pdf's lines get from pdftotext: 20 pt title, 12 pt lines.
  const svg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="612" height="792"><rect width="612" height="792" fill="#fff"/></svg>')}`;
  const sections = PAGES.map((lines, p) => pdf.pageSection(p + 1, {
    width: 612, height: 792,
    lines: lines.map((text, i) => (i === 0 ? { x0: 72, y0: 57.6, x1: 72 + text.length * 10, y1: 76.1, text } : { x0: 72, y0: 63.4 + i * 24, x1: 72 + text.length * 6, y1: 74.5 + i * 24, text })),
  }, svg));
  return { html: pdf.documentHtml('Report', sections), poppler };
}

(async () => {
  console.log('PDF docs in a browser: select words on a page, comment, read the page back');
  const mod = await loadWorker();
  const worker = mod.default;
  const env = makeEnv(mod.CommentsStore, { PUBLIC_HOST: 'tdoc.dev', TDOC_EMAIL_ALIAS_SECRET: 'pdf-docs-ui-asset-key' });
  const call = async (p, o = {}) => {
    const r = await worker.fetch(new Request(`${TDOC}${p}`, { method: o.method || 'GET', headers: { ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}), ...(o.cookie ? { cookie: o.cookie, origin: TDOC } : {}), 'Content-Type': 'application/json' }, body: o.body ? JSON.stringify(o.body) : undefined }), env, {});
    let body = null; try { body = await r.json(); } catch {} return { status: r.status, body };
  };
  const sid = 'a'.repeat(32);
  await env.META.put(`session:${sid}`, JSON.stringify({ login: 'julie', name: 'julie', email: 'julie@tdoc.test', avatar_url: '', created: new Date().toISOString() }));
  const cookie = `tdoc_sid=${sid}`;
  const token = (await call('/api/hosted/token', { method: 'POST', cookie, body: { label: 'julie' } })).body.token;
  const { html, poppler, storedHtml, storedDir } = await pdfDocHtml();
  if (!poppler) console.log('  (poppler not installed: markup built from fixed word boxes; SKIP the stored-image runs)');
  const assetsHelper = await import(path.join(ROOT, 'bin/lib/doc-assets.mjs'));
  let mode = 'inline';
  const upload = async (slug, access) => {
    let doc = html;
    if (mode === 'stored') {
      const fetchImpl = async (url, init = {}) => worker.fetch(new Request(url, init), env, { waitUntil() {} });
      doc = (await assetsHelper.storePageImages({ base: TDOC, token, slug, html: storedHtml, dir: storedDir, fetchImpl })).html;
      assert.ok(/\/assets\/[0-9a-f]{64}\.jpg/.test(doc) && !doc.includes('src="data:image'), 'stored page images');
    }
    const r = await call('/api/upload', { method: 'POST', token, body: { slug, version: 1, html: doc, meta: { title: 'Report', ...(access ? { access } : {}) } } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  const allComments = async (slug) => (await call(`/api/comments?slug=${slug}&version=all`, { token })).body;
  const savedComment = async (slug, text, timeout = 10000) => {
    const until = Date.now() + timeout;
    for (;;) {
      const hit = (await allComments(slug)).find((c) => c.text === text);
      if (hit) return hit;
      if (Date.now() > until) throw new Error(`"${text}" was never saved on ${slug}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  const { server, base } = await startServer(worker, env);
  let failed = 0;
  const t = async (name, fn) => { try { await fn(); console.log(`  ✓ ${name}`); } catch (error) { failed++; console.log(`  ✗ ${name}\n    ${String(error.message).split('\n').slice(0, 8).join('\n    ')}`); } };
  const chromium = await pw.chromium.launch({ headless: true });
  const shot0 = async (page, name) => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, `pdf-${name}.png`) }); } };
  let n = 0;

  for (const run of (poppler ? ['inline', 'stored'] : ['inline']).flatMap((m) => [1280, 390].map((w) => [m, w]))) {
    const [runMode, width] = run;
    mode = runMode;
    const tag = `chromium-${width}${mode === 'stored' ? '-stored' : ''}`;
    const phone = width < 700;
    const open = async () => {
      const ctx = await chromium.newContext(phone ? { viewport: { width, height: 844 }, hasTouch: true } : { viewport: { width, height: 900 } });
      await ctx.addCookies([{ name: 'tdoc_sid', value: sid, url: base }]);
      const page = await ctx.newPage();
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      return { ctx, page };
    };
    const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, `pdf-${tag}-${name}.png`) }); } };
    const openDoc = async (page, slug) => {
      await page.goto(`${base}/d/${slug}`);
      await page.frameLocator('iframe').locator('.tdoc-pdf-page').first().waitFor({ timeout: 15000 });
      await page.waitForFunction(() => document.body.dataset.tdocReady === '1');
      const frame = page.frames().find((f) => /\/frame/.test(f.url()));
      // Stored: the first page's image really loads in the sandboxed frame.
      if (mode === 'stored') await frame.waitForFunction(() => { const i = document.querySelector('#pdf-page-1 img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 10000 });
      return frame;
    };
    // Where some words of one text line sit, in page coordinates.
    const wordsBox = async (page, frame, lineText, from, to) => {
      const frameBox = await page.locator('iframe.tdoc-doc-frame').boundingBox();
      const r = await frame.evaluate(({ lineText, from, to }) => {
        const span = [...document.querySelectorAll('.tdoc-pdf-text > span')].find((s) => s.textContent === lineText);
        span.scrollIntoView({ block: 'center' });
        const node = span.firstChild;
        const range = document.createRange();
        const a = lineText.indexOf(from);
        const b = lineText.indexOf(to) + to.length;
        range.setStart(node, a); range.setEnd(node, a + 1);
        const first = range.getBoundingClientRect();
        range.setStart(node, b - 1); range.setEnd(node, b);
        const last = range.getBoundingClientRect();
        return { x0: first.left + 1, y0: first.top + first.height / 2, x1: last.right - 1, y1: last.top + last.height / 2 };
      }, { lineText, from, to });
      return { x0: frameBox.x + r.x0, y0: frameBox.y + r.y0, x1: frameBox.x + r.x1, y1: frameBox.y + r.y1 };
    };
    const drag = async (page, frame, box) => {
      if (phone) {
        // Touch has no drag-select in headless chromium: select the same
        // words as a long-press would, then let the frame report it.
        const frameBox = await page.locator('iframe.tdoc-doc-frame').boundingBox();
        await frame.evaluate(({ x0, y0, x1, y1 }) => {
          const caret = (x, y) => document.caretRangeFromPoint(x, y);
          const a = caret(x0, y0), b = caret(x1, y1);
          const range = document.createRange();
          range.setStart(a.startContainer, a.startOffset);
          range.setEnd(b.startContainer, b.startOffset + 1);
          const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
          document.dispatchEvent(new Event('selectionchange'));
          document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
          document.dispatchEvent(new TouchEvent('touchend', { bubbles: true }));
        }, { x0: box.x0 - frameBox.x, y0: box.y0 - frameBox.y, x1: box.x1 - frameBox.x, y1: box.y1 - frameBox.y });
        return;
      }
      await page.mouse.move(box.x0, box.y0);
      await page.mouse.down();
      await page.mouse.move(box.x1, box.y1, { steps: 10 });
      await page.mouse.up();
    };
    const comment = async (page, text) => {
      const composer = page.locator('.tdoc-popup textarea').first();
      await composer.waitFor({ timeout: 8000 });
      return composer;
    };

    await t(`${tag}: words on page 2 selected over the image become a quote comment, saved with page 2 and marked after a reload`, async () => {
      const slug = `pdf-${++n}`;
      await upload(slug);
      const { ctx, page } = await open();
      const frame = await openDoc(page, slug);
      await shot(page, 'doc');
      await drag(page, frame, await wordsBox(page, frame, PAGES[1][1], 'grew', 'fourth'));
      const composer = await comment(page);
      await shot(page, 'composer');
      await composer.fill(`Which quarter? ${tag}`);
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
      const saved = await savedComment(slug, `Which quarter? ${tag}`);
      assert.equal(saved.anchor.kind, 'text');
      assert.equal(saved.anchor.text.replace(/\s+/g, ' ').trim(), 'grew again in the fourth', JSON.stringify(saved.anchor));
      assert.equal(saved.anchor_page, 2, JSON.stringify(saved));
      // Reload: the quote is found again and marked on the page.
      const again = await openDoc(page, slug);
      await again.waitForFunction(() => {
        for (const [name, h] of CSS.highlights) if (/tdoc/.test(name) && !/pending|selecting/.test(name) && h.size) return true;
        return false;
      }, null, { timeout: 10000 });
      if (!phone) {
        // The rail draws only the pins in view: bring page 2's words there.
        await again.evaluate((text) => [...document.querySelectorAll('.tdoc-pdf-text > span')].find((s) => s.textContent === text).scrollIntoView({ block: 'center' }), PAGES[1][1]);
        const pin = page.locator(`.tdoc-pin[data-id="${saved.id}"]`);
        await pin.waitFor({ timeout: 10000 });
        assert.equal(await pin.evaluate((el) => el.classList.contains('tdoc-pin-lost')), false, 'the quote was not found again');
      }
      await shot(page, 'marked');
      assert.deepEqual(page.errors, []);
      await ctx.close();
    });

    // A box on a page, off its words: the existing area comment, measured on
    // the page section (#pdf-page-N), so its fractions are of the page image.
    // Page 1's lower half has no words (the figure of a real PDF).
    const pageBox = async (page, frame, n, fx0, fy0, fx1, fy1) => {
      const frameBox = await page.locator('iframe.tdoc-doc-frame').boundingBox();
      // The region asked for is brought to the middle of the view, not the
      // page: a page is taller than the window at 1280 (a PDF doc is a
      // 900px-wide custom design), so centring the page would put a region
      // near its top or bottom off screen.
      const r = await frame.evaluate(({ n, fy0, fy1 }) => {
        const el = document.querySelector(`#pdf-page-${n}`);
        const mark = document.createElement('i');
        mark.style.cssText = `position:absolute;left:0;width:1px;top:${fy0 * 100}%;height:${(fy1 - fy0) * 100}%`;
        el.appendChild(mark);
        mark.scrollIntoView({ block: 'center' });
        mark.remove();
        const b = el.getBoundingClientRect();
        return { left: b.left, top: b.top, width: b.width, height: b.height };
      }, { n, fy0, fy1 });
      return {
        x0: frameBox.x + r.left + r.width * fx0, y0: frameBox.y + r.top + r.height * fy0,
        x1: frameBox.x + r.left + r.width * fx1, y1: frameBox.y + r.top + r.height * fy1,
      };
    };
    const near = (a, b) => Math.abs(a - b) < 0.02;
    await t(`${tag}: a box drawn on page 1 off its words is an area comment saved with page 1 and the box as fractions of the page, drawn again when opened`, async () => {
      const slug = `pdf-${++n}`;
      await upload(slug);
      const { ctx, page } = await open();
      const frame = await openDoc(page, slug);
      const box = await pageBox(page, frame, 1, 0.2, 0.5, 0.6, 0.8);
      if (phone) {
        // Touch: hold, then drag (selection/pick-gesture.js PICK_HOLD_MS).
        const frameBox = await page.locator('iframe.tdoc-doc-frame').boundingBox();
        const at = (x, y) => ({ x: x - frameBox.x, y: y - frameBox.y });
        const a = at(box.x0, box.y0), b = at(box.x1, box.y1);
        await frame.evaluate(async ({ a, b }) => {
          const fire = (type, p) => {
            const target = document.elementFromPoint(p.x, p.y) || document.body;
            target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: p.x, clientY: p.y }));
          };
          fire('pointerdown', a);
          await new Promise((r) => setTimeout(r, 600));
          for (let i = 1; i <= 8; i++) fire('pointermove', { x: a.x + (b.x - a.x) * i / 8, y: a.y + (b.y - a.y) * i / 8 });
          fire('pointerup', b);
        }, { a, b });
      } else {
        await page.mouse.move(box.x0, box.y0);
        await page.mouse.down();
        await page.mouse.move(box.x1, box.y1, { steps: 10 });
        await page.mouse.up();
      }
      // No words were selected along the way: it is a box, not a quote.
      assert.equal(await frame.evaluate(() => String(getSelection())), '');
      const composer = await comment(page);
      // The composer names the page, and the box stays drawn while it is open.
      assert.match(await page.locator('.tdoc-popup').first().innerText(), /Area \d+×\d+ · page 1/);
      assert.equal(await frame.evaluate(() => { const m = document.querySelector('.tdoc-region-pending'); return !!m && m.style.display !== 'none'; }), true, 'the box is not drawn while composing');
      await shot(page, 'box-composer');
      await composer.fill(`This figure ${tag}`);
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
      const saved = await savedComment(slug, `This figure ${tag}`);
      assert.equal(saved.anchor.kind, 'element', JSON.stringify(saved.anchor));
      assert.equal(saved.anchor.selector, '#pdf-page-1');
      assert.match(saved.anchor.label, /^Area \d+×\d+ · page 1$/);
      // Posted: the composing box is gone.
      await frame.waitForFunction(() => { const m = document.querySelector('.tdoc-region-pending'); return !m || m.style.display === 'none'; }, null, { timeout: 5000 });
      const f = saved.anchor.region && saved.anchor.region.frac;
      assert.ok(f && near(f.x, 0.2) && near(f.y, 0.5) && near(f.width, 0.4) && near(f.height, 0.3), JSON.stringify(saved.anchor.region));
      assert.equal(saved.anchor_page, 1);
      // Opened again from a link: the box is drawn where it was, on the page.
      await page.goto(`${base}/d/${slug}?comment=${saved.id}`);
      const again = page.frames().find((fr) => /\/frame/.test(fr.url())) || page.frames()[1];
      const mark = await (async () => {
        const until = Date.now() + 10000;
        for (;;) {
          const fr = page.frames().find((x) => /\/frame/.test(x.url()));
          const m = fr && await fr.evaluate(() => {
            const el = document.querySelector('.tdoc-region-mark');
            const pg = document.querySelector('#pdf-page-1');
            if (!el || el.style.display === 'none' || !pg) return null;
            const a = el.getBoundingClientRect(), p = pg.getBoundingClientRect();
            return { x: (a.left - p.left) / p.width, y: (a.top - p.top) / p.height, width: a.width / p.width, height: a.height / p.height };
          }).catch(() => null);
          if (m) return m;
          if (Date.now() > until) throw new Error('the box was not drawn when the comment opened');
          await new Promise((r) => setTimeout(r, 100));
        }
      })();
      void again;
      assert.ok(near(mark.x, 0.2) && near(mark.y, 0.5) && near(mark.width, 0.4) && near(mark.height, 0.3), JSON.stringify(mark));
      await shot(page, 'box-open');
      assert.deepEqual(page.errors, []);
      await ctx.close();
    });

    if (!phone) {
      await t(`${tag}: a box across a page's words names the page first; a touch press cancelled mid-box does not block the next text selection`, async () => {
        const slug = `pdf-${++n}`;
        await upload(slug);
        const { ctx, page } = await open();
        const frame = await openDoc(page, slug);
        // From the left margin across the title: a box (it starts off the words).
        const box = await pageBox(page, frame, 1, 0.04, 0.06, 0.9, 0.11);
        await page.mouse.move(box.x0, box.y0);
        await page.mouse.down();
        await page.mouse.move(box.x1, box.y1, { steps: 10 });
        await page.mouse.up();
        await comment(page);
        assert.match(await page.locator('.tdoc-popup').first().innerText(), /Area \d+×\d+ · page 1 · “Quarterly report/);
        await page.keyboard.press('Escape');
        await page.locator('.tdoc-popup textarea').first().waitFor({ state: 'detached', timeout: 5000 });
        // A touch held into a box, then cancelled by the browser (it took the
        // gesture): the press must not outlive it.
        const frameBox = await page.locator('iframe.tdoc-doc-frame').boundingBox();
        const blank = await pageBox(page, frame, 1, 0.3, 0.6, 0.5, 0.7);
        await frame.evaluate(async (p) => {
          const target = document.elementFromPoint(p.x, p.y);
          const opts = { bubbles: true, cancelable: true, composed: true, pointerId: 9, pointerType: 'touch', isPrimary: true, clientX: p.x, clientY: p.y };
          target.dispatchEvent(new PointerEvent('pointerdown', opts));
          await new Promise((r) => setTimeout(r, 600));
          target.dispatchEvent(new PointerEvent('pointermove', { ...opts, clientX: p.x + 40, clientY: p.y + 30 }));
          target.dispatchEvent(new PointerEvent('pointercancel', opts));
        }, { x: blank.x0 - frameBox.x, y: blank.y0 - frameBox.y });
        // Words selected with the mouse now: a quote, as always.
        await drag(page, frame, await wordsBox(page, frame, PAGES[0][1], 'grew', 'third'));
        const composer = await comment(page);
        assert.ok(/grew 12% in the third/.test(await frame.evaluate(() => String(getSelection()))), 'the text was not selected after a cancelled touch box');
        await composer.fill('After a cancel');
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
        const saved = await savedComment(slug, 'After a cancel');
        assert.equal(saved.anchor.kind, 'text', JSON.stringify(saved.anchor));
        assert.equal(saved.anchor_page, 1);
        assert.deepEqual(page.errors, []);
        await ctx.close();
      });

      await t(`${tag}: a drag across two lines quotes both with a space between, on page 1`, async () => {
        const slug = `pdf-${++n}`;
        await upload(slug);
        const { ctx, page } = await open();
        const frame = await openDoc(page, slug);
        const a = await wordsBox(page, frame, PAGES[0][1], 'third', 'quarter.');
        const b = await wordsBox(page, frame, PAGES[0][2], 'Costs', 'flat');
        await drag(page, frame, { x0: a.x0, y0: a.y0, x1: b.x1, y1: b.y1 });
        const composer = await comment(page);
        await composer.fill('Two lines');
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
        const saved = await savedComment(slug, 'Two lines');
        assert.equal(saved.anchor.text.replace(/\s+/g, ' ').trim(), 'third quarter. Costs were flat', JSON.stringify(saved.anchor));
        assert.equal(saved.anchor_page, 1);
        assert.deepEqual(page.errors, []);
        await ctx.close();
      });

      await t(`${tag}: the page's hover pill comments on the whole page (a scan's only way), saved with its page`, async () => {
        const slug = `pdf-${++n}`;
        await upload(slug);
        const { ctx, page } = await open();
        const frame = await openDoc(page, slug);
        const frameBox = await page.locator('iframe.tdoc-doc-frame').boundingBox();
        const r = await frame.evaluate(() => { const b = document.querySelector('#pdf-page-1').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height * 0.7 }; });
        await page.mouse.move(frameBox.x + r.x, frameBox.y + r.y);
        await frame.locator('.tdoc-comment-pill').click();
        const composer = await comment(page);
        await composer.fill('Whole page');
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
        const saved = await savedComment(slug, 'Whole page');
        assert.equal(saved.anchor.kind, 'element', JSON.stringify(saved.anchor));
        assert.equal(saved.anchor.selector, '#pdf-page-1');
        assert.equal(saved.anchor_page, 1);
        assert.deepEqual(page.errors, []);
        await ctx.close();
      });
    }
  }

  if (poppler) {
    mode = 'stored';
    const imgState = (frame) => frame.evaluate(async () => {
      const imgs = [...document.querySelectorAll('.tdoc-pdf-page img')];
      for (const i of imgs) { i.loading = 'eager'; }
      await Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; }))));
      return imgs.map((i) => ({ src: i.getAttribute('src'), w: i.naturalWidth }));
    });
    await t('stored page images, private doc: they load for the owner in the opaque frame by key; a path without the key does not', async () => {
      await upload('pdf-private', { visibility: 'private', allowed_users: [] });
      const ctx = await chromium.newContext({ viewport: { width: 1280, height: 900 } });
      await ctx.addCookies([{ name: 'tdoc_sid', value: sid, url: base }]);
      const page = await ctx.newPage();
      await page.goto(`${base}/d/pdf-private`);
      await page.frameLocator('iframe').locator('.tdoc-pdf-page').first().waitFor({ timeout: 15000 });
      const frame = page.frames().find((f) => /\/frame/.test(f.url()));
      const imgs = await imgState(frame);
      assert.equal(imgs.length, 2);
      assert.ok(imgs.every((i) => /\?k=/.test(i.src) && i.w === Math.ceil(612 * 150 / 72)), JSON.stringify(imgs));
      // The premise of the key: from the sandboxed frame, the same path with
      // no key fails (the SameSite=Lax session cookie is not sent).
      const bare = await frame.evaluate(async (src) => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i.naturalWidth); i.onerror = () => resolve(0); i.src = src.split('?')[0]; }), imgs[0].src);
      assert.equal(bare, 0, 'an unkeyed path loads from the opaque frame');
      // Top level, the owner's own cookie reads it (same origin).
      assert.equal((await page.request.get(`${base}${imgs[0].src.split('?')[0]}`)).status(), 200);
      await shot0(page, 'stored-private-owner');
      await ctx.close();
    });
    await t('stored page images, private doc: no image for another account or a stranger; shared by link, a stranger sees the pages', async () => {
      const path0 = (await env.DOCS.list({ prefix: 'doc-assets/pdf-private/' })).objects[0].key.split('/').pop();
      const url = `${base}/d/pdf-private/assets/${path0}`;
      const otherSid = 'b'.repeat(32);
      await env.META.put(`session:${otherSid}`, JSON.stringify({ login: 'mallory', name: 'mallory', avatar_url: '', created: new Date().toISOString() }));
      const other = await chromium.newContext();
      await other.addCookies([{ name: 'tdoc_sid', value: otherSid, url: base }]);
      assert.equal((await other.request.get(url)).status(), 403);
      const stranger = await chromium.newContext();
      assert.ok([401, 403].includes((await stranger.request.get(url)).status()));
      const meta = JSON.parse(await env.META.get('meta:pdf-private'));
      meta.access = { ...meta.access, visibility: 'unlisted', signin_required: false };
      await env.META.put('meta:pdf-private', JSON.stringify(meta));
      assert.equal((await stranger.request.get(url)).status(), 200);
      const page = await stranger.newPage();
      await page.goto(`${base}/d/pdf-private`);
      await page.frameLocator('iframe').locator('.tdoc-pdf-page').first().waitFor({ timeout: 15000 });
      const imgs = await imgState(page.frames().find((f) => /\/frame/.test(f.url())));
      assert.ok(imgs.length === 2 && imgs.every((i) => i.w > 0), JSON.stringify(imgs));
      await shot0(page, 'stored-link-stranger');
      await other.close();
      await stranger.close();
    });
  }

  await chromium.close();
  server.close();
  if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
  console.log('\nall passed');
})().catch((error) => { console.error(error); process.exit(1); });
