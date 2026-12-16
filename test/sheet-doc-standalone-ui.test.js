// A sheet doc is a type of its own (Julie, 2026-11-17): a doc that is only a
// sheet (shared/doc-type.mjs's sheet-only rule, "Sheet" in My docs) opens as
// a full page sheet, however it is linked. ?sheet=<tab> (the "Open on its
// own" link, a sheet embed's Open) and #expand=1 open that tab on the doc's
// own page: no way back to itself, no "Open on its own", no close full
// screen. A sheet inside a prose doc keeps all three; its way back is a
// breadcrumb, "Doc title / Tab" (Notion's full-page database), whose title
// closes full screen, or on the sheet's own page opens the doc. Desktop and phone.
// The sheet doc's page is the grid (Julie, 2026-12-13: "单独打开是纯表格",
// no stacked scroll views): no title block above it (the shell's bar names
// the doc; the sheet's note stays, one line on top), the grid filling the frame, and one scroller: the grid, both
// ways; the frame's page does not scroll. A sheet embedded in a page is
// unchanged: a compact live view inside that page.
// TDOC_TEST_SCREENSHOTS=<dir> saves a screenshot of each state.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { requirePlaywrightOrSkip, reservePort } = require('./helpers/fixture-server');
const { chromium } = requirePlaywrightOrSkip('sheet-doc-standalone-ui.test.js');
const SHOTS = process.env.TDOC_TEST_SCREENSHOTS || '';

let pass = 0, fail = 0;
async function test(name, fn) {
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

(async () => {
  const M = await import('../shared/sheet-markup.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tdoc-sheet-doc-'));
  const writeDoc = (slug, title, html) => {
    fs.mkdirSync(path.join(root, slug, 'v1'), { recursive: true });
    fs.writeFileSync(path.join(root, slug, 'v1', 'index.html'), html);
    fs.writeFileSync(path.join(root, slug, 'meta.json'), JSON.stringify({ slug, title, versions: [{ n: 1, created: new Date().toISOString() }] }));
  };
  const tab = (name, cell) => ({ name, columns: [{ name: 'Item', type: 'text' }, { name: 'Amount', type: 'number' }], rows: [{ id: `${name}-1`, cells: [cell, '12'] }] });
  writeDoc('budget', 'Budget', M.sheetDocumentHtml({ title: 'Budget', sheets: [tab('Spend', 'Rent'), tab('Income', 'Salary')] }));
  // A sheet doc larger than any window both ways (as tdoc-new --from-csv
  // makes one: a title, a note, the sheet), and a page that embeds it.
  const wideCols = Array.from({ length: 17 }, (_, c) => ({ name: `Column ${c + 1}`, type: c ? 'number' : 'text' }));
  const wideRows = Array.from({ length: 60 }, (_, r) => ({ id: `v${r + 1}`, cells: wideCols.map((col, c) => (c ? String((r + 1) * (c + 7)) : `Video ${r + 1}`)) }));
  writeDoc('videos', 'Videos', M.sheetDocumentHtml({ title: 'Videos', note: 'Imported from videos.csv: 60 rows.', sheets: [{ name: 'videos', columns: wideCols, rows: wideRows }] }));
  // Like a real import: 25 rows of long titles first, then 16 more columns.
  const titleCols = [{ name: '标题', type: 'text' }, ...wideCols.slice(1)];
  const titleRows = Array.from({ length: 25 }, (_, r) => ({ id: `t${r + 1}`, cells: titleCols.map((col, c) => (c ? String((r + 1) * (c + 3)) : `第${r + 1}个视频：程序员如何做出月营收四十万刀的App`)) }));
  writeDoc('titles', 'Titles', M.sheetDocumentHtml({ title: 'Titles', sheets: [{ name: 'videos', columns: titleCols, rows: titleRows }] }));
  // An empty note, as an edit that cleared its line leaves it (the live doc
  // the phone report came from had one): it must not take a band at the top.
  writeDoc('blank-note', 'Blank note', M.sheetDocumentHtml({ title: 'Blank note', sheets: [{ name: 'videos', columns: titleCols, rows: titleRows }] }).replace(/(<table)/, '<p class="sheet-note"><br></p>$1'));
  writeDoc('weekly', 'Weekly', `<!doctype html><html><head><meta charset="utf-8"><title>Weekly</title></head><body><main><h1>Weekly</h1><p>This week's numbers:</p><figure data-tdoc-embed="sheet" data-src="/d/videos" data-rows="4"><a href="/d/videos">Videos</a></figure><p>After the embed.</p></main></body></html>`);
  // Sheet docs the page must not take over (each would leave something
  // unseen under the fixed sheet), and one it must: a note holding an <h1>.
  const sheetPage = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><main>${body}</main></body></html>`;
  writeDoc('notes-h1', 'Notes h1', sheetPage('Notes h1', `<h1>Notes h1</h1><details class="sheet-note" open><summary>Notes</summary><h1>Background</h1><p>Folded prose.</p></details>${M.tableHtml(tab('Runs', 'one'))}`));
  writeDoc('two-notes', 'Two notes', sheetPage('Two notes', `<h1>Two notes</h1><p class="sheet-note">First note.</p>${M.tableHtml(tab('A', 'one'))}<p class="sheet-note">Second note.</p>${M.tableHtml(tab('B', 'two'))}`));
  writeDoc('labelled', 'Labelled', sheetPage('Labelled', `<h1>Labelled</h1>${M.tableHtml(tab('A', 'one'))}<h1>Second label</h1>${M.tableHtml(tab('B', 'two'))}`));
  writeDoc('ruled', 'Ruled', sheetPage('Ruled', `<h1>Ruled</h1>${M.tableHtml(tab('A', 'one'))}<hr>${M.tableHtml(tab('B', 'two'))}`));
  writeDoc('plan', 'Plan', `<!doctype html><html><head><meta charset="utf-8"><title>Plan</title></head><body><main><h1>Plan</h1><p>Before the table.</p>${M.tableHtml(tab('Runs', 'one'))}<p>After.</p></main></body></html>`);

  const port = await reservePort();
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], {
    env: { ...process.env, TDOC_DIR: root, TDOC_PORT: String(port), TDOC_E2E_USER: 'owner' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const base = `http://127.0.0.1:${port}`;
  let browser;
  console.log('a sheet doc stands alone; an embedded sheet still opens on its own');
  try {
    await waitForServer(port);
    browser = await chromium.launch({ headless: true });

    const open = async (page, url) => {
      await page.goto(`${base}${url}`);
      await page.locator('.tdoc-document-app').waitFor();
      const frame = page.frameLocator('iframe[aria-label="Document content"]');
      await frame.locator('.tdoc-sheet').first().waitFor();
      const doc = page.frames().find((f) => f.url().includes('/frame'));
      // The shell's config has reached the viewer (its first render after it).
      await doc.waitForFunction(() => window.__tdocSheets && document.querySelector('.tdoc-sheet .ts-row, .tdoc-sheet .ts-flat'));
      await page.waitForTimeout(300);
      return { frame, doc };
    };
    // What the sheet's chrome offers, as a person sees it.
    const chrome = (doc) => doc.evaluate(() => {
      const shown = (el) => !!el && !el.hidden && !el.closest('[hidden]') && el.getClientRects().length > 0;
      const named = (re) => Array.from(document.querySelectorAll('.tdoc-sheet a, .tdoc-sheet button')).filter((el) => shown(el) && re.test(el.getAttribute('aria-label') || el.textContent || ''));
      const h1 = document.querySelector('h1');
      return {
        expanded: window.__tdocSheets.expanded(),
        // The way back to the doc: the doc's title in the breadcrumb ("Doc / Tab").
        back: Array.from(document.querySelectorAll('.tdoc-sheet .ts-crumb-doc')).filter(shown).length,
        crumbs: shown(document.querySelector('.ts-xtitle')) ? Array.from(document.querySelectorAll('.ts-xtitle > *')).filter(shown).map((el) => el.textContent) : null,
        // "Plan / Runs": as much space before the slash as after it (the words, not the hover box).
        spacing: (() => {
          const doc = Array.from(document.querySelectorAll('.ts-xtitle .ts-crumb-doc')).find(shown), sep = document.querySelector('.ts-crumb-sep'), tab = document.querySelector('.ts-crumb-tab');
          if (!doc || !shown(sep) || !shown(tab)) return null;
          const r = document.createRange(); r.selectNodeContents(doc);
          const words = r.getBoundingClientRect(), s = sep.getBoundingClientRect(), t = tab.getBoundingClientRect();
          return { before: Math.round(s.left - words.right), after: Math.round(t.left - s.right) };
        })(),
        alone: named(/Open (this sheet )?on its own/).length,
        close: named(/^Close full screen/).length,
        expand: named(/^Expand sheet/).length,
        xhead: shown(document.querySelector('.ts-xhead')),
        title: h1 && h1.getBoundingClientRect().height > 0 && getComputedStyle(h1).visibility !== 'hidden' ? h1.textContent.trim() : '',
        tabs: Array.from(document.querySelectorAll('.ts-tab')).filter(shown).map((b) => `${b.textContent}${b.getAttribute('aria-selected') === 'true' ? '*' : ''}`),
      };
    });
    const shot = async (page, name) => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    };

    for (const [label, viewport, mobile] of [['desktop', { width: 1280, height: 820 }, false], ['phone', { width: 390, height: 844 }, true]]) {
      const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
      await context.addInitScript(() => { window.__TDOC_FLAGS__ = Object.assign(window.__TDOC_FLAGS__ || {}, { sheetEmbeds: true }); });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));

      for (const url of ['/d/budget', '/d/budget?sheet=1', '/d/budget#expand=1']) {
        await test(`${label}: sheet doc at ${url} is a full page sheet, with nothing to go back to`, async () => {
          await page.goto('about:blank');
          const { doc } = await open(page, url);
          const c = await chrome(doc);
          assert(!c.expanded.on && !c.expanded.alone, `${url}: not the full-screen overlay: ${JSON.stringify(c.expanded)}`);
          assert(c.expanded.sheetOnly, `${url}: read as a sheet doc`);
          assert(!c.back && !c.alone && !c.close && !c.expand && !c.xhead, `${url}: no back / own-page / close / expand chrome: ${JSON.stringify(c)}`);
          assert(c.title === '', `${url}: no title block: the shell's bar names the doc: ${JSON.stringify(c.title)}`);
          assert(c.expanded.page, `${url}: the sheet is the page`);
          assert(JSON.stringify(c.tabs) === JSON.stringify(['Spend*', 'Income']), `${url}: both tabs, the first open: ${JSON.stringify(c.tabs)}`);
          await shot(page, `sheet-doc-${url.includes('?') ? 'sheet1' : url.includes('#') ? 'expand' : 'plain'}-${label}`);
        });
      }

      await test(`${label}: ?sheet=2 on a sheet doc opens that tab in place`, async () => {
        await page.goto('about:blank');
        const { doc } = await open(page, '/d/budget?sheet=2');
        const c = await chrome(doc);
        assert(!c.expanded.on && !c.back, `not full screen, no back: ${JSON.stringify(c)}`);
        assert(JSON.stringify(c.tabs) === JSON.stringify(['Spend', 'Income*']), `the second tab is open, the strip kept: ${JSON.stringify(c.tabs)}`);
        const grid = () => doc.evaluate(() => document.querySelector('.tdoc-sheet .ts-grid').textContent);
        assert(/Salary/.test(await grid()) && !/Rent/.test(await grid()), 'its rows show');
        // Back to the first tab (the same shape: one row, two columns) draws its rows.
        await doc.locator('.ts-tab', { hasText: 'Spend' }).click();
        await doc.waitForFunction(() => /Rent/.test(document.querySelector('.tdoc-sheet .ts-grid').textContent));
        assert(!/Salary/.test(await grid()), 'the other tab\'s rows are gone');
      });

      await test(`${label}: ?sheet=2 leaves the address once used: after a click on tab 1, a reload stays on tab 1`, async () => {
        await page.goto('about:blank');
        let { doc } = await open(page, '/d/budget?sheet=2');
        // The address is what is on screen: no ?sheet=, the view names the tab.
        await page.waitForFunction(() => !new URLSearchParams(location.search).has('sheet'));
        // The view in the hash names the open tab ({"a":"<tab>"}, encoded).
        const activeIn = (tab) => page.waitForFunction((t) => { let h = location.hash; for (let i = 0; i < 3; i++) { try { h = decodeURIComponent(h); } catch {} } return h.includes(`"a":"${t}"`); }, tab);
        await activeIn('Income');
        await doc.locator('.ts-tab', { hasText: 'Spend' }).click();
        await activeIn('Spend');
        await page.reload();
        await page.locator('.tdoc-document-app').waitFor();
        await page.frameLocator('iframe[aria-label="Document content"]').locator('.tdoc-sheet .ts-row').first().waitFor();
        doc = page.frames().find((f) => f.url().includes('/frame'));
        await page.waitForTimeout(300);
        const c = await chrome(doc);
        assert(JSON.stringify(c.tabs) === JSON.stringify(['Spend*', 'Income']), `reload stays on tab 1: ${JSON.stringify(c.tabs)} at ${page.url()}`);
        assert(/Rent/.test(await doc.evaluate(() => document.querySelector('.tdoc-sheet .ts-grid').textContent)), 'tab 1 rows');
        assert(!c.back && !c.expanded.on, 'still no back / full screen');
      });

      await test(`${label}: a sheet in a prose doc still expands, opens on its own, and goes back to the doc`, async () => {
        await page.goto('about:blank');
        let { doc } = await open(page, '/d/plan');
        let c = await chrome(doc);
        assert(!c.expanded.sheetOnly && c.expand === 1 && !c.back, `embedded: the expand button only: ${JSON.stringify(c)}`);
        await doc.locator('.tdoc-sheet button[aria-label^="Expand sheet"]').click();
        await doc.waitForFunction(() => window.__tdocSheets.expanded().on);
        c = await chrome(doc);
        assert(c.alone === 1 && c.close === 1 && c.back === 1, `full screen: Open on its own + close, and the breadcrumb: ${JSON.stringify(c)}`);
        assert(JSON.stringify(c.crumbs) === JSON.stringify(['Plan', '/', 'Runs']), `breadcrumb Plan / Runs: ${JSON.stringify(c.crumbs)}`);
        assert(c.spacing && Math.abs(c.spacing.before - c.spacing.after) <= 1 && c.spacing.before >= 4, `even space around the slash: ${JSON.stringify(c.spacing)}`);
        await shot(page, `embedded-expanded-${label}`);
        // Hovered, the title reads as a link.
        if (!mobile) {
          await doc.locator('.ts-xtitle button.ts-crumb-doc').hover();
          const look = await doc.evaluate(() => { const st = getComputedStyle(document.querySelector('.ts-xtitle button.ts-crumb-doc')); return { line: st.textDecorationLine, color: st.color }; });
          assert(look.line === 'underline' && look.color === 'rgb(22, 82, 240)', `underlined, in the accent colour, on hover: ${JSON.stringify(look)}`);
          await shot(page, `embedded-expanded-hover-${label}`);
        }
        // Keyboard: the title is a button in the tab order.
        assert(await doc.evaluate(() => { const b = document.querySelector('.ts-xtitle button.ts-crumb-doc'); return b.tabIndex >= 0 && !b.disabled; }), 'focusable');
        // In full screen the doc's title closes it: the doc is right there.
        await doc.locator('.ts-xtitle button.ts-crumb-doc').click();
        await doc.waitForFunction(() => !window.__tdocSheets.expanded().on);
        assert(/\/d\/plan(?:\/v\/1)?$/.test(new URL(page.url()).pathname), `still on the doc: ${page.url()}`);
        await page.goto('about:blank');
        ({ doc } = await open(page, '/d/plan?sheet=1'));
        await doc.waitForFunction(() => window.__tdocSheets.expanded().alone === 1);
        c = await chrome(doc);
        assert(c.back === 1 && !c.alone && !c.close, `own page: the breadcrumb's doc link only: ${JSON.stringify(c)}`);
        assert(JSON.stringify(c.crumbs) === JSON.stringify(['Plan', '/', 'Runs']), `breadcrumb Plan / Runs: ${JSON.stringify(c.crumbs)}`);
        assert(c.spacing && Math.abs(c.spacing.before - c.spacing.after) <= 1, `even space around the slash: ${JSON.stringify(c.spacing)}`);
        const href = await doc.evaluate(() => document.querySelector('.ts-xtitle a.ts-crumb-doc').getAttribute('href'));
        assert(/^\/d\/plan(?:\/v\/1)?(?:#|$)/.test(href), `the doc's title goes to the doc: ${href}`);
        await shot(page, `embedded-alone-${label}`);
      });

      await test(`${label}: a sheet doc's page has one scroller, the grid, filling the frame`, async () => {
        await page.goto('about:blank');
        const { doc } = await open(page, '/d/videos');
        // The shell's page does not scroll either: the frame fills it.
        const outer = await page.evaluate(() => { const se = document.scrollingElement; return se.scrollHeight - se.clientHeight; });
        assert(outer <= 1, `the shell page does not scroll: ${outer}px`);
        const read = () => doc.evaluate(() => {
          const scrollers = [];
          const root = document.scrollingElement;
          if (root.scrollHeight > root.clientHeight + 1 && getComputedStyle(document.documentElement).overflowY !== 'hidden' && getComputedStyle(document.body).overflowY !== 'hidden') scrollers.push('page');
          for (const el of document.body.querySelectorAll('*')) {
            const st = getComputedStyle(el);
            const y = el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(st.overflowY);
            const x = el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(st.overflowX);
            if ((x || y) && el.getClientRects().length) scrollers.push(el.className || el.tagName);
          }
          const grid = document.querySelector('.tdoc-sheet .ts-grid').getBoundingClientRect();
          const h1 = document.querySelector('h1'), note = document.querySelector('.sheet-note');
          return {
            scrollers, gridBottom: grid.bottom, gridTop: grid.top, innerH: innerHeight, scrollY,
            titleShown: !!h1 && h1.getClientRects().length > 0, noteBottom: note && note.getClientRects().length ? note.getBoundingClientRect().bottom : null,
            headTop: document.querySelector('.tdoc-sheet .ts-head').getBoundingClientRect().top,
          };
        });
        const before = await read();
        assert(JSON.stringify(before.scrollers) === JSON.stringify(['ts-grid']), `the grid is the one scroller: ${JSON.stringify(before.scrollers)}`);
        assert(!before.titleShown, 'no title block above the grid');
        // The sheet's note (an import's line, Convert to Sheet's prose) stays, one line above the tabs.
        assert(before.noteBottom != null && before.noteBottom < before.gridTop && before.noteBottom < 60, `the note, on top: ${before.noteBottom}`);
        assert(before.gridTop < 200, `the grid starts near the top: ${before.gridTop}`);
        assert(before.innerH - before.gridBottom <= 24 && before.gridBottom <= before.innerH, `the grid reaches the frame's bottom: ${before.gridBottom} of ${before.innerH}`);
        // A wheel over the grid scrolls the grid, not the page; the header row stays.
        const box = await page.locator('iframe[aria-label="Document content"]').boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        if (!mobile) await page.mouse.wheel(0, 600);
        // The page asked to scroll stays put; the grid scrolls (a phone's swipe, a wheel without one).
        await doc.evaluate(() => { window.scrollBy(0, 600); const g = document.querySelector('.tdoc-sheet .ts-grid'); if (!g.scrollTop) g.scrollTop = 600; g.scrollLeft = 300; });
        await page.waitForTimeout(200);
        const after = await read();
        const grid = await doc.evaluate(() => { const g = document.querySelector('.tdoc-sheet .ts-grid'); return { top: g.scrollTop, left: g.scrollLeft }; });
        assert(after.scrollY === 0, `the frame's page stays put: scrollY ${after.scrollY}`);
        assert(grid.top > 0 && grid.left > 0, `the grid scrolls both ways: ${JSON.stringify(grid)}`);
        assert(Math.abs(after.headTop - before.headTop) <= 1, `the header row stays: ${before.headTop} -> ${after.headTop}`);
        await shot(page, `sheet-doc-page-${label}`);
      });

      await test(`${label}: a prose doc holding a sheet keeps its page; an embedded sheet still renders`, async () => {
        await page.goto('about:blank');
        let { doc } = await open(page, '/d/plan');
        const plan = await doc.evaluate(() => ({ page: window.__tdocSheets.expanded().page, title: document.querySelector('h1').getClientRects().length > 0, cls: document.querySelector('.tdoc-sheet').className }));
        assert(!plan.page && plan.title && !/is-page/.test(plan.cls), `a doc with prose is a doc: ${JSON.stringify(plan)}`);
        await page.goto('about:blank');
        await page.goto(`${base}/d/weekly`);
        await page.frameLocator('iframe[aria-label="Document content"]').locator('h1').first().waitFor();
        doc = page.frames().find((f) => f.url().includes('/frame'));
        await doc.waitForFunction(() => window.__tdocSheetEmbeds && window.__tdocSheetEmbeds.list().length === 1 && window.__tdocSheetEmbeds.list()[0].state !== 'loading', null, { timeout: 15000 });
        const embed = await doc.evaluate(() => ({ list: window.__tdocSheetEmbeds.list(), title: document.querySelector('h1').getClientRects().length > 0, viewer: !!document.querySelector('.tdoc-sheet.is-page') }));
        assert(embed.list[0].state === 'live' && embed.list[0].rows === 4, `the embed is live: ${JSON.stringify(embed.list)}`);
        assert(embed.title && !embed.viewer, `the embedding page is a doc: ${JSON.stringify(embed)}`);
        await shot(page, `sheet-embed-page-${label}`);
      });

      await test(`${label}: only the title hides; a second note, a second <h1> or an <hr> keeps the doc layout`, async () => {
        const state = (doc) => doc.evaluate(() => ({
          page: window.__tdocSheets.expanded().page,
          h1s: Array.from(document.querySelectorAll('h1')).filter((h) => !h.closest('[data-tdoc-provider]')).map((h) => `${h.textContent}:${h.getClientRects().length > 0}`),
          notes: Array.from(document.querySelectorAll('.sheet-note')).map((n) => getComputedStyle(n).position),
          scrolls: document.scrollingElement.scrollHeight > document.scrollingElement.clientHeight && getComputedStyle(document.documentElement).overflowY !== 'hidden',
        }));
        await page.goto('about:blank');
        let { doc } = await open(page, '/d/notes-h1');
        let c = await state(doc);
        assert(c.page && JSON.stringify(c.h1s) === JSON.stringify(['Notes h1:false', 'Background:true']), `the title hides, the note's own heading shows: ${JSON.stringify(c)}`);
        for (const slug of ['two-notes', 'labelled', 'ruled']) {
          await page.goto('about:blank');
          ({ doc } = await open(page, `/d/${slug}`));
          c = await state(doc);
          assert(!c.page && c.notes.every((pos) => pos !== 'fixed') && c.h1s.every((h) => h.endsWith(':true')), `${slug}: the doc layout, everything shown: ${JSON.stringify(c)}`);
        }
      });

      await test(`${label}: a restored draft with prose leaves the page; printed, the grid keeps its height`, async () => {
        await page.goto('about:blank');
        const { doc } = await open(page, '/d/videos');
        // Printed: the doc as before, the grid as tall as it was (not every row).
        await page.emulateMedia({ media: 'print' });
        const printed = await doc.evaluate(() => { const g = document.querySelector('.tdoc-sheet .ts-grid'); return { h: g.getBoundingClientRect().height, pos: getComputedStyle(document.querySelector('.tdoc-sheet')).position, title: document.querySelector('h1').getClientRects().length > 0 }; });
        await page.emulateMedia({ media: 'screen' });
        assert(printed.pos !== 'fixed' && printed.title && printed.h > 100 && printed.h < 900, `print: ${JSON.stringify(printed)}`);
        // Edit mode restores a draft that has a paragraph: the page decides again.
        await doc.evaluate(() => { const p = document.createElement('p'); p.textContent = 'Restored prose.'; document.querySelector('main').appendChild(p); });
        await page.evaluate(() => document.querySelector('iframe[aria-label="Document content"]').contentWindow.postMessage({ source: 'tdoc-shell', type: 'tdoc:editRestore' }, '*'));
        await doc.waitForFunction(() => !window.__tdocSheets.expanded().page);
        const after = await doc.evaluate(() => { const p = Array.from(document.querySelectorAll('p')).find((x) => x.textContent === 'Restored prose.'); const r = p.getBoundingClientRect(); return { shown: r.height > 0, cls: document.querySelector('.tdoc-sheet').className }; });
        assert(after.shown && !/is-page/.test(after.cls), `the restored prose is a doc's again: ${JSON.stringify(after)}`);
      });

      // Reading (Julie, 2026-12-14: "a sheet is just a sheet -- do you need
      // this many features when reading?"): the page opens as a plain table.
      // No cell picked on load, no strip for a single tab, no type marks or
      // column menus, the search an icon; the first cell picked brings the
      // tools back (and the picked cell's ring).
      await test(`${label}: a sheet doc's page reads as a plain table until a cell is picked`, async () => {
        await page.goto('about:blank');
        const { frame, doc } = await open(page, '/d/videos');
        const look = () => doc.evaluate(() => {
          const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none' && getComputedStyle(el).opacity !== '0';
          const ringed = Array.from(document.querySelectorAll('.tdoc-sheet .ts-c')).filter((c) => getComputedStyle(c).boxShadow !== 'none');
          const search = document.querySelector('.tdoc-sheet .ts-search').getBoundingClientRect();
          return {
            reading: document.querySelector('.tdoc-sheet').classList.contains('is-reading'),
            ringed: ringed.map((c) => c.textContent),
            tabs: shown(document.querySelector('.tdoc-sheet .ts-tabs')),
            // Out of sight, still named for a screen reader.
            glyphs: Array.from(document.querySelectorAll('.tdoc-sheet .ts-glyph')).filter((g) => shown(g) && g.getBoundingClientRect().width > 1).length,
            glyphNames: Array.from(document.querySelectorAll('.tdoc-sheet .ts-glyph')).filter((g) => g.getClientRects().length && g.getAttribute('aria-label')).length,
            menus: Array.from(document.querySelectorAll('.tdoc-sheet .ts-h [data-act="menu"], .tdoc-sheet .ts-cmenu')).filter(shown).length,
            search: Math.round(search.width),
            active: document.activeElement && document.activeElement.className,
          };
        });
        const before = await look();
        assert(before.reading, `reading on load: ${JSON.stringify(before)}`);
        assert(!before.ringed.length, `no cell selected on load: ${JSON.stringify(before.ringed)}`);
        assert(!before.tabs, 'one tab: no tab strip');
        assert(!before.glyphs && !before.menus, `no type marks or column menus: ${JSON.stringify(before)}`);
        assert(before.glyphNames === 17, `the column types stay named for a screen reader: ${before.glyphNames}`);
        assert(mobile ? before.search === 0 : before.search <= 40, `the search is its icon (none on a phone): ${before.search}px`);
        await shot(page, `sheet-doc-reading-${label}`);
        if (!mobile) {
          // A header's menu shows on its hover.
          await frame.locator('.ts-h[data-c="1"]').hover();
          assert(await doc.evaluate(() => getComputedStyle(document.querySelector('.ts-h[data-c="1"] [data-act="menu"]')).opacity === '1'), 'the column menu on hover');
        }
        if (mobile) {
          // A phone shows the bar and the grid only: the search row waits in
          // the shell's ⋯ (Search this sheet), and goes again once left empty.
          assert(!(await doc.evaluate(() => document.querySelector('.ts-bar').getClientRects().length)), 'no search row on a phone');
          await page.locator('.tdoc-bar [aria-label="More actions"]').click();
          await page.locator('[data-action="sheet-search"]').click();
          await doc.waitForFunction(() => document.activeElement === document.querySelector('.ts-search input'), null, { timeout: 3000 });
          assert(await doc.evaluate(() => document.querySelector('.ts-search').getBoundingClientRect().width > 120), 'the search opens from ⋯');
          await doc.evaluate(() => document.activeElement.blur());
          await doc.waitForFunction(() => !document.querySelector('.ts-bar').getClientRects().length, null, { timeout: 3000 });
        } else {
          // The search opens on a tap.
          await frame.locator('.ts-search').click();
          assert(await doc.evaluate(() => document.querySelector('.ts-search').getBoundingClientRect().width > 120), 'the search opens');
          await doc.evaluate(() => document.activeElement.blur());
        }
        if (mobile) {
          // A phone keeps reading: the tap picks the cell, and nothing moves.
          const top0 = await doc.evaluate(() => document.querySelector('.ts-grid').getBoundingClientRect().top);
          await frame.locator('.ts-row[data-i="1"] .ts-c[data-c="1"]').tap();
          await page.waitForTimeout(700);
          const after = await look();
          const top1 = await doc.evaluate(() => document.querySelector('.ts-grid').getBoundingClientRect().top);
          assert(after.reading && after.ringed.length === 1 && !after.glyphs && top0 === top1, `a phone's tap picks the cell and moves nothing: ${JSON.stringify(after)} ${top0} -> ${top1}`);
        } else {
          await frame.locator('.ts-row[data-i="1"] .ts-c[data-c="1"]').click();
          // After the press (and a double-click's window): the tools are back.
          await doc.waitForFunction(() => !document.querySelector('.tdoc-sheet').classList.contains('is-reading'), null, { timeout: 3000 });
          const after = await look();
          assert(!after.reading && after.ringed.length === 1 && after.glyphs > 0 && after.menus > 0, `a picked cell brings the tools back: ${JSON.stringify(after)}`);
        }
        // Two tabs keep their strip.
        await page.goto('about:blank');
        const { doc: two } = await open(page, '/d/budget');
        assert(await two.evaluate(() => document.querySelector('.tdoc-sheet .ts-tabs').getClientRects().length > 0), 'two tabs: the strip');
      });

      if (mobile) await test(`${label}: the first column wraps rather than cut its text, leaving room for the next, for a reader and (a phone does not edit) an editor`, async () => {
        const firstCol = (doc) => doc.evaluate(() => {
          const c = document.querySelector('.ts-row[data-i="0"] .ts-c[data-c="0"]'), next = document.querySelector('.ts-row[data-i="0"] .ts-c[data-c="1"]');
          return { wrap: c.classList.contains('is-wrap'), w: c.getBoundingClientRect().width, nextLeft: next.getBoundingClientRect().left, inner: innerWidth };
        });
        const reader = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
        await reader.route(/\/d\/videos(\?.*)?$/, async (route) => {
          const response = await route.fetch();
          const body = (await response.text()).replace(/window\.__TDOC_SHELL__ = (.*?);<\/script>/, (_, json) => `window.__TDOC_SHELL__ = ${JSON.stringify({ ...JSON.parse(json), canEdit: false })};</script>`);
          await route.fulfill({ response, body });
        });
        const readerPage = await reader.newPage();
        const { doc: rdoc } = await open(readerPage, '/d/videos');
        const col = await firstCol(rdoc);
        assert(col.wrap && col.w >= 120 && col.nextLeft < col.inner - 60, `wrapped, the next column in view: ${JSON.stringify(col)}`);
        await reader.close();
        await page.goto('about:blank');
        const { doc } = await open(page, '/d/videos');
        assert((await firstCol(doc)).wrap, 'an editor\'s phone reads it wrapped too');
      });

      // A phone, signed in as the owner (an editor), modeless or not: no
      // sheet editing chrome, not even with a cell picked; one scroller, the
      // grid, whose header row and first column stay; a swipe picks nothing.
      if (mobile) for (const modelessEdit of [true, false]) await test(`${label}: an editor's phone (modelessEdit ${modelessEdit}) shows no editing chrome, scrolls one grid with its header and first column fixed, and a swipe picks nothing`, async () => {
        const ctx = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
        await ctx.addInitScript((m) => { window.__TDOC_FLAGS__ = Object.assign(window.__TDOC_FLAGS__ || {}, { sheetEmbeds: true, modelessEdit: m }); }, modelessEdit);
        const p = await ctx.newPage();
        const errs = [];
        p.on('pageerror', (error) => errs.push(error.message));
        const { frame, doc } = await open(p, '/d/titles');
        const tools = () => doc.evaluate(() => {
          const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0';
          const any = (q) => Array.from(document.querySelectorAll(q)).some(shown);
          return { fbar: any('.ts-fbar'), tabAdd: any('.ts-tab-add'), note: any('.ts-bar > .ts-note'), addRow: any('.ts-add-row'), addCol: any('[data-act="addcol"]'), grips: any('.ts-rresize') };
        });
        const none = (t) => !Object.values(t).some(Boolean);
        const before = await tools();
        assert(none(before), `no editing chrome on load: ${JSON.stringify(before)}`);
        const at = () => doc.evaluate(() => {
          const g = document.querySelector('.ts-grid'), s = window.__tdocSheets.selection();
          return { top: g.getBoundingClientRect().top, headTop: document.querySelector('.ts-head').getBoundingClientRect().top, sel: s.touched ? `${s.r},${s.c}` : null, st: g.scrollTop, sl: g.scrollLeft };
        });
        const start = await at();
        // A finger dragged up and one dragged sideways pick nothing (whether
        // the browser pans for them or not), and nothing moves.
        const cdp = await ctx.newCDPSession(p);
        const box = await p.locator('iframe[aria-label="Document content"]').boundingBox();
        const x = Math.round(box.x + box.width * 0.7), y = Math.round(box.y + box.height * 0.6);
        for (const [dx, dy] of [[0, -18], [-14, 0]]) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
          for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + k * dx, y: y + k * dy, id: 1 }] });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        }
        await p.waitForTimeout(300);
        const dragged = await at();
        assert(dragged.sel === null, `a drag picks no cell: ${dragged.sel}`);
        // The grid is the one scroller: scrolled both ways, the header row
        // and the grid stay put, and neither page moves.
        await doc.evaluate(() => { const g = document.querySelector('.ts-grid'); g.scrollTop = 200; g.scrollLeft = 400; });
        await p.waitForTimeout(300);
        const swiped = await at();
        assert(swiped.st > 0 && swiped.sl > 0, `the grid scrolls both ways: ${JSON.stringify(swiped)}`);
        assert(swiped.headTop === start.headTop && swiped.top === start.top, `the header row and the grid stay put: ${JSON.stringify([start, swiped])}`);
        assert(await p.evaluate(() => document.scrollingElement.scrollTop) === 0 && await doc.evaluate(() => scrollY) === 0, 'neither page scrolls');
        // The first column is fixed: a visible row's first cell sits right of the row numbers.
        const first = await doc.evaluate(() => {
          const row = Array.from(document.querySelectorAll('.ts-row')).find((r) => { const b = r.getBoundingClientRect(); return b.top > 120 && b.bottom < innerHeight - 40; });
          const c0 = row.querySelector('.ts-c[data-c="0"]'), n = row.querySelector('.ts-n');
          return { i: row.getAttribute('data-i'), left: c0.getBoundingClientRect().left, nRight: n.getBoundingClientRect().right };
        });
        assert(Math.abs(first.left - first.nRight) <= 1, `the first column stays at the left: ${JSON.stringify(first)}`);
        // A tap picks the cell; still no chrome, nothing moves.
        await frame.locator(`.ts-row[data-i="${first.i}"] .ts-c[data-c="0"]`).tap();
        await p.waitForTimeout(700);
        const tapped = await at(), after = await tools();
        assert(tapped.sel === `${first.i},0`, `the tap picks the cell: ${tapped.sel}`);
        assert(none(after), `no editing chrome after a tap: ${JSON.stringify(after)}`);
        assert(tapped.top === start.top && tapped.st === swiped.st && tapped.sl === swiped.sl, `nothing moves on a tap: ${JSON.stringify([swiped, tapped])}`);
        await shot(p, `sheet-doc-phone-editor-${modelessEdit ? 'modeless' : 'classic'}`);
        assert(!errs.length, errs.join('; '));
        await ctx.close();
      });

      // A phone views and comments only, for an editor too (Julie,
      // 2026-12-15): a double-tap on a cell opens no editor, a long press on
      // a header opens no menu, and nothing types into a cell; a header tap
      // still sorts (the reader's own view) and a tap on a cell comments.
      if (mobile) for (const modelessEdit of [true, false]) await test(`${label}: an editor's phone (modelessEdit ${modelessEdit}) edits nothing: no editor on a double-tap, no menu on a long press; a tap sorts, a cell tap comments`, async () => {
        const ctx = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
        await ctx.addInitScript((m) => { window.__TDOC_FLAGS__ = Object.assign(window.__TDOC_FLAGS__ || {}, { sheetEmbeds: true, modelessEdit: m }); }, modelessEdit);
        // As a published doc whose owner is signed in (Edit is theirs).
        await ctx.route(/\/d\/titles(\?.*)?$/, async (route) => {
          const response = await route.fetch();
          const body = (await response.text()).replace(/window\.__TDOC_SHELL__ = (.*?);<\/script>/, (_, json) => `window.__TDOC_SHELL__ = ${JSON.stringify({ ...JSON.parse(json), mode: 'published' })};</script>`);
          await route.fulfill({ response, body });
        });
        const p = await ctx.newPage();
        const errs = [];
        p.on('pageerror', (error) => errs.push(error.message));
        const { frame, doc } = await open(p, '/d/titles');
        if (!modelessEdit) {
          // Edit mode, chosen from ⋯.
          await p.locator('.tdoc-bar [aria-label="More actions"]').click();
          await p.locator('[data-action="mode-edit"]').click();
          await doc.waitForFunction(() => document.documentElement.getAttribute('data-tdoc-interaction-mode') === 'edit', null, { timeout: 5000 });
          await p.keyboard.press('Escape').catch(() => {});
        }
        assert(await doc.evaluate(() => document.documentElement.getAttribute('data-tdoc-interaction-mode')) === 'edit', 'in Edit');
        const hidden = await doc.evaluate(() => {
          const shown = (el) => !!el && el.getClientRects().length > 0;
          return ['.ts-resize', '.ts-rresize', '.ts-fbar', '.ts-tab-add', '.ts-add-row'].filter((q) => Array.from(document.querySelectorAll('.tdoc-sheet ' + q)).some(shown));
        });
        assert(!hidden.length, `no editing chrome or grips: ${JSON.stringify(hidden)}`);
        const cdp = await ctx.newCDPSession(p);
        // Edit's bar in the shell resizes the frame and the grid redraws its
        // header and rows: a box is read once they are there again.
        const boxOf = async (loc) => { let b = null; for (let k = 0; k < 30 && !b; k++) { b = await loc.boundingBox(); if (!b) await p.waitForTimeout(100); } return b; };
        await p.waitForTimeout(300);
        // A long press on a header: no menu.
        const h = await boxOf(frame.locator('.ts-h[data-c="1"]'));
        const hx = Math.round(h.x + 20), hy = Math.round(h.y + h.height / 2);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: hx, y: hy, id: 7 }] });
        await p.waitForTimeout(800);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await p.waitForTimeout(400);
        assert(await frame.locator('[role="menu"]').count() === 0, 'a long press opens no column menu');
        // A double-tap on a cell: no editor; typing changes nothing.
        const c = await boxOf(frame.locator('.ts-row[data-i="2"] .ts-c[data-c="1"]'));
        const cx = Math.round(c.x + 20), cy = Math.round(c.y + c.height / 2);
        const was = await doc.evaluate(() => document.querySelectorAll('table[data-tdoc-sheet] tbody tr')[2].children[1].textContent);
        await p.touchscreen.tap(cx, cy);
        await p.waitForTimeout(80);
        await p.touchscreen.tap(cx, cy);
        await p.waitForTimeout(600);
        assert(await frame.locator('.ts-editor').count() === 0, 'a double-tap opens no cell editor');
        await p.keyboard.type('9');
        await p.waitForTimeout(300);
        assert(await frame.locator('.ts-editor').count() === 0, 'typing opens no cell editor');
        assert(await doc.evaluate(() => document.querySelectorAll('table[data-tdoc-sheet] tbody tr')[2].children[1].textContent) === was, 'the cell is unchanged');
        // Comments still work: modeless, the picked cell's pill; otherwise a
        // tap on the cell (a phone's Edit comments as Comment mode does).
        if (modelessEdit) await frame.locator('.ts-c .tdoc-comment-pill').first().tap();
        await p.locator('.tdoc-popup textarea').first().waitFor({ timeout: 5000 });
        await p.keyboard.press('Escape');
        await p.locator('.tdoc-popup textarea').first().waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
        // The column's chevron (unseen while reading, still pressable) and
        // the corner's view menu: wrap, alignment and freeze are this
        // person's own view on a phone, as a reader's are; nothing is
        // written into the doc, and there is nothing to Save.
        const tableHtml = () => doc.evaluate(() => document.querySelector('table[data-tdoc-sheet]').outerHTML);
        const html0 = await tableHtml();
        const pick = async (open, name) => {
          await open();
          await frame.locator('.ts-pop').waitFor({ timeout: 3000 });
          await frame.locator('.ts-pop .ts-mi').filter({ hasText: name }).first().tap();
          await frame.locator('.ts-pop').waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
          await p.waitForTimeout(300);
        };
        const chevron = async () => { await frame.locator('.ts-h[data-c="1"] [data-act="menu"]').scrollIntoViewIfNeeded(); await frame.locator('.ts-h[data-c="1"] [data-act="menu"]').tap({ force: true }); };
        await pick(chevron, /^Wrap text$/);
        await pick(chevron, /^Center$/);
        await pick(() => frame.locator('.ts-cmenu').tap({ force: true }), /^2 rows$/);
        const view = await doc.evaluate(() => ({ wrap: !!document.querySelector('.ts-row .ts-c[data-c="1"].is-wrap'), frozen: window.__tdocSheets.structure().frozenRows }));
        assert(view.wrap && view.frozen === 2, `the view changed for this person: ${JSON.stringify(view)}`);
        await p.waitForTimeout(1800); // past the widths' save delay
        assert(await tableHtml() === html0, 'the doc\'s table is unchanged');
        assert(!fs.existsSync(path.join(root, 'titles', 'v2')), 'no version was published');
        // Modeless: no Save at all. Edit chosen from ⋯ keeps the shell's bar
        // (plain docs on a phone are another change), with nothing to save.
        const saveBtn = await p.evaluate(() => Array.from(document.querySelectorAll('button')).filter((b) => b.getClientRects().length && !b.disabled && /^Save$/.test(b.textContent.trim())).length);
        assert(saveBtn === 0, 'no Save button to press');
        const draft = await doc.evaluate(() => ({ align: document.querySelector('.ts-row .ts-c[data-c="1"]').style.textAlign || getComputedStyle(document.querySelector('.ts-row .ts-c[data-c="1"]')).textAlign }));
        assert(/center/.test(draft.align), `centred for this person: ${JSON.stringify(draft)}`);
        // A header tap still sorts.
        await frame.locator('.ts-h[data-c="1"] .ts-hname').tap();
        await doc.waitForFunction(() => window.__tdocSheets.tabs()[0].query.sort.length === 1, null, { timeout: 3000 });
        await cdp.detach();
        assert(!errs.length, errs.join('; '));
        await ctx.close();
      });

      // The phone report (Julie, 2026-12-15): a blank band at the top, and
      // the page moving under a swipe. The shell's page is locked (no scroll,
      // no bounce), the grid starts right under the bar (an empty note takes
      // no room, the search row waits in ⋯), and a swipe moves the grid only.
      if (mobile) await test(`${label}: a sheet doc's page is fixed under the bar: no top gap, no page scroll, the grid scrolls`, async () => {
        const ctx = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
        const p = await ctx.newPage();
        const { doc } = await open(p, '/d/blank-note');
        const shell = await p.evaluate(() => {
          const cs = (el) => getComputedStyle(el);
          const bar = document.querySelector('.tdoc-bar').getBoundingClientRect(), frame = document.querySelector('iframe[aria-label="Document content"]').getBoundingClientRect();
          return { barBottom: bar.bottom, frameTop: frame.top, frameBottom: frame.bottom, innerH: innerHeight, html: [cs(document.documentElement).overflowY, cs(document.documentElement).overscrollBehaviorY], body: [cs(document.body).overflowY, cs(document.body).overscrollBehaviorY, cs(document.body).position], extra: document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight };
        });
        assert(shell.html.join() === 'hidden,none' && shell.body.join() === 'hidden,none,fixed', `the shell's page is locked: ${JSON.stringify(shell)}`);
        assert(shell.extra <= 0 && Math.abs(shell.frameTop - shell.barBottom) <= 1 && Math.abs(shell.frameBottom - shell.innerH) <= 1, `the frame fills the rest: ${JSON.stringify(shell)}`);
        const inner = () => doc.evaluate(() => {
          const g = document.querySelector('.tdoc-sheet .ts-grid');
          const note = document.querySelector('.sheet-note');
          return { gridTop: g.getBoundingClientRect().top, headTop: document.querySelector('.ts-head').getBoundingClientRect().top, st: g.scrollTop, sl: g.scrollLeft, scrollY, scrollX, note: note.getClientRects().length };
        });
        const before = await inner();
        assert(!before.note, 'the empty note takes no room');
        assert(before.gridTop <= 12, `the grid starts right under the bar: ${before.gridTop}px into the frame`);
        // Finger swipes, up and sideways, over the grid and over the bar.
        const cdp = await ctx.newCDPSession(p);
        const swipe = async (x0, y0, x1, y1) => {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0, id: 3 }] });
          for (let k = 1; k <= 10; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (x1 - x0) * k / 10, y: y0 + (y1 - y0) * k / 10, id: 3 }] }); await p.waitForTimeout(16); }
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await p.waitForTimeout(400);
        };
        const w = viewport.width;
        await swipe(w / 2, 600, w / 2, 250);
        await swipe(w - 40, 500, 80, 500);
        await swipe(w / 2, 20, w / 2, 400);
        const after = await inner();
        const outer = await p.evaluate(() => [scrollX, scrollY, document.scrollingElement.scrollTop]);
        assert(after.st > 0 && after.sl > 0, `the grid scrolled under the swipes: ${JSON.stringify(after)}`);
        assert(after.scrollY === 0 && after.scrollX === 0 && outer.every((v) => v === 0), `neither page moved: ${JSON.stringify([after, outer])}`);
        assert(after.gridTop === before.gridTop && after.headTop === before.headTop, `the grid and its header row stay put: ${JSON.stringify([before, after])}`);
        await shot(p, 'sheet-doc-phone-fixed');
        await cdp.detach();
        await ctx.close();
      });

      // A narrow desktop window (600px, a mouse: not a phone) still edits:
      // a phone is a touch screen with no hover, not a width.
      if (!mobile) await test('a 600px desktop window with a mouse still edits a cell', async () => {
        const ctx = await browser.newContext({ viewport: { width: 600, height: 800 } });
        await ctx.addInitScript(() => { window.__TDOC_FLAGS__ = Object.assign(window.__TDOC_FLAGS__ || {}, { modelessEdit: true }); });
        await ctx.route(/\/d\/titles(\?.*)?$/, async (route) => {
          const response = await route.fetch();
          const body = (await response.text()).replace(/window\.__TDOC_SHELL__ = (.*?);<\/script>/, (_, json) => `window.__TDOC_SHELL__ = ${JSON.stringify({ ...JSON.parse(json), mode: 'published' })};</script>`);
          await route.fulfill({ response, body });
        });
        const p = await ctx.newPage();
        const { frame, doc } = await open(p, '/d/titles');
        assert(!(await doc.evaluate(() => matchMedia('(pointer:coarse)').matches)), 'a fine pointer');
        await frame.locator('.ts-row[data-i="3"] .ts-c[data-c="1"]').dblclick();
        await frame.locator('.ts-editor').waitFor({ timeout: 4000 });
        await p.keyboard.press('Escape');
        await ctx.close();
      });

      // On a desktop, an editor's format toolbar sits right under the bar (an
      // empty note left a blank band above it, and the grid's flex squeezed
      // the toolbar).
      if (!mobile) await test(`${label}: an editor's format toolbar sits right under the bar, at its full height`, async () => {
        const ctx = await browser.newContext({ viewport });
        await ctx.addInitScript(() => { window.__TDOC_FLAGS__ = Object.assign(window.__TDOC_FLAGS__ || {}, { modelessEdit: true }); });
        await ctx.route(/\/d\/blank-note(\?.*)?$/, async (route) => {
          const response = await route.fetch();
          const body = (await response.text()).replace(/window\.__TDOC_SHELL__ = (.*?);<\/script>/, (_, json) => `window.__TDOC_SHELL__ = ${JSON.stringify({ ...JSON.parse(json), mode: 'published' })};</script>`);
          await route.fulfill({ response, body });
        });
        const p = await ctx.newPage();
        const { frame, doc } = await open(p, '/d/blank-note');
        await frame.locator('.ts-row[data-i="2"] .ts-c[data-c="1"]').click();
        await doc.waitForFunction(() => { const b = document.querySelector('.ts-fbar'); return b && b.getClientRects().length > 0; }, null, { timeout: 4000 });
        const fbar = await doc.evaluate(() => { const r = document.querySelector('.ts-fbar').getBoundingClientRect(); return { top: r.top, h: r.height }; });
        assert(fbar.top <= 12, `the toolbar starts under the bar: ${fbar.top}px into the frame`);
        assert(fbar.h >= 34, `the toolbar keeps its height: ${fbar.h}px`);
        await shot(p, 'sheet-doc-desktop-editor-toolbar');
        await ctx.close();
      });

      // A wide touch screen (a tablet) gets the tools back after a tap, as a
      // mouse does: later, with the tapped row kept under the finger, and a
      // double-tap edits the cell tapped.
      if (!mobile) await test('tablet: a tap on a sheet page leaves the cell where it was; the tools come later; a double-tap edits that cell', async () => {
        const ctx = await browser.newContext({ viewport: { width: 1024, height: 768 }, isMobile: true, hasTouch: true });
        await ctx.addInitScript(() => { window.__TDOC_FLAGS__ = Object.assign(window.__TDOC_FLAGS__ || {}, { sheetEmbeds: true, modelessEdit: true }); });
        const p = await ctx.newPage();
        const { frame, doc } = await open(p, '/d/videos');
        const cell = frame.locator('.ts-row[data-i="6"] .ts-c[data-c="2"]');
        const reading = () => doc.evaluate(() => document.querySelector('.tdoc-sheet').classList.contains('is-reading'));
        assert(await reading(), 'reading on load');
        const b0 = await cell.boundingBox();
        const x = Math.round(b0.x + 20), y = Math.round(b0.y + b0.height / 2);
        await p.touchscreen.tap(x, y);
        const b1 = await cell.boundingBox();
        assert(await reading(), 'the tools wait until after the tap');
        assert(Math.abs(b1.y - b0.y) <= 1, `the tapped cell stays put at the tap: ${b0.y} -> ${b1.y}`);
        const s = await doc.evaluate(() => window.__tdocSheets.selection());
        assert(s.touched && s.r === 6 && s.c === 2, `the tap picks the cell: ${JSON.stringify(s)}`);
        await doc.waitForFunction(() => !document.querySelector('.tdoc-sheet').classList.contains('is-reading'), null, { timeout: 3000 });
        await p.waitForTimeout(200);
        const b2 = await cell.boundingBox();
        assert(Math.abs(b2.y - b0.y) <= 1, `the tools came back with the cell kept under the finger: ${b0.y} -> ${b2.y}`);
        // A double-tap, from reading again (a fresh load), edits the cell tapped.
        await p.reload();
        const again = await open(p, '/d/videos');
        const c2 = again.frame.locator('.ts-row[data-i="6"] .ts-c[data-c="2"]');
        const d = await c2.boundingBox();
        await p.touchscreen.tap(Math.round(d.x + 20), Math.round(d.y + d.height / 2));
        await p.waitForTimeout(80);
        await p.touchscreen.tap(Math.round(d.x + 20), Math.round(d.y + d.height / 2));
        await again.frame.locator('.ts-editor').waitFor({ timeout: 3000 });
        const e = await again.doc.evaluate(() => window.__tdocSheets.selection());
        assert(e.r === 6 && e.c === 2, `the double-tap edits the cell tapped: ${JSON.stringify(e)}`);
        await p.waitForTimeout(700);
        assert(await again.frame.locator('.ts-editor').count() === 1, 'the editor stays open as the tools come back');
        await ctx.close();
      });

      await test(`${label}: no page errors`, async () => {
        assert(!errors.length, errors.join('; '));
      });
      await context.close();
    }
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
