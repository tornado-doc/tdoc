const assert = require('assert');
const md = require('../server/edit-markdown.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); pass++; }
  catch (error) { console.log(`  ✗ ${name}\n    ${error.message}`); fail++; }
}

console.log('edit-markdown input rules');

t('block prefixes fire only on the completing character', () => {
  assert.deepStrictEqual(md.matchBlock('##', ' '), { kind: 'heading', level: 2 });
  assert.deepStrictEqual(md.matchBlock('#', ' '), { kind: 'heading', level: 1 });
  assert.deepStrictEqual(md.matchBlock('###', ' '), { kind: 'heading', level: 3 });
  assert.strictEqual(md.matchBlock('####', ' '), null);
  assert.strictEqual(md.matchBlock('##', '#'), null);
  assert.strictEqual(md.matchBlock('hello ##', ' '), null);
});

t('lists, quotes, and hr complete at block start', () => {
  assert.deepStrictEqual(md.matchBlock('-', ' '), { kind: 'ul' });
  assert.deepStrictEqual(md.matchBlock('*', ' '), { kind: 'ul' });
  assert.deepStrictEqual(md.matchBlock('1.', ' '), { kind: 'ol' });
  assert.deepStrictEqual(md.matchBlock('12.', ' '), { kind: 'ol' });
  assert.deepStrictEqual(md.matchBlock('>', ' '), { kind: 'quote' });
  assert.deepStrictEqual(md.matchBlock('--', '-'), { kind: 'hr' });
  assert.deepStrictEqual(md.matchBlock('---', '\n'), { kind: 'hr' });
  assert.strictEqual(md.matchBlock('--', ' '), null);
  assert.strictEqual(md.matchBlock('1', ' '), null);
});

t('inline marks prefer ** over * and reject empty inner', () => {
  assert.deepStrictEqual(md.matchInline('hello **world**'), { tag: 'strong', inner: 'world', from: 6 });
  assert.deepStrictEqual(md.matchInline('hello *world*'), { tag: 'em', inner: 'world', from: 6 });
  assert.deepStrictEqual(md.matchInline('use `code`'), { tag: 'code', inner: 'code', from: 4 });
  assert.strictEqual(md.matchInline('**'), null);
  assert.strictEqual(md.matchInline('****'), null);
  assert.strictEqual(md.matchInline('hello *'), null);
});

t('a sentence that happens to contain # or - is not a prefix', () => {
  assert.strictEqual(md.matchBlock('See #', ' '), null);
  assert.strictEqual(md.matchBlock('score 1.', ' '), null);
  assert.strictEqual(md.matchBlock('wait -', ' '), null);
});

t('escapeHtml is what insertHTML uses for the inner span', () => {
  assert.strictEqual(md.escapeHtml('<x & "y">'), '&lt;x &amp; &quot;y&quot;&gt;');
});

// A minimal element: closest() walks parents by tag, contains() by ancestry.
function el(tag, parent) {
  const node = { nodeType: 1, tag, parentNode: parent || null };
  node.matches = (sel) => sel.split(',').map((s) => s.trim()).includes(tag);
  node.closest = (sel) => { for (let n = node; n; n = n.parentNode) if (n.matches && n.matches(sel)) return n; return null; };
  node.contains = (other) => { for (let n = other; n; n = n.parentNode) if (n === node) return true; return false; };
  return node;
}
const text = (parent) => ({ nodeType: 3, parentNode: parent });

t('Enter in a table cell is a line break; a list in a cell keeps new items', () => {
  const main = el('main'), table = el('table', el('div', main)), td = el('td', el('tr', table));
  const enter = { key: 'Enter', shiftKey: false }, shift = { key: 'Enter', shiftKey: true };
  assert.strictEqual(md.lineBreakWanted(enter, text(td), main), true);
  assert.strictEqual(md.lineBreakWanted(enter, text(el('p', td)), main), true);
  assert.strictEqual(md.lineBreakWanted(enter, text(el('th', el('tr', table))), main), true);
  assert.strictEqual(md.lineBreakWanted(enter, text(el('li', el('ul', td))), main), false);
  assert.strictEqual(md.lineBreakWanted(shift, text(el('li', el('ul', td))), main), true);
  assert.strictEqual(md.lineBreakWanted({ key: 'a' }, text(td), main), false);
});

t('outside a cell only Shift+Enter is a line break; Enter keeps making blocks', () => {
  const main = el('main'), p = el('p', main), li = el('li', el('ul', main));
  assert.strictEqual(md.lineBreakWanted({ key: 'Enter', shiftKey: false }, text(p), main), false);
  assert.strictEqual(md.lineBreakWanted({ key: 'Enter', shiftKey: false }, text(li), main), false);
  assert.strictEqual(md.lineBreakWanted({ key: 'Enter', shiftKey: true }, text(p), main), true);
  assert.strictEqual(md.lineBreakWanted({ key: 'Enter', shiftKey: true }, text(li), main), true);
  assert.strictEqual(md.lineBreakWanted({ key: 'Enter', shiftKey: true }, text(el('pre', main)), main), false);
});

t('inline code is text: a cell or Shift+Enter breaks the line there too', () => {
  const main = el('main'), td = el('td', el('tr', el('table', main)));
  assert.strictEqual(md.lineBreakWanted({ key: 'Enter', shiftKey: false }, text(el('code', td)), main), true);
  assert.strictEqual(md.lineBreakWanted({ key: 'Enter', shiftKey: true }, text(el('code', el('p', main))), main), true);
});

t('IME composition (isComposing, keyCode 229) is left alone', () => {
  const main = el('main'), td = el('td', el('tr', el('table', main)));
  const node = text(td);
  let prevented = 0, asked = 0;
  const saved = global.window;
  global.window = { getSelection: () => { asked++; return { rangeCount: 1, isCollapsed: true, getRangeAt: () => ({ startContainer: node, endContainer: node, collapsed: true }) }; } };
  try {
    const ctx = { root: main, atomicSelector: 'img' };
    assert.strictEqual(md.applyKeydown({ key: 'Enter', isComposing: true, preventDefault: () => prevented++ }, ctx), false);
    assert.strictEqual(asked, 0, 'a composing Enter read the selection');
    assert.strictEqual(md.applyKeydown({ key: 'Enter', keyCode: 229, preventDefault: () => prevented++ }, ctx), false);
    assert.strictEqual(prevented, 0, 'an IME Enter was taken from the browser');
  } finally { global.window = saved; }
});

t('a cell outside the edit root is not a cell to the editor', () => {
  const other = el('td', el('tr', el('table'))), main = el('main');
  assert.strictEqual(md.lineBreakWanted({ key: 'Enter', shiftKey: false }, text(other), main), false);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
