// The hourly cron stays inside a Worker invocation's 1,000 subrequests with a
// full Trash: the purge stops between docs at its share of the run, oldest
// first, and later runs take the rest; the deleted-account purge and the MCP
// upload purge in the same run are held to what is left. Every binding call
// (KV, R2, Durable Object fetch) and any outbound fetch is counted here,
// independently of the worker's own counter.
//
// Run with: node test/trash-cron-budget.test.js

const { loadWorker, makeEnv, req, issue } = require('./helpers/worker-harness.js');

let pass = 0, fail = 0;
const log = console.log.bind(console);
async function t(n, fn) {
  try { await fn(); log(`  ✓ ${n}`); pass++; } catch (e) { log(`  ✗ ${n}\n    ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e}`); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m || 'assertion failed'); }

const DAY = 24 * 60 * 60 * 1000;
const SAME = { Origin: 'https://tdoc.dev' };
const LIMIT = 1000;

(async () => {
  const mod = await loadWorker();
  const worker = mod.default;
  log('cron subrequest budget (Trash, deleted accounts, MCP uploads)');
  console.log = () => {};
  console.error = () => {};

  const env = makeEnv(mod.CommentsStore, { TDOC_HOSTED_MAX_DOCS: '1000', TDOC_EMAIL_ALIAS_SECRET: 'alias-secret' });
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const call = async (p, opts = {}) => {
    const r = await worker.fetch(req(p, opts), env, ctx);
    const text = await r.clone().text();
    let body = null;
    try { body = JSON.parse(text); } catch {}
    return { status: r.status, body, text };
  };
  const publish = (who, slug) => call('/api/upload', {
    method: 'POST', token: who.token,
    body: { slug, version: 1, html: `<h1>${slug}</h1><p>body of ${slug}</p>`, meta: { title: slug, access: { visibility: 'public' } } },
  });

  // The test's own count of every subrequest the run makes; past `cap` a
  // call throws, as the platform does past its limit.
  let calls = 0;
  let cap = Infinity;
  const tick = () => { calls += 1; if (calls > cap) throw new Error('Too many subrequests.'); };
  for (const name of ['META', 'DOCS']) {
    for (const m of ['get', 'getWithMetadata', 'put', 'delete', 'list', 'head']) {
      const o = env[name][m];
      if (typeof o !== 'function') continue;
      env[name][m] = function (...a) { tick(); return o.apply(this, a); };
    }
  }
  const nsGet = env.COMMENTS.get.bind(env.COMMENTS);
  env.COMMENTS.get = (id) => {
    const stub = nsGet(id);
    const f = stub.fetch.bind(stub);
    stub.fetch = (...a) => { tick(); return f(...a); };
    return stub;
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (...a) => { tick(); return realFetch(...a); };

  const alice = await issue(worker, env, 'alice');
  const dora = await issue(worker, env, 'dora');
  const slugs = Array.from({ length: 100 }, (_, i) => `old-${String(i).padStart(3, '0')}`);
  // Trashed over 100 minutes, in an order unlike the slugs', so "oldest
  // first" is not the key order.
  const order = slugs.map((s, i) => ({ s, k: (i * 37) % 100 })).sort((a, b) => a.k - b.k).map((x) => x.s);
  const t0 = Date.now() - 40 * DAY;
  for (let i = 0; i < order.length; i++) {
    const slug = order[i];
    assert((await publish(alice, slug)).status === 200, `publish ${slug}`);
    await call('/api/comments', { method: 'POST', cookie: dora.cookie, body: { slug, version: 1, text: `note on ${slug}`, anchor: null } });
    assert((await call(`/api/doc?slug=${slug}`, { method: 'DELETE', token: alice.token })).status === 200, `delete ${slug}`);
    const at = new Date(t0 + i * 60 * 1000).toISOString();
    const m = JSON.parse(env.META.map.get(`meta:${slug}`));
    m.trashed_at = at;
    env.META.map.set(`meta:${slug}`, JSON.stringify(m));
    for (const k of [...env.META.map.keys()].filter((k) => k.startsWith('trashidx:') && k.endsWith(`:${slug}`))) {
      const meta = env.META.metadata.get(k);
      env.META.metadata.set(k, { ...(meta || {}), at });
    }
  }
  // Live docs dora commented on: her deletion anonymizes them, in the same runs.
  for (let i = 0; i < 30; i++) {
    const slug = `live-${i}`;
    await publish(alice, slug);
    await call('/api/comments', { method: 'POST', cookie: dora.cookie, body: { slug, version: 1, text: `dora on ${slug}`, anchor: null } });
  }
  const gone = await call('/api/me/account/delete', { method: 'POST', cookie: dora.cookie, headers: SAME, body: { confirm: 'dora' } });
  assert(gone.status === 200, `account delete ${gone.status} ${gone.text.slice(0, 200)}`);
  // A heap of stale MCP uploads (each list page of 1,000 is one call).
  for (let i = 0; i < 3000; i++) await env.DOCS.put(`mcp-uploads/00000001-${String(i).padStart(32, '0')}/f.png`, 'x');

  const trashedLeft = () => slugs.filter((s) => env.META.map.has(`meta:${s}`));
  const purgeOrder = [];
  const perRun = [];
  const at = Date.now() + 31 * DAY;

  await t('every run stays well under 1,000 subrequests, and 100 expired docs are all purged across runs', async () => {
    for (let run = 0; run < 20 && trashedLeft().length; run++) {
      const before = new Set(trashedLeft());
      calls = 0;
      await worker.scheduled({ scheduledTime: at + run * 3600 * 1000, cron: '23 * * * *' }, env, ctx);
      perRun.push(calls);
      const after = new Set(trashedLeft());
      for (const s of order) if (before.has(s) && !after.has(s)) purgeOrder.push(s);
    }
    log(`    subrequests per run: ${perRun.join(', ')} (${perRun.length} runs)`);
    assert(trashedLeft().length === 0, `left in Trash: ${trashedLeft().length}`);
    assert(Math.max(...perRun) <= LIMIT - 100, `a run made ${Math.max(...perRun)} subrequests`);
    assert(perRun.length >= 4, `the purge was not bounded (${perRun.length} runs)`);
  });

  await t('oldest first: docs go in the order they were trashed', async () => {
    assert(purgeOrder.length === 100, `purged ${purgeOrder.length}`);
    assert(purgeOrder.every((s, i) => s === order[i]), `order: ${purgeOrder.slice(0, 10).join(', ')}`);
  });

  await t('nothing half purged: no marker, comment, record or bytes left for a purged doc', async () => {
    const keys = [...env.META.map.keys()];
    assert(!keys.some((k) => k.startsWith('trashidx:')), 'a Trash marker left');
    assert(!keys.some((k) => slugs.some((s) => k === `comments:${s}` || k === `meta:${s}`)), 'a record or comments left');
    const r2 = [...env.DOCS.map.keys()];
    assert(!r2.some((k) => slugs.some((s) => k.startsWith(`docs/${s}/`))), 'bytes left');
    for (const s of slugs.slice(0, 5)) assert((await publish(alice, s)).status === 200, `${s} republishes`);
  });

  await t('the MCP uploads and the deleted account are worked through inside the same budget', async () => {
    for (let run = 0; run < 30; run++) {
      calls = 0;
      await worker.scheduled({ scheduledTime: at + (20 + run) * 3600 * 1000, cron: '23 * * * *' }, env, ctx);
      assert(calls <= LIMIT - 100, `run ${run}: ${calls} subrequests`);
    }
    const listed = await env.DOCS.list({ prefix: 'mcp-uploads/' });
    assert((listed.objects || []).length === 0, `stale uploads left: ${(listed.objects || []).length}`);
    const c = await call('/api/comments?slug=live-0&version=all');
    assert(c.status === 200 && !c.text.includes('"dora"'), `dora's comment not anonymized: ${c.text.slice(0, 300)}`);
  });

  await t('a run cut off mid-doc by the platform limit leaves that doc in Trash; the next run finishes it', async () => {
    const cut = ['cut-a', 'cut-b', 'cut-c'];
    for (const slug of cut) {
      await publish(alice, slug);
      await call('/api/comments', { method: 'POST', cookie: alice.cookie, body: { slug, version: 1, text: `secret on ${slug}`, anchor: null } });
      await call(`/api/doc?slug=${slug}`, { method: 'DELETE', token: alice.token });
    }
    const late = at + 60 * 3600 * 1000;
    // Cut off part way through the first doc (each costs ~30 calls).
    calls = 0; cap = 15;
    await worker.scheduled({ scheduledTime: late, cron: '23 * * * *' }, env, ctx).catch(() => {});
    cap = Infinity;
    const marked = (s) => [...env.META.map.keys()].some((k) => k.startsWith('trashidx:') && k.endsWith(`:${s}`));
    assert(cut.every(marked), 'a doc cut short lost its Trash marker');
    calls = 0;
    await worker.scheduled({ scheduledTime: late + 3600 * 1000, cron: '23 * * * *' }, env, ctx);
    assert(calls <= LIMIT - 100, `${calls} subrequests`);
    assert(!cut.some(marked) && !cut.some((s) => env.META.map.has(`meta:${s}`)), 'not finished by the next run');
    assert((await publish(alice, 'cut-a')).status === 200, 'republish');
    const c = await call('/api/comments?slug=cut-a');
    assert(c.status === 200 && !c.text.includes('secret on cut-a'), `the old thread came back: ${c.text.slice(0, 200)}`);
  });

  globalThis.fetch = realFetch;
  log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
