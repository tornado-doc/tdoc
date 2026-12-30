// /open-source-ai-docs, /vs-notion-ai, /ai-document-editor,
// /claude-code-docs and /mcp-document-tool are landing docs like /privacy:
// pages for people searching "open source AI docs", "AI document editor",
// "Claude Code docs" or "MCP document tool", or comparing tdoc with Notion AI. Each must answer 200 with its own doc (not the neutral
// fallback), carry its own title, description and canonical, ship with the
// other site pages, and make only claims the rest of the repo backs.
const fs = require('fs');
const path = require('path');
const { loadWorker, makeEnv, req } = require('./helpers/worker-harness');

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); console.log(`  ✓ ${name}`); pass++; } catch (error) { console.log(`  ✗ ${name}\n    ${error.message}`); fail++; } }
function assert(value, message) { if (!value) throw new Error(message); }

const root = path.join(__dirname, '..');
const worker = fs.readFileSync(path.join(root, 'worker', 'worker.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server', 'server.js'), 'utf8');
const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'publish-landing.yml'), 'utf8');
const migrate = fs.readFileSync(path.join(root, 'worker', 'migrate-public-to-link.mjs'), 'utf8');
const license = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');

const PAGES = [
  { slug: 'tdoc-open-source-ai-docs', route: '/open-source-ai-docs', constName: 'OSS_AI_DOCS_SLUG', h1: 'Open-source AI docs' },
  { slug: 'tdoc-vs-notion-ai', route: '/vs-notion-ai', constName: 'VS_NOTION_AI_SLUG', h1: 'tdoc vs Notion AI and Google Docs' },
  { slug: 'tdoc-ai-document-editor', route: '/ai-document-editor', constName: 'AI_DOC_EDITOR_SLUG', h1: 'Open-source AI document editor' },
  { slug: 'tdoc-claude-code-docs', route: '/claude-code-docs', constName: 'CLAUDE_CODE_DOCS_SLUG', h1: 'Docs from Claude Code' },
  { slug: 'tdoc-mcp-document-tool', route: '/mcp-document-tool', constName: 'MCP_DOC_TOOL_SLUG', h1: 'tdoc&#8217;s MCP server' },
];
const byRoute = (route) => PAGES.find((p) => p.route === route);
for (const page of PAGES) {
  const dir = path.join(root, 'landing', page.slug);
  page.dir = dir;
  page.meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  page.latest = page.meta.versions[page.meta.versions.length - 1].n;
  page.html = fs.readFileSync(path.join(dir, `v${page.latest}`, 'index.html'), 'utf8');
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const metaContent = (html, key) => {
  const m = html.match(new RegExp(`<meta\\s+(?:name|property)="${key}"\\s+content="([^"]*)"`, 'i'));
  return m ? m[1] : null;
};

(async () => {
  console.log(`Search landing pages (${PAGES.map((p) => p.route).join(', ')})`);

  for (const page of PAGES) {
    await t(`${page.route}: no author JavaScript`, () => {
      assert(!/<script\b/i.test(page.html), 'contains a script tag');
      assert(!/\son[a-z]+\s*=\s*["']/i.test(page.html), 'contains an inline event handler');
    });

    await t(`${page.route}: shared landing-doc route, hosted and local, and it ships`, () => {
      assert(new RegExp(`const ${page.constName} = '${page.slug}'`).test(worker), `${page.constName} missing`);
      assert(new RegExp(`\\[${page.constName}\\]: '${esc(page.route)}'`).test(worker), 'not in SITE_PATHS (canonical, sitemap, robots)');
      assert(new RegExp(`if \\(p === '${esc(page.route)}'[\\s\\S]*?landingResponse\\(env, req, ${page.constName}\\)`).test(worker), 'does not use landingResponse');
      assert(new RegExp(`SITE_PAGE_ALIASES = \\{[^}]*'${esc(page.route)}': '${page.slug}'`).test(server), 'local alias missing');
      assert(server.includes(`'${page.slug}'`) && /SITE_PAGE_SLUGS = new Set\([^)]*/.exec(server)[0].includes(page.slug), 'local SITE_PAGE_SLUGS missing');
      assert(new RegExp(`upload ${page.slug}\\s+landing/${page.slug} 1`).test(workflow), 'publish-landing does not ship it');
      assert(/SITE_PUBLIC_SLUGS = \[[^\]]*/.exec(migrate)[0].includes(`'${page.slug}'`), 'migration would flip it off Public');
    });

    await t(`${page.route}: GET returns 200 and serves its own doc`, async () => {
      const mod = await loadWorker();
      const env = makeEnv(mod.CommentsStore);
      await env.META.put(`meta:${page.slug}`, JSON.stringify({
        ...page.meta,
        access: { visibility: 'public', history_visibility: 'owner', commenting: 'off', allowed_users: [] },
      }));
      for (const v of page.meta.versions) {
        await env.DOCS.put(`docs/${page.slug}/v${v.n}/index.html`, fs.readFileSync(path.join(page.dir, `v${v.n}`, 'index.html'), 'utf8'));
      }
      const res = await mod.default.fetch(req(page.route), env, {});
      assert(res.status === 200, `GET ${page.route}: ${res.status}`);
      const outer = await res.text();
      assert(outer.includes(`"slug":"${page.slug}"`), 'served the fallback, not the doc');
      const frame = await mod.default.fetch(req(`/d/${page.slug}/v/${page.latest}/frame`, { dest: 'iframe' }), env, {});
      assert(frame.status === 200, `frame: ${frame.status}`);
      assert((await frame.text()).includes(`<h1>${page.h1}</h1>`), 'heading missing');
    });

    await t(`${page.route}: title, description, canonical and share tags`, () => {
      assert(/<title>[^<]*tdoc[^<]*<\/title>/.test(page.html), 'title does not name tdoc');
      assert(page.meta.title && page.meta.title.includes('tdoc'), 'meta.json title does not name tdoc');
      const desc = metaContent(page.html, 'description');
      assert(desc && desc.length >= 80 && desc.length <= 160, `description missing or badly sized (${desc && desc.length})`);
      assert(new RegExp(`rel="canonical" href="https://tdoc\\.dev${esc(page.route)}"`).test(page.html), 'canonical missing');
      assert(metaContent(page.html, 'og:url') === `https://tdoc.dev${page.route}`, 'og:url');
      for (const k of ['og:title', 'og:description', 'twitter:title', 'twitter:description']) assert(metaContent(page.html, k), `missing ${k}`);
      assert((page.html.match(/<h1[^>]*>/g) || []).length === 1, 'expected exactly one h1');
      assert(/class="back" href="\/"/.test(page.html), 'back link missing');
      assert(page.html.includes('href="https://github.com/tornado-doc/tdoc"'), 'no GitHub link');
    });

    await t(`${page.route}: claims match the repo (AGPL, not MIT; no live co-editing yet)`, () => {
      assert(/GNU AFFERO GENERAL PUBLIC LICENSE/.test(license), 'LICENSE changed; recheck the page');
      assert(/AGPL/.test(page.html), 'does not name the AGPL');
      assert(!/\bMIT\b|Apache/.test(page.html), 'names a licence tdoc no longer uses');
      assert(!/Tornado: AI Native Docs/.test(page.html), 'old brand title');
    });
  }

  await t('the two pages link to each other', () => {
    assert(PAGES[0].html.includes('href="/vs-notion-ai"'), '/open-source-ai-docs does not link /vs-notion-ai');
    assert(PAGES[1].html.includes('href="/open-source-ai-docs"'), '/vs-notion-ai does not link /open-source-ai-docs');
  });

  // The keyword pages (#1132 follow-up) link to each other and to the first
  // two, and the first two link back, so search and readers can walk them.
  await t('every search page links to every other one', () => {
    for (const page of PAGES) {
      for (const other of PAGES) {
        if (other === page) continue;
        assert(page.html.includes(`href="${other.route}"`), `${page.route} does not link ${other.route}`);
      }
    }
  });

  await t('the homepage footer links every search page', () => {
    const lmeta = JSON.parse(fs.readFileSync(path.join(root, 'landing', 'tornado-doc', 'meta.json'), 'utf8'));
    const lv = lmeta.versions[lmeta.versions.length - 1].n;
    const home = fs.readFileSync(path.join(root, 'landing', 'tornado-doc', `v${lv}`, 'index.html'), 'utf8');
    const footer = (home.match(/<footer>[\s\S]*?<\/footer>/) || [''])[0];
    for (const page of PAGES) assert(footer.includes(`href="${page.route}"`), `footer has no ${page.route} link`);
  });

  await t('the search pages use no dashes as punctuation (homepage house style)', () => {
    for (const page of PAGES) {
      const text = page.html.replace(/<head>[\s\S]*?<\/head>/, '').replace(/<[^>]+>/g, ' ');
      const hits = text.match(/[\u2013\u2014]|\s-\s|&mdash;|&ndash;|&#821[12];/g) || [];
      assert(hits.length === 0, `${page.route}: ${hits.length} dash(es) in visible copy`);
      const head = page.html.match(/<head>[\s\S]*?<\/head>/)[0];
      assert(!/[\u2013\u2014]|&mdash;|&ndash;/.test(head), `${page.route}: dash in the head`);
    }
  });

  await t('/ai-document-editor: PDF import, limits and what tdoc lacks match the repo', () => {
    const html = byRoute('/ai-document-editor').html;
    const tdocNew = fs.readFileSync(path.join(root, 'bin', 'tdoc-new'), 'utf8');
    assert(html.includes('--from-pdf') && /--from-pdf\)/.test(tdocNew), 'tdoc-new --from-pdf missing from the page or the CLI');
    assert(html.includes('--pages') && /--pages\)/.test(tdocNew), '--pages');
    assert(/up to 300 pages/.test(tdocNew) && /Up to 300 pages/.test(html), 'PDF page limit out of step with tdoc-new');
    assert(/most 2 MB/.test(tdocNew) && /2 MB per version/.test(html), 'PDF size limit out of step with tdoc-new');
    // Stable ids on every block are behind a dev flag (stableBlockIdsAllowed);
    // the page may only claim them for charts, images, tables and sections.
    assert(!/Each block of a doc carries a stable id/.test(html), 'claims stable ids on every block');
    assert(/--from-csv/.test(tdocNew) && /--from-xlsx/.test(tdocNew) && /CSV, TSV or Excel/.test(html), 'sheet import claim');
    assert(/data-tdoc-slide/.test(fs.readFileSync(path.join(root, 'SKILL.md'), 'utf8')), 'slides claim: SKILL.md no longer has slides');
    assert(/no live co-editing/.test(html) && /no track-changes view/.test(html), 'hides what tdoc lacks');
    // docs/USAGE.md says inline accept/reject suggestions are not offered yet,
    // and propose_edits is dev mode only: the page must not promise them.
    assert(!/accept or reject|accept\/reject|propose_edits/i.test(html), 'promises suggestions that are not generally available');
    assert(/open-source AI document editor/i.test(html), 'missing the target phrase');
  });

  await t('/claude-code-docs: install commands are the ones /llms.txt gives', () => {
    const html = byRoute('/claude-code-docs').html.replace(/&amp;/g, '&');
    for (const cmd of [
      'claude plugin install tdoc-cloud --marketplace tornado-doc/tdoc',
      'claude mcp add --transport http tdoc https://tdoc.dev/mcp',
      '/plugin marketplace add tornado-doc/tdoc',
      '/plugin install tdoc@tornado-tdoc',
      'codex plugin marketplace add tornado-doc/tdoc && codex plugin add tdoc@tornado-tdoc',
      'codex mcp add tdoc --url https://tdoc.dev/mcp',
      'set up https://tdoc.dev/SKILL.md',
    ]) {
      assert(html.includes(cmd), `page lacks ${cmd}`);
      assert(worker.includes(cmd), `worker no longer documents ${cmd}; update /claude-code-docs`);
    }
    const skill = fs.readFileSync(path.join(root, 'SKILL.md'), 'utf8');
    for (const cmd of ['new', 'publish', 'pull', 'edit', 'list']) {
      assert(html.includes(`/tdoc ${cmd}`), `page lacks /tdoc ${cmd}`);
      assert(new RegExp(`### \`/tdoc ${cmd}\\b`).test(skill), `SKILL.md has no /tdoc ${cmd}`);
    }
    for (const app of ['Codex', 'Cursor', 'ChatGPT', 'Gemini CLI', 'get_comments', 'reply_to_comment', 'tdoc-daemon']) {
      assert(html.includes(app), `does not mention ${app}`);
    }
  });

  await t('/mcp-document-tool: the tool table is exactly the tools everyone gets', () => {
    const html = byRoute('/mcp-document-tool').html;
    const block = worker.slice(worker.indexOf('const MCP_TOOLS = {'));
    const body = block.slice(0, block.indexOf('\n};\n'));
    const tools = [...body.matchAll(/^  ([a-z_]+): \{\n([\s\S]*?)^  \},?$/gm)].map((m) => ({ name: m[1], dev: /^\s*devMode: true,/m.test(m[2]) }));
    assert(tools.length >= 10, `parsed only ${tools.length} MCP tools`);
    const table = (html.match(/<h2>The tools<\/h2>[\s\S]*?<\/table>/) || [''])[0];
    const listed = new Set([...table.matchAll(/<tr><td>(.*?)<\/td>/g)].flatMap((m) => [...m[1].matchAll(/<code>([a-z_]+)<\/code>/g)].map((c) => c[1])));
    for (const tool of tools) {
      if (tool.dev) assert(!listed.has(tool.name), `${tool.name} is dev mode only; do not list it`);
      else assert(listed.has(tool.name), `${tool.name} is missing from the tool table`);
    }
    for (const name of listed) assert(tools.some((tool) => tool.name === name), `${name} is not an MCP tool`);
    for (const prompt of ['write_doc', 'revise_from_comments']) {
      assert(html.includes(prompt) && new RegExp(`^  ${prompt}: \\{`, 'm').test(worker), `prompt ${prompt}`);
    }
    assert(html.includes('<code>https://tdoc.dev/mcp</code>') && html.includes('<code>https://tdoc.dev/mcp/server-card</code>'), 'connect URL / server card');
    // The Vercel target serves no /mcp: self-hosting the server means Cloudflare.
    assert(!/Vercel/.test(html), '/mcp-document-tool implies the MCP server runs on Vercel');
    assert(/timeout_seconds: \{ type: 'integer', minimum: 1, maximum: 25 \}/.test(worker) && /up to 25 seconds/.test(html), 'wait_for_comments timeout out of step');
  });

  await t('/open-source-ai-docs names the apps and how they connect', () => {
    const html = PAGES[0].html;
    for (const name of ['Claude Code', 'Codex', 'ChatGPT', 'Cursor', 'MCP', 'https://tdoc.dev/mcp', 'self-host', 'version', 'comment']) {
      assert(html.toLowerCase().includes(name.toLowerCase()), `does not mention ${name}`);
    }
    assert(/open-source AI document editor/.test(html), 'missing the target phrase');
  });

  await t('/vs-notion-ai is honest about what tdoc lacks', () => {
    const html = PAGES[1].html;
    assert(/Live co-editing<\/td><td>Not yet/.test(html), 'comparison table hides that tdoc has no live co-editing');
    assert(/Where Notion and Google Docs are better/.test(html), 'no section on where the others win');
    // The homepage compare table says the same thing; keep them agreeing.
    const lmeta = JSON.parse(fs.readFileSync(path.join(root, 'landing', 'tornado-doc', 'meta.json'), 'utf8'));
    const lv = lmeta.versions[lmeta.versions.length - 1].n;
    const home = fs.readFileSync(path.join(root, 'landing', 'tornado-doc', `v${lv}`, 'index.html'), 'utf8');
    assert(/<td class="lbl">Live co-editing<\/td>\s*<td class="us"[^>]*><span class="part">[^]*?Coming soon/.test(home), 'homepage now claims live co-editing; update /vs-notion-ai');
  });

  // The pages are only worth having if search can see them. A new slug
  // uploaded without an access block becomes "anyone with the link":
  // X-Robots-Tag noindex and left out of the sitemap. These read the REAL
  // meta.json files and the REAL workflow payload, not seeded access.
  const SITE_DOCS = [...PAGES.map((p) => p.slug), 'tdoc-privacy', 'tdoc-pricing', 'tdoc-templates', 'tdoc-start'];
  const realMeta = (slug) => JSON.parse(fs.readFileSync(path.join(root, 'landing', slug, 'meta.json'), 'utf8'));

  await t('every site page meta.json declares Public access', () => {
    for (const slug of SITE_DOCS) {
      const a = realMeta(slug).access;
      assert(a && a.visibility === 'public', `${slug}: access.visibility is ${a && a.visibility}`);
      assert(Array.isArray(a.allowed_users), `${slug}: allowed_users missing`);
    }
    for (const page of PAGES) assert(page.meta.access.commenting === 'off', `${page.slug}: commenting should be off`);
  });

  // The payload exactly as publish-landing.yml builds it (its own jq filter).
  const { execFileSync } = require('child_process');
  const filter = (workflow.match(/--argjson widgets "\$widgets" \\\s*\n\s*('[\s\S]*?') > payload\.json/) || [])[1];
  let hasJq = true;
  try { execFileSync('jq', ['--version'], { stdio: 'ignore' }); } catch { hasJq = false; }
  const payloadFor = (slug) => {
    const dir = path.join(root, 'landing', slug);
    const meta = realMeta(slug);
    const ver = 1;
    if (hasJq) {
      const out = execFileSync('jq', ['-n', '--arg', 'slug', slug, '--argjson', 'version', String(ver),
        '--rawfile', 'html', path.join(dir, `v${ver}`, 'index.html'), '--slurpfile', 'meta', path.join(dir, 'meta.json'),
        '--argjson', 'widgets', '{}', filter.slice(1, -1)], { encoding: 'utf8' });
      return JSON.parse(out);
    }
    // No jq here: mirror the filter (CI has jq and runs the real one).
    return { slug, version: ver, html: fs.readFileSync(path.join(dir, `v${ver}`, 'index.html'), 'utf8'), meta, replace: true,
      ...(meta.access && meta.access.visibility ? { access_patch: { visibility: meta.access.visibility } } : {}) };
  };

  await t('publish-landing payload makes new pages Public and widens an existing unlisted one', async () => {
    assert(filter, 'could not find the jq payload filter in publish-landing.yml');
    const mod = await loadWorker();
    const TOKEN = 'provider-upload-token';
    const env = makeEnv(mod.CommentsStore, { TDOC_UPLOAD_TOKEN: TOKEN });
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('{}', { status: 404 });
    try {
      const upload = async (body) => {
        const r = await mod.default.fetch(req('/api/upload', { method: 'POST', token: TOKEN, body }), env, {});
        return { status: r.status, text: await r.text() };
      };
      // /privacy as it is live today: first shipped with no access block.
      const { access: _drop, ...bare } = realMeta('tdoc-privacy');
      const first = await upload({ slug: 'tdoc-privacy', version: 1, html: '<h1>Privacy policy</h1>', meta: bare, replace: true });
      assert(first.status === 200, `seed privacy ${first.status} ${first.text}`);
      assert(JSON.parse(env.META.map.get('meta:tdoc-privacy')).access.visibility === 'unlisted', 'precondition: unlisted');
      // meta.access alone may not widen an existing doc...
      const metaOnly = { ...payloadFor('tdoc-privacy') };
      delete metaOnly.access_patch;
      await upload(metaOnly);
      assert(JSON.parse(env.META.map.get('meta:tdoc-privacy')).access.visibility === 'unlisted', 'meta.access widened an existing doc; the access_patch is no longer needed?');
      // ...the workflow payload does.
      for (const slug of ['tdoc-privacy', ...PAGES.map((p) => p.slug)]) {
        const p = payloadFor(slug);
        assert(p.access_patch && p.access_patch.visibility === 'public', `${slug}: payload has no access_patch`);
        const r = await upload(p);
        assert(r.status === 200, `${slug} upload ${r.status} ${r.text}`);
        assert(JSON.parse(env.META.map.get(`meta:${slug}`)).access.visibility === 'public', `${slug} not Public after the deploy upload`);
      }
      for (const page of PAGES) {
        const res = await mod.default.fetch(req(page.route), env, {});
        assert(res.status === 200, `${page.route} ${res.status}`);
        assert(!/noindex/i.test(res.headers.get('x-robots-tag') || ''), `${page.route} is noindex`);
        assert(!/name="robots" content="noindex/.test(await res.text()), `${page.route} has a noindex meta`);
      }
      const sitemap = await (await mod.default.fetch(req('/sitemap.xml'), env, {})).text();
      for (const loc of ['/privacy', ...PAGES.map((p) => p.route)]) {
        assert(sitemap.includes(`<loc>https://tdoc.dev${loc}</loc>`), `sitemap misses ${loc}`);
      }
    } finally { globalThis.fetch = realFetch; }
  });

  console.log(`\n${pass} passed, ${fail} failed.`);
  process.exit(fail ? 1 : 0);
})();
