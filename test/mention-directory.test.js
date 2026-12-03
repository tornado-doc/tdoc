// "@" offers the people you work with first: the doc's own people, your
// teammates, then whoever you recently tagged or answered (Julie, 2026-10-12).

const { loadWorker, makeEnv, req, issue } = require('./helpers/worker-harness.js');

let pass = 0, fail = 0;
async function t(n, fn) {
  try { await fn(); console.log(`  ✓ ${n}`); pass++; } catch (e) { console.log(`  ✗ ${n}\n    ${e && e.message ? e.message : e}`); fail++; }
}
function assert(c, m) { if (!c) throw new Error(m || 'assertion failed'); }

(async () => {
  const mod = await loadWorker();
  const worker = mod.default;
  const env = makeEnv(mod.CommentsStore);
  const call = async (path, opts) => {
    const r = await worker.fetch(req(path, opts), env, {});
    let body = null; try { body = await r.json(); } catch {}
    return { status: r.status, body };
  };
  const origin = { Origin: 'https://tdoc.dev' };
  console.log('mention directory');
  const alice = await issue(worker, env, 'alice');
  const bob = await issue(worker, env, 'bob');
  const carol = await issue(worker, env, 'carol');
  const made = await call('/api/teams', { method: 'POST', cookie: alice.cookie, headers: origin, body: { name: 'Acme', invites: ['bob'] } });
  const token = made.body.team.invite_url.split('/').pop();
  await call('/api/team/join', { method: 'POST', cookie: bob.cookie, headers: origin, body: { token } });
  const pub = { visibility: 'public', commenting: 'signed_in', history_visibility: 'public', allowed_users: [] };
  await call('/api/upload', { method: 'POST', token: alice.token, body: { slug: 'plan', version: 1, html: '<p>hello</p>', meta: { access: pub } } });
  await call('/api/upload', { method: 'POST', token: alice.token, body: { slug: 'notes', version: 1, html: '<p>notes</p>', meta: { access: pub } } });
  await call('/api/team/move', { method: 'POST', cookie: alice.cookie, headers: origin, body: { team: made.body.team.id, slugs: ['plan'] } });

  await t('on a team doc, teammates are offered and labelled', async () => {
    const r = await call('/api/mentions?slug=plan', { cookie: alice.cookie });
    assert(r.status === 200, `status ${r.status}`);
    const b = r.body.users.find((u) => u.login === 'bob');
    assert(b && b.tags.includes('teammate'), JSON.stringify(r.body.users));
    assert(!r.body.users.some((u) => u.login === 'alice'), 'offered yourself');
  });

  await t('someone you tagged comes back as recent on your next doc, after your teammates', async () => {
    const posted = await call('/api/comments', { method: 'POST', cookie: alice.cookie, headers: origin, body: { slug: 'notes', version: 1, text: 'thoughts @carol?', anchor: { kind: 'text', text: 'notes' } } });
    assert(posted.status === 200, `comment ${posted.status} ${JSON.stringify(posted.body)}`);
    const r = await call('/api/mentions?slug=plan', { cookie: alice.cookie });
    const logins = r.body.users.map((u) => u.login);
    const c = r.body.users.find((u) => u.login === 'carol');
    assert(c && c.tags.includes('recent'), JSON.stringify(r.body.users));
    assert(logins.indexOf('bob') < logins.indexOf('carol'), `teammate should come first: ${logins}`);
  });

  await t('the person you tagged sees you as recent too (from their inbox)', async () => {
    const r = await call('/api/mentions?slug=notes', { cookie: carol.cookie });
    const a = r.body.users.find((u) => u.login === 'alice');
    assert(a && a.tags.includes('doc'), JSON.stringify(r.body.users));
  });

  await t('an agent that replied is not offered as a person, and answering it records no contact', async () => {
    const posted = await call('/api/comments', { method: 'POST', cookie: carol.cookie, headers: origin, body: { slug: 'notes', version: 1, text: 'unclear', anchor: { kind: 'text', text: 'notes' } } });
    assert(posted.status === 200, `comment ${posted.status}`);
    const agent = await call('/api/agent/reply', { method: 'POST', token: alice.token, body: { slug: 'notes', parent_id: posted.body.id, text: 'Rewrote it.', status: 'applied', applied_in: 1, agent_login: 'claude' } });
    assert(agent.status === 200, `agent reply ${agent.status} ${JSON.stringify(agent.body)}`);
    // Answering the agent's reply is what used to save "claude" as a contact.
    const answered = await call('/api/comments', { method: 'POST', cookie: alice.cookie, headers: origin, body: { slug: 'notes', version: 1, text: 'thanks', parent_id: agent.body.id } });
    assert(answered.status === 200, `reply ${answered.status} ${JSON.stringify(answered.body)}`);
    for (const [who, slug] of [[alice, 'notes'], [alice, 'plan'], [carol, 'notes']]) {
      const r = await call(`/api/mentions?slug=${slug}`, { cookie: who.cookie });
      assert(r.status === 200, `status ${r.status}`);
      assert(!r.body.users.some((u) => u.login === 'claude' || u.login === 'tdoc'), `agent offered on ${slug}: ${JSON.stringify(r.body.users)}`);
    }
    // People keep their place: carol (in the doc) is still offered to alice.
    const r = await call('/api/mentions?slug=notes', { cookie: alice.cookie });
    assert(r.body.users.some((u) => u.login === 'carol'), JSON.stringify(r.body.users));
  });

  // A deleted account is not offered: not from the doc's threads, the invite
  // list or your recent contacts, not before the 30-day sweep and not after,
  // and not because you answered or named it since. Its login is offered
  // again only as someone else's (a record stamped with another account that
  // still stands, or an invite made after the deletion).
  {
    const env2 = makeEnv(mod.CommentsStore, { TDOC_EMAIL_ALIAS_SECRET: 'alias-secret' });
    const ctx = { waitUntil() {}, passThroughOnException() {} };
    const call2 = async (path, opts) => {
      const r = await worker.fetch(req(path, opts), env2, ctx);
      let body = null; try { body = await r.json(); } catch {}
      return { status: r.status, body };
    };
    const owner = await issue(worker, env2, 'owner');
    const writer = await issue(worker, env2, 'writer');
    const tagged = await issue(worker, env2, 'tagged');
    const guest = await issue(worker, env2, 'guest');
    const mate = await issue(worker, env2, 'mate');
    const stays = await issue(worker, env2, 'stays');
    const setName = async (who, name) => {
      const r = await call2('/api/me/name', { method: 'POST', cookie: who.cookie, headers: origin, body: { name } });
      assert(r.status === 200, `name ${r.status} ${JSON.stringify(r.body)}`);
    };
    await setName(writer, 'Old Writer');
    await setName(mate, 'Old Mate');
    const team = await call2('/api/teams', { method: 'POST', cookie: owner.cookie, headers: origin, body: { name: 'Crew' } });
    assert(team.status === 200, `team ${team.status} ${JSON.stringify(team.body)}`);
    const joinTeam = async (who) => {
      const r = await call2('/api/team/join', { method: 'POST', cookie: who.cookie, headers: origin, body: { token: team.body.team.invite_url.split('/').pop() } });
      assert(r.status === 200, `join ${r.status} ${JSON.stringify(r.body)}`);
    };
    await joinTeam(mate);
    const access = { visibility: 'public', commenting: 'signed_in', history_visibility: 'public', allowed_users: ['guest'] };
    const upload = (slug, acc = access) => call2('/api/upload', { method: 'POST', token: owner.token, body: { slug, version: 1, html: '<p>x</p>', meta: { access: acc } } });
    for (const slug of ['gone-doc', 'gone-other']) assert((await upload(slug)).status === 200, `upload ${slug}`);
    const post = async (who, slug, text, parent_id) => {
      const r = await call2('/api/comments', { method: 'POST', cookie: who.cookie, headers: origin, body: { slug, version: 1, text, ...(parent_id ? { parent_id } : { anchor: null }) } });
      assert(r.status === 200, `comment ${r.status} ${JSON.stringify(r.body)}`);
      return r.body;
    };
    const thread = await post(writer, 'gone-doc', 'hi @owner');
    await post(stays, 'gone-doc', 'me too');
    await post(owner, 'gone-other', 'see @tagged');
    const directory = async () => {
      const r = await call2('/api/mentions?slug=gone-doc', { cookie: owner.cookie });
      assert(r.status === 200, `mentions ${r.status}`);
      return r.body.users;
    };
    const offered = async () => (await directory()).map((u) => u.login);
    const before = await offered();
    for (const login of ['writer', 'tagged', 'guest', 'mate', 'stays']) assert(before.includes(login), `${login} not offered before: ${before}`);
    for (const [who, login] of [[writer, 'writer'], [tagged, 'tagged'], [guest, 'guest'], [mate, 'mate']]) {
      const r = await call2('/api/me/account/delete', { method: 'POST', cookie: who.cookie, headers: origin, body: { confirm: login } });
      assert(r.status === 200, `delete ${login}: ${r.status} ${JSON.stringify(r.body)}`);
    }
    const deleted = ['writer', 'tagged', 'guest', 'mate'];

    await t('a deleted account is not offered, at once (thread author, recent contact, invitee, teammate)', async () => {
      const now = await offered();
      for (const login of deleted) assert(!now.includes(login), `${login} still offered: ${now}`);
      assert(now.includes('stays'), `a live account lost: ${now}`);
    });

    await t('answering a deleted account\'s thread does not offer it again', async () => {
      await post(owner, 'gone-doc', 'thanks', thread.id);
      const now = await offered();
      assert(!now.includes('writer'), `writer offered after a reply to its thread: ${now}`);
    });

    await t('naming a deleted login on a public doc does not offer it again', async () => {
      await post(owner, 'gone-other', 'ping @tagged @guest');
      const now = await offered();
      assert(!now.includes('tagged') && !now.includes('guest'), `offered after being named: ${now}`);
    });

    await t('nor after the sweep, where contacts and inboxes still name it', async () => {
      const DAY = 24 * 60 * 60 * 1000;
      for (const d of [1, 31, 32]) await worker.scheduled({ scheduledTime: Date.now() + d * DAY, cron: '23 * * * *' }, env2, ctx);
      const now = await offered();
      for (const login of deleted) assert(!now.includes(login), `${login} offered after the sweep: ${now}`);
      assert(now.includes('stays'), `a live account lost: ${now}`);
    });

    await t('an invite from before the deletion is not offered; one made after it is', async () => {
      // Put back as it was before the deletion (the sweep took it out).
      const m = JSON.parse(await env2.META.get('meta:gone-doc'));
      m.access.allowed_users = ['guest'];
      m.invited_at = { ...(m.invited_at || {}), guest: '2020-01-01T00:00:00.000Z' };
      await env2.META.put('meta:gone-doc', JSON.stringify(m), { metadata: env2.META.metadata.get('meta:gone-doc') });
      assert(!(await offered()).includes('guest'), 'an invite from before the deletion is offered');
      m.invited_at.guest = new Date(Date.now() + 1000).toISOString();
      await env2.META.put('meta:gone-doc', JSON.stringify(m), { metadata: env2.META.metadata.get('meta:gone-doc') });
      const now = await directory();
      const g = now.find((u) => u.login === 'guest');
      assert(g && g.tags.includes('invited'), `a re-invite is not offered: ${JSON.stringify(now)}`);
    });

    await t('a publish cannot backdate an invite: its dates are the server\'s, and both invitees are offered', async () => {
      const old = '2000-01-01T00:00:00.000Z';
      const from = Date.now();
      const acc = { ...access, allowed_users: ['guest', 'nobody-here'] };
      const r = await call2('/api/upload', { method: 'POST', token: owner.token, body: { slug: 'backdated', version: 1, html: '<p>x</p>', meta: { access: acc, invited_at: { guest: old, 'nobody-here': old } } } });
      assert(r.status === 200, `upload ${r.status} ${JSON.stringify(r.body)}`);
      const stored = JSON.parse(await env2.META.get('meta:backdated')).invited_at || {};
      for (const x of ['guest', 'nobody-here']) assert(Date.parse(stored[x]) >= from, `${x} dated ${stored[x]}`);
      const now = (await call2('/api/mentions?slug=backdated', { cookie: owner.cookie })).body.users.map((u) => u.login);
      assert(now.includes('guest') && now.includes('nobody-here'), `not both offered: ${now}`);
      // A second publish of the same list, backdating again, keeps the dates it has.
      const again = await call2('/api/upload', { method: 'POST', token: owner.token, body: { slug: 'backdated', version: 2, html: '<p>y</p>', meta: { access: acc, invited_at: { guest: old, 'nobody-here': old } } } });
      assert(again.status === 200, `upload ${again.status} ${JSON.stringify(again.body)}`);
      const kept = JSON.parse(await env2.META.get('meta:backdated')).invited_at || {};
      assert(JSON.stringify(kept) === JSON.stringify(stored), `dates changed: ${JSON.stringify(kept)} vs ${JSON.stringify(stored)}`);
    });

    await t('an invite\'s date stays the same across publishes that leave it on the list', async () => {
      const acc = { ...access, allowed_users: ['stays'] };
      assert((await upload('kept-dates', acc)).status === 200, 'upload');
      const first = JSON.parse(await env2.META.get('meta:kept-dates')).invited_at.stays;
      assert(first, 'no date');
      await new Promise((r) => setTimeout(r, 5));
      // A publisher that sends no dates (or the ones it was shown) keeps it.
      const old = '2000-01-01T00:00:00.000Z';
      for (const extra of [{}, { meta: { access: acc, invited_at: { stays: old } } }, { access_patch: { allowed_users_add: ['newcomer'] }, meta: { invited_at: { stays: old, newcomer: old } } }]) {
        const r = await call2('/api/upload', { method: 'POST', token: owner.token, body: { slug: 'kept-dates', version: 2, html: '<p>y</p>', meta: { access: acc }, ...extra } });
        assert(r.status === 200, `upload ${r.status} ${JSON.stringify(r.body)}`);
      }
      const at = JSON.parse(await env2.META.get('meta:kept-dates')).invited_at;
      assert(at.stays === first, `date moved: ${at.stays} vs ${first}`);
      assert(Date.parse(at.newcomer) > Date.parse(first), `newcomer ${at.newcomer}`);
    });

    await t('a teammate holding a deleted login with another account is offered, under the new account\'s name', async () => {
      const again = await issue(worker, env2, 'mate');
      assert(again.account_id !== mate.account_id, 'same account');
      await setName(again, 'New Mate');
      await joinTeam(again);
      const now = await directory();
      const m = now.find((u) => u.login === 'mate');
      assert(m && m.tags.includes('teammate'), `the new teammate is not offered: ${JSON.stringify(now)}`);
      assert(m.name === 'New Mate', `name ${m.name}`);
    });

    await t('the login\'s new holder is offered once they tag you, under the new account\'s name', async () => {
      const again = await issue(worker, env2, 'writer');
      await post(again, 'gone-other', 'back, @owner');
      const now = await directory();
      const w = now.find((u) => u.login === 'writer');
      assert(w, `the new holder is not offered: ${JSON.stringify(now)}`);
      assert(w.name !== 'Old Writer', `the old account's name: ${w.name}`);
      assert(!now.some((u) => u.login === 'tagged'), `tagged offered: ${JSON.stringify(now)}`);
    });

    await t('a check that cannot be read offers nobody it could not check, and says so', async () => {
      const get = env2.META.get.bind(env2.META);
      const isTomb = (k) => String(k).startsWith('account-deleted-identity:');
      env2.META.get = async (key, ...rest) => {
        if (Array.isArray(key) ? key.some(isTomb) : isTomb(key)) throw new Error('kv down');
        return get(key, ...rest);
      };
      const warn = console.warn;
      const warned = [];
      console.warn = (line) => { warned.push(String(line)); };
      const realNow = Date.now;
      // Past the minute an isolate keeps what it read.
      Date.now = () => realNow() + 10 * 60 * 1000;
      try {
        const now = await offered();
        assert(!now.includes('stays') && !now.includes('writer'), `offered without a check: ${now}`);
        const w = warned.map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((x) => x && x.type === 'tdoc_deleted_check_unreadable');
        assert(w && w.surface === 'mentions' && w.count > 0, `no warning: ${warned}`);
        assert(!/stays|writer|owner/.test(JSON.stringify(w)), 'the warning names someone');
      } finally { Date.now = realNow; console.warn = warn; env2.META.get = get; }
    });
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
