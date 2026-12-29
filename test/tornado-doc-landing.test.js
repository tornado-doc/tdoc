// tornado-doc landing page (#127) — the doc served at tdoc.dev/.
// Covers the page itself (content + SEO head + CSP-safety) and the worker
// route that makes it the homepage.
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function ok(n) { console.log(`  ✓ ${n}`); pass++; }
function bad(n, e) { console.log(`  ✗ ${n}\n    ${e}`); fail++; }
function t(n, fn) { try { fn(); ok(n); } catch (e) { bad(n, e.message); } }
function assert(c, m) { if (!c) throw new Error(m || 'assertion failed'); }

const root = path.join(__dirname, '..');
const meta = JSON.parse(fs.readFileSync(path.join(root, 'landing', 'tornado-doc', 'meta.json'), 'utf8'));
// Read the LATEST version, not v1. `/` serves meta.versions[last], so pinning
// this to v1 would keep asserting an archived version while the homepage
// silently drifted. Older versions stay on disk on purpose: comments are
// anchored to them, and a reader can flip back.
const latest = meta.versions[meta.versions.length - 1].n;
const html = fs.readFileSync(path.join(root, 'landing', 'tornado-doc', `v${latest}`, 'index.html'), 'utf8');
const worker = fs.readFileSync(path.join(root, 'worker', 'worker.js'), 'utf8');

// Exact-href extraction — not html.includes(url), which CodeQL flags as
// incomplete URL-substring sanitization (js/incomplete-url-substring-sanitization).
const hrefs = [];
{
  const re = /\bhref="([^"]*)"/g;
  let m;
  while ((m = re.exec(html))) hrefs.push(m[1]);
}
const metaContent = (key) => {
  const re = new RegExp(`<meta\\s+(?:name|property)="${key}"\\s+content="([^"]*)"`, 'i');
  const m = html.match(re);
  return m ? m[1] : null;
};

console.log('tornado-doc landing (#127)');

t('is a tdoc-shaped page', () => {
  // .wrap is one of the overlay's ARTICLE_ROOT_SEL roots — comment anchoring
  // resolves against it, so losing it silently degrades commenting.
  assert(html.includes('<div class="wrap">'), 'missing .wrap content root');
  assert(/<meta name="viewport"/.test(html), 'missing viewport');
  assert(/body\s*\{[^}]*background:\s*#fff/.test(html), 'missing body background');
});

t('runs no author JavaScript', () => {
  // Published docs run under a nonce-only CSP (cspHeader) — author <script>,
  // inline handlers, and javascript: URLs never execute. A page that needs
  // them would look fine locally in a plain file:// preview and be broken
  // live, so assert the page never depends on them.
  assert(!/<script\b/i.test(html), 'page contains a <script> tag; CSP will not run it');
  assert(!/\son[a-z]+\s*=\s*["']/i.test(html), 'page contains an inline event handler');
  assert(!hrefs.some((h) => /^javascript:/i.test(h)), 'page contains a javascript: URL');
});

t('hero shows a real doc, no iframe or author script', () => {
  // The hero used to carry a CSS mock of the product. It is now a screenshot
  // of a real published doc that links to it. An iframe of the real doc does
  // not work here: the homepage runs in a sandboxed frame, so a nested doc's
  // shell script is blocked by CORS from the null origin.
  assert(/<a class="hd-real" href="\/d\/[a-z0-9-]+">[\s\S]{0,400}?<img /.test(html), 'the real-doc screenshot link is missing');
  assert(!/<div class="hd" style/.test(html), 'the old CSS mock demo is back');
  assert(!/<iframe/i.test(html), 'the page frames an iframe');
  assert(!/<script\b/i.test(html), 'a published tdoc runs no author script');
  // The old CSS-sprite glider workaround must stay gone from the host.
  assert(!/<g class="glider"/.test(html), 'CSS-sprite glider group still present');
  assert(!/@keyframes\s+glide/.test(html), 'host CSS still has the sprite @keyframes glide');
});

t('has a live sample sheet, not a picture of one, and lists Sheets in Features', () => {
  // The reader draws <table data-tdoc-sheet> as a spreadsheet (search,
  // filter, sort, comment on a cell); the viewer loads only for a page that
  // holds one, so the rest of the homepage pays nothing for it.
  const at = html.indexOf('<section id="sheets">');
  assert(at !== -1, 'no #sheets section');
  const section = html.slice(at, html.indexOf('</section>', at));
  assert(/<p class="eyebrow">Sheets<\/p>/.test(section) && /<h2>[^<]+<\/h2>/.test(section), 'section follows the page\'s eyebrow + h2 pattern');
  const table = (section.match(/<table data-tdoc-sheet data-name="[^"]+">[\s\S]*?<\/table>/) || [])[0];
  assert(table, 'the section holds a sheet table');
  const ths = table.match(/<th [^>]*>/g) || [];
  assert(ths.length >= 5 && ths.every((th) => /data-key="c\d+"/.test(th) && /data-type="(text|number|date|tags|checkbox|url)"/.test(th)), 'typed headers with stable keys');
  assert(['text', 'number', 'date', 'tags'].every((type) => ths.some((th) => th.includes(`data-type="${type}"`))), 'shows several column types');
  assert(/data-palette="[^"]*Shipped:green/.test(table), 'a tag palette');
  const rows = table.match(/<tr data-row="r\d+">/g) || [];
  assert(rows.length >= 20, `enough rows to search, filter and sort: ${rows.length}`);
  assert(!/<img\b/i.test(section), 'not a screenshot');
  assert(/<p class="sm-label">04 \/ Sheets<\/p>[\s\S]{0,600}href="#sheets"/.test(html), 'the Features list has a Sheets card that points at the live sheet');
});

t('carries the SEO head', () => {
  assert(/<title>[^<]*(tdoc|Tornado)[^<]*<\/title>/i.test(html), 'title does not name the product');
  // Upper bound is Google's snippet truncation (~160 chars) — a longer one is
  // not wrong, it just gets cut mid-sentence in results.
  const desc = metaContent('description');
  assert(desc && desc.length >= 80 && desc.length <= 165, `meta description missing or badly sized (${desc && desc.length})`);
  assert(hrefs.some((h) => h === 'https://tdoc.dev/'), 'missing canonical href https://tdoc.dev/');
  assert(/rel="canonical"/.test(html), 'missing rel=canonical');
});

t('carries share-card tags', () => {
  for (const k of ['og:type', 'og:url', 'og:title', 'og:description', 'og:image']) {
    assert(metaContent(k), `missing ${k}`);
  }
  assert(metaContent('og:url') === 'https://tdoc.dev/', `og:url was ${metaContent('og:url')}`);
  assert(metaContent('twitter:card'), 'missing twitter:card');
});

t('names tdoc and tornado-doc', () => {
  // Exactly one h1, carrying the value proposition. The brand sits in the
  // wordmark and <title>; an h1 that is only the product name wastes the
  // strongest heading on a word nobody searches for yet.
  const h1s = html.match(/<h1[^>]*>/g) || [];
  assert(h1s.length === 1, `expected exactly 1 <h1>, found ${h1s.length}`);
  assert(/tdoc/.test(html), 'does not mention tdoc');
  assert(html.includes('tornado-doc'), 'does not mention tornado-doc');
  assert(!html.includes('Tornado Dog'), 'old Tornado Dog name still present');
  // The product is tdoc. "Tornado" is the org, kept only as JSON-LD
  // alternateName; a title that says Tornado is a title nobody searches.
  const homeTitle = (worker.match(/const HOME_SEO_TITLE = '([^']+)';/) || [])[1];
  assert(homeTitle && /^tdoc\b/.test(homeTitle) && /open-source AI docs/i.test(homeTitle), `HOME_SEO_TITLE was ${homeTitle}`);
  assert(meta.title === homeTitle, `meta title was ${meta.title}, not HOME_SEO_TITLE`);
  assert(!/Tornado: AI Native Docs/.test(html), 'old Tornado title still in the page head');
  assert(meta.slug === 'tornado-doc', `meta slug was ${meta.slug}`);
  // Hero mark is Julie's square stroke, not the old filled tornado path.
  assert(/class="brand-mark"[^>]*viewBox="0 0 436 436"/.test(html), 'brand-mark is not the square stroke');
  assert(!/viewBox="201\.2 205\.2 597\.6 597\.6"/.test(html), 'old filled tornado mark still in landing');
  assert(/<svg class="brand-mark"[^>]*aria-hidden="true"/.test(html),
    'the decorative logo beside the wordmark must not offer visual expansion');
});

t('head says what people search for: open-source AI docs, tdoc, the agents', () => {
  const homeTitle = (worker.match(/const HOME_SEO_TITLE = '([^']+)';/) || [])[1];
  const homeDesc = (worker.match(/const HOME_SEO_DESCRIPTION = '([^']+)';/) || [])[1];
  assert(/<title>([^<]*)<\/title>/.exec(html)[1] === homeTitle, 'page <title> is not HOME_SEO_TITLE');
  assert(metaContent('og:title') === homeTitle && metaContent('twitter:title') === homeTitle, 'og/twitter title differ from HOME_SEO_TITLE');
  assert(metaContent('description') === homeDesc, 'meta description is not HOME_SEO_DESCRIPTION');
  assert(/^Open-source AI docs/.test(homeDesc), `description does not lead with the keyword: ${homeDesc}`);
  for (const app of ['Claude Code', 'Codex', 'ChatGPT', 'Cursor']) assert(homeDesc.includes(app), `description does not name ${app}`);
});

t('a visible line calls tdoc an open-source AI document editor and links to GitHub', () => {
  const m = html.match(/<div class="ns-host">\s*<span>([^]*?)<\/span>/);
  assert(m, 'self-host line missing');
  assert(/open-source AI document editor/.test(m[1]), 'self-host line does not say open-source AI document editor');
  assert(m[1].includes('href="https://github.com/tornado-doc/tdoc"'), 'self-host line does not link GitHub');
  assert(m[1].includes('href="/open-source-ai-docs"'), 'self-host line does not link /open-source-ai-docs');
});

t('links to the search landing pages', () => {
  assert(/<footer>[\s\S]*href="\/open-source-ai-docs"[\s\S]*<\/footer>/.test(html), 'footer has no /open-source-ai-docs link');
  assert(/<footer>[\s\S]*href="\/vs-notion-ai"[\s\S]*<\/footer>/.test(html), 'footer has no /vs-notion-ai link');
  const compare = html.slice(html.indexOf('<p class="eyebrow">Compare</p>'), html.indexOf('<div class="tablewrap">'));
  assert(compare.includes('href="/vs-notion-ai"'), 'compare section does not link the full comparison');
});

t('the closing CTA is the same prompt card, not a button', () => {
  const end = html.slice(html.indexOf('FINAL CTA'), html.indexOf('<footer'));
  assert(/<div class="pick pick-end">/.test(end), 'the closing CTA has no prompt card');
  assert(/<code id="pick-prompt-end">set up https:\/\/tdoc\.dev\/SKILL\.md<\/code><button type="button" class="pick-promptcopy" data-tdoc-copy="#pick-prompt-end"/.test(end), 'the closing card has no prompt with Copy');
  const sends = [...end.matchAll(/data-tdoc-send="([a-z]+)" data-tdoc-send-text="#pick-prompt-end"/g)].map((m) => m[1]);
  assert(sends.join(' ') === 'claudecode claudeai codex chatgpt cursor grok', `closing quick send: ${sends.join(' ')}`);
  assert(!/Create a free doc|Get started|browse the looks|btn-primary/.test(end), 'the closing CTA still has the old button');
});

t('site pages keep the comment cursor; links and buttons still point', () => {
  const probe = fs.readFileSync(path.join(__dirname, '..', 'server', 'frame-probe.js'), 'utf8');
  assert(!/data-tdoc-site\]\[data-tdoc-interaction-mode="comment"\] body \*\{cursor:auto/.test(probe), 'site pages hide the comment cursor again');
  assert(/data-tdoc-site\]\[data-tdoc-interaction-mode="comment"\] button/.test(probe), 'site-page buttons lost their pointer');
});

t('links to the GitHub repo and install path', () => {
  assert(hrefs.some((h) => h === 'https://github.com/tornado-doc/tdoc'), 'missing GitHub repo href');
  // v40: the primary CTA opens onboarding. It used to point at ONBOARDING.md,
  // which dropped a non-technical visitor into a raw markdown file on GitHub
  // as their first experience of the product. `/start` upgrades in place —
  // the modal intercepts the click, and with scripting off the href still
  // serves the same steps as a page.
  assert(hrefs.some((h) => h === '/start'), 'primary CTA no longer opens onboarding');
  assert(!hrefs.some((h) => /github\.com\/.+\/blob\//.test(h)),
    'a CTA points at a raw GitHub file; that is a repo, not an onboarding');
});

t('has an entry to the feedback tool in a section of its own', () => {
  // Feedback on your own app is a second way in; the homepage says so in
  // its usual section head, and links to /feedback (the bookmark page).
  assert(hrefs.includes('/feedback'), 'no link to /feedback');
  assert(/<p class="eyebrow">Feedback<\/p>\s*<h2>[^<]+<\/h2>\s*<p>[^]*?href="\/feedback"/.test(html), 'the /feedback link is not in a section head');
  // Both ways in: the bookmark and the SDK (one script line on your site).
  assert(/<p class="eyebrow">Feedback<\/p>\s*<h2>[^<]+<\/h2>\s*<p>[^<]*SDK[^]*?href="\/feedback#sdk"/.test(html), 'the Feedback section does not offer the SDK');
  const footer = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));
  assert(footer.includes('<a href="/feedback#sdk">Feedback SDK</a>'), 'the footer has no Feedback SDK link');
});

t('phone rules override the headline, and no redundant Star pill in the doc', () => {
  // Desktop is `h1.tagline { font-size:56px }` (specificity 0,1,1). A
  // `@media { .tagline { font-size:38px } }` rule never wins, so the headline
  // wrapped to three lines at 375px. The phone override must target
  // `h1.tagline`.
  const phone = html.match(/@media \(max-width:640px\)\s*\{([\s\S]*?)\n    \}/);
  assert(phone, 'missing @media (max-width:640px)');
  assert(/h1\.tagline\s*\{[^}]*font-size:\s*\d+px/.test(phone[1]),
    '640px breakpoint must set h1.tagline font-size, not just .tagline');
  // v43: one CTA, and the GitHub star moved to the top bar. There is no second
  // pill to share the row, so the phone CTA is a single full-width 1fr track.
  assert(/\.cta\s*\{[^}]*grid-template-columns:\s*1fr(\s|;|\})/.test(phone[1]),
    '640px .cta must be a single 1fr track now that the hero has one CTA');
  // v28: loop stayed 3 col (98px, one word per line), proof-wall stayed 3 col
  // (164px), feature cards 2/3 col. All must become one column with the CTA.
  assert(/\.loop,\s*\.sm-grid,\s*\.proof-wall\s*\{[^}]*grid-template-columns:\s*1fr/.test(phone[1])
      || (/\.loop\s*\{[^}]*grid-template-columns:\s*1fr/.test(phone[1])
        && /\.sm-grid\s*\{[^}]*grid-template-columns:\s*1fr/.test(phone[1])
        && /\.proof-wall\s*\{[^}]*grid-template-columns:\s*1fr/.test(phone[1])),
    '640px breakpoint must restack .loop, .sm-grid and .proof-wall to 1fr');
  // v43: the GitHub star is neither a hero CTA nor a pill in the doc body.
  // The published overlay top bar already renders a GitHub button for the
  // landing (cfg.isLanding in overlay.js), so an oversized "Star on GitHub"
  // pill in the page is redundant (issue: "Should only have one CTA. Non
  // technical should not open GitHub"). The repo link survives in the footer.
  assert(!/class="btn btn-ghost"/.test(html),
    'the GitHub Star must not be a page CTA');
  assert(!/class="tb-star"/.test(html),
    'no Star pill in the doc; the overlay top bar carries GitHub for the landing');
  assert(/github\.com\/tornado-doc\/tdoc/.test(html),
    'the repo link should still appear on the page (footer)');
  // The single primary CTA still wraps its label in one .btn-in child and
  // locks its pill height, so the used marks cannot stretch the row.
  assert(/\.btn-in\s*\{[^}]*display:\s*inline-flex/.test(html),
    'CTA contents must sit in one .btn-in child');
  assert(/\.btn\s*\{[^}]*height:\s*52px/.test(html),
    'CTA pills must lock height:52px');
  assert(/\.btn\s*\{[^}]*white-space:\s*nowrap/.test(html),
    'CTA pills must nowrap');
  // Same class of bug as the .tagline vs h1.tagline miss: an earlier 640px
  // size is a no-op if a later 840px block also sets h1.tagline. The last
  // media query that sets h1.tagline must be 640.
  const mediaH1 = [...html.matchAll(/@media \(max-width:(\d+)px\)\s*\{([\s\S]*?)\n    \}/g)]
    .filter((m) => /h1\.tagline\s*\{[^}]*font-size:/.test(m[2]));
  const last = mediaH1[mediaH1.length - 1];
  assert(last && last[1] === '640',
    `last h1.tagline media query is ${last && last[1]}px; 640 must come last so phones do not inherit the 840px size`);
});

t('loop step 2 svg is well-formed', () => {
  // v30 closed the step-2 svg after "fix them all", then left two <rect>s
  // and a second </svg> in the markup. Browsers drop the orphans, so the
  // card still drew, but the file was 2 opens / 3 closes. Count tags
  // inside the second .step-viz only.
  const vizs = [...html.matchAll(/<div class="step-viz">([\s\S]*?)<\/div>/g)].map((m) => m[1]);
  assert(vizs.length === 3, `expected 3 step-viz, found ${vizs.length}`);
  const opens = (vizs[1].match(/<svg\b/g) || []).length;
  const closes = (vizs[1].match(/<\/svg>/g) || []).length;
  assert(opens === closes, `step 2 svg open/close mismatch (${opens} vs ${closes}); leftover orphan markup`);
  assert(!/<rect[\s\S]*<\/svg>\s*$/.test(vizs[1].trim()) || opens === closes,
    'step 2 still has markup after the svg closed');
});

t('demos commentable artifacts', () => {
  // The page doubles as the artifact demo (#127): an <svg> and a <pre> are
  // both in the overlay's COMMENTABLE set, so a visitor can comment on them.
  // The overlay's COMMENTABLE set is img, svg, canvas, video, pre, figure,
  // section, aside, blockquote, table, details. The page must carry more than
  // one kind, so a visitor can try commenting on a picture AND on a block.
  const kinds = ['svg', 'img', 'table', 'figure', 'blockquote', 'aside'].filter((k) => new RegExp(`<${k}[\\s>]`).test(html));
  assert(kinds.includes('svg'), 'missing svg artifact');
  assert(kinds.length >= 3, `only ${kinds.length} commentable artifact kinds (${kinds.join(', ')}), expected 3+`);
  assert(/role="img"[^>]*aria-label="|aria-label="[^"]+"[^>]*role="img"/.test(html), 'svg has no aria-label');
});


t('has a compare table that admits a loss', () => {
  // A comparison where the author wins every row reads as an ad and costs more
  // trust than it buys. At least one row must put a competitor ahead.
  assert(/<table/.test(html), 'missing compare table');
  const rows = html.match(/<tr>[\s\S]*?<\/tr>/g) || [];
  // The invariant is that at least one row does NOT favour tdoc, not that we
  // lose outright. A `part` cell ("Coming soon") is equally honest: the reader
  // sees a row we do not win, which is what makes the other rows believable.
  const lost = rows.filter((r) => {
    const ours = r.match(/<td [^>]*class="us"[^>]*>[\s\S]*?<\/td>/);
    return !!ours && /class="(no|part)"/.test(ours[0]);
  });
  assert(lost.length >= 1, 'every compare row favours tdoc — keep at least one row we do not win');
});

t('uses no dashes as punctuation', () => {
  // House style for this page: no em dash, en dash, or " - " as a connector.
  // Checked against visible text only, so hyphenated words and CSS/SVG values
  // (stroke-width, viewBox coords, -apple-system) are not false positives.
  const text = html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ');
  const hits = text.match(/[–—]|\s-\s|&mdash;|&ndash;/g) || [];
  assert(hits.length === 0, `${hits.length} dash(es) in visible copy: ${[...new Set(hits)].join(' ')}`);
});

t('carries no unfinished placeholder content', () => {
  // The social-proof quotes and trusted-by logos must be real. This fails
  // while any NEEDS-REAL-DATA marker is left in the page, so a version
  // carrying invented testimonials cannot reach `/`.
  const markers = (html.match(/NEEDS-REAL-DATA/g) || []).length;
  assert(markers === 0, `${markers} NEEDS-REAL-DATA marker(s) left in the page`);

  // v37 filled the six quote slots. Visible PLACEHOLDER copy is no longer
  // allowed on the latest version — that was the publish blocker.
  const visible = html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ');
  const drafts = (visible.match(/PLACEHOLDER/gi) || []).length;
  assert(drafts === 0, `${drafts} visible PLACEHOLDER line(s) on the latest version`);

  // The social-proof wall was removed; the OpenTag trusted-by leftovers must
  // stay gone regardless.
  assert(!/Coinbase|ByteDance|GUAZI/i.test(visible), 'OpenTag trusted-by leftovers still visible');
  // The hero connect card: one sentence, the setup prompt,
  // one row of quick connect.
  assert(/Send your agent this prompt to get started\.[\s\S]*set up https:\/\/tdoc\.dev\/SKILL\.md[\s\S]*Quick connect/.test(visible), 'the hero connect card is not sentence, prompt, quick connect');
});

t('names the apps it runs in, each linked to its connect step', () => {
  // Newcomers went to claude.ai and ChatGPT because the page showed those
  // marks and said nothing to install, when tdoc ran only in Claude Code and
  // Codex. The remote MCP server (/mcp) now puts it in those chats, so the
  // page names them, and each mark is a link to that app's connect step.
  const visible = html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ');
  const hero = visible.slice(visible.indexOf('Send your agent this prompt'), visible.indexOf('Set up in a minute'));
  // The connect card is the hero's one action: no second "Create a free doc" above it.
  assert(!/Create a free doc/.test(visible.slice(0, visible.indexOf('Send your agent this prompt'))), 'the hero still has a Create a free doc button');
  for (const app of ['Claude', 'Chat', 'Code', 'Cursor', 'ChatGPT', 'Grok', 'VS Code', 'Gemini CLI', 'Grok Bot', 'Raft']) assert(hero.includes(app), `the hero picker does not name ${app}`);
  assert(!/Not yet in the/.test(visible), 'the page still says the chats are unsupported');
  // No "What's an agent?" line under the card (removed on request, 2026-11-02).
  assert(!/What's an agent\?/.test(visible), 'the agent definition line is back');
  // The hero card: the setup prompt with Copy, four quick-connect buttons
  // and More, every app in a popover of its own (the HTML popover attribute,
  // so it works with no script). Each popover's way in works from the
  // sandboxed frame (an https link or a line to copy).
  // The picker ends where the hero demo starts (its tabs are radios too).
  const pickStart = html.indexOf('<div class="pick" id="get-started">');
  const pickEnd = [html.indexOf('<!-- tdoc demo'), html.indexOf('<div class="hd-show"')].filter((i) => i > pickStart).sort((a, b) => a - b)[0];
  const pick = html.slice(pickStart, pickEnd);
  assert(/<code id="pick-prompt">set up https:\/\/tdoc\.dev\/SKILL\.md<\/code><button type="button" class="pick-promptcopy" data-tdoc-copy="#pick-prompt"/.test(pick), 'the setup prompt has no Copy');
  const quick = pick.slice(pick.indexOf('class="pick-quick"'), pick.indexOf('<div class="pick-pop'));
  // Claude Code (desktop app), Codex, Cursor, Claude.ai and ChatGPT hand the prompt to the app (data-tdoc-send, the shell builds the link).
  const quickApps = [...quick.matchAll(/popovertarget="pick-pop-([a-z]+)"/g)].map((m) => m[1]);
  assert(quickApps.join(' ') === 'grokbot raft more', `quick connect popovers: ${quickApps.join(' ')}`);
  const sends = [...quick.matchAll(/data-tdoc-send="([a-z]+)" data-tdoc-send-text="#pick-prompt"/g)].map((m) => m[1]);
  assert(sends.join(' ') === 'claudecode claudeai codex chatgpt cursor grok', `quick send: ${sends.join(' ')}`);
  assert(!/href="(codex|cursor|claude):/.test(pick), 'the page carries an app link itself');
  // No by-hand backups for the quick-send apps: the fallback is copying the prompt.
  assert(!/by hand/.test(pick), 'More still has by-hand backups');
  // More holds only the two apps with neither a quick send nor a bot: VS Code and Gemini CLI.
  const moreBody = pick.slice(pick.indexOf('id="pick-pop-more"'), pick.indexOf('<div class="pick-pop pick-p-raft"'));
  // VS Code opens its own install link straight away (no popover); Gemini CLI needs commands, so it has one.
  assert(/<a class="pick-pill" href="https:\/\/vscode\.dev\/redirect\/mcp\/install\?[^"]+" target="_blank" rel="noopener">[\s\S]*?<span>VS Code<\/span>/.test(moreBody) && !/pick-pop-vscode/.test(pick), 'VS Code is not a direct link');
  const moreApps = [...moreBody.matchAll(/class="pick-pill" popovertarget="pick-pop-([a-z]+)"/g)].map((m) => m[1]);
  assert(moreApps.join(' ') === 'gemini', `More: ${moreApps.join(' ')}`);
  assert(!/type="radio"|pick-panel|pick-cost/.test(pick), 'the old picker parts are back');
  const apps = ['grokbot', 'raft', ...moreApps];
  // One row grouped by brand: Claude and ChatGPT (Code, Chat), Cursor, Grok (Grok, Grok Bot), Raft, More.
  const brands = [...quick.matchAll(/<button type="button" class="pick-pill pick-brand"[^>]*>[\s\S]*?<span>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert(brands.join(' ') === 'Claude ChatGPT Grok', `brand groups: ${brands.join(' ')}`);
  const menus = [...quick.matchAll(/<div class="pick-menu">([\s\S]*?)<\/div><\/div>/g)].map((m) => [...m[1].matchAll(/(?:data-tdoc-send|popovertarget)="(?:pick-pop-)?([a-z]+)"/g)].map((x) => x[1]).join('+'));
  assert(menus.join(' ') === 'claudecode+claudeai codex+chatgpt grok+grokbot', `brand menus: ${menus.join(' ')}`);
  assert(/\.pick-grp:hover \.pick-menu, \.pick-grp:focus-within \.pick-menu \{ display:flex; \}/.test(html), 'brand menus do not open on hover and focus');
  assert(/\.pick-quick:has\(\.pick-grp:hover\) \.pick-grp:not\(:hover\) \.pick-menu \{ display:none; \}/.test(html), 'two brand menus can be open at once');
  // One short line under the buttons: ask for a missing app.
  assert(/Don't see your app\? <a href="https:\/\/github\.com\/tornado-doc\/tdoc\/issues\/new"/.test(pick) && !/Add a webhook|Paste the prompt there/.test(pick), 'the line under the buttons is not the short ask-for-an-app line');
  assert(/set up https:\/\/tdoc\.dev\/SKILL\.md/.test(pick.slice(pick.indexOf('id="pick-pop-raft"'))) && !/Register App/.test(pick), 'Raft popover should give only the SKILL.md prompt');
  const popOf = (app) => {
    const i = pick.indexOf(`<div class="pick-pop pick-p-${app}" id="pick-pop-${app}" popover>`);
    assert(i >= 0, `${app}: no popover`);
    const j = pick.indexOf('<div class="pick-pop pick-p-', i + 1);
    return pick.slice(i, j < 0 ? undefined : j);
  };
  for (const app of apps) {
    const body = popOf(app);
    assert(body.includes(`popovertarget="pick-pop-${app}" popovertargetaction="hide"`), `${app}: no close button`);
    assert(/class="pick-go" href="https:\/\//.test(body) || /data-tdoc-copy=/.test(body), `${app} popover has no way in`);
    assert(!/href="(cursor|vscode):/.test(body), `${app} popover links a custom scheme the frame cannot open`);
  }
  // Every command a popover offers is a row of plugins/README.md's install
  // table, the one place commands change.
  const readme = fs.readFileSync(path.join(root, 'plugins', 'README.md'), 'utf8');
  const table = readme.slice(readme.indexOf('## Install tdoc in your AI app'), readme.indexOf('\n---'));
  const known = new Set([...table.matchAll(/`([^`]+)`/g)].map((m) => m[1]));
  for (const id of ['pick-gemini']) {
    const m = pick.match(new RegExp(`<code id="${id}">([^<]+)</code>`));
    assert(m, `no ${id}`);
    const cmd = m[1].replace(/&amp;/g, '&');
    assert(known.has(cmd), `${id} is not in plugins/README.md: ${cmd}`);
  }
  assert(!/#i-(google|cloudflare)"|Berkeley|tlogo-img|class="marquee"/.test(pick), 'the picker shows company logos');
  assert(!/Nothing to install, no account, no key/.test(visible), 'the false no-setup promise is back');
  const setup = html.slice(html.indexOf('<!-- ══ ONE PASTE ══'), html.indexOf('<!-- ══ FEATURES'));
  // Setup shows every app the picker offers, each with its own mark: Claude
  // Code is Claude's, not a generic terminal (ST1125, 2026-10-29).
  const tiles = [...setup.matchAll(/class="apptile[^"]*" role="img" aria-label="([^"]+)"/g)].map((m) => m[1]);
  assert(tiles.join('|') === 'Claude|ChatGPT|Grok|Cursor|VS Code|Claude Code|Codex|Gemini CLI|Grok Bot|Raft', `setup tiles: ${tiles.join('|')}`);
  assert(/aria-label="Claude Code"[^>]*>[\s\S]*?#i-claude"/.test(setup), 'Claude Code does not show the Claude mark');
  assert(!/#i-terminal"|#i-code"/.test(setup + pick), 'a generic terminal or code icon stands in for an app');
  assert(/sign in once/i.test(setup), 'setup does not say you sign in once');
});

console.log('tdoc.dev / route');

t('homepage renders the landing doc, not a hardcoded page', () => {
  assert(/const LANDING_SLUG = 'tornado-doc'/.test(worker), 'missing LANDING_SLUG');
  const route = worker.match(/if \(p === '\/' && \(method === 'GET' \|\| method === 'HEAD'\)\) \{[\s\S]*?\n    \}/);
  assert(route, '/ no longer has a GET/HEAD route');
  assert(/return landingResponse\(env, req\)/.test(route[0]), '/ no longer routes through landingResponse');
  // `?notice=…` is a toast for someone bounced here from /me or an unknown
  // path. The landing doc has nowhere to render it, so that one request
  // keeps the neutral page rather than swallowing the message.
  assert(/if \(notice\) return neutralLandingResponse\(env, notice\)/.test(route[0]),
    'a bounce notice no longer reaches the visitor');
});

t('homepage fails safe to the neutral page', () => {
  const fn = worker.match(/async function landingResponse[\s\S]*?\n}\n/);
  assert(fn, 'landingResponse not found');
  const body = fn[0];
  // Three ways the doc can be unavailable — unpublished, gated, or throwing.
  // All three must degrade to neutralLandingResponse(env), never a 404 or a sign-in
  // wall. env is load-bearing: the React boot payload reads GITHUB_CLIENT_ID to
  // decide whether to offer sign-in, so dropping it silently hides the button.
  assert(/if \(!latest\) return neutralLandingResponse\(env\)/.test(body), 'no fallback when the doc is unpublished');
  assert(/res\.ok \? res\.response : neutralLandingResponse\(env\)/.test(body), 'no fallback when access is denied');
  assert(/catch \{\s*return neutralLandingResponse\(env\);/.test(body), 'no fallback when lookup throws');
  assert(/meta\.versions\.length - 1\]/.test(body), 'does not resolve the LATEST version');
});

t('doc view and homepage share one render path', () => {
  // Regression guard: the /d/ route used to inline the whole render. If it
  // grows a second copy, the homepage and doc pages drift on access/CSP.
  assert(/async function serveDocVersion\(env, req, slug, version(, \w+)?(, \{[^)]*\})?\)/.test(worker), 'missing serveDocVersion');
  // One shared render call site: EVERYTHING (homepage included) renders as the
  // cross-origin shell — the overlay path is deleted. Access/CSP/version wiring
  // cannot drift because there is exactly one render.
  const occurrences = (worker.match(/\brender\(raw,/g) || []).length;
  assert(occurrences === 1, `render(raw, ...) called ${occurrences} times; expected exactly 1 shared call site`);
  assert(/const render = shellDocumentWorker;/.test(worker),
    'render must be the shell unconditionally (overlay path deleted)');
});

t('homepage bar is site chrome, not a document toolbar', () => {
  // `/` is the site, not a doc someone published. Printing the storage slug
  // ("tornado-doc") and the version it happens to be on tells a first-time
  // visitor they are reading somebody else's document. The /d/ route keeps
  // both — same render path, one flag. Share / Copy / Duplicate and the
  // document title are document chrome; `/` keeps GitHub + sign-in + theme.
  const fn = worker.match(/async function landingResponse[\s\S]*?\n}\n/);
  assert(fn, 'landingResponse not found');
  // `slug` rather than LANDING_SLUG: /start renders through the same helper
  // (see landingResponse's default), and both are site chrome, not a doc.
  assert(/serveDocVersion\(env, req, slug, Number\(latest\), true\)/.test(fn[0]),
    'homepage no longer marks the render as the landing page');
  assert(/isLanding: !!isLanding/.test(worker), 'bootCfg no longer carries isLanding');

  const topBar = fs.readFileSync(path.join(root, 'shell', 'src', 'top-bar.jsx'), 'utf8');
  const toolbar = fs.readFileSync(path.join(root, 'shell', 'src', 'document', 'document-toolbar.jsx'), 'utf8');
  const documentShell = fs.readFileSync(path.join(root, 'shell', 'src', 'document-shell.jsx'), 'utf8');
  assert(topBar.includes('tdoc-bar-mark') && /tdoc_logo\.svg/.test(topBar),
    'the tdoc logo must remain in the shared top bar');
  assert(toolbar.includes('if (config.isLanding) return null'),
    'homepage must hide document breadcrumbs');
  assert(toolbar.includes('export function LandingActions') && /href="https:\/\/github\.com\/tornado-doc\/tdoc"/.test(toolbar),
    'homepage bar must expose the GitHub action');
  // The landing entry is the GitHub mark plus the live star count, not a
  // generic link glyph (it read as a share control after the React migration).
  assert(/className="tdoc-github-btn"/.test(toolbar) && /viewBox="0 0 16 16"/.test(toolbar),
    'homepage bar must draw the GitHub mark itself');
  assert(/className="tdoc-gh-stars"/.test(toolbar) && /function starCount/.test(toolbar),
    'homepage bar must show the star count beside the mark');
  // The homepage bar: the demo's Ask AI (simulated, demo-agent.js) and
  // GitHub; never the document's Share/Copy/Download actions.
  const landingBar = documentShell.match(/actions=\{config\.isLanding \? <>([\s\S]*?)<\/> : \(/);
  assert(landingBar && /<LandingActions stars=\{config\.stars\} \/>/.test(landingBar[1]),
    'homepage must not receive the document Share/Copy/Download actions');
  assert(landingBar[1].replace(/\s+/g, ' ').trim() === '{askAiAction} <LandingActions stars={config.stars} />',
    `homepage bar carries more than Ask AI + GitHub: ${landingBar[1]}`);
  assert(/demo: !!config\.demoComments/.test(documentShell),
    'homepage shell must wire demoComments into useComments');
  assert(/Type a GitHub @/.test(fs.readFileSync(path.join(root, 'shell', 'src', 'document', 'comment-composer.jsx'), 'utf8')),
    'demo composer placeholder should invite a GitHub @');
  assert(/@email/.test(fs.readFileSync(path.join(root, 'shell', 'src', 'document', 'comment-composer.jsx'), 'utf8')),
    'demo composer placeholder should also show email tagging');
  assert(/elementComment: !config\.isLanding/.test(documentShell),
    'landing must turn off block/artifact hover chrome');
  assert(/var elementComment = true/.test(fs.readFileSync(path.join(root, 'server', 'frame-probe.js'), 'utf8')),
    'frame probe must gate element/block hover');
  assert(/tdoc-demo-chip/.test(fs.readFileSync(path.join(root, 'server', 'chrome.css'), 'utf8')),
    'demo chip style must exist');
});

console.log('tdoc.dev / release payload');

t('bin/tdoc-landing-release writes a clean v1 with no review thread', () => {
  // The working copy keeps every version and the review thread. Publishing
  // that as-is would put a version picker and somebody else's notes on
  // tdoc.dev/. The release script copies only the latest HTML to v1 and
  // writes []. (The demo is a static mock now, so there is no widget island
  // to rewrite or copy.)
  const { execFileSync } = require('child_process');
  const script = path.join(root, 'bin', 'tdoc-landing-release');
  const outDir = path.join(root, '.release', 'tornado-doc');
  execFileSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });

  const ignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  assert(/^\.release\/$/m.test(ignore), '.release/ must be gitignored so the payload cannot be committed by mistake');

  const srcComments = JSON.parse(fs.readFileSync(path.join(root, 'landing', 'tornado-doc', 'comments.json'), 'utf8'));
  assert(Array.isArray(srcComments) && srcComments.length > 0,
    'working copy has no comments to strip; the release script would be a no-op');
  assert(meta.versions.length > 1,
    'working copy is a single version; the vN->v1 collapse would be invisible');

  const relMeta = JSON.parse(fs.readFileSync(path.join(outDir, 'meta.json'), 'utf8'));
  const relComments = JSON.parse(fs.readFileSync(path.join(outDir, 'comments.json'), 'utf8'));
  const relHtml = fs.readFileSync(path.join(outDir, 'v1', 'index.html'), 'utf8');
  assert(relMeta.slug === 'tornado-doc', `release slug was ${relMeta.slug}`);
  assert(relMeta.versions.length === 1 && relMeta.versions[0].n === 1,
    `release meta must advertise only v1, got ${JSON.stringify(relMeta.versions)}`);
  assert(!fs.existsSync(path.join(outDir, 'v2')), 'release payload still has a v2 directory');
  assert(Array.isArray(relComments) && relComments.length === 0,
    `release comments.json must be empty, got ${relComments.length} thread(s)`);
  // The static mock brings its own charts: the payload must not frame an iframe.
  assert(!/<iframe/i.test(relHtml), 'release HTML frames an iframe; the demo is a static mock');
  assert(/class="hd-real"/.test(relHtml), 'release HTML lost the real-doc screenshot');

  // tdoc-publish only attaches comments.json when it is a non-empty array.
  const publish = fs.readFileSync(path.join(root, 'bin', 'tdoc-publish'), 'utf8');
  // The check moved from jq to node when the hosted path dropped its jq
  // dependency (#256); the invariant is the same — attach comments.json only
  // when it is a non-empty array.
  assert(/Array\.isArray\(a\) *&& *a\.length/.test(publish),
    'tdoc-publish must skip empty comments.json so the release payload does not send a dummy list');
});

t('release payload carries the homepage access policy', () => {
  // /api/upload writes meta.access. Without it, tdoc-publish defaults a
  // brand-new access block to unlisted, and whoever publishes the homepage
  // has to remember --visibility public --history owner --commenting off.
  // The payload states the policy so the flags are not load-bearing.
  const { execFileSync } = require('child_process');
  const script = path.join(root, 'bin', 'tdoc-landing-release');
  const outDir = path.join(root, '.release', 'tornado-doc');
  execFileSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });

  const relMeta = JSON.parse(fs.readFileSync(path.join(outDir, 'meta.json'), 'utf8'));
  assert(relMeta.access && typeof relMeta.access === 'object',
    'release meta.json has no access block');
  assert(relMeta.access.visibility === 'public',
    `homepage must be public, got ${relMeta.access.visibility}`);
  assert(relMeta.access.history_visibility === 'owner',
    `homepage history must be owner-only, got ${relMeta.access.history_visibility}`);
  assert(relMeta.access.commenting === 'off',
    `homepage commenting must be off (no KV writes; shell demo is in-memory), got ${relMeta.access.commenting}`);
  assert(Array.isArray(relMeta.access.allowed_users) && relMeta.access.allowed_users.length === 0,
    `homepage allowlist must be empty, got ${JSON.stringify(relMeta.access.allowed_users)}`);

  const publish = fs.readFileSync(path.join(root, 'bin', 'tdoc-publish'), 'utf8');
  // The access block only matters if it is in the upload body.
  // Built by build_payload in node now (#256) rather than jq --slurpfile.
  assert(/meta: JSON\.parse\(fs\.readFileSync\(metaPath/.test(publish),
    'tdoc-publish no longer sends local meta.json, so payload access never reaches /api/upload');
  // --visibility public must merge, not replace. Otherwise the documented
  // publish line would wipe history_visibility / commenting back to defaults.
  // Written in node since #272; the merge semantics are unchanged — an
  // unspecified flag falls back to what the payload already had, and only
  // then to the default. cli.test.js exercises this behaviourally.
  assert(/a\.visibility = vis \|\| a\.visibility \|\| "unlisted"/.test(publish),
    'tdoc-publish access merge no longer keeps unspecified fields from the payload');
  assert(/a\.history_visibility = hist \|\| a\.history_visibility \|\| "owner"/.test(publish),
    'history_visibility no longer merges');

  const workerSrc = fs.readFileSync(path.join(root, 'worker', 'worker.js'), 'utf8');
  assert(/if \(incoming\.access\)/.test(workerSrc) && /incoming\.access = normalizeAccess\(validatedAccess\.access/.test(workerSrc),
    '/api/upload no longer applies incoming.access; the payload policy would be dropped');
  // Shell opens the real sidebar on landing without enabling the API.
  assert(/canComment: !!commentWritesEnabled \|\| !!isLanding/.test(workerSrc),
    'landing must expose canComment for the in-memory demo');
  assert(/demoComments: !!isLanding/.test(workerSrc),
    'landing must set demoComments so the shell skips /api/comments');
});

t('shipping the homepage ships content, not just worker code', () => {
  // deploy-tdoc-dev.yml deploys the Worker. The homepage is a doc in that
  // Worker's KV, so code-only CD leaves tdoc.dev/ on landingHtml()'s neutral
  // fallback while the run goes green — the exact failure that is invisible
  // from CI. A second workflow has to upload the doc.
  const dir = path.join(root, '.github', 'workflows');
  const code = fs.readFileSync(path.join(dir, 'deploy-tdoc-dev.yml'), 'utf8');
  assert(!/api\/upload/.test(code), 'deploy-tdoc-dev.yml now uploads docs; this guard needs rewriting');

  const wf = path.join(dir, 'publish-landing.yml');
  assert(fs.existsSync(wf), 'no workflow publishes the landing doc to tdoc.dev');
  const content = fs.readFileSync(wf, 'utf8');
  assert(/secrets\.TDOC_DEV_UPLOAD_TOKEN/.test(content),
    'publish workflow must authenticate with the tdoc.dev upload token');
  assert(/node bin\/tdoc-landing-release/.test(content),
    'publish workflow must build the release payload, not upload the working copy');
  assert(/https:\/\/tdoc\.dev\/api\/upload/.test(content), 'publish workflow does not POST to /api/upload');
  // #458: each landing doc is one v1 re-shipped in place on every deploy. The
  // worker refuses to rewrite an existing version unless asked in so many
  // words, so a payload without `replace` 409s on every run after the first.
  assert(/replace:\s*true/.test(content),
    'publish workflow must send replace:true, or the homepage can never be republished');
  // The upload can succeed while the page still is not readable (access
  // gate, wrong slug). Green must mean the homepage actually renders.
  assert(/is still serving the neutral fallback/.test(content),
    'publish workflow must fail when tdoc.dev/ falls back to the neutral page');
  assert(/\[\[ "\$home" == \*'"slug":"tornado-doc"'\*/.test(content),
    'homepage verify must use bash [[ ]] on the slug, not echo|grep -q under pipefail');
  // The homepage links to /start. Shipping one without the other leaves that
  // link on the neutral fallback, which reads as "the tour does not exist".
  assert(/upload tdoc-start/.test(content), 'the tutorial is never uploaded to tdoc.dev');
  assert(/"\$tour" == \*'"slug":"tdoc-start"'\*/.test(content),
    'a green run must mean /start renders too, not just the homepage');
  assert(!/echo "\$body" \| grep -q/.test(content),
    'echo|grep -q SIGPIPEs on a 300kB landing page and fails a successful ship');
  // First merge: the live worker does not yet have landingResponse. A
  // push-triggered publish would GET tdoc.dev/ against that old worker
  // and fail the isLanding check. Wait for deploy tdoc.dev instead.
  assert(/workflow_run:/.test(content),
    'publish must wait for the worker deploy, not race it on push');
  assert(/deploy tdoc\.dev/.test(content),
    'publish must trigger off the hosted worker deploy workflow');
  assert(!/^\s+push:/m.test(content),
    'a push trigger races deploy-tdoc-dev.yml on the first merge to main');
  assert(/workflow_run\.head_sha/.test(content),
    'publish must check out the commit the Worker deploy just shipped');
  // First ship 401'd because TDOC_DEV_UPLOAD_TOKEN lived only in GitHub.
  // Token rotation is a manual dispatch input, never the automatic path.
  assert(/sync_upload_token/.test(content),
    'publish workflow must expose a manual token-sync input');
  assert(/github.event_name == 'workflow_dispatch' && inputs.sync_upload_token/.test(content),
    'token sync must be dispatch-only and opt-in');
  assert(/wrangler@4\.90\.1 secret put TDOC_UPLOAD_TOKEN/.test(content),
    'token sync must write TDOC_UPLOAD_TOKEN onto the Worker');
  const autoPath = content.split("if: github.event_name == 'workflow_dispatch' && inputs.sync_upload_token")[0];
  assert(!/secret put TDOC_UPLOAD_TOKEN/.test(autoPath),
    'the automatic workflow_run path must not rotate TDOC_UPLOAD_TOKEN');
});

// The homepage demo's scripted Edit (demo-agent.js DEMO_REWRITES, flag
// demoEditRewrite): its paragraph must still be on the homepage, word for
// word, or the demo silently falls back to the plain reply.
function loadDemoAgent() {
  const src = fs.readFileSync(path.join(root, 'shell/src/document/demo-agent.js'), 'utf8')
    .replace(/^import .*$/m, 'const TDOC_AI = { tdoc_ai: true };')
    .replace(/^export /gm, '');
  // eslint-disable-next-line no-new-func
  return new Function(`${src}\nreturn { DEMO_REWRITES, DEMO_EDIT_REPLY, createDemoBackend };`)();
}
const demoAgent = loadDemoAgent();
const visibleText = (h) => h.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, '')
  .replace(/<[^>]+>/g, ' ').replace(/&#8209;/g, '\u2011').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

t('scripted Edit: the paragraph it rewrites is on the homepage, once, as a plain <p>', () => {
  const script = demoAgent.DEMO_REWRITES['tornado-doc'];
  assert(script, 'no DEMO_REWRITES entry for tornado-doc');
  const plain = html.match(/<p>([^<]*)<\/p>/g).map((p) => p.slice(3, -4).replace(/\s+/g, ' ').trim());
  assert(plain.filter((p) => p === script.before).length === 1, `"${script.before}" is not one plain <p> on v${latest}`);
  assert(visibleText(html).includes('Many people, many agents'), 'the prompt names a heading that is gone');
  assert(script.after.split(/\s+/).length < script.before.split(/\s+/).length, 'the rewrite is not shorter');
  assert(/\b19 words now, down from 28\b/.test(script.reply), `reply: ${script.reply}`);
});

t('scripted Edit: behind demoEditRewrite (off in production, on in PR previews); the probe swaps at once under reduced motion', () => {
  const flags = fs.readFileSync(path.join(root, 'shell/src/feature-flags.js'), 'utf8');
  assert(/demoEditRewrite: Object\.freeze\(\{[^}]*default: true, preview: true/.test(flags), 'flag demoEditRewrite');
  const shell = fs.readFileSync(path.join(root, 'shell/src/document-shell.jsx'), 'utf8');
  assert(/demoAgents && isFeatureOn\('demoEditRewrite'\)\s*\? DEMO_REWRITES\[config\.slug\]/.test(shell), 'the scripted Edit must be demo-only and per landing slug');
  const probe = fs.readFileSync(path.join(root, 'server/frame-probe.js'), 'utf8');
  assert(/d\.type === 'tdoc:demoRewrite'\) runDemoRewrite\(d\)/.test(probe), 'probe handler');
  assert(/prefers-reduced-motion: reduce[\s\S]{0,2000}if \(reduce\) \{ done\(\); return; \}/.test(probe), 'reduced motion must jump to the end state');
});

async function asyncTests() {
  const at = async (n, fn) => { try { await fn(); ok(n); } catch (e) { bad(n, e.message); } };
  const backend = (played) => {
    let list = [{ id: 'c1', text: 'x', replies: [] }];
    const b = demoAgent.createDemoBackend({
      update: (fn) => { list = fn(list); },
      delays: { answer: 1, ack: 5, reply: 10 },
      rewrite: { ...demoAgent.DEMO_REWRITES['tornado-doc'], play: async () => { played.push('play'); return true; }, onDone: (ok2) => played.push(ok2 ? 'done' : 'fail') },
    });
    return { b, list: () => list };
  };
  await at('scripted Edit: the prompt plays the rewrite, then the agent replies with what changed', async () => {
    const played = [];
    const { b, list } = backend(played);
    b.markScripted('c1', demoAgent.DEMO_REWRITES['tornado-doc'].prompt);
    await b.postNotifyHandoff({ comment_ids: ['c1'], recipient: null, instruction: 'Handle 1 comment' });
    await new Promise((r) => setTimeout(r, 60));
    assert(played.join(',') === 'play,done', `played: ${played}`);
    const reply = list()[0].replies[0];
    assert(reply && reply.text === demoAgent.DEMO_REWRITES['tornado-doc'].reply, `reply: ${JSON.stringify(reply)}`);
  });
  await at('scripted Edit: any other instruction gets the plain demo reply and no rewrite', async () => {
    const played = [];
    const { b, list } = backend(played);
    b.markScripted('c1', 'Translate it to French');
    await b.postNotifyHandoff({ comment_ids: ['c1'], recipient: null, instruction: 'Translate it to French' });
    await new Promise((r) => setTimeout(r, 60));
    assert(!played.length, `played: ${played}`);
    assert(list()[0].replies[0]?.text === demoAgent.DEMO_EDIT_REPLY, 'plain demo reply');
  });
}

asyncTests().then(() => {
  console.log(`\n${pass} passed, ${fail} failed.`);
  process.exit(fail ? 1 : 0);
});
