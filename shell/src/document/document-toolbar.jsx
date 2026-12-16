import { AgentActivityBadge, agentActivityLabel, agentActivitySummary } from '../comments/panel/agent-activity.jsx';
import React, { useEffect, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Drawer } from '@base-ui/react/drawer';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  Moon,
  Pencil,
  Sun,
  Copy,
  CopyPlus,
  Download,
  FileCode,
  FileDown,
  FileSpreadsheet,
  FileText,
  FolderInput,
  History,
  MessageSquareText,
  Share2,
  Search,
  Sheet,
  Star,
  Table2,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AppMenu, AppMenuItem, AppMenuLinkItem, AppMenuSeparator, AppSubmenu } from '../ui/menu.jsx';
import { AppButton } from '../ui/button.jsx';
import { AskIcon } from '../ui/ask-icon.jsx';
import { usePortalContainer } from '../ui/portal.js';

// The bar names the document, and the document's name is its title. The slug
// used to sit here because an agent-picked one reads like a name, but it is a
// URL detail — already in the address bar — and a browser-created doc's slug
// is an opaque id that made a titled document read as untitled. Version and
// title carry the bar now, which is what the narrow layout already did.
// The title in the bar, editable in place by whoever owns the document. Commit
// on Enter or on leaving the field, abandon on Escape; an empty title is not a
// rename, it is a mistake, so it restores instead of clearing the name.
function DocumentTitle({ title, canRename, onRename }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const input = useRef(null);

  useEffect(() => { if (!editing) setDraft(title); }, [title, editing]);
  useEffect(() => { if (editing) input.current?.select(); }, [editing]);

  if (!canRename) return <span className="doc-title">{title || 'tdoc'}</span>;

  const commit = () => {
    setEditing(false);
    const next = draft.trim();
    if (!next || next === title) { setDraft(title); return; }
    onRename(next);
  };

  if (editing) {
    return (
      <input
        ref={input}
        className="doc-title doc-title-input"
        aria-label="Document title"
        maxLength="120"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); commit(); }
          if (event.key === 'Escape') { setDraft(title); setEditing(false); }
        }}
      />
    );
  }

  return (
    <button
      type="button"
      className="doc-title doc-title-edit"
      title="Rename"
      onClick={() => setEditing(true)}
    >
      {title || 'Untitled'}
    </button>
  );
}

// "Edited 3m ago": when the version on screen was made, in words.
export function editedAgo(iso, now = Date.now()) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'Edited just now';
  if (s < 3600) return `Edited ${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `Edited ${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `Edited ${Math.floor(s / 86400)}d ago`;
  return `Edited ${new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

// The bar's left side after the logo: the document's title, renameable by its
// owner. No space or folder crumbs (they led nowhere -- there is no sidebar
// behind them); the space is the switcher chip on the right, as on My docs.
// The version is behind "Edited …" on the right. The star sits right after
// the title, Google Docs style (Julie, 2026-11-16: "need a star here for
// saved?"): outline = not starred, filled = starred. It is the same star as
// My docs (POST /api/star), so a doc starred here is under My docs › Starred.
// Only a signed-in viewer gets one (the server boots config.viewerStar for
// them alone), so a logged-out reader sees just the title.
//
// Doc bar layout B (flag docTopbarB): `titleMenu({ rename })` returns the
// rows of the document's menu, and the title opens it; `after` follows the
// star ("Edited …", the save status).
export function DocumentBreadcrumbs({ config, title, onRename, starred = false, onToggleStar = null, titleMenu = null, after = null }) {
  if (config.isLanding) return null;
  // The owner renames, but not from a phone, where nobody edits (phone.js).
  const canRename = Boolean(config.isOwner) && !config.phone;
  return (
    <>
      {titleMenu
        ? <DocumentTitleMenu title={title} canRename={canRename} onRename={onRename}>{titleMenu}</DocumentTitleMenu>
        : <DocumentTitle title={title} canRename={canRename} onRename={onRename} />}
      {config.viewerStar && onToggleStar ? <DocumentStar starred={starred} onToggle={onToggleStar} /> : null}
      {after}
    </>
  );
}

// Layout B: the title is the document's menu, the Google Docs / Notion place
// for "this document" (what ⋯ held, plus Rename). Rename heads it for the
// owner and turns the title into the same in-place field as before.
export function DocumentTitleMenu({ title, canRename, onRename, children }) {
  const [editing, setEditing] = useState(false);
  // Rename hands focus to the field: the closing menu must not take it back
  // to the title (the field would blur, and a blur commits).
  const renaming = useRef(false);
  if (editing) {
    return <EditingTitle title={title} onDone={(next) => { renaming.current = false; setEditing(false); if (next) onRename(next); }} />;
  }
  return (
    <AppMenu
      align="start"
      finalFocus={() => !renaming.current}
      popupClassName="tdoc-title-menu"
      trigger={(
        <button id="tdoc-title-menu-btn" type="button" className="doc-title doc-title-menu" aria-label={`${title || 'Untitled'}: document menu`} title="Document menu">
          <span className="doc-title-text">{title || 'Untitled'}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      )}
    >
      {children({ rename: canRename ? () => { renaming.current = true; requestAnimationFrame(() => setEditing(true)); } : null })}
    </AppMenu>
  );
}

function EditingTitle({ title, onDone }) {
  const [draft, setDraft] = useState(title);
  const input = useRef(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const commit = () => { const next = draft.trim(); onDone(next && next !== title ? next : null); };
  return (
    <input
      ref={input}
      className="doc-title doc-title-input"
      aria-label="Document title"
      maxLength="120"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') { event.preventDefault(); commit(); }
        if (event.key === 'Escape') onDone(null);
      }}
    />
  );
}

export function DocumentStar({ starred, onToggle }) {
  const label = starred ? 'Starred' : 'Star';
  return (
    <AppButton
      variant="icon"
      id="tdoc-star-btn"
      className={`tdoc-star-btn${starred ? ' is-starred' : ''}`}
      aria-pressed={starred}
      aria-label={label}
      title={label}
      onClick={onToggle}
    >
      <Star size={16} fill={starred ? 'currentColor' : 'none'} aria-hidden="true" />
    </AppButton>
  );
}

// "Edited 3m ago", muted, on the right: when the version on screen was made.
// For a viewer who may list the doc's history (config.historyVisible, the
// shell passes `onHistory`) the words open the version history panel. For
// anyone else they are plain text: the old menu (a lone "v6 · viewing ·
// latest" and View changes) offered a history this viewer may not see. A
// reader on an older /v/N link learns that, and the way to the latest, from
// the old-version strip above the document.
// A reader who may not list the history but may see what changed (the
// shell passes `onWhatChanged`: config.changesVisible, from v2 on): the same
// words open the compare of this version against the one they last saw (or
// the one before). When this version is new to them (`fresh`), the label
// says so: "Edited just now · See what changed".
export function DocumentEdited({ config, onHistory = null, historyOpen = false, disabled = false, onWhatChanged = null, fresh = false }) {
  if (config.isLanding || config.mode === 'local') return null;
  const current = (config.versions || []).find((v) => Number(v.n) === Number(config.version)) || null;
  const words = editedAgo(current?.created);
  if (!onHistory && onWhatChanged) {
    return (
      <button id="tdoc-version-toggle" type="button" className={`tdoc-edited${fresh ? ' is-fresh' : ''}`}
        aria-label={`${words || 'Edited'}. See what changed`} title={disabled ? 'Save or discard your edits first' : 'See what changed'}
        disabled={disabled} onClick={onWhatChanged}>
        {words || 'Edited'}{fresh ? <>{'\u00a0·\u00a0'}<span className="tdoc-edited-changes">See what changed</span></> : null}
      </button>
    );
  }
  if (onHistory) {
    return (
      <button id="tdoc-version-toggle" type="button" className="tdoc-edited" aria-expanded={historyOpen}
        aria-label={`${words || 'Edited'}. Version history`} title={disabled ? 'Save or discard your edits first' : 'Version history'}
        disabled={disabled} onClick={onHistory}>
        {words || 'Version history'}
      </button>
    );
  }
  if (!words) return null;
  return <span id="tdoc-version-toggle" className="tdoc-edited is-static">{words}</span>;
}

export function DocumentPrimaryAction({
  config,
  onPublish,
  onShare,
}) {
  return config.mode === 'local' ? (
    <button id="tdoc-publish-btn" type="button" className="primary tdoc-document-primary" aria-label="Publish" onClick={onPublish}>
      <Upload size={14} /> <span>Publish</span>
    </button>
  ) : (
    <button id="tdoc-share-btn" type="button" className="tdoc-share-quiet tdoc-document-primary" aria-label="Share" onClick={onShare}>
      <Share2 size={15} /> <span>Share</span>
    </button>
  );
}

// One document-level entry for handoff activity and unsent comments. The
// comment card itself carries the state of that one comment.
// Bulk send (bulkSend: { count, agentName, onSend }), the doc page's form of
// the space page's "Send to agent (N)": while the viewer may send every open
// comment (the owner: POST /api/notify/handoff refuses another member's
// threads, comment_not_owned) and N are ready, Ask AI wears N and opens a
// small menu -- Send N comments to <agent>, then Ask AI. With none ready, or
// for anybody else, the button is exactly Ask AI (Julie, 2026-11-14: no
// second button in the bar).
export function bulkSendLabel(count, agentName) {
  return `Send ${count} comment${count === 1 ? '' : 's'} to ${agentName || 'agent'}`;
}

export function DocumentSendAgentAction({ counts = {}, unread = 0, open, onOpenChange, narrow = false, bulkSend = null, children }) {
  const portalContainer = usePortalContainer();
  const anchor = useRef(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const bulk = bulkSend && bulkSend.count > 0 && typeof bulkSend.onSend === 'function' ? bulkSend : null;
  const [visibleViewport, setVisibleViewport] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const dragStart = useRef(null);
  const dragged = useRef(false);
  useEffect(() => {
    if (!narrow || !open) return undefined;
    const visual = window.visualViewport;
    const update = () => {
      const height = Math.round(visual?.height || window.innerHeight);
      if (window.innerHeight - height > 100) setExpanded(true);
      setVisibleViewport({
        bottom: Math.max(0, window.innerHeight - ((visual?.offsetTop || 0) + height)),
        height,
      });
    };
    update();
    visual?.addEventListener('resize', update);
    visual?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      visual?.removeEventListener('resize', update);
      visual?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [narrow, open]);
  // One set of badge rules with the widget's Send to agent
  // (comments/panel/agent-activity.jsx); this surface's word is Ask AI.
  const summary = agentActivitySummary(counts, unread);
  const label = agentActivityLabel('Ask AI', summary);
  const triggerContents = <>
    <AskIcon className="tdoc-ask-ai-mark" size={18} color="var(--td-accent, #1652f0)" />
    <span className="tdoc-ask-ai-label">Ask AI</span>
    {bulk
      ? <span className="tdoc-send-agent-badge is-count" aria-hidden="true">{bulk.count > 99 ? '99+' : bulk.count}</span>
      : <AgentActivityBadge summary={summary} />}
  </>;
  const triggerProps = { id: 'tdoc-send-agent-btn', type: 'button', className: 'tdoc-send-agent-action', 'aria-label': label, title: label };
  // With bulk send the button opens the menu; the Ask AI panel below opens
  // from its second row, anchored to the same button.
  const bulkTrigger = bulk ? (
    <AppMenu
      open={menuOpen}
      onOpenChange={setMenuOpen}
      align="end"
      popupClassName="tdoc-ask-ai-menu"
      trigger={<button ref={anchor} {...triggerProps} aria-haspopup="menu">{triggerContents}</button>}
    >
      <AppMenuItem className="tdoc-ask-ai-menu-send" onClick={() => { setMenuOpen(false); bulk.onSend(); }}>
        <Send size={15} aria-hidden="true" /> {bulkSendLabel(bulk.count, bulk.agentName)}
      </AppMenuItem>
      <AppMenuItem className="tdoc-ask-ai-menu-ask" onClick={() => { setMenuOpen(false); requestAnimationFrame(() => onOpenChange(true)); }}>
        <AskIcon size={15} color="var(--td-accent, #1652f0)" /> Ask AI
      </AppMenuItem>
    </AppMenu>
  ) : null;
  if (narrow) return <Drawer.Root open={open} onOpenChange={(next) => { if (!next) setExpanded(false); onOpenChange(next); }} swipeDirection="down">
    {bulkTrigger || <Drawer.Trigger {...triggerProps}>{triggerContents}</Drawer.Trigger>}
    <Drawer.Portal container={portalContainer}>
      <Drawer.Backdrop className="tdoc-ask-drawer-backdrop" />
      <Drawer.Viewport className="tdoc-ask-drawer-viewport">
        <Drawer.Popup className="tdoc-ask-mobile-drawer" style={{ bottom: visibleViewport?.bottom ?? 0, height: Math.max(120, expanded ? (visibleViewport?.height || 600) - 48 : (visibleViewport?.height || 600) * 0.7 - 8) }}>
          <Drawer.Title className="tdoc-visually-hidden">Ask AI</Drawer.Title>
          <button type="button" className="tdoc-ask-drawer-grip" aria-label={expanded ? 'Collapse Ask AI' : 'Expand Ask AI'}
            onClick={() => { if (!dragged.current) setExpanded(!expanded); dragged.current = false; }}
            onPointerDown={(event) => { dragStart.current = event.clientY; dragged.current = false; event.currentTarget.setPointerCapture(event.pointerId); }}
            onPointerUp={(event) => {
              if (dragStart.current != null && Math.abs(dragStart.current - event.clientY) > 48) {
                dragged.current = true;
                setExpanded(event.clientY < dragStart.current);
              }
              dragStart.current = null;
            }}><span /></button>
          <Drawer.Close className="tdoc-ask-drawer-close" aria-label="Close Ask AI"><X size={20} aria-hidden="true" /></Drawer.Close>
          <Drawer.Content className="tdoc-ask-drawer-content">{children}</Drawer.Content>
        </Drawer.Popup>
      </Drawer.Viewport>
    </Drawer.Portal>
  </Drawer.Root>;
  return <Popover.Root open={open} onOpenChange={onOpenChange}>
    {bulkTrigger || <Popover.Trigger {...triggerProps}>{triggerContents}</Popover.Trigger>}
    <Popover.Portal container={portalContainer}>
      <Popover.Positioner anchor={bulk ? anchor : undefined} side="bottom" align="end" sideOffset={narrow ? 8 : 48} collisionPadding={8} positionMethod="fixed" className="tdoc-picker-positioner">
        <Popover.Popup className="tdoc-handoff-popover" aria-label="Ask AI">
          {children}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

export function DocumentOverflowActions({
  config,
  onPublish,
  onShare,
  onCopyMarkdown,
  onDuplicate,
  onDownload,
  onPrint,
  // Download as Word / Markdown / CSV / Excel: called with
  // 'docx' | 'md' | 'csv' | 'xlsx'.
  onDownloadAs,
  // { sheets, sheetDoc } from the frame: a sheet doc downloads as CSV and
  // Excel instead of Word and Markdown.
  docShape = null,
  onMoveDocument,
  onDelete,
  // Version history: one row that opens the panel, for a viewer who may list
  // the doc's history. A reader who may not gets "See what changed" instead
  // (a phone has no "Edited ..." in its bar): the same compare as the label.
  onHistory = null,
  onWhatChanged = null,
  // Read / Comment / Edit, at the top of ⋯ with the current one ticked
  // (it was a dropdown in the bar): { modes: [{ value, label, Icon }], value, onChange }.
  mode = null,
  // The owner's "Allow sheet embeds on this page": shown only when an
  // embedded sheet here is held back because a version names no writer.
  onAllowEmbeds = null,
  // "Convert to Sheet": for an editor of a doc that holds a sheet table and
  // is not a sheet doc yet (flag convertToSheet); null hides it.
  onConvertToSheet = null,
  // Layout B's title menu (flag docTopbarB), which is all the document
  // actions there are once the bar has no ⋯:
  //   onRename   "Rename" heads it (the owner)
  //   edited     "Edited 3m ago": the hint on Version history / See what
  //              changed, or a label on its own for a reader with neither
  //   readOnly   "Read only" under Mode: the note that sat in the bar
  //   markdown   the modeless page's Markdown switch (useMarkdownEdit), as a
  //              checkbox row
  //   theme      { dark, onToggle }: light / dark for a signed-out reader,
  //              who has no account menu to hold it
  //   shareRow   false: Share / Publish stay in the bar at every width
  // The star, as a row on a phone (≤480px), where the bar keeps only the
  // title and two buttons: { starred, onToggle }; null without a star.
  star = null,
  // "Search this sheet" on a phone (a touch screen, small: ui.css), where a sheet doc's page shows
  // the bar and the grid only: the sheet's search row opens on it. null
  // hides it (not a sheet doc).
  onSheetSearch = null,
  onRename = null,
  edited = '',
  readOnly = false,
  markdown = null,
  theme = null,
  shareRow = true,
}) {
  const editedHint = edited ? <span className="tdoc-menu-hint">{edited.replace(/^Edited /, '')}</span> : null;
  return (
    <>
      {onRename ? (
        <>
          <AppMenuItem className="tdoc-action-menu-item" data-action="rename" onClick={onRename}>
            <Pencil size={15} /> Rename
          </AppMenuItem>
          <AppMenuSeparator />
        </>
      ) : null}
      {onSheetSearch ? (
        <>
          <AppMenuItem className="tdoc-action-menu-item tdoc-sheet-phone-only" data-action="sheet-search" onClick={onSheetSearch}>
            <Search size={15} /> Search this sheet
          </AppMenuItem>
          <AppMenuSeparator className="tdoc-sheet-phone-only" />
        </>
      ) : null}
      {readOnly ? (
        <>
          <div className="tdoc-menu-label">Mode</div>
          <div className="tdoc-menu-note" data-action="read-only" title="Commenting is disabled by the author">
            <Eye size={15} /> Read only · commenting is off
          </div>
          <AppMenuSeparator />
        </>
      ) : null}
      {mode && mode.modes.length > 1 ? (
        <>
          <div className="tdoc-menu-label">Mode</div>
          {mode.modes.map((option) => {
            const Icon = option.Icon;
            const selected = option.value === mode.value;
            return (
              <AppMenuItem
                key={option.value}
                className={`tdoc-action-menu-item tdoc-mode-item${selected ? ' current' : ''}`}
                role="menuitemradio"
                aria-checked={selected}
                data-action={`mode-${option.value}`}
                onClick={() => mode.onChange(option.value)}
              >
                <Icon size={15} /> <span>{option.label}</span>
                {selected ? <Check className="tdoc-mode-check" size={14} /> : null}
              </AppMenuItem>
            );
          })}
          <AppMenuSeparator />
        </>
      ) : null}
      {markdown?.available ? (
        <>
          <AppMenuItem
            className="tdoc-action-menu-item tdoc-mode-item"
            role="menuitemcheckbox"
            aria-checked={Boolean(markdown.on)}
            data-action="markdown"
            disabled={Boolean(markdown.blocked) || Boolean(markdown.loading)}
            title={markdown.blocked || (markdown.on ? 'Back to the formatted page' : 'Edit this doc as Markdown')}
            onClick={() => markdown.toggle(!markdown.on)}
          >
            <FileCode size={15} /> <span>Edit as Markdown</span>
            {markdown.on ? <Check className="tdoc-mode-check" size={14} /> : null}
          </AppMenuItem>
          <AppMenuSeparator />
        </>
      ) : null}
      {onHistory ? (
        <AppMenuItem className="tdoc-action-menu-item" data-action="history" onClick={onHistory}>
          <History size={15} /> Version history{editedHint}
        </AppMenuItem>
      ) : onWhatChanged ? (
        <AppMenuItem className="tdoc-action-menu-item" data-action="what-changed" onClick={onWhatChanged}>
          <History size={15} /> See what changed{editedHint}
        </AppMenuItem>
      ) : edited ? <div className="tdoc-menu-label" data-action="edited">{edited}</div> : null}
      {onAllowEmbeds ? (
        <AppMenuItem className="tdoc-action-menu-item" data-action="allow-embeds" onClick={onAllowEmbeds}>
          <Table2 size={15} /> Allow sheet embeds on this page
        </AppMenuItem>
      ) : null}
      {onConvertToSheet ? (
        <AppMenuItem className="tdoc-action-menu-item" data-action="convert-to-sheet" onClick={onConvertToSheet}>
          <Sheet size={15} /> Convert to Sheet
        </AppMenuItem>
      ) : null}
      {star ? (
        <AppMenuItem className="tdoc-action-menu-item tdoc-phone-overflow-only" data-action="star" aria-checked={star.starred} role="menuitemcheckbox" onClick={star.onToggle}>
          <Star size={15} fill={star.starred ? 'currentColor' : 'none'} /> {star.starred ? 'Starred' : 'Star'}
        </AppMenuItem>
      ) : null}
      {!shareRow ? null : config.mode === 'local' ? (
        <AppMenuItem className="tdoc-action-menu-item tdoc-mobile-overflow-only" data-action="publish" onClick={onPublish}>
          <Upload size={15} /> Publish
        </AppMenuItem>
      ) : (
        <AppMenuItem className="tdoc-action-menu-item tdoc-mobile-overflow-only" data-action="share" onClick={onShare}>
          <Share2 size={15} /> Share
        </AppMenuItem>
      )}
      {/* Four groups: what this doc is, how to take a copy of it, the app, the
          account. Thirteen flat rows made every one of them cost a read. The
          separator carries tdoc-mobile-overflow-only because everything above
          it does — on a desktop that group is not rendered, and a rule floating
          at the top of the menu would be the only thing left of it. */}
      <AppMenuSeparator />
      {/* One row instead of three. Taking a copy of the document is a single
          intent; which format is a detail that belongs one level down.
          Duplicate stays out here — it makes a new document on tdoc, which is
          not "take this one away". */}
      <AppSubmenu
        className="tdoc-action-menu-item tdoc-export-submenu-trigger"
        trigger={(
          <>
            <Download size={15} />
            <span>Download &amp; copy</span>
            <ChevronRight className="tdoc-submenu-chevron" size={14} />
          </>
        )}
      >
        {docShape?.sheetDoc ? (
          <>
            <AppMenuItem className="tdoc-action-menu-item" data-action="download-csv" onClick={() => onDownloadAs('csv')}>
              <FileSpreadsheet size={15} /> Download CSV{docShape.sheets > 1 ? ' (this tab)' : ''}
            </AppMenuItem>
            <AppMenuItem className="tdoc-action-menu-item" data-action="download-xlsx" onClick={() => onDownloadAs('xlsx')}>
              <FileSpreadsheet size={15} /> Download Excel
            </AppMenuItem>
          </>
        ) : null}
        <AppMenuItem className="tdoc-action-menu-item" data-action="download-pdf" onClick={onPrint}>
          <FileDown size={15} /> Download PDF
        </AppMenuItem>
        {docShape?.sheetDoc ? null : (
          <>
            <AppMenuItem className="tdoc-action-menu-item" data-action="download-docx" onClick={() => onDownloadAs('docx')}>
              <FileText size={15} /> Download Word
            </AppMenuItem>
            <AppMenuItem className="tdoc-action-menu-item" data-action="download-md" onClick={() => onDownloadAs('md')}>
              <FileCode size={15} /> Download Markdown
            </AppMenuItem>
          </>
        )}
        <AppMenuItem className="tdoc-action-menu-item" data-action="download" onClick={onDownload}>
          <Download size={15} /> Download HTML
        </AppMenuItem>
        <AppMenuSeparator />
        <AppMenuItem className="tdoc-action-menu-item" data-action="copy" onClick={onCopyMarkdown}>
          <Copy size={15} /> Copy as Markdown
        </AppMenuItem>
      </AppSubmenu>
      {/* Not on a phone: the copy is a new doc, and a phone views and
          comments only (shell/src/phone.js). */}
      {config.mode === 'published' && !config.phone ? (
        <AppMenuItem className="tdoc-action-menu-item" data-action="duplicate" onClick={onDuplicate}>
          <CopyPlus size={15} /> Duplicate
        </AppMenuItem>
      ) : null}
      {onMoveDocument || config.ownerManage ? <AppMenuSeparator /> : null}
      {onMoveDocument ? (
        <AppMenuItem className="tdoc-action-menu-item" data-action="move-document" onClick={onMoveDocument}>
          <FolderInput size={15} /> Move document…
        </AppMenuItem>
      ) : null}
      {config.ownerManage ? (
        <AppMenuItem className="tdoc-action-menu-item" data-action="delete" tone="danger" onClick={onDelete}>
          <Trash2 size={15} /> Delete doc…
        </AppMenuItem>
      ) : null}
      {theme ? (
        <>
          <AppMenuSeparator />
          <AppMenuItem className="tdoc-action-menu-item" data-action="theme" onClick={theme.onToggle}>
            {theme.dark ? <Sun size={15} /> : <Moon size={15} />} {theme.dark ? 'Light mode' : 'Dark mode'}
          </AppMenuItem>
        </>
      ) : null}
    </>
  );
}

// The landing bar's GitHub entry: the mark itself plus the live star count,
// exactly as the pre-React bar drew it (chrome.css styles .tdoc-github-btn /
// .tdoc-gh-stars). Both marks are inlined rather than taken from the icon set:
// lucide dropped brand icons, and a generic "external link" glyph reads as a
// share control, not as GitHub.
const GITHUB_MARK = 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z';
const STAR_MARK = 'M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z';

function starCount(stars) {
  if (typeof stars !== 'number' || stars < 0) return null;
  return stars >= 1000 ? `${(stars / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(stars);
}

// The landing's way to the feedback widget for one's own site (/feedback):
// a quiet text link in the desktop bar, a row in the phone's ⋯ (the bar has
// no room for words there). Dogfood 2026-11-20: nothing on the landing's
// first screen led there.
export const LANDING_FEEDBACK_LABEL = 'Feedback for your site';
export const LANDING_FEEDBACK_HREF = '/feedback';

export function LandingFeedbackMenuItem() {
  return (
    <AppMenuLinkItem className="tdoc-action-menu-item tdoc-mobile-overflow-only tdoc-landing-feedback-item" href={LANDING_FEEDBACK_HREF}>
      <MessageSquareText size={15} /> {LANDING_FEEDBACK_LABEL}
    </AppMenuLinkItem>
  );
}

export function LandingActions({ stars }) {
  const count = starCount(stars);
  return (
    <>
    <a className="tdoc-landing-feedback-link" href={LANDING_FEEDBACK_HREF}>{LANDING_FEEDBACK_LABEL}</a>
    <a
      id="tdoc-github-btn"
      className="tdoc-github-btn"
      href="https://github.com/tornado-doc/tdoc"
      target="_blank"
      rel="noopener noreferrer"
      title={count === null ? 'tdoc on GitHub' : `${stars} stars on GitHub`}
      aria-label="tdoc on GitHub"
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path d={GITHUB_MARK} />
      </svg>
      {count === null ? null : (
        <span className="tdoc-gh-stars">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d={STAR_MARK} />
          </svg>
          {count}
        </span>
      )}
    </a>
    </>
  );
}
