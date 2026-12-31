// PDF page images stored beside the doc (doc assets, PDF phase 2 step 3):
// PUT /api/doc/asset stores an image under the doc, the HTML names it as
// /d/<slug>/assets/<sha256>.<ext>, and GET of that path is gated exactly like
// the doc (enforceDocAccess), by cookie / token, or by the key the /frame
// response gives each of the doc's own asset paths (the frame is sandboxed to
// an opaque origin, so the session cookie does not ride along).
//   - access: a private doc's image is unreadable logged out, by another
//     account, with a key minted for another doc, after its reader logs out,
//     after a guest is removed, and once the doc is in Trash; readable by its
//     owner, by an invited guest through the frame key, and by anyone once
//     the doc is shared by link;
//   - versions: v1 keeps its images after a v2 without them; a duplicate gets
//     its own copies; purging the doc deletes them;
//   - downloads (/export): the file carries the doc's images as data: URIs
//     (only after the doc's gate; no key or tdoc URL left in it); one that
//     cannot be read is linked by keyed URL; past 300 images or 40 MB the
//     file links them all and says so at its top (and in the agent banner);
//   - commits: an HTML naming an image never uploaded is refused; a key in
//     a saved path is stripped; the browser save takes a cookie upload;
//   - limits: type, bytes, size per file, files per doc; pending uploads no
//     version names are purged by the cron after a day, committed ones kept;
//   - ownership (the slug's ledger): an upload to a slug no doc has is its
//     uploader's own, never served there and never counted against the doc's
//     owner; only committed images are served; a re-upload never makes a
//     committed image pending again, a dying one is busy, an expired one is
//     refused at save (409), never saved broken;
//   - the hourly limit is the Durable Object counter (concurrent uploads past
//     it refused exactly); a duplicate's copies count against its account,
//     and a copy that stops part way is cleaned up;
//   - the cleanup reaches an expired upload under thousands of fresh markers
//     (hour-keyed markers, R2 pages of 1000), runs on a time/subrequest
//     budget rather than a slug count, finishes files a stopped run left
//     dying, and drops lapsed reader handles (their own queue, one marker a
//     slug a day, swept after the uploads); it takes the subrequests the
//     cron run has left after the Trash purge (measured here); one account holds pending
//     uploads on at most 10 slugs no doc has; a commit re-checks the limits;
//   - keys: the frame keys only the doc's own paths (relative or this
//     origin), never one inside another host's URL; one copied into another doc is stripped on save, wherever it is
//     in the query, or written with character references (&#63;k=,
//     &quest;k=, &#46;jpg); a key names a
//     session handle the ledger knows, not the session; a key's verdict is
//     remembered for TDOC_DOC_ASSET_VERDICT_MS;
//   - no server key: the store says it is unavailable (clients inline);
//   - CLI: tdoc-new --from-pdf writes the pages beside the version (up to
//     300, lazy, 150 dpi), --inline-images keeps the old inlined doc, and
//     tdoc-publish's helper (bin/lib/doc-assets.mjs) stores them through the
//     real routes, skips the ones already there, and names them in the HTML;
//     on a server without the store (or a 503) it inlines them with a notice,
//     and past 50 pages refuses with --pages.
//     The poppler cases say SKIP without poppler.
// Run with: node test/pdf-assets.test.js
const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { root } = require('./helpers/temp-dirs');
const { makePdf } = require('./helpers/make-pdf');
const { loadWorker, makeEnv, issue, req } = require('./helpers/worker-harness');

const ROOT = path.join(__dirname, '..');
const hasPoppler = ['pdftoppm', 'pdftotext'].every((cmd) => !spawnSync(cmd, ['-v'], { stdio: 'ignore' }).error);

(async () => {
  let failed = 0;
  const t = async (name, fn) => { try { await fn(); console.log(`  ✓ ${name}`); } catch (error) { failed++; console.log(`  ✗ ${name}\n    ${String(error.stack || error.message).split('\n').slice(0, 8).join('\n    ')}`); } };

  const mod = await loadWorker();
  const worker = mod.default;
  const env = makeEnv(mod.CommentsStore, { PUBLIC_HOST: 'tdoc.dev', TDOC_EMAIL_ALIAS_SECRET: 'test-secret-for-doc-assets', TDOC_DOC_ASSET_VERDICT_MS: '0' });
  const O = { Origin: 'https://tdoc.dev' };
  const send = async (request) => {
    const r = await worker.fetch(request, env, { waitUntil() {} });
    const buf = Buffer.from(await r.arrayBuffer());
    let body = null; try { body = JSON.parse(buf.toString('utf8')); } catch {}
    return { status: r.status, body, text: buf.toString('utf8'), bytes: buf, headers: r.headers };
  };
  const call = (p, o = {}) => send(req(p, o));
  const fetchImplFor = (e) => async (url, init = {}) => worker.fetch(new Request(url, init), e, { waitUntil() {} });
  const jpeg = (seed) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.createHash('sha256').update(String(seed)).digest(), Buffer.from([0xff, 0xd9])]);
  const put = (slug, bytes, { token = '', cookie = '', type = 'image/jpeg', origin = '' } = {}) => send(new Request(`https://tdoc.dev/api/doc/asset?slug=${slug}`, {
    method: 'PUT',
    headers: { 'Content-Type': type, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(origin ? { Origin: origin } : {}) },
    body: bytes,
  }));
  const page = (n, src) => `<section id="pdf-page-${n}" class="tdoc-pdf-page" data-tdoc-pdf-page="${n}" style="aspect-ratio:612/792"><img src="${src}" alt="Page ${n}" loading="lazy" width="612" height="792"><div class="tdoc-pdf-text"><span style="left:10%;top:10%;width:40%;height:2%;line-height:2cqw;font-size:2cqw">Page ${n} words</span><br></div></section>`;
  const doc = (...pages) => `<!doctype html><html data-tdoc-design="custom"><head><title>Report</title></head><body><main class="tdoc-pdf" data-tdoc-pdf="${pages.length}">${pages.join('\n')}</main></body></html>`;
  const upload = (who, slug, version, html, extra = {}) => call('/api/upload', { method: 'POST', token: who.token, body: { slug, version, html, meta: { title: slug }, ...extra } });
  const frame = (slug, v, cookie = '') => call(`/d/${slug}/v/${v}/frame`, { cookie, dest: 'iframe' });
  const keyedPaths = (html) => [...html.matchAll(/\/d\/[a-z0-9-]+\/assets\/[0-9a-f]{64}\.jpg\?k=[A-Za-z0-9_-]+/g)].map((m) => m[0]);
  const getAsset = (path, o = {}) => call(path, o);
  // The slug's ledger (worker docAssetLedgerHandle), read and driven as the
  // worker does.
  const ledgerName = (slug) => `__tdoc-assets__:${slug}`;
  const ledgerOp = async (slug, op, e = env) => (await e.COMMENTS.get(ledgerName(slug)).fetch('https://do/doc-assets', { method: 'POST', body: JSON.stringify({ slug: ledgerName(slug), op }) })).json();
  const ledgerRows = async (slug, q, e = env) => { await ledgerOp(slug, { kind: 'serve', file: '0'.repeat(64) + '.jpg' }, e); return [...e.COMMENTS.stateFor(ledgerName(slug)).storage.sql.exec(q)]; };
  const fileOf = (url) => url.split('/').pop();
  // The account's hourly upload counter, set to `n` used.
  const seedRate = async (accountId, n) => {
    const name = `__tdoc-search__:r:doc-asset:${accountId}`;
    const bump = (k) => env.COMMENTS.get(name).fetch('https://do/search', { method: 'POST', body: JSON.stringify({ slug: name, op: { kind: 'rate', bucket: `doc-asset:${accountId}`, limit: 1500, window: 3600, n: k } }) });
    await bump(1);
    env.COMMENTS.stateFor(name).storage.sql.exec('DELETE FROM search_rate');
    await bump(n);
  };

  const julie = await issue(worker, env, 'julie');
  const bob = await issue(worker, env, 'bob');
  const eve = await issue(worker, env, 'eve');

  console.log('PDF page images: upload and commit');
  let p1, p2;
  await t('an account token uploads pages for a slug no doc has yet; the same bytes again are the same file', async () => {
    const a = await put('q3-report', jpeg(1), { token: julie.token });
    assert.equal(a.status, 200, a.text);
    assert.match(a.body.url, /^\/d\/q3-report\/assets\/[0-9a-f]{64}\.jpg$/);
    assert.equal(a.body.existed, false);
    p1 = a.body.url;
    const again = await put('q3-report', jpeg(1), { token: julie.token });
    assert.equal(again.body.url, p1);
    assert.equal(again.body.existed, true);
    p2 = (await put('q3-report', jpeg(2), { token: julie.token })).body.url;
    // Bytes of a slug no doc has are nobody's to read, the uploader's included.
    assert.equal((await getAsset(p1, { token: julie.token })).status, 404);
  });

  await t('a version naming an image that was never uploaded is refused, and nothing is claimed', async () => {
    const ghost = `/d/q3-report/assets/${'a'.repeat(64)}.jpg`;
    const r = await upload(julie, 'q3-report', 1, doc(page(1, p1), page(2, ghost)), { meta: { title: 'Q3', access: { visibility: 'private', allowed_users: [] } } });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.error, 'doc_assets_missing');
    assert.equal(r.body.count, 1);
    assert.equal(await env.META.get('meta:q3-report'), null);
  });

  await t('a private doc is published with its pages; a key in a path is not stored', async () => {
    const r = await upload(julie, 'q3-report', 1, doc(page(1, `${p1}?k=stale-key-from-a-frame`), page(2, p2)), { meta: { title: 'Q3', access: { visibility: 'private', allowed_users: [] } } });
    assert.equal(r.status, 200, r.text);
    const stored = env.DOCS.map.get('docs/q3-report/v1/index.html');
    assert.ok(stored.includes(`src="${p1}"`) && !stored.includes('?k='), 'key stripped');
    // Committed in the ledger, nothing left pending.
    const rows = await ledgerRows('q3-report', 'SELECT file, committed FROM doc_asset_files ORDER BY file');
    assert.deepEqual(rows.map((r) => [r.file, r.committed]).sort(), [[fileOf(p1), 1], [fileOf(p2), 1]].sort());
    assert.equal((await ledgerRows('q3-report', 'SELECT * FROM doc_asset_pending')).length, 0);
  });

  console.log('PDF page images: access');
  let julieKey;
  await t('the owner reads them by token and through the frame key; logged out, nothing', async () => {
    const owner = await getAsset(p1, { token: julie.token });
    assert.equal(owner.status, 200, owner.text);
    assert.equal(owner.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(owner.bytes, jpeg(1));
    assert.match(owner.headers.get('cache-control'), /^private/);
    assert.equal(owner.headers.get('x-content-type-options'), 'nosniff');
    assert.ok([401, 403].includes((await getAsset(p1)).status), 'anonymous refused');
    const f = await frame('q3-report', 1, julie.cookie);
    assert.equal(f.status, 200, f.text.slice(0, 200));
    const paths = keyedPaths(f.text);
    assert.equal(paths.length, 2, 'both page images keyed');
    julieKey = paths[0];
    assert.ok(julieKey.startsWith(`${p1}?k=`));
    // The frame's image request carries no cookie: the key is enough.
    const viaKey = await getAsset(julieKey);
    assert.equal(viaKey.status, 200, viaKey.text);
    assert.deepEqual(viaKey.bytes, jpeg(1));
    // The same reader in the same window gets the same key (browser cache).
    assert.deepEqual(keyedPaths((await frame('q3-report', 1, julie.cookie)).text), paths);
  });

  await t('another account: no frame, no image (its own cookie, a forged key, or a key for its own doc)', async () => {
    assert.equal((await frame('q3-report', 1, eve.cookie)).status, 403);
    assert.equal((await getAsset(p1, { cookie: eve.cookie })).status, 403);
    assert.equal((await getAsset(p1, { token: eve.token })).status, 403);
    const k = julieKey.split('?k=')[1];
    const forged = k.slice(0, -4) + (k.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    assert.ok([401, 403].includes((await getAsset(`${p1}?k=${forged}`)).status));
    // Eve's own doc, with its own image: her key for it opens nothing of Julie's.
    const mine = (await put('eve-notes', jpeg(9), { token: eve.token })).body.url;
    assert.equal((await upload(eve, 'eve-notes', 1, doc(page(1, mine)), { meta: { title: 'E', access: { visibility: 'private', allowed_users: [] } } })).status, 200);
    const eveKey = keyedPaths((await frame('eve-notes', 1, eve.cookie)).text)[0].split('?k=')[1];
    assert.equal((await getAsset(`/d/eve-notes/assets/${mine.split('/').pop()}?k=${eveKey}`)).status, 200);
    assert.ok([401, 403].includes((await getAsset(`${p1}?k=${eveKey}`)).status), 'a key names its doc');
  });

  await t('an invited guest reads through the frame key until the invite is removed', async () => {
    const r = await upload(julie, 'q3-report', 2, doc(page(1, p1), page(2, p2)), { access_patch: { allowed_users_add: ['bob'] } });
    assert.equal(r.status, 200, r.text);
    const f = await frame('q3-report', 2, bob.cookie);
    assert.equal(f.status, 200, f.text.slice(0, 200));
    const bobKey = keyedPaths(f.text)[0];
    assert.equal((await getAsset(bobKey)).status, 200);
    const meta = JSON.parse(await env.META.get('meta:q3-report'));
    meta.access.allowed_users = [];
    await env.META.put('meta:q3-report', JSON.stringify(meta));
    assert.ok([401, 403].includes((await getAsset(bobKey)).status), 'removed guest refused at once');
  });

  await t('logging out ends the key; shared by link, anyone reads the images without one', async () => {
    const sid = /tdoc_sid=([a-f0-9]+)/.exec(julie.cookie)[1];
    const saved = await env.META.get(`session:${sid}`);
    await env.META.delete(`session:${sid}`);
    assert.ok([401, 403].includes((await getAsset(julieKey)).status), 'session gone, key dead');
    await env.META.put(`session:${sid}`, saved);
    assert.equal((await getAsset(julieKey)).status, 200);
    const meta = JSON.parse(await env.META.get('meta:q3-report'));
    meta.access.visibility = 'unlisted';
    meta.access.signin_required = false;
    await env.META.put('meta:q3-report', JSON.stringify(meta));
    assert.equal((await getAsset(p1)).status, 200, 'link-shared doc: image readable logged out');
    meta.access.visibility = 'private';
    await env.META.put('meta:q3-report', JSON.stringify(meta));
    assert.ok([401, 403].includes((await getAsset(p1)).status), 'private again');
  });

  console.log('PDF page images: versions, copies, Trash');
  await t('v1 keeps its images after a v2 that shows none', async () => {
    assert.equal((await upload(julie, 'q3-report', 3, doc('<p>text only</p>'))).status, 200);
    const f = await frame('q3-report', 1, julie.cookie);
    const paths = keyedPaths(f.text);
    assert.equal(paths.length, 2);
    assert.equal((await getAsset(paths[1])).status, 200);
  });

  console.log('PDF page images: downloads (/export) carry them');
  const dataUri = (n) => `data:image/jpeg;base64,${jpeg(n).toString('base64')}`;
  await t('the download carries the pages as data: URIs, no key and no tdoc URL in it', async () => {
    const exp = await call('/d/q3-report/v/1/export', { cookie: julie.cookie });
    assert.equal(exp.status, 200, exp.text);
    assert.equal(exp.headers.get('x-tdoc-export-images'), 'inline');
    assert.match(exp.headers.get('content-disposition') || '', /attachment/);
    assert.ok(exp.text.includes(`src="${dataUri(1)}"`), 'page 1 inline');
    assert.ok(exp.text.includes(`src="${dataUri(2)}"`), 'page 2 inline');
    assert.ok(!exp.text.includes('?k=') && !exp.text.includes('/d/q3-report/assets/'), 'no keyed or tdoc path left');
    assert.ok(!exp.text.includes('data-tdoc-export-notice'), 'no notice when the pages are in the file');
    // The comment banner and JSON block come first, untouched.
    assert.ok(exp.text.startsWith('<!--\n  ===== tdoc fork export ====='));
  });

  await t('a reader who may not read the doc gets no download and no image bytes', async () => {
    for (const o of [{}, { cookie: eve.cookie }, { token: eve.token }]) {
      const exp = await call('/d/q3-report/v/1/export', o);
      assert.ok([401, 403, 404].includes(exp.status), `status ${exp.status}`);
      assert.ok(!exp.text.includes('base64,') && !exp.text.includes(jpeg(1).toString('base64')), 'image bytes leaked');
    }
  });

  await t('an image that cannot be read mid-download is named by keyed URL instead', async () => {
    const key = `doc-assets/q3-report/${fileOf(p2)}`;
    const saved = env.DOCS.map.get(key);
    env.DOCS.map.delete(key);
    try {
      const exp = await call('/d/q3-report/v/1/export', { cookie: julie.cookie });
      assert.equal(exp.status, 200);
      assert.ok(exp.text.includes(`src="${dataUri(1)}"`), 'page 1 still inline');
      assert.match(exp.text, new RegExp(`src="https://tdoc\\.dev${p2}\\?k=[A-Za-z0-9_-]+"`));
    } finally { env.DOCS.map.set(key, saved); }
  });

  await t('past the cap the download links the pages by keyed URL and says so at its top', async () => {
    // 301 references (the cap is 300 images a download): one page, many times.
    const many = Array.from({ length: 301 }, (_, i) => page(i + 1, p1));
    assert.equal((await upload(julie, 'q3-report', 4, doc(...many))).status, 200);
    const exp = await call('/d/q3-report/v/4/export', { cookie: julie.cookie });
    assert.equal(exp.status, 200);
    assert.equal(exp.headers.get('x-tdoc-export-images'), 'linked');
    assert.ok(!exp.text.includes('base64,'), 'nothing inlined');
    assert.match(exp.text, /src="https:\/\/tdoc\.dev\/d\/q3-report\/assets\/[0-9a-f]{64}\.jpg\?k=/);
    const note = exp.text.match(/<div role="note" data-tdoc-export-notice[^>]*>([^<]*)<\/div>/);
    assert.ok(note && /links to its page images/.test(note[1]) && /301 images/.test(note[1]), 'visible notice');
    assert.ok(exp.text.indexOf('data-tdoc-export-notice') > exp.text.search(/<body\b/i), 'notice inside the body');
    assert.match(exp.text.slice(0, 4000), /## Page images/, 'notice in the agent banner too');
  });

  await t('past the byte cap (40 MB of images) the download links them too, and says how much', async () => {
    const big = Buffer.alloc(3.9 * 1024 * 1024, 7);
    big.set([0xff, 0xd8, 0xff, 0xe0], 0);
    const r = await put('q3-report', big, { token: julie.token });
    assert.equal(r.status, 200, r.text);
    // One 3.9 MB page shown 11 times is 43 MB a download would carry.
    assert.equal((await upload(julie, 'q3-report', 5, doc(...Array.from({ length: 11 }, (_, i) => page(i + 1, r.body.url))))).status, 200);
    const exp = await call('/d/q3-report/v/5/export', { cookie: julie.cookie });
    assert.equal(exp.status, 200);
    assert.equal(exp.headers.get('x-tdoc-export-images'), 'linked');
    assert.ok(!exp.text.includes('base64,'), 'nothing inlined');
    assert.match(exp.text, /data-tdoc-export-notice[^>]*>[^<]*43 MB, more than the 40 MB/);
  });

  await t("another doc's image path stays a plain link: not under its own slug, not under this one; nothing of it leaks", async () => {
    // Bob's private doc with its own committed page.
    const b = await put('bob-deck', jpeg('bob-page'), { token: bob.token });
    assert.equal(b.status, 200, b.text);
    assert.equal((await upload(bob, 'bob-deck', 1, doc(page(1, b.body.url)), { meta: { title: 'Bob', access: { visibility: 'private', allowed_users: [] } } })).status, 200);
    const hb = fileOf(b.body.url);
    // Julie's version names it under Bob's slug (allowed: not hers to store)...
    assert.equal((await upload(julie, 'q3-report', 6, doc(page(1, b.body.url), page(2, p1)))).status, 200);
    // ...and, written straight into the store, under her own slug too, and
    // inside another host's URL.
    const key = 'docs/q3-report/v6/index.html';
    env.DOCS.map.set(key, env.DOCS.map.get(key).replace('</main>', `<img src="/d/q3-report/assets/${hb}"><img src="https://mirror.example${p1}"><img src="//tdoc.dev${p1}"></main>`));
    const exp = await call('/d/q3-report/v/6/export', { cookie: julie.cookie });
    assert.equal(exp.status, 200);
    assert.ok(!exp.text.includes(jpeg('bob-page').toString('base64')), "Bob's image bytes leaked");
    assert.ok(exp.text.includes(`src="${b.body.url}"`), "Bob's path left as it was, no key");
    assert.ok(exp.text.includes(`src="${dataUri(1)}"`), 'her own page inline');
    // Not committed for her doc: never read, named by her doc's URL (which 404s).
    assert.match(exp.text, new RegExp(`src="https://tdoc\\.dev/d/q3-report/assets/${hb}(\\?k=[A-Za-z0-9_-]+)?"`));
    assert.ok(exp.text.includes(`src="https://mirror.example${p1}"`) && exp.text.includes(`src="//tdoc.dev${p1}"`), 'foreign and protocol-relative URLs untouched');
  });

  await t('a page shown twice, back to back and at the very end of the file, is read once and the download completes', async () => {
    const key = 'docs/q3-report/v6/index.html';
    const before = env.DOCS.map.get(key);
    // No </body>, no </html>: the file ends on the path itself.
    env.DOCS.map.set(key, `<!doctype html><html><body><p>x</p><img src="${p1}"><img src="${p1}"><img src=${p2}`);
    const realGet = env.DOCS.get.bind(env.DOCS);
    let reads = 0;
    env.DOCS.get = async (k, o) => { if (k === `doc-assets/q3-report/${fileOf(p1)}`) reads++; return realGet(k, o); };
    try {
      const exp = await Promise.race([
        call('/d/q3-report/v/6/export', { cookie: julie.cookie }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('download stalled')), 5000)),
      ]);
      assert.equal(exp.status, 200);
      assert.equal(exp.text.split(dataUri(1)).length - 1, 2, 'page 1 twice');
      assert.ok(exp.text.endsWith(`<img src=${dataUri(2)}`), 'ends on page 2 inline');
      assert.equal(reads, 1, 'page 1 read once');
    } finally { env.DOCS.get = realGet; env.DOCS.map.set(key, before); }
  });

  await t("the note goes after the real <body>, not one in a comment or a script", async () => {
    const key = 'docs/q3-report/v4/index.html';
    const before = env.DOCS.map.get(key);
    env.DOCS.map.set(key, before.replace('<head>', '<head><!-- <body class="fake"> --><script>var s = "<body>";</script>'));
    try {
      const exp = await call('/d/q3-report/v/4/export', { cookie: julie.cookie });
      assert.ok(exp.text.includes('<body><div role="note" data-tdoc-export-notice'), 'note right after the real body tag');
      assert.ok(exp.text.includes('<!-- <body class="fake"> --><script>var s = "<body>";</script>'), 'comment and script untouched');
      assert.equal(exp.text.split('data-tdoc-export-notice').length - 1, 1, 'one note');
    } finally { env.DOCS.map.set(key, before); }
  });

  await t("the frame keys only the doc's own image paths: never one inside another host's URL", async () => {
    assert.equal((await upload(julie, 'q3-report', 7, doc(page(1, p1)))).status, 200);
    const key = 'docs/q3-report/v7/index.html';
    env.DOCS.map.set(key, env.DOCS.map.get(key).replace('</main>', `<img src="https://mirror.example${p1}"><img src="//tdoc.dev${p2}"><img src="https://tdoc.dev${p2}"><a href="https://evil.example/x${p1}">x</a></main>`));
    const f = await frame('q3-report', 7, julie.cookie);
    assert.equal(f.status, 200, f.text);
    assert.match(f.text, new RegExp(`src="${p1}\\?k=[A-Za-z0-9_-]+"`), 'own relative path keyed');
    assert.match(f.text, new RegExp(`src="${p2}\\?k=[A-Za-z0-9_-]+"`), 'own-origin absolute path keyed');
    assert.ok(f.text.includes(`src="https://mirror.example${p1}"`), 'foreign URL untouched');
    assert.ok(f.text.includes(`src="//tdoc.dev${p2}"`), 'protocol-relative URL untouched');
    assert.ok(f.text.includes(`href="https://evil.example/x${p1}"`), 'path inside a foreign path untouched');
    assert.ok(!/(mirror|evil)\.example[^"]*\?k=/.test(f.text) && !/"\/\/tdoc\.dev[^"]*\?k=/.test(f.text), 'no key on another host');
    // And the key it gives works.
    const keyed = f.text.match(new RegExp(`${p1}\\?k=[A-Za-z0-9_-]+`))[0];
    assert.equal((await getAsset(keyed)).status, 200);
  });

  await t('a duplicate gets its own copies of the images its version shows', async () => {
    const r = await call('/api/doc/duplicate', { method: 'POST', cookie: julie.cookie, headers: O, body: { slug: 'q3-report', version: 1 } });
    assert.equal(r.status, 200, r.text);
    const copy = r.body.slug;
    const html = env.DOCS.map.get(`docs/${copy}/v1/index.html`);
    assert.ok(html.includes(`/d/${copy}/assets/`) && !html.includes('/d/q3-report/assets/'), 'paths name the copy');
    assert.ok(env.DOCS.map.has(`doc-assets/${copy}/${p1.split('/').pop()}`));
    assert.equal((await getAsset(`/d/${copy}/assets/${p1.split('/').pop()}`, { cookie: julie.cookie, token: julie.token })).status, 200);
  });

  await t('in Trash the images are gone with the doc; purging deletes them', async () => {
    const del = await call('/api/doc?slug=q3-report', { method: 'DELETE', cookie: julie.cookie, headers: O });
    assert.equal(del.status, 200, del.text);
    assert.equal((await getAsset(julieKey)).status, 404);
    assert.equal((await getAsset(p1, { token: julie.token })).status, 404);
    await worker.scheduled({ scheduledTime: Date.now() + 31 * 24 * 3600 * 1000 }, env);
    assert.equal([...env.DOCS.map.keys()].filter((k) => k.startsWith('doc-assets/q3-report/')).length, 0);
  });

  console.log('PDF page images: browser upload, limits, cleanup');
  await t('the browser editor uploads with its session from tdoc.dev only, and saves a version naming it', async () => {
    const created = await call('/api/doc/create', { method: 'POST', cookie: bob.cookie, headers: O, body: {} });
    assert.equal(created.status, 200, created.text);
    const slug = created.body.slug;
    assert.equal((await put(slug, jpeg(5), { cookie: bob.cookie })).status, 403, 'no Origin: refused');
    assert.equal((await put(slug, jpeg(5), { cookie: bob.cookie, origin: 'https://evil.example' })).status, 403);
    assert.ok([401, 403].includes((await put(slug, jpeg(5), { cookie: eve.cookie, origin: 'https://tdoc.dev' })).status), 'not her doc');
    const up = await put(slug, jpeg(5), { cookie: bob.cookie, origin: 'https://tdoc.dev' });
    assert.equal(up.status, 200, up.text);
    const saved = await call(`/api/doc/versions?slug=${slug}`, { method: 'POST', cookie: bob.cookie, headers: O, body: { slug, baseVersion: 1, html: doc(page(1, `${up.body.url}?k=from-the-frame`)) } });
    assert.equal(saved.status, 200, saved.text);
    const html = env.DOCS.map.get(`docs/${slug}/v${saved.body.version}/index.html`);
    assert.ok(html.includes(`src="${up.body.url}"`), 'saved without the key');
    assert.deepEqual((await ledgerRows(slug, 'SELECT committed FROM doc_asset_files')).map((r) => r.committed), [1]);
  });

  await t('refused: not an image, SVG, over 4 MB, a full doc; abandoned uploads purged after a day, committed kept', async () => {
    assert.equal((await put('limits-doc', Buffer.from('hello'), { token: julie.token })).status, 400);
    assert.equal((await put('limits-doc', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { token: julie.token, type: 'image/svg+xml' })).status, 415);
    const big = Buffer.concat([jpeg(7), Buffer.alloc(4 * 1024 * 1024)]);
    const tooBig = await put('limits-doc', big, { token: julie.token });
    assert.equal(tooBig.status, 413);
    assert.equal(tooBig.body.error, 'doc_asset_too_large');
    await ledgerRows('full-doc', 'SELECT 1');
    const sql = env.COMMENTS.stateFor(ledgerName('full-doc')).storage.sql;
    for (let i = 0; i < 1000; i++) sql.exec('INSERT INTO doc_asset_files (file, bytes, committed) VALUES (?, 10, 1)', `${crypto.createHash('sha256').update(`f${i}`).digest('hex')}.jpg`);
    const full = await put('full-doc', jpeg(8), { token: julie.token });
    assert.equal(full.status, 413);
    assert.equal(full.body.error, 'doc_assets_full');
    assert.match(full.body.message, /up to 1000 images/);
    assert.equal(env.DOCS.map.has(`doc-assets/full-doc/${crypto.createHash('sha256').update(jpeg(8)).digest('hex')}.jpg`), false, 'nothing written');

    const kept = (await put('cleanup-doc', jpeg(10), { token: julie.token })).body;
    const dropped = (await put('cleanup-doc', jpeg(11), { token: julie.token })).body;
    assert.equal((await upload(julie, 'cleanup-doc', 1, doc(page(1, kept.url)))).status, 200);
    await worker.scheduled({ scheduledTime: Date.now() + 2 * 3600 * 1000 }, env);
    assert.ok(env.DOCS.map.has(`doc-assets/cleanup-doc/${dropped.file}`), 'younger than a day: kept');
    await worker.scheduled({ scheduledTime: Date.now() + 25 * 3600 * 1000 }, env);
    assert.ok(env.DOCS.map.has(`doc-assets/cleanup-doc/${kept.file}`), 'committed: kept');
    assert.equal(env.DOCS.map.has(`doc-assets/cleanup-doc/${dropped.file}`), false, 'abandoned: purged');
    assert.deepEqual((await ledgerRows('cleanup-doc', 'SELECT file FROM doc_asset_files')).map((r) => r.file), [kept.file]);
    assert.equal([...env.DOCS.map.keys()].filter((k) => k.startsWith('doc-asset-pending/') && k.endsWith('/cleanup-doc')).length, 0, 'its marker is gone');
  });

  await t('without a server key the store says it is unavailable', async () => {
    const bare = makeEnv(mod.CommentsStore, { PUBLIC_HOST: 'tdoc.dev' });
    const who = await issue(worker, bare, 'zed');
    const r = await worker.fetch(new Request('https://tdoc.dev/api/doc/asset?slug=zed-doc', { method: 'PUT', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${who.token}` }, body: jpeg(1) }), bare, {});
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, 'doc_assets_unavailable');
  });

  console.log('PDF page images: who owns an upload, the counter, the cleanup');
  await t('an upload to a slug no doc has is the uploader\'s own: it never fills the doc for its owner, and is never served there', async () => {
    // Eve fills julie-launch (no doc yet) to the brim, and keeps it fresh.
    await ledgerRows('julie-launch', 'SELECT 1');
    const sql = env.COMMENTS.stateFor(ledgerName('julie-launch')).storage.sql;
    for (let i = 0; i < 999; i++) {
      const f = `${crypto.createHash('sha256').update(`eve${i}`).digest('hex')}.jpg`;
      sql.exec('INSERT INTO doc_asset_files (file, bytes) VALUES (?, 10)', f);
      sql.exec('INSERT INTO doc_asset_pending (file, by, at) VALUES (?, ?, ?)', f, eve.account_id, Date.now());
    }
    const evil = await put('julie-launch', jpeg('eve-banner'), { token: eve.token });
    assert.equal(evil.status, 200, evil.text);
    const evilFull = await put('julie-launch', jpeg('eve-more'), { token: eve.token });
    assert.equal(evilFull.status, 413, 'Eve has filled her own share');
    // Julie's pages go in all the same, and her doc is published with them.
    const mine = await put('julie-launch', jpeg('julie-cover'), { token: julie.token });
    assert.equal(mine.status, 200, mine.text);
    const pub = await upload(julie, 'julie-launch', 1, doc(page(1, mine.body.url)), { meta: { title: 'Launch', access: { visibility: 'unlisted', signin_required: false } } });
    assert.equal(pub.status, 200, pub.text);
    assert.equal((await getAsset(mine.body.url)).status, 200);
    // Eve's image is not the doc's: not served, even on a doc open to all.
    assert.equal((await getAsset(evil.body.url)).status, 404);
    assert.equal((await getAsset(evil.body.url, { token: julie.token })).status, 404);
    // And now the slug is Julie's doc, Eve cannot upload to it at all.
    assert.ok([403, 409].includes((await put('julie-launch', jpeg('eve-again'), { token: eve.token })).status));
    // Eve's leftovers lapse with the day; Julie's page stays.
    await worker.scheduled({ scheduledTime: Date.now() + 25 * 3600 * 1000 }, env);
    assert.equal(env.DOCS.map.has(`doc-assets/julie-launch/${evil.body.file}`), false);
    assert.equal(env.DOCS.map.has(`doc-assets/julie-launch/${mine.body.file}`), true);
    assert.equal((await ledgerRows('julie-launch', 'SELECT * FROM doc_asset_pending')).length, 0);
  });

  await t('the hourly limit is the Durable Object counter: concurrent uploads past it are refused exactly', async () => {
    const rita = await issue(worker, env, 'rita');
    await seedRate(rita.account_id, 1495);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => put('rita-doc', jpeg(`rita${i}`), { token: rita.token })));
    const codes = results.map((r) => r.status).sort();
    assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429, 429, 429, 429], codes.join(','));
  });

  await t('the cleanup reaches an expired upload under a pile of fresh ones (markers sort by hour; R2 pages of 1000)', async () => {
    const old = await put('zz-old-doc', jpeg('old'), { token: julie.token });
    assert.equal(old.status, 200);
    // 2500 fresh markers, under slugs that sort first, an hour later.
    const later = new Date(Date.now() + 3600 * 1000).toISOString().slice(0, 13).replace(/[-T]/g, '');
    for (let i = 0; i < 2500; i++) env.DOCS.map.set(`doc-asset-pending/${later}/a-${String(i).padStart(4, '0')}`, '');
    await worker.scheduled({ scheduledTime: Date.now() + 25 * 3600 * 1000 }, env);
    assert.equal(env.DOCS.map.has(`doc-assets/zz-old-doc/${old.body.file}`), false, 'expired upload purged');
    assert.equal([...env.DOCS.map.keys()].filter((k) => k.startsWith(`doc-asset-pending/${later}/`)).length, 2500, 'fresh markers untouched');
    for (const k of [...env.DOCS.map.keys()]) if (k.startsWith(`doc-asset-pending/${later}/a-`)) env.DOCS.map.delete(k);
  });

  await t('no committed image is lost: a re-upload does not make it pending again, an expired one is refused (409), not saved broken', async () => {
    const a = await put('race-doc', jpeg('race-a'), { token: julie.token });
    assert.equal((await upload(julie, 'race-doc', 1, doc(page(1, a.body.url)))).status, 200);
    const again = await put('race-doc', jpeg('race-a'), { token: julie.token });
    assert.equal(again.status, 200);
    assert.equal(again.body.existed, true);
    assert.equal((await ledgerRows('race-doc', 'SELECT * FROM doc_asset_pending')).length, 0, 'still committed, no pending row');
    const b = await put('race-doc', jpeg('race-b'), { token: julie.token });
    await worker.scheduled({ scheduledTime: Date.now() + 25 * 3600 * 1000 }, env);
    assert.ok(env.DOCS.map.has(`doc-assets/race-doc/${a.body.file}`), 'committed kept');
    assert.equal(env.DOCS.map.has(`doc-assets/race-doc/${b.body.file}`), false, 'expired purged');
    const late = await upload(julie, 'race-doc', 2, doc(page(1, a.body.url), page(2, b.body.url)));
    assert.equal(late.status, 409, late.text);
    assert.equal(late.body.error, 'doc_assets_missing');
    // A file the cleanup is deleting right now is neither committed nor
    // re-reserved until it is gone.
    const c = await put('race-doc', jpeg('race-c'), { token: julie.token });
    const sql = env.COMMENTS.stateFor(ledgerName('race-doc')).storage.sql;
    sql.exec('DELETE FROM doc_asset_pending WHERE file = ?', c.body.file);
    const exp = await ledgerOp('race-doc', { kind: 'expire', before: 0 });
    assert.deepEqual(exp.doomed, [c.body.file]);
    const busy = await put('race-doc', jpeg('race-c'), { token: julie.token });
    assert.equal(busy.status, 409);
    assert.equal(busy.body.error, 'doc_asset_busy');
    const commitDying = await upload(julie, 'race-doc', 2, doc(page(1, c.body.url)));
    assert.equal(commitDying.status, 409, commitDying.text);
    // A cleanup that died part way: after its window, the file starts over.
    sql.exec('UPDATE doc_asset_files SET dying = ? WHERE file = ?', Date.now() - 31 * 60 * 1000, c.body.file);
    assert.equal((await put('race-doc', jpeg('race-c'), { token: julie.token })).status, 200);
    assert.equal((await upload(julie, 'race-doc', 2, doc(page(1, c.body.url)))).status, 200);
  });

  await t('a key copied into another doc is stripped on save: B\'s readers never get A\'s images', async () => {
    const secret = await put('private-a', jpeg('secret-a'), { token: julie.token });
    assert.equal((await upload(julie, 'private-a', 1, doc(page(1, secret.body.url)), { meta: { title: 'A', access: { visibility: 'private', allowed_users: [] } } })).status, 200);
    const key = keyedPaths((await frame('private-a', 1, julie.cookie)).text)[0];
    assert.equal((await getAsset(key)).status, 200);
    const [kpath, kval] = key.split('?k=');
    const html = doc(page(1, key), page(2, `https://tdoc.dev${key}`), `<p><a href="${key}&x=1">x</a> <a href="${kpath}?x=1&amp;k=${kval}">y</a> <a href="${kpath}?x=2&%6B=${kval}">z</a></p>`);
    const pub = await upload(julie, 'public-b', 1, html, { meta: { title: 'B', access: { visibility: 'unlisted', signin_required: false } } });
    assert.equal(pub.status, 200, pub.text);
    const stored = env.DOCS.map.get('docs/public-b/v1/index.html');
    assert.ok(!stored.includes(kval), 'no key stored, wherever it was in the query');
    assert.ok(stored.includes(`${kpath}?x=1"`) && stored.includes(`${kpath}?x=2"`), 'the rest of the query kept');
    assert.ok(stored.includes(`src="${secret.body.url}"`) && stored.includes(`src="https://tdoc.dev${secret.body.url}"`));
    // The browser save strips them too.
    const created = (await call('/api/doc/create', { method: 'POST', cookie: julie.cookie, headers: O, body: {} })).body.slug;
    const saved = await call(`/api/doc/versions?slug=${created}`, { method: 'POST', cookie: julie.cookie, headers: O, body: { slug: created, baseVersion: 1, html: doc(`<p><img src="${key}" alt="x"></p>`) } });
    assert.equal(saved.status, 200, saved.text);
    assert.ok(!/\?k=/.test(env.DOCS.map.get(`docs/${created}/v${saved.body.version}/index.html`)));
  });

  await t('a key names a session handle the ledger knows, never the session: drop the handle and the key is dead', async () => {
    const key = keyedPaths((await frame('private-a', 1, julie.cookie)).text)[0];
    const sid = /tdoc_sid=([a-f0-9]+)/.exec(julie.cookie)[1];
    const handles = await ledgerRows('private-a', 'SELECT h, sid FROM doc_asset_handles');
    assert.ok(handles.length >= 1 && handles.every((h) => h.sid === sid && !h.h.includes(sid)));
    assert.ok(!key.includes(sid));
    assert.equal((await getAsset(key)).status, 200);
    env.COMMENTS.stateFor(ledgerName('private-a')).storage.sql.exec('DELETE FROM doc_asset_handles');
    assert.ok([401, 403].includes((await getAsset(key)).status), 'unknown handle: no session');
  });

  await t('the cleanup runs on a budget, not a fixed count: well past 200 slugs a run, and the rest next hour', async () => {
    const old = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString().slice(0, 13).replace(/[-T]/g, '');
    for (let i = 0; i < 1500; i++) env.DOCS.map.set(`doc-asset-pending/${old}/burst-${String(i).padStart(4, '0')}`, '');
    const left = () => [...env.DOCS.map.keys()].filter((k) => k.startsWith(`doc-asset-pending/${old}/burst-`)).length;
    await worker.scheduled({ scheduledTime: Date.now() }, env);
    const after1 = left();
    assert.ok(after1 <= 1500 - 500, `one run cleared ${1500 - after1}`);
    assert.ok(after1 > 0, 'stopped at its subrequest budget');
    for (let i = 0; i < 4 && left(); i++) await worker.scheduled({ scheduledTime: Date.now() }, env);
    assert.equal(left(), 0);
  });

  await t('one account holds pending uploads on at most 10 slugs no doc has; publishing one frees its place', async () => {
    const una = await issue(worker, env, 'una');
    for (let i = 0; i < 10; i++) assert.equal((await put(`una-${i}`, jpeg(`una${i}`), { token: una.token })).status, 200, `slug ${i}`);
    assert.equal((await put('una-0', jpeg('una0b'), { token: una.token })).status, 200, 'a slug it holds already');
    const over = await put('una-10', jpeg('una10'), { token: una.token });
    assert.equal(over.status, 429, over.text);
    assert.equal(over.body.error, 'doc_assets_unclaimed_full');
    assert.equal((await upload(una, 'una-3', 1, doc(page(1, `/d/una-3/assets/${crypto.createHash('sha256').update(jpeg('una3')).digest('hex')}.jpg`)))).status, 200);
    assert.equal((await put('una-10', jpeg('una10'), { token: una.token })).status, 200, 'freed by the publish');
    assert.equal((await put('una-3', jpeg('una3b'), { token: una.token })).status, 200, 'its own doc now: no place needed');
  });

  await t('a commit re-checks the doc\'s limits (uploads by two writers that fit each one\'s share, not the doc)', async () => {
    const files = ['cap-a', 'cap-b'].map((x) => `${crypto.createHash('sha256').update(x).digest('hex')}.jpg`);
    await ledgerRows('cap-doc', 'SELECT 1');
    const sql = env.COMMENTS.stateFor(ledgerName('cap-doc')).storage.sql;
    sql.exec('INSERT INTO doc_asset_files (file, bytes, committed) VALUES (?, ?, 1)', `${'c'.repeat(64)}.jpg`, 250 * 1024 * 1024 - 100);
    files.forEach((f, i) => {
      sql.exec('INSERT INTO doc_asset_files (file, bytes) VALUES (?, 60)', f);
      sql.exec('INSERT INTO doc_asset_pending (file, by, at) VALUES (?, ?, ?)', f, i ? 'writer-b' : 'writer-a', Date.now());
      env.DOCS.map.set(`doc-assets/cap-doc/${f}`, 'x');
    });
    const r = await upload(julie, 'cap-doc', 1, doc(page(1, `/d/cap-doc/assets/${files[0]}`), page(2, `/d/cap-doc/assets/${files[1]}`)));
    assert.equal(r.status, 413, r.text);
    assert.equal(r.body.error, 'doc_assets_full');
    assert.deepEqual((await ledgerRows('cap-doc', 'SELECT file FROM doc_asset_files WHERE committed = 0 ORDER BY file')).map((x) => x.file), [...files].sort(), 'nothing committed');
  });

  await t('lapsed reader handles leave the ledger: dropped on the next write, and by the cleanup a day on', async () => {
    const f = await frame('private-a', 1, julie.cookie);
    assert.ok(keyedPaths(f.text).length);
    const handleMarkers = (slug) => [...env.DOCS.map.keys()].filter((k) => k.startsWith('doc-asset-handles/') && k.endsWith(`/${slug}`));
    assert.equal(handleMarkers('private-a').length, 1, 'one marker in the handle queue');
    const sql = env.COMMENTS.stateFor(ledgerName('private-a')).storage.sql;
    sql.exec("INSERT INTO doc_asset_handles (h, sid, until) VALUES ('old-handle', 'deadbeef', ?)", Date.now() - 1000);
    await ledgerOp('private-a', { kind: 'handle', h: 'new-handle', sid: 'cafe', until: Date.now() + 3600e3 });
    assert.deepEqual((await ledgerRows('private-a', "SELECT h FROM doc_asset_handles WHERE h = 'old-handle'")), [], 'dropped on write');
    await worker.scheduled({ scheduledTime: Date.now() + 25 * 3600 * 1000 }, env);
    assert.equal((await ledgerRows('private-a', 'SELECT h FROM doc_asset_handles')).length, 0, 'all lapsed by then');
  });

  await t('reader handles have their own queue: one marker a slug a day, swept after the pending uploads', async () => {
    const up = await put('many-readers', jpeg('mr'), { token: julie.token });
    assert.equal((await upload(julie, 'many-readers', 1, doc(page(1, up.body.url)), { meta: { title: 'M', access: { visibility: 'unlisted', signin_required: false } } })).status, 200);
    for (const who of [julie, bob, eve]) assert.equal((await frame('many-readers', 1, who.cookie)).status, 200);
    const mine = [...env.DOCS.map.keys()].filter((k) => k.endsWith('/many-readers'));
    assert.equal(mine.filter((k) => k.startsWith('doc-asset-handles/')).length, 1, 'three readers, one handle marker');
    assert.equal(mine.filter((k) => k.startsWith('doc-asset-pending/')).length, 1, 'only the upload\'s marker in the pending queue');
    // 3000 due handle markers never hold up an expired upload.
    const old = await put('zz-after-handles', jpeg('zah'), { token: julie.token });
    const due = new Date(Date.now() - 3600e3).toISOString().slice(0, 13).replace(/[-T]/g, '');
    for (let i = 0; i < 3000; i++) env.DOCS.map.set(`doc-asset-handles/${due}/h-${String(i).padStart(4, '0')}`, '');
    await worker.scheduled({ scheduledTime: Date.now() + 25 * 3600 * 1000 }, env);
    assert.equal(env.DOCS.map.has(`doc-assets/zz-after-handles/${old.body.file}`), false, 'the upload was cleaned first');
    const leftH = () => [...env.DOCS.map.keys()].filter((k) => k.startsWith(`doc-asset-handles/${due}/h-`)).length;
    assert.ok(leftH() < 3000, 'the handle queue got the rest of the budget');
    for (let i = 0; i < 10 && leftH(); i++) await worker.scheduled({ scheduledTime: Date.now() + 25 * 3600 * 1000 }, env);
    assert.equal(leftH(), 0);
    assert.equal((await ledgerRows('many-readers', 'SELECT * FROM doc_asset_handles')).length, 0, 'lapsed handles swept');
  });

  await t('the cleanup takes the subrequests the cron run has left after the Trash purge', async () => {
    const env3 = makeEnv(mod.CommentsStore, { PUBLIC_HOST: 'tdoc.dev', TDOC_EMAIL_ALIAS_SECRET: 'test-secret-for-doc-assets', TDOC_DOC_ASSET_VERDICT_MS: '0' });
    const f3 = fetchImplFor(env3);
    const tara = await issue(worker, env3, 'tara');
    for (let i = 0; i < 40; i++) {
      const slug = `trash-${i}`;
      const r = await f3('https://tdoc.dev/api/upload', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tara.token}` }, body: JSON.stringify({ slug, version: 1, html: `<h1>${slug}</h1><p>words</p>`, meta: { title: slug } }) });
      assert.equal(r.status, 200);
      const d = await worker.fetch(req(`/api/doc?slug=${slug}`, { method: 'DELETE', cookie: tara.cookie, headers: O }), env3, {});
      assert.equal(d.status, 200);
    }
    // More lapsed markers than one run's budget can clear: the cleanup logs it.
    const old = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString().slice(0, 13).replace(/[-T]/g, '');
    for (let i = 0; i < 1500; i++) env3.DOCS.map.set(`doc-asset-pending/${old}/burst-${String(i).padStart(4, '0')}`, '');
    const logs = [];
    const log = console.log;
    console.log = (...a) => { logs.push(a.join(' ')); };
    try { await worker.scheduled({ scheduledTime: Date.now() + 31 * 24 * 3600 * 1000 }, env3); } finally { console.log = log; }
    // The Trash purge stops at its own share of the run (450 subrequests),
    // between docs; the rest of the 40 wait for the next hour.
    assert.ok(logs.some((l) => /\[trash\] purged \d+ doc.*more next hour/.test(l)), logs.join('\n'));
    const line = logs.find((l) => /\[doc-assets\].*budget/.test(l)) || '';
    const m = /budget (\d+) subrequests after (\d+)/.exec(line);
    assert.ok(m, `budget line: ${logs.join('\n')}`);
    const [budget, used] = [Number(m[1]), Number(m[2])];
    console.log(`    (Trash purge, 40 docs waiting: ${used} subrequests this run; doc-asset budget ${budget})`);
    assert.ok(used > 300 && used <= 450 + 40, `the Trash purge takes its share and no more (${used})`);
    assert.ok(budget >= 100, `the doc assets keep a budget (${budget})`);
    assert.equal(budget, Math.max(0, Math.min(600, 1000 - 100 - used)));
  });

  await t('a cleanup stopped part way is finished by a later one (files stuck dying over 30 minutes)', async () => {
    const s = await put('stuck-doc', jpeg('stuck'), { token: julie.token });
    const sql = env.COMMENTS.stateFor(ledgerName('stuck-doc')).storage.sql;
    sql.exec('DELETE FROM doc_asset_pending');
    sql.exec('UPDATE doc_asset_files SET dying = ?', Date.now() - 31 * 60 * 1000);
    await worker.scheduled({ scheduledTime: Date.now() + 25 * 3600 * 1000 }, env);
    assert.equal(env.DOCS.map.has(`doc-assets/stuck-doc/${s.body.file}`), false, 'bytes deleted');
    assert.equal((await ledgerRows('stuck-doc', 'SELECT * FROM doc_asset_files')).length, 0, 'row reaped');
  });

  await t('a duplicate\'s copies count against the duplicating account, and a copy that stops part way is cleaned up', async () => {
    const src = await put('dup-src', jpeg('dup-1'), { token: bob.token });
    const src2 = await put('dup-src', jpeg('dup-2'), { token: bob.token });
    assert.equal((await upload(bob, 'dup-src', 1, doc(page(1, src.body.url), page(2, src2.body.url)))).status, 200);
    await seedRate(bob.account_id, 1499);
    const limited = await call('/api/doc/duplicate', { method: 'POST', cookie: bob.cookie, headers: O, body: { slug: 'dup-src', version: 1 } });
    assert.equal(limited.status, 429, limited.text);
    // Next hour's counter; the second copy fails.
    const realPut = env.DOCS.put.bind(env.DOCS);
    let copies = 0;
    env.DOCS.put = async (k, v, o) => { if (/^doc-assets\/dup-src-/.test(k) && ++copies === 2) throw new Error('R2 down'); return realPut(k, v, o); };
    const bobRate = `__tdoc-search__:r:doc-asset:${bob.account_id}`;
    env.COMMENTS.stateFor(bobRate).storage.sql.exec('DELETE FROM search_rate');
    const broken = await call('/api/doc/duplicate', { method: 'POST', cookie: bob.cookie, headers: O, body: { slug: 'dup-src', version: 1 } });
    env.DOCS.put = realPut;
    assert.equal(broken.status, 500, broken.text);
    const left = [...env.DOCS.map.keys()].filter((k) => /^doc-assets\/dup-src-/.test(k));
    assert.equal(left.length, 1, 'one copy written');
    const copySlug = left[0].split('/')[1];
    assert.equal((await ledgerRows(copySlug, 'SELECT * FROM doc_asset_pending')).length, 2, 'both pending, as bob');
    await worker.scheduled({ scheduledTime: Date.now() + 25 * 3600 * 1000 }, env);
    assert.equal([...env.DOCS.map.keys()].filter((k) => k.startsWith(`doc-assets/${copySlug}/`)).length, 0, 'cleaned up');
  });

  await t('a key\'s verdict is remembered for TDOC_DOC_ASSET_VERDICT_MS, then asked again', async () => {
    const env2 = makeEnv(mod.CommentsStore, { PUBLIC_HOST: 'tdoc.dev', TDOC_EMAIL_ALIAS_SECRET: 'test-secret-for-doc-assets', TDOC_DOC_ASSET_VERDICT_MS: '300' });
    const f2 = fetchImplFor(env2);
    const kim = await issue(worker, env2, 'kim');
    const up = await (await f2(`https://tdoc.dev/api/doc/asset?slug=kim-doc`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${kim.token}` }, body: jpeg('kim') })).json();
    const pub = await f2('https://tdoc.dev/api/upload', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kim.token}` }, body: JSON.stringify({ slug: 'kim-doc', version: 1, html: doc(page(1, up.url)), meta: { title: 'K', access: { visibility: 'private', allowed_users: [] } } }) });
    assert.equal(pub.status, 200);
    const fr = await (await worker.fetch(req('/d/kim-doc/v/1/frame', { cookie: kim.cookie, dest: 'iframe' }), env2, { waitUntil() {} })).text();
    const key = keyedPaths(fr)[0];
    assert.equal((await f2(`https://tdoc.dev${key}`)).status, 200);
    const sid = /tdoc_sid=([a-f0-9]+)/.exec(kim.cookie)[1];
    await env2.META.delete(`session:${sid}`);
    assert.equal((await f2(`https://tdoc.dev${key}`)).status, 200, 'within the window: remembered');
    await new Promise((r) => setTimeout(r, 350));
    assert.ok([401, 403].includes((await f2(`https://tdoc.dev${key}`)).status), 'after it: asked again, refused');
  });

  console.log('PDF page images: the CLI');
  const M = await import(path.join(ROOT, 'shared/pdf-markup.mjs'));
  const helper = await import(path.join(ROOT, 'bin/lib/doc-assets.mjs'));
  await t('limits: 300 pages stored, a page\'s share of 100 MB, 4 MB a file; a stored page image loads lazily', async () => {
    assert.equal(M.MAX_PAGES_STORED, 300);
    assert.equal(M.storePageBudget(300), Math.floor(100 * 1024 * 1024 / 300));
    assert.equal(M.storePageBudget(3), 4 * 1024 * 1024);
    const lazy = M.pageSection(1, { width: 612, height: 792, lines: [] }, '/d/x/assets/a.jpg', { lazy: true });
    assert.match(lazy, /<img src="\/d\/x\/assets\/a\.jpg" alt="Page 1" loading="lazy" decoding="async"/);
    assert.ok(!/loading=/.test(M.pageSection(1, { width: 612, height: 792, lines: [] }, 'data:image/jpeg;base64,AA')), 'inlined pages unchanged');
  });

  if (!hasPoppler) {
    console.log('  SKIP CLI conversion cases: poppler (pdftoppm, pdftotext) not installed');
  } else {
    const pdfFile = path.join(root, 'assets-report.pdf');
    fs.writeFileSync(pdfFile, makePdf([['Quarterly report', 'Revenue grew 12% in the third quarter.'], [], ['Appendix', 'Revenue grew again.']]));
    const tdocs = path.join(root, 'assets-tdocs');
    const cliEnv = { ...process.env, TDOC_DIR: tdocs };
    await t('tdoc-new --from-pdf: pages as files beside the version at 150 dpi, named pdf-pages/p-<n>.jpg; --inline-images inlines them', async () => {
      const out = execFileSync(path.join(ROOT, 'bin/tdoc-new'), ['--slug', 'cli-report', '--from-pdf', pdfFile, '--no-server'], { env: cliEnv, stdio: 'pipe' });
      const html = fs.readFileSync(path.join(tdocs, 'cli-report/v1/index.html'), 'utf8');
      assert.deepEqual(helper.pageRefs(html), ['p-1.jpg', 'p-2.jpg', 'p-3.jpg']);
      assert.ok(!html.includes('src="data:image/'), 'no inlined image');
      assert.equal((html.match(/loading="lazy"/g) || []).length, 3);
      for (const n of [1, 2, 3]) {
        const img = fs.readFileSync(path.join(tdocs, `cli-report/v1/pdf-pages/p-${n}.jpg`));
        assert.deepEqual([...img.subarray(0, 3)], [0xff, 0xd8, 0xff]);
      }
      // 612 pt at 150 dpi is 1275 px wide (the JPEG's SOF0 frame).
      const img = fs.readFileSync(path.join(tdocs, 'cli-report/v1/pdf-pages/p-1.jpg'));
      const sof = img.indexOf(Buffer.from([0xff, 0xc0]));
      assert.equal(img.readUInt16BE(sof + 7), 1275);
      execFileSync(path.join(ROOT, 'bin/tdoc-new'), ['--slug', 'cli-inline', '--from-pdf', pdfFile, '--inline-images', '--no-server', '--quiet'], { env: cliEnv, stdio: 'pipe' });
      const inline = fs.readFileSync(path.join(tdocs, 'cli-inline/v1/index.html'), 'utf8');
      assert.equal((inline.match(/src="data:image\/jpeg;base64,/g) || []).length, 3);
      assert.equal(fs.existsSync(path.join(tdocs, 'cli-inline/v1/pdf-pages')), false);
      const bad = spawnSync(path.join(ROOT, 'bin/tdoc-new'), ['--slug', 'x', '--html-file', pdfFile, '--inline-images', '--no-server'], { env: cliEnv });
      assert.match(String(bad.stderr), /--inline-images goes with --from-pdf/);
      void out;
    });

    await t('stored mode takes more than 50 pages; its words alone over the version cap are refused with --pages', async () => {
      const many = path.join(root, 'many.pdf');
      fs.writeFileSync(many, makePdf(Array.from({ length: 60 }, (_, i) => [`Page ${i + 1}`])));
      const dir = path.join(root, 'many-pages');
      const out = (await import(path.join(ROOT, 'bin/lib/pdf-to-html.mjs'))).convertPdf(many, { assetsDir: dir });
      assert.equal(out.pages, 60);
      assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).length, 60);
      const conv = await import(path.join(ROOT, 'bin/lib/pdf-to-html.mjs'));
      assert.throws(() => conv.convertPdf(many, { assetsDir: dir, maxBytes: 20 * 1024 }), /more text than one doc holds.*--pages 1-\d+/);
      assert.throws(() => conv.convertPdf(many, {}), /one doc takes up to 50/);
    });

    await t('tdoc-publish\'s helper stores the pages through the real routes, names them in the HTML, and sends none twice', async () => {
      const fetchImpl = async (url, init = {}) => worker.fetch(new Request(url, init), env, { waitUntil() {} });
      const htmlPath = path.join(tdocs, 'cli-report/v1/index.html');
      const html = fs.readFileSync(htmlPath, 'utf8');
      const first = await helper.storePageImages({ base: 'https://tdoc.dev', token: julie.token, slug: 'cli-report', html, dir: path.dirname(htmlPath), fetchImpl });
      assert.equal(first.sent, 3);
      assert.deepEqual(helper.pageRefs(first.html), []);
      const paths = [...first.html.matchAll(/src="(\/d\/cli-report\/assets\/[0-9a-f]{64}\.jpg)"/g)].map((m) => m[1]);
      assert.equal(paths.length, 3);
      const pub = await upload(julie, 'cli-report', 1, first.html, { meta: { title: 'CLI', access: { visibility: 'private', allowed_users: [] } } });
      assert.equal(pub.status, 200, pub.text);
      const keyed = keyedPaths((await frame('cli-report', 1, julie.cookie)).text);
      assert.equal(keyed.length, 3);
      const img = await getAsset(keyed[0]);
      assert.equal(img.status, 200);
      assert.deepEqual(img.bytes, fs.readFileSync(path.join(tdocs, 'cli-report/v1/pdf-pages/p-1.jpg')));
      assert.ok([401, 403].includes((await getAsset(paths[0])).status), 'private: not without the key');
      // A republish: every page is already there, nothing is sent again.
      const again = await helper.storePageImages({ base: 'https://tdoc.dev', token: julie.token, slug: 'cli-report', html, dir: path.dirname(htmlPath), fetchImpl });
      assert.equal(again.sent, 0);
      assert.equal(again.kept, 3);
      assert.equal(again.html, first.html);
      // Someone else's token cannot store pages for this doc.
      await assert.rejects(helper.storePageImages({ base: 'https://tdoc.dev', token: eve.token, slug: 'cli-report', html: html.replace('p-1.jpg', 'p-1.jpg'), dir: path.dirname(htmlPath), fetchImpl: async (url, init = {}) => {
        if (init.method === 'HEAD') return new Response(null, { status: 404 });
        return fetchImpl(url, init);
      } }), (e) => e.name === 'DocAssetError' && /not stored \((401|403)/.test(e.message));
    });

    await t('a server without the store (or an older one): the pages are inlined instead, with a notice; past 50 pages, a clear refusal', async () => {
      const htmlPath = path.join(tdocs, 'cli-report/v1/index.html');
      const html = fs.readFileSync(htmlPath, 'utf8');
      const bare = makeEnv(mod.CommentsStore, { PUBLIC_HOST: 'tdoc.dev' });
      const bareFetch = async (url, init = {}) => worker.fetch(new Request(url, init), bare, {});
      const notes = [];
      const r = await helper.storePageImages({ base: 'https://tdoc.dev', token: julie.token, slug: 'cli-report', html, dir: path.dirname(htmlPath), fetchImpl: bareFetch, log: (m) => notes.push(m) });
      assert.equal(r.inlined, 3);
      assert.equal((r.html.match(/src="data:image\/jpeg;base64,/g) || []).length, 3);
      assert.deepEqual(helper.pageRefs(r.html), []);
      assert.ok(notes.some((m) => /does not store page images.*inlin/i.test(m)), notes.join('\n'));
      // An older server: no /api/doc/asset at all.
      const old = await helper.storePageImages({ base: 'https://tdoc.dev', token: julie.token, slug: 'cli-report', html, dir: path.dirname(htmlPath), fetchImpl: async (url, init) => (/\/api\/doc\/asset$/.test(url) ? new Response('Not found', { status: 404 }) : bareFetch(url, init)) });
      assert.equal(old.inlined, 3);
      // A store that is down mid-upload (503) also falls back.
      const down = await helper.storePageImages({ base: 'https://tdoc.dev', token: julie.token, slug: 'cli-report', html, dir: path.dirname(htmlPath), fetchImpl: async (url, init = {}) => {
        if (init.method === 'PUT') return new Response(JSON.stringify({ ok: false, error: 'doc_assets_unavailable' }), { status: 503 });
        if (init.method === 'HEAD') return new Response(null, { status: 404 });
        return fetchImplFor(env)(url, init);
      } });
      assert.equal(down.inlined, 3);
      // Too big as they are: made again from the PDF only when it is inside
      // the doc's folder; one elsewhere is named for the person to confirm.
      const big = path.join(root, 'big-doc', 'v1');
      fs.mkdirSync(path.join(big, 'pdf-pages'), { recursive: true });
      const bigHtml = doc(...[1, 2, 3].map((n) => page(n, `pdf-pages/p-${n}.jpg`)));
      for (const n of [1, 2, 3]) fs.writeFileSync(path.join(big, 'pdf-pages', `p-${n}.jpg`), Buffer.concat([jpeg(n), Buffer.alloc(700 * 1024)]));
      const sourceAt = (pdf) => fs.writeFileSync(path.join(big, 'pdf-pages', 'source.json'), JSON.stringify({ pdf, pages: '', title: 'Big', sha: crypto.createHash('sha256').update(bigHtml).digest('hex') }));
      sourceAt(pdfFile);
      await assert.rejects(helper.storePageImages({ base: 'https://tdoc.dev', token: julie.token, slug: 'big-doc', html: bigHtml, dir: big, fetchImpl: bareFetch }),
        (e) => e.code === 'doc_assets_unavailable' && e.message.includes(pdfFile) && /outside the doc's folder/.test(e.message) && /--inline-images/.test(e.message));
      fs.copyFileSync(pdfFile, path.join(root, 'big-doc', 'report.pdf'));
      sourceAt('../report.pdf');
      const remade = await helper.storePageImages({ base: 'https://tdoc.dev', token: julie.token, slug: 'big-doc', html: bigHtml, dir: big, fetchImpl: bareFetch });
      assert.equal(remade.inlined, 3);
      assert.equal((remade.html.match(/src="data:image\/jpeg;base64,/g) || []).length, 3);
      assert.ok(Buffer.byteLength(remade.html) < 1900 * 1024);
      // More pages than an inlined doc takes.
      const many = Array.from({ length: 51 }, (_, i) => `<img src="pdf-pages/p-${i + 1}.jpg">`).join('');
      await assert.rejects(helper.storePageImages({ base: 'https://tdoc.dev', token: julie.token, slug: 'cli-report', html: many, dir: path.dirname(htmlPath), fetchImpl: bareFetch }),
        (e) => e.code === 'doc_assets_unavailable' && /51 pages/.test(e.message) && /50/.test(e.message) && /--pages/.test(e.message));
    });
  }

  if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
  console.log('\nPASS');
})().catch((error) => { console.error(error); process.exit(1); });
