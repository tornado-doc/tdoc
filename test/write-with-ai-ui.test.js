// New -> Doc -> "Write it with tdoc AI" (flag writeWithTdocAi): the row is
// there only with the flag, the dialog takes one sentence, and the draft
// appears in it as tdoc AI writes it (server-sent events), set like a doc;
// then the dialog lands on the new doc's v1. Markup the model writes is text
// in the live view, never elements. Stop ends it with nothing saved and the
// allowance given back; a model failure mid-stream says so and stays. Real
// worker routes (in-process harness, the response streamed through) and the
// real built shell in Chromium; only the model is stubbed, streaming its
// answer a piece at a time. Desktop and a phone-wide mouse window.
// A reasoning model first: "Starting…" at once, then "Thinking… Ns" with its
// reasoning streaming below as text (never elements, never in the doc), then
// folded to "Thought for Ns" once the draft begins, a click opening it. No
// reasoning text: the elapsed-time line alone.
//
// TDOC_TEST_SCREENSHOTS=<dir> writes the menu, the dialog, the live draft
// mid-stream and the landed doc per viewport.
const assert = require('assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { requirePlaywrightOrSkip } = require('./helpers/fixture-server');
const { loadWorker, makeEnv } = require('./helpers/worker-harness');
const { loadRuntimeAssets } = require('../server/runtime-assets');
const { chromium } = requirePlaywrightOrSkip('write-with-ai-ui.test.js');

const SID = 'c4'.repeat(16);
const SHOTS = process.env.TDOC_TEST_SCREENSHOTS || '';

async function seed(env) {
  await env.META.put('hosted-account:alice', JSON.stringify({
    account_id: 'acct-alice', github_login: 'alice', created: '2026-01-01T00:00:00.000Z',
  }));
  await env.META.put(`session:${SID}`, JSON.stringify({
    login: 'alice', account_id: 'acct-alice', name: 'alice', email: 'alice@example.com', avatar_url: '', created: new Date().toISOString(),
  }));
  await env.META.put('meta:q4-roadmap', JSON.stringify({
    title: 'Q4 roadmap', slug: 'q4-roadmap', created: '2026-10-01T00:00:00.000Z', versions: [{ n: 1, created: '2026-10-01T00:00:00.000Z' }],
    hosted: { account_id: 'acct-alice', github_login: 'alice', owner_key: 'alice' },
    access: { visibility: 'unlisted', commenting: 'signed_in', history_visibility: 'owner', allowed_users: [] },
  }));
  await env.DOCS.put('docs/q4-roadmap/v1/index.html', '<!doctype html><html><body><h1>Q4 roadmap</h1><p>Notes.</p></body></html>');
}

async function startServer(worker, env) {
  const assets = loadRuntimeAssets();
  const byPath = new Map(assets.all.map((asset) => [asset.path, asset]));
  const server = http.createServer(async (req, res) => {
    const pathname = req.url.split('?')[0];
    const asset = byPath.get(pathname);
    if (asset) {
      res.setHeader('content-type', asset.type);
      return res.end(fs.readFileSync(asset.file));
    }
    const chunks = [];
    try { for await (const chunk of req) chunks.push(chunk); } catch { return; }
    const headers = { ...req.headers, host: 'tdoc.dev' };
    if (headers.origin) headers.origin = 'https://tdoc.dev';
    delete headers.referer;
    const response = await worker.fetch(new Request(`https://tdoc.dev${req.url}`, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
      redirect: 'manual',
    }), env, { waitUntil() {} });
    const type = response.headers.get('content-type') || '';
    if (type.includes('text/event-stream')) {
      // Streamed through as it comes, as the edge does.
      response.headers.forEach((value, key) => { if (key !== 'content-length') res.setHeader(key, value); });
      res.statusCode = response.status;
      res.flushHeaders();
      const reader = response.body.getReader();
      res.on('close', () => { if (!res.writableEnded) reader.cancel().catch(() => {}); });
      try {
        for (;;) {
          const step = await reader.read();
          if (step.done) break;
          res.write(Buffer.from(step.value));
        }
      } catch {}
      return res.end();
    }
    let body = Buffer.from(await response.arrayBuffer());
    if (type.includes('text/html')) {
      body = Buffer.from(body.toString('utf8')
        .replaceAll('__TDOC_SHELL_RUNTIME_JS_PATH__', assets.js.path)
        .replaceAll('__TDOC_SHELL_RUNTIME_CSS_PATH__', assets.css.path));
    }
    response.headers.forEach((value, key) => {
      if (!['content-length', 'content-encoding', 'content-security-policy'].includes(key)) res.setHeader(key, value);
    });
    res.statusCode = response.status;
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

(async () => {
  console.log('Write with tdoc AI (New menu)');
  const mod = await loadWorker();
  const worker = mod.default;
  const browser = await chromium.launch({ headless: true });
  let failed = 0;
  let passed = 0;
  const t = async (name, fn) => {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (error) { failed++; console.log(`  ✗ ${name}\n    ${error.stack || error.message}`); }
  };
  // The model streams its answer a piece at a time (chat-completions SSE).
  // `model.fail` ends it with an error after a few pieces.
  const DRAFT = [
    '# Iceland packing list\n\n',
    'A week on the Laugavegur trail in late summer: ',
    'pack for **rain, wind and 0 °C nights**, not for the photos.\n\n',
    '## Clothes\n\n',
    '- Wool base layers, top and bottom\n',
    '- A rain shell with a hood\n',
    '- <img src=x onerror="window.__xss=1"> two pairs of liner socks\n\n',
    '## Gear\n\n',
    '| Item | Why |\n| --- | --- |\n',
    '| Headlamp | Huts are dark |\n',
    '| Poles | River crossings |\n\n',
    '<script>window.__xss=2</script>\n\n',
    '## Food\n\n',
    'Huts sell little; carry five days of lunches.\n',
  ];
  const model = { fail: false, step: 450, calls: 0, thoughts: [], wait: 0, finish: null };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const u = typeof input === 'string' ? input : input.url;
    if (/\/chat\/completions$/.test(u)) {
      model.calls++;
      const enc = new TextEncoder();
      const signal = init && init.signal;
      const pieces = model.fail ? DRAFT.slice(0, 3) : DRAFT;
      const fail = model.fail;
      const step = model.step;
      const thoughts = model.thoughts;
      const wait = model.wait;
      const finish = model.finish;
      const body = new ReadableStream({
        async start(c) {
          try {
            // Silence first (a reasoning model that sends nothing), then its
            // reasoning-only deltas, then the answer.
            if (wait) await new Promise((r) => setTimeout(r, wait));
            for (const th of thoughts) {
              await new Promise((r) => setTimeout(r, step));
              if (signal && signal.aborted) return;
              c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '', reasoning: th } }] })}\n\n`));
            }
            for (const p of pieces) {
              await new Promise((r) => setTimeout(r, step));
              if (signal && signal.aborted) return;
              c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`));
            }
            if (finish && !fail) c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\n`));
            c.enqueue(enc.encode(fail ? `data: ${JSON.stringify({ error: { message: 'overloaded', code: 502 } })}\n\n` : 'data: [DONE]\n\n'));
            c.close();
          } catch {}
        },
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    return realFetch(input, init);
  };

  const run = async (label, viewport, flag) => {
    const env = makeEnv(mod.CommentsStore);
    env.ASK_API_KEY = 'test-key';
    // alice is a plain account (no dev mode): writeWithTdocAi graduated.
    await seed(env);
    const { server, base } = await startServer(worker, env);
    const phone = viewport.width < 600;
    // A phone-wide window with a mouse: a touch phone has no New at all (it
    // views and comments only, shell/src/phone.js; create-menu-ui covers it).
    const context = await browser.newContext({ viewport });
    await context.addCookies([{ name: 'tdoc_sid', value: SID, url: base }]);
    await context.addInitScript((on) => {
      try { localStorage.setItem('tdoc-save-notice-dismissed', '1'); } catch {}
      // On: the default, unpinned; off: pinned off (the off switch).
      if (window === window.top && !on) window.__TDOC_FLAGS__ = Object.assign({}, window.__TDOC_FLAGS__, { writeWithTdocAi: false });
    }, flag);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const shot = async (name) => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(SHOTS, `${label}-${name}.png`) });
    };
    const press = (locator) => locator.click();
    const openDoc = async () => {
      await press(page.getByRole('button', { name: 'New', exact: true }));
      await press(page.getByRole('menuitem', { name: 'Doc', exact: true }));
      const popup = page.locator('.ui-menu-popup.mk-pushed');
      await popup.waitFor();
      return popup;
    };
    try {
      await page.goto(`${base}/me`);
      await page.locator('.doc-row[data-slug="q4-roadmap"]').waitFor();
      if (!flag) {
        await t(`${label}, flag off: Doc offers no tdoc AI row`, async () => {
          const popup = await openDoc();
          const rows = (await popup.locator('.mk-item b').allTextContents()).map((s) => s.trim());
          assert.deepEqual(rows, ['Blank doc', 'Write it with your agent']);
        });
        return;
      }
      const openDialog = async () => {
        const popup = await openDoc();
        const rows = (await popup.locator('.mk-item b').allTextContents()).map((s) => s.trim());
        assert.deepEqual(rows, ['Blank doc', 'Write it with your agent', 'Write it with tdoc AI']);
        await shot('menu');
        await press(popup.getByRole('menuitem', { name: /Write it with tdoc AI/ }));
        const dialog = page.getByRole('dialog', { name: 'Write it with tdoc AI' });
        await dialog.waitFor();
        return dialog;
      };
      // A reasoning model: its thinking streams before the draft.
      // A long stretch first (more than the 2,000 characters the dialog
      // keeps), then lines the test looks for.
      const FILLER = Array.from({ length: 30 }, (_, i) => `Early thought ${i} about the trail, the huts and the weather in late summer. `).join('');
      const THOUGHTS = [
        FILLER,
        'The sentence asks for a packing list. ',
        'Lead with the conditions: rain, wind, cold nights.\n',
        'Sections: clothes, gear, food.\n',
        'Use a table for gear <b>not markup</b>.\n',
        'Huts: check what they sell.\n',
        'Keep it short.\n',
        'Placeholders for dates.\n',
        'One more line to scroll.\n',
      ];
      const fresh = async () => {
        for (const k of (await env.META.list({ prefix: 'rl:write-ai:' })).keys) await env.META.delete(k.name);
        env.ASK_FREE_LIMIT = '30';
        await page.goto(`${base}/me`);
        await page.locator('.doc-row[data-slug="q4-roadmap"]').waitFor();
      };
      // Cut short by the length limit: published all the same; Publishing…
      // while v1 is stored (slowed here so it can be seen), then one quiet
      // line says why before the doc opens.
      const cutoffTest = async () => {
      await t(`${label}: cut off at the length limit: Publishing…, then a quiet line says so, then the doc opens`, async () => {
        await fresh();
        model.finish = 'length';
        const step = model.step;
        model.step = 120;
        const put = env.DOCS.put.bind(env.DOCS);
        env.DOCS.put = async (k, ...rest) => { if (/\/v1\/index\.html$/.test(String(k))) await new Promise((r) => setTimeout(r, 1500)); return put(k, ...rest); };
        try {
          const dialog = await openDialog();
          await dialog.getByRole('textbox').fill('A list that runs long');
          await press(dialog.getByRole('button', { name: 'Write it', exact: true }));
          const status = dialog.locator('.mk-write-status');
          await status.getByText('Publishing…', { exact: true }).waitFor({ timeout: 15000 });
          assert.equal(await dialog.locator('.mk-write-caret').count(), 0, 'the caret stays while publishing');
          await shot('publishing');
          const note = dialog.locator('.mk-write-cutoff');
          await note.waitFor({ timeout: 10000 });
          assert.equal(await note.innerText(), 'Stopped early: hit the length limit. The end may be cut off.');
          assert.match(await status.innerText(), /^Published v1 · Opening the doc…/);
          assert.match(page.url(), /\/me$/, 'opened before the line could be read');
          await shot('cutoff');
          await page.waitForURL(/\/d\/[a-z0-9-]+\/v\/1$/, { timeout: 15000 });
        } finally { model.finish = null; model.step = step; env.DOCS.put = put; }
      });
      };
      // Run after the others: they spend the allowance a set way.
      const thinkingTests = async () => {
      await t(`${label}: a reasoning model: Starting…, then Thinking… with its reasoning as text, folded to Thought for Ns when the draft begins`, async () => {
        await fresh();
        model.thoughts = THOUGHTS;
        model.wait = 900;
        const step = model.step;
        model.step = 250;
        try {
          const dialog = await openDialog();
          await dialog.getByRole('textbox').fill('A packing list, thought through');
          await press(dialog.getByRole('button', { name: 'Write it', exact: true }));
          const paper = dialog.locator('.mk-write-paper');
          // Never blank: Starting… with the caret before anything arrives.
          await paper.locator('.mk-write-starting', { hasText: 'Starting…' }).waitFor({ timeout: 3000 });
          assert.equal(await paper.locator('.mk-write-caret').count(), 1);
          await shot('starting');
          const head = paper.locator('.mk-think .mk-think-head');
          await head.waitFor({ timeout: 5000 });
          assert.match(await head.innerText(), /^Thinking… \d+s$/);
          assert.equal(await dialog.locator('.mk-write-status').count(), 0, 'a footer status while thinking');
          // The latest three lines only, each on one line (ellipsis), older
          // ones faded at the top; no box, no scrollbar.
          const lines = paper.locator('.mk-think-lines');
          await lines.getByText(/Early thought 29/).waitFor({ timeout: 8000 });
          await shot('thinking');
          await lines.getByText(/Placeholders for dates/).waitFor({ timeout: 8000 });
          assert.ok(await paper.locator('.mk-think-line').count() <= 3);
          assert.equal(await lines.getByText(/The sentence asks/).count(), 0, 'older lines still shown');
          const look = await lines.evaluate((el) => {
            const cs = getComputedStyle(el);
            const line = getComputedStyle(el.firstElementChild);
            return { mask: cs.maskImage || cs.webkitMaskImage, overflow: cs.overflowY, border: cs.borderLeftWidth, ws: line.whiteSpace, to: line.textOverflow };
          });
          assert.ok(/gradient/.test(look.mask) && look.overflow === 'hidden' && look.border === '0px' && look.ws === 'nowrap' && look.to === 'ellipsis', JSON.stringify(look));
          assert.equal(await lines.locator('b').count(), 0, 'reasoning markup became an element');
          // The draft begins: the thinking folds to one line.
          await paper.getByRole('heading', { name: 'Iceland packing list', level: 1 }).waitFor({ timeout: 10000 });
          const folded = paper.getByRole('button', { name: /^Thought for \d+s$/ });
          await folded.waitFor();
          assert.equal(await folded.getAttribute('aria-expanded'), 'false');
          assert.equal(await paper.locator('.mk-think-lines, .mk-think-full').count(), 0);
          // The paper follows the draft, so the line moves: a direct click.
          await folded.dispatchEvent('click');
          const full = paper.locator('.mk-think-full');
          await full.getByText(/Sections: clothes/).waitFor();
          assert.equal(await folded.getAttribute('aria-expanded'), 'true');
          // The last 2,000 characters, marked as cut at the start.
          const kept = await full.innerText();
          assert.ok(kept.startsWith('…') && kept.length <= 2001 && /<b>not markup<\/b>/.test(kept), kept.slice(0, 80));
          await shot('thought');
          await page.waitForURL(/\/d\/[a-z0-9-]+\/v\/1$/, { timeout: 30000 });
          const slug = page.url().match(/\/d\/([a-z0-9-]+)\/v\/1$/)[1];
          const html = await (await env.DOCS.get(`docs/${slug}/v1/index.html`)).text();
          assert.ok(!html.includes('Huts: check what they sell') && !html.includes('not markup'), 'reasoning stored in the doc');
          assert.deepEqual(errors, []);
        } finally { model.thoughts = []; model.wait = 0; model.step = step; }
      });
      if (phone) { await cutoffTest(); return; }
      await t(`${label}: no reasoning text: Thinking… with the time alone, then Thought for Ns (not a button)`, async () => {
        await fresh();
        model.wait = 2600;
        const step = model.step;
        model.step = 150;
        try {
          const dialog = await openDialog();
          await dialog.getByRole('textbox').fill('A quiet model');
          await press(dialog.getByRole('button', { name: 'Write it', exact: true }));
          const paper = dialog.locator('.mk-write-paper');
          await paper.locator('.mk-write-starting').waitFor({ timeout: 3000 });
          const head = paper.locator('.mk-think .mk-think-head');
          await head.waitFor({ timeout: 5000 });
          assert.match(await head.innerText(), /^Thinking… \d+s$/);
          assert.equal(await paper.locator('.mk-think-lines').count(), 0);
          // One status only: the paper's line, not a second in the footer.
          assert.equal(await dialog.locator('.mk-write-status').count(), 0, 'a footer status while thinking');
          assert.equal(await dialog.locator('.mk-foot').count(), 0, 'a footer line while thinking');
          await shot('thinking-no-text');
          await paper.getByRole('heading', { name: 'Iceland packing list', level: 1 }).waitFor({ timeout: 10000 });
          await paper.locator('p.mk-think-head', { hasText: /^Thought for \d+s$/ }).waitFor();
          assert.equal(await paper.locator('button.mk-think-toggle').count(), 0);
          await page.waitForURL(/\/d\/[a-z0-9-]+\/v\/1$/, { timeout: 30000 });
        } finally { model.wait = 0; model.step = step; }
      });
      await cutoffTest();
      };
      const remaining = () => page.evaluate(async () => (await (await fetch('/api/write-with-ai')).json()).remaining);
      await t(`${label}: Doc → Write it with tdoc AI → one sentence → the draft appears live → the new doc's v1`, async () => {
        const dialog = await openDialog();
        // A draft is three of the five free requests.
        await dialog.getByText(/A draft uses 3 of your 5 free requests/).waitFor();
        const write = dialog.getByRole('button', { name: 'Write it', exact: true });
        assert.equal(await write.isDisabled(), true, 'Write it before a sentence');
        await dialog.getByRole('textbox').fill('A packing list for a week of hiking in Iceland');
        await shot('dialog');
        await press(write);
        const paper = dialog.locator('.mk-write-paper');
        await paper.waitFor();
        // Mid-stream: the title and the first section are there, the rest is
        // not, the status counts, and nothing has navigated yet.
        await paper.getByRole('heading', { name: 'Clothes' }).waitFor({ timeout: 10000 });
        await paper.locator('li', { hasText: 'liner socks' }).waitFor({ timeout: 10000 });
        assert.equal(await paper.getByRole('heading', { name: 'Iceland packing list', level: 1 }).count(), 1);
        assert.equal(await paper.getByRole('heading', { name: 'Food' }).count(), 0, 'the end arrived at once');
        assert.match(await dialog.locator('.mk-write-status').innerText(), /^Writing · \d+ s · \d+ words$/);
        assert.equal(await dialog.getByRole('button', { name: 'Stop' }).isEnabled(), true);
        assert.match(page.url(), /\/me$/);
        assert.equal(await paper.locator('strong', { hasText: 'rain, wind and 0 °C nights' }).count(), 1, 'bold not rendered');
        await shot('writing');
        await paper.locator('table').waitFor({ timeout: 10000 });
        await shot('writing-table');
        // The model's markup is text: shown, never an element, never run.
        await paper.getByText('<script>window.__xss=2</script>').waitFor({ timeout: 10000 });
        assert.equal(await paper.locator('img, script').count(), 0, 'model markup became elements');
        assert.match(await paper.innerText(), /<img src=x onerror="window.__xss=1">/);
        assert.equal(await page.evaluate(() => window.__xss), undefined, 'model markup ran');
        await page.waitForURL(/\/d\/[a-z0-9-]+\/v\/1$/, { timeout: 20000 });
        const slug = page.url().match(/\/d\/([a-z0-9-]+)\/v\/1$/)[1];
        const meta = JSON.parse(await env.META.get(`meta:${slug}`));
        assert.equal(meta.title, 'Iceland packing list');
        assert.equal(meta.access.visibility, 'private');
        await page.frameLocator('iframe').first().getByRole('heading', { name: 'Iceland packing list' }).waitFor({ timeout: 15000 });
        await shot('landed');
        assert.equal(await page.evaluate(() => window.__xss), undefined, 'model markup ran');
        assert.deepEqual(errors, []);
      });
      if (phone) { await thinkingTests(); return; }
      await t(`${label}: Stop mid-stream: no doc, no navigation; the draft had begun, so it is charged and the dialog says so`, async () => {
        await page.goto(`${base}/me`);
        await page.locator('.doc-row[data-slug="q4-roadmap"]').waitFor();
        env.ASK_FREE_LIMIT = '9';
        const before = await remaining();
        const docs = (await env.META.list({ prefix: 'meta:' })).keys.length;
        const dialog = await openDialog();
        await dialog.getByRole('textbox').fill('A second list');
        await press(dialog.getByRole('button', { name: 'Write it', exact: true }));
        await dialog.locator('.mk-write-paper h2').first().waitFor({ timeout: 10000 });
        await press(dialog.getByRole('button', { name: 'Stop' }));
        await dialog.getByText(/Stopped\. Nothing was saved; the draft still counts/).waitFor();
        // What was written stays readable; the sentence can be sent again.
        assert.equal(await dialog.locator('.mk-write-paper h1').count(), 1);
        assert.equal(await dialog.getByRole('button', { name: 'Try again' }).isEnabled(), true);
        // Pieces had been delivered: not given back (no free drafts by Stop).
        await page.waitForTimeout(500);
        assert.equal(await remaining(), before - 3, 'a delivered draft was given back');
        await page.waitForTimeout(DRAFT.length * model.step);
        assert.match(page.url(), /\/me$/);
        assert.equal((await env.META.list({ prefix: 'meta:' })).keys.length, docs, 'a doc was created');
        await page.keyboard.press('Escape');
      });
      await t(`${label}: the model fails mid-stream: the error shows, no navigation; the delivered draft is charged`, async () => {
        await page.goto(`${base}/me`);
        await page.locator('.doc-row[data-slug="q4-roadmap"]').waitFor();
        const before = await remaining();
        model.fail = true;
        try {
          const dialog = await openDialog();
          await dialog.getByRole('textbox').fill('A third list');
          await press(dialog.getByRole('button', { name: 'Write it', exact: true }));
          await dialog.getByRole('alert').getByText(/stopped partway/).waitFor({ timeout: 15000 });
          assert.equal(await dialog.locator('.mk-write-paper h1').count(), 1, 'the partial draft went away');
          assert.equal(await remaining(), before - 3, 'a delivered draft was given back');
          assert.match(page.url(), /\/me$/);
          await shot('failed');
        } finally { model.fail = false; }
      });
      await thinkingTests();
    } finally {
      await context.close();
      server.close();
    }
  };

  try {
    await run('desktop', { width: 1280, height: 860 }, true);
    await run('narrow', { width: 390, height: 844 }, true);
    await run('desktop', { width: 1280, height: 860 }, false);
  } finally {
    await browser.close();
    globalThis.fetch = realFetch;
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
