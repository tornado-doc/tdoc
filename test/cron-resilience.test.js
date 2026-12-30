// The hourly cron's resumable work keeps its place and its pace:
//   - the deleted-account sweep resumes after the last doc it read, so docs
//     erased between runs never make it step over unread ones (every comment
//     anonymized, every invite dropped);
//   - one Trash doc whose purge always fails is set back, and the rest of
//     Trash is purged around it;
//   - so is one whose purge answers ok: false (the slug not released);
//   - a deleted account's large stash goes over several runs, each in budget;
//   - a backlog that outlasts its purge time is logged as a warning;
//   - the test KV lists like Workers KV (sorted, paged, cursor).
//
// Run with: node test/cron-resilience.test.js

const { loadWorker, makeEnv, req, issue } = require('./helpers/worker-harness.js');

let pass = 0, fail = 0;
const log = console.log.bind(console);
async function t(n, fn) {
  try { await fn(); log(`  ✓ ${n}`); pass++; } catch (e) { log(`  ✗ ${n}\n    ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e}`); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m || 'assertion failed'); }

const DAY = 24 * 60 * 60 * 1000;
const SAME = { Origin: 'https://tdoc.dev' };
const pad = (i) => String(i).padStart(2, '0');

(async () => {
  const mod = await loadWorker();
  const worker = mod.default;
  log('cron resilience (sweep resume, failing Trash doc, backlog warning, KV list)');
  const quietLog = () => {};
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const harness = (extra = {}) => {
    const env = makeEnv(mod.CommentsStore, { TDOC_HOSTED_MAX_DOCS: '1000', TDOC_EMAIL_ALIAS_SECRET: 'alias-secret', ...extra });
    const call = async (p, o = {}) => { const r = await worker.fetch(req(p, o), env, ctx); return { status: r.status, text: await r.text() }; };
    const publish = (who, slug, access = { visibility: 'public' }) => call('/api/upload', { method: 'POST', token: who.token, body: { slug, version: 1, html: `<h1>${slug}</h1>`, meta: { title: slug, access } } });
    const cron = (at) => worker.scheduled({ scheduledTime: at, cron: '23 * * * *' }, env, ctx);
    return { env, call, publish, cron };
  };
  const errors = [];
  const warnings = [];
  const { error: realError, warn: realWarn } = console;
  console.log = quietLog;
  console.error = (...a) => errors.push(a.join(' '));
  console.warn = (...a) => warnings.push(a.join(' '));

  await t('the test KV lists like Workers KV: sorted, 1,000 a page, a cursor that keys deleted meanwhile do not shift', async () => {
    const { env } = harness();
    for (const k of ['b', 'a', 'c']) await env.META.put(`x:${k}`, '1');
    const all = await env.META.list({ prefix: 'x:' });
    assert(all.keys.map((k) => k.name).join() === 'x:a,x:b,x:c' && all.list_complete && !all.cursor, JSON.stringify(all));
    const p1 = await env.META.list({ prefix: 'x:', limit: 2 });
    assert(p1.keys.length === 2 && !p1.list_complete && p1.cursor, JSON.stringify(p1));
    await env.META.delete('x:a');
    const p2 = await env.META.list({ prefix: 'x:', limit: 2, cursor: p1.cursor });
    assert(p2.keys.map((k) => k.name).join() === 'x:c' && p2.list_complete, JSON.stringify(p2));
    for (let i = 0; i < 1500; i++) await env.META.put(`y:${String(i).padStart(4, '0')}`, '1');
    const big = await env.META.list({ prefix: 'y:' });
    assert(big.keys.length === 1000 && !big.list_complete, `page of ${big.keys.length}`);
  });

  await t('the account sweep does not skip docs when docs before its place are erased between runs', async () => {
    const { env, call, publish, cron } = harness({ TDOC_ACCOUNT_SWEEP_BATCH: '40' });
    const alice = await issue(worker, env, 'alice');
    const dora = await issue(worker, env, 'dora');
    // 30 docs that sort first and that dora never touched, then 30 she
    // commented on; half of those also invite her.
    for (let i = 0; i < 30; i++) assert((await publish(alice, `aa-${pad(i)}`)).status === 200);
    for (let i = 0; i < 30; i++) {
      const s = `zz-${pad(i)}`;
      assert((await publish(alice, s, i % 2 ? { visibility: 'private', allowed_users: ['dora'] } : { visibility: 'public' })).status === 200);
      await call('/api/comments', { method: 'POST', cookie: dora.cookie, body: { slug: s, version: 1, text: `dora on ${s}`, anchor: null } });
    }
    const gone = await call('/api/me/account/delete', { method: 'POST', cookie: dora.cookie, headers: SAME, body: { confirm: 'dora' } });
    assert(gone.status === 200, `delete ${gone.status} ${gone.text.slice(0, 200)}`);
    const at = Date.now() + 31 * DAY;
    await cron(at);
    const mid = JSON.parse(env.META.map.get('account-sweep:state'));
    assert(mid.after && mid.after > 'meta:aa-' && !('offset' in mid), `sweep state: ${JSON.stringify(mid)}`);
    // Every doc before the sweep's place goes for good.
    for (let i = 0; i < 30; i++) {
      const s = `aa-${pad(i)}`;
      await call(`/api/doc?slug=${s}`, { method: 'DELETE', token: alice.token });
      assert((await call('/api/trash/purge', { method: 'POST', token: alice.token, body: { slug: s } })).status === 200, `purge ${s}`);
    }
    for (let r = 1; r < 10; r++) await cron(at + r * 3600 * 1000);
    assert(![...env.META.map.keys()].some((k) => k.startsWith('account-deleted:')), 'the deletion did not finish');
    const named = [];
    const invited = [];
    for (let i = 0; i < 30; i++) {
      const s = `zz-${pad(i)}`;
      const c = await call(`/api/comments?slug=${s}&version=all`, { token: alice.token });
      if (c.text.includes('"dora"')) named.push(s);
      const m = JSON.parse(env.META.map.get(`meta:${s}`));
      if (((m.access && m.access.allowed_users) || []).includes('dora')) invited.push(s);
    }
    assert(!named.length, `docs still showing dora as author: ${named.join(',')}`);
    assert(!invited.length, `docs still inviting dora: ${invited.join(',')}`);
  });

  await t('a state saved with an offset (before this change) starts its page again rather than skip', async () => {
    const { env, call, publish, cron } = harness({ TDOC_ACCOUNT_SWEEP_BATCH: '40' });
    const alice = await issue(worker, env, 'alice');
    const dora = await issue(worker, env, 'dora');
    for (let i = 0; i < 10; i++) {
      const s = `zz-${pad(i)}`;
      await publish(alice, s);
      await call('/api/comments', { method: 'POST', cookie: dora.cookie, body: { slug: s, version: 1, text: `dora on ${s}`, anchor: null } });
    }
    assert((await call('/api/me/account/delete', { method: 'POST', cookie: dora.cookie, headers: SAME, body: { confirm: 'dora' } })).status === 200);
    await env.META.put('account-sweep:state', JSON.stringify({ cursor: null, offset: 8, scanned: 0, lap_start: 0 }));
    for (let r = 0; r < 6; r++) await cron(Date.now() + 31 * DAY + r * 3600 * 1000);
    for (let i = 0; i < 10; i++) {
      const c = await call(`/api/comments?slug=zz-${pad(i)}&version=all`, { token: alice.token });
      assert(!c.text.includes('"dora"'), `zz-${pad(i)} still shows dora`);
    }
  });

  await t('a Trash doc whose purge always fails is set back; the rest of Trash is purged around it', async () => {
    const { env, call, publish, cron } = harness();
    const alice = await issue(worker, env, 'alice');
    const slugs = ['poison', ...Array.from({ length: 10 }, (_, i) => `doc-${i}`)];
    for (const s of slugs) {
      await publish(alice, s);
      await call(`/api/doc?slug=${s}`, { method: 'DELETE', token: alice.token });
      await new Promise((r) => setTimeout(r, 3));
    }
    // The oldest doc's Durable Object refuses every wipe.
    const bad = String(env.COMMENTS.idFromName('poison'));
    const get = env.COMMENTS.get.bind(env.COMMENTS);
    env.COMMENTS.get = (id) => {
      const stub = get(id);
      if (String(id) === bad) {
        const f = stub.fetch.bind(stub);
        stub.fetch = async (u, init) => { if (String(u).includes('/mutate') && init && String(init.body).includes('"wipe"')) throw new Error('DO broken'); return f(u, init); };
      }
      return stub;
    };
    errors.length = 0;
    const at = Date.now() + 31 * DAY;
    await cron(at);
    const left = slugs.filter((s) => env.META.map.has(`meta:${s}`));
    assert(left.join() === 'poison', `left after one run: ${left.join(',')}`);
    assert(errors.some((e) => /\[trash\] purge of poison failed \(1x\)/.test(e)), errors.join('\n'));
    const retry = env.META.metadata.get('trashretry:poison');
    assert(retry && retry.fails === 1 && retry.until > at, JSON.stringify(retry));
    // Within its hour it is not tried again; after it, it is (and fails again).
    errors.length = 0;
    await cron(at + 30 * 60 * 1000);
    assert(!errors.some((e) => /purge of poison/.test(e)), 'tried again inside its hour');
    await cron(at + 61 * 60 * 1000);
    assert(env.META.metadata.get('trashretry:poison').fails === 2, 'not tried again after its hour');
    // Mended: the next try purges it and drops the retry key.
    env.COMMENTS.get = get;
    await cron(at + 4 * 3600 * 1000);
    assert(!env.META.map.has('meta:poison') && !env.META.map.has('trashretry:poison'), 'not purged once mended');
    assert(![...env.META.map.keys()].some((k) => k.startsWith('trashidx:')), 'a Trash marker left');
  });

  await t('a Trash backlog well past its purge time is logged as a warning', async () => {
    const { env, call, publish, cron } = harness();
    const alice = await issue(worker, env, 'alice');
    for (let i = 0; i < 50; i++) { await publish(alice, `b-${pad(i)}`); await call(`/api/doc?slug=b-${pad(i)}`, { method: 'DELETE', token: alice.token }); }
    warnings.length = 0;
    await cron(Date.now() + 30 * DAY + 2 * 3600 * 1000);
    assert(!warnings.some((w) => /\[trash\] backlog/.test(w)), `warned too early: ${warnings.join('\n')}`);
    await cron(Date.now() + 31 * DAY);
    assert(warnings.some((w) => /\[trash\] backlog: \d+ expired doc\(s\) waiting; the oldest is \d+h past its purge time/.test(w)), `no warning: ${warnings.join('\n')}`);
  });

  await t('a Trash purge that answers ok: false (slug not released) is set back like a throw, and finished later', async () => {
    const { env, call, publish, cron } = harness();
    const alice = await issue(worker, env, 'alice');
    await publish(alice, 'held');
    await call('/api/doc?slug=held', { method: 'DELETE', token: alice.token });
    const get = env.COMMENTS.get.bind(env.COMMENTS);
    env.COMMENTS.get = (id) => {
      const stub = get(id);
      const f = stub.fetch.bind(stub);
      stub.fetch = async (u, init) => {
        if (String(u).includes('/owner') && init && String(init.body).includes('release_owner')) return Response.json({ ok: false, status: 503, error: 'forced' });
        return f(u, init);
      };
      return stub;
    };
    const at = Date.now() + 31 * DAY;
    await cron(at);
    const retry = env.META.metadata.get('trashretry:held');
    assert(retry && retry.fails === 1, `no backoff: ${JSON.stringify(retry)}`);
    assert([...env.META.map.keys()].some((k) => k.startsWith('trashidx:') && k.endsWith(':held')), 'marker dropped before the purge finished');
    env.COMMENTS.get = get;
    await cron(at + 2 * 3600 * 1000);
    assert(!env.META.map.has('trashretry:held'), 'retry key kept after the purge finished');
    assert(![...env.META.map.keys()].some((k) => k.startsWith('trashidx:') && k.endsWith(':held')), 'marker left');
  });

  await t('a deleted account with a large stash drops it over several runs, each inside the budget', async () => {
    const { env, call, cron } = harness();
    await issue(worker, env, 'alice');
    const dora = await issue(worker, env, 'dora');
    assert((await call('/api/me/account/delete', { method: 'POST', cookie: dora.cookie, headers: SAME, body: { confirm: 'dora' } })).status === 200);
    const recKey = [...env.META.map.keys()].find((k) => k.startsWith('account-deleted:'));
    const id = recKey.slice('account-deleted:'.length);
    for (let i = 0; i < 1500; i++) await env.META.put(`account-deleted-stash:${id}:k${String(i).padStart(4, '0')}`, 'x');
    let calls = 0;
    for (const m of ['get', 'getWithMetadata', 'put', 'delete', 'list']) {
      const o = env.META[m];
      env.META[m] = function (...a) { calls += 1; return o.apply(this, a); };
    }
    for (const m of ['get', 'put', 'delete', 'list', 'head']) {
      const o = env.DOCS[m];
      if (typeof o === 'function') env.DOCS[m] = function (...a) { calls += 1; return o.apply(this, a); };
    }
    const nsGet = env.COMMENTS.get.bind(env.COMMENTS);
    env.COMMENTS.get = (x) => { const stub = nsGet(x); const f = stub.fetch.bind(stub); stub.fetch = (...a) => { calls += 1; return f(...a); }; return stub; };
    const stashLeft = () => [...env.META.map.keys()].filter((k) => k.startsWith(`account-deleted-stash:${id}:`)).length;
    const perRun = [];
    for (let r = 0; r < 10 && stashLeft(); r++) {
      calls = 0;
      await cron(Date.now() + 31 * DAY + r * 3600 * 1000);
      perRun.push(calls);
    }
    log(`    stash of 1,500 keys: subrequests per run ${perRun.join(', ')}`);
    assert(stashLeft() === 0, `stash left: ${stashLeft()}`);
    assert(perRun.length >= 3, `dropped in ${perRun.length} run(s)`);
    assert(Math.max(...perRun) <= 600, `a run made ${Math.max(...perRun)} subrequests`);
    const rec = JSON.parse(env.META.map.get(recKey) || '{"state":"gone"}');
    assert(rec.state !== 'deleted', `still waiting to purge: ${rec.state}`);
  });

  console.error = realError;
  console.warn = realWarn;
  log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
