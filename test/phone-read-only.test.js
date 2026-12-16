// A phone views and comments only, whoever may edit (product decision, 2026-12-15): one
// definition of a phone (shared/phone.mjs) for the shell, the doc frame and
// the sheets viewer, repeated only where CSS cannot import it; the shell's
// config there has no editing permission; the frame never edits there.
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const squash = (q) => q.replace(/\s+/g, '').toLowerCase();

(async () => {
  console.log('phone: view and comment only');
  const { PHONE_MQ, isPhone } = await import('../shared/phone.mjs');
  const { phoneReadOnly } = await import('../shell/src/phone.js');
  let failed = 0;
  const t = async (name, fn) => {
    try { await fn(); console.log(`  ✓ ${name}`); } catch (error) { failed++; console.log(`  ✗ ${name}\n    ${error.stack || error.message}`); }
  };

  await t('one query: touch, no hover, small one way or the other', () => {
    for (const part of PHONE_MQ.split(',')) assert.match(part, /^\(hover:none\) and \(pointer:coarse\) and \(max-(width|height):640px\)$/);
    assert.equal(isPhone(null), false, 'no window: not a phone');
    assert.equal(isPhone({ matchMedia: (q) => ({ matches: q === PHONE_MQ }) }), true);
    assert.equal(isPhone({ matchMedia: () => ({ matches: false }) }), false);
  });

  await t('ui.css repeats the same query (CSS cannot import it)', () => {
    const css = read('shell/src/ui/ui.css');
    const media = [...css.matchAll(/@media\s+([^{]*pointer:\s*coarse[^{]*)\{/g)].map((m) => squash(m[1]));
    assert.ok(media.length >= 1, 'ui.css has the phone query');
    for (const q of media) assert.equal(q, squash(PHONE_MQ), `ui.css: ${q}`);
  });

  await t('the sheets viewer and the doc frame take it from shared/phone.mjs, never a copy', () => {
    const viewer = read('server/sheets-viewer.js');
    assert.ok(viewer.includes('TdocPhone.PHONE_MQ'), 'the viewer uses the shared query');
    assert.ok(!viewer.includes('(hover:none) and (pointer:coarse)'), 'no copy of the query in the viewer');
    const { sheetsViewerSource } = require('../server/sheets-source.js');
    assert.ok(sheetsViewerSource().includes(PHONE_MQ), 'the served viewer carries it');
    const probe = require('../server/frame-probe-source.js')();
    assert.ok(probe.includes('var TdocPhone = ') && probe.includes(PHONE_MQ), 'the frame carries it');
    assert.match(read('server/frame-probe.js'), /next === 'edit' && typeof TdocPhone !== 'undefined' && TdocPhone\.isPhone\(\)\) next = 'comment'/, 'the frame never edits on a phone');
  });

  await t('the shell\'s config on a phone has no editing permission; comments, sharing and history stay', () => {
    const served = { slug: 'a', canEdit: true, canRestore: true, canSuggest: true, canComment: true, isOwner: true, historyVisible: true, signInToComment: false };
    const phone = phoneReadOnly(served);
    assert.deepEqual({ canEdit: phone.canEdit, canRestore: phone.canRestore, phone: phone.phone }, { canEdit: false, canRestore: false, phone: true });
    // Suggestions are still asked for and shown; only Accept goes.
    assert.equal(phone.canSuggest, true, 'suggestions stay (read-only)');
    assert.match(read('shell/src/document/suggestions.js'), /accept: \(key\) => \(readOnly \? undefined :/, 'Accept does nothing read-only');
    assert.match(read('shell/src/document/suggest-review-bar.jsx'), /\{readOnly \? null : <AppButton variant="primary" size="s" data-suggest-accept=""/, 'no Accept button read-only');
    assert.match(read('shell/src/document-shell.jsx'), /readOnly: Boolean\(config\.phone\)/, 'the doc page passes readOnly on a phone');
    assert.deepEqual({ canComment: phone.canComment, isOwner: phone.isOwner, historyVisible: phone.historyVisible }, { canComment: true, isOwner: true, historyVisible: true });
    assert.equal(served.canEdit, true, 'the served config is not changed');
    const shell = read('shell/src/document-shell.jsx');
    assert.match(shell, /const phone = usePhone\(\);[\s\S]{0,200}phone \? phoneReadOnly\(servedConfig\) : servedConfig/, 'the doc page works from the phone config');
    assert.match(read('shell/src/document/document-toolbar.jsx'), /const canRename = Boolean\(config\.isOwner\) && !config\.phone;/, 'no rename on a phone');
  });

  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exit(failed ? 1 : 0);
})();
