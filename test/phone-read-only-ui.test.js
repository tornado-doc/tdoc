// A phone views and comments only, whoever may edit, the owner too (product decision,
//  2026-12-15; shared/phone.mjs, shell/src/phone.js). On an iPhone-sized touch
// screen, as the owner of a prose doc (classic Edit mode and the modeless
// page alike) and of a deck: no Edit in ⋯, no rename, no editing toolbar or
// Save; the page is never contenteditable, not even when the frame is told
// to edit or the address asks for ?edit=1; typing and pasting change
// nothing and publish nothing; the deck shows no slide bar; comments still
// work. A 600px desktop window with a mouse still edits. A touch tablet
// shrunk into a phone mid-edit shows the published text and keeps the draft.
// Run with: node test/phone-read-only-ui.test.js

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { requirePlaywrightOrSkip, reservePort } = require('./helpers/fixture-server');
const { chromium, devices } = requirePlaywrightOrSkip('phone-read-only-ui.test.js');

let pass = 0, fail = 0;
async function test(name, operation) {
  if (process.env.TDOC_TEST_FILTER && !name.includes(process.env.TDOC_TEST_FILTER)) return;
  try { await operation(); console.log(`  ✓ ${name}`); pass++; } catch (error) { console.log(`  ✗ ${name}\n    ${error.stack || error}`); fail++; }
}
function assert(condition, message) { if (!condition) throw new Error(message); }
assert.equal = (actual, expected, message) => assert(actual === expected, `${message}: ${JSON.stringify(actual)} (want ${JSON.stringify(expected)})`);

function waitForServer(port, timeout = 8_000) {
  const deadline = Date.now() + timeout;
  return new Promise((resolve, reject) => {
    (function poll() {
      const request = http.get({ host: '127.0.0.1', port, path: '/' }, (response) => { response.resume(); resolve(); });
      request.on('error', () => {
        if (Date.now() >= deadline) reject(new Error('local server did not start'));
        else setTimeout(poll, 80);
      });
    })();
  });
}

const PROSE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Launch notes</title></head>
<body><main>
<h1>Launch notes</h1>
<p id="intro">We ship the new reader on Monday.</p>
<p id="second">Comments now anchor to the exact words you select.</p>
<table><thead><tr><th>Area</th><th>Owner</th></tr></thead><tbody><tr><td id="cell">Reader</td><td>Ana</td></tr></tbody></table>
</main></body></html>`;
const DECK = `<!doctype html>
<html><head><meta charset="utf-8"><title>Roadmap deck</title></head>
<body><main>
<section class="slide" data-tdoc-slide="s-one"><h1 id="s1">Launch</h1><p>Monday</p></section>
<section class="slide" data-tdoc-slide="s-two"><h2 id="s2">Two</h2><p>Second slide</p></section>
</main></body></html>`;

// Any element made editable, in any frame, at any moment: recorded on the
// frame's window (contenteditable="true" set or inserted, or designMode).
function watchEditable() {
  window.__tdocEditable = [];
  const seen = (el) => {
    if (!el || el.nodeType !== 1) return;
    const v = el.getAttribute('contenteditable');
    if (v !== null && v !== 'false') window.__tdocEditable.push(`${el.tagName}#${el.id}[${v}]`);
  };
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') seen(r.target);
      else r.addedNodes.forEach((n) => { if (n.nodeType === 1) { seen(n); n.querySelectorAll('[contenteditable]').forEach(seen); } });
    }
    if (document.designMode === 'on') window.__tdocEditable.push('designMode');
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['contenteditable'] });
}

(async () => {
  console.log('phone: view and comment only (docs, slides); a desktop window still edits');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tdoc-phone-ro-'));
  const write = (slug, title, html) => {
    const dir = path.join(root, slug);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'v1'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'v1', 'index.html'), html);
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ slug, title, versions: [{ n: 1, created: new Date().toISOString() }] }));
  };
  const reset = () => { write('notes', 'Launch notes', PROSE); write('deck', 'Roadmap deck', DECK); };
  const versions = (slug) => JSON.parse(fs.readFileSync(path.join(root, slug, 'meta.json'))).versions.length;
  reset();

  const port = await reservePort();
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], {
    env: { ...process.env, TDOC_DIR: root, TDOC_PORT: String(port), TDOC_E2E_USER: 'owner' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const base = `http://127.0.0.1:${port}`;
  let browser;
  // The page as the published doc's owner sees it: the local server calls
  // itself "local", so the boot is patched to "published" (as
  // modeless-edit-ui does), with the owner's history.
  async function newContext({ phone, tablet = false, modeless = false }) {
    const context = await browser.newContext(tablet
      ? { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
      : phone
        ? { ...devices['iPhone 13'], viewport: { width: 390, height: 844 } }
        : { viewport: { width: 600, height: 800 } });
    await context.addInitScript((m) => { window.__TDOC_FLAGS__ = { modelessEdit: m }; }, modeless);
    await context.addInitScript(watchEditable);
    await context.route(/\/d\/(notes|deck)(\/v\/\d+)?(\?.*)?$/, async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/window\.__TDOC_SHELL__ = (.*?);<\/script>/,
        (_, json) => `window.__TDOC_SHELL__ = ${JSON.stringify({ ...JSON.parse(json), mode: 'published', historyVisible: true })};</script>`);
      await route.fulfill({ response, body });
    });
    return context;
  }
  async function openDoc(context, slug, query = '') {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.errors = errors;
    await page.goto(`${base}/d/${slug}${query}`, { waitUntil: 'networkidle' });
    const frame = await (await page.locator('iframe.tdoc-doc-frame').elementHandle()).contentFrame();
    await frame.waitForSelector('main');
    await page.waitForTimeout(300);
    return { page, frame };
  }
  const interaction = (frame) => frame.evaluate(() => document.documentElement.getAttribute('data-tdoc-interaction-mode'));
  const editable = (frame) => frame.evaluate(() => ({
    seen: window.__tdocEditable,
    now: Array.from(document.querySelectorAll('[contenteditable]')).filter((el) => el.isContentEditable).map((el) => el.tagName),
  }));
  async function assertNeverEditable(frame, label) {
    const e = await editable(frame);
    assert(!e.seen.length && !e.now.length, `${label}: the page was made editable: ${JSON.stringify(e)}`);
  }
  async function openMenu(page) {
    await page.locator('.tdoc-bar #tdoc-more-btn').click();
    await page.locator('[data-action="history"]').waitFor();
  }
  // What a rogue or stale shell could still ask of the frame: Edit.
  async function forceEdit(page) {
    await page.evaluate(() => {
      document.querySelector('iframe.tdoc-doc-frame').contentWindow.postMessage({ source: 'tdoc-shell', type: 'tdoc:mode', mode: 'edit', modeless: true }, '*');
    });
    await page.waitForTimeout(300);
  }

  try {
    await waitForServer(port);
    browser = await chromium.launch();

    for (const modeless of [false, true]) {
      const label = `iPhone, the owner, prose doc (modelessEdit ${modeless})`;
      await test(`${label}: no Edit, no rename, no editing toolbar or Save; ⋯ keeps history and Share`, async () => {
        reset();
        const context = await newContext({ phone: true, modeless });
        const { page, frame } = await openDoc(context, 'notes');
        assert(await page.locator('.tdoc-document-app').getAttribute('data-mode') === 'comment', 'opens in Comment');
        await openMenu(page);
        // Duplicate makes a new doc, which a phone does not.
        for (const action of ['mode-edit', 'rename', 'markdown', 'convert-to-sheet', 'duplicate']) {
          assert(await page.locator(`[data-action="${action}"]`).count() === 0, `no ${action} in ⋯`);
        }
        for (const action of ['mode-read', 'mode-comment', 'history', 'share']) {
          assert(await page.locator(`[data-action="${action}"]`).count() === 1, `${action} in ⋯`);
        }
        await page.keyboard.press('Escape');
        assert(await page.evaluate(() => document.querySelector('.tdoc-bar .doc-title').tagName) === 'SPAN', 'the title is not a rename button');
        assert(await page.locator('.tdoc-editor-toolbar').count() === 0, 'no editing toolbar');
        const saves = await page.evaluate(() => Array.from(document.querySelectorAll('button')).filter((b) => b.getClientRects().length && /^(Save|Publish|Discard)$/.test(b.textContent.trim())).length);
        assert(saves === 0, 'no Save / Discard');
        await assertNeverEditable(frame, label);
        assert(!page.errors.length, page.errors.join('; '));
        await context.close();
      });

      await test(`${label}: never contenteditable; tap, type and paste change nothing; ?edit=1 and a forced Edit are refused`, async () => {
        reset();
        const context = await newContext({ phone: true, modeless });
        const { page, frame } = await openDoc(context, 'notes', '?edit=1');
        assert(await interaction(frame) !== 'edit', '?edit=1 opened Edit');
        const before = await frame.evaluate(() => document.querySelector('main').innerHTML);
        await frame.locator('#intro').tap();
        await page.waitForTimeout(300);
        await page.keyboard.press('Escape');
        await frame.locator('#cell').tap();
        await page.keyboard.type(' typed');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Backspace');
        await page.keyboard.insertText(' inserted');
        // A paste, as the OS would deliver it, and execCommand's insert.
        await frame.evaluate(() => {
          const target = document.querySelector('#intro');
          const data = new DataTransfer();
          data.setData('text/plain', 'pasted words');
          data.setData('text/html', '<b>pasted</b>');
          target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
          document.execCommand('insertText', false, 'exec');
        });
        await forceEdit(page);
        assert(await interaction(frame) !== 'edit', 'the frame took a forced Edit');
        await frame.locator('#second').tap();
        await page.keyboard.type('xyz');
        await page.waitForTimeout(1500);
        assert(await frame.evaluate(() => document.querySelector('main').innerHTML) === before, 'the page changed');
        assert(await frame.locator('.tdoc-slide-bar:visible').count() === 0, 'no slide bar');
        await assertNeverEditable(frame, label);
        assert(versions('notes') === 1, 'a version was published');
        assert(!page.errors.length, page.errors.join('; '));
        await context.close();
      });
    }

    await test('iPhone, the owner, a deck: no Edit, no slide bar on a tap, never contenteditable, a forced Edit refused', async () => {
      reset();
      const context = await newContext({ phone: true });
      const { page, frame } = await openDoc(context, 'deck');
      await openMenu(page);
      assert(await page.locator('[data-action="mode-edit"]').count() === 0, 'no Edit in ⋯');
      await page.keyboard.press('Escape');
      const before = await frame.evaluate(() => document.querySelector('main').innerHTML);
      await frame.locator('#s1').tap();
      await page.waitForTimeout(400);
      await forceEdit(page);
      await frame.locator('#s2').tap();
      await page.keyboard.type('changed');
      await page.waitForTimeout(600);
      assert(await interaction(frame) !== 'edit', 'the deck took a forced Edit');
      assert(await frame.evaluate(() => Array.from(document.querySelectorAll('.tdoc-slide-bar')).filter((b) => b.getClientRects().length).length) === 0, 'a slide bar shows');
      assert(await frame.evaluate(() => document.querySelector('main').innerHTML) === before, 'the deck changed');
      await assertNeverEditable(frame, 'deck');
      assert(versions('deck') === 1, 'a version was published');
      assert(!page.errors.length, page.errors.join('; '));
      await context.close();
    });

    await test('iPhone, the owner: comments still work (tap a word, write, post; it is listed)', async () => {
      reset();
      const context = await newContext({ phone: true, modeless: true });
      const { page, frame } = await openDoc(context, 'notes');
      // A tap on a word comments on it (frame-probe.js reportPointSelection).
      const word = await frame.evaluate(() => { const t = document.querySelector('#second').firstChild; const g = document.createRange(); g.setStart(t, 0); g.setEnd(t, 8); const b = g.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
      const at = await page.locator('iframe.tdoc-doc-frame').boundingBox();
      await page.touchscreen.tap(at.x + word.x, at.y + word.y);
      const box = page.locator('textarea:visible').first();
      await box.waitFor({ timeout: 5000 });
      await box.fill('Phone comment: is Monday firm?');
      await page.getByRole('button', { name: 'Post', exact: true }).click();
      let listed = false;
      for (let i = 0; i < 50 && !listed; i++) {
        const body = await page.evaluate(async () => (await fetch('/api/comments?slug=notes')).text());
        listed = body.includes('Phone comment: is Monday firm?');
        if (!listed) await page.waitForTimeout(100);
      }
      assert(listed, 'the comment was not saved');
      await assertNeverEditable(frame, 'commenting');
      assert(versions('notes') === 1, 'a version was published');
      assert(!page.errors.length, page.errors.join('; '));
      await context.close();
    });

    // A touch tablet edits; shrunk into a phone mid-edit (iPad Split View, a
    // foldable) it drops to Comment with no save-or-discard question. The
    // page goes back to the published text, so comments anchor to it; the
    // draft stays in this browser and comes back with Edit once the window
    // grows again.
    await test('a touch tablet mid-edit shrunk to a phone: the page shows the published text; grown back, Edit brings the draft back', async () => {
      reset();
      const context = await newContext({ phone: false, tablet: true });
      const { page, frame } = await openDoc(context, 'notes');
      const mode = () => page.locator('.tdoc-document-app').getAttribute('data-mode');
      const intro = () => frame.evaluate(() => document.querySelector('#intro').textContent);
      await openMenu(page);
      await page.locator('[data-action="mode-edit"]').click();
      await frame.waitForFunction(() => !!document.querySelector('[contenteditable="true"]'));
      await frame.click('#intro');
      await frame.evaluate(() => { const el = document.querySelector('#intro'); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); });
      await page.keyboard.type(' Draft.');
      await frame.waitForFunction(() => document.querySelector('#intro').textContent.includes('Draft.'));
      await page.waitForTimeout(600); // the draft reaches this browser's store

      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() => document.querySelector('.tdoc-document-app').getAttribute('data-mode') === 'comment');
      await frame.waitForFunction(() => !document.querySelector('#intro').textContent.includes('Draft.'));
      assert.equal(await intro(), 'We ship the new reader on Monday.', 'the published text');
      assert(await interaction(frame) !== 'edit', 'the page left Edit');
      assert(!(await frame.evaluate(() => !!document.querySelector('[contenteditable="true"]'))), 'nothing editable');
      const prompts = await page.evaluate(() => Array.from(document.querySelectorAll('button')).filter((b) => b.getClientRects().length && /^(Save|Publish|Discard)/.test(b.textContent.trim())).length);
      assert.equal(prompts, 0, 'no Save / Discard on the phone');
      assert.equal(versions('notes'), 1, 'nothing was saved');

      await page.setViewportSize({ width: 820, height: 1180 });
      await page.waitForTimeout(400);
      assert.equal(await mode(), 'comment', 'still Comment until Edit is chosen');
      await openMenu(page);
      await page.locator('[data-action="mode-edit"]').click();
      await frame.waitForFunction(() => document.querySelector('#intro').textContent.includes('Draft.'));
      assert.equal(await intro(), 'We ship the new reader on Monday. Draft.', 'the draft is back');
      assert.equal(versions('notes'), 1, 'still nothing saved');
      assert(!page.errors.length, page.errors.join('; '));
      await context.close();
    });

    // Not a phone: a narrow desktop window with a mouse edits as before.
    await test('a 600px desktop window with a mouse: Edit from ⋯ makes the page editable and typing changes it; the title renames', async () => {
      reset();
      const context = await newContext({ phone: false });
      const { page, frame } = await openDoc(context, 'notes');
      assert(await page.evaluate(() => document.querySelector('.tdoc-bar .doc-title').tagName) === 'BUTTON', 'the title renames');
      await openMenu(page);
      assert(await page.locator('[data-action="duplicate"]').count() === 1, 'Duplicate in ⋯');
      await page.locator('[data-action="mode-edit"]').click();
      await frame.waitForFunction(() => document.documentElement.getAttribute('data-tdoc-interaction-mode') === 'edit');
      await frame.waitForFunction(() => !!document.querySelector('[contenteditable="true"]'));
      await page.locator('.tdoc-editor-toolbar').waitFor();
      await frame.click('#intro');
      await frame.evaluate(() => { const el = document.querySelector('#intro'); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); });
      await page.keyboard.type(' Desk.');
      await frame.waitForFunction(() => document.querySelector('#intro').textContent.includes('Desk.'));
      assert(!page.errors.length, page.errors.join('; '));
      await context.close();
    });

    await test('a 600px desktop window with a mouse, modelessEdit: the page is typed into with no Edit mode', async () => {
      reset();
      const context = await newContext({ phone: false, modeless: true });
      const { page, frame } = await openDoc(context, 'notes');
      await frame.waitForFunction(() => document.documentElement.getAttribute('data-tdoc-interaction-mode') === 'edit');
      await frame.click('#intro');
      await frame.evaluate(() => { const el = document.querySelector('#intro'); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); });
      await page.keyboard.type(' Typed.');
      await frame.waitForFunction(() => document.querySelector('#intro').textContent.includes('Typed.'));
      assert(!page.errors.length, page.errors.join('; '));
      await context.close();
    });

    await test('a 600px desktop window with a mouse, a deck: Edit shows the slide bar', async () => {
      reset();
      const context = await newContext({ phone: false });
      const { page, frame } = await openDoc(context, 'deck');
      await openMenu(page);
      await page.locator('[data-action="mode-edit"]').click();
      await frame.waitForFunction(() => !!document.querySelector('[contenteditable="true"]'));
      await frame.hover('#s1');
      await frame.waitForFunction(() => Array.from(document.querySelectorAll('.tdoc-slide-bar')).some((b) => b.getClientRects().length));
      assert(!page.errors.length, page.errors.join('; '));
      await context.close();
    });
  } finally {
    if (browser) await browser.close();
    server.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
