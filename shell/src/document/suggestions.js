import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { acceptSuggestions, decideSuggestion, listSuggestions, suggestEdits } from './api.js';

// AI suggestions in the doc (flag askEditV2). The server keeps each set of
// edits tdoc AI proposed ({ id, edits:[{ id, find, replace, state }] });
// the frame shows the pending ones in place (frame-probe.js tdoc:suggest*)
// and this hook keeps the two in step: which are on screen, which one the
// review bar is on, and what Accept / Reject do. Accept publishes on the
// server (a new version, saved as this person), then the page moves to
// that version (pending suggestions are stored and come back with it).
//
// A suggestion is named in the frame and the review bar by `${set}:${edit}`.
// What a comment card needs to lead to the edit suggested for it:
// { enabled, pendingFor(id), review(id) }.
export const SuggestContext = createContext(null);

export const suggestionKey = (set, edit) => `${set.id}:${edit.id}`;

// What a refused Accept or Reject tells the person; empty says nothing, because
// a re-list corrects the page (already decided, or replaced by newer ones).
const SETTLED_ALREADY = new Set(['nothing_pending', 'suggestion_not_found']);
export function suggestionErrorText(error) {
  const code = error?.body?.error;
  if (SETTLED_ALREADY.has(code)) return '';
  if (code === 'original_changed') return 'The original changed since this was suggested. Ask again to regenerate it.';
  if (code === 'version_conflict' || code === 'save_in_progress') return 'The doc was just updated. Try again in a moment.';
  return error?.body?.message || 'Could not do that. Try again.';
}

// What a dropped edit tells the person, from why it was dropped (the
// server's `dropped: [{ id, reason }]`): an edit unsafe to apply, one that
// would make the doc too large, or text that changed.
export function droppedText(dropped) {
  const reasons = new Set((dropped || []).map((d) => d && d.reason));
  if (reasons.has('unsafe')) return 'A suggestion could not be applied safely and was dropped. Ask again to regenerate it.';
  if (reasons.has('too_large')) return 'A suggestion would make the doc too large and was left out.';
  return 'Part of the text changed since; that suggestion was dropped. Ask again to regenerate it.';
}

// readOnly: a phone (shell/src/phone.js), where nothing changes the doc:
// suggestions show and may be rejected, Accept does nothing.
export function useSuggestions({ slug, version, enabled, readOnly = false, send, onToast, onPublished, onAccepted }) {
  const [sets, setSets] = useState([]);
  const [shown, setShown] = useState({});
  const [activeKey, setActiveKey] = useState(null);
  const [busy, setBusy] = useState(null); // { label, text }
  const [deciding, setDeciding] = useState(false);
  // Where the active suggestion ends in the doc (frame tdoc:suggestRect),
  // for the inline Accept / Reject chip the shell draws over the frame.
  const [rect, setRect] = useState(null);
  const published = useRef(0);
  const frameReady = useRef(false);

  const pending = useMemo(() => sets.flatMap((set) => set.edits
    .filter((edit) => edit.state === 'pending')
    .map((edit) => ({ key: suggestionKey(set, edit), set, edit }))), [sets]);
  const pendingSig = pending.map((p) => p.key).join('|');

  // What the frame shows, in reading order; the ones it could not place
  // (the text changed since) are left out of the review.
  const ordered = useMemo(() => pending
    .filter((p) => shown[p.key]?.ok)
    .sort((a, b) => (shown[a.key].docY || 0) - (shown[b.key].docY || 0)), [pending, shown]);

  const showAll = useCallback(() => {
    if (!enabled || !frameReady.current) return;
    send({ type: 'tdoc:suggestShow', items: pending.map((p) => ({ id: p.key, find: p.edit.find, replace: p.edit.replace })) });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, send, pendingSig]);

  useEffect(() => { showAll(); }, [showAll]);

  // The list as the server has it. Only the newest read counts, and none that
  // began before an Accept or Reject ended: it could bring back what that decided.
  const listRead = useRef(0);
  const decidingNow = useRef(false);
  const relistedAt = useRef(0);
  const [latestSeen, setLatestSeen] = useState(0);
  const relist = useCallback(async () => {
    if (!enabled || decidingNow.current) return;
    const read = ++listRead.current;
    relistedAt.current = Date.now();
    let body = null;
    try { body = await listSuggestions(slug); } catch { return; }
    if (read !== listRead.current || !Array.isArray(body?.suggestions)) return;
    setSets(body.suggestions);
    setLatestSeen((seen) => Math.max(seen, Number(body.latest_version) || 0));
  }, [enabled, slug]);

  useEffect(() => { relist(); }, [relist]);

  // Coming back to the page. Edits an agent sent while nobody here was waiting
  // show up then, and on the page's quiet sync (document-shell, relist): no poll
  // of its own. A focus and a visibility change arrive together.
  useEffect(() => {
    if (!enabled) return undefined;
    const back = () => {
      if (document.visibilityState === 'visible' && Date.now() - relistedAt.current > 2000) relist();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, [enabled, relist]);

  // The frame's reply to OUR focus request, once, shortly after: the doc's
  // own scripts share the frame's window and could post a position too.
  const asked = useRef(null);
  const focus = useCallback((key, scroll = true) => {
    setActiveKey(key);
    setRect(null);
    asked.current = key ? { key, at: Date.now() } : null;
    if (key) send({ type: 'tdoc:suggestFocus', id: key, scroll });
  }, [send]);

  // Showing rebuilds every mark, the active one's outline with them.
  const activeNow = useRef(null);
  activeNow.current = activeKey;

  // Frame messages, for the page's bridge.
  const frameHandlers = useMemo(() => ({
    'tdoc:ready': () => { frameReady.current = true; showAll(); },
    'tdoc:suggestRect': (message) => {
      const want = asked.current;
      if (!want || want.key !== String(message.id) || Date.now() - want.at > 1500) return;
      asked.current = null;
      setRect({ id: want.key, docY: Number(message.docY) || 0, left: Number(message.left) || 0, right: Number(message.right) || 0 });
    },
    'tdoc:suggestShown': (message) => {
      const next = {};
      // conflict: another pending suggestion holds the same words (the one
      // it names shows; this one comes up once that is decided).
      for (const r of message.results || []) next[r.id] = { ok: r.ok === true, docY: Number(r.docY) || 0, conflict: r.conflict ? String(r.conflict) : null };
      setShown(next);
      if (activeNow.current && next[activeNow.current]?.ok) send({ type: 'tdoc:suggestFocus', id: activeNow.current, scroll: false });
    },
  }), [showAll, send]);

  // Opened from Needs you ("Review N edits": /d/<slug>?suggestions=1): the
  // first suggestion is scrolled to, once; the address keeps no trace of it.
  const reviewAsked = useRef(typeof location !== 'undefined' && new URLSearchParams(location.search).get('suggestions') === '1');
  useEffect(() => {
    if (!reviewAsked.current) return;
    const url = new URL(location.href);
    url.searchParams.delete('suggestions');
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    // Keep the review bar on a suggestion that is still there, or one the
    // frame has yet to report on; one it could not show gives way.
    if (activeKey && ordered.some((p) => p.key === activeKey)) return;
    if (activeKey && pending.some((p) => p.key === activeKey) && !shown[activeKey]) return;
    if (ordered.length) { focus(ordered[0].key, reviewAsked.current); reviewAsked.current = false; }
    else setActiveKey(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ordered.map((p) => p.key).join('|'), activeKey, shown]);

  const step = (delta) => {
    if (!ordered.length) return;
    const at = Math.max(0, ordered.findIndex((p) => p.key === activeKey));
    focus(ordered[(at + delta + ordered.length) % ordered.length].key);
  };

  const replaceSet = (next) => setSets((list) => list.map((s) => (s.id === next.id ? next : s)));

  const decide = async (keys, decision) => {
    if (deciding || !keys.length) return;
    setDeciding(true);
    decidingNow.current = true;
    listRead.current++;
    // Deciding one decides its exact copies waiting behind it (the same edit
    // proposed again), so the same words do not come straight back: rejected
    // with it, or accepted with it (the server lands the words once).
    const same = (a, b) => a.edit.find === b.edit.find && a.edit.replace === b.edit.replace;
    const picked = pending.filter((p) => keys.includes(p.key));
    keys = [...keys, ...pending.filter((p) => !keys.includes(p.key) && shown[p.key]?.conflict && picked.some((q) => same(p, q))).map((p) => p.key)];
    const bySet = new Map();
    for (const key of keys) {
      const p = pending.find((x) => x.key === key);
      if (!p) continue;
      if (!bySet.has(p.set.id)) bySet.set(p.set.id, []);
      bySet.get(p.set.id).push(p.edit.id);
    }
    let lastVersion = 0;
    const settle = (setId, body) => {
      for (const id of body.accepted || []) send({ type: 'tdoc:suggestSettle', id: `${setId}:${id}`, accepted: true });
      for (const id of body.stale || []) send({ type: 'tdoc:suggestSettle', id: `${setId}:${id}`, accepted: false });
      if (body.suggestion) replaceSet(body.suggestion);
    };
    try {
      // Accepting from several sets (Accept all, or one with its copies) is ONE
      // call and ONE version. One publish per set, back to back, outran the
      // doc's record on the server: the later ones were refused and stayed
      // pending on the version the page moved to.
      if (decision === 'accept' && bySet.size > 1) {
        try {
          const body = await acceptSuggestions(slug, [...bySet].map(([id, editIds]) => ({ id, editIds })));
          for (const r of body.sets || []) settle(r.id, r);
          const gone = (body.sets || []).flatMap((r) => r.dropped || []);
          if (gone.length) onToast?.(droppedText(gone), true);
          if (body.version) lastVersion = body.version;
        } catch (error) {
          for (const r of error.body?.sets || []) settle(r.id, { stale: r.stale, suggestion: r.suggestion });
          const text = suggestionErrorText(error);
          if (text) onToast?.(text, true);
        }
      } else for (const [setId, editIds] of bySet) {
        try {
          const body = await decideSuggestion(slug, setId, decision, editIds);
          const done = decision === 'accept' ? body.accepted || [] : body.rejected || [];
          for (const id of done) send({ type: 'tdoc:suggestSettle', id: `${setId}:${id}`, accepted: decision === 'accept' });
          for (const id of body.stale || []) send({ type: 'tdoc:suggestSettle', id: `${setId}:${id}`, accepted: false });
          if (body.stale?.length || body.dropped?.length) onToast?.(droppedText(body.dropped), true);
          if (body.version) lastVersion = Math.max(lastVersion, body.version);
          if (body.suggestion) replaceSet(body.suggestion);
        } catch (error) {
          if (error.body?.suggestion) {
            for (const id of error.body.stale || []) send({ type: 'tdoc:suggestSettle', id: `${setId}:${id}`, accepted: false });
            replaceSet(error.body.suggestion);
          }
          const text = suggestionErrorText(error);
          if (text) onToast?.(text, true);
        }
      }
    } finally {
      decidingNow.current = false;
      setDeciding(false);
    }
    // Whatever came back, the bar then says what the server has: other sets may
    // have gone stale, been replaced or been decided elsewhere.
    relist();
    if (lastVersion) {
      published.current = Math.max(published.current, lastVersion);
      onToast?.(`Published v${lastVersion}`);
      // Show the version just published: comments are read as of the
      // version on screen, so a fixed comment reads applied only there.
      // Suggestions still pending come back with it (they are stored).
      onAccepted?.(lastVersion);
      setTimeout(() => onPublished?.(lastVersion), 700);
    }
  };

  // Ask tdoc AI. Resolves with the server's answer ({ kind:'answer' } or
  // { kind:'edits', suggestion, dropped }); progress shows on the passage.
  const request = async ({ instruction, scope = { kind: 'doc' }, passage = null, label = 'tdoc AI is editing…' }) => {
    setBusy({ label, text: passage });
    send({ type: 'tdoc:suggestBusy', text: passage, label });
    try {
      const body = await suggestEdits(slug, { instruction, baseVersion: version, scope });
      if (body?.kind === 'edits' && body.suggestion) {
        listRead.current++;
        setSets((list) => [body.suggestion, ...list.filter((s) => s.id !== body.suggestion.id)]);
        const first = body.suggestion.edits[0];
        if (first) setTimeout(() => focus(suggestionKey(body.suggestion, first)), 80);
      }
      return body;
    } finally {
      setBusy(null);
      send({ type: 'tdoc:suggestBusy', text: null, label: '' });
    }
  };

  // A person's own agent was handed the request (reply_as 'suggestions'):
  // the status shows on the passage until its propose_edits arrive. Polled,
  // as Agent activity is; given up after ten minutes. `settled` says the
  // agent has spoken or the delivery failed: an agent that only answered is
  // not still working, so the status goes, and the quiet poll goes on in case
  // its edits follow its reply. A second handoff adds to the wait.
  const waiting = useRef(null);
  const awaitAgent = ({ commentId = null, commentIds = null, label, passage = null, settled = null }) => {
    const prior = waiting.current;
    const ids = [...new Set([...(prior?.ids || []), ...(commentIds || (commentId ? [commentId] : []))])];
    const known = prior?.known || new Set(sets.map((x) => x.id));
    const checks = [...(prior?.checks || []), ...(settled ? [settled] : [])];
    if (prior) clearInterval(prior.timer);
    setBusy({ label, text: passage });
    send({ type: 'tdoc:suggestBusy', text: passage, label });
    const started = Date.now();
    const quiet = () => {
      setBusy(null);
      send({ type: 'tdoc:suggestBusy', text: null, label: '' });
    };
    const stop = () => {
      if (waiting.current) clearInterval(waiting.current.timer);
      waiting.current = null;
      quiet();
    };
    let spoke = false;
    const timer = setInterval(async () => {
      if (Date.now() - started > 10 * 60 * 1000) { stop(); return; }
      let body = null;
      try { body = await listSuggestions(slug); } catch { return; }
      const list = Array.isArray(body?.suggestions) ? body.suggestions : [];
      // Edits this person's own agent sent since, naming no comment, still
      // belong to this wait: nothing else would show them. Somebody else's
      // are not the answer being waited for. (A minute's grace: the server's clock.)
      const unnamed = (x) => !(x.comment_ids || []).length && x.mine && Date.parse(x.created) >= started - 60000;
      const fresh = list.filter((x) => !known.has(x.id) && (!ids.length || unnamed(x) || (x.comment_ids || []).some((c) => ids.includes(c))));
      if (!fresh.length) {
        if (!spoke && checks.length && checks.every((check) => check())) { spoke = true; quiet(); }
        return;
      }
      stop();
      listRead.current++;
      setSets(list);
      onToast?.('Suggestions are ready to review.');
      const first = fresh[0].edits.find((e) => e.state === 'pending');
      if (first) setTimeout(() => focus(suggestionKey(fresh[0], first)), 120);
    }, 4000);
    waiting.current = { timer, stop, ids, known, checks };
  };
  useEffect(() => () => { if (waiting.current) clearInterval(waiting.current.timer); }, []);

  // Suggestions this page cannot show because a newer version has their text:
  // the review bar offers that version.
  const unplaced = pending.filter((p) => shown[p.key] && !shown[p.key].ok && !shown[p.key].conflict).length;
  const elsewhere = !ordered.length && unplaced && latestSeen > version ? { count: unplaced, version: latestSeen } : null;

  return {
    awaitAgent,
    relist,
    elsewhere,
    openVersion: (v) => onPublished?.(v),
    stopWaiting: () => waiting.current?.stop(),
    enabled,
    sets,
    pending,
    ordered,
    activeKey,
    active: ordered.find((p) => p.key === activeKey) || null,
    rect: rect && rect.id === activeKey ? rect : null,
    // A click on a suggestion in the frame: only one the review lists.
    pick: (key) => { if (ordered.some((p) => p.key === key)) { focus(key, false); return true; } return false; },
    busy,
    deciding,
    frameHandlers,
    request,
    focus,
    next: () => step(1),
    prev: () => step(-1),
    // The one on screen (`active`, from what the frame could show), never a
    // focus that outran the frame's report: nobody accepts what they did not see.
    accept: (key) => (readOnly ? undefined : decide([key || ordered.find((p) => p.key === activeKey)?.key].filter(Boolean), 'accept')),
    reject: (key) => decide([key || ordered.find((p) => p.key === activeKey)?.key].filter(Boolean), 'reject'),
    acceptAll: () => (readOnly ? undefined : decide(ordered.map((p) => p.key), 'accept')),
    readOnly,
    rejectAll: () => decide(pending.map((p) => p.key), 'reject'),
    review: (commentId) => {
      const p = ordered.find((x) => x.edit.comment_id === commentId || (x.set.comment_ids || []).includes(commentId));
      if (p) focus(p.key);
    },
    // The comments a pending suggestion would fix.
    commentPending: (commentId) => pending.some((p) => p.edit.comment_id === commentId || (p.set.comment_ids || []).includes(commentId)),
  };
}
