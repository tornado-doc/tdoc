#!/usr/bin/env node
// tdoc local server — anonymous, $0, zero-config.
// Serves docs from ~/tdocs/<slug>/v<N>/index.html. No auth, no GitHub.
// Auth lives entirely in the published Worker. Node 18+, no deps.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { commentId } = require('./comment-id');

function invalidProductAnchorUrl(anchor) {
  if (!anchor || anchor.kind !== 'product') return false;
  if (typeof anchor.url !== 'string') return true;
  try {
    const url = new URL(anchor.url);
    return url.protocol !== 'http:' && url.protocol !== 'https:';
  } catch { return true; }
}


// The server knows which Node is running it; a spawned child may not. When the
// server was started by absolute path — a launchd job, an editor, a desktop
// launcher, nohup from a shell that only loads nvm interactively — PATH can be
// the bare system default, and a version-managed node is not on it. The child
// then reports "node 18+ is not installed" on a machine that has Node 22. Put
// the running interpreter's directory in front of the child's PATH. See #259.
function childEnv() {
  const nodeDir = path.dirname(process.execPath);
  const current = process.env.PATH || '';
  const already = current.split(path.delimiter).includes(nodeDir);
  return already ? process.env : { ...process.env, PATH: `${nodeDir}${path.delimiter}${current}` };
}

const PORT = process.env.TDOC_PORT ? Number(process.env.TDOC_PORT) : 7878;
const ROOT = process.env.TDOC_DIR || path.join(os.homedir(), 'tdocs');
const frameProbeSource = require('./frame-probe-source');
const { sheetsViewerSource, sheetsViewerVersion } = require('./sheets-source');
const { loadSheetEmbed, sheetEmbedViewerSource } = require('./sheet-embed-source');
// Shared shell builder keeps local and production boot markup identical.
const SHELL = require('./shell.js');
const { loadRuntimeAssets } = require('./runtime-assets.js');
const SHELL_RUNTIME = loadRuntimeAssets();
// Slugs that carry the onboarding modal. Product UI, injected under the same
// nonce as the overlay, because a doc's own <script> never runs.
const ONBOARD_SLUGS = new Set(['tornado-doc', 'tdoc-start']);
// The site pages (the worker's SITE_PATHS) and their share card: a designed
// 1200x630 PNG in assets/, drawn from tools/home-card/card.html. Same path and
// alt as worker HOME_CARD_PATH / HOME_CARD_ALT (test/no-drift.test.js).
const SITE_PAGE_SLUGS = new Set(['tornado-doc', 'tdoc-start', 'tdoc-templates', 'tdoc-pricing', 'tdoc-privacy', 'tdoc-open-source-ai-docs', 'tdoc-vs-notion-ai', 'tdoc-ai-document-editor', 'tdoc-claude-code-docs', 'tdoc-mcp-document-tool']);
// Local aliases for the site pages: the hosted path -> the doc behind it
// (worker.js SITE_PATHS). `/` and `/start` have routes of their own.
const SITE_PAGE_ALIASES = {
  '/pricing': 'tdoc-pricing',
  '/privacy': 'tdoc-privacy',
  '/open-source-ai-docs': 'tdoc-open-source-ai-docs',
  '/vs-notion-ai': 'tdoc-vs-notion-ai',
  '/ai-document-editor': 'tdoc-ai-document-editor',
  '/claude-code-docs': 'tdoc-claude-code-docs',
  '/mcp-document-tool': 'tdoc-mcp-document-tool',
};
// The homepage's search title and description: what Google shows for
// tdoc.dev. The product is tdoc; Tornado is the org behind it and stays only
// in JSON-LD alternateName. Pinned identical in worker.js and server.js.
const HOME_SEO_TITLE = 'tdoc: Open-source AI docs your agent writes';
const HOME_SEO_DESCRIPTION = 'Open-source AI docs: your agent (Claude Code, Codex, ChatGPT, Cursor) writes the doc, you comment, it rewrites. Free.';
const HOME_CARD_PATH = '/tdoc_home-card-v3.png';
const HOME_CARD_ALT = 'tdoc: Your AI-native docs. Agents draft, you comment, they rewrite. A Sheets launch plan with comments from Julie and Serena and a reply from Claude.';
// ---- onboarding (shared with server.js; test/no-drift.test.js pins these) ----
// A step is a timestamp, never a boolean: resuming reads the first one that is
// empty, the checklist renders from the same object, and the funnel is read
// off the stamps rather than from a second set of counters.
function stampOnboarding(record, step, at, extra) {
  const out = record && typeof record === 'object' ? { ...record } : {};
  if (step && !out[step]) out[step] = at;
  if (extra && typeof extra === 'object') {
    for (const key of Object.keys(extra)) if (out[key] == null) out[key] = extra[key];
  }
  return out;
}
// A person's own word that a checklist row is finished. Detection misses
// real completions (a skill set up on another machine, a doc made before the
// journey began), and a row that stays open after the person has done it reads
// as the product being broken. So the row's tick is theirs to set, kept apart
// from the step stamps: the funnel is still read off what the server saw, and
// unticking only takes back the person's word, never a stamp.
function checkOnboardingStep(record, step, checked, at) {
  if (!['connect', 'create', 'comment', 'revise'].includes(step)) return null;
  const out = record && typeof record === 'object' ? { ...record } : {};
  const marks = out.checked && typeof out.checked === 'object' && !Array.isArray(out.checked) ? { ...out.checked } : {};
  if (checked) { if (!marks[step]) marks[step] = at; } else delete marks[step];
  out.checked = marks;
  return out;
}
// Which actions the page may report, and which step (if any) each one stamps.
// Anything else is rejected: the log is what the funnel is read from, so a
// page cannot invent a step.
function onboardingActionStep(action) {
  switch (action) {
    case 'door_own_agent': return 'started';
    case 'waitlist': return 'waitlist';
    case 'tour_seen': return 'tour_seen';
    case 'share_link_copied': return 'shared';
    case 'example_opened':
    case 'copy_clicked':
    case 'fix_copy_clicked':
    case 'timeout_shown':
    // Logged like any other action; the tick itself is written by
    // checkOnboardingStep, beside the stamps rather than as one.
    case 'step_checked':
    case 'step_unchecked':
      return null;
    default:
      return undefined;
  }
}
// A second POST of the same words, from the same person, on the same spot,
// within seconds of the first — a double ⌘+Enter, a click after the key, a
// retry on a slow write — is the same comment, not a second one. Returns the
// record it duplicates, or null. Identical on both hosts (no-drift).
function duplicateComment(comments, { author, text, anchor, parent_id, at }, windowMs = 15000) {
  const now = Date.parse(at || '') || Date.now();
  const login = author && author.login;
  const words = String(text || '').trim();
  const same = (r) => Boolean(r && r.author && login && r.author.login === login)
    && String(r.text || '').trim() === words
    && now - (Date.parse(r.created || '') || 0) < windowMs;
  if (parent_id) {
    for (const c of comments || []) {
      for (const r of c.replies || []) if (r.parent_id === parent_id && same(r)) return r;
    }
    return null;
  }
  const spot = (a) => (a && (a.text || a.aid || a.selector)) || '';
  for (const c of comments || []) {
    if (same(c) && spot(c.anchor) === spot(anchor)) return c;
  }
  return null;
}

// The first comment on somebody's first doc, from tdoc and signed as tdoc —
// not a person pretending to be one. Anchored to the first paragraph so it
// lands on text the reader can see, and worded to ask for the one gesture the
// page exists to teach.
const SEED_COMMENT_TEXT = 'First reader here. Which claim on this page would you defend least? Highlight it and say so.';
// Filled light square (white field) — not the stroke-only mark. Avatars need a
// solid tile; /tdoc_logo.svg is for chrome that follows currentColor/invert.
const SEED_COMMENT_AUTHOR = { login: 'tdoc', name: 'tdoc', avatar_url: '/tdoc_logo.png', kind: 'system' };
function seedCommentAnchor(html) {
  const m = String(html || '').match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
  if (!m) return null;
  // Tags go first, repeated until none are left (a tag split by another tag
  // must not survive one pass), and `&amp;` is decoded last so a literal
  // `&amp;lt;` becomes `&lt;` and not `<`. The result is anchor text, never
  // markup, but the order is what makes that true.
  let text = m[1];
  for (let previous = null; previous !== text;) { previous = text; text = text.replace(/<[^>]*>/g, ''); }
  text = text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length < 8) return null;
  return { kind: 'text', text: text.slice(0, 200), context_before: '', context_after: '' };
}

// Local twin of the worker's KV records: one file for the one local account,
// one for what the agent last read. The local server cannot see tdoc-new
// write a doc, so "first doc published" is discovered on read instead.
const ONBOARDING_FILE = path.join(ROOT, '.onboarding.json');
const AGENT_READ_FILE = path.join(ROOT, '.agent-read.json');
function loadOnboardingLocal() {
  const v = readJson(ONBOARDING_FILE, {});
  return v && typeof v === 'object' ? v : {};
}
// The newest doc on this host. Local twin of the worker's newestDocFor: one
// owner here, so every doc on disk is theirs.
function newestDocLocal() {
  let best = null;
  let names = [];
  try { names = fs.readdirSync(ROOT); } catch { return null; }
  for (const name of names) {
    if (name.startsWith('.') || ONBOARD_SLUGS.has(name) || name === 'tdoc-templates') continue;
    const meta = readJson(path.join(ROOT, name, 'meta.json'), null);
    if (!meta) continue;
    // The newest version's stamp, not `meta.created` -- nothing writes that.
    // Same fix as the worker's twin: ranking on a field that is always ''
    // made this "whichever the filesystem listed first".
    const versions = Array.isArray(meta.versions) ? meta.versions : [];
    const created = (versions.length ? versions[versions.length - 1].created : meta.created) || '';
    if (!best || created > best.created) best = { slug: name, created };
  }
  return best ? best.slug : null;
}
function stampOnboardingLocal(step, extra) {
  const all = loadOnboardingLocal();
  all.record = stampOnboarding(all.record || {}, step, new Date().toISOString(), extra);
  writeJson(ONBOARDING_FILE, all);
  return all.record;
}
function logOnboardingEventLocal(action, meta) {
  const all = loadOnboardingLocal();
  all.events = Array.isArray(all.events) ? all.events : [];
  all.events.push({ action, at: new Date().toISOString(), ...(meta || {}) });
  writeJson(ONBOARDING_FILE, all);
}
function markAgentReadLocal(slug) {
  const m = readJson(AGENT_READ_FILE, {});
  m[slug] = { at: new Date().toISOString() };
  writeJson(AGENT_READ_FILE, m);
}
function readAgentStatusLocal(slug) {
  const m = readJson(AGENT_READ_FILE, {});
  return { read_at: (m[slug] && m[slug].at) || null };
}
// Local twin of the worker's isFirstDocProduct: the meta carries the mark
// tdoc-write --first-doc leaves, or the pasted line as its prompt of record.
function isFirstDocProductMeta(meta) {
  if (!meta || typeof meta !== 'object') return false;
  if (meta.origin === 'first-doc') return true;
  const prompts = Array.isArray(meta.versions) ? meta.versions.map((v) => v && v.prompt) : [];
  return prompts.some((p) => typeof p === 'string' && (/FIRST-DOC\.md/i.test(p) || /make my first doc/i.test(p)));
}
// Local twin of adoptFirstDocFor: the journey follows the marked doc, and the
// doc's own steps start over with it.
function adoptFirstDocLocal(slug) {
  const all = loadOnboardingLocal();
  const next = { ...(all.record || {}), first_doc: slug, published_first: new Date().toISOString() };
  for (const key of ['commented', 'revised', 'seeded_comment', 'comments_read']) delete next[key];
  all.record = next;
  writeJson(ONBOARDING_FILE, all);
  return next;
}
function seedFirstCommentLocal(slug) {
  let html = '';
  try { html = fs.readFileSync(path.join(ROOT, slug, 'v1', 'index.html'), 'utf8'); } catch {}
  const file = path.join(ROOT, slug, 'comments.json');
  const comments = readCommentFile(file);
  comments.push({
    id: commentId('c'), version: 1, anchor: seedCommentAnchor(html), text: SEED_COMMENT_TEXT,
    mentions: [], author: SEED_COMMENT_AUTHOR, status: 'open', created: new Date().toISOString(),
    replies: [], reactions: {},
  });
  writeJson(file, comments);
  return stampOnboardingLocal('seeded_comment');
}
function discoverFirstDocLocal(record) {
  if (!record || !record.started) return record;
  let rec = record;
  // A doc marked as FIRST-DOC.md's product, written since the journey
  // started, is the journey's doc — even if the record already points at an
  // older one. The newest marked doc wins: a re-run replaces its predecessor.
  let marked = null;
  let found = null;
  for (const name of fs.readdirSync(ROOT)) {
    if (name.startsWith('.') || ONBOARD_SLUGS.has(name) || name === 'tdoc-templates') continue;
    const meta = readJson(path.join(ROOT, name, 'meta.json'), null);
    if (!meta || !meta.created || meta.created < rec.started) continue;
    if (isFirstDocProductMeta(meta) && (!marked || meta.created > marked.created)) marked = { slug: name, created: meta.created };
    if (!found || meta.created < found.created) found = { slug: name, created: meta.created };
  }
  if (marked && rec.first_doc !== marked.slug && !rec.shared) {
    adoptFirstDocLocal(marked.slug);
    rec = seedFirstCommentLocal(marked.slug);
  } else if (!rec.published_first) {
    if (!found) return rec;
    stampOnboardingLocal('published_first', { first_doc: found.slug });
    rec = seedFirstCommentLocal(found.slug);
  }
  if (rec.first_doc && !rec.revised) {
    const meta = readJson(path.join(ROOT, rec.first_doc, 'meta.json'), null);
    if (meta && Array.isArray(meta.versions) && meta.versions.length >= 2) rec = stampOnboardingLocal('revised');
  }
  return rec;
}

// Optional two-person local inbox (browser e2e). Off unless TDOC_E2E_USER is set.
const E2E_USER = String(process.env.TDOC_E2E_USER || '').trim();
const E2E_OWNER = String(process.env.TDOC_E2E_OWNER || E2E_USER || '').trim();

fs.mkdirSync(ROOT, { recursive: true });

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}
function json(res, status, obj, headers = {}) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json', ...headers });
}
function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
function writeJson(p, obj) { fs.writeFileSync(p, JSON.stringify(obj, null, 2)); }

// The device code a running `tdoc-publish` is waiting on, or null. The CLI
// prints the code to stderr and blocks; we buffer the child's output until it
// exits, so stderr cannot reach the publish modal while it still matters. The
// CLI drops the code in this file instead.
//
// Three ways a file here can be lying, all checked: it outlived its own
// expiry, the process that wrote it is gone (SIGKILL beats the cleanup), or it
// belongs to a different slug than the one being published.
const PENDING_SIGNIN_FILE = path.join(os.homedir(), '.tdoc', 'pending-signin.json');
function pendingSignin(slug) {
  const p = readJson(PENDING_SIGNIN_FILE, null);
  if (!p || !p.user_code || !p.verification_uri) return null;
  if (!(Number(p.expires_at) > Date.now())) return null;
  if (!slug || (p.slug && p.slug !== slug)) return null;
  if (Number.isInteger(p.pid) && p.pid > 0) {
    // Signal 0 tests for existence without delivering anything. EPERM means it
    // exists and is not ours, which still counts as alive.
    try { process.kill(p.pid, 0); } catch (e) { if (e.code !== 'EPERM') return null; }
  }
  // Explicit whitelist, and it is a contract: the file also carries
  // device_code (what makes a sign-in resumable), which can REDEEM the
  // approval. The modal only ever needs the user-facing half. Never add
  // device_code here — test/publish-signin.test.js pins this.
  return {
    user_code: String(p.user_code),
    verification_uri: String(p.verification_uri),
    expires_at: Number(p.expires_at),
    opened: Boolean(p.opened),
    slug: p.slug || null,
  };
}
function e2eIdentity() {
  if (!E2E_USER) return null;
  return { login: E2E_USER, name: E2E_USER, avatar_url: '' };
}
// Unread as the person sees it: not read and under 30 days old (the
// worker's inboxRowUnread).
function localRowUnread(row) {
  if (!row || row.read) return false;
  const at = Date.parse(row.at || '');
  return !(at && Date.now() - at > 30 * 864e5);
}

function inboxFile(login) {
  return path.join(ROOT, `.inbox-${String(login).toLowerCase()}.json`);
}
// Mirrors the Worker's asTombstone: the words go, the name stays (GitHub's
// "user deleted this"), and everything the words earned goes with them.
function localTombstone(record) {
  const out = {
    ...record,
    text: '',
    deleted: true,
    reactions: {},
    mentions: [],
    status: 'open',
  };
  delete out.edited;
  delete out.applied_in;
  delete out.agent_status;
  delete out.agent_actor;
  return out;
}

// A record with no words. Deleting takes the words away; a caller that posted
// only whitespace never supplied any. Both leave the same thing behind — a slot
// with a name on it and nothing to read — so the fold treats them alike rather
// than keeping a second rule beside this one.
//
// The shell cannot produce one (it trims, and blocks an empty submit), but the
// API used to accept "\n" as text, and those replies rendered as a row zero
// pixels tall: it counted toward the thread and the pin badge, yet had no hit
// area, so there was no menu and no way to delete it (#532).
function hasNoWords(record) {
  return !!record && (record.deleted || !String(record.text || '').trim());
}

// The Worker gets this for free — it folds, so a tombstone with nothing left
// under it simply stops being emitted. Local storage is written, not folded,
// so the collapse has to happen at delete time: drop tombstoned replies that
// no longer hold anything, repeatedly (a chain of them collapses), and then
// the record itself if it is a tombstone with an empty thread. Returns false
// when the whole comment should go.
function collapseLocalTombstones(comment) {
  const replies = comment.replies || [];
  for (let changed = true; changed;) {
    changed = false;
    for (let i = replies.length - 1; i >= 0; i--) {
      const r = replies[i];
      if (!hasNoWords(r)) continue;
      if (replies.some(other => other.parent_id === r.id)) continue;
      replies.splice(i, 1);
      changed = true;
    }
  }
  return !(hasNoWords(comment) && !replies.length);
}

function localRecordAuthor(comments, id) {
  for (const c of comments) {
    if (c.id === id) return c.author || null;
    for (const r of (c.replies || [])) if (r.id === id) return r.author || null;
  }
  return null;
}
function localDeliver(recipient, ev) {
  const who = recipient && String(recipient).trim().toLowerCase();
  const actor = ev.actor && ev.actor.login && String(ev.actor.login).trim().toLowerCase();
  if (!who || who === actor) return;
  const file = inboxFile(who);
  const inbox = readJson(file, { items: [] });
  const items = Array.isArray(inbox.items) ? inbox.items : [];
  const gk = ev.kind === 'mention' ? `mention:${ev.target_id || ev.slug}`
    : ev.kind === 'comment' ? `comment:${ev.slug}`
    : ev.kind === 'reply' ? `reply:${ev.target_id}`
    : ev.kind === 'reaction' ? `reaction:${ev.target_id}`
    : `other:${ev.slug}`;
  const existing = items.find(i => i && !i.read && i.group_key === gk);
  if (existing) {
    existing.count = (Number(existing.count) || 1) + 1;
    existing.at = ev.at;
    existing.actor = ev.actor;
    existing.comment_id = ev.comment_id || existing.comment_id;
    existing.thread_id = ev.thread_id || existing.thread_id;
    existing.preview = ev.preview != null ? ev.preview : existing.preview;
    existing.version = ev.version || existing.version;
    const rest = items.filter(i => i !== existing);
    writeJson(file, { items: [existing, ...rest].slice(0, 200) });
    return;
  }
  items.unshift({
    id: ev.id || `n_${Date.now()}`,
    kind: ev.kind, group_key: gk, slug: ev.slug, version: ev.version || 1,
    comment_id: ev.comment_id, thread_id: ev.thread_id || ev.comment_id,
    actor: ev.actor || null, preview: ev.preview || '', title: ev.title || ev.slug,
    at: ev.at || new Date().toISOString(), read: false, count: 1, emoji: ev.emoji || null,
  });
  writeJson(file, { items: items.slice(0, 200) });
}
// ── @mentions (mirror of worker.js — kept identical by test/no-drift) ──────
// A comment reaches people by NAME, not only by position in the thread. Any
// GitHub login can be named. The hosted worker gates delivery on whether that
// person can open the doc; a local doc has no access policy — it is served to
// whoever is at the keyboard — so every name here is simply delivered.
const MENTION_MAX_PER_COMMENT = 10;
const MENTION_RE = /(^|[^A-Za-z0-9_@\/-])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/g;
// Mirrors the worker: "@dana@example.com" is a deliberate email tag, a bare
// address in prose is not.
const EMAIL_MENTION_RE = /(?<![A-Za-z0-9_@\/-])@(?=([^\s@]+)@([^\s@]+)(@[^\s@]+)?)/g;

function normalizeGithubLogin(v) {
  if (typeof v !== 'string') return null;
  let s = v.trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith('github:')) s = s.slice('github:'.length);
  if (s.startsWith('@')) s = s.slice(1);
  // GitHub logins: alphanumeric + hyphen
  if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(s)) return null;
  return s;
}

// Mirrors the worker's: the address, or null.
function normalizeEmail(email) {
  const v = String(email || '').trim().toLowerCase();
  if (v.length > 254) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return null;
  return v;
}
// The address an email tag names: `name` and `rest` are what is around its
// second @. It ends where its host does, whatever is written against it
// ("@a@b.com, then", full-width punctuation, a sentence with no space); a
// bracket or a quote before it is not in it. null: not a tag (a handle, with
// the next tag after it); no `address`: one that is nobody's, and none of it
// is a handle either (`next`: the next tag starts after it).
function emailTagAddress(name, rest, next = '') {
  const local = name.replace(/^[<([\x7b"'`\u2018\u201c\u300a\u300c\u3010\uff08]+/, '');
  const nobody = { address: '', host: -1 };
  if (!looksLikeHost(rest)) return null;
  // "@lee,@j.kim@host": a name, and the next tag's dotted one.
  if (looksLikeHost(next.slice(1)) && /[A-Za-z0-9]$/.test(rest) && !/[A-Za-z0-9_+.-]$/.test(name)) return /^[A-Za-z0-9-]{1,39}[^A-Za-z0-9_@.+'-]/.test(name) ? null : { ...nobody, next: true };
  // A name that punctuation ends is not a tag's, and what follows its @ is
  // still a host ("@lee,@example.com"): nobody is named.
  if (/[,;:!?)|/>\]\u2019\u201d\u2026\u3000-\u3002\u3009\u300b\u300d\u300f\u3011\uff01-\uff0f\uff1a-\uff20]$/.test(name)) return nobody;
  if (!local || /[,;:"<>()[\]\\\u2018-\u201f\u2026\u3000-\u3002\u3008-\u3011\uff01-\uff0f\uff1a-\uff20]|\.$/.test(local)) return nobody;
  const ascii = (/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+/.exec(rest) || [''])[0];
  const after = rest.slice(ascii.length);
  // A dot before a letter further on: more of the host, not text after it.
  const more = (x) => /[.\uff0e][)\]\x7d>\uff09]*[\p{L}\p{N}\p{M}]|[\u3002\uff61][A-Za-z0-9]|^[(<\uff08]dot[)>\uff09]|\p{C}/iu.test(x);
  let host = '';
  if (ascii && (!/[\p{L}\p{N}\p{M}\p{C}]/u.test(after) || (!more(after) && (
    /^[!?)\]\x7d>"'(<\u2018-\u201f\u2026\u3001\u3008-\u3011\uff01\uff08\uff09\uff1f]|^[,;:\u3002\uff0c\uff1a\uff1b](?![A-Za-z0-9])/.test(after)
    || /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u.test(after))))) {
    host = ascii;
  } else {
    // A host that is not ASCII: as typed, up to punctuation.
    let end = rest.length;
    while (end > 0 && '.,;:!?)_-'.includes(rest[end - 1])) end -= 1;
    const typed = rest.slice(0, end);
    host = typed.split(/[,;:!?()<>[\]\x7b\x7d"'`|/\\\u2018-\u201f\u2026\u3000-\u3002\u3008-\u3011\uff01-\uff0f\uff1a-\uff20]/)[0];
    if (host !== typed && (host === ascii || more(typed.slice(host.length)))) host = '';
  }
  const address = host ? normalizeEmail(`${local}@${host}`) : null;
  return address ? { address, host: host.length } : nobody;
}
// Dots between two labels (full-width ones too).
function looksLikeHost(s) {
  return /[^.\u3002\uff0e\uff61](?:[.\uff0e\uff61]+[^.\u3002\uff0e\uff61]|[\u3002\uff61][A-Za-z0-9])/.test(s);
}
// `after`: the text after a handle. Is the handle on its own, or part of
// something else: a longer word ("@k_l", "@x+y"), a host ("@example.com", with
// any joiner), or an address ("@dana@example.com")?
function handleStandsAlone(after) {
  const word = /^[^\s@]*/.exec(after)[0];
  if (/^(?:[_+][A-Za-z0-9]|(?![A-Za-z\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}])[\p{L}\p{M}])/u.test(word)) return false;
  // Chinese, Japanese and Korean are written on without a space, so a dot
  // further on is the text's (a file name, a sentence's end), not a host's.
  if (!/^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u3002]/u.test(word)) {
    const piece = /^[^,;:!?()<>[\]\x7b\x7d"'`|/\\\u2018-\u201f\u2026\u3001\u3008-\u3011\uff01\uff08\uff09\uff0c\uff1a\uff1b\uff1f]*/.exec(word)[0];
    if (/(?<![.\u3002\uff0e\uff61])(?:[.\uff0e\uff61][\p{L}\p{N}\p{M}]|[\u3002\uff61][A-Za-z0-9])/u.test(piece)) return false;
    if (/^[^\p{L}\p{N}]*(?<![.\uff0e])[.\uff0e][\p{L}\p{N}]/u.test(word)) return false;
  }
  if (after[word.length] !== '@') return true;
  const next = /^[^\s@]*/.exec(after.slice(word.length + 1))[0];
  return !looksLikeHost(next) && (!!word || !/^[\p{L}\p{N}]/u.test(next));
}

// Is it a handle all the same, if somebody here has it? Not a longer word, nor
// an address's name ("@dana.k@example.com").
function handleMayBeNamed(after) {
  return !/^(?:_?[A-Za-z0-9]|(?![\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}])[\p{L}\p{M}]|[A-Za-z0-9._%+'-]*@[A-Za-z0-9-]+\.[A-Za-z0-9])/u.test(after);
}

// `weak` is filled with the handles that may be part of an address or of a
// host ("@lee\uff0c@eli\u3002OK" is written like "@john\uff0c@gmail\u3002com"): never in the
// result, and told only when the doc already knows them.
function parseMentionLogins(text, weak = new Set()) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  const seen = new Set();
  const add = (key) => { if (key && !seen.has(key)) { seen.add(key); out.push(key); } };
  // Email tags first, and blank their spans so the handle pass cannot re-read
  // the local part of an address as a handle.
  let source = '';
  let loose = ''; // the same, with what may be a list of handles left in
  let from = 0;
  const er = new RegExp(EMAIL_MENTION_RE.source, 'g');
  let m;
  while ((m = er.exec(text))) {
    const tag = emailTagAddress(m[1], m[2], m[3]);
    if (!tag) continue;
    add(tag.address && `email:${tag.address}`);
    const end = m.index + m[1].length + 2 + tag.host;
    // Nothing is read on from a slash; a handle right after an address is.
    const on = tag.address ? /^[-/_]*(?=@)/.exec(text.slice(end, end + 8)) : null;
    const before = text.slice(from, m.index);
    source += before + (on ? ' ' : '/');
    loose += before + (on ? ' ' : tag.address ? '/' : text.slice(m.index, end));
    from = end + (on ? on[0].length : 0);
    er.lastIndex = tag.address || tag.next ? from : from + 1;
  }
  const handles = (read, named) => {
    const re = new RegExp(MENTION_RE.source, 'g');
    while ((m = re.exec(read))) {
      // A GitHub login never ends in a hyphen, so `@dana-` names dana.
      const login = String(m[2]).replace(/-+$/, '').toLowerCase();
      const at = re.lastIndex - (m[2].length - login.length);
      named(login, read.slice(at, at + 600));
    }
  };
  handles(source + text.slice(from), (login, after) => { if (handleStandsAlone(after)) add(login); });
  handles(loose + text.slice(from), (login, after) => { if (!seen.has(login) && handleMayBeNamed(after)) weak.add(login); });
  return out;
}

// Being named outranks sitting in the thread. Returns the login that should
// still get the positional notification (owner of the doc, author of the
// parent), or null when the mention already reached them — one row, not two.
function positionalRecipient(login, mentions) {
  const n = normalizeGithubLogin(login);
  if (n && (Array.isArray(mentions) ? mentions : []).includes(n)) return null;
  return login;
}

// The logins a single comment may act on: parsed in the order they were
// typed, deduped, and capped.
function mentionCandidates(text, weak = []) {
  const found = new Set();
  const out = parseMentionLogins(text, found).slice(0, MENTION_MAX_PER_COMMENT);
  weak.push(...[...found].slice(0, MENTION_MAX_PER_COMMENT - out.length));
  return out;
}

// The local stand-in for the worker's presence probe. A local tree has no
// accounts, so the honest analogue of "has used tdoc here" is "has written
// something here": an author line in some doc under TDOC_DIR. Inboxes are not
// consulted, for the same reason the worker skips them — a mention creates
// one, so it would answer its own question.
function localHasUsedTdoc(login) {
  const n = normalizeGithubLogin(login);
  if (!n) return false;
  let slugs = [];
  try { slugs = fs.readdirSync(ROOT); } catch { return false; }
  const seen = (author) => normalizeGithubLogin(author && author.login) === n;
  for (const slug of slugs) {
    let list = [];
    try { list = JSON.parse(fs.readFileSync(path.join(ROOT, slug, 'comments.json'), 'utf8')); } catch { continue; }
    for (const c of (Array.isArray(list) ? list : [])) {
      if (!c) continue;
      if (seen(c.author)) return true;
      for (const r of (Array.isArray(c.replies) ? c.replies : [])) if (seen(r && r.author)) return true;
    }
  }
  return false;
}

// Same shape the worker returns. A local doc has no access policy, so nobody
// is ever invited or blocked — but "new to this doc" and "never used tdoc"
// are both real locally, so the composer still reports them.
function localMentionOutcome(comments, mentions) {
  const inside = new Set(localMentionable(comments).map((u) => u.login));
  return {
    notified: mentions,
    invited: [],
    blocked: [],
    newcomers: mentions
      .filter((login) => !inside.has(login))
      .map((login) => ({ login, invited: false, known: localHasUsedTdoc(login) })),
  };
}

// Local comments.json is already folded (no event log), so participants come
// straight off the records and their replies.
function localMentionable(comments) {
  const byLogin = new Map();
  const push = (author) => {
    const login = normalizeGithubLogin(author && author.login);
    if (!login) return;
    const prev = byLogin.get(login) || { login, name: '', avatar_url: '' };
    byLogin.set(login, {
      login,
      name: prev.name || (author && author.name) || '',
      avatar_url: prev.avatar_url || (author && author.avatar_url) || '',
    });
  };
  if (E2E_OWNER) push({ login: E2E_OWNER, name: E2E_OWNER });
  for (const c of (Array.isArray(comments) ? comments : [])) {
    if (!c) continue;
    push(c.author);
    for (const r of (c.replies || [])) push(r && r.author);
  }
  return [...byLogin.values()];
}

// Cap request bodies so a hostile/buggy client can't OOM the local server.
const MAX_BODY_BYTES = 1 << 20; // 1 MiB — comments are small
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
// A sheet may be larger: its <table data-tdoc-sheet> tables can bring a doc
// up to SHEET_MAX_DOC_BYTES while the rest still fits MAX_DOCUMENT_BYTES.
// The worker applies the same rule (hostedMaxUploadBytes);
// test/sheets-size.test.js holds sheetScan identical in both.
const SHEET_MAX_DOC_BYTES = 8 * 1024 * 1024;
// Sheet content in a document: { bytes, rows, tables }. `bytes` is what a
// sheet's larger size cap may count: the text in sheet cells (each cell to
// SHEET_SCAN_CELL_CHARS, the importer's limit) and the sheet markup itself
// (each tag to 256 bytes, so a long attribute counts as ordinary bytes). It
// is 0 when there are more than SHEET_SCAN_MAX_TABLES sheet tables (an
// import makes at most 20 tabs). One pass; every index only moves forward
// and nothing is re-scanned, so the time is linear in the input whatever it
// holds. Comments, bogus comments (<!x>, <?x>, CDATA) and raw-text elements
// are skipped the way a browser skips them, and nothing after <plaintext>
// counts. A sheet table gets no allowance when it holds anything else (an
// image, a script, a style, a comment, a data: or javascript: URL, a nested
// table, a tag outside the list below, a quoted attribute running over a
// '<'), or when it sits inside <template>, <svg> or <math>.
var SHEET_SCAN_TAGS = new Set(['table', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'span', 'a', 'b', 'i', 'em', 'strong', 'code', 'br', 'wbr', 's', 'u', 'small', 'sub', 'sup', 'mark']);
var SHEET_SCAN_RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);
var SHEET_SCAN_MAX_TABLES = 20;
var SHEET_SCAN_CELL_CHARS = 10000;
// Every tag name the scan acts on, found by a hash of its lower-cased letters
// and then compared, so naming a tag builds no string: its class (below) or
// 0 for a name the scan does not act on.
var SHEET_SCAN_OTHER = 0, SHEET_SCAN_TABLE = 1, SHEET_SCAN_TR = 2, SHEET_SCAN_CELL = 3, SHEET_SCAN_SECTION = 4,
  SHEET_SCAN_INLINE = 5, SHEET_SCAN_RAWTAG = 6, SHEET_SCAN_TEMPLATE = 7, SHEET_SCAN_PLAINTEXT = 8,
  SHEET_SCAN_SVG = 9, SHEET_SCAN_MATH = 10;
var SHEET_SCAN_NAMES = (function () {
  var byHash = new Map();
  var put = function (name, cls) {
    var h = 0;
    for (var k = 0; k < name.length; k++) h = (h * 31 + name.charCodeAt(k)) | 0;
    var list = byHash.get(h) || [];
    list.push({ name: name, cls: cls });
    byHash.set(h, list);
  };
  SHEET_SCAN_TAGS.forEach(function (name) {
    put(name, name === 'table' ? SHEET_SCAN_TABLE : name === 'tr' ? SHEET_SCAN_TR : name === 'td' || name === 'th' ? SHEET_SCAN_CELL
      : name === 'tbody' || name === 'thead' || name === 'tfoot' ? SHEET_SCAN_SECTION : SHEET_SCAN_INLINE);
  });
  SHEET_SCAN_RAW.forEach(function (name) { put(name, SHEET_SCAN_RAWTAG); });
  put('template', SHEET_SCAN_TEMPLATE); put('svg', SHEET_SCAN_SVG); put('math', SHEET_SCAN_MATH);
  put('plaintext', SHEET_SCAN_PLAINTEXT);
  return byHash;
})();
function sheetScanClass(html, from, to) {
  if (to - from > 9) return SHEET_SCAN_OTHER;
  var h = 0;
  for (var k = from; k < to; k++) { var c = html.charCodeAt(k); if (c >= 65 && c <= 90) c += 32; h = (h * 31 + c) | 0; }
  var list = SHEET_SCAN_NAMES.get(h);
  if (!list) return SHEET_SCAN_OTHER;
  for (var x = 0; x < list.length; x++) {
    var name = list[x].name;
    if (name.length !== to - from) continue;
    var same = true;
    for (var y = 0; y < name.length && same; y++) { var cc = html.charCodeAt(from + y); if (cc >= 65 && cc <= 90) cc += 32; same = cc === name.charCodeAt(y); }
    if (same) return list[x].cls;
  }
  return SHEET_SCAN_OTHER;
}
function sheetScan(html) {
  var out = { bytes: 0, rows: 0, tables: 0 };
  if (typeof html !== 'string' || html.indexOf('data-tdoc-sheet') === -1) return out;
  var n = html.length, i = 0, sheet = null, sheetCount = 0;
  // Open <template>, <svg> and <math>, each counted on its own: a stray
  // </svg> inside a template does not end the template.
  var inTemplate = 0, inSvg = 0, inMath = 0;
  var len, room;
  // Where the next '"', "'" and ':' are: looked up again only once passed,
  // so these searches cover the document once in all.
  var nextDq = -1, nextSq = -1, nextColon = -1;
  while (i < n) {
    var lt = html.indexOf('<', i);
    if (lt === -1) break;
    var c1 = html.charCodeAt(lt + 1);
    var closing = c1 === 47;
    var c2 = closing ? html.charCodeAt(lt + 2) : c1;
    var letter = (c2 >= 97 && c2 <= 122) || (c2 >= 65 && c2 <= 90);
    if (!letter && c1 !== 33 && c1 !== 63 && !closing) {
      // A run of '<' that opens no tag is text: take it whole.
      var k = lt + 1;
      while (k < n && html.charCodeAt(k) === 60) {
        var d1 = html.charCodeAt(k + 1);
        if ((d1 >= 97 && d1 <= 122) || (d1 >= 65 && d1 <= 90) || d1 === 47 || d1 === 33 || d1 === 63) break;
        k++;
      }
      // k is the first char after the run that is not a bare '<' (or a '<'
      // that opens something): the text runs from i to k.
      if (sheet) {
        len = k - i;
        if (!sheet.inCell) sheet.bytes += len < 256 ? len : 256;
        else { room = SHEET_SCAN_CELL_CHARS - sheet.cell; if (room > 0) { if (len > room) len = room; sheet.cell += len; sheet.bytes += len; } }
      }
      i = k;
      continue;
    }
    if (sheet && lt > i) {
      len = lt - i;
      if (!sheet.inCell) sheet.bytes += len < 256 ? len : 256;
      else { room = SHEET_SCAN_CELL_CHARS - sheet.cell; if (room > 0) { if (len > room) len = room; sheet.cell += len; sheet.bytes += len; } }
    }
    if (c1 === 33 || c1 === 63) { // <! or <?: a comment, doctype, CDATA or bogus comment
      var isComment = c1 === 33 && html.startsWith('<!--', lt);
      var end = isComment ? html.indexOf('-->', lt + 4) : html.indexOf('>', lt + 2);
      if (sheet) sheet.ok = false;
      if (end === -1) break;
      i = end + (isComment ? 3 : 1);
      continue;
    }
    if (closing && !letter) { // </ followed by no name: a bogus comment to the next '>'
      var be = html.indexOf('>', lt + 2);
      if (sheet) sheet.ok = false;
      if (be === -1) break;
      i = be + 1;
      continue;
    }
    var j = closing ? lt + 2 : lt + 1;
    var nameStart = j;
    while (j < n) {
      var c = html.charCodeAt(j);
      if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 45) j++; else break;
    }
    var nameEnd = j;
    var quote = 0, colon = false, quotedLt = false;
    // Most tags hold no quote: their end is the next '>'.
    var gt = html.indexOf('>', j);
    if (gt === -1) break; // an unterminated tag: what follows is not sheet content
    if (nextDq !== n && nextDq < j) { nextDq = html.indexOf('"', j); if (nextDq === -1) nextDq = n; }
    if (nextSq !== n && nextSq < j) { nextSq = html.indexOf("'", j); if (nextSq === -1) nextSq = n; }
    if (nextDq > gt && nextSq > gt) {
      if (nextColon !== n && nextColon < j) { nextColon = html.indexOf(':', j); if (nextColon === -1) nextColon = n; }
      colon = nextColon < gt;
      j = gt;
    }
    while (j < n) {
      var d = html.charCodeAt(j);
      if (quote) { if (d === quote) quote = 0; else if (d === 58) colon = true; else if (d === 60) quotedLt = true; }
      else if (d === 34 || d === 39) quote = d;
      else if (d === 62) break;
      else if (d === 58) colon = true;
      j++;
    }
    if (j >= n) break; // an unterminated tag: what follows is not sheet content
    var tagEnd = j + 1, tagLen = tagEnd - lt;
    var cls = sheetScanClass(html, nameStart, nameEnd);
    if (!closing && cls === SHEET_SCAN_PLAINTEXT) { if (sheet) sheet.ok = false; break; } // the rest is text
    if (!closing && cls === SHEET_SCAN_RAWTAG) {
      // Raw text runs to its own end tag, whatever it holds (</table> too).
      var close = new RegExp('</' + html.slice(nameStart, nameEnd).toLowerCase() + '[\\s/>]', 'ig');
      close.lastIndex = tagEnd;
      var m = close.exec(html);
      if (sheet) sheet.ok = false;
      if (!m) break;
      var re = html.indexOf('>', m.index);
      i = re === -1 ? n : re + 1;
      continue;
    }
    if (!sheet) {
      if (cls === SHEET_SCAN_TEMPLATE) inTemplate += closing ? (inTemplate > 0 ? -1 : 0) : 1;
      else if (cls === SHEET_SCAN_SVG) inSvg += closing ? (inSvg > 0 ? -1 : 0) : 1;
      else if (cls === SHEET_SCAN_MATH) inMath += closing ? (inMath > 0 ? -1 : 0) : 1;
      if (!closing && cls === SHEET_SCAN_TABLE && /\sdata-tdoc-sheet(?=[\s=/>])/i.test(html.slice(lt, tagEnd))) {
        sheetCount++;
        sheet = { bytes: tagLen < 256 ? tagLen : 256, rows: 0, ok: inTemplate === 0 && inSvg === 0 && inMath === 0 && !quotedLt, depth: 1, inCell: false, cell: 0 };
      }
    } else if (closing && cls === SHEET_SCAN_TABLE && sheet.depth === 1) {
      if (sheet.ok) { out.bytes += sheet.bytes + (tagLen < 256 ? tagLen : 256); out.rows += Math.max(0, sheet.rows - 1); out.tables++; }
      sheet = null;
    } else {
      if (cls === SHEET_SCAN_OTHER || cls >= SHEET_SCAN_RAWTAG || cls === SHEET_SCAN_TABLE) sheet.ok = false;
      if (cls === SHEET_SCAN_TABLE) sheet.depth += closing ? -1 : 1;
      if (quotedLt) sheet.ok = false;
      if (colon && /(data|javascript|vbscript)\s*:/i.test(html.slice(lt, tagEnd))) sheet.ok = false;
      if (cls === SHEET_SCAN_TR && !closing) sheet.rows++;
      if (cls === SHEET_SCAN_CELL) { sheet.inCell = !closing; sheet.cell = 0; }
      else if (cls === SHEET_SCAN_TR || cls === SHEET_SCAN_SECTION) sheet.inCell = false;
      sheet.bytes += tagLen < 256 ? tagLen : 256;
    }
    i = tagEnd;
  }
  // More sheet tables than an import makes: no allowance (rows still count).
  if (sheetCount > SHEET_SCAN_MAX_TABLES) out.bytes = 0;
  return out;
}
function maxDocumentBytes(html) {
  const size = Buffer.byteLength(html, 'utf8');
  if (size <= MAX_DOCUMENT_BYTES) return MAX_DOCUMENT_BYTES;
  const sheet = sheetScan(html).bytes;
  if (!sheet) return MAX_DOCUMENT_BYTES;
  return size - sheet <= MAX_DOCUMENT_BYTES ? SHEET_MAX_DOC_BYTES : MAX_DOCUMENT_BYTES;
}
function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let b = '', size = 0;
    req.on('data', d => {
      size += d.length;
      if (size > maxBytes) { reject(new Error('body too large')); req.destroy(); return; }
      b += d;
    });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
    req.on('error', reject);
  });
}

// A request body as bytes, at most `maxBytes` (doc images).
const LOCAL_ASSET_FILE_MAX = 4 * 1024 * 1024;
const LOCAL_ASSET_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size > maxBytes) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Single source of truth for slug validation. Every route that turns a slug
// into a filesystem path MUST run it through here first — otherwise
// `slug=../../etc` escapes ROOT via path.join (confirmed path-traversal on the
// comment routes). Returns the slug if safe, else null.
function safeSlug(slug) {
  return (typeof slug === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(slug)) ? slug : null;
}

// A doc created in the browser has no title yet — you type it into the page —
// so its slug cannot be derived from one. It gets an opaque id instead, the
// way Google Docs and Notion address a document: unique by construction, so
// there is no de-duplication question and no rename when the title changes.
// The caller supplies random bytes (crypto.getRandomValues / randomBytes).
// Duplicated in worker.js and server.js; test/no-drift.test.js pins them equal.
function blankDocSlug(bytes) {
  // No look-alike characters: a slug gets read aloud and retyped.
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 8; i++) out += alphabet[(Number(bytes && bytes[i]) || 0) % alphabet.length];
  return `d-${out}`;
}

// The document a "start from scratch" create writes as v1. Deliberately empty,
// heading included: the author types the title into the page, and the save path
// reads it back out. Both placeholders paint only while the editor is live
// (`html[data-tdoc-editing]`), so a reader of a still-empty doc sees a blank
// page rather than instructions meant for its author. They are :empty rules
// rather than seeded text, so the hints come back whenever a line is cleared.
// Duplicated in worker.js and server.js; test/no-drift.test.js pins them equal.
function blankDocHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Untitled</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; background: #fff; color: #17171a;
    font: 17px/1.75 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
  /* The editor's focus ring frames this element. On a doc with content that is
     the whole page; on a blank one, without a floor, it would draw a small box
     around two empty lines — and clicking below it would miss the editor. */
  main { max-width: 46rem; margin: 0 auto; padding: 4.5rem 1.5rem 8rem; min-height: 60vh; }
  h1 { font-size: 2.1rem; line-height: 1.25; margin: 0 0 1.5rem; letter-spacing: -0.02em; }
  h2 { font-size: 1.35rem; margin: 2.5rem 0 .75rem; letter-spacing: -0.01em; }
  p { margin: 0 0 1.15rem; }
  a { color: #2f5bea; }
  blockquote { margin: 0 0 1.15rem; padding-left: 1rem; border-left: 3px solid #e4e4e9; color: #55555f; }
  code { background: #f3f3f6; padding: .12em .35em; border-radius: 4px;
    font: .88em ui-monospace, "SF Mono", Menlo, monospace; }
  html[data-tdoc-editing] [data-tdoc-placeholder]:empty::before {
    content: attr(data-tdoc-placeholder);
    color: #b0b0ba;
    pointer-events: none;
  }
  /* An empty block is zero pixels tall, so without a floor the placeholder
     paragraph is unclickable: the click falls through to <main> and the caret
     stays wherever it was. */
  html[data-tdoc-editing] [data-tdoc-placeholder]:empty {
    min-height: 1.75em;
  }
  /* Put the caret in a line and its hint steps aside — it has said what it had
     to say. frame-probe marks the line, and only once the reader has moved the
     caret themselves, so the guidance survives the first paint. */
  html[data-tdoc-editing] [data-tdoc-placeholder][data-tdoc-caret]:empty::before {
    content: none;
  }
</style>
</head>
<body>
<main>
<h1 data-tdoc-placeholder="Untitled"></h1>
<p data-tdoc-placeholder="Start writing…"></p>
</main>
</body>
</html>
`;
}

// The document's own first <h1> is the title. Reading it back on every browser
// save is what lets an author name an untitled doc by typing into the page, and
// rename it later the same way. Returns '' when there is no usable heading, so
// callers can leave the stored title alone rather than blanking it.
// Duplicated in worker.js and server.js; test/no-drift.test.js pins them equal.
function titleFromDocument(html) {
  const match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(String(html == null ? '' : html));
  if (!match) return '';
  const text = match[1]
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;| /g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    // One pass of <[^>]*> cannot be trusted on nested or malformed markup
    // (`<<script>>` leaves `<script`), and decoding entities just above can
    // put an angle bracket back. A title is a label, never markup, so every
    // surviving bracket is dropped and the result provably carries none.
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, 120);
}

// Keep <title> in step with the heading the author just edited, so the browser
// tab, the exported file and the hub all agree. Only rewrites an existing tag —
// a document without one is left exactly as its author wrote it.
// Duplicated in worker.js and server.js; test/no-drift.test.js pins them equal.
function syncDocumentTitle(html, title) {
  const safe = String(title == null ? '' : title)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return String(html == null ? '' : html)
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, () => `<title>${safe}</title>`);
}

function latestLocalVersion(slug, meta) {
  const declared = Array.isArray(meta && meta.versions)
    ? meta.versions.map((item) => Number(item && item.n) || 0)
    : [];
  let stored = [];
  try {
    stored = fs.readdirSync(path.join(ROOT, slug), { withFileTypes: true })
      .filter((item) => item.isDirectory() && /^v\d+$/.test(item.name))
      .map((item) => Number(item.name.slice(1)) || 0);
  } catch {}
  return Math.max(0, ...declared, ...stored);
}

// Guard for state-mutating local requests. The local server has no auth (by
// design — it's localhost-only), so a drive-by web page must not be able to
// drive it via CSRF. A cross-origin page can only send a CORS-"simple" POST
// (text/plain, no custom headers) without a preflight; requiring JSON
// content-type defeats that, and rejecting non-local Origins closes the rest.
// Returns true if the request is allowed to mutate.
function isLocalOrigin(origin) {
  try {
    const h = new URL(origin).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch { return false; }
}

// A browser origin, exactly — no path, no trailing slash, http(s) only.
function feedbackOriginLocal(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (!/^https?:$/.test(u.protocol) || u.origin !== String(raw)) return null;
    return u.origin;
  } catch { return null; }
}

function feedbackSessionLocal(slug) {
  const meta = readJson(path.join(ROOT, slug, 'meta.json'), { title: slug, versions: [] });
  const version = Math.max(1, ...(Array.isArray(meta.versions) ? meta.versions.map((v) => Number(v && v.n) || 0) : [0]));
  const identity = e2eIdentity();
  return {
    ok: true,
    slug,
    version,
    title: meta.title || slug,
    doc_url: `http://localhost:${PORT}/d/${encodeURIComponent(slug)}/v/${version}`,
    identity,
    is_owner: Boolean(identity && E2E_OWNER && identity.login.toLowerCase() === E2E_OWNER.toLowerCase()),
  };
}

const LOCAL_THREAD_SEEN = new Map();
// One read state, the local twin of the worker's markInboxRead /
// bellThreadsRead: a thread seen reads its bell rows (a reaction on a
// thread the page says it showed, `viewed`: id -> when, if it came before),
// a bell row read marks its threads seen.
const LOCAL_DOC_ACTIVITY_KINDS = ['comment', 'reply', 'mention'];
function localRowThreads(row) {
  if (row && row.thread_at && typeof row.thread_at === 'object') return Object.entries(row.thread_at).map(([id, at]) => [id, Date.parse(at) || 0]);
  const id = row && (row.thread_id || row.comment_id);
  return id ? [[id, Date.parse(row.at) || 0]] : [];
}
function localInboxSeen(login, slug, seen, viewed = {}) {
  const file = inboxFile(login);
  const inbox = readJson(file, { items: [] });
  let changed = false;
  const items = (Array.isArray(inbox.items) ? inbox.items : []).map((i) => {
    if (!i || i.read || i.slug !== slug) return i;
    const threads = localRowThreads(i);
    const seenAll = LOCAL_DOC_ACTIVITY_KINDS.includes(i.kind) && threads.length && threads.every(([id, ms]) => (Number(seen[id]) || 0) >= ms);
    const lookedAt = Number(viewed[i.thread_id || i.comment_id]) || 0;
    const reacted = i.kind === 'reaction' && lookedAt > 0 && (Date.parse(i.at) || Infinity) <= lookedAt;
    if (!seenAll && !reacted) return i;
    changed = true;
    return { ...i, read: true };
  });
  if (changed) writeJson(file, { items });
}
// One bell mark (POST /api/notifications/read) on one row.
function localMarkRow(i, body) {
  if (!i) return i;
  if (body.all) return { ...i, read: true };
  if (Array.isArray(body.ids) && body.ids.includes(i.id)) return { ...i, read: true };
  if (body.comment_id && i.comment_id === body.comment_id) return { ...i, read: true };
  // A doc's unread comment, reply and mention rows (My docs' Needs you).
  if (typeof body.slug === 'string' && body.slug && i.slug === body.slug && ['comment', 'reply', 'mention'].includes(i.kind)) return { ...i, read: true };
  return i;
}
function localBellSeen(login, rows) {
  for (const row of rows) {
    if (!row || !LOCAL_DOC_ACTIVITY_KINDS.includes(row.kind) || !row.slug) continue;
    const key = `${row.slug}\n${login}`;
    const next = { ...(LOCAL_THREAD_SEEN.get(key) || {}) };
    for (const [id, ms] of localRowThreads(row)) if (ms > (next[id] || 0)) next[id] = ms;
    LOCAL_THREAD_SEEN.set(key, next);
  }
}

function isLocalMutation(req) {
  const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') return false;
  const origin = req.headers['origin'];
  if (origin) {
    try {
      const h = new URL(origin).hostname;
      if (h !== 'localhost' && h !== '127.0.0.1' && h !== '::1') return false;
    } catch { return false; }
  }
  return true;
}

// Escape `</script>` and HTML comment terminators so a malicious or stray value
// inside the JSON payload can't break out of the surrounding <script> block.
// Agent verdicts used to create reactions. Keep their set only to clean old
// local comment files when a thread is reopened; new verdicts do not react.
const AGENT_STATUS_EMOJI = { applied: '✅', partial: '🟡', question: '❓', answered: '💬' };
// The emoji set the agent uses as a verdict marker — used by the per-version
// fold to strip a stale verdict off snapshots where the comment reads 'open'.
const AGENT_VERDICT_EMOJI = new Set(Object.values(AGENT_STATUS_EMOJI));
function isAnthropicCompanyMark(url) {
  return typeof url === 'string' && /(?:^|\/\/)(?:www\.)?github\.com\/anthropics(?:\.png)?(?:[/?#]|$)/i.test(url);
}
function logoForAgentLogin(login) {
  const key = String(login || '').toLowerCase();
  // xAI's published logomark (assets/grok_logo.svg, served at /grok_logo.svg).
  // NOT `github.com/xai-org.png`: that is the avatar of an org GitHub calls
  // "SpaceXAI Org", and it is the SpaceX X -- every Grok reply on a doc was
  // signed with another company's logo.
  if (key.includes('grok') || key.includes('xai')) return '/grok_logo.svg';
  if (key.includes('claude') || key.includes('anthropic')) return 'https://cdn.simpleicons.org/claude/d97757';
  if (key.includes('codex') || key.includes('openai') || key.includes('chatgpt') || key === 'gpt' || key.startsWith('gpt-')) {
    return 'https://github.com/openai.png';
  }
  if (key.includes('gemini') || key.includes('bard')) return 'https://cdn.simpleicons.org/googlegemini/8e75b2';
  if (key.includes('cursor') || key.includes('composer')) return 'https://cdn.simpleicons.org/cursor/000000';
  // tdoc project mark (assets/tdoc_logo.svg, served at /tdoc_logo.svg).
  return '/tdoc_logo.svg';
}

function isGenericAgentLogin(login) {
  const k = String(login || '').trim().toLowerCase();
  return !k || k === 'tdoc-agent' || k === 'agent';
}

function detectAgentRuntime(env) {
  const e = env || {};
  const present = (names) => names.some((n) => {
    const v = e[n];
    return v != null && String(v).trim() !== '';
  });
  // Session/host markers only — never API keys. Order is the priority when
  // more than one host is visible in the same process (rare).
  if (present(['GROK_AGENT', 'GROK_SESSION_ID', 'GROK_BUILD', 'XAI_AGENT'])) {
    return { login: 'grok', name: 'Grok' };
  }
  if (present(['CLAUDE_CODE', 'CLAUDE_SESSION_ID', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT'])) {
    return { login: 'claude', name: 'Claude' };
  }
  if (present(['CODEX_SESSION_ID', 'CODEX_CLI', 'OPENAI_CODEX', 'CODEX_HOME'])) {
    return { login: 'codex', name: 'Codex' };
  }
  if (present(['CURSOR_TRACE_ID', 'CURSOR_AGENT', 'COMPOSER_SESSION'])) {
    return { login: 'cursor', name: 'Cursor' };
  }
  if (present(['GEMINI_CLI', 'GEMINI_SESSION_ID'])) {
    return { login: 'gemini', name: 'Gemini' };
  }
  return null;
}

function agentIdentity(body = {}, env = {}) {
  const detected = detectAgentRuntime(env);
  const clean = (v, fallback) => {
    if (typeof v !== 'string') return fallback;
    const s = v.trim().slice(0, 80);
    return s || fallback;
  };
  const rawLogin = typeof (body.agent_login || body.agent_id) === 'string'
    ? String(body.agent_login || body.agent_id).trim()
    : '';
  const rawName = typeof body.agent_name === 'string' ? body.agent_name.trim() : '';
  const login = (!isGenericAgentLogin(rawLogin) ? rawLogin : '')
    || (detected && detected.login)
    || env.TDOC_AGENT_LOGIN
    || 'tdoc-agent';
  const name = (!isGenericAgentLogin(rawName) ? rawName : '')
    || (detected && detected.name)
    || env.TDOC_AGENT_NAME
    || login;
  let avatar = typeof body.agent_avatar_url === 'string' && /^https:\/\/[^ \n\r\t]+$/i.test(body.agent_avatar_url)
    ? body.agent_avatar_url
    : null;
  if (isAnthropicCompanyMark(avatar)) avatar = null;
  if (!avatar) avatar = logoForAgentLogin(login);
  return { kind: 'agent', login: clean(login, 'tdoc-agent'), name: clean(name, login), avatar_url: avatar };
}
function clearLegacyAgentReactions(target, actor = 'tdoc-agent') {
  if (!target.reactions) return;
  const agentUsers = new Set(['tdoc-agent', actor].filter(Boolean));
  for (const emoji of AGENT_VERDICT_EMOJI) {
    const users = target.reactions[emoji] || [];
    for (let i = users.length - 1; i >= 0; i--) {
      if (agentUsers.has(users[i])) users.splice(i, 1);
    }
    if (users.length === 0) delete target.reactions[emoji];
    else target.reactions[emoji] = users;
  }
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj).replace(/<\/script>/gi, '<\\/script>').replace(/<!--/g, '<\\!--');
}

// CSP (owner-manage-via-session hardening, mirrors worker/worker.js).
//
// Local docs are anonymous/no-auth by design, so this route isn't guarding a
// session cookie today — but the local server shares overlay.js with the
// published worker, and a doc authored locally is the same bytes that later
// get published. Blocking author <script>/onclick here too means what a doc
// author sees locally matches what ships (no "worked in dev, XSS in prod"
// surprise), and costs nothing since 0 published docs use <script>.
function cspHeader(nonce) {
  // frame-src 'self': the shell document embeds the author content only via the
  // same-origin /frame route (which is itself sandboxed to an opaque origin).
  // Locking it to 'self' means the shell can never be made to frame anything else.
  return `script-src 'nonce-${nonce}' 'strict-dynamic'; frame-src 'self'; object-src 'none'; base-uri 'none';`;
}

// Interactive islands (#138). Host documents keep cspHeader(); computation
// lives in a separately served HTML resource framed with sandbox="allow-scripts"
// (never allow-same-origin). srcdoc/blob inherit the parent CSP and cannot
// run author JS — these must be real URLs.
function isValidWidgetName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(name);
}
function widgetCspHeader() {
  // NO frame-ancestors: the author document embeds widgets from inside the
  // sandboxed /frame, whose origin is OPAQUE — 'self' can never match it, so
  // the browser would refuse every widget ("refused to connect"). The Sec-
  // Fetch-Dest gate (must load as an iframe), the widget's own sandbox
  // (opaque origin, no credentials), and enforceDocAccess remain the controls.
  return "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; object-src 'none'; base-uri 'none'; worker-src 'none'; form-action 'none'; sandbox allow-scripts";
}
function isWidgetFrameRequest(dest) {
  return String(dest || '').toLowerCase() === 'iframe';
}
function forceWidgetSandbox(html) {
  if (typeof html !== 'string') return html;
  return html.replace(/<iframe\b([^>]*?)>/gi, (full, attrs) => {
    const srcM = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (!srcM) return full;
    const src = String(srcM[1] || srcM[2] || srcM[3] || '').trim();
    let path;
    try {
      const u = new URL(src, 'https://tdoc-widget-src.invalid');
      if (u.hostname !== 'tdoc-widget-src.invalid') return full;
      path = u.pathname;
    } catch {
      return full;
    }
    if (!/^\/d\/[a-z0-9][a-z0-9-]{0,63}\/v\/\d+\/widget\/[a-z0-9][a-z0-9-]{0,63}\/?$/i.test(path)) return full;
    const stripped = attrs.replace(/\s*sandbox\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    return '<iframe sandbox="allow-scripts"' + stripped + '>';
  });
}

// --- Cross-origin iframe "shell" (single path; see PLAN.md). ---
// The author document is served from /d/<slug>/v/<n>/frame under a CSP `sandbox`
// (opaque origin) so its CSS/DOM can never touch the overlay chrome, which lives
// in the shell document. Same isolation mechanism as widget islands, applied to
// the whole doc. Only our own nonced scripts run in the frame (author JS stays
// inert, exactly as in the single-origin path); the sandbox directive is what
// makes the origin opaque.
function frameCspHeader(nonce) {
  return `script-src 'nonce-${nonce}' 'strict-dynamic'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts`;
}

// Reader CSS remains provider-enforced inside the isolated author frame.
// A table only scrolls sideways when it sits inside .tdoc-table-scroll, and
// adding that wrapper is the author's job. A document whose agent skipped it
// pushes the WHOLE page sideways on a phone — 482px of it on a real doc, with
// five tables and none of them wrapped. A table cannot be its own scroll
// container while it lays out as a table, so on narrow viewports it becomes a
// block that scrolls itself; wrapped tables keep the wrapper's behaviour.
//
// This rides in at serve time rather than living only in reader.css because
// documents bake their reader CSS at creation: changing that file alone fixes
// nothing that is already published. Kept byte-identical in server.js —
// test/reader-patch-drift.test.js holds the two together.
// A table only scrolls when it sits in .tdoc-table-scroll, and adding that
// wrapper was the author's job — a doc whose agent skipped it pushed the whole
// page sideways. CSS alone cannot fix that: making the table itself the scroller
// (display:block) leaves its row groups to size independently, and the header
// stops lining up with the body. Wrapping is the only thing that keeps all
// three — no page overflow, columns at their natural width, header aligned.
// Kept byte-identical in server.js; test/reader-patch-drift.test.js holds them
// together.
//
// One pass over the bytes. The first version lowercased the WHOLE document
// for every table tag it looked for, and tested "already wrapped" against
// everything emitted so far -- O(tables x bytes): 480ms of CPU on a 660KB
// report with forty tables, against Cloudflare's 10ms, so opening that doc
// was error 1102 every time. Now the tags are found with one case-insensitive
// regex walked forward, and only the bytes just before a table decide whether
// it is already wrapped (the wrapper tag must END there, so a window as long
// as any sane tag is the same test).
function wrapBareTables(html) {
  if (typeof html !== 'string' || html.indexOf('<table') === -1) return html;
  var tags = /<\/?table/gi;
  var next = function (from) { tags.lastIndex = from; return tags.exec(html); };
  var WINDOW = 4096;
  var out = [], i = 0, tail = '';
  while (i < html.length) {
    var m = next(i);
    while (m && m[0].length !== 6) m = next(m.index + 7);
    if (!m) { out.push(html.slice(i)); break; }
    var at = m.index;
    var before = html.slice(i, at);
    var context = tail + (before.length > WINDOW ? before.slice(-WINDOW) : before);
    var already = /<div[^>]*class="[^"]*tdoc-table-scroll[^"]*"[^>]*>\s*$/i.test(context);
    var depth = 0, j = at, end = -1;
    while (j < html.length) {
      var t = next(j);
      if (!t) break;
      if (t[0].length === 6) { depth++; j = t.index + 6; continue; }
      depth--;
      if (depth === 0) { end = html.indexOf('>', t.index); break; }
      j = t.index + 7;
    }
    if (end === -1) { out.push(html.slice(i)); break; }
    var table = html.slice(at, end + 1);
    var piece = before + (already ? table : '<div class="tdoc-table-scroll">' + table + '</div>');
    out.push(piece);
    tail = piece.length > WINDOW ? piece.slice(-WINDOW) : (tail + piece).slice(-WINDOW);
    i = end + 1;
  }
  return out.join('');
}

// Sheets: while the sheets viewer is on its way, only the first 200 rows of a
// <table data-tdoc-sheet> are laid out; laying out all of a 10,000-row table
// first took the frame 7 seconds. A provider style baked into a sheet doc's
// frame only, removed by server/sheets-loader.js in compare mode (no viewer
// there) or when the viewer fails, and by the viewer once it is mounted, so
// no row is ever lost to it. Kept byte-identical in server.js and worker.js
// (test/sheets-size.test.js).
const SHEETS_PENDING_STYLE = '<style id="tdoc-sheets-pending" data-tdoc-provider>table[data-tdoc-sheet]>tbody>tr:nth-child(n+201){display:none}</style>';
function withSheetsPending(body) {
  if (body.indexOf('data-tdoc-sheet') === -1 || body.indexOf('id="tdoc-sheets-pending"') !== -1) return body;
  return /<head[^>]*>/i.test(body) ? body.replace(/<head[^>]*>/i, (open) => `${open}${SHEETS_PENDING_STYLE}`) : SHEETS_PENDING_STYLE + body;
}
// The table rules restate reader.css's table look for documents baked with
// the old one (filled cells, 8px radius, 3px gutters), which drew a white "+"
// at every cell corner once an author collapsed the table. They sit at type
// specificity so they beat that baked :where() block, while any author rule
// (which always comes later in the document) still wins; custom designs are
// left alone.
const READER_PATCH_CSS = ':where(html){-webkit-text-size-adjust:100%;text-size-adjust:100%}:where(body){overflow-wrap:anywhere}:where(body table){overflow-wrap:normal}.tdoc-table-scroll{max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}.tdoc-table-scroll>table{max-width:none}:where(html:not([data-tdoc-design=custom]) body) table{border-collapse:collapse;border-spacing:0}:where(html:not([data-tdoc-design=custom]) body) :is(th,td){background:transparent;border-radius:0;border:0;border-bottom:1px solid var(--td-line,#e8e7e3)}:where(html:not([data-tdoc-design=custom]) body) th{background:var(--td-th-bg,#f0f0ee)}';

const READER_CSS_PATH = path.join(__dirname, 'reader.css');
function readerCss() {
  try { return fs.readFileSync(READER_CSS_PATH, 'utf8'); } catch { return ''; }
}

// Local preview of the landing header's live star count (from main). Production
// fetches this in the Cloudflare Worker (edge-cached); here we refresh hourly.
// Threaded into the shell cfg so a landing bar variant can consume it.
let cachedStars = null;
async function refreshStars() {
  try {
    const r = await fetch('https://api.github.com/repos/tornado-doc/tdoc', { headers: { 'User-Agent': 'tdoc-local', 'Accept': 'application/vnd.github+json' } });
    if (r.ok) { const d = await r.json(); const n = Number(d && d.stargazers_count); if (Number.isFinite(n)) cachedStars = n; }
  } catch {}
}
refreshStars(); const _starTimer = setInterval(refreshStars, 3600e3); if (_starTimer.unref) _starTimer.unref();

// P1: the shell renders a top bar + embeds the author frame. P2 adds the
// postMessage anchoring bridge + comment chrome (composer/pins/cards) here.
function shellDocument(slug, version, nonce, reqUrl) {
  let title = slug, versions = [{ n: version }];
  let latestVersion = version;
  let rawHtml = '';
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(ROOT, slug, 'meta.json'), 'utf8'));
    if (meta && meta.title) title = meta.title;
    if (Array.isArray(meta.versions) && meta.versions.length) versions = meta.versions.map((v) => ({ n: v.n }));
    latestVersion = latestLocalVersion(slug, meta) || version;
  } catch {}
  try {
    rawHtml = fs.readFileSync(path.join(ROOT, slug, `v${version}`, 'index.html'), 'utf8');
  } catch {}
  const nonceAttr = nonce ? ` nonce="${nonce}"` : '';
  const ident = e2eIdentity();
  const isOwner = !!(ident && E2E_OWNER && ident.login.toLowerCase() === E2E_OWNER.toLowerCase());
  const isLanding = slug === 'tornado-doc';
  const frameSrc = `/d/${encodeURIComponent(slug)}/v/${version}/frame${isLanding ? '?tdoc_site=1&tdoc_demo=1' : ''}`;
  const cfgJson = safeJsonForScript({
    slug,
    title,
    version,
    mode: 'local',
    versions,
    identity: ident,
    // The local server is anonymous by design and records nobody as a document's
    // owner, so there is never a name to show here. Declared rather than omitted
    // so the shell reads the same shape from both hosts.
    author: null,
    isOwner,
    canEdit: !isLanding && Number(version) === Number(latestVersion),
    canComment: true,
    authConfigured: false,
    webAuth: false,
    isLanding,
    // Local twin of the worker's: the internal bar goes on every page a walk
    // passes through, and a walk starts at the landing page.
    debug: localDebugAccount(),
    onboarding: ONBOARD_SLUGS.has(slug),
    // Local preview is anonymous by design and always may comment.
    signInToComment: false,
    stars: cachedStars,
  });
  let pageUrl = '';
  try {
    const u = reqUrl ? new URL(reqUrl) : null;
    if (u) {
      pageUrl = isLanding && (u.pathname === '/' || u.pathname === '')
        ? `${u.origin}/`
        : `${u.origin}/d/${encodeURIComponent(slug)}/v/${version}`;
    }
  } catch {}
  const description = (SHELL.excerptFromHtml && SHELL.excerptFromHtml(rawHtml, 180)) || '';
  // The site pages share the designed 1200x630 card, as on the worker
  // (HOME_CARD_PATH there); every other local doc keeps the square logo.
  const isSitePage = SITE_PAGE_SLUGS.has(slug);
  const seo = pageUrl ? {
    title: isLanding ? HOME_SEO_TITLE : title,
    description: isLanding
      ? HOME_SEO_DESCRIPTION
      : (description || 'A local tdoc.'),
    url: pageUrl,
    image: `${new URL(pageUrl).origin}${isSitePage ? HOME_CARD_PATH : '/tdoc_logo-v2.png'}`,
    ...(isSitePage ? { image_large: true, image_width: 1200, image_height: 630, image_alt: HOME_CARD_ALT } : {}),
    type: isLanding ? 'website' : 'article',
  } : null;
  return SHELL.shellHtml({
    title: isLanding ? HOME_SEO_TITLE : title,
    nonceAttr,
    cfgJson,
    // The same "you're viewing v<n>" strip the worker shows: a doc with a
    // newer version says so here too, so an agent's v2 is never mistaken
    // for silence on v1.
    bootJson: safeJsonForScript({
      frameSrc,
      oldVersion: (!isLanding && Number(version) < Number(latestVersion))
        ? { current: Number(version), latest: Number(latestVersion), latestUrl: `/d/${encodeURIComponent(slug)}/v/${latestVersion}` }
        : null,
    }),
    runtimeJsPath: SHELL_RUNTIME.js.path,
    runtimeCssPath: SHELL_RUNTIME.css.path,
    seo,
  });
}

// What a local doc is (shared/doc-type.mjs, the rule the hosted list and the
// sheets viewer use): the stamp a hosted meta carries when it holds under
// this version of the rule, else read off the head of the local file.
let DocTypeRule = null;
function docTypeRule() {
  if (!DocTypeRule) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'shared', 'doc-type.mjs'), 'utf8').replace(/^export /gm, '');
    DocTypeRule = new Function(`${src}\nreturn { DOC_TYPE_VERSION, docTypeFromHtml };`)();
  }
  return DocTypeRule;
}
function localDocType(slug, latest, preview) {
  const rule = docTypeRule();
  const kind = preview.kind === 'sheet' || preview.kind === 'slides' || preview.kind === 'doc' ? preview.kind : '';
  // A v1 stamp (no kind_v) of doc or slides still holds; only its "sheet" is not trusted.
  const v = preview.kind_v === undefined ? 1 : Number(preview.kind_v);
  if (kind && (v === rule.DOC_TYPE_VERSION || (v === 1 && kind !== 'sheet'))) return kind;
  let fd = null;
  try {
    fd = fs.openSync(path.join(ROOT, slug, `v${latest}`, 'index.html'), 'r');
    const buf = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return rule.docTypeFromHtml(buf.subarray(0, n).toString('utf8'));
  } catch {
    return 'doc';
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch {}
  }
}

function localDocsData() {
  const docs = [];
  for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory() || !safeSlug(entry.name)) continue;
    const slug = entry.name;
    const meta = readJson(path.join(ROOT, slug, 'meta.json'), {});
    const versions = Array.isArray(meta.versions) ? meta.versions : [];
    const latest = versions.length
      ? Number(versions[versions.length - 1].n) || 1
      : fs.readdirSync(path.join(ROOT, slug), { withFileTypes: true })
        .filter((item) => item.isDirectory() && /^v\d+$/.test(item.name))
        .map((item) => Number(item.name.slice(1))).sort((a, b) => b - a)[0] || 1;
    const created = meta.created || versions[0]?.created || '';
    const updated = versions[versions.length - 1]?.created || created;
    // The same preview the hosted catalog carries, when a local meta has one.
    const preview = meta.preview && typeof meta.preview === 'object' ? meta.preview : {};
    const excerpt = typeof preview.excerpt === 'string' ? preview.excerpt.slice(0, 220) : '';
    const image = typeof preview.image === 'string' && /^(?:https?:\/\/|\/)/i.test(preview.image) ? preview.image : '';
    const docType = localDocType(slug, latest, preview);
    docs.push({ slug, title: meta.title || slug, latest, created, updated, owner: '', starred: false, folder: '', excerpt, image, doc_type: docType });
  }
  docs.sort((a, b) => String(b.updated).localeCompare(String(a.updated)) || a.title.localeCompare(b.title));
  return { docs, recent: [], starred: [], folders: [] };
}

// Same allowlist variable as the worker. Locally there is one anonymous
// identity, so the flag is on when the variable names anybody at all.
const DEBUG_STATES = ['new', 'started', 'connected', 'published', 'commented', 'revised'];
function debugRecord(state, at, firstDoc) {
  const doc = firstDoc || null;
  switch (state) {
    case 'new': return {};
    case 'started': return { started: at };
    case 'connected': return { started: at, agent_connected: at };
    case 'published': return { started: at, agent_connected: at, published_first: at, first_doc: doc };
    case 'commented': return { started: at, agent_connected: at, published_first: at, first_doc: doc, commented: at };
    case 'revised': return { started: at, agent_connected: at, published_first: at, first_doc: doc, commented: at, revised: at };
    default: return null;
  }
}

function localDebugAccount() {
  return String(process.env.TDOC_DEBUG_ACCOUNTS || '').trim().length > 0;
}

// `/setup` locally, so the gate can be driven against the local server the
// same way the hosted one is. The local host is anonymous by design, so the
// identity is whatever TDOC_E2E_USER gives us.
function localSetupDocument(nonce, step) {
  const nonceAttr = nonce ? ` nonce="${nonce}"` : '';
  return SHELL.appHtml({
    // One title for both steps -- see the worker's twin. `?step=doc` is a
    // request, not a fact, and a tab reading "make a doc" over a screen headed
    // "Connect your agent" is the URL talking over the product.
    title: 'tdoc - set up',
    nonceAttr,
    runtimeJsPath: SHELL_RUNTIME.js.path,
    runtimeCssPath: SHELL_RUNTIME.css.path,
    bootJson: safeJsonForScript({
      page: 'setup',
      step: step === 'doc' ? 'doc' : 'connect',
      identity: e2eIdentity(),
      oidcAuth: false,
      oidcLabel: '',
      debug: localDebugAccount(),
    }),
  });
}

function localHubDocument(nonce) {
  const nonceAttr = nonce ? ` nonce="${nonce}"` : '';
  return SHELL.appHtml({
    title: 'My docs',
    nonceAttr,
    runtimeJsPath: SHELL_RUNTIME.js.path,
    runtimeCssPath: SHELL_RUNTIME.css.path,
    bootJson: safeJsonForScript({
      page: 'docs-hub',
      identity: e2eIdentity(),
      capabilities: { folders: false, delete: false, star: false, create: true },
      ...localDocsData(),
    }),
  });
}


// Always returns an array for a comments file. A comments.json that parses to a
// non-array (corrupt / hand-edited to `{}`) would otherwise crash the .filter/
// .find/.push that follow every read (#33 hardening).
function readCommentFile(file) {
  const v = readJson(file, []);
  return Array.isArray(v) ? v : [];
}

// Live reply activity, separate from the document version snapshot.
function commentThreadActivity(comment) {
  const activity = { agent_at: null, human_at: null };
  const replies = [...(Array.isArray(comment.replies) ? comment.replies : []), ...(Array.isArray(comment.events)
    ? comment.events.filter(e => e && e.kind === 'reply_added' && e.reply).map(e => ({ ...e.reply, created: e.at }))
    : [])];
  for (const item of [comment, ...replies]) {
    if (!item) continue;
    const agent = item.author?.kind === 'agent' || item.author?.kind === 'system' || (item !== comment && item.agent_status);
    if (agent && item === comment) continue;
    const key = agent ? 'agent_at' : 'human_at';
    const at = Date.parse(item.created || '');
    if (Number.isFinite(at) && at > (Date.parse(activity[key] || '') || 0)) activity[key] = item.created;
  }
  return activity;
}

// Fold the flat comment list to a per-version SNAPSHOT, matching the worker's
// event-fold semantics (worker.js snapshotAt): reading a doc "as of version N"
// shows each comment exactly as it existed then. The local store is a flat
// record (not an event log), but it carries enough fields to fold:
//   - created_in > N        → the comment didn't exist yet → hide it.
//   - applied_in > N        → it wasn't resolved yet at N → show status 'open'
//                             and drop applied_in (no "✓ fixed" on a past version).
//   - replies made after N  → fold out (a reply added in v4 isn't on v3).
// Without this the local dev server returned the LATEST status for every
// version, so resolving a comment in v4 made it look resolved on v2/v3 too.
function foldCommentsAtVersion(comments, version) {
  const V = Number(version);
  if (!Number.isFinite(V)) return comments; // no version → latest state (back-compat)
  const out = [];
  for (const c of comments) {
    const createdIn = Number(c.created_in != null ? c.created_in : c.version) || 1;
    if (createdIn > V) continue; // didn't exist yet at version V
    const appliedIn = c.applied_in != null ? Number(c.applied_in) : null;
    const resolvedByV = c.status === 'applied' && appliedIn != null && appliedIn <= V;
    // Reactions are stored flat (no per-reaction version), so spreading `...c`
    // would carry the CURRENT reactions — including the agent verdict emoji
    // (✅/🟡/❓ written by the old agent-reaction path) — onto every past snapshot. On a
    // version where the comment folds to 'open' that's a contradictory
    // "resolved" emoji, so drop the agent verdict there.
    let reactions = c.reactions;
    if (!resolvedByV && reactions) {
      const filtered = {};
      for (const [emoji, users] of Object.entries(reactions)) {
        const agentActor = c.agent_actor || 'tdoc-agent';
        const rest = Array.isArray(users) ? users.filter(u => !((u === 'tdoc-agent' || u === agentActor) && AGENT_VERDICT_EMOJI.has(emoji))) : users;
        if (rest && rest.length) filtered[emoji] = rest;
      }
      reactions = filtered;
    }
    const snap = {
      ...c,
      status: resolvedByV ? 'applied' : 'open',
      applied_in: resolvedByV ? appliedIn : undefined,
      reactions,
      replies: Array.isArray(c.replies)
        ? c.replies.filter(r => (Number(r.version != null ? r.version : createdIn) || createdIn) <= V)
        : [],
    };
    out.push(snap);
  }
  return out;
}
function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function indexPage() {
  const slugs = fs.readdirSync(ROOT).filter(f => {
    try { return fs.statSync(path.join(ROOT, f)).isDirectory() && !f.startsWith('.'); }
    catch { return false; }
  });
  const rows = slugs.map(slug => {
    const meta = readJson(path.join(ROOT, slug, 'meta.json'), { title: slug, versions: [] });
    const latest = meta.versions?.[meta.versions.length - 1]?.n || 1;
    const versionCount = Array.isArray(meta.versions) && meta.versions.length ? meta.versions.length : 1;
    return `<tr>
      <td><a href="/d/${encodeURIComponent(slug)}/v/${latest}">${escHtml(meta.title || slug)}</a></td>
      <td>${escHtml(slug)}</td>
      <td>v${latest}</td>
      <td><button class="del" data-slug="${escHtml(slug)}" data-versions="${versionCount}">Delete</button></td>
    </tr>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>tdoc</title>
<style>
  :root {
    --td-accent: #1652f0; --td-accent-hover: #1245d0;
    --td-danger: #b42318; --td-danger-hover: #931c14;
    --td-ink: #111; --td-muted: #666; --td-line: #eee;
  }
  body { font: 15px system-ui, -apple-system, sans-serif; max-width: 760px; margin: 60px auto; padding: 0 20px; color: var(--td-ink); }
  h1 { font-size: 28px; margin: 0 0 4px; color: var(--td-accent); }
  .sub { color: var(--td-muted); margin: 0 0 32px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--td-line); }
  th { font-size: 12px; text-transform: uppercase; color: #888; letter-spacing: 0.04em; }
  a { color: var(--td-accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  .empty { color: #888; padding: 40px 0; text-align: center; }
  .del { font: 12px system-ui; color: var(--td-danger); background: none; border: 1px solid #e0c9c9; border-radius: 6px; padding: 3px 9px; cursor: pointer; transition: background .12s, color .12s; }
  .del:hover { background: var(--td-danger); color: #fff; border-color: var(--td-danger); }
  /* Styled confirm modal — replaces window.confirm() (JUL-36). Standalone
     copy of the doc overlay's .tdoc-modal-bg/.tdoc-modal visual language;
     this page doesn't load overlay.js. */
  .tdoc-modal-bg { position: fixed; inset: 0; background: rgba(0,0,0,0.55); z-index: 1000; display: flex; align-items: center; justify-content: center; font: 14px system-ui, sans-serif; }
  .tdoc-modal { background: #fff; color: var(--td-ink); border-radius: 12px; padding: 26px; width: 420px; max-width: calc(100vw - 32px); box-shadow: 0 20px 60px rgba(0,0,0,0.3); }
  .tdoc-modal h3 { margin: 0 0 10px; font-size: 18px; }
  .tdoc-modal p { margin: 0 0 14px; color: #444; line-height: 1.5; }
  .tdoc-modal .actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 6px; }
  .tdoc-modal button { font: inherit; cursor: pointer; padding: 8px 16px; border-radius: 6px; border: 1px solid #ccc; background: #fff; }
  .tdoc-modal button.danger { background: var(--td-danger); border-color: var(--td-danger); color: #fff; }
  .tdoc-modal button.danger:hover { background: var(--td-danger-hover); border-color: var(--td-danger-hover); }
</style></head><body>
<h1>tdoc</h1><p class="sub">Prompt-native documents.</p>
${slugs.length === 0 ? '<p class="empty">No docs yet. Try <code>/tdoc new &lt;prompt&gt;</code>.</p>' :
  `<table><thead><tr><th>Title</th><th>Slug</th><th>Version</th><th></th></tr></thead><tbody>${rows}</tbody></table>`}
<script>
function showConfirm({ title, body, confirmLabel, danger }) {
  return new Promise((resolve) => {
    const bg = document.createElement('div');
    bg.className = 'tdoc-modal-bg';
    bg.innerHTML = '<div class="tdoc-modal">' +
      '<h3></h3><p></p>' +
      '<div class="actions">' +
        '<button type="button" data-act="cancel">Cancel</button>' +
        '<button type="button" data-act="go"></button>' +
      '</div></div>';
    bg.querySelector('h3').textContent = title;
    bg.querySelector('p').innerHTML = body;
    const goBtn = bg.querySelector('[data-act="go"]');
    goBtn.textContent = confirmLabel;
    if (danger) goBtn.className = 'danger';
    const done = (v) => { bg.remove(); resolve(v); };
    bg.querySelector('[data-act="cancel"]').onclick = () => done(false);
    bg.addEventListener('click', (e) => { if (e.target === bg) done(false); });
    goBtn.onclick = () => done(true);
    document.body.appendChild(bg);
  });
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('.del');
  if (!b) return;
  const slug = b.dataset.slug;
  let comments = 0;
  try {
    const r = await fetch('/api/comments?slug=' + encodeURIComponent(slug));
    if (r.ok) {
      const list = await r.json();
      if (Array.isArray(list)) {
        for (const c of list) comments += 1 + (Array.isArray(c.replies) ? c.replies.length : 0);
      }
    }
  } catch {}
  // Irreversible: name exactly what disappears before acting.
  const proceed = await showConfirm({
    title: 'Delete "' + slug + '"?',
    body: 'This permanently removes <b>' + b.dataset.versions + ' version(s)</b> and <b>' + comments +
      ' comment(s)</b> — the local copy AND the published copy (if any). No undo.',
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!proceed) return;
  b.disabled = true; b.textContent = 'Deleting…';
  const r = await fetch('/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug }) });
  if (r.ok) { b.closest('tr').remove(); }
  else { const d = await r.json().catch(() => ({})); alert('Delete failed: ' + (d.error || r.status)); b.disabled = false; b.textContent = 'Delete'; }
});
</script>
</body></html>`;
}

const server = http.createServer(async (req, res) => {
 try {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;

  // `service` is the identity marker health checks grep for — a foreign
  // process answering 200 on this port must not pass as tdoc (seen in the
  // wild: a daemon from another product bound 7878).
  if (p === '/api/ping') return json(res, 200, { ok: true, service: 'tdoc' });

  // The feedback client (#564) runs inside a localhost app on another port
  // and fetches us cross-origin. Only a local origin is answered, the same
  // set isLocalMutation trusts; the worker's door is `*`.
  const requestOrigin = req.headers['origin'];
  if (requestOrigin && isLocalOrigin(requestOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  }

  // ---- product feedback (#564), the local twin: identity is TDOC_E2E_USER,
  // the "token" just names the space, and a space is a doc dir like any other.
  // The push service worker (#771). The local server never sends a push, so
  // /api/push/key is absent and the page keeps its open-tab alerts; the
  // worker script is still served so the shell's registration path is real.
  if (p === '/tdoc-sw.js' && (req.method === 'GET' || req.method === 'HEAD')) {
    const file = path.join(__dirname, 'runtime', 'tdoc-sw.js');
    if (!fs.existsSync(file)) return send(res, 404, 'push worker is not built: npm run build:sw');
    return send(res, 200, req.method === 'HEAD' ? '' : fs.readFileSync(file), {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Service-Worker-Allowed': '/',
      'X-Content-Type-Options': 'nosniff',
    });
  }
  // The sheets viewer, fetched by a doc frame that holds a sheet
  // (server/sheets-loader.js). Read per request so an edit shows on reload;
  // the hashed URL is what the worker caches for a year.
  if (p === '/sheets-viewer.js' && (req.method === 'GET' || req.method === 'HEAD')) {
    const source = sheetsViewerSource();
    return send(res, 200, req.method === 'HEAD' ? '' : source, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Tdoc-Sheets-Version': sheetsViewerVersion(source),
    });
  }
  // The sheet embed viewer (server/sheet-embed-loader.js fetches it). Read
  // per request so an edit shows on reload.
  if (p === '/sheet-embed.js' && (req.method === 'GET' || req.method === 'HEAD')) {
    const source = sheetEmbedViewerSource();
    return send(res, 200, req.method === 'HEAD' ? '' : source, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
  }
  if (p === '/feedback.js' && (req.method === 'GET' || req.method === 'HEAD')) {
    const file = path.join(__dirname, 'runtime', 'feedback.js');
    if (!fs.existsSync(file)) return send(res, 404, 'feedback client is not built: npm run build:feedback');
    return send(res, 200, req.method === 'HEAD' ? '' : fs.readFileSync(file), {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
  }
  if (p === '/feedback' && req.method === 'GET') {
    const base = `http://localhost:${Number(PORT) || 7878}`;
    const bookmarklet = `javascript:(function(){if(window.tdocFeedback){window.tdocFeedback.toggle();return}var s=document.createElement('script');s.src='${base}/feedback.js?b='+Date.now();s.async=true;s.setAttribute('data-tdoc-open','1');document.documentElement.appendChild(s)})()`;
    return send(res, 200, `<!doctype html><meta charset="utf-8"><title>tdoc Feedback (local)</title>
<main style="font:16px/1.6 system-ui;max-width:40rem;margin:3rem auto;padding:0 1.5rem">
<h1>tdoc Feedback</h1>
<p>Drag this to your bookmarks bar, then click it on any page of your app:</p>
<p><a id="bookmarklet" href="${escHtml(bookmarklet)}" style="display:inline-block;background:#2f5bea;color:#fff;text-decoration:none;font-weight:600;padding:.6rem 1.1rem;border-radius:8px">🌪️ tdoc</a></p>
<p>Or add <code>&lt;script src="${escHtml(base)}/feedback.js"&gt;&lt;/script&gt;</code> to the app.</p>
</main>`, { 'Content-Type': 'text/html; charset=utf-8' });
  }
  if (p === '/feedback/connect' && req.method === 'GET') {
    const origin = feedbackOriginLocal(url.searchParams.get('origin'));
    if (!origin) return send(res, 400, 'origin required');
    // No sign-in locally: connect straight away and hand the opener its token.
    return send(res, 200, `<!doctype html><meta charset="utf-8"><title>Connect tdoc Feedback</title>
<main style="font:16px/1.6 system-ui;max-width:32rem;margin:3rem auto;padding:0 1.5rem"><h1>tdoc Feedback</h1><p id="status">Connecting…</p></main>
<script>
(function () {
  var origin = ${JSON.stringify(origin)};
  var status = document.getElementById('status');
  fetch('/api/feedback/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ origin: origin }) })
    .then(function (r) { return r.json(); })
    .then(function (session) {
      if (!session || !session.token) { status.textContent = (session && session.error) || 'Could not connect'; return; }
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage({ type: 'tdoc-feedback-connected', origin: origin, session: session }, origin);
        status.textContent = 'Connected. You can close this window.';
        setTimeout(function () { window.close(); }, 400);
      } else status.textContent = 'Connected. Go back to your app and click the tdoc button again.';
    })
    .catch(function (e) { status.textContent = String(e && e.message || e); });
})();
</script>`, { 'Content-Type': 'text/html; charset=utf-8' });
  }
  if (p === '/api/feedback/connect' && req.method === 'POST') {
    if (!isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    const body = await readBody(req);
    const origin = feedbackOriginLocal(body.origin);
    if (!origin) return json(res, 400, { error: 'invalid_origin' });
    const slug = body.slug ? safeSlug(body.slug) : `feedback-${new URL(origin).host.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
    if (!slug) return json(res, 400, { error: 'invalid_slug' });
    const docRoot = path.join(ROOT, slug);
    if (!fs.existsSync(path.join(docRoot, 'meta.json'))) {
      if (body.slug) return json(res, 404, { error: 'not_found' });
      const now = new Date().toISOString();
      fs.mkdirSync(path.join(docRoot, 'v1'), { recursive: true });
      fs.writeFileSync(path.join(docRoot, 'v1', 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Feedback · ${escHtml(new URL(origin).host)}</title></head><body><main style="font:17px/1.75 system-ui;max-width:46rem;margin:0 auto;padding:4.5rem 1.5rem"><h1>Feedback · ${escHtml(new URL(origin).host)}</h1><p>Product feedback left on <a href="${escHtml(origin)}">${escHtml(origin)}</a>.</p></main></body></html>\n`);
      fs.writeFileSync(path.join(docRoot, 'meta.json'), JSON.stringify({
        title: `Feedback · ${new URL(origin).host}`,
        created_from: 'feedback',
        feedback: { origin },
        slug,
        created: now,
        versions: [{ n: 1, created: now, prompt: `Feedback space for ${origin}`, source: 'browser', ...(E2E_USER ? { author: E2E_USER } : {}) }],
      }, null, 2) + '\n');
    }
    return json(res, 200, { ...feedbackSessionLocal(slug), token: `local_${slug}` });
  }
  if (p === '/api/feedback/session' && req.method === 'GET') {
    const m = /^Bearer\s+local_([a-z0-9-]+)$/i.exec(req.headers['authorization'] || '');
    const slug = m ? safeSlug(m[1]) : null;
    if (!slug || !fs.existsSync(path.join(ROOT, slug, 'meta.json'))) return json(res, 401, { error: 'sign_in_required' });
    return json(res, 200, { ...feedbackSessionLocal(slug), can_comment: true });
  }

  if (p === '/api/notifications' && req.method === 'GET') {
    const ident = e2eIdentity();
    if (!ident) return json(res, 401, { error: 'sign_in_required' });
    // Rows whose threads were already seen go read when the list opens.
    for (const [key, seen] of LOCAL_THREAD_SEEN) {
      const [slug, login] = key.split('\n');
      if (login === ident.login) localInboxSeen(login, slug, seen);
    }
    const inbox = readJson(inboxFile(ident.login), { items: [] });
    // Newest first, read or not (ties by id); a row past the unread age is
    // listed read; `?filter=unread` the unread comment, reply and mention
    // rows alone (the worker's pageInbox).
    const items = (Array.isArray(inbox.items) ? inbox.items.filter(Boolean) : [])
      .map((i) => (i.read || localRowUnread(i) ? i : { ...i, read: true, aged: true }));
    const unread = items.filter(i => !i.read);
    const ordered = (url.searchParams.get('filter') === 'unread' ? unread.filter((i) => ['comment', 'reply', 'mention'].includes(i.kind)) : items).slice()
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')) || String(b.id || '').localeCompare(String(a.id || '')));
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
    return json(res, 200, {
      items: ordered.slice(offset, offset + 20),
      unread: unread.length,
      has_more: offset + 20 < ordered.length,
    });
  }
  if (p === '/api/notifications/unread' && req.method === 'GET') {
    const ident = e2eIdentity();
    if (!ident) return json(res, 401, { error: 'sign_in_required' });
    const inbox = readJson(inboxFile(ident.login), { items: [] });
    const items = Array.isArray(inbox.items) ? inbox.items : [];
    return json(res, 200, { unread: items.filter(localRowUnread).length });
  }
  if (p === '/api/notifications/read' && req.method === 'POST') {
    const ident = e2eIdentity();
    if (!ident) return json(res, 401, { error: 'sign_in_required' });
    const body = await readBody(req);
    const file = inboxFile(ident.login);
    const inbox = readJson(file, { items: [] });
    const turned = [];
    const items = (Array.isArray(inbox.items) ? inbox.items : []).map((i) => {
      const out = localMarkRow(i, body);
      if (out !== i && i && !i.read) turned.push(out);
      return out;
    });
    localBellSeen(ident.login, turned);
    writeJson(file, { items });
    return json(res, 200, { ok: true, unread: items.filter(i => i && !i.read).length });
  }

  if (p === '/favicon.svg') {
    const logoPath = path.join(__dirname, '..', 'assets', 'favicon.svg');
    if (!fs.existsSync(logoPath)) return send(res, 404, 'not found');
    return send(res, 200, fs.readFileSync(logoPath), {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
  }

  // Home-screen icons and the manifest that points at them (server/shell.js).
  const HOME_ICONS = {
    '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
    '/apple-touch-icon-v3.png': ['apple-touch-icon-v3.png', 'image/png'],
    '/icon-192.png': ['icon-192.png', 'image/png'],
    '/icon-192-v3.png': ['icon-192-v3.png', 'image/png'],
    '/icon-512.png': ['icon-512.png', 'image/png'],
    '/icon-512-v3.png': ['icon-512-v3.png', 'image/png'],
    '/site.webmanifest': ['site.webmanifest', 'application/manifest+json; charset=utf-8'],
  };
  if (HOME_ICONS[p]) {
    const [name, type] = HOME_ICONS[p];
    const iconPath = path.join(__dirname, '..', 'assets', name);
    if (!fs.existsSync(iconPath)) return send(res, 404, 'not found');
    return send(res, 200, fs.readFileSync(iconPath), {
      'Content-Type': type,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
  }

  if (p === '/mac/wallpaper.jpg') {
    const wp = path.join(__dirname, '..', 'assets', 'mac-wallpaper.jpg');
    if (!fs.existsSync(wp)) return send(res, 404, 'not found');
    return send(res, 200, fs.readFileSync(wp), {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
  }
  // The dock's four fixed apps, the real artwork off a Mac. The worker inlines
  // these as base64; here they are read from the same files on disk.
  const macIcon = p.match(/^\/mac\/(finder|safari|messages|trash|claude|codex|grok|downloads)\.png$/);
  if (macIcon) {
    const iconPath = path.join(__dirname, '..', 'assets', `mac-${macIcon[1]}.png`);
    if (!fs.existsSync(iconPath)) return send(res, 404, 'not found');
    return send(res, 200, fs.readFileSync(iconPath), {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
  }
  if (p === '/tdoc_logo.svg') {
    const logoPath = path.join(__dirname, '..', 'assets', 'tdoc_logo.svg');
    if (!fs.existsSync(logoPath)) return send(res, 404, 'not found');
    return send(res, 200, fs.readFileSync(logoPath), {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
  }
  if (p === '/grok_logo.svg') {
    const logoPath = path.join(__dirname, '..', 'assets', 'grok_logo.svg');
    if (!fs.existsSync(logoPath)) return send(res, 404, 'not found');
    return send(res, 200, fs.readFileSync(logoPath), {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
  }
  if (p === HOME_CARD_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
    const cardPath = path.join(__dirname, '..', 'assets', HOME_CARD_PATH.slice(1));
    if (!fs.existsSync(cardPath)) return send(res, 404, 'not found');
    return send(res, 200, req.method === 'HEAD' ? '' : fs.readFileSync(cardPath), {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
  }
  if (p === '/tdoc_logo.png' || p === '/tdoc_logo-v2.png') {
    const name = p === '/tdoc_logo-v2.png' ? 'tdoc_logo-v2.png' : 'tdoc_logo.png';
    const logoPath = path.join(__dirname, '..', 'assets', name);
    if (!fs.existsSync(logoPath)) return send(res, 404, 'not found');
    return send(res, 200, fs.readFileSync(logoPath), {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=86400',
    });
  }

  const runtimeAsset = SHELL_RUNTIME.all.find((asset) => asset.path === p);
  if (runtimeAsset && (req.method === 'GET' || req.method === 'HEAD')) {
    const body = req.method === 'HEAD' ? '' : fs.readFileSync(runtimeAsset.file);
    return send(res, 200, body, {
      'Content-Type': runtimeAsset.type,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
  }

  if (p === '/api/onboarding/state' && req.method === 'POST') {
    if (!localDebugAccount()) return send(res, 403, JSON.stringify({ error: 'forbidden' }), { 'Content-Type': 'application/json' });
    let parsed = {};
    try { parsed = JSON.parse((await readBody(req)) || '{}'); } catch {}
    const state = typeof parsed.state === 'string' ? parsed.state : '';
    if (!DEBUG_STATES.includes(state)) {
      return send(res, 400, JSON.stringify({ error: 'unknown_state', states: DEBUG_STATES }), { 'Content-Type': 'application/json' });
    }
    const prior = readJson(ONBOARDING_FILE, {}).record || {};
    const next = debugRecord(state, new Date().toISOString(), prior.first_doc);
    writeJson(ONBOARDING_FILE, { record: next });
    // Replay, local twin. There is no hosted credential here -- this host is
    // anonymous by design -- so `unpair` has nothing to take away; `purge`
    // removes the journey's doc so a second walk starts on an empty list.
    const cleared = { tokens: 0, doc: null };
    if (parsed.purge === true && prior.first_doc) {
      const dir = path.join(ROOT, prior.first_doc);
      try {
        if (fs.existsSync(dir) && !ONBOARD_SLUGS.has(prior.first_doc)) {
          fs.rmSync(dir, { recursive: true, force: true });
          cleared.doc = prior.first_doc;
        }
      } catch {}
    }
    return send(res, 200, JSON.stringify({ ok: true, state, record: next, cleared }), { 'Content-Type': 'application/json' });
  }

  if (p === '/setup' && (req.method === 'GET' || req.method === 'HEAD')) {
    const nonce = crypto.randomBytes(16).toString('hex');
    const step = url.searchParams.get('step') === 'doc' ? 'doc' : 'connect';
    return send(res, 200, req.method === 'HEAD' ? '' : localSetupDocument(nonce, step), {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': cspHeader(nonce),
    });
  }

  if ((p === '/' || p === '/me') && (req.method === 'GET' || req.method === 'HEAD')) {
    const nonce = crypto.randomBytes(16).toString('hex');
    return send(res, 200, req.method === 'HEAD' ? '' : localHubDocument(nonce), {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': cspHeader(nonce),
    });
  }

  // Match the hosted `/start` contract by reusing the existing tdoc-start
  // document route. Resolve the current version from its metadata so the local
  // onboarding handoff does not go stale when the tutorial is revised.
  if (p === '/start' && (req.method === 'GET' || req.method === 'HEAD')) {
    const meta = readJson(path.join(ROOT, 'tdoc-start', 'meta.json'), {});
    const versions = Array.isArray(meta.versions) ? meta.versions : [];
    const latest = versions.map((item) => Number(item && item.n)).filter(Number.isFinite).sort((a, b) => b - a)[0];
    if (!latest) return send(res, 404, 'Not found: tdoc-start');
    res.writeHead(302, { Location: `/d/tdoc-start/v/${latest}`, 'Cache-Control': 'no-store' });
    return res.end();
  }

  // Same alias for the other site pages (/pricing, /privacy, ...), when the
  // doc is on this host. SITE_PAGE_ALIASES maps each path to its slug.
  if (Object.hasOwn(SITE_PAGE_ALIASES, p) && (req.method === 'GET' || req.method === 'HEAD')) {
    const slug = SITE_PAGE_ALIASES[p];
    const meta = readJson(path.join(ROOT, slug, 'meta.json'), {});
    const versions = Array.isArray(meta.versions) ? meta.versions : [];
    const latest = versions.map((item) => Number(item && item.n)).filter(Number.isFinite).sort((a, b) => b - a)[0];
    if (!latest) return send(res, 404, `Not found: ${slug}`);
    res.writeHead(302, { Location: `/d/${slug}/v/${latest}`, 'Cache-Control': 'no-store' });
    return res.end();
  }

  const widgetMatch = p.match(/^\/d\/([^/]+)\/v\/(\d+)\/widget\/([^/]+)\/?$/);
  if (widgetMatch) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, 'method not allowed', { Allow: 'GET, HEAD' });
    }
    const [, rawSlug, vStr, rawName] = widgetMatch;
    const slug = safeSlug(rawSlug);
    if (!slug || !isValidWidgetName(rawName)) return send(res, 400, 'invalid slug or widget');
    const dest = req.headers['sec-fetch-dest'];
    if (!isWidgetFrameRequest(dest)) return send(res, 403, 'widget must be framed');
    const file = path.join(ROOT, slug, `v${vStr}`, 'widgets', `${rawName}.html`);
    if (!fs.existsSync(file)) return send(res, 404, `Not found: ${slug} v${vStr} widget ${rawName}`);
    const body = req.method === 'HEAD' ? '' : fs.readFileSync(file, 'utf8');
    return send(res, 200, body, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': widgetCspHeader(),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Vary': 'Sec-Fetch-Dest',
    });
  }

  // A doc's stored images: the local twin of the worker's doc assets (the
  // page images of a PDF doc), files under <slug>/assets/<sha256>.<ext>. The
  // local server has one person and no sharing, so no gate and no keys.
  if (p === '/api/doc/asset' && req.method === 'GET') {
    return json(res, 200, { ok: true, available: true, types: Object.keys(LOCAL_ASSET_TYPES), file_max: LOCAL_ASSET_FILE_MAX }, { 'Cache-Control': 'no-store' });
  }
  if (p === '/api/doc/asset' && (req.method === 'PUT' || req.method === 'POST')) {
    // Not JSON (isLocalMutation's rule), so the same origin check by hand: a
    // PUT of an image is never a simple request, and a page elsewhere is refused.
    const origin = req.headers.origin;
    let localOrigin = true;
    if (origin) { try { localOrigin = ['localhost', '127.0.0.1', '::1'].includes(new URL(origin).hostname); } catch { localOrigin = false; } }
    if (!localOrigin) return json(res, 403, { error: 'forbidden' });
    const slug = safeSlug(url.searchParams.get('slug'));
    if (!slug || !fs.existsSync(path.join(ROOT, slug))) return json(res, 404, { error: 'not_found' });
    const ext = LOCAL_ASSET_TYPES[String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()];
    if (!ext) return json(res, 415, { error: 'unsupported_type', message: 'Doc images are JPEG, PNG or WebP.' });
    let bytes;
    try { bytes = await readRawBody(req, LOCAL_ASSET_FILE_MAX); } catch { return json(res, 413, { error: 'doc_asset_too_large', limit: LOCAL_ASSET_FILE_MAX }); }
    const magic = { jpg: [0xff, 0xd8, 0xff], png: [0x89, 0x50, 0x4e, 0x47], webp: [0x52, 0x49, 0x46, 0x46] }[ext];
    if (bytes.length < 8 || !magic.every((b, i) => bytes[i] === b)) return json(res, 400, { error: 'invalid_image' });
    const file = `${require('crypto').createHash('sha256').update(bytes).digest('hex')}.${ext}`;
    const dir = path.join(ROOT, slug, 'assets');
    fs.mkdirSync(dir, { recursive: true });
    const existed = fs.existsSync(path.join(dir, file));
    if (!existed) fs.writeFileSync(path.join(dir, file), bytes);
    return json(res, 200, { ok: true, url: `/d/${slug}/assets/${file}`, file, bytes: bytes.length, existed });
  }
  const localAssetMatch = p.match(/^\/d\/([^/]+)\/assets\/([0-9a-f]{64}\.(?:jpg|png|webp))$/)
    // tdoc-new --from-pdf before a publish: the pages beside the version.
    || p.match(/^\/d\/([^/]+)\/v\/(\d+)\/(pdf-pages\/p-\d{1,5}\.jpg)$/);
  if (localAssetMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const slug = safeSlug(localAssetMatch[1]);
    if (!slug) return send(res, 400, 'invalid slug');
    const file = localAssetMatch[3]
      ? path.join(ROOT, slug, `v${localAssetMatch[2]}`, localAssetMatch[3])
      : path.join(ROOT, slug, 'assets', localAssetMatch[2]);
    if (!fs.existsSync(file)) return send(res, 404, 'Not found');
    const type = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[file.split('.').pop()];
    return send(res, 200, req.method === 'HEAD' ? '' : fs.readFileSync(file), {
      'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin',
    });
  }

  // Author document frame (shell mode). Served under a CSP `sandbox` (opaque
  // origin), gated on Sec-Fetch-Dest: iframe like widgets, so it can only be
  // loaded inside the shell — never top-level.
  // A doc card's page thumbnail, as the worker serves it.
  const thumbMatch = p.match(/^\/d\/([^/]+)\/v\/(\d+)\/thumb\.svg$/);
  if (thumbMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const slug = safeSlug(thumbMatch[1]);
    if (!slug) return send(res, 400, 'invalid slug');
    const file = path.join(ROOT, slug, `v${thumbMatch[2]}`, 'index.html');
    if (!fs.existsSync(file)) return send(res, 404, 'Not found');
    const svg = req.method === 'HEAD' ? '' : SHELL.pageThumbSvg(fs.readFileSync(file, 'utf8').slice(0, 192 * 1024));
    return send(res, 200, svg, { ...SHELL.PAGE_THUMB_HEADERS, 'Cache-Control': 'private, max-age=604800' });
  }

  const frameMatch = p.match(/^\/d\/([^/]+)\/v\/(\d+)\/frame\/?$/);
  if (frameMatch) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, 'method not allowed', { Allow: 'GET, HEAD' });
    }
    const [, rawSlug, vStr] = frameMatch;
    const slug = safeSlug(rawSlug);
    if (!slug) return send(res, 400, 'invalid slug');
    if (!isWidgetFrameRequest(req.headers['sec-fetch-dest'])) return send(res, 403, 'document frame must be framed');
    const file = path.join(ROOT, slug, `v${vStr}`, 'index.html');
    if (!fs.existsSync(file)) return send(res, 404, `Not found: ${slug} v${vStr}`);
    const nonce = crypto.randomBytes(16).toString('hex');
    let body = '';
    if (req.method !== 'HEAD') {
      body = forceWidgetSandbox(fs.readFileSync(file, 'utf8'));
      // Documents created before creation-time baking carry no #tdoc-reader
      // block, so the reading template is supplied in the FRAME RESPONSE
      // (never written back to storage).
      //
      // There is deliberately no second condition. This used to also require
      // that the document not contain the string "max-width" anywhere, as a
      // proxy for "this document styles itself" — and it punished exactly the
      // documents that followed the authoring contract: one `@media
      // (max-width: 520px)` breakpoint, which the contract asks for, and a
      // document that wrote no font-family (because the contract says the
      // template owns typography) lost the template and rendered in Times New
      // Roman. The proxy is unnecessary: the template is :where()
      // zero-specificity throughout, so a document that does style itself
      // wins every property it declares and is unaffected by the injection.
      // Tag match, not substring: a doc whose PROSE quotes id="tdoc-reader"
      // (tdoc's own design docs do) must still receive the template. Mirrors
      // hasReaderBlock() in worker.js.
      if (!/<style[^>]*\bid="tdoc-reader"/i.test(body)) {
        const rcss = readerCss();
        if (rcss) {
          const rtag = `<style id="tdoc-reader">${rcss}</style>`;
          // Callback so a `$` in the template stays literal (see bin/tdoc-bake).
          body = /<\/head>/i.test(body) ? body.replace(/<\/head>/i, () => `${rtag}</head>`) : rtag + body;
        }
      }
      body = wrapBareTables(body);
      body = withSheetsPending(body);
      if (body.indexOf('id="tdoc-reader-patch"') === -1) {
        const ptag = `<style id="tdoc-reader-patch">${READER_PATCH_CSS}</style>`;
        // Anchor on the OPENING tag — see the matching comment in worker.js:
        // the baked reader CSS quotes `</head>` in a comment, and a first-match
        // replace on the closing tag buries the style inside it.
        body = /<head[^>]*>/i.test(body)
          ? body.replace(/<head[^>]*>/i, (open) => `${open}${ptag}`)
          : ptag + body;
      }
      // Inject the anchoring probe — the only tdoc code allowed into the author
      // DOM. Nonced so it runs under the frame CSP while author <script> stays
      // inert (same guarantee as the single-origin path).
      try {
        const probe = frameProbeSource();
        const tag = `<script id="tdoc-frame-probe" data-tdoc-provider nonce="${nonce}">${probe}</script>`;
        body = body.includes('</body>') ? body.replace('</body>', `${tag}\n</body>`) : body + tag;
      } catch {}
    }
    return send(res, 200, body, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': frameCspHeader(nonce),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Vary': 'Sec-Fetch-Dest',
    });
  }

  // A sheet embedded in a page, as data: the worker's /api/embed/sheet
  // (handleSheetEmbed), same reference rules and the same data. Every local
  // doc is the local user's, so there is no access to check here; the
  // refusal has the worker's shape, so the frame draws one state for both.
  if (p === '/api/embed/sheet' && req.method === 'GET') {
    const E = loadSheetEmbed();
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (site && site !== 'same-origin' && site !== 'none') return json(res, 403, { error: 'cross_site' });
    const ref = E.refFromQuery(new URL(req.url, 'http://local').searchParams);
    if (!ref) return json(res, 400, { error: 'invalid_reference' });
    const noAccess = () => json(res, 403, { error: 'no_access', signed_in: true }, { 'Cache-Control': 'private, no-cache' });
    const meta = readJson(path.join(ROOT, ref.slug, 'meta.json'), null);
    const latest = meta ? latestLocalVersion(ref.slug, meta) : 0;
    const file = path.join(ROOT, ref.slug, `v${latest}`, 'index.html');
    if (!latest || !fs.existsSync(file)) return noAccess();
    const data = E.payload(fs.readFileSync(file, 'utf8'), ref);
    if (data.error === 'no_sheet') return json(res, 422, { error: 'not_a_sheet' });
    if (data.error === 'no_tab') return json(res, 404, { error: 'no_tab', tabs: data.tabs });
    const comments = readCommentFile(path.join(ROOT, ref.slug, 'comments.json'))
      .filter((c) => c && !c.deleted && !c.resolved && c.status !== 'applied' && c.status !== 'resolved').length;
    return json(res, 200, {
      ok: true,
      slug: ref.slug,
      title: (typeof meta.title === 'string' && meta.title.trim().slice(0, 200)) || ref.slug,
      version: latest,
      href: E.sheetHref(ref.slug, data.tabs > 1 ? data.tab_number : 0, ref.view),
      comments,
      ...data,
    }, { 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' });
  }

  // Download as Markdown: the worker's /export.md, same conversion.
  const markdownMatch = p.match(/^\/d\/([^/]+)\/v\/(\d+)\/export\.md$/);
  if (markdownMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const [, rawSlug, vStr] = markdownMatch;
    const slug = safeSlug(rawSlug);
    if (!slug) return send(res, 400, 'invalid slug');
    const file = path.join(ROOT, slug, `v${vStr}`, 'index.html');
    if (!fs.existsSync(file)) return send(res, 404, `Not found: ${slug} v${vStr}`);
    const meta = readJson(path.join(ROOT, slug, 'meta.json'), {});
    // Links in the file point at this server as configured, never at
    // whatever Host header the request carried.
    const host = !HOST || HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST.includes(':') ? `[${HOST}]` : HOST;
    const origin = `http://${host}:${PORT}`;
    const md = SHELL.documentMarkdown(fs.readFileSync(file, 'utf8'), {
      title: (typeof meta.title === 'string' && meta.title.trim()) || slug,
      baseUrl: `${origin}/d/${slug}/v/${Number(vStr)}/`,
      docUrl: `${origin}/d/${slug}/v/${Number(vStr)}`,
    });
    return send(res, 200, req.method === 'HEAD' ? '' : md, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="${slug}.md"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
  }

  // A bare /d/<slug> (what an embedded sheet's Open and a pasted link
  // name): the latest version, query kept (the worker serves it in place).
  const docHeadMatch = req.method === 'GET' ? p.match(/^\/d\/([^/]+)\/?$/) : null;
  if (docHeadMatch) {
    const slug = safeSlug(docHeadMatch[1]);
    const latest = slug ? latestLocalVersion(slug, readJson(path.join(ROOT, slug, 'meta.json'), {})) : 0;
    if (latest > 0) {
      const search = new URL(req.url, 'http://local').search;
      res.writeHead(302, { Location: `/d/${slug}/v/${latest}${search}` });
      return res.end();
    }
  }

  const docMatch = p.match(/^\/d\/([^/]+)\/v\/(\d+)\/?$/);
  if (docMatch) {
    const [, rawSlug, vStr] = docMatch;
    const slug = safeSlug(rawSlug);
    if (!slug) return send(res, 400, 'invalid slug');
    const file = path.join(ROOT, slug, `v${vStr}`, 'index.html');
    if (!fs.existsSync(file)) return send(res, 404, `Not found: ${slug} v${vStr}`);
    const nonce = crypto.randomBytes(16).toString('hex');
    // Single path: every doc renders the cross-origin shell (chrome in the outer
    // document, author content isolated in the /frame iframe). The legacy
    // single-origin overlay-injection path is gone — see the git history / PLAN.md.
    return send(res, 200, shellDocument(slug, Number(vStr), nonce, `http://127.0.0.1${p}`), {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': cspHeader(nonce),
    });
  }

  // A title is a property of the document, not of its text: renaming edits the
  // meta record and leaves the body and the version history alone (#383).
  if (p === '/api/doc/title' && req.method === 'PATCH') {
    if (!isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    const body = await readBody(req);
    const slug = safeSlug(body.slug);
    const clean = typeof body.title === 'string' ? body.title.trim() : '';
    if (!slug) return json(res, 400, { error: 'invalid or missing slug' });
    if (!clean) return json(res, 400, { error: 'title_required' });
    if (clean.length > 120) return json(res, 400, { error: 'title_too_long', limit: 120 });
    const metaFile = path.join(ROOT, slug, 'meta.json');
    const meta = readJson(metaFile, null);
    if (!meta || typeof meta !== 'object') return json(res, 404, { error: 'not_found' });
    const stage = `${metaFile}.title-${crypto.randomBytes(6).toString('hex')}`;
    try {
      fs.writeFileSync(stage, JSON.stringify({ ...meta, title: clean }, null, 2) + '\n');
      fs.renameSync(stage, metaFile);
    } catch (error) {
      try { fs.rmSync(stage, { force: true }); } catch {}
      console.error('[rename] meta write failed:', error && error.message ? error.message : error);
      return json(res, 500, { error: 'rename_failed' });
    }
    return json(res, 200, { ok: true, slug, title: clean });
  }

  // Start from scratch: the local twin of the worker's /api/doc/create. The
  // document is staged under a dot-prefixed directory (which the hub listing
  // skips, since safeSlug rejects a dot) and renamed into place, so a half
  // written doc never appears in My docs.
  if (p === '/api/doc/create' && req.method === 'POST') {
    if (!isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    // Opaque ids don't collide in practice; the loop is here so that when one
    // does, the answer is another id rather than a failed create.
    let slug = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = blankDocSlug(crypto.randomBytes(8));
      if (fs.existsSync(path.join(ROOT, candidate))) continue;
      slug = candidate;
      break;
    }
    if (!slug) return json(res, 409, { error: 'slug_exhausted' });

    const now = new Date().toISOString();
    const docRoot = path.join(ROOT, slug);
    const stageDir = path.join(ROOT, `.create-${crypto.randomBytes(6).toString('hex')}`);
    try {
      fs.mkdirSync(path.join(stageDir, 'v1'), { recursive: true });
      fs.writeFileSync(path.join(stageDir, 'v1', 'index.html'), blankDocHtml());
      fs.writeFileSync(path.join(stageDir, 'meta.json'), JSON.stringify({
        // Renamed by the first save that finds a heading in the document, and
        // by every save after it. This is the only kind of document whose
        // heading is authoritative for its title.
        title: 'Untitled',
        created_from: 'blank',
        slug,
        created: now,
        versions: [{
          n: 1,
          created: now,
          prompt: 'Created from scratch in the browser',
          source: 'browser',
          // The mark the first save consumes: this v1 is scaffolding, not
          // something an author wrote.
          blank: true,
          ...(E2E_USER ? { author: E2E_USER } : {}),
        }],
      }, null, 2) + '\n');
      fs.renameSync(stageDir, docRoot);
    } catch (error) {
      try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
      // The message can carry a filesystem path or a stack; log it here and
      // hand the browser the code alone.
      console.error('[create] blank doc write failed:', error && error.message ? error.message : error);
      return json(res, 500, { error: 'create_failed' });
    }
    return json(res, 200, {
      ok: true,
      slug,
      version: 1,
      url: `/d/${encodeURIComponent(slug)}/v/1?edit=1`,
    });
  }

  // Explicit human save. Keystrokes stay in a browser draft; this endpoint is
  // the only local-browser path that creates a full document snapshot.
  if (p === '/api/doc/versions' && req.method === 'POST') {
    if (!isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    // JSON escaping grows the HTML; the exact cap is checked once decoded.
    const body = await readBody(req, SHEET_MAX_DOC_BYTES * 1.25 + 64 * 1024);
    const slug = safeSlug(body.slug);
    const baseVersion = Number(body.baseVersion);
    const doc = body.html;
    if (!slug || !Number.isInteger(baseVersion) || baseVersion < 1 || typeof doc !== 'string') {
      return json(res, 400, { error: 'slug, baseVersion, html required' });
    }
    if (Buffer.byteLength(doc, 'utf8') > maxDocumentBytes(doc)) {
      return json(res, 413, { error: 'payload_too_large', limit: maxDocumentBytes(doc) });
    }
    if (!/<html[\s>]/i.test(doc) || !/<body[\s>]/i.test(doc)) {
      return json(res, 400, { error: 'invalid_document_html' });
    }
    if (/data-tdoc-provider|id=["']tdoc-frame-probe["']/i.test(doc)) {
      return json(res, 400, { error: 'provider_markup_forbidden' });
    }

    const docRoot = path.join(ROOT, slug);
    const metaFile = path.join(docRoot, 'meta.json');
    if (!fs.existsSync(docRoot) || !fs.existsSync(metaFile)) {
      return json(res, 404, { error: 'not_found' });
    }
    const meta = readJson(metaFile, null);
    if (!meta || typeof meta !== 'object') return json(res, 409, { error: 'meta_corrupt' });
    const latest = latestLocalVersion(slug, meta);
    if (latest !== baseVersion) {
      return json(res, 409, { error: 'version_conflict', baseVersion, latestVersion: latest });
    }

    // The blank page a browser create lays down is scaffolding, not a version
    // anyone wrote. The first real save becomes v1 rather than appending v2, so
    // a document's history starts with the first thing someone actually wrote.
    // Bounded by construction: it needs the mark the create route set, the doc
    // must still have only that one version, and the record this save writes
    // carries no mark — so no document can replace twice.
    const priorVersions = Array.isArray(meta.versions) ? meta.versions : [];
    const replacesScaffold = priorVersions.length === 1
      && Number(priorVersions[0] && priorVersions[0].n) === 1
      && Boolean(priorVersions[0] && priorVersions[0].blank)
      && baseVersion === 1;

    const nextVersion = replacesScaffold ? 1 : latest + 1;
    const finalDir = path.join(docRoot, `v${nextVersion}`);
    if (!replacesScaffold && fs.existsSync(finalDir)) {
      return json(res, 409, { error: 'version_conflict', baseVersion, latestVersion: nextVersion });
    }
    const stageDir = path.join(docRoot, `.v${nextVersion}-browser-${crypto.randomBytes(6).toString('hex')}`);
    const now = new Date().toISOString();
    let nextTitle = '';
    try {
      fs.mkdirSync(stageDir, { recursive: false });
      const widgetFrom = `/d/${slug}/v/${baseVersion}/widget/`;
      const widgetTo = `/d/${slug}/v/${nextVersion}/widget/`;
      const rewritten = doc.split(widgetFrom).join(widgetTo);
      // A document created blank IS its heading — that is where its author
      // typed the title, and it keeps following the heading. Every other
      // document has a title of its own, which renaming changes; its first h1
      // may not even be a title, so a save must never re-read it. An empty or
      // missing h1 leaves the stored title alone rather than blanking it.
      nextTitle = meta.created_from === 'blank' ? titleFromDocument(rewritten) : '';
      fs.writeFileSync(path.join(stageDir, 'index.html'),
        nextTitle ? syncDocumentTitle(rewritten, nextTitle) : rewritten);
      const baseWidgets = path.join(docRoot, `v${baseVersion}`, 'widgets');
      if (fs.existsSync(baseWidgets)) fs.cpSync(baseWidgets, path.join(stageDir, 'widgets'), { recursive: true });
      // Replacing the scaffold means the target directory already exists; swap
      // it out of the way first so the rename is still the atomic step, and
      // keep the old one until the new one is in place.
      let displaced = null;
      if (replacesScaffold && fs.existsSync(finalDir)) {
        displaced = path.join(docRoot, `.v1-replaced-${crypto.randomBytes(6).toString('hex')}`);
        fs.renameSync(finalDir, displaced);
      }
      fs.renameSync(stageDir, finalDir);
      if (displaced) fs.rmSync(displaced, { recursive: true, force: true });

      const nextMeta = {
        ...meta,
        ...(nextTitle ? { title: nextTitle } : {}),
        versions: [
          // Dropping the scaffold's record is what clears its `blank` mark.
          ...priorVersions.filter((item) => Number(item && item.n) !== nextVersion),
          { n: nextVersion, created: now, prompt: 'Browser edit', source: 'browser', ...(E2E_USER ? { author: E2E_USER } : {}) },
        ].sort((a, b) => Number(a.n) - Number(b.n)),
      };
      const metaStage = `${metaFile}.browser-${crypto.randomBytes(6).toString('hex')}`;
      fs.writeFileSync(metaStage, JSON.stringify(nextMeta, null, 2) + '\n');
      fs.renameSync(metaStage, metaFile);
    } catch (error) {
      try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
      try { fs.rmSync(finalDir, { recursive: true, force: true }); } catch {}
      return json(res, 500, { error: 'version_write_failed', message: error.message || String(error) });
    }
    return json(res, 200, {
      ok: true,
      version: nextVersion,
      url: `/d/${encodeURIComponent(slug)}/v/${nextVersion}`,
    });
  }

  // Who the composer offers after `@` — the doc's own people, same as hosted.
  if (p === '/api/mentions' && req.method === 'GET') {
    const slug = safeSlug(url.searchParams.get('slug'));
    if (!slug) return json(res, 400, { error: 'invalid or missing slug' });
    const comments = readCommentFile(path.join(ROOT, slug, 'comments.json'));
    const viewer = normalizeGithubLogin(e2eIdentity() && e2eIdentity().login);
    const identity = e2eIdentity();
    return json(res, 200, {
      users: localMentionable(comments).filter((u) => u.login !== viewer),
      identity,
      is_owner: Boolean(identity && E2E_OWNER && identity.login.toLowerCase() === E2E_OWNER.toLowerCase()),
    });
  }

  // --- COMMENTS (anonymous) ---
  // ---- onboarding (local twin of the worker's routes) ----
  if (p === '/api/onboarding' && req.method === 'GET') {
    const all = loadOnboardingLocal();
    // Local twin of the worker's `paired`: the local server has no pairing, so
    // an env flag stands in for "this account has connected a terminal".
    const record = discoverFirstDocLocal(all.record || {});
    const paired = Boolean(process.env.TDOC_E2E_PAIRED);
    // Twin of the worker's `?docs=1`: only the page waiting for a doc to
    // appear pays for the walk.
    if (url.searchParams.get('docs') === '1') {
      return json(res, 200, { record, paired, newest_doc: newestDocLocal() });
    }
    return json(res, 200, { record, paired });
  }
  if (p === '/api/onboarding/event' && req.method === 'POST') {
    if (!isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    const body = await readBody(req);
    const action = typeof body.action === 'string' ? body.action : '';
    const step = onboardingActionStep(action);
    if (step === undefined) return json(res, 400, { error: 'unknown_action' });
    if (action === 'step_checked' || action === 'step_unchecked') {
      const all = loadOnboardingLocal();
      const next = checkOnboardingStep(all.record || {}, body.step, action === 'step_checked', new Date().toISOString());
      if (!next) return json(res, 400, { error: 'unknown_step' });
      all.record = next;
      writeJson(ONBOARDING_FILE, all);
      logOnboardingEventLocal(action, { step: body.step });
      return json(res, 200, { ok: true, record: next });
    }
    const doc = safeSlug(body.doc);
    logOnboardingEventLocal(action, doc ? { doc } : null);
    const record = step
      ? stampOnboardingLocal(step, step === 'waitlist' ? { started: new Date().toISOString() } : null)
      : null;
    return json(res, 200, { ok: true, record });
  }
  if (p === '/api/doc/agent-status' && req.method === 'GET') {
    const slug = safeSlug(url.searchParams.get('slug'));
    if (!slug) return json(res, 400, { error: 'invalid or missing slug' });
    const meta = readJson(path.join(ROOT, slug, 'meta.json'), null);
    const latest = meta ? latestLocalVersion(slug, meta) : null;
    return json(res, 200, { ...readAgentStatusLocal(slug), latest_version: latest || null, title: (meta && meta.title) || null });
  }

  // "Seen up to" per thread, the local twin of the worker's
  // /api/comments/seen: one person here (TDOC_E2E_USER), one map per doc.
  // A feedback token (local_<slug>) reaches only its own doc's.
  if (p === '/api/comments/seen' && (req.method === 'GET' || req.method === 'POST')) {
    if (req.method === 'POST' && !isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    const body = req.method === 'POST' ? await readBody(req) : null;
    const slug = safeSlug(req.method === 'POST' ? body && body.slug : url.searchParams.get('slug'));
    if (!slug) return json(res, 400, { error: 'invalid or missing slug' });
    const token = /^Bearer\s+local_([a-z0-9-]+)$/i.exec(req.headers['authorization'] || '');
    if (token && safeSlug(token[1]) !== slug) return json(res, 403, { error: 'feedback_token_scope' });
    if (!fs.existsSync(path.join(ROOT, slug, 'meta.json'))) return json(res, 404, { error: 'access_denied' });
    const ident = e2eIdentity();
    if (!ident) return json(res, 401, { error: 'sign_in_required' });
    // Kept in this process: read state is a convenience here, and the doc
    // folder (a test fixture, a skill user's checkout) is not written for it.
    const key = `${slug}\n${ident.login}`;
    const mine = LOCAL_THREAD_SEEN.get(key) || {};
    if (req.method === 'GET') return json(res, 200, { seen: mine });
    const threads = new Set(readCommentFile(path.join(ROOT, slug, 'comments.json')).map((c) => c && c.id).filter(Boolean));
    const next = { ...mine };
    let changed = false;
    for (const [id, value] of Object.entries((body && body.seen && typeof body.seen === 'object') ? body.seen : {})) {
      const stamp = Math.min(Math.floor(Number(value)), Date.now() + 60_000);
      if (!threads.has(id) || !(stamp > 0) || stamp <= (next[id] || 0)) continue;
      next[id] = stamp;
      changed = true;
    }
    if (changed) LOCAL_THREAD_SEEN.set(key, next);
    const sent = (body && body.seen && typeof body.seen === 'object') ? body.seen : {};
    const viewed = {};
    for (const [id, ms] of Object.entries((body && body.viewed && typeof body.viewed === 'object') ? body.viewed : {})) {
      if (id in sent && Number(ms) > 0) viewed[id] = Math.min(Math.floor(Number(ms)), Date.now() + 60_000);
    }
    localInboxSeen(ident.login, slug, next, viewed);
    return json(res, 200, { ok: true, seen: next });
  }

  if (p === '/api/comments' && req.method === 'GET') {
    const slug = safeSlug(url.searchParams.get('slug'));
    if (!slug) return json(res, 400, { error: 'invalid or missing slug' });
    // `version=all` is the shape only tdoc-pull asks for: the agent is reading.
    if (url.searchParams.get('version') === 'all') { try { markAgentReadLocal(slug); } catch {} }
    const all = readCommentFile(path.join(ROOT, slug, 'comments.json'));
    // Fold to the requested version's snapshot so past versions keep their
    // historical status (matches the worker). Missing version → latest state.
    const ver = url.searchParams.get('version');
    // The worker folds on every read, so a record with no words stops being
    // emitted the moment this ships. Local storage is written rather than
    // folded, and a blank one arrives with no delete to hang the collapse on —
    // so it has to happen here, or a document that already holds one would keep
    // serving a row nobody can see or remove (#532). readCommentFile parses
    // fresh, so collapsing in place touches nothing on disk.
    const served = all.filter((c) => collapseLocalTombstones(c));
    const activity = new Map(served.map(c => [c.id, commentThreadActivity(c)]));
    const folded = ver != null ? foldCommentsAtVersion(served, ver) : served;
    return json(res, 200, folded.map(c => ({ ...c, thread_activity: activity.get(c.id) })));
  }

  if (p === '/api/comments' && req.method === 'POST') {
    if (!isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    const body = await readBody(req);
    const slug = safeSlug(body.slug);
    const { version, anchor, parent_id } = body;
    // Trimmed before the check, the way the edit path already does it: "\n" is
    // not a comment, and one that gets in cannot be seen or removed (#532).
    const text = typeof body.text === 'string' ? body.text.trim() : body.text;
    if (!slug || !text) return json(res, 400, { error: 'invalid slug or missing text' });
    if (invalidProductAnchorUrl(anchor)) return json(res, 400, { error: 'invalid_product_url' });
    const file = path.join(ROOT, slug, 'comments.json');
    const comments = readCommentFile(file);
    const created = new Date().toISOString();
    // Resolved server-side, before the write, so the card chips exactly the
    // names that were notified.
    const me = normalizeGithubLogin(e2eIdentity() && e2eIdentity().login);
    const weak = [];
    const mentions = mentionCandidates(text, weak).filter((login) => login !== me);
    // A weak handle (parseMentionLogins) is told only when this doc knows it: a
    // person who wrote on it, or its owner.
    const wrote = comments.flatMap((c) => [c, ...((c && c.replies) || [])])
      .filter((r) => r && r.agent_status == null && !(r.author && /^(?:agent|system)$/.test(r.author.kind)));
    const known = new Set(localMentionable(wrote.map(({ author }) => ({ author }))).map((u) => u.login));
    mentions.push(...weak.filter((login) => login !== me && known.has(login)));
    // The same words twice within seconds is one comment (see the worker).
    const dup = duplicateComment(comments, { author: e2eIdentity(), text, anchor, parent_id, at: created });
    if (dup) return json(res, 200, { ...dup, duplicate_of: dup.id, mention_outcome: localMentionOutcome(comments, []) });
    if (parent_id) {
      const thread = comments.find(c => c.id === parent_id)
        || comments.find(c => (c.replies || []).some(r => r.id === parent_id));
      if (!thread) return json(res, 404, { error: 'parent_not_found' });
      if (!Array.isArray(thread.replies)) thread.replies = [];
      // Persist the version the reply was made at so foldCommentsAtVersion can
      // scope it — without this the reply record has no `version` and the fold's
      // `r.version` check falls back to the parent's created_in, so replies were
      // never hidden on older versions (diverging from the worker).
      // parent_id is the immediate parent (top-level or another reply).
      const reply = { id: commentId('r'), parent_id, text, mentions, version: Number(version) || 1, author: e2eIdentity(), created, reactions: {} };
      thread.replies.push(reply);
      writeJson(file, comments);
      if (E2E_USER) {
        const parentA = localRecordAuthor(comments, parent_id);
        let title = slug;
        try { title = JSON.parse(fs.readFileSync(path.join(ROOT, slug, 'meta.json'), 'utf8')).title || slug; } catch {}
        const ev = {
          slug, version: Number(version) || 1, comment_id: reply.id,
          thread_id: thread.id, target_id: reply.id, actor: reply.author, preview: text, title, at: created,
        };
        for (const who of mentions) localDeliver(who, { ...ev, kind: 'mention' });
        const parentLogin = positionalRecipient(parentA && parentA.login, mentions);
        if (parentLogin) localDeliver(parentLogin, { ...ev, kind: 'reply', target_id: parent_id });
      }
      return json(res, 200, { ...reply, mention_outcome: localMentionOutcome(comments, mentions) });
    }
    const entry = {
      id: commentId('c'),
      version: version || 1,
      anchor: anchor || null,
      text,
      mentions,
      author: e2eIdentity(),
      status: 'open',
      created,
      replies: [],
      reactions: {}
    };
    comments.push(entry);
    writeJson(file, comments);
    try {
      // Only a comment on the journey's own doc moves the journey.
      const journey = loadOnboardingLocal().record || {};
      if (!journey.first_doc || journey.first_doc === slug) stampOnboardingLocal('commented');
      if (mentions.length) stampOnboardingLocal('tagged');
    } catch {}
    if (E2E_USER && E2E_OWNER) {
      let title = slug;
      try { title = JSON.parse(fs.readFileSync(path.join(ROOT, slug, 'meta.json'), 'utf8')).title || slug; } catch {}
      const ev = {
        slug, version: Number(version) || 1, comment_id: entry.id,
        thread_id: entry.id, target_id: entry.id, actor: entry.author, preview: text, title, at: created,
      };
      for (const who of mentions) localDeliver(who, { ...ev, kind: 'mention' });
      const owner = positionalRecipient(E2E_OWNER, mentions);
      if (owner) localDeliver(owner, { ...ev, kind: 'comment' });
    }
    return json(res, 200, { ...entry, mention_outcome: localMentionOutcome(comments, mentions) });
  }

  // Agent reply: posts a reply attributed to the acting agent, updates the
  // parent comment's status, AND drops a status emoji on the parent's
  // reactions row. Each status maps to a different emoji so the user can
  // tell at a glance from the comment list which were addressed:
  //   applied  -> ✅
  //   partial  -> 🟡
  //   question -> ❓
  // The agent always clears its previous emoji on this comment first, so a
  // stale "applied" emoji can't outlive a later "question" outcome.
  // NOTE: local preview does NOT gate a repeated agent reply the way the
  // published Worker does (#349). It cannot: a delete here removes the reply
  // from the array outright, so there is no record that the agent ever
  // answered — the Worker's event log is what makes "already answered, and
  // deleted since" a knowable thing. Local preview is one person on one
  // machine; the loop this protects against is a published doc being pulled
  // and regenerated. A reply does record the doc's version when it landed
  // (doc_version), which publishing carries into the Worker's log as the
  // baseline for a "live now" follow-up there.
  if (p === '/api/agent/reply' && req.method === 'POST') {
    if (!isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    const body = await readBody(req);
    const slug = safeSlug(body.slug);
    const { parent_id, status: agentStatus, applied_in } = body;
    const text = typeof body.text === 'string' ? body.text.trim() : body.text;
    if (!slug || !parent_id || !text) return json(res, 400, { error: 'invalid slug or missing parent_id/text' });
    // Same rule as the Worker: a version is a whole number.
    if (applied_in !== undefined && applied_in !== null && applied_in !== ''
        && !(Number.isInteger(Number(applied_in)) && Number(applied_in) >= 1)) {
      return json(res, 400, { error: 'invalid_applied_in', message: 'applied_in must be a whole version number (1, 2, ...).' });
    }
    const file = path.join(ROOT, slug, 'comments.json');
    const all = readCommentFile(file);
    const parent = all.find(c => c.id === parent_id)
      || all.find(c => (c.replies || []).some(r => r.id === parent_id));
    if (!parent) return json(res, 404, { error: 'parent_not_found' });
    if (!Array.isArray(parent.replies)) parent.replies = [];
    const verdict = Object.prototype.hasOwnProperty.call(AGENT_STATUS_EMOJI, agentStatus) ? agentStatus : null;
    let latest = 0;
    try { latest = latestLocalVersion(slug, JSON.parse(fs.readFileSync(path.join(ROOT, slug, 'meta.json'), 'utf8'))); }
    catch { latest = latestLocalVersion(slug, null); }
    const agent = agentIdentity(body, process.env);
    parent.agent_actor = agent.login;
    const reply = {
      id: commentId('r'),
      parent_id,
      text,
      // Scope the agent reply to the version it was applied at (falls back to
      // the request version, then 1) so the fold can hide it on earlier ones.
      version: Number(applied_in != null ? applied_in : body.version) || 1,
      author: agent,
      agent_status: verdict,
      // The doc's latest version as this reply lands: what a later "live
      // now" follow-up is compared to (the Worker's agentReplyGate).
      ...(latest ? { doc_version: latest } : {}),
      created: new Date().toISOString(),
      reactions: {},
    };
    parent.replies.push(reply);
    if (agentStatus === 'applied') {
      parent.status = 'applied';
      if (applied_in) parent.applied_in = applied_in;
    } else if (agentStatus === 'question' || agentStatus === 'partial' || agentStatus === 'answered') {
      parent.status = 'open';
    }
    writeJson(file, all);
    return json(res, 200, reply);
  }

  // Re-anchor an existing comment without changing its text/thread state.
  // Used by the "click unanchored, then select new text" flow. Also clears
  // the agent's prior status emoji + flips the comment back to "open" — a
  // re-anchor means the comment now points at different text, so any old
  // agent verdict is stale.
  if (p === '/api/comments' && req.method === 'PATCH') {
    if (!isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    const body = await readBody(req);
    const slug = safeSlug(body.slug);
    const { id, anchor } = body;
    // Marking a thread handled, and taking it back. The local store is the flat
    // comment list rather than an event log, so this writes the folded fields
    // the worker's marked_applied/marked_open events produce; legacyToEvents
    // replays them when the doc is published.
    if (typeof body.resolved === 'boolean') {
      if (!slug || !id) return json(res, 400, { error: 'invalid slug or missing id' });
      const file = path.join(ROOT, slug, 'comments.json');
      const all = readCommentFile(file);
      const top = all.find(c => c.id === id);
      if (!top) return json(res, 404, { error: 'not_found' });
      if (body.resolved) {
        top.status = 'applied';
        top.applied_in = Number(body.version) || top.version || 1;
        top.resolved_by = e2eIdentity() ? e2eIdentity().login : '';
      } else {
        top.status = 'open';
        delete top.applied_in;
        delete top.resolved_by;
      }
      writeJson(file, all);
      return json(res, 200, top);
    }

    // Editing a comment's text. Local preview is anonymous — there is no
    // session to check the author against, the way the worker does — so the
    // affordance the shell shows is the gate. `edited` is what the card reads
    // to mark it, and legacyToEvents replays it as a text_edited event when
    // this comment is published.
    if (typeof body.text === 'string') {
      const text = body.text.trim();
      if (!slug || !id || !text) return json(res, 400, { error: 'invalid slug or missing id/text' });
      const file = path.join(ROOT, slug, 'comments.json');
      const all = readCommentFile(file);
      const edited = new Date().toISOString();
      const top = all.find(c => c.id === id);
      if (top) {
        top.text = text;
        top.edited = edited;
        writeJson(file, all);
        return json(res, 200, top);
      }
      for (const c of all) {
        const reply = (c.replies || []).find(r => r.id === id);
        if (reply) {
          reply.text = text;
          reply.edited = edited;
          writeJson(file, all);
          return json(res, 200, reply);
        }
      }
      return json(res, 404, { error: 'not_found' });
    }
    if (!slug || !id || !anchor) return json(res, 400, { error: 'invalid slug or missing id/anchor' });
    if (invalidProductAnchorUrl(anchor)) return json(res, 400, { error: 'invalid_product_url' });
    const file = path.join(ROOT, slug, 'comments.json');
    const all = readCommentFile(file);
    const target = all.find(c => c.id === id);
    if (!target) return json(res, 404, { error: 'not_found' });
    target.anchor = anchor;
    target.status = 'open';
    delete target.applied_in;
    clearLegacyAgentReactions(target, target.agent_actor || 'tdoc-agent');
    delete target.agent_actor;
    writeJson(file, all);
    return json(res, 200, target);
  }

  if (p === '/api/comments' && req.method === 'DELETE') {
    // DELETE carries no body, so the JSON content-type check doesn't apply;
    // a cross-origin DELETE is not a CORS-simple request, but reject non-local
    // Origins explicitly for defense in depth.
    const dOrigin = req.headers['origin'];
    if (dOrigin) {
      try { const h = new URL(dOrigin).hostname; if (!['localhost','127.0.0.1','::1'].includes(h)) return json(res, 403, { error: 'forbidden' }); }
      catch { return json(res, 403, { error: 'forbidden' }); }
    }
    const slug = safeSlug(url.searchParams.get('slug'));
    const id = url.searchParams.get('id');
    if (!slug || !id) return json(res, 400, { error: 'invalid slug or missing id' });
    const file = path.join(ROOT, slug, 'comments.json');
    const all = readCommentFile(file);
    // Same rule the Worker folds (#354): a record that still holds replies
    // keeps its slot as a tombstone — text gone, author kept — so deleting
    // your own words never takes everyone else's off the page. A record with
    // nothing under it goes for real. Local storage is flat, not an event log,
    // so the tombstone is written rather than folded.
    const top = all.find(c => c.id === id);
    if (top) {
      if ((top.replies || []).length) {
        writeJson(file, all.map(c => (c.id === id ? localTombstone(c) : c)));
      } else {
        writeJson(file, all.filter(c => c.id !== id));
      }
      return json(res, 200, { ok: true });
    }
    for (const c of all) {
      if (!Array.isArray(c.replies)) continue;
      const reply = c.replies.find(r => r.id === id);
      if (!reply) continue;
      const hasChildren = c.replies.some(r => r.parent_id === id && !r.deleted);
      c.replies = hasChildren
        ? c.replies.map(r => (r.id === id ? localTombstone(r) : r))
        : c.replies.filter(r => r.id !== id);
      const keep = collapseLocalTombstones(c);
      writeJson(file, keep ? all : all.filter(x => x.id !== c.id));
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'not_found' });
  }

  // Reactions: anonymous on local, keyed by an "anon" pseudo-user so toggling works
  if (p === '/api/reactions' && req.method === 'POST') {
    if (!isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    const body = await readBody(req);
    const slug = safeSlug(body.slug);
    const { comment_id, emoji } = body;
    if (!slug || !comment_id || !emoji) return json(res, 400, { error: 'invalid slug or missing comment_id/emoji' });
    if (emoji.length === 0 || emoji.length > 8) return json(res, 400, { error: 'invalid_emoji' });
    const file = path.join(ROOT, slug, 'comments.json');
    const all = readCommentFile(file);
    function findTarget(list) {
      for (const c of list) {
        if (c.id === comment_id) return c;
        if (Array.isArray(c.replies)) {
          for (const r of c.replies) if (r.id === comment_id) return r;
        }
      }
      return null;
    }
    const target = findTarget(all);
    if (!target) return json(res, 404, { error: 'not_found' });
    if (!target.reactions) target.reactions = {};
    const users = target.reactions[emoji] || [];
    const me = E2E_USER || 'anon';
    const idx = users.indexOf(me);
    const added = idx < 0;
    if (idx >= 0) users.splice(idx, 1);
    else users.push(me);
    if (users.length === 0) delete target.reactions[emoji];
    else target.reactions[emoji] = users;
    writeJson(file, all);
    if (added && E2E_USER && target.author && target.author.login) {
      let title = slug;
      try { title = JSON.parse(fs.readFileSync(path.join(ROOT, slug, 'meta.json'), 'utf8')).title || slug; } catch {}
      const thread = all.find(c => c.id === comment_id || (c.replies || []).some(r => r.id === comment_id));
      const V = Number(body.version) || Number(target.version) || Number(thread && thread.version) || 1;
      localDeliver(target.author.login, {
        kind: 'reaction', slug, version: V, comment_id, thread_id: thread && thread.id,
        target_id: comment_id, actor: e2eIdentity(), title, emoji,
      });
    }
    return json(res, 200, { ok: true, reactions: target.reactions });
  }

  // --- PUBLISH ---
  // Shells out to bin/tdoc-publish <slug>. Returns { url }. Slow (20–60s on
  // first run); the browser modal shows a "this can take a minute" hint.
  // Honor TDOC_DRY_PUBLISH=1 for tests — echoes "would publish <slug>" and
  // returns a fake URL without invoking wrangler.
  if (p === '/api/delete' && req.method === 'POST') {
    if (!isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    const body = await readBody(req);
    const slug = safeSlug(body.slug);
    if (!slug) return json(res, 400, { error: 'invalid slug' });
    if (!fs.existsSync(path.join(ROOT, slug))) return json(res, 404, { error: 'not found' });
    const bin = path.join(__dirname, '..', 'bin', 'tdoc-delete');
    if (!fs.existsSync(bin)) return json(res, 500, { error: 'tdoc-delete script not found' });
    // Same spawn hardening as /api/publish: error listener, hard timeout,
    // bounded output. Deleting is quick; 60s covers a slow unpublish curl.
    const args = body.published === false ? [slug, '--local-only'] : [slug];
    const proc = spawn('bash', [bin, ...args], { env: childEnv() });
    let out = '', err = '', settled = false, killed = false;
    const CAP = 64 * 1024;
    const append = (buf, d) => (buf.length < CAP ? buf + d : buf);
    const settle = (status, obj) => { if (settled) return; settled = true; clearTimeout(timer); json(res, status, obj); };
    const timer = setTimeout(() => { killed = true; proc.kill('SIGTERM'); setTimeout(() => proc.kill('SIGKILL'), 3000); }, 60000);
    proc.on('error', (e) => settle(500, { error: 'delete_spawn_failed', detail: String(e && e.message || e) }));
    proc.stdout.on('data', d => { out = append(out, d); });
    proc.stderr.on('data', d => { err = append(err, d); });
    proc.on('close', (code) => {
      if (killed) return settle(504, { error: 'delete_timeout', stdout: out, stderr: err });
      if (code !== 0) return settle(500, { error: 'delete_failed', code, stdout: out, stderr: err });
      settle(200, { ok: true, stdout: out });
    });
    return;
  }

  // Read-only companion to POST /api/publish: what is the pending publish
  // blocked on? Answers with the device code so the modal can show it while
  // the POST is still in flight. GET, so no isLocalMutation gate — the server
  // is loopback-only by design (TDOC_HOST) and this reveals nothing a reader
  // of the terminal it was printed to does not already have.
  if (p === '/api/publish/signin' && req.method === 'GET') {
    const slug = safeSlug(url.searchParams.get('slug') || '');
    return json(res, 200, { signin: pendingSignin(slug) });
  }

  if (p === '/api/publish' && req.method === 'POST') {
    if (!isLocalMutation(req)) return json(res, 403, { error: 'forbidden' });
    const body = await readBody(req);
    const slug = safeSlug(body.slug);
    if (!slug) return json(res, 400, { error: 'invalid slug' });
    if (process.env.TDOC_DRY_PUBLISH === '1') {
      return json(res, 200, {
        ok: true,
        dry: true,
        url: `https://example.workers.dev/d/${slug}/v/1`,
        stdout: `would publish ${slug}\n`,
      });
    }
    const bin = path.join(__dirname, '..', 'bin', 'tdoc-publish');
    if (!fs.existsSync(bin)) return json(res, 500, { error: 'tdoc-publish script not found' });
    // Spawned through bash, not exec'd: the skill checkout can live on a
    // noexec mount (Codex skills dir), where the x bit is set but direct exec
    // is EACCES.
    // Spawn hardening: an `error` listener (so an EACCES doesn't crash the whole
    // server with an unhandled 'error' event), a hard timeout (SIGTERM→SIGKILL)
    // so a hung wrangler/curl can't leave the HTTP response pending forever, and
    // a bounded output buffer so runaway child output can't OOM us. wrangler
    // legitimately needs the inherited env (CLOUDFLARE_* creds), so we keep it
    // but this endpoint is now origin/CSRF-gated above.
    const proc = spawn('bash', [bin, slug], { env: childEnv() });
    let out = '', err = '', settled = false, killed = false;
    const CAP = 256 * 1024; // 256 KiB of captured output is plenty
    const append = (buf, d) => (buf.length < CAP ? buf + d : buf);
    const settle = (status, obj) => { if (settled) return; settled = true; clearInterval(timer); json(res, status, obj); };
    // A deadline that a live sign-in can push back, rather than a single
    // setTimeout. 180s is right for a publish that only has to upload, and
    // wrong for a first publish: the GitHub device code lives up to 15
    // minutes, and killing the child at 180s used to abort the sign-in the
    // human was still walking through. So: while a device code for this slug
    // is pending, the deadline sits just past its expiry, and the moment the
    // code is approved or dies the normal 180s budget applies again from now.
    const GRACE = 180000;
    let deadline = Date.now() + GRACE;
    let signingIn = false;
    const timer = setInterval(() => {
      const pending = pendingSignin(slug);
      if (pending) {
        signingIn = true;
        deadline = Math.max(deadline, pending.expires_at + 15000);
      } else if (signingIn) {
        // The sign-in just resolved — approved, denied, or expired. Whatever
        // is left is an ordinary upload, so it gets an ordinary budget from
        // here. Without this the pushed-out deadline would stand, and a
        // wrangler that hangs after a successful sign-in would spin the modal
        // for the rest of the code's 15 minutes instead of failing at 180s.
        signingIn = false;
        deadline = Date.now() + GRACE;
      }
      if (Date.now() < deadline) return;
      killed = true;
      clearInterval(timer);
      proc.kill('SIGTERM');
      setTimeout(() => proc.kill('SIGKILL'), 3000);
    }, 1000);
    proc.on('error', (e) => settle(500, { error: 'publish_spawn_failed', detail: String(e && e.message || e) }));
    proc.stdout.on('data', d => { out = append(out, d); });
    proc.stderr.on('data', d => { err = append(err, d); });
    proc.on('close', (code) => {
      if (killed) return settle(504, { error: 'publish_timeout', stdout: out, stderr: err });
      if (code !== 0) return settle(500, { error: 'publish_failed', code, stdout: out, stderr: err });
      // tdoc-publish ends with "Published: <URL>"
      const m = out.match(/Published:\s*(https?:\/\/\S+)/);
      settle(200, { ok: true, url: m ? m[1] : null, stdout: out });
    });
    return;
  }

  send(res, 404, 'Not found');
 } catch (e) {
  // Body too large, malformed request, or unexpected throw — respond cleanly
  // instead of crashing the server with an unhandled rejection.
  const tooBig = e && /too large/i.test(String(e.message));
  if (!res.headersSent) json(res, tooBig ? 413 : 500, { error: tooBig ? 'payload_too_large' : 'internal_error' });
 }
});

// Bind to loopback only. The local server has no auth by design; binding all
// interfaces (the Node default when host is omitted) would expose the
// unauthenticated comment + publish API to the local network.
const HOST = process.env.TDOC_HOST || '127.0.0.1';
server.listen(PORT, HOST, () => {
  console.log(`tdoc server: http://localhost:${PORT}  (root: ${ROOT})`);
  console.log(`mode: local (anonymous, no auth) — bound to ${HOST}`);
});
