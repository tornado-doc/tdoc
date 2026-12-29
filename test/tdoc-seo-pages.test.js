// /open-source-ai-docs and /vs-notion-ai are landing docs like /privacy:
// pages for people searching "open source AI docs" or comparing tdoc with
// Notion AI. Each must answer 200 with its own doc (not the neutral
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
];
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
  console.log('Search landing pages (/open-source-ai-docs, /vs-notion-ai)');

  for (const page of PAGES) {
    await t(`${page.route}: no author JavaScript`, () => {
      assert(!/<script\b/i.test(page.html), 'contains a script tag');
      assert(!/\son[a-z]+\s*=\s*["']/i.test(page.html), 'contains an inline event handler');
    });

    await t(`${page.route}: shared landing-doc route, hosted and local, and it ships`, () => {
      assert(new RegExp(`const ${page.constName} = '${page.slug}'`).test(worker), `${page.constName} missing`);
      assert(new RegExp(`\\[${page.constName}\\]: '${esc(page.route)}'`).test(worker), 'not in SITE_PATHS (canonical, sitemap, robots)');
      assert(new RegExp(`if \\(p === '${esc(page.route)}'[\\s\\S]*?landingResponse\\(env, req, ${page.constName}\\)`).test(worker), 'does not use landingResponse');
      assert(new RegExp(`if \\(p === '${esc(page.route)}'[\\s\\S]*?Location: \`/d/${page.slug}/v/\\$\\{latest\\}\``).test(server), 'local alias missing');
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

  console.log(`\n${pass} passed, ${fail} failed.`);
  process.exit(fail ? 1 : 0);
})();
