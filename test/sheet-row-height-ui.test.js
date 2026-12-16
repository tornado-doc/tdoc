// A row is never shorter than what its cells show (the live sheet doc
// earn-videos-data-1215, 2026-12-16: on a phone its row 6 cut the title to
// half a line while every other two-line title got its full height). That
// row had a height set by hand (data-height="24", the minimum) on a desktop,
// where the title column is one line. A phone wraps a sheet doc's first
// column for its reader (sheets-viewer.js readLayout, tab.autoWrap), and the
// set height won over the measured one, so the second line was cut. Where
// the view wraps a column nobody asked to wrap, a set height is a floor:
// the row is as tall as its wrapped text, or taller if it was set taller.
// Where the doc's own layout is shown (a desktop), a set height stays as set.
// Phone (iPhone 13) and desktop; every row, scrolled through.
// TDOC_TEST_SCREENSHOTS=<dir> saves a screenshot of each.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { requirePlaywrightOrSkip, reservePort } = require('./helpers/fixture-server');
const { chromium, devices } = requirePlaywrightOrSkip('sheet-row-height-ui.test.js');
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tdoc-sheet-rowh-'));
  // The live doc's shape: a long Chinese title first, a date, two tag
  // columns, nine numbers, a tag and a long note; 30 rows, an empty note
  // line above the table. Row 6 (its real title) was set to 24px; row 12 to
  // 120px, taller than anything in it.
  const columns = [
    { name: '标题', type: 'text' }, { name: '发布(PT)', type: 'date' }, { name: '标题类型', type: 'tags' }, { name: '植入卡', type: 'tags' },
    ...['曝光', '曝光里粉丝占比%', '封面点击率%', '5秒内离开%', '2秒退出%', '人均观看(秒)', '互动率%', '涨粉', 'PK最高封面点击率%'].map((name) => ({ name, type: 'number' })),
    { name: '结果', type: 'tags' }, { name: '为什么', type: 'text' },
  ];
  const rows = Array.from({ length: 30 }, (_, r) => {
    const title = r === 5 ? '曾经濒临倒闭，如今却拿下美国六成外卖' : `第${r + 1}个视频：程序员如何做出月营收四十万刀的App`;
    const nums = Array.from({ length: 9 }, (_, k) => String(((r + 3) * (k + 7) * 37) % 1000));
    return {
      id: `r${r + 1}`,
      height: r === 5 ? 24 : r === 11 ? 120 : 0,
      cells: [title, `2026-12-${String((r % 28) + 1).padStart(2, '0')}`, r % 3 ? '生意+数字' : '惨→成功', r % 2 ? '无' : '?', ...nums, '中等', '点击11.4%、2秒只走12%、看114秒，但互动只有6.8%，推到3万就停'],
    };
  });
  const html = M.sheetDocumentHtml({ title: '视频数据', sheets: [{ name: 'videos v2', columns, rows }] }).replace(/(<div class="tdoc-table-scroll">)/, '<p class="sheet-note"><br></p>\n$1');
  fs.mkdirSync(path.join(root, 'videos', 'v1'), { recursive: true });
  fs.writeFileSync(path.join(root, 'videos', 'v1', 'index.html'), html);
  fs.writeFileSync(path.join(root, 'videos', 'meta.json'), JSON.stringify({ slug: 'videos', title: '视频数据', versions: [{ n: 1, created: new Date().toISOString() }] }));

  const port = await reservePort();
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], {
    env: { ...process.env, TDOC_DIR: root, TDOC_PORT: String(port), TDOC_E2E_USER: 'owner' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const base = `http://127.0.0.1:${port}`;
  let browser;
  console.log('a sheet row is as tall as its tallest cell, on a phone and a desktop');
  try {
    await waitForServer(port);
    browser = await chromium.launch({ headless: true });
    // Each drawn row: its height, and how far down its cells' content reaches
    // (a wrapped cell's text, a tag, a number), with the cell's own padding.
    const measure = (doc) => doc.evaluate(() => Array.from(document.querySelectorAll('.tdoc-sheet .ts-row')).map((row) => {
      let need = 0, cutAt = -1;
      row.querySelectorAll('.ts-c').forEach((cell) => {
        let bottom = 0;
        for (const kid of cell.children) if (kid.getClientRects().length) bottom = Math.max(bottom, kid.offsetTop + kid.offsetHeight);
        const pad = parseFloat(getComputedStyle(cell).paddingBottom) || 0;
        const content = Math.ceil(bottom + (cell.classList.contains('is-wrap') ? pad : 0));
        if (content > need) { need = content; cutAt = Number(cell.getAttribute('data-c')); }
      });
      const first = row.querySelector('.ts-c[data-c="0"]');
      return { i: Number(row.getAttribute('data-i')), h: row.getBoundingClientRect().height, need, col: cutAt, wrap0: !!first && first.classList.contains('is-wrap') };
    }));
    // Every row, scrolled through: the grid draws only what is near the view.
    const everyRow = async (doc) => {
      const seen = new Map();
      for (let k = 0; k < 40; k++) {
        for (const row of await measure(doc)) seen.set(row.i, row);
        const done = await doc.evaluate(() => {
          const g = document.querySelector('.tdoc-sheet .ts-grid');
          const end = g.scrollTop + g.clientHeight >= g.scrollHeight - 1;
          g.scrollTop += Math.max(60, g.clientHeight - 80);
          return end;
        });
        await doc.waitForTimeout(120);
        if (done) break;
      }
      for (const row of await measure(doc)) seen.set(row.i, row);
      await doc.evaluate(() => { document.querySelector('.tdoc-sheet .ts-grid').scrollTop = 0; });
      await doc.waitForTimeout(150);
      return Array.from(seen.values()).sort((a, b) => a.i - b.i);
    };

    for (const [label, opts] of [['phone', devices['iPhone 13']], ['desktop', { viewport: { width: 1280, height: 820 } }]]) {
      const context = await browser.newContext(opts);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${base}/d/videos`);
      await page.locator('.tdoc-document-app').waitFor();
      await page.frameLocator('iframe[aria-label="Document content"]').locator('.tdoc-sheet .ts-row').first().waitFor();
      const doc = page.frames().find((f) => f.url().includes('/frame'));
      await doc.waitForFunction(() => window.__tdocSheets && document.querySelector('.tdoc-sheet .ts-row'));
      await page.waitForTimeout(600);
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `sheet-row-height-${label}.png`) }); }
      const all = await everyRow(doc);

      await test(`${label}: all 30 rows drawn and measured`, async () => {
        assert(all.length === 30, `rows seen: ${all.map((r) => r.i).join(',')}`);
        assert(all.every((r) => r.wrap0 === (label === 'phone')), `the first column wraps on the phone only: ${JSON.stringify(all.map((r) => r.wrap0))}`);
      });
      await test(`${label}: every row is at least as tall as its tallest cell's content`, async () => {
        const cut = all.filter((r) => r.h + 0.5 < r.need);
        assert(!cut.length, `rows cut short: ${JSON.stringify(cut)}`);
      });
      await test(`${label}: row 6 (set to 24px) shows its whole title`, async () => {
        const r6 = all.find((r) => r.i === 5), r7 = all.find((r) => r.i === 6);
        if (label === 'phone') {
          // Two lines, like the rows around it.
          assert(r6.need > 40 && r6.h >= r6.need, `row 6 is as tall as its two lines: ${JSON.stringify(r6)}`);
          assert(Math.abs(r6.h - r7.h) <= 2, `row 6 is as tall as row 7 (both two lines): ${r6.h} vs ${r7.h}`);
        } else {
          // The doc's own layout: the height set stays as set.
          assert(r6.h === 24, `row 6 keeps its set 24px on a desktop: ${JSON.stringify(r6)}`);
        }
      });
      await test(`${label}: a row set taller than its content keeps its height`, async () => {
        const r12 = all.find((r) => r.i === 11);
        assert(r12.h === 120, `row 12 stays 120px: ${JSON.stringify(r12)}`);
      });
      await test(`${label}: no page errors`, async () => { assert(!errors.length, errors.join('; ')); });
      await context.close();
    }
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
