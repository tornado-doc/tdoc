// Customer-owned team backups: admin boundary, encrypted credentials,
// S3-compatible writes, queue retries, move/delete tombstones, and a PDF
// doc's committed page images (docs/<slug>/assets/, paged, not re-sent).

const { loadWorker, makeEnv, req } = require('./helpers/worker-harness.js');

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); pass++; }
  catch (error) { console.log(`  ✗ ${name}\n    ${error && error.message ? error.message : error}`); fail++; }
}
function assert(value, message) { if (!value) throw new Error(message || 'assertion failed'); }

async function sessionFor(env, login) {
  const id = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
  await env.META.put(`session:${id}`, JSON.stringify({
    login, name: login, avatar_url: '', account_id: `acct-${login}`, created: new Date().toISOString(),
  }));
  return `tdoc_sid=${id}`;
}

async function seedDoc(env, slug, owner) {
  const created = '2026-01-01T00:00:00.000Z';
  await env.META.put(`meta:${slug}`, JSON.stringify({
    title: slug, slug, created, versions: [{ n: 1, created, token: 'credential-fingerprint', client: 'internal-client' }],
    hosted: { account_id: `acct-${owner}`, github_login: owner },
    access: { visibility: 'private', commenting: 'signed_in', history_visibility: 'owner', allowed_users: [] },
  }));
  await env.DOCS.put(`docs/${slug}/v1/index.html`, `<h1>${slug}</h1>`);
}

(async () => {
  const mod = await loadWorker();
  const worker = mod.default;
  const sent = [];
  const env = makeEnv(mod.CommentsStore, {
    TDOC_UPLOAD_TOKEN: 'test-master-key-that-is-never-exported',
    BACKUP_QUEUE: { send: async (body) => { sent.push(body); } },
  });
  const alice = await sessionFor(env, 'alice');
  const bob = await sessionFor(env, 'bob');
  const call = async (path, opts = {}) => {
    const response = await worker.fetch(req(path, opts), env, {});
    let body = null;
    try { body = await response.clone().json(); } catch {}
    return { response, status: response.status, body };
  };
  const origin = { Origin: 'https://tdoc.dev' };
  let team;

  console.log('team data backup mirror');
  await t('creates a team and keeps backup configuration admin-only', async () => {
    const created = await call('/api/teams', { method: 'POST', cookie: alice, body: { name: 'Acme', invites: ['bob'] } });
    assert(created.status === 200, `create ${created.status}`);
    team = created.body.team;
    const token = team.invite_url.split('/').pop();
    const joined = await call('/api/team/join', { method: 'POST', cookie: bob, body: { token } });
    assert(joined.status === 200, `join ${joined.status}`);
    const member = await call(`/api/team/backup?id=${team.id}`, { cookie: bob });
    assert(member.status === 403 && member.body.error === 'admin_required', `member ${member.status}`);
    const outsider = await call(`/api/team/backup?id=${team.id}`, { cookie: await sessionFor(env, 'mallory') });
    assert(outsider.status === 404, `outsider ${outsider.status}`);
    const csrf = await call('/api/team/backup', {
      method: 'PUT', cookie: alice, headers: { Origin: 'https://evil.example' },
      body: { id: team.id },
    });
    assert(csrf.status === 403, `cross-origin ${csrf.status}`);
  });

  await seedDoc(env, 'plan', 'alice');
  await call('/api/team/move', { method: 'POST', cookie: alice, body: { slugs: ['plan'], team: team.id } });

  const remote = [];
  const realFetch = global.fetch;
  global.fetch = async (input, init = {}) => {
    remote.push({ url: String(input), init });
    return new Response('', { status: 200 });
  };

  try {
    await t('tests the destination, encrypts credentials, and queues a full copy', async () => {
      const bad = await call('/api/team/backup', {
        method: 'PUT', cookie: alice, headers: origin,
        body: { id: team.id, endpoint: 'http://unsafe.example', bucket: 'backup', region: 'auto', prefix: 'tdoc', access_key_id: 'key', secret_access_key: 'secret-secret' },
      });
      assert(bad.status === 400 && bad.body.error === 'invalid_backup_endpoint', `bad endpoint ${JSON.stringify(bad.body)}`);
      const saved = await call('/api/team/backup', {
        method: 'PUT', cookie: alice, headers: origin,
        body: {
          id: team.id, endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'acme-backup', region: 'auto', prefix: 'tdoc',
          access_key_id: 'ACCESS-KEY-1234', secret_access_key: 'super-secret-value',
        },
      });
      assert(saved.status === 200 && saved.body.backup.state === 'syncing', `save ${saved.status} ${JSON.stringify(saved.body)}`);
      assert(remote[0].url.includes(`/acme-backup/tdoc/${team.id}/connection.json`), remote[0].url);
      assert(String(remote[0].init.headers.Authorization).startsWith('AWS4-HMAC-SHA256 Credential=ACCESS-KEY-1234/'), 'missing SigV4');
      assert(sent.some((job) => job.kind === 'full' && job.team === team.id), 'full job missing');
      const raw = await env.META.get(`team-backup:${team.id}`);
      assert(!raw.includes('super-secret-value') && !raw.includes('ACCESS-KEY-1234'), `plaintext credential leaked: ${raw}`);
      const status = await call(`/api/team/backup?id=${team.id}`, { cookie: alice });
      assert(status.status === 200 && status.body.backup.access_key_hint === 'ACCE…1234', JSON.stringify(status.body));
      assert(!('credentials' in status.body.backup), 'credentials exposed');
    });

    await t('full sync writes team metadata and every document object', async () => {
      sent.length = 0;
      remote.length = 0;
      const consume = async (body) => {
        let acked = false;
        await worker.queue({ messages: [{ body, ack: () => { acked = true; }, retry: () => { throw new Error('unexpected retry'); } }] }, env);
        assert(acked, `job not acknowledged: ${JSON.stringify(body)}`);
      };
      await consume({ v: 1, kind: 'full', team: team.id });
      const doc = sent.shift();
      assert(doc && doc.kind === 'doc' && doc.slug === 'plan', `doc job ${JSON.stringify(doc)}`);
      await consume(doc);
      assert(remote.some((x) => x.url.endsWith('/docs/plan/meta.json')), 'doc meta missing');
      assert(remote.some((x) => x.url.endsWith('/docs/plan/comments.json')), 'comments missing');
      assert(remote.some((x) => x.url.endsWith('/docs/plan/v1/index.html')), 'doc bytes missing');
      assert(remote.some((x) => x.url.endsWith('/docs/plan/manifest.json')), 'doc manifest missing');
      const next = sent.shift();
      assert(next && next.kind === 'full' && next.index === 1, `completion job ${JSON.stringify(next)}`);
      await consume(next);
      assert(remote.some((x) => x.url.endsWith('/team.json')), 'team export missing');
      assert(remote.some((x) => x.url.endsWith('/folders.json')), 'folder export missing');
      assert(remote.some((x) => x.url.endsWith('/manifest.json')), 'root manifest missing');
      const textOf = (entry) => new TextDecoder().decode(entry.init.body);
      const teamExport = textOf(remote.find((x) => x.url.endsWith('/team.json')));
      assert(!teamExport.includes('invite_token') && !teamExport.includes('account_id'), `team secrets leaked: ${teamExport}`);
      const metaExport = textOf(remote.find((x) => x.url.endsWith('/docs/plan/meta.json')));
      assert(!metaExport.includes('credential-fingerprint') && !metaExport.includes('internal-client') && !metaExport.includes('acct-alice'), `internal metadata leaked: ${metaExport}`);
      const rootManifest = JSON.parse(textOf(remote.find((x) => /\/tdoc\/t_[a-f0-9]+\/manifest\.json$/.test(x.url))));
      assert(rootManifest.format === 'tdoc-portability-backup' && rootManifest.documents[0].slug === 'plan', JSON.stringify(rootManifest));
      const status = await call(`/api/team/backup?id=${team.id}`, { cookie: alice });
      assert(status.body.backup.state === 'active' && status.body.backup.initial_synced_at, JSON.stringify(status.body));
    });

    await t('a comment copies only comments and its manifest, not every old version', async () => {
      sent.length = 0;
      remote.length = 0;
      const comment = await call('/api/comments', {
        method: 'POST', cookie: alice,
        body: { slug: 'plan', version: 1, text: 'Please clarify this.', anchor: null },
      });
      assert(comment.status === 200, `${comment.status} ${JSON.stringify(comment.body)}`);
      const job = sent.shift();
      assert(job && job.kind === 'comments' && job.slug === 'plan', JSON.stringify(job));
      let acked = false;
      await worker.queue({ messages: [{ body: job, ack: () => { acked = true; }, retry: () => { throw new Error('unexpected retry'); } }] }, env);
      assert(acked, 'comment job not acknowledged');
      assert(remote.length === 2, `comment update made ${remote.length} remote writes`);
      assert(remote.some((x) => x.url.endsWith('/docs/plan/comments.json')), 'comments missing');
      assert(remote.some((x) => x.url.endsWith('/docs/plan/manifest.json')), 'manifest missing');
      assert(!remote.some((x) => x.url.endsWith('/docs/plan/v1/index.html')), 'old version recopied');
      // The comment record carries its author's account (display names); the
      // customer's copy never does.
      const copy = new TextDecoder().decode(remote.find((x) => x.url.endsWith('/docs/plan/comments.json')).init.body);
      assert(copy.includes('Please clarify this.'), 'comment missing from the copy');
      assert(!copy.includes('account_id') && !copy.includes('github_id'), `account ids leaked into the backup: ${copy}`);
    });

    await t("a PDF doc's committed page images are copied beside it, paged, never a pending upload, and not re-sent", async () => {
      const nodeCrypto = require('crypto');
      const jpeg = (seed) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), nodeCrypto.createHash('sha256').update(String(seed)).digest(), Buffer.from([0xff, 0xd9])]);
      const fileOf = (bytes) => `${nodeCrypto.createHash('sha256').update(bytes).digest('hex')}.jpg`;
      const ledger = (op) => env.COMMENTS.get('__tdoc-assets__:deck').fetch('https://do/doc-assets', { method: 'POST', body: JSON.stringify({ slug: '__tdoc-assets__:deck', op }) }).then((r) => r.json());
      await seedDoc(env, 'deck', 'alice');
      const committed = [];
      for (let i = 0; i < 12; i++) {
        const bytes = jpeg(`page-${i}`);
        const file = fileOf(bytes);
        committed.push(file);
        await env.DOCS.put(`doc-assets/deck/${file}`, new Uint8Array(bytes));
      }
      const pendingBytes = jpeg('not-saved-yet');
      const pending = fileOf(pendingBytes);
      await env.DOCS.put(`doc-assets/deck/${pending}`, new Uint8Array(pendingBytes));
      await ledger({ kind: 'reserve', by: 'acct-alice', items: [...committed, pending].map((file) => ({ file, bytes: 38 })), max_files: 1000, max_bytes: 1e9 });
      await ledger({ kind: 'commit', files: committed });
      await env.DOCS.put('docs/deck/v1/index.html', committed.map((f) => `<img src="/d/deck/assets/${f}">`).join(''));
      await call('/api/team/move', { method: 'POST', cookie: alice, body: { slugs: ['deck'], team: team.id } });
      const run = async () => {
        let job;
        let messages = 0;
        while ((job = sent.findIndex((x) => x.kind === 'doc' && x.slug === 'deck')) !== -1) {
          const [body] = sent.splice(job, 1);
          messages++;
          let acked = false;
          await worker.queue({ messages: [{ body, ack: () => { acked = true; }, retry: () => { throw new Error('unexpected retry'); } }] }, env);
          assert(acked, `job not acknowledged: ${JSON.stringify(body)}`);
        }
        return messages;
      };
      remote.length = 0;
      const messages = await run();
      assert(messages === 2, `12 images take two messages (10 a message), took ${messages}`);
      assert(!env.COMMENTS.states.has('__tdoc-assets__:plan'), 'a ledger was made for a doc without images');
      const assetPuts = remote.filter((x) => /\/docs\/deck\/assets\//.test(x.url));
      assert(assetPuts.length === 12, `copied ${assetPuts.length} images`);
      for (const file of committed) assert(assetPuts.some((x) => x.url.endsWith(`/docs/deck/assets/${file}`)), `missing ${file}`);
      assert(!remote.some((x) => x.url.includes(pending)), 'a pending upload was copied');
      const put = assetPuts[0];
      assert(put.init.headers['Content-Type'] === 'image/jpeg', `type ${put.init.headers['Content-Type']}`);
      assert(remote.filter((x) => x.url.endsWith('/docs/deck/v1/index.html')).length === 1, 'the doc objects were copied again on the image message');
      const manifest = JSON.parse(new TextDecoder().decode(remote.filter((x) => x.url.endsWith('/docs/deck/manifest.json')).pop().init.body));
      assert(manifest.assets && manifest.assets.url_prefix === '/d/deck/assets/' && manifest.assets.path_prefix === 'docs/deck/assets/', JSON.stringify(manifest.assets));
      const entries = manifest.objects.filter((o) => o.url_path);
      assert(entries.length === 12 && entries.every((o) => o.path === `docs/deck/assets/${o.url_path.split('/').pop()}` && o.sha256 === o.url_path.split('/').pop().split('.')[0]), JSON.stringify(entries.slice(0, 2)));
      assert(manifest.objects.some((o) => o.path === 'docs/deck/v1/index.html'), 'doc object missing from the manifest');
      // A later publish copies the doc again but not the images it has.
      remote.length = 0;
      sent.push({ v: 1, kind: 'doc', team: team.id, slug: 'deck' });
      assert(await run() === 1, 'one message when nothing new');
      assert(!remote.some((x) => /\/docs\/deck\/assets\//.test(x.url)), 'images re-sent');
      const again = JSON.parse(new TextDecoder().decode(remote.find((x) => x.url.endsWith('/docs/deck/manifest.json')).init.body));
      assert(again.objects.filter((o) => o.url_path).length === 12, 'manifest lost its images');
      // A comment keeps them in the manifest.
      remote.length = 0;
      await call('/api/comments', { method: 'POST', cookie: alice, body: { slug: 'deck', version: 1, text: 'Page 3?', anchor: null } });
      const cj = sent.splice(sent.findIndex((x) => x.kind === 'comments' && x.slug === 'deck'), 1)[0];
      await worker.queue({ messages: [{ body: cj, ack() {}, retry: () => { throw new Error('unexpected retry'); } }] }, env);
      const afterComment = JSON.parse(new TextDecoder().decode(remote.find((x) => x.url.endsWith('/docs/deck/manifest.json')).init.body));
      assert(afterComment.objects.filter((o) => o.url_path).length === 12 && afterComment.assets, 'comment manifest lost the images');
      // A doc with no stored images (plan, backed up above) never opens a ledger.
      assert(!env.COMMENTS.states.has('__tdoc-assets__:plan'), 'a ledger was made for a doc without images');
      // A full sync sends every image again (a resync repairs the copy).
      remote.length = 0;
      sent.length = 0;
      sent.push({ v: 1, kind: 'doc', team: team.id, slug: 'deck', full: { slugs: ['deck'], index: 0 } });
      assert(await run() === 2, 'full sync pages its images too');
      assert(remote.filter((x) => /\/docs\/deck\/assets\//.test(x.url)).length === 12, 'full sync did not re-send the images');
      sent.length = 0;
    });

    await t('an image whose bytes cannot be read is left out of the manifest and sent by the next run; paging is by name', async () => {
      const nodeCrypto = require('crypto');
      const jpeg = (seed) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), nodeCrypto.createHash('sha256').update(String(seed)).digest(), Buffer.from([0xff, 0xd9])]);
      const fileOf = (bytes) => `${nodeCrypto.createHash('sha256').update(bytes).digest('hex')}.jpg`;
      const ledger = (op) => env.COMMENTS.get('__tdoc-assets__:deck2').fetch('https://do/doc-assets', { method: 'POST', body: JSON.stringify({ slug: '__tdoc-assets__:deck2', op }) }).then((r) => r.json());
      await seedDoc(env, 'deck2', 'alice');
      const files = [];
      for (let i = 0; i < 14; i++) {
        const bytes = jpeg(`deck2-${i}`);
        files.push(fileOf(bytes));
        await env.DOCS.put(`doc-assets/deck2/${files[i]}`, new Uint8Array(bytes));
      }
      files.sort();
      await ledger({ kind: 'reserve', by: 'acct-alice', items: files.map((file) => ({ file, bytes: 38 })), max_files: 1000, max_bytes: 1e9 });
      await ledger({ kind: 'commit', files });
      const broken = files[3];
      const realGet = env.DOCS.get.bind(env.DOCS);
      env.DOCS.get = async (k, o) => (k === `doc-assets/deck2/${broken}` ? null : realGet(k, o));
      const consume = async (body) => {
        let acked = false;
        await worker.queue({ messages: [{ body, ack: () => { acked = true; }, retry: () => { throw new Error('unexpected retry'); } }] }, env);
        assert(acked, `job not acknowledged: ${JSON.stringify(body)}`);
      };
      remote.length = 0;
      sent.length = 0;
      await call('/api/team/move', { method: 'POST', cookie: alice, body: { slugs: ['deck2'], team: team.id } });
      let job = sent.splice(sent.findIndex((x) => x.kind === 'doc' && x.slug === 'deck2'), 1)[0];
      await consume(job);
      job = sent.splice(sent.findIndex((x) => x.kind === 'doc' && x.slug === 'deck2'), 1)[0];
      assert(job && job.asset_after && /^[0-9a-f]{64}\.jpg$/.test(job.asset_after), `resume by name: ${JSON.stringify(job && job.asset_after)}`);
      // A file committed meanwhile, named before the resume point, shifts nothing.
      const late = jpeg('late');
      const lateFile = fileOf(late);
      await env.DOCS.put(`doc-assets/deck2/${lateFile}`, new Uint8Array(late));
      await ledger({ kind: 'reserve', by: 'acct-alice', items: [{ file: lateFile, bytes: 38 }], max_files: 1000, max_bytes: 1e9 });
      await ledger({ kind: 'commit', files: [lateFile] });
      await consume(job);
      const puts = remote.filter((x) => /\/docs\/deck2\/assets\//.test(x.url)).map((x) => x.url.split('/').pop());
      assert(puts.length === 13 + (lateFile > job.asset_after ? 1 : 0) && new Set(puts).size === puts.length, `sent ${puts.length}, no file twice`);
      assert(!puts.includes(broken), 'the unreadable one was not sent');
      const manifest = JSON.parse(new TextDecoder().decode(remote.filter((x) => x.url.endsWith('/docs/deck2/manifest.json')).pop().init.body));
      const listed = manifest.objects.filter((o) => o.url_path).map((o) => o.url_path.split('/').pop()).sort();
      assert(JSON.stringify(listed) === JSON.stringify([...puts].sort()), `manifest lists exactly what was sent: ${listed.length} vs ${puts.length}`);
      assert(!env.DOCS.map.has(`_team-backup/${team.id}/docs/deck2/assets-run.json`), 'run progress left behind');
      // Readable again: the next run sends it (and anything it had not reached).
      env.DOCS.get = realGet;
      remote.length = 0;
      sent.length = 0;
      await consume({ v: 1, kind: 'doc', team: team.id, slug: 'deck2' });
      const again = remote.filter((x) => /\/docs\/deck2\/assets\//.test(x.url)).map((x) => x.url.split('/').pop());
      assert(again.includes(broken), 'the unreadable image was not retried');
      assert(again.every((f) => f === broken || f === lateFile), `re-sent images already copied: ${again.length}`);
      const final = JSON.parse(new TextDecoder().decode(remote.filter((x) => x.url.endsWith('/docs/deck2/manifest.json')).pop().init.body));
      assert(final.objects.filter((o) => o.url_path).length === 15, `final manifest lists ${final.objects.filter((o) => o.url_path).length}`);
      // A tombstone takes a run's progress with the cached manifest.
      const runKey = `_team-backup/${team.id}/docs/deck2/assets-run.json`;
      await env.DOCS.put(runKey, JSON.stringify({ sent: [broken] }));
      await consume({ v: 1, kind: 'deleted', team: team.id, slug: 'deck2', reason: 'deleted' });
      assert(!env.DOCS.map.has(runKey), 'run progress kept after the tombstone');
      assert(!env.DOCS.map.has(`_team-backup/${team.id}/docs/deck2/manifest.json`), 'cached manifest kept after the tombstone');
      sent.length = 0;
    });

    await t('Trash keeps the backup copy; the purge 30 days later sends the tombstone', async () => {
      await seedDoc(env, 'old-plan', 'alice');
      await call('/api/team/move', { method: 'POST', cookie: alice, body: { slugs: ['old-plan'], team: team.id } });
      sent.length = 0;
      const trashed = await call('/api/doc?slug=old-plan', { method: 'DELETE', cookie: alice, headers: origin });
      assert(trashed.status === 200, `trash ${trashed.status} ${JSON.stringify(trashed.body)}`);
      assert(!sent.some((job) => job.slug === 'old-plan'), `moving to Trash touched the backup: ${JSON.stringify(sent)}`);
      const at = Date.parse(JSON.parse(await env.META.get('meta:old-plan')).trashed_at);
      await worker.scheduled({ scheduledTime: at + 31 * 24 * 60 * 60 * 1000 }, env, {});
      const tombstone = sent.find((job) => job.kind === 'deleted' && job.slug === 'old-plan');
      assert(tombstone && tombstone.team === team.id, `purge tombstone ${JSON.stringify(sent)}`);
    });

    await t('move-out produces a tombstone for the old team', async () => {
      sent.length = 0;
      const moved = await call('/api/team/move', { method: 'POST', cookie: alice, body: { slugs: ['plan'], team: null } });
      assert(moved.status === 200, `move ${moved.status}`);
      const tombstone = sent.find((job) => job.kind === 'deleted' && job.slug === 'plan');
      assert(tombstone && tombstone.team === team.id && tombstone.reason === 'moved', JSON.stringify(sent));
    });

    await t('destination errors stay off the publishing path and retry visibly', async () => {
      global.fetch = async () => new Response('temporary outage', { status: 503 });
      let retried = false;
      await worker.queue({ messages: [{
        body: { v: 1, kind: 'team', team: team.id },
        retry: () => { retried = true; }, ack: () => { throw new Error('failed job acknowledged'); },
      }] }, env);
      assert(retried, 'queue did not retry');
      const status = await call(`/api/team/backup?id=${team.id}`, { cookie: alice });
      assert(status.body.backup.state === 'error' && /destination_503/.test(status.body.backup.last_error), JSON.stringify(status.body));
    });

    await t('a queue outage is reported without losing the saved connection', async () => {
      const queue = env.BACKUP_QUEUE;
      env.BACKUP_QUEUE = { send: async () => { throw new Error('queue offline'); } };
      const sync = await call('/api/team/backup', { method: 'POST', cookie: alice, headers: origin, body: { id: team.id } });
      assert(sync.status === 503 && sync.body.error === 'backup_queue_failed', `${sync.status} ${JSON.stringify(sync.body)}`);
      const status = await call(`/api/team/backup?id=${team.id}`, { cookie: alice });
      assert(status.body.backup.enabled && status.body.backup.state === 'error', JSON.stringify(status.body));
      env.BACKUP_QUEUE = queue;
    });

    await t('manual resync is queued and turning off never deletes customer data', async () => {
      global.fetch = realFetch;
      sent.length = 0;
      const sync = await call('/api/team/backup', { method: 'POST', cookie: alice, headers: origin, body: { id: team.id } });
      assert(sync.status === 200 && sent.some((job) => job.kind === 'full'), `sync ${sync.status}`);
      const before = remote.length;
      const off = await call('/api/team/backup', { method: 'DELETE', cookie: alice, headers: origin, body: { id: team.id } });
      assert(off.status === 200 && off.body.backup.enabled === false, `off ${off.status}`);
      assert(remote.length === before, 'turning off touched the destination');
      const status = await call(`/api/team/backup?id=${team.id}`, { cookie: alice });
      assert(status.body.backup.enabled === false, JSON.stringify(status.body));
    });
  } finally {
    global.fetch = realFetch;
  }

  console.log(`\n${fail ? `FAIL — ${fail}` : `PASS — ${pass}`} (${pass + fail} checks)`);
  if (fail) process.exit(1);
})().catch((error) => { console.error(error); process.exit(1); });
