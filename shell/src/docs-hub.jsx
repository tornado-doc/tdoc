import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus, Globe, Inbox, LayoutGrid, List, ListFilter, MessageSquareText, Plus, Search, Settings, Trash2, UsersRound, X } from 'lucide-react';
import { TopBar } from './top-bar.jsx';
import { AppDialog } from './ui/dialog.jsx';
import { AppButton } from './ui/button.jsx';
import { AppSelect } from './ui/select.jsx';
import { AppMenu, AppMenuItem, AppMenuSeparator } from './ui/menu.jsx';
import { AgentRecipe, CreateMenu, agentRecipeFor } from './create-from-scratch.jsx';
import { usePhone } from './hooks/use-phone.js';
import { WriteWithAiDialog } from './write-with-ai.jsx';
import { createBlankDeck } from './blank-deck.js';
import { SheetDropHint, SheetFilePicker, SheetImportDialog, createBlankSheet, isSheetFileName, sheetErrorText, useSheetFileDrop } from './sheet-import.jsx';
import { PdfFilePicker, PdfImportDialog, isPdfFile } from './pdf-import.jsx';
import { DocList, DocRow, FolderRow, RowMenu, day, shareMenuItem } from './docs-hub/rows.jsx';
import { OnboardingChecklist } from './docs-hub/onboarding-checklist.jsx';
import { onboardingChecklistShown } from './docs-hub/row-meta.js';
import { addFolderOnce, isFolderNameClash } from './docs-hub/folder-names.js';
import { ConnectorsBody } from './connectors-page.jsx';
import { DevicesBody } from './tokens-page.jsx';
import { ConnectAiAppsSection } from './connect-ai-apps.jsx';
import { SignInMethodsCard } from './docs-hub/sign-in-methods.jsx';
import { ProfileSettingsCard } from './docs-hub/display-name.jsx';
import { DeleteAccountCard } from './docs-hub/delete-account.jsx';
import { copyText } from './document/model.js';
import { InviteField } from './document/owner-access-dialog.jsx';
import { QuotaBumpDialog, ShareLinkRow } from './document/document-dialogs.jsx';
import {
  createFolder,
  deleteDocument,
  listMyComments,
  deleteFolder as deleteFolderRequest,
  moveDocsToFolder,
  moveDocsToTeam,
  removeTeamMember,
  renameFolder,
  restoreFromTrash,
  updateFolderAccess,
} from './document/api.js';
import { TrashPane } from './docs-hub/trash.jsx';
import { DocCollection } from './docs-hub/doc-cards.jsx';
import { DOC_TYPES, MyDocsSidebar, folderTree } from './docs-hub/my-docs-sidebar.jsx';
import { NeedsYou, needsCards, useNeedsInbox } from './docs-hub/needs-you.jsx';
import { SettingsPage } from './docs-hub/settings-page.jsx';
import { docTypeOf } from './docs-hub/row-meta.js';
import { rememberTrashed } from './recent-trash.js';
import { SiteEmbedDialog, SitesPane, canAddSite, isTestSite, useFeedbackSpaces } from './docs-hub/sites.jsx';
import {
  CommentsPane,
  LeaveTeamDialog,
  MoveFolderToTeamDialog,
  MoveToTeamDialog,
  NewTeamDialog,
  TeamCommentsPane,
  TeamPane,
  TeamSettingsPane,
} from './docs-hub/teams.jsx';
import { useDocsHub } from './hooks/use-docs-hub.js';
import { folderContents, folderPathLabel, matchesCatalogQuery, sortCatalogDocs } from './docs-hub/search.js';
import { TextSearchResults, useTextSearch } from './docs-hub/text-search.jsx';
import { isFeatureOn } from './feature-flags.js';
import { markShareAfterNav } from './profile-posters.js';
import { AgentTip } from './agent-tip-card.jsx';
import './docs-hub.css';
import './docs-hub/my-docs-a.css';

const VIEWS = [['docs', 'Docs'], ['recent', 'Recent'], ['starred', 'Starred'], ['comments', 'Comments'], ['trash', 'Trash'], ['settings', 'Settings'], ['needs', 'Needs you']];
// commentsSitesTabs: Sites, beside Comments (the sites people comment on;
// Comments lists only comments, docs' and sites' together).
const SITES_VIEWS = [...VIEWS.slice(0, 4), ['sites', 'Sites'], ...VIEWS.slice(4)];
const viewsFor = (sitesTabs) => (sitesTabs ? SITES_VIEWS : VIEWS);
// The one-column layout's tabs; Needs you is the wide layout's alone.
const oldTabsFor = (sitesTabs) => viewsFor(sitesTabs).filter(([id]) => id !== 'needs');
const CATALOG_LAYOUT_KEY = 'tdoc.catalogLayout';
// Wide layout (A): grid or list, remembered apart from the phone's choice.
const MY_DOCS_LAYOUT_KEY = 'tdoc.myDocsLayout';
const SCOPES = [['needs', 'Needs you'], ['recent', 'Recent'], ['starred', 'Starred'], ['docs', 'All docs']];
const PHONE_SCOPES = [['docs', 'All docs'], ['recent', 'Recent'], ['starred', 'Starred'], ['needs', 'Needs you']];
const WIDE_QUERY = '(min-width: 900px)';

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => (typeof matchMedia === 'function' ? matchMedia(query).matches : true));
  useEffect(() => {
    if (typeof matchMedia !== 'function') return undefined;
    const list = matchMedia(query);
    const change = () => setMatches(list.matches);
    change();
    list.addEventListener('change', change);
    return () => list.removeEventListener('change', change);
  }, [query]);
  return matches;
}

// A folder and every folder under it.
function folderSubtree(id, folders) {
  const tree = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const item of folders) if (tree.has(item.parent) && !tree.has(item.id)) { tree.add(item.id); grew = true; }
  }
  return tree;
}

// A profile lists only Public docs, and pinning one makes it Public. Say so
// every time the doc is not Public yet (an unknown visibility counts as not).
function pinNeedsPublicConfirm(visibility) {
  return visibility !== 'public';
}

function HubDialog({ title, children, confirmLabel, danger, busy = false, onConfirm, onClose, actions }) {
  return (
    <AppDialog
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={title}
      actions={actions || (
        <>
          <AppButton onClick={onClose}>Cancel</AppButton>
          {onConfirm ? (
            <AppButton variant={danger ? 'danger' : 'primary'} className={danger ? 'danger' : 'primary'} disabled={busy} aria-busy={busy || undefined} onClick={onConfirm}>
              {confirmLabel}
            </AppButton>
          ) : null}
        </>
      )}
    >
      {children}
    </AppDialog>
  );
}

// A name prompt. Folders were its first caller; renaming a document is its
// second, and neither wants its own copy of an input that commits on Enter.
// One save at a time: Enter and the button are ignored while a request is in
// flight, so a double click or Enter-then-click never sends two creates.
// `onSave` may resolve to { error } (a name already taken): it shows under the
// input and the dialog stays open.
function NameDialog({ title, confirmLabel, initialName, maxLength = 60, onSave, onClose }) {
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const busyRef = useRef(false);
  const save = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await onSave(name);
      if (result && result.error) setError(result.error);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return (
    <HubDialog title={title} confirmLabel={confirmLabel} busy={busy} onConfirm={save} onClose={onClose}>
      <input
        type="text"
        maxLength={maxLength}
        autoFocus
        value={name}
        aria-invalid={error ? true : undefined}
        onChange={(event) => { setName(event.target.value); if (error) setError(''); }}
        onKeyDown={(event) => { if (event.key === 'Enter') save(); }}
      />
      {error ? <p className="tdoc-send-notice tdoc-notify-error" role="alert">{error}</p> : null}
    </HubDialog>
  );
}

// `team` (its name) for a team folder: there a private link opens for the
// whole team plus whoever is invited.
function FolderShareDialog({ folder, team = '', onClose, onAccess }) {
  const [visibility, setVisibility] = useState(folder.visibility === 'private' ? 'private' : 'unlisted');
  const [allowedUsers, setAllowedUsers] = useState(() => folder.allowed_users || []);
  const [shareId, setShareId] = useState(folder.share_id || '');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [minting, setMinting] = useState(!folder.share_id);
  const savedRef = useRef({
    visibility: folder.visibility === 'private' ? 'private' : 'unlisted',
    allowed_users: folder.allowed_users || [],
    share_id: folder.share_id || '',
  });

  useEffect(() => {
    setVisibility(savedRef.current.visibility);
    setAllowedUsers(savedRef.current.allowed_users);
    setShareId(savedRef.current.share_id);
  }, [folder.id]);

  const shareUrl = shareId
    ? `${location.origin}/f/${encodeURIComponent(shareId)}`
    : '';
  const invitedCount = allowedUsers.length;
  const accessDescription = visibility !== 'private'
    ? 'Anyone with the link sees docs they already have permission to read.'
    : invitedCount
      ? `Only ${team ? `${team} members` : 'you'} and ${invitedCount} invited ${invitedCount === 1 ? 'person' : 'people'} can open this folder. Docs keep their own access.`
      : `Only ${team ? `${team} members` : 'you'} can open this folder. Add people below to invite them.`;

  const save = async (patch, { quiet = false } = {}) => {
    const previous = { visibility, allowedUsers, shareId };
    const nextVisibility = patch.visibility ?? visibility;
    const nextAllowed = patch.allowed_users ?? allowedUsers;
    setVisibility(nextVisibility);
    setAllowedUsers(nextAllowed);
    setBusy(true);
    if (!quiet) setStatus('Saving…');
    const saved = await onAccess(patch.share === false ? { share: false } : { visibility: nextVisibility, allowed_users: nextAllowed });
    setBusy(false);
    if (!saved) {
      setVisibility(previous.visibility);
      setAllowedUsers(previous.allowedUsers);
      setShareId(previous.shareId);
      setStatus('Could not save.');
      return;
    }
    const next = {
      visibility: saved.visibility === 'private' ? 'private' : 'unlisted',
      allowed_users: saved.allowed_users || [],
      share_id: saved.share_id || '',
    };
    savedRef.current = next;
    setVisibility(next.visibility);
    setAllowedUsers(next.allowed_users);
    setShareId(next.share_id);
    setStatus(quiet ? '' : patch.share === false ? 'Link turned off.' : 'Saved.');
  };

  // A folder only gets its link the first time its access is saved, so one
  // still on its default access ("the team and people I invite") had nothing
  // to copy. Saving the current access as the dialog opens mints the link;
  // the link still opens only for people who already have access.
  useEffect(() => {
    if (savedRef.current.share_id) { setMinting(false); return; }
    setMinting(true);
    save({}, { quiet: true }).finally(() => setMinting(false));
  }, [folder.id]);

  return (
    <HubDialog
      title="Share"
      onClose={onClose}
      actions={(
        <>
          {shareId ? (
            <AppButton className="folder-unshare" disabled={busy} onClick={() => save({ share: false, visibility: 'private', allowed_users: [] })}>
              Stop sharing
            </AppButton>
          ) : null}
          <AppButton onClick={onClose}>Close</AppButton>
        </>
      )}
    >
      {shareUrl ? (
        <>
          <ShareLinkRow url={shareUrl} disabled={busy} onCopy={() => copyText(shareUrl).then(() => setStatus('Copied.'))} />
        </>
      ) : (
        <p className="muted" style={{ marginTop: 0 }}>
          {minting ? 'Getting the link…' : 'Choose who has access to mint a share link.'}
        </p>
      )}
      <p className="muted" style={{ margin: '8px 0 0' }}>
        {folder.name} · docs keep their own access
      </p>

      <section className="manage-section">
        <label className="field" htmlFor="tdoc-folder-access">Who has access</label>
        <AppSelect
          id="tdoc-folder-access"
          value={visibility}
          disabled={busy}
          onChange={(next) => save({ visibility: next })}
          options={[
            { value: 'private', label: team ? 'The team and people I invite' : 'Only people I invite' },
            { value: 'unlisted', label: 'Anyone with the link' },
          ]}
        />
        <p className="manage-hint">{accessDescription}</p>

        {visibility === 'private' ? (
          <>
            <label className="field">Invite by GitHub username</label>
            <InviteField
              users={allowedUsers}
              onChange={(users) => save({ allowed_users: users })}
            />
          </>
        ) : null}
      </section>
      {status ? <p className="muted" style={{ margin: '8px 0 0' }}>{status}</p> : null}
    </HubDialog>
  );
}

// One rule for every list: a document says whose it is, and your own say "me",
// the way a docs list's Owner column reads. A document with nobody recorded —
// published before hosted accounts, or living on a self-hosted worker — says
// nothing rather than guessing.
function ownerLabel(doc, viewer) {
  if (doc.mine) return 'me';
  if (!doc.owner) return null;
  return viewer && doc.owner === viewer ? 'me' : doc.owner;
}

// Personal and team spaces share this exact catalog control bar. A space may
// add its own action at the end, but search and sort never fork again.
function DocsToolbar({ query, onQuery, sort, onSort, children }) {
  return (
    <div className="toolbar">
      <label className="search-field">
        <Search size={15} />
        <input
          type="search"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="Search all docs · try title:roadmap"
          aria-label="Search docs"
          aria-description="Searches every folder. Narrow a term with title, slug, preview, or path followed by a colon."
        />
      </label>
      <AppSelect
        plain
        className="toolbar-select"
        ariaLabel="Sort docs"
        value={sort}
        onChange={onSort}
        options={[
          { value: 'updated', label: 'Last updated' },
          { value: 'created', label: 'Created' },
          { value: 'title', label: 'Title' },
        ]}
      />
      {children}
      {query.trim() ? (
        <p className="search-syntax">Searching every folder · narrow with <code>title:</code>, <code>preview:</code>, <code>path:</code>, or <code>slug:</code></p>
      ) : null}
    </div>
  );
}

// Feedback spaces: one row per app, with where its comments stand. The row
// opens the space's own page (the comment list), not a document.
// With `team`, that team's spaces (every member sees them; its managers get
// the site settings).
function FeedbackList({ spaces: initial, teams = [], team = null }) {
  // Counts cost a comment read per space, so they load when the tab opens.
  const [spaces, setSpaces] = useFeedbackSpaces(initial, team);
  const [embedding, setEmbedding] = useState(null);
  const [teamFirst, setTeamFirst] = useState(null);
  // Site mode lets many people comment into one space, and many people's
  // work belongs to a team. A personal space whose owner runs a team is
  // offered the move first (the doc picker and /api/team/move), with one
  // click to stay personal. Only teams this person admins: a team doc is
  // managed by its admins, so a member's move would lose them the setting.
  const adminTeams = (teams || []).filter((team) => team.role === 'admin');
  const addToSite = (space) => {
    if (!space.site && !space.workspace_id && adminTeams.length) setTeamFirst({ space, busy: false, error: '' });
    else setEmbedding(space);
  };
  const moveFirst = async (team) => {
    const { space } = teamFirst;
    setTeamFirst((current) => ({ ...current, busy: true, error: '' }));
    try {
      await moveDocsToTeam([space.slug], team.id);
      const moved = { ...space, workspace_id: team.id };
      setSpaces((list) => list.map((s) => (s.slug === space.slug ? moved : s)));
      setTeamFirst(null);
      setEmbedding(moved);
    } catch (err) {
      setTeamFirst((current) => ({ ...current, busy: false, error: err.message || 'Could not move this space.' }));
    }
  };
  if (!spaces.length && team) return null;
  if (!spaces.length) {
    // The first visit to this tab is usually someone who has not tried it:
    // say what it is and how to start, rather than "nothing here".
    return (
      <div className="tdoc-fb-empty">
        <div className="tdoc-fb-empty-art" aria-hidden="true">
          <span className="win"><i /><i /><i /></span>
          <span className="pin">💬</span>
        </div>
        <h3>Collect feedback on your own app</h3>
        <p className="muted">Click anything in the app you are building, say what is wrong, and hand it to your agent. Every app you comment on gets a list here.</p>
        <ol>
          <li><b>Get the bookmark</b> — drag it to your bookmarks bar.</li>
          <li><b>Open your app</b> and click it, then <b>+ Comment</b>.</li>
          <li><b>Share</b> the list with teammates, or <b>Send to agent</b>.</li>
        </ol>
        <a className="ui-btn ui-btn-primary ui-btn-m" href="/feedback">Get the bookmark</a>
      </div>
    );
  }
  return (
    <>
    <div className="doc-list">
      {spaces.map((space) => {
        let host = space.origin;
        try { host = new URL(space.origin).host; } catch (_) {}
        // In a team's list: whoever may manage the space (its admins, its
        // maker) gets the site settings; "joined" means nothing there.
        const manages = team ? Boolean(space.can_manage) : space.mine;
        return (
          <div key={space.slug} className="doc-row flat-row tdoc-fb-row">
            <a className="doc-info" href={`/d/${encodeURIComponent(space.slug)}`}>
              <span className="doc-title">{host}</span>
              <div className="doc-meta">
                {[space.open == null ? null : `${space.open} open`, space.replied ? `${space.replied} replied` : null, team || space.mine ? null : 'joined', space.site ? 'on the site' : null, `updated ${day(space.updated)}`].filter(Boolean).join(' · ')}
              </div>
            </a>
            {manages ? (
              <AppButton className="tdoc-fb-embed-btn" onClick={() => addToSite(space)}>
                {space.site ? 'Site settings' : 'Add to your site'}
              </AppButton>
            ) : null}
          </div>
        );
      })}
    </div>
    {teamFirst ? (
      <MoveToTeamDialog
        title="Move it to a team first?"
        intro="Comments from your site's visitors are team work: in a team, its members see them and its admins decide who else can comment."
        teams={adminTeams}
        count={1}
        busy={teamFirst.busy}
        error={teamFirst.error}
        skipLabel="Keep it personal"
        onSkip={() => { const { space } = teamFirst; setTeamFirst(null); setEmbedding(space); }}
        onClose={() => { if (!teamFirst.busy) setTeamFirst(null); }}
        onMove={moveFirst}
      />
    ) : null}
    {embedding ? (
      <SiteEmbedDialog
        space={embedding}
        onClose={() => setEmbedding(null)}
        onSaved={(site) => setSpaces((list) => list.map((s) => (s.slug === embedding.slug ? { ...s, site } : s)))}
      />
    ) : null}
    </>
  );
}

// Teams that invited you by handle or address and you have not joined yet.
// An invite by handle sends no email, so this is where the person finds it.
function TeamInviteBanner({ invites }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const join = async (team) => {
    setBusy(team.id);
    setError('');
    try {
      const r = await fetch('/api/team/accept-invite', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: team.id }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error === 'team_full' ? `${team.name} is full.` : (body.message || body.error || 'Could not join'));
      location.href = `/me?team=${encodeURIComponent(team.id)}`;
    } catch (err) {
      setError(err.message);
      setBusy('');
    }
  };
  return (
    <div className="tm-invites" role="region" aria-label="Team invitations">
      {invites.map((team) => (
        <div key={team.id} className="tm-invite">
          <UsersRound size={16} aria-hidden="true" />
          <span className="tm-invite-text"><b>{team.name}</b> invited you to its team{team.member_count ? ` · ${team.member_count} ${team.member_count === 1 ? 'member' : 'members'}` : ''}</span>
          <AppButton variant="primary" className="primary" disabled={busy === team.id} onClick={() => join(team)}>
            {busy === team.id ? 'Joining…' : 'Join'}
          </AppButton>
        </div>
      ))}
      {error ? <p className="tm-invite-error" role="status">{error}</p> : null}
    </div>
  );
}

function CatalogLayoutToggle({ layout, onLayout }) {
  return (
    <div className="catalog-layout" role="group" aria-label="Document layout">
      <button type="button" className={layout === 'grid' ? 'is-active' : ''} aria-label="Grid view" aria-pressed={layout === 'grid'} onClick={() => onLayout('grid')}><LayoutGrid size={17} /></button>
      <button type="button" className={layout === 'list' ? 'is-active' : ''} aria-label="List view" aria-pressed={layout === 'list'} onClick={() => onLayout('list')}><List size={18} /></button>
    </div>
  );
}

function FlatList({ docs, label, viewer, empty, onToggleStar, layout }) {
  if (!docs.length) return <p className="empty">{empty}</p>;
  return (
    <DocList
      docs={docs}
      layout={layout}
      rowProps={(doc) => ({
        className: 'flat-row',
        meta: [ownerLabel(doc, viewer), { label, at: doc.at }],
        onToggleStar,
        menuItems: [shareMenuItem(doc)],
      })}
    />
  );
}

function AccountSettingsPane({ identity, profile, onNameSaved }) {
  const name = identity?.name || identity?.email || identity?.login || 'Your account';
  return (
    <section className="tm-settings" aria-label="Personal workspace settings">
      <div className="tm-settings-title"><h2>Workspace settings</h2><p>Settings for your personal workspace.</p></div>
      <ProfileSettingsCard name={name} profile={profile} onNameSaved={onNameSaved} />
      <SignInMethodsCard />
      <ConnectAiAppsSection className="tm-settings-card" />
      <section className="tm-settings-card" id="agents">
        <div className="tm-settings-head"><div><h2>Agents</h2><p>Connect Raft, Claude Code, Codex, or a webhook for this workspace.</p></div></div>
        <ConnectorsBody returnTo="/me?view=settings#agents" />
      </section>
      <section className="tm-settings-card" id="agent-access">
        <div className="tm-settings-head"><div><h2>Agent access</h2><p>Computers and agents that can act as you, and which workspaces each one can reach.</p></div></div>
        <DevicesBody />
      </section>
      {isFeatureOn('deleteAccount') ? <DeleteAccountCard /> : null}
    </section>
  );
}

// Claim or change via the same AppDialog / HubDialog surface as rename +
// folder share. Letters/numbers/hyphens; changing frees the previous @handle.
function ClaimHandleDialog({ suggested, current, onClose }) {
  const changing = Boolean(current);
  const [name, setName] = useState(suggested || current || '');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setStatus('');
    try {
      const r = await fetch('/api/me/handle', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: name }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        setStatus(
          body.error === 'handle_taken' ? 'That handle is taken.'
            : body.error === 'reserved_handle' ? 'That name is reserved.'
            : body.error === 'invalid_handle' ? 'Use letters, numbers, and hyphens.'
            : body.error === 'sign_in_required' ? 'Sign in again, then retry.'
            : body.error === 'forbidden' ? 'This account cannot claim a handle here.'
            : body.error ? `Could not claim (${body.error}).`
            : 'Could not claim handle.',
        );
        setBusy(false);
        return;
      }
      markShareAfterNav();
      if (body.url) location.assign(body.url.includes('?') ? `${body.url}&share=1` : `${body.url}?share=1`);
      else location.reload();
    } catch {
      setStatus('Could not claim handle.');
      setBusy(false);
    }
  };

  return (
    <HubDialog
      title={changing ? 'Change your public URL' : 'Claim your public URL'}
      confirmLabel={busy ? (changing ? 'Saving…' : 'Claiming…') : (changing ? 'Save' : 'Claim')}
      onConfirm={save}
      onClose={onClose}
    >
      <p className="manage-hint">
        {changing
          ? 'Public docs show at tdoc.dev/@handle. Changing frees the old name.'
          : 'Public docs show at tdoc.dev/@handle. Letters, numbers, hyphens.'}
      </p>
      <label className="field" htmlFor="tdoc-handle-claim">Handle</label>
      <input
        id="tdoc-handle-claim"
        type="text"
        maxLength={39}
        autoFocus
        disabled={busy}
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') save(); }}
        placeholder={suggested || current || 'you'}
      />
      {status ? <p className="manage-hint">{status}</p> : null}
    </HubDialog>
  );
}

// Page-level orchestrator for /me. State and mutations live in useDocsHub;
// rows and menus are the shared docs-hub/rows.jsx components; every modal is
// the AppDialog facade. This component only decides what is on screen.
export function DocsHub({ boot }) {
  // A phone views and comments only (shell/src/phone.js): a new doc there
  // could not be written, so no New menu, no Blank doc / sheet / deck, no
  // import or spreadsheet drop.
  const phone = usePhone();
  const capabilities = { folders: true, delete: true, star: true, create: true, ...(boot.capabilities || {}), ...(phone ? { create: false } : {}) };
  const viewer = boot.identity?.login || '';
  // The account menu follows a name saved in Settings without a reload.
  const [identity, setIdentity] = useState(() => boot.identity || null);
  const hub = useDocsHub({
    boot,
    // /me is session-gated by the server; a 401 mid-visit means the session
    // expired, and the route's own redirect is the sign-in path.
    onUnauthorized: () => { location.href = '/?notice=signin'; },
  });
  // Every workspace uses the same navigation; every view follows the active
  // workspace, including Recent and Starred.
  // Keep old ?tab=feedback links working while moving to the unified ?view=.
  // Comments and Sites as two tabs (commentsSitesTabs, dev mode). Off: the
  // Comments tab lists the sites (My docs) or the sites over the team's
  // comments, as before.
  const [sitesTabs] = useState(() => isFeatureOn('commentsSitesTabs'));
  const [view, setView] = useState(() => {
    const params = new URLSearchParams(location.search);
    const asked = params.get('view') || params.get('tab');
    const normalized = asked === 'feedback' ? (sitesTabs ? 'sites' : 'comments') : asked === 'mine' ? 'docs' : asked;
    return viewsFor(sitesTabs).some(([id]) => id === normalized) ? normalized : 'docs';
  });
  // A Sites row's name opens Comments on that site alone; leaving Comments
  // drops the filter.
  const [commentsSite, setCommentsSite] = useState('');
  useEffect(() => { if (view !== 'comments') setCommentsSite(''); }, [view]);
  // One-column layout: the tab bar scrolls sideways on a phone, so the tab
  // that is on is scrolled into it (its own scroll only, never the page's).
  const oldTabs = useRef(null);
  useEffect(() => {
    const bar = sitesTabs ? oldTabs.current : null;
    const tab = bar && bar.querySelector('.tab.is-active');
    if (!tab) return;
    bar.scrollLeft += tab.getBoundingClientRect().left - bar.getBoundingClientRect().left - (bar.clientWidth - tab.offsetWidth) / 2;
  }, [sitesTabs, view]);
  const openSiteComments = (space) => { setCommentsSite(space.slug); setView('comments'); };
  // Capture the account-menu destination before useDocsHub normalizes the URL.
  // ?new_team=1 is the top-bar switcher's "New team" from any page.
  const [modal, setModal] = useState(() => (
    boot.profile && location.hash === '#claim-profile' ? { type: 'claim-handle' }
      : new URLSearchParams(location.search).get('new_team') === '1' ? { type: 'new-team' } : null
  ));
  const [pins, setPins] = useState(() => new Set(boot.profile?.pins || []));
  const [teams, setTeams] = useState(() => boot.teams || []);
  const [teamDocs, setTeamDocs] = useState(() => boot.team_docs || []);
  const [layout, setLayoutState] = useState(() => {
    try { return localStorage.getItem(CATALOG_LAYOUT_KEY) === 'grid' ? 'grid' : 'list'; } catch { return 'list'; }
  });
  const setLayout = (next) => {
    setLayoutState(next);
    try { localStorage.setItem(CATALOG_LAYOUT_KEY, next); } catch { /* preference only */ }
  };
  // Layout A where the myDocsA flag is on (dev mode, PR previews): the
  // sidebar and cards on a wide screen, one column of rows with chip rows for
  // the views, types and folders on a phone (phoneA). Flag off, every width
  // keeps the old one-column layout.
  const [myDocsA] = useState(() => isFeatureOn('myDocsA'));
  const wide = useMediaQuery(WIDE_QUERY);
  const layoutA = myDocsA;
  const phoneA = layoutA && !wide;
  // A phone has no list table to select in: Select turns on the checkboxes.
  const [phoneSelecting, setPhoneSelecting] = useState(false);
  const [phoneSearch, setPhoneSearch] = useState(false);
  // The chip rows scroll sideways: keep the chips that are on in sight (a
  // folder chosen from a link, a filter set before the row was scrolled).
  const [cardLayout, setCardLayoutState] = useState(() => {
    try { return localStorage.getItem(MY_DOCS_LAYOUT_KEY) === 'list' ? 'list' : 'grid'; } catch { return 'grid'; }
  });
  const setCardLayout = (next) => {
    setCardLayoutState(next);
    try { localStorage.setItem(MY_DOCS_LAYOUT_KEY, next); } catch { /* preference only */ }
  };
  const [docType, setDocType] = useState(() => {
    const asked = new URLSearchParams(location.search).get('type');
    return DOC_TYPES.some((type) => type.id === asked) ? asked : '';
  });
  const needsInbox = useNeedsInbox(layoutA && Boolean(boot.identity));
  useEffect(() => { if (!layoutA && view === 'needs') setView('docs'); }, [layoutA, view]);
  const [space, setSpace] = useState(() => {
    const initial = new URLSearchParams(location.search).get('team') || '';
    return (boot.teams || []).some((team) => team.id === initial) ? initial : '';
  });
  const team = teams.find((item) => item.id === space) || null;
  // A team's folders: shared by its members, filed into by the doc's author
  // or an admin (agents do the same through tdoc-folder).
  const [teamFolders, setTeamFolders] = useState(() => boot.team_folders || {});
  const [teamFolder, setTeamFolder] = useState(() => {
    const params = new URLSearchParams(location.search);
    const initial = params.get('folder') || '';
    return ((boot.team_folders || {})[params.get('team') || ''] || []).some((item) => item.id === initial) ? initial : '';
  });
  const spaceFolders = team ? teamFolders[team.id] || [] : [];
  const teamFolderById = new Map(spaceFolders.map((item) => [item.id, item]));
  const teamPath = [];
  for (let cur = teamFolderById.get(teamFolder); cur && teamPath.length < 8; cur = teamFolderById.get(cur.parent)) teamPath.unshift(cur);
  // A team's feedback spaces come with its docs but, as in My docs, are
  // listed under Comments rather than among the documents.
  const allTeamDocs = team ? teamDocs.filter((doc) => doc.team === team.id && doc.kind !== 'feedback') : [];
  const teamFeedback = team ? teamDocs.filter((doc) => doc.team === team.id && doc.kind === 'feedback') : [];
  // commentsSitesTabs: My docs' Sites are the person's own and joined sites
  // that are not one of their teams' (those are on the team's Sites); test
  // sites are not counted.
  const mySites = Array.isArray(boot.feedback) ? boot.feedback : [];
  const inMySites = (space) => !space.workspace_id || !teams.some((item) => item.id === space.workspace_id);
  const scopeSites = team ? teamFeedback : mySites.filter(inMySites);
  const sitesCount = scopeSites.filter((space) => !isTestSite(space.origin)).length;
  // Once there is a site, Sites' header adds another, for whoever may (an
  // empty tab has its own button).
  const [addingSite, setAddingSite] = useState(false);
  useEffect(() => { setAddingSite(false); }, [view, space]);
  const addSiteButton = sitesTabs && view === 'sites' && scopeSites.length && canAddSite(team) ? (
    <AppButton variant="quiet" className="sites-add" onClick={() => setAddingSite(true)}>Add a site</AppButton>
  ) : null;
  const inActiveWorkspace = (doc) => (team ? doc.workspace_id === team.id : !doc.workspace_id);
  const scopedRecent = hub.recent.filter(inActiveWorkspace);
  const scopedStarred = hub.starred.filter(inActiveWorkspace);
  const teamNeedle = hub.query.trim().toLowerCase();
  const teamSearching = Boolean(teamNeedle);
  const teamPathForDoc = (doc) => folderPathLabel(doc.folder, teamFolderById);
  const shownTeamDocs = sortCatalogDocs(allTeamDocs
    .filter((doc) => teamSearching || (doc.folder || '') === teamFolder)
    .filter((doc) => matchesCatalogQuery(doc, teamPathForDoc(doc), hub.query)), hub.sort);
  const shownTeamFolders = spaceFolders
    .filter(() => !teamSearching)
    .filter((item) => (item.parent || '') === teamFolder)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const teamFolderCounts = folderContents(spaceFolders, allTeamDocs);
  const pickSpace = (id) => { setTeamFolder(''); setSpace(id); };

  // Words inside documents and comments, from the server, for the space on
  // screen. The title filter above stays instant; these follow it.
  // Behind the fullTextSearch flag (dev mode only until approved): off, the
  // hook never asks and the section never shows.
  const [fullTextSearch] = useState(() => isFeatureOn('fullTextSearch'));
  // Sheets (flagged): a spreadsheet chosen from New › Sheet, or dropped on
  // My docs, imports as a sheet doc in the workspace being looked at.
  const [sheetsOn] = useState(() => isFeatureOn('sheets'));
  const sheetPicker = useRef(null);
  // New sheet: like Start from scratch, the browser leaves for the doc on
  // success; a quota hit opens the bump dialog, anything else a toast.
  const newSheet = useCallback(async (teamId) => {
    try {
      const made = await createBlankSheet(teamId);
      location.href = made.url;
      return true;
    } catch (error) {
      if (error.body?.error === 'quota_docs') return { quota: error.body };
      hub.notify(sheetErrorText(error), true);
      return false;
    }
  }, [hub.notify]);
  // Blank deck: the same leave-on-success, quota-bump contract as New sheet.
  const newDeck = useCallback(async (teamId) => {
    try {
      const made = await createBlankDeck(teamId);
      location.href = made.url;
      return true;
    } catch (error) {
      if (error.body?.error === 'quota_docs') return { quota: error.body };
      hub.notify(error.message || 'Could not create the deck', true);
      return false;
    }
  }, [hub.notify]);
  // PDF import (flagged): New › Doc › Import a PDF, or a .pdf dropped on My
  // docs, becomes a doc of page images with their words (pdf-import.jsx).
  const [pdfOn] = useState(() => isFeatureOn('pdfImport'));
  const pdfPicker = useRef(null);
  // One drop for both imports: a PDF to the PDF dialog, a spreadsheet to the
  // sheet one, anything else a notice naming what a drop takes.
  const dropFile = useCallback((file) => {
    if (pdfOn && isPdfFile(file)) {
      setModal({ type: 'import-pdf', file, start: false });
      return;
    }
    if (sheetsOn && isSheetFileName(file.name)) {
      setModal({ type: 'import-sheet', file, start: false });
      return;
    }
    hub.notify(pdfOn
      ? (sheetsOn ? 'Drop a PDF to import it as a doc, or a .csv, .tsv or .xlsx file to import it as a sheet' : 'Drop a PDF to import it as a doc')
      : 'Drop a .csv, .tsv or .xlsx file to import it as a sheet', true);
  }, [hub.notify, pdfOn, sheetsOn]);
  const draggingSheet = useSheetFileDrop({ enabled: (sheetsOn || pdfOn) && capabilities.create && view === 'docs' && !modal, onFile: dropFile });
  const textSearch = useTextSearch(fullTextSearch && view === 'docs' ? hub.query : '', team ? team.id : '');
  // With no title match, the empty notice waits for the text results and
  // only shows when they found nothing either.
  const titleEmpty = (searching) => {
    if (!searching) return null;
    if (textSearch.status === 'loading') return null;
    if (textSearch.status === 'done' && textSearch.results.length) return null;
    return 'No matches.';
  };
  const textResultPath = (item) => {
    if (item.workspace_id) {
      const folderPath = team && item.workspace_id === team.id ? teamPathForDoc(item) : '';
      return [team && item.workspace_id === team.id ? team.name : '', folderPath].filter(Boolean).join(' › ');
    }
    if (item.mine) return ['My docs', hub.pathForDoc(item)].filter(Boolean).join(' › ');
    return item.owner ? `by ${item.owner}` : 'Shared with you';
  };

  useEffect(() => {
    // The wide layout filters every list by folder and type, so they stay in
    // the address on any list view; the one-column layout only on Docs.
    const listView = layoutA ? ['docs', 'recent', 'starred', 'needs'].includes(view) : view === 'docs';
    const typePart = layoutA && listView && docType ? `type=${docType}` : '';
    if (space) {
      const folderPart = listView && teamFolder ? `&folder=${encodeURIComponent(teamFolder)}` : '';
      const viewPart = view === 'docs' ? '' : `&view=${encodeURIComponent(view)}`;
      history.replaceState(null, '', `?team=${encodeURIComponent(space)}${folderPart}${viewPart}${typePart ? `&${typePart}` : ''}${view === 'settings' ? location.hash : ''}`);
    } else {
      const parts = [
        view === 'docs' ? '' : `view=${encodeURIComponent(view)}`,
        listView && hub.folder ? `folder=${encodeURIComponent(hub.folder)}` : '',
        typePart,
      ].filter(Boolean);
      history.replaceState(null, '', `${location.pathname}${parts.length ? `?${parts.join('&')}` : ''}${view === 'settings' ? location.hash : ''}`);
    }
  }, [space, teamFolder, view, hub.folder, docType, layoutA]);

  const setSpaceFolders = (update) => setTeamFolders((all) => ({ ...all, [team.id]: update(all[team.id] || []) }));
  const teamRun = (operation, success) => operation
    .then((result) => { if (success) hub.notify(success); return result || true; })
    .catch((error) => { teamFailed(error); return false; });
  const saveTeamFolder = ({ id, name, parent }) => {
    const trimmed = String(name || '').trim();
    if (!trimmed || !team) return Promise.resolve(false);
    if (id) {
      return teamRun(renameFolder(id, trimmed, team.id).then(({ folder }) => {
        setSpaceFolders((list) => list.map((item) => (item.id === folder.id ? { ...item, ...folder } : item)));
      }).catch((error) => {
        if (isFolderNameClash(error)) return { error: error.message };
        throw error;
      }));
    }
    return teamRun(createFolder(trimmed, parent ?? teamFolder, team.id).then(({ folder, existed }) => {
      setSpaceFolders((list) => addFolderOnce(list, folder));
      if (existed) hub.notify(`"${folder.name}" is already here`);
    }));
  };
  // A team folder goes to the team's Trash with its subfolders and the docs
  // this person could delete; the rest move up a level. Undo puts it back.
  const deleteTeamFolder = (item) => teamRun(deleteFolderRequest(item.id, team.id).then((result) => {
    const up = item.parent || '';
    const owner = team;
    rememberTrashed({ folder: item.id });
    const before = { folders: spaceFolders, docs: teamDocs };
    const tree = new Set([item.id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const candidate of spaceFolders) if (tree.has(candidate.parent) && !tree.has(candidate.id)) { tree.add(candidate.id); grew = true; }
    }
    const trashed = new Set((result && result.docs) || []);
    setSpaceFolders((list) => list.filter((candidate) => !tree.has(candidate.id)));
    setTeamDocs((list) => list
      .filter((doc) => !trashed.has(doc.slug))
      .map((doc) => (doc.team === owner.id && tree.has(doc.folder) ? { ...doc, folder: up } : doc)));
    if (tree.has(teamFolder)) setTeamFolder(up);
    hub.notify(`Moved “${item.name}”${trashed.size ? ` and ${trashed.size === 1 ? '1 doc' : `${trashed.size} docs`}` : ''} to Trash`, false, {
      label: 'Undo',
      run: () => restoreFromTrash({ folder: item.id, team: owner.id }).then(() => {
        setTeamFolders((all) => ({ ...all, [owner.id]: before.folders }));
        setTeamDocs(before.docs);
        hub.notify(`Restored “${item.name}”`);
      }).catch(teamFailed),
    });
  }));
  // Delete a team doc: to the team's Trash, with Undo on the toast.
  const deleteTeamDoc = (doc) => deleteDocument(doc.slug).then(() => {
    rememberTrashed({ slug: doc.slug });
    setTeamDocs((list) => list.filter((row) => row.slug !== doc.slug));
    closeModal();
    hub.notify('Moved to Trash', false, {
      label: 'Undo',
      run: () => restoreFromTrash({ slug: doc.slug }).then(() => {
        setTeamDocs((list) => [doc, ...list.filter((row) => row.slug !== doc.slug)]);
        hub.notify(`Restored “${doc.title}”`);
      }).catch(teamFailed),
    });
  }).catch(teamFailed);
  const moveTeamDocs = async (slugs, destination) => {
    const moving = new Set(slugs);
    const previous = new Map(teamDocs.filter((doc) => moving.has(doc.slug)).map((doc) => [doc.slug, doc]));
    setTeamDocs((list) => list.map((doc) => (moving.has(doc.slug) ? { ...doc, folder: destination } : doc)));
    const ok = await teamRun(moveDocsToFolder(slugs, destination, team.id), `Moved ${slugs.length === 1 ? '1 doc' : `${slugs.length} docs`}`);
    if (!ok) setTeamDocs((list) => list.map((doc) => previous.get(doc.slug) || doc));
    return ok;
  };

  // Deleted from the doc page, which lands here with ?trashed=<slug>: say
  // where it went and offer the way back to the doc.
  const [trashedFromDoc] = useState(() => {
    const slug = new URLSearchParams(location.search).get('trashed') || '';
    return /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug) ? slug : '';
  });
  useEffect(() => {
    if (!trashedFromDoc) return;
    hub.notify('Moved to Trash', false, {
      label: 'Undo',
      run: () => restoreFromTrash({ slug: trashedFromDoc })
        .then(() => { location.href = `/d/${encodeURIComponent(trashedFromDoc)}`; })
        .catch((error) => hub.notify(error.message || 'Could not restore', true)),
    });
  }, [trashedFromDoc]);

  const closeModal = () => setModal(null);
  // `{ error }` (a name clash) keeps the dialog open to show it.
  const closeIf = (promise) => promise.then((ok) => { if (ok && !ok.error) closeModal(); return ok; });
  const openAgentRecipe = (kind = 'doc') => setModal({ type: 'create-agent', kind });
  // Write with tdoc AI (flag writeWithTdocAi; the server holds the same line).
  const writeAiOn = isFeatureOn('writeWithTdocAi');
  const openWriteWithAi = writeAiOn ? () => setModal({ type: 'write-ai' }) : null;

  const toggleProfilePin = async (doc, { confirmed = false } = {}) => {
    if (!doc || !doc.slug || !boot.profile || !doc.mine) return;
    const next = !pins.has(doc.slug);
    if (next && !confirmed && pinNeedsPublicConfirm(doc.visibility)) {
      setModal({ type: 'curate-warn', doc });
      return;
    }
    const previous = new Set(pins);
    setPins((cur) => {
      const copy = new Set(cur);
      if (next) copy.add(doc.slug);
      else copy.delete(doc.slug);
      return copy;
    });
    try {
      const r = await fetch('/api/me/profile/pin', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: doc.slug, pinned: next }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        setPins(previous);
        hub.notify(next
          ? `Could not show on profile${body.error ? ` (${body.error})` : ''}`
          : `Could not remove from profile${body.error ? ` (${body.error})` : ''}`, true);
        return;
      }
      if (Array.isArray(body.pins)) setPins(new Set(body.pins));
      hub.notify(next ? 'Shown on your profile' : 'Removed from your profile');
    } catch {
      setPins(previous);
      hub.notify(next ? 'Could not show on profile' : 'Could not remove from profile', true);
    }
  };

  const docMenu = (slugs, doc) => [
    doc ? shareMenuItem(doc) : null,
    doc && (doc.mine || !doc.owner || doc.owner === viewer) ? {
      label: 'Rename',
      className: 'row-rename',
      onSelect: () => setModal({ type: 'rename-doc', doc }),
    } : null,
    // Author only — curate is a doc permission flag, not a collaborator action.
    boot.profile && doc && doc.mine ? {
      label: pins.has(doc.slug) ? 'Remove from profile' : 'Show on profile',
      className: 'row-profile-pin',
      onSelect: () => toggleProfilePin(doc),
    } : null,
    teams.length && doc && doc.mine ? {
      label: 'Move to team',
      className: 'row-move-team',
      onSelect: () => setModal({ type: 'move-team', slugs }),
    } : null,
    capabilities.folders ? {
      label: 'Move to folder',
      className: 'row-move',
      onSelect: () => setModal({ type: 'move', slugs }),
    } : null,
    capabilities.delete ? {
      label: 'Delete',
      tone: 'danger',
      className: 'row-delete',
      onSelect: () => setModal({ type: 'delete-docs', slugs }),
    } : null,
  ].filter(Boolean);

  const folderMenu = (item) => [
    { label: 'Share', onSelect: () => setModal({ type: 'share-folder', folder: item }) },
    { label: 'Rename', onSelect: () => setModal({ type: 'rename-folder', folder: item }) },
    teams.length ? { label: 'Move to team…', className: 'folder-move-team', onSelect: () => setModal({ type: 'move-folder-team', folder: item }) } : null,
    {
      label: 'Delete folder',
      tone: 'danger',
      className: 'folder-delete',
      onSelect: () => setModal({ type: 'delete-folder', folder: item }),
    },
  ].filter(Boolean);

  const teamFolderMenu = (item) => (item.can_manage ? [
    { label: 'Share', onSelect: () => setModal({ type: 'share-team-folder', folder: item }) },
    { label: 'Rename', onSelect: () => setModal({ type: 'rename-team-folder', folder: item }) },
    {
      label: 'Delete folder',
      tone: 'danger',
      className: 'folder-delete',
      onSelect: () => setModal({ type: 'delete-team-folder', folder: item }),
    },
  ] : []);

  const teamFailed = (error) => {
    if (error.status === 401) location.href = '/?notice=signin';
    else hub.notify(error.message || 'Request failed', true);
  };

  const movingSlugs = useRef(new Set());
  const folderMoveBefore = useRef(null);
  const startFolderMove = (folder) => {
    folderMoveBefore.current = { docs: hub.docs, folders: hub.folders };
    const tree = new Set([folder.id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const item of hub.folders) if (tree.has(item.parent) && !tree.has(item.id)) { tree.add(item.id); grew = true; }
    }
    hub.setDocs((items) => items.filter((doc) => !(doc.mine && tree.has(doc.folder))));
    hub.setFolders((items) => items.filter((item) => !tree.has(item.id)));
  };
  // The catalog as the server has it now: after a folder move, or after
  // something came back out of Trash.
  const refreshCatalog = async () => {
    const response = await fetch('/api/me', { credentials: 'same-origin' });
    if (!response.ok) throw new Error('Could not refresh the document list');
    const current = await response.json();
    hub.setDocs(current.docs || []);
    hub.setFolders(current.folders || []);
    hub.setRecent(current.recent || []);
    hub.setStarred(current.starred || []);
    setTeamDocs(current.team_docs || []);
    setTeamFolders(current.team_folders || {});
  };
  const settleFolderMove = async () => {
    try {
      await refreshCatalog();
      folderMoveBefore.current = null;
    } catch (error) {
      if (folderMoveBefore.current) {
        hub.setDocs(folderMoveBefore.current.docs);
        hub.setFolders(folderMoveBefore.current.folders);
        folderMoveBefore.current = null;
      }
      hub.notify(error.message || 'Could not refresh the document list', true);
    }
  };
  const moveBetweenWorkspaces = async (slugs, targetId) => {
    if (slugs.some((slug) => movingSlugs.current.has(slug))) return false;
    slugs.forEach((slug) => movingSlugs.current.add(slug));
    const moving = new Set(slugs);
    const personalRows = hub.docs.filter((doc) => moving.has(doc.slug));
    const teamRows = teamDocs.filter((doc) => moving.has(doc.slug));
    const sourceRows = targetId ? personalRows : teamRows;
    const targetTeam = teams.find((item) => item.id === targetId);
    const movedRows = sourceRows.map((doc) => ({
      ...doc,
      folder: '',
      workspace_id: targetId || null,
      ...(targetId ? {
        team: targetId,
        author: doc.mine ? 'me' : doc.owner,
        can_manage: true,
        can_file: true,
      } : {}),
    }));
    const updateSaved = (items, workspaceId) => items.map((doc) => (
      moving.has(doc.slug) ? { ...doc, workspace_id: workspaceId, folder: '' } : doc
    ));
    hub.setDocs((items) => targetId
      ? items.filter((doc) => !moving.has(doc.slug))
      : [...items, ...movedRows.filter((doc) => doc.mine)]);
    setTeamDocs((items) => targetId
      ? [...items, ...movedRows]
      : items.filter((doc) => !moving.has(doc.slug)));
    hub.setRecent((items) => updateSaved(items, targetId));
    hub.setStarred((items) => updateSaved(items, targetId));
    try {
      await moveDocsToTeam(slugs, targetId);
      hub.setSelected(new Set());
      hub.notify(`Moved ${slugs.length === 1 ? '1 doc' : `${slugs.length} docs`}${targetTeam ? ` to ${targetTeam.name}` : ' to My docs'}`);
      return true;
    } catch (error) {
      hub.setDocs((items) => targetId
        ? [...items, ...personalRows]
        : items.filter((doc) => !moving.has(doc.slug)));
      setTeamDocs((items) => targetId
        ? items.filter((doc) => !moving.has(doc.slug))
        : [...items, ...teamRows]);
      const restoreSaved = (items) => items.map((doc) => {
        const original = [...hub.recent, ...hub.starred].find((row) => row.slug === doc.slug);
        return original && moving.has(doc.slug) ? original : doc;
      });
      hub.setRecent(restoreSaved);
      hub.setStarred(restoreSaved);
      teamFailed(error);
      return false;
    } finally {
      slugs.forEach((slug) => movingSlugs.current.delete(slug));
    }
  };

  const teamDocMenu = (doc) => [
    { label: 'Open', onSelect: () => { location.href = `/d/${encodeURIComponent(doc.slug)}`; } },
    shareMenuItem(doc),
    doc.can_file ? {
      label: 'Move to folder',
      className: 'row-move',
      onSelect: () => setModal({ type: 'team-move', slugs: [doc.slug] }),
    } : null,
    doc.can_manage ? {
      label: doc.mine ? 'Move to My docs' : "Move to author's My docs",
      className: 'row-move-personal',
      onSelect: () => moveBetweenWorkspaces([doc.slug], null),
    } : null,
    doc.can_manage ? {
      label: 'Delete',
      tone: 'danger',
      className: 'row-delete',
      onSelect: () => setModal({ type: 'delete-team-doc', doc }),
    } : null,
  ].filter(Boolean);

  const allSelected = hub.shownDocs.length > 0 && hub.shownDocs.every((doc) => hub.selected.has(doc.slug));
  const batchActions = capabilities.folders || capabilities.delete || teams.length > 0;
  // Only the author moves a personal doc into a team, so a mixed selection
  // moves the author's own and says how many it left behind.
  const selectedDocs = hub.docs.filter((doc) => hub.selected.has(doc.slug));
  const movableToTeam = selectedDocs.filter((doc) => doc.mine).map((doc) => doc.slug);

  // "Finish setting up": one card, in either layout, on personal Docs only.
  const checklist = onboardingChecklistShown({ view, docCount: hub.docs.length }) ? <OnboardingChecklist record={boot.onboarding} docs={hub.docs} /> : null;

  // ---- Layout A (wide screens): sidebar, Needs you, grid / list ----
  // Every list view (Needs you, Recent, Starred, All docs) is filtered by the
  // sidebar's folder and type; Comments, Trash and Settings are their own.
  const spaceDocs = team ? allTeamDocs : hub.docs;
  const spaceFolderList = team ? spaceFolders : hub.folders;
  const spaceFolderById = team ? teamFolderById : hub.folderById;
  const activeFolder = team ? teamFolder : hub.folder;
  const spaceFolderCounts = team ? teamFolderCounts : hub.folderCounts;
  const listViewA = ['docs', 'recent', 'starred', 'needs'].includes(view);
  const searchingA = Boolean(hub.query.trim());
  const folderScope = activeFolder && !searchingA ? folderSubtree(activeFolder, spaceFolderList) : null;
  const pathForA = (doc) => folderPathLabel(doc.folder, spaceFolderById);
  const catalogSlugs = new Set(spaceDocs.map((doc) => doc.slug));
  const allTeamSlugs = new Set(teamDocs.map((doc) => doc.slug));
  const inSpaceA = (slug) => (team ? catalogSlugs.has(slug) || teamFeedback.some((doc) => doc.slug === slug) : !allTeamSlugs.has(slug));
  const needCardsAll = layoutA ? needsCards({ inbox: needsInbox.items, docs: [...spaceDocs, ...scopedRecent, ...scopedStarred], inSpace: inSpaceA }) : [];
  const inFolderA = (doc) => !folderScope || folderScope.has(doc.folder || '');
  const needCardsShown = needCardsAll.filter((card) => inFolderA(card.doc) && (!docType || docTypeOf(card.doc) === docType));
  const scopeItems = view === 'recent' ? scopedRecent : view === 'starred' ? scopedStarred : view === 'needs' ? [] : spaceDocs;
  const baseItemsA = scopeItems
    .filter(inFolderA)
    .filter((doc) => matchesCatalogQuery(doc, pathForA(doc), hub.query));
  const typeCountsA = { doc: 0, sheet: 0, slides: 0 };
  for (const doc of view === 'needs' ? needCardsAll.filter((card) => inFolderA(card.doc)).map((card) => card.doc) : baseItemsA) typeCountsA[docTypeOf(doc)] += 1;
  const itemsA = baseItemsA.filter((doc) => !docType || docTypeOf(doc) === docType);
  const shownItemsA = view === 'docs' ? sortCatalogDocs(itemsA, hub.sort) : itemsA;
  const scopeCount = { needs: needCardsAll.length, recent: scopedRecent.length, starred: scopedStarred.length, docs: spaceDocs.length };
  const selectableA = !team && view === 'docs' && (phoneA ? phoneSelecting : cardLayout === 'list');
  const allSelectedA = selectableA && shownItemsA.length > 0 && shownItemsA.every((doc) => hub.selected.has(doc.slug));
  const canFileA = (doc) => (team ? Boolean(allTeamDocs.find((row) => row.slug === doc.slug)?.can_file) : capabilities.folders && catalogSlugs.has(doc.slug));
  const dragSlugsA = (doc) => (hub.selected.has(doc.slug) ? [...hub.selected] : [doc.slug]);
  const moveDroppedA = (slugs, destination) => {
    const movable = slugs.filter((slug) => canFileA({ slug }));
    if (!movable.length) { hub.notify('Only docs in this space can move to its folders', true); return; }
    if (team) moveTeamDocs(movable, destination);
    else hub.moveDocs(movable, destination);
  };
  const pickFolderA = (id) => {
    if (team) setTeamFolder(id);
    else hub.setFolder(id);
    if (!listViewA) setView('docs');
  };
  const doneNeed = (card) => {
    // What made the item is cleared (bell rows, agent threads); the row's
    // badge counts go down with it.
    needsInbox.markDone(card).catch(() => hub.notify('Could not mark it done', true));
    const cleared = new Set(card.threads);
    const lessActivity = (activity) => {
      const threads = (activity.agent_threads || []).filter((row) => !cleared.has(row.thread));
      const comments = card.allOfDoc ? 0 : Math.max(0, (Number(activity.comments) || 0) - (card.ids.length ? card.count : 0));
      const agent = card.kind === 'agent' && !activity.agent_threads ? 0
        : Math.max(0, (Number(activity.agent) || 0) - ((activity.agent_threads || []).length - threads.length));
      return { ...activity, comments, agent, agent_threads: threads, ...(card.kind === 'edits' ? { suggestions: 0 } : {}) };
    };
    const clear = (list) => list.map((doc) => (doc.slug === card.slug && doc.activity ? { ...doc, activity: lessActivity(doc.activity) } : doc));
    hub.setDocs(clear);
    setTeamDocs(clear);
  };
  const rowPropsA = (doc) => {
    const own = ownerLabel(doc, viewer);
    const inCatalog = catalogSlugs.has(doc.slug);
    const meta = view === 'recent' ? [own, { label: 'visited', at: doc.at }]
      : view === 'starred' ? [own, { label: 'starred', at: doc.at }]
        : team ? [`by ${doc.mine ? 'me' : doc.author || 'unknown'}${doc.former_member ? ' (former member)' : ''}`, { label: 'updated', at: doc.updated }]
          : [own === 'me' ? null : own, doc.updated && doc.updated !== doc.created ? { label: 'updated', at: doc.updated } : { label: 'published', at: doc.created }];
    const menuItems = team
      ? (inCatalog ? teamDocMenu(allTeamDocs.find((row) => row.slug === doc.slug) || doc) : [shareMenuItem(doc)])
      : (inCatalog ? docMenu([doc.slug], hub.docs.find((row) => row.slug === doc.slug) || doc) : [shareMenuItem(doc)]);
    return {
      meta,
      path: searchingA ? pathForA(doc) : '',
      folderName: doc.folder ? spaceFolderById.get(doc.folder)?.name || '' : '',
      selection: selectableA ? { checked: hub.selected.has(doc.slug), onChange: () => hub.toggleSelected(doc.slug) } : undefined,
      starrable: team ? false : capabilities.star,
      onToggleStar: hub.toggleStar,
      menuItems,
      dragSlugs: canFileA(doc) ? dragSlugsA : undefined,
      data: { created: doc.created, updated: doc.updated, folder: doc.folder },
    };
  };
  const emptyA = () => {
    if (searchingA) return titleEmpty(true);
    const kind = DOC_TYPES.find((type) => type.id === docType);
    const what = kind ? kind.label.toLowerCase() : 'docs';
    const where = activeFolder ? ` in ${spaceFolderById.get(activeFolder)?.name || 'this folder'}` : '';
    if (view === 'recent') return `No ${what}${where} opened lately. Docs you open in ${team ? team.name : 'My docs'} show up here.`;
    if (view === 'starred') return `No starred ${what}${where}. Star docs in ${team ? team.name : 'My docs'} to find them here.`;
    if (activeFolder && !kind) return `${spaceFolderById.get(activeFolder)?.name || 'This folder'} is empty. Drag a doc onto the folder to move it here.`;
    if (team && !kind) return phone ? `No docs in ${team.name} yet. Move one here from My docs.` : `No docs in ${team.name} yet. Create one, or move one here from My docs.`;
    return `No ${what}${where} yet.`;
  };
  const newMenuA = phone ? null : (
    <CreateMenu
      create={hub.createDoc}
      team={team ? team.id : ''}
      canCreate={capabilities.create}
      onAgent={openAgentRecipe}
      onWriteWithAi={openWriteWithAi}
      onQuota={(quota) => setModal({ type: 'quota-bump', quota })}
      onImport={sheetsOn ? () => sheetPicker.current?.click() : null}
      onImportPdf={pdfOn ? () => pdfPicker.current?.click() : null}
      onNewSheet={sheetsOn ? newSheet : null}
      onNewDeck={newDeck}
      onNewFolder={team
        ? () => setModal({ type: 'new-team-folder' })
        : capabilities.folders ? () => setModal({ type: 'new-folder' }) : null}
      trigger={<AppButton variant="primary" size={phoneA ? 'l' : 'm'} className="mda-new"><Plus size={phoneA ? 20 : 17} aria-hidden="true" />New</AppButton>}
    />
  );
  // The parts both widths share: the list (cards, table or phone rows), the
  // Needs you view, and the views of their own (Comments, Trash, team
  // settings). Only the frame around them differs.
  const batchBarA = selectableA && hub.selected.size ? (
    <div className="batch-bar">
      <label className="select-all">
        <input type="checkbox" checked={allSelectedA} onChange={(event) => hub.setSelected(event.target.checked ? new Set(shownItemsA.map((doc) => doc.slug)) : new Set())} />
        {' '}
        <span>{`${hub.selected.size} selected`}</span>
      </label>
      <span className="batch-actions">
        {teams.length && movableToTeam.length ? (
          <button type="button" className="batch-move batch-move-team is-visible" onClick={() => setModal({ type: 'move-team', slugs: movableToTeam, skipped: hub.selected.size - movableToTeam.length })}>Move to team</button>
        ) : null}
        {capabilities.folders ? <button type="button" className="batch-move is-visible" onClick={() => setModal({ type: 'move', slugs: [...hub.selected] })}>Move to folder</button> : null}
        {capabilities.delete ? <button type="button" className="batch-delete is-visible" onClick={() => setModal({ type: 'delete-docs', slugs: [...hub.selected] })}>Delete selected</button> : null}
      </span>
    </div>
  ) : null;
  const listPaneA = (
    <section className="pane mda-pane" id={team ? 'pane-team' : view === 'docs' ? 'pane-mine' : `pane-${view}`}>
      {batchBarA}
      <DocCollection
        docs={shownItemsA}
        layout={phoneA ? 'phone' : cardLayout}
        selecting={hub.selected.size > 0}
        rowProps={rowPropsA}
        empty={emptyA()}
      />
      {view === 'docs' ? (
        <TextSearchResults
          search={textSearch}
          exclude={new Set(shownItemsA.map((doc) => doc.slug))}
          pathFor={textResultPath}
        />
      ) : null}
    </section>
  );
  const needsViewA = (
    <NeedsYou
      cards={needCardsShown}
      onDone={doneNeed}
      empty={<p className="empty mda-empty">You’re all caught up. New comments, @mentions and agent replies show up here.</p>}
    />
  );
  const sitesTabsView = !sitesTabs ? null : view === 'comments' ? (
    team ? (
      <TeamCommentsPane key={`${team.id}:${commentsSite}`} team={team} sources initialDoc={commentsSite} />
    ) : (
      <CommentsPane key={`me:${commentsSite}`} scopeKey="me" scopeName="My docs" load={listMyComments} sources initialDoc={commentsSite} id="pane-my-comments" />
    )
  ) : view === 'sites' ? (
    <SitesPane
      key={team ? team.id : 'me'}
      spaces={team ? teamFeedback : mySites}
      team={team}
      teams={teams}
      inScope={team ? undefined : inMySites}
      onOpenComments={openSiteComments}
      adding={addingSite}
      onAddingChange={setAddingSite}
    />
  ) : null;
  const ownViewA = sitesTabsView || (view === 'comments' ? (
    team ? (
      <>
        {teamFeedback.length ? (
          <section className="pane tm-feedback-pane" id="pane-team-feedback" aria-label="Feedback spaces">
            <FeedbackList key={team.id} team={team} spaces={teamFeedback} teams={teams} />
          </section>
        ) : null}
        <TeamCommentsPane team={team} />
      </>
    ) : (
      <section className="pane" id="pane-feedback">
        <FeedbackList spaces={Array.isArray(boot.feedback) ? boot.feedback : []} teams={teams} />
      </section>
    )
  ) : view === 'trash' ? (
    <TrashPane
      team={team}
      notify={hub.notify}
      onChanged={() => refreshCatalog().catch(teamFailed)}
      onFailed={teamFailed}
    />
  ) : view === 'settings' && team ? (
    <TeamSettingsPane
      team={team}
      onChanged={(next) => setTeams((list) => list.map((item) => (
        item.id === next.id ? { ...item, name: next.name, role: next.role, member_count: next.member_count } : item
      )))}
      onLeave={(current, me) => setModal({ type: 'leave-team', team: current, me })}
    />
  ) : null);
  const searchA = (className, autoFocus = false) => (
    <label className={`search-field mda-search${className ? ` ${className}` : ''}`}>
      <Search size={phoneA ? 18 : 15} />
      <input
        type="search"
        autoFocus={autoFocus}
        value={hub.query}
        onChange={(event) => hub.setQuery(event.target.value)}
        placeholder={phoneA ? 'Search docs, sheets, slides' : 'Search all docs · try title:roadmap'}
        aria-label="Search docs"
        aria-description="Searches every folder. Narrow a term with title, slug, preview, or path followed by a colon."
      />
    </label>
  );
  const sortA = view === 'docs' ? (
    <AppSelect
      plain
      className="toolbar-select mda-sort"
      ariaLabel="Sort docs"
      value={hub.sort}
      onChange={hub.setSort}
      options={[
        { value: 'updated', label: 'Last updated' },
        { value: 'created', label: 'Created' },
        { value: 'title', label: 'Title' },
      ]}
    />
  ) : null;
  const crumbsA = (menu) => (activeFolder && !searchingA ? (
    <nav className="crumbs mda-crumbs" aria-label="Folder path">
      <button className="crumb-root" type="button" onClick={() => pickFolderA('')}>{team ? team.name : 'My docs'}</button>
      {(team ? teamPath : hub.path).map((item) => (
        <React.Fragment key={item.id}>
          <ChevronRight className="sep" size={14} />
          <button className="crumb-root cur" type="button" onClick={() => pickFolderA(item.id)}>{item.name}</button>
        </React.Fragment>
      ))}
      {menu}
    </nav>
  ) : null);
  const headerA = (actions) => (
    <div className="page-hd mda-hd">
      {/* A team's mark is its initial; My docs is yours, so your avatar. */}
      {team ? (
        <span className="mda-space-mark is-team" aria-hidden="true">{String(team.name).slice(0, 1).toUpperCase()}</span>
      ) : identity?.avatar_url ? (
        <img className="mda-space-mark is-avatar" src={identity.avatar_url} alt="" />
      ) : (
        <span className="mda-space-mark is-avatar" aria-hidden="true">{String(identity?.name || identity?.login || 'M').slice(0, 1).toUpperCase()}</span>
      )}
      <h1>{team ? team.name : 'My docs'}</h1>
      <div className="page-hd-actions">{actions}</div>
    </div>
  );
  // A phone leads with All docs, the view it opens on, so the chip that is
  // on is never scrolled out of sight; Needs you has its strip above.
  const scopeChips = (phoneA ? PHONE_SCOPES : SCOPES).map(([id, label]) => (
    <button key={id} type="button" role="tab" aria-selected={view === id} className={`mda-chip${view === id ? ' is-on' : ''}${id === 'needs' ? ' is-needs' : ''}`} onClick={() => setView(id)}>
      {label}
      {id === 'needs' ? (scopeCount.needs ? <span className="mda-chip-n">{scopeCount.needs}</span> : null) : <span className="mda-chip-n">{scopeCount[id]}</span>}
    </button>
  ));
  const settingsPageA = (
    <main className="mda-settings-wrap">
      <SettingsPage
        compact={phoneA}
        identity={identity}
        profile={boot.profile}
        teams={teams}
        invites={(boot.team_invites || []).length ? <TeamInviteBanner invites={boot.team_invites} /> : null}
        onNameSaved={(saved) => setIdentity((prev) => (prev ? { ...prev, name: saved.name } : prev))}
        onBack={() => setView('docs')}
        onNewTeam={() => setModal({ type: 'new-team' })}
      />
    </main>
  );

  // ---- Layout A on a phone: one column. Title and New; search; Needs you
  // as the same to-do list as on desktop (the newest three); the views (with Comments, Trash, Settings)
  // and the type and folder filters as two chip rows that scroll sideways;
  // then one row per doc: type, title, one meta line, unread, ⋯.
  const phoneFolders = folderTree(spaceFolderList);
  const phoneViewLabel = ({ docs: 'All docs', recent: 'Recent', starred: 'Starred', needs: 'Needs you', comments: 'Comments', sites: 'Sites', trash: 'Trash', settings: team ? 'Team settings' : 'Settings' })[view] || 'All docs';
  // Not on a phone either: it views and comments only (shell/src/phone.js).
  const newFolderA = !phone && (team || capabilities.folders) ? () => setModal({ type: team ? 'new-team-folder' : 'new-folder', top: true }) : null;
  const activeFolderItem = activeFolder ? spaceFolderById.get(activeFolder) : null;
  const activeFolderMenu = activeFolderItem ? (team ? teamFolderMenu : folderMenu)(activeFolderItem) : [];
  const phoneMainA = !phoneA ? null : !team && view === 'settings' ? settingsPageA : (
    <div className="mda mda-phone">
      <main className="mda-main">
        <div className="mda-main-in">
          {(boot.team_invites || []).length ? <TeamInviteBanner invites={boot.team_invites} /> : null}
          {phoneSearch || hub.query ? (
            <div className="mda-psearch-bar">
              {searchA('mda-psearch', true)}
              <AppButton variant="quiet" size="l" onClick={() => { hub.setQuery(''); setPhoneSearch(false); }}>Cancel</AppButton>
            </div>
          ) : headerA(
            <>
              <AppButton variant="icon" size="l" className="mda-psearch-btn" aria-label="Search docs" title="Search" onClick={() => setPhoneSearch(true)}>
                <Search size={20} />
              </AppButton>
              {newMenuA}
            </>,
          )}
          {listViewA ? (
            <>
              {team ? null : checklist}
              {view !== 'needs' && !searchingA ? (
                <NeedsYou cards={needCardsShown} limit={3} onSeeAll={() => setView('needs')} onDone={doneNeed} />
              ) : null}
            </>
          ) : null}
          {/* One row, as in the Google Docs app: the view as a menu on the
              left; filter (type, folder), sort and Select on the right. */}
          <div className="mda-pbar">
            <AppMenu
              align="start"
              trigger={(
                <AppButton variant="quiet" size="l" className="mda-pview-btn" aria-label={`View: ${phoneViewLabel}`}>
                  {phoneViewLabel}<ChevronDown size={16} aria-hidden="true" />
                </AppButton>
              )}
            >
              {PHONE_SCOPES.map(([id, label]) => (
                <AppMenuItem key={id} className={`mda-pmenu-item${view === id ? ' is-on' : ''}`} onClick={() => setView(id)}>
                  <span className="mda-pmenu-check">{view === id ? <Check size={15} /> : null}</span>
                  {label}<span className="mda-pmenu-n">{scopeCount[id] || ''}</span>
                </AppMenuItem>
              ))}
              <AppMenuSeparator />
              {[['comments', 'Comments', MessageSquareText], ...(sitesTabs ? [['sites', 'Sites', Globe]] : []), ['trash', 'Trash', Trash2], ['settings', team ? 'Team settings' : 'Settings', Settings]].map(([id, label, Icon]) => (
                <AppMenuItem key={id} className={`mda-pmenu-item mda-view-${id}${view === id ? ' is-on' : ''}`} onClick={() => setView(id)}>
                  <span className="mda-pmenu-check"><Icon size={15} aria-hidden="true" /></span>{label}
                </AppMenuItem>
              ))}
            </AppMenu>
            {listViewA ? (
              <span className="mda-pbar-tools">
                <AppMenu
                  trigger={(
                    <AppButton variant="icon" size="l" className={`mda-pfilter-btn${docType || activeFolder ? ' is-on' : ''}`} aria-label={docType || activeFolder ? 'Filter (on)' : 'Filter'} title="Filter by type and folder">
                      <ListFilter size={19} />
                    </AppButton>
                  )}
                >
                  {DOC_TYPES.map(({ id, label, icon: Icon }) => (
                    <AppMenuItem key={id} className={`mda-pmenu-item mda-type${docType === id ? ' is-on' : ''}`} data-type={id} onClick={() => setDocType(docType === id ? '' : id)}>
                      <span className="mda-pmenu-check">{docType === id ? <Check size={15} /> : <Icon size={15} aria-hidden="true" />}</span>
                      {label}<span className="mda-pmenu-n">{typeCountsA[id] || 0}</span>
                    </AppMenuItem>
                  ))}
                  <AppMenuSeparator />
                  <AppMenuItem className={`mda-pmenu-item mda-everything${!activeFolder ? ' is-on' : ''}`} onClick={() => pickFolderA('')}>
                    <span className="mda-pmenu-check">{!activeFolder ? <Check size={15} /> : <Inbox size={15} aria-hidden="true" />}</span>All folders
                  </AppMenuItem>
                  {phoneFolders.map(({ folder: item }) => (
                    <AppMenuItem key={item.id} className={`mda-pmenu-item mda-folder${activeFolder === item.id ? ' is-on' : ''}`} data-folder-id={item.id} onClick={() => pickFolderA(activeFolder === item.id ? '' : item.id)}>
                      <span className="mda-pmenu-check">{activeFolder === item.id ? <Check size={15} /> : <Folder size={15} aria-hidden="true" />}</span>
                      {item.name}<span className="mda-pmenu-n">{spaceFolderCounts[item.id]?.docs ?? 0}</span>
                    </AppMenuItem>
                  ))}
                  {newFolderA ? (
                    <AppMenuItem className="mda-pmenu-item mda-new-folder" onClick={newFolderA}>
                      <span className="mda-pmenu-check"><FolderPlus size={15} aria-hidden="true" /></span>New folder
                    </AppMenuItem>
                  ) : null}
                </AppMenu>
                {sortA}
                {view === 'docs' && !team && (capabilities.folders || capabilities.delete || teams.length) ? (
                  <AppButton variant="quiet" size="l" className="mda-select-toggle" aria-pressed={phoneSelecting} onClick={() => { if (phoneSelecting) hub.setSelected(new Set()); setPhoneSelecting(!phoneSelecting); }}>
                    {phoneSelecting ? 'Done' : 'Select'}
                  </AppButton>
                ) : null}
              </span>
            ) : addSiteButton ? <span className="mda-pbar-tools">{addSiteButton}</span> : null}
          </div>
          {listViewA ? (
            <>
              {team && view === 'docs' && !activeFolder ? <p className="loc-hint tm-loc muted">Docs here belong to the team. Every member can open and comment.</p> : null}
              {view === 'needs' ? needsViewA : (
                <>
                  {crumbsA(activeFolderMenu.length ? <span className="row-actions"><RowMenu label="Folder actions" items={activeFolderMenu} /></span> : null)}
                  {listPaneA}
                </>
              )}
            </>
          ) : ownViewA}
        </div>
      </main>
    </div>
  );

  const mainA = !layoutA || phoneA ? null : !team && view === 'settings' ? settingsPageA : (
    <div className="mda">
      <MyDocsSidebar
        allCount={spaceDocs.length}
        everythingActive={listViewA && !activeFolder}
        onEverything={() => pickFolderA('')}
        onDropTop={(slugs) => moveDroppedA(slugs, '')}
        types={DOC_TYPES}
        typeCounts={typeCountsA}
        type={docType}
        onType={(next) => { setDocType(next); if (!listViewA) setView('docs'); }}
        folders={spaceFolderList}
        folder={listViewA ? activeFolder : ''}
        folderCounts={spaceFolderCounts}
        onFolder={pickFolderA}
        onDropFolder={(slugs, item) => moveDroppedA(slugs, item.id)}
        folderMenu={team ? teamFolderMenu : folderMenu}
        onNewFolder={newFolderA}
        view={view}
        onView={(next) => { setView(next); }}
        settingsLabel={team ? 'Team settings' : 'Settings'}
        sitesCount={sitesTabs ? sitesCount : null}
      />
      <main className="mda-main">
        <div className="mda-main-in">
          {(boot.team_invites || []).length ? <TeamInviteBanner invites={boot.team_invites} /> : null}
          {headerA(
            <>
              {listViewA && view !== 'needs' ? <CatalogLayoutToggle layout={cardLayout} onLayout={setCardLayout} /> : null}
              {addSiteButton}
              {newMenuA}
            </>,
          )}
          {listViewA ? (
            <>
              {team ? null : checklist}
              {team && view === 'docs' && !activeFolder ? <p className="loc-hint tm-loc muted">Docs here belong to the team. Every member can open and comment.</p> : null}
              {view !== 'needs' && !searchingA ? (
                <NeedsYou cards={needCardsShown} limit={4} onSeeAll={() => setView('needs')} onDone={doneNeed} />
              ) : null}
              <div className="mda-filters">
                <div className="mda-chips" role="tablist" aria-label={`${team ? team.name : 'My docs'} views`}>
                  {scopeChips}
                </div>
                <div className="mda-tools">
                  {searchA('')}
                  {sortA}
                </div>
              </div>
              {crumbsA(null)}
              {view === 'needs' ? needsViewA : listPaneA}
            </>
          ) : ownViewA}
        </div>
      </main>
    </div>
  );

  return (
    <div className={`tdoc-app docs-hub${layoutA ? (phoneA ? ' is-phone-a' : ' is-wide-a') : ''}`}>
      <TopBar
        identity={identity}
        profile={boot.profile || null}
        onClaimProfile={boot.profile ? () => setModal({ type: 'claim-handle' }) : null}
        onboardingTest={boot.debug ? { record: boot.onboarding, surface: 'hub', onState: () => location.reload() } : null}
        space={space}
        teams={teams}
        onSpace={pickSpace}
        onNewTeam={() => setModal({ type: 'new-team' })}
      />
      {phoneA ? phoneMainA : layoutA ? mainA : (
      <main className="wrap">
        {(boot.team_invites || []).length ? (
          <TeamInviteBanner invites={boot.team_invites} />
        ) : null}
        <div className="page-hd">
          <h1>{team ? team.name : 'My docs'}</h1>
          {addSiteButton ? <div className="page-hd-actions">{addSiteButton}</div> : null}
          {['docs', 'recent', 'starred'].includes(view) ? (
            <div className="page-hd-actions">
              <CatalogLayoutToggle layout={layout} onLayout={setLayout} />
              {view === 'docs' && !phone ? (
                <CreateMenu
                  create={hub.createDoc}
                  team={team ? team.id : ''}
                  canCreate={capabilities.create}
                  onAgent={openAgentRecipe}
                  onWriteWithAi={openWriteWithAi}
                  onQuota={(quota) => setModal({ type: 'quota-bump', quota })}
                  onImport={sheetsOn ? () => sheetPicker.current?.click() : null}
                  onImportPdf={pdfOn ? () => pdfPicker.current?.click() : null}
                  onNewSheet={sheetsOn ? newSheet : null}
                  onNewDeck={newDeck}
                  onNewFolder={team
                    ? () => setModal({ type: 'new-team-folder' })
                    : capabilities.folders ? () => setModal({ type: 'new-folder' }) : null}
                  trigger={<button className="mk-btn" type="button">New</button>}
                />
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="tabs" ref={oldTabs} role="tablist" aria-label={`${team ? team.name : 'My docs'} views`}>
          {oldTabsFor(sitesTabs).map(([id, label]) => (
            <button key={id} type="button" className={`tab${view === id ? ' is-active' : ''}`} role="tab" aria-selected={view === id} onClick={() => { setTeamFolder(''); setView(id); }}>
              {label}
            </button>
          ))}
        </div>
        {view === 'recent' ? (
          <section className="pane" id="pane-recent">
            <FlatList docs={scopedRecent} label="visited" viewer={viewer} empty={`Docs you open in ${team ? team.name : 'My docs'} show up here.`} onToggleStar={hub.toggleStar} layout={layout} />
          </section>
        ) : view === 'starred' ? (
          <section className="pane" id="pane-starred">
            <FlatList docs={scopedStarred} label="starred" viewer={viewer} empty={`Star docs in ${team ? team.name : 'My docs'} to find them here.`} onToggleStar={hub.toggleStar} layout={layout} />
          </section>
        ) : sitesTabsView ? sitesTabsView : team ? (
          <>
            {view === 'comments' ? (
              <>
                {teamFeedback.length ? (
                  <section className="pane tm-feedback-pane" id="pane-team-feedback" aria-label="Feedback spaces">
                    <FeedbackList key={team.id} team={team} spaces={teamFeedback} teams={teams} />
                  </section>
                ) : null}
                <TeamCommentsPane team={team} />
              </>
            ) : view === 'trash' ? (
              <TrashPane
                team={team}
                notify={hub.notify}
                onChanged={() => refreshCatalog().catch(teamFailed)}
                onFailed={teamFailed}
              />
            ) : view === 'settings' ? (
              <TeamSettingsPane
                team={team}
                onChanged={(next) => setTeams((list) => list.map((item) => (
                  item.id === next.id ? { ...item, name: next.name, role: next.role, member_count: next.member_count } : item
                )))}
                onLeave={(current, me) => setModal({ type: 'leave-team', team: current, me })}
              />
            ) : (
              <>
                <p className="loc-hint tm-loc muted">Docs here belong to the team. Every member can open and comment.</p>
                <DocsToolbar query={hub.query} onQuery={hub.setQuery} sort={hub.sort} onSort={hub.setSort} />
                {!teamSearching && teamPath.length ? (
                  <nav className="crumbs" aria-label="Folder path">
                    <button className="crumb-root" type="button" onClick={() => setTeamFolder('')}>{team.name}</button>
                    {teamPath.map((item) => (
                      <React.Fragment key={item.id}>
                        <ChevronRight className="sep" size={14} />
                        <button className="crumb-root cur" type="button" onClick={() => setTeamFolder(item.id)}>{item.name}</button>
                      </React.Fragment>
                    ))}
                  </nav>
                ) : null}
                <div id="folder-rows">
                  {shownTeamFolders.map((item) => (
                    <FolderRow
                      key={item.id}
                      folder={item}
                      contents={teamFolderCounts[item.id]}
                      onOpen={() => setTeamFolder(item.id)}
                      menuItems={teamFolderMenu(item)}
                    />
                  ))}
                </div>
                <TeamPane
                  team={team}
                  docs={shownTeamDocs}
                  viewer={viewer}
                  menuFor={teamDocMenu}
                  inFolder={!!teamFolder || shownTeamFolders.length > 0}
                  layout={layout}
                  empty={teamSearching ? titleEmpty(true) : phone && !teamFolder && !shownTeamFolders.length ? `No docs in ${team.name} yet. Move one here from My docs.` : undefined}
                  pathForDoc={teamSearching ? teamPathForDoc : null}
                />
                <TextSearchResults
                  search={textSearch}
                  exclude={new Set(shownTeamDocs.map((doc) => doc.slug))}
                  pathFor={textResultPath}
                />
              </>
            )}
          </>
        ) : (
        <>

        {checklist}
        {view === 'docs' ? (
          <section className="pane" id="pane-mine">
            <DocsToolbar query={hub.query} onQuery={hub.setQuery} sort={hub.sort} onSort={hub.setSort} />

            {!hub.query.trim() && hub.path.length ? (
              <nav className="crumbs" aria-label="Folder path">
                <button className="crumb-root" type="button" onClick={() => hub.setFolder('')}>My docs</button>
                {hub.path.map((item) => (
                  <React.Fragment key={item.id}>
                    <ChevronRight className="sep" size={14} />
                    <button className="crumb-root cur" type="button" onClick={() => hub.setFolder(item.id)}>{item.name}</button>
                  </React.Fragment>
                ))}
              </nav>
            ) : null}

            <div className="batch-bar">
              <label className="select-all">
                <input type="checkbox" checked={allSelected} onChange={(event) => hub.selectAll(event.target.checked)} />
                {' '}
                <span>{hub.selected.size ? `${hub.selected.size} selected` : 'Select all'}</span>
              </label>
              {hub.selected.size && batchActions ? (
                <span className="batch-actions">
                  {teams.length && movableToTeam.length ? (
                    <button
                      type="button"
                      className="batch-move batch-move-team is-visible"
                      onClick={() => setModal({ type: 'move-team', slugs: movableToTeam, skipped: hub.selected.size - movableToTeam.length })}
                    >
                      Move to team
                    </button>
                  ) : null}
                  {capabilities.folders ? (
                    <button type="button" className="batch-move is-visible" onClick={() => setModal({ type: 'move', slugs: [...hub.selected] })}>Move to folder</button>
                  ) : null}
                  {capabilities.delete ? (
                    <button type="button" className="batch-delete is-visible" onClick={() => setModal({ type: 'delete-docs', slugs: [...hub.selected] })}>Delete selected</button>
                  ) : null}
                </span>
              ) : null}
            </div>

            <div id="folder-rows">
              {hub.shownFolders.map((item) => (
                <FolderRow
                  key={item.id}
                  folder={item}
                  contents={hub.folderCounts[item.id]}
                  onOpen={() => hub.setFolder(item.id)}
                  menuItems={folderMenu(item)}
                />
              ))}
            </div>
            <DocList
              docs={hub.shownDocs}
              layout={layout}
              selecting={hub.selected.size > 0}
              rowProps={(doc) => ({
                // Your own docs need no "me"; one date, the latest.
                meta: [
                  ownerLabel(doc, viewer) === 'me' ? null : ownerLabel(doc, viewer),
                  doc.updated && doc.updated !== doc.created
                    ? { label: 'updated', at: doc.updated }
                    : { label: 'published', at: doc.created },
                  doc.folder ? `in ${hub.folderById.get(doc.folder)?.name || ''}` : null,
                ],
                path: hub.query.trim() ? hub.pathForDoc(doc) : '',
                selection: { checked: hub.selected.has(doc.slug), onChange: () => hub.toggleSelected(doc.slug) },
                starrable: capabilities.star,
                onToggleStar: hub.toggleStar,
                menuItems: docMenu([doc.slug], doc),
                data: { created: doc.created, updated: doc.updated, folder: doc.folder },
              })}
              empty={!hub.shownFolders.length ? (hub.query ? titleEmpty(true) : 'No published docs here.') : null}
            />
            <TextSearchResults
              search={textSearch}
              exclude={new Set(hub.shownDocs.map((doc) => doc.slug))}
              pathFor={textResultPath}
            />
          </section>
        ) : null}

        {view === 'comments' ? (
          <section className="pane" id="pane-feedback">
            <FeedbackList spaces={Array.isArray(boot.feedback) ? boot.feedback : []} teams={teams} />
          </section>
        ) : null}
        {view === 'trash' ? (
          <TrashPane
            team={null}
            notify={hub.notify}
            onChanged={() => refreshCatalog().catch(teamFailed)}
            onFailed={teamFailed}
          />
        ) : null}
        {view === 'settings' ? <AccountSettingsPane identity={identity} profile={boot.profile} onNameSaved={(saved) => setIdentity((prev) => (prev ? { ...prev, name: saved.name } : prev))} /> : null}
        </>
        )}
      </main>
      )}

      {modal?.type === 'new-team' ? (
        <NewTeamDialog
          onClose={closeModal}
          onCreated={(created) => { location.href = `/me?team=${encodeURIComponent(created.id)}`; }}
        />
      ) : null}
      {modal?.type === 'leave-team' ? (
        <LeaveTeamDialog
          team={modal.team}
          docCount={teamDocs.filter((doc) => doc.team === modal.team.id && doc.mine).length}
          onClose={closeModal}
          onLeave={async () => {
            await removeTeamMember(modal.team.id, modal.me.account_id);
            location.href = '/me';
          }}
        />
      ) : null}
      {modal?.type === 'move-team' ? (
        <MoveToTeamDialog
          teams={teams}
          count={modal.slugs.length}
          skipped={modal.skipped || 0}
          onClose={closeModal}
          onMove={(target) => moveBetweenWorkspaces(modal.slugs, target.id).then((ok) => { if (ok) closeModal(); })}
        />
      ) : null}
      {modal?.type === 'move-folder-team' ? (
        <MoveFolderToTeamDialog
          folder={modal.folder}
          teams={teams}
          docCount={(() => {
            const tree = new Set([modal.folder.id]);
            for (let grew = true; grew;) {
              grew = false;
              for (const item of hub.folders) if (tree.has(item.parent) && !tree.has(item.id)) { tree.add(item.id); grew = true; }
            }
            return hub.docs.filter((doc) => doc.mine !== false && tree.has(doc.folder)).length;
          })()}
          onClose={closeModal}
          onStart={() => startFolderMove(modal.folder)}
          onSettled={settleFolderMove}
        />
      ) : null}
      {modal?.type === 'delete-team-doc' ? (
        <HubDialog
          title="Delete this doc?"
          confirmLabel="Delete"
          danger
          onConfirm={() => deleteTeamDoc(modal.doc)}
          onClose={closeModal}
        >
          <p>“{modal.doc.title}” moves to the team’s Trash for 30 days, then it is deleted for good. Until then nobody can open it, and a team admin can restore it from Trash.</p>
        </HubDialog>
      ) : null}

      {modal?.type === 'claim-handle' ? (
        <ClaimHandleDialog
          suggested={boot.profile?.suggested || ''}
          onClose={closeModal}
        />
      ) : null}
      {modal?.type === 'write-ai' ? (
        <WriteWithAiDialog team={team ? team.id : ''} onClose={closeModal} />
      ) : null}
      {modal?.type === 'create-agent' ? (
        <HubDialog
          title={agentRecipeFor(modal.kind).title}
          onClose={closeModal}
          actions={<AppButton onClick={closeModal}>Close</AppButton>}
        >
          <AgentRecipe kind={modal.kind} send={isFeatureOn('writeWithAgent') && !team} />
        </HubDialog>
      ) : null}
      {sheetsOn ? <SheetFilePicker ref={sheetPicker} onFile={(file) => setModal({ type: 'import-sheet', file, start: true })} /> : null}
      {pdfOn ? <PdfFilePicker ref={pdfPicker} onFile={(file) => setModal({ type: 'import-pdf', file, start: true })} /> : null}
      {draggingSheet ? <SheetDropHint pdf={pdfOn} sheets={sheetsOn} /> : null}
      {modal?.type === 'import-sheet' ? (
        <SheetImportDialog file={modal.file} start={modal.start} team={team ? team.id : ''} onClose={closeModal} />
      ) : null}
      {modal?.type === 'import-pdf' ? (
        <PdfImportDialog file={modal.file} start={modal.start} team={team ? team.id : ''} onClose={closeModal} />
      ) : null}
      {modal?.type === 'quota-bump' ? (
        <QuotaBumpDialog
          open
          used={modal.quota?.used}
          limit={modal.quota?.limit}
          onClose={closeModal}
          onBumped={() => hub.notify('Limit raised — try creating again')}
        />
      ) : null}
      {modal?.type === 'rename-doc' ? (
        <NameDialog
          title="Rename doc"
          confirmLabel="Rename"
          initialName={modal.doc.title || ''}
          maxLength={120}
          onClose={closeModal}
          onSave={(name) => closeIf(hub.renameDoc(modal.doc.slug, name))}
        />
      ) : null}
      {modal?.type === 'new-folder' ? (
        <NameDialog title="New folder" confirmLabel="Create" initialName="" onClose={closeModal}
          onSave={(name) => closeIf(hub.saveFolder({ name, ...(modal.top ? { parent: '' } : {}) }))} />
      ) : null}
      {modal?.type === 'rename-folder' ? (
        <NameDialog title="Rename folder" confirmLabel="Save" initialName={modal.folder.name} onClose={closeModal}
          onSave={(name) => closeIf(hub.saveFolder({ id: modal.folder.id, name }))} />
      ) : null}
      {modal?.type === 'share-folder' ? (
        <FolderShareDialog
          folder={hub.folders.find((item) => item.id === modal.folder.id) || modal.folder}
          onClose={closeModal}
          onAccess={(patch) => hub.setFolderAccess(modal.folder.id, patch)}
        />
      ) : null}
      {modal?.type === 'move' ? (
        <HubDialog title="Move to folder" onClose={closeModal}>
          <div className="move-list">
            <button type="button" onClick={() => closeIf(hub.moveDocs(modal.slugs, ''))}>My docs</button>
            {hub.folders.map((item) => (
              <button key={item.id} type="button" onClick={() => closeIf(hub.moveDocs(modal.slugs, item.id))}>
                <Folder size={15} /> {item.name}
              </button>
            ))}
          </div>
        </HubDialog>
      ) : null}
      {modal?.type === 'new-team-folder' ? (
        <NameDialog title="New folder" confirmLabel="Create" initialName="" onClose={closeModal}
          onSave={(name) => closeIf(saveTeamFolder({ name, ...(modal.top ? { parent: '' } : {}) }))} />
      ) : null}
      {modal?.type === 'share-team-folder' && team ? (
        <FolderShareDialog
          folder={spaceFolders.find((item) => item.id === modal.folder.id) || modal.folder}
          team={team.name}
          onClose={closeModal}
          onAccess={(patch) => teamRun(updateFolderAccess(modal.folder.id, patch, team.id).then(({ folder }) => {
            setSpaceFolders((list) => list.map((item) => (item.id === folder.id ? { ...item, ...folder, share_id: folder.share_id } : item)));
            return folder;
          })).then((saved) => saved || null)}
        />
      ) : null}
      {modal?.type === 'rename-team-folder' ? (
        <NameDialog title="Rename folder" confirmLabel="Save" initialName={modal.folder.name} onClose={closeModal}
          onSave={(name) => closeIf(saveTeamFolder({ id: modal.folder.id, name }))} />
      ) : null}
      {modal?.type === 'delete-team-folder' ? (
        <HubDialog
          title={`Delete ${modal.folder.name}?`}
          confirmLabel="Delete folder"
          danger
          onConfirm={() => closeIf(deleteTeamFolder(modal.folder))}
          onClose={closeModal}
        >
          <p>The folder, its subfolders and the docs in them move to the team’s Trash for 30 days, then they are deleted for good. Restore them together from Trash until then. Docs you can’t delete yourself move up a level instead.</p>
        </HubDialog>
      ) : null}
      {modal?.type === 'team-move' && team ? (
        <HubDialog title="Move to folder" onClose={closeModal}>
          <div className="move-list">
            <button type="button" onClick={() => closeIf(moveTeamDocs(modal.slugs, ''))}>{team.name}</button>
            {spaceFolders.map((item) => (
              <button key={item.id} type="button" onClick={() => closeIf(moveTeamDocs(modal.slugs, item.id))}>
                <Folder size={15} /> {item.name}
              </button>
            ))}
          </div>
        </HubDialog>
      ) : null}
      {modal?.type === 'curate-warn' ? (
        <HubDialog
          title="Pinning makes this doc Public (searchable)"
          confirmLabel="Make Public and pin"
          onConfirm={() => {
            const doc = modal.doc;
            closeModal();
            toggleProfilePin(doc, { confirmed: true });
          }}
          onClose={closeModal}
        >
          <p className="manage-hint">
            Anyone can open it from your profile, and search engines can find it.
            Taking it down later restores the previous access. Only you can curate your own docs.
          </p>
        </HubDialog>
      ) : null}
      {modal?.type === 'delete-docs' ? (
        <HubDialog
          title={`Delete ${modal.slugs.length === 1 ? 'this doc' : `${modal.slugs.length} docs`}?`}
          confirmLabel="Delete"
          danger
          onConfirm={() => closeIf(hub.deleteDocs(modal.slugs))}
          onClose={closeModal}
        >
          <p>{modal.slugs.length === 1 ? 'It moves' : 'They move'} to Trash for 30 days, then {modal.slugs.length === 1 ? 'it is' : 'they are'} deleted for good. Until then nobody can open {modal.slugs.length === 1 ? 'it' : 'them'}, and you can restore {modal.slugs.length === 1 ? 'it' : 'them'} from Trash.</p>
        </HubDialog>
      ) : null}
      {modal?.type === 'delete-folder' ? (
        <HubDialog
          title={`Delete ${modal.folder.name}?`}
          confirmLabel="Delete folder"
          danger
          onConfirm={() => closeIf(hub.deleteFolder(modal.folder))}
          onClose={closeModal}
        >
          <p>The folder, its subfolders and the docs in them move to Trash for 30 days, then they are deleted for good. Restore them together from Trash until then.</p>
        </HubDialog>
      ) : null}

      {hub.toast ? (
        <div className={`tdoc-toast${hub.toast.error ? ' error' : ''}`} role="status">
          {hub.toast.error ? <X size={15} /> : <Check size={15} />}
          {hub.toast.message}
          {hub.toast.action ? (
            <button
              type="button"
              className="tdoc-toast-action"
              onClick={() => { const { run } = hub.toast.action; hub.dismissToast(); run(); }}
            >
              {hub.toast.action.label}
            </button>
          ) : null}
        </div>
      ) : null}
      <AgentTip enabled={Boolean(boot.identity) && view !== 'settings'} />
    </div>
  );
}
