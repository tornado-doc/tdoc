// Where requests go. On a tdoc page: this origin, with the cookie. The
// feedback overlay runs inside someone else's app, so it points the same
// calls at the tdoc host with its feedback token instead — that is what lets
// it reuse panels written for the doc page (Send to agent) unchanged.
let transport = null;
export function setApiTransport(next) { transport = next || null; }
// Account settings (/api/me/*) need the tdoc browser session, which the
// overlay's feedback token is not.
export function hasAccountSession() { return !transport; }
export function tdocUrl(path) { return transport ? `${transport.base}${path}` : path; }

// A transport may bring its own `fetch`: the feedback widget's demo on
// tdoc's /feedback page answers every call from the tab (feedback/src/demo.js).
async function request(path, options) {
  const response = transport
    ? await (transport.fetch || fetch)(`${transport.base}${path}`, {
      credentials: 'omit',
      ...options,
      headers: { ...((options && options.headers) || {}), ...transport.headers() },
    })
    : await fetch(path, {
      credentials: 'same-origin',
      ...options,
    });

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(body?.message || body?.error || `HTTP ${response.status}`);
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body;
}

// Version history (worker handleHistoryList): grouped rows, newest first, a
// page at a time; `before` continues from the last page's oldest save.
export function getHistory(slug, before) {
  const query = before ? `?${new URLSearchParams({ before: String(before) })}` : '';
  return request(`/api/docs/${encodeURIComponent(slug)}/history${query}`);
}

// What changed in those rows ("<from>-<to>"), computed on the server and cached.
export function getHistorySummaries(slug, rows) {
  const query = new URLSearchParams({ rows: rows.join(',') });
  return request(`/api/docs/${encodeURIComponent(slug)}/history/summaries?${query}`);
}

// Restore: the version's bytes saved again as a new version, as this person.
export function restoreVersion(slug, n) {
  return request(`/api/docs/${encodeURIComponent(slug)}/versions/${encodeURIComponent(String(n))}/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
}

// `blocks`: flag stableBlockIds -- text comments also carry anchor_block,
// the block they were made on as it stands in this version.
export function listComments(slug, version, { blocks = false } = {}) {
  const query = new URLSearchParams({ slug, version: String(version) });
  if (blocks) query.set('blocks', '1');
  return request(`/api/comments?${query}`);
}

// The people this session may name after `@` on this doc.
// Onboarding. The record is a set of timestamps the server stamps as the
// person and their agent move through the journey; the events are every
// action the page saw. Both live on the account, never in localStorage, so a
// second device resumes where the first one stopped.
export function getOnboarding(options) {
  // `docs` asks the server to also name the newest doc this account owns. It
  // costs a catalog walk, so only the page that waits for a doc to appear
  // asks for it.
  return request(options && options.docs ? '/api/onboarding?docs=1' : '/api/onboarding');
}

export function postOnboardingEvent(action, doc) {
  return request('/api/onboarding/event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc ? { action, doc } : { action }),
  });
}

// The person's own tick on a checklist row. Kept beside the stamps, not as
// one: the funnel still reads only what the server saw.
export function postOnboardingCheck(step, checked) {
  return request('/api/onboarding/event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: checked ? 'step_checked' : 'step_unchecked', step }),
  });
}

// What the owner's agent has done to this doc lately: when it last read the
// comments, and the latest version it published. The bridge-2 card polls this
// while it waits.
export function getAgentStatus(slug) {
  const query = new URLSearchParams({ slug });
  return request(`/api/doc/agent-status?${query}`);
}

export function listMentionableUsers(slug) {
  const query = new URLSearchParams({ slug });
  return request(`/api/mentions?${query}`);
}

export function createComment(payload) {
  return request('/api/comments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// Same PATCH as the re-anchor below; a `text` in the body is what makes it an
// edit. The worker allows it for the record's author only.
export function updateCommentText(payload) {
  return request('/api/comments', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function updateCommentAnchor(payload) {
  return request('/api/comments', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// Marking a thread handled, and taking it back. One status per version, so
// this converges however two people interleave it.
export function setCommentResolved({ slug, version, id, resolved }) {
  return request('/api/comments', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, version, id, resolved }),
  });
}

export function removeComment(slug, version, id) {
  const query = new URLSearchParams({ slug, version: String(version), id });
  return request(`/api/comments?${query}`, { method: 'DELETE' });
}

export function toggleReaction(payload) {
  return request('/api/reactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// This person's "seen up to" per thread on this doc (thread-seen.js), kept
// on the server so every surface — doc page, space page, the widget on an
// app's own origin — agrees on what is unread. Read like the comments are.
export function getThreadSeen(slug) {
  return request(`/api/comments/seen?${new URLSearchParams({ slug })}`);
}

// `viewed` (thread id -> ms): the threads among `seen` the page showed the
// person just now, as opposed to marks it re-syncs (comment-area).
export function postThreadSeen(slug, seen, viewed = null) {
  return request('/api/comments/seen', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, seen, ...(viewed && Object.keys(viewed).length ? { viewed } : {}) }),
  });
}

export function setDocumentStar(slug, starred) {
  return request('/api/star', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, starred }),
  });
}

// Start from scratch. There is no title yet — the author types one into the
// page — so the server mints an opaque slug and returns the new doc's URL,
// already carrying ?edit=1.
export function createDocument(team) {
  return request('/api/doc/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(team ? { team } : {}),
  });
}

// New › Write with your agent (flag writeWithAgent): the account's own agents
// tdoc can push to, and the send that makes a private doc for the sentence
// and hands it to the picked one.
export function listWriteWithAgentAgents() {
  return request('/api/write-with-agent/agents');
}

export function writeWithAgent({ prompt, kind, recipient }) {
  return request('/api/write-with-agent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, kind, recipient }),
  });
}

export function duplicateDocument(slug, version) {
  return request('/api/doc/duplicate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, version }),
  });
}

// A doc's stored images (worker "doc assets": the page images of a PDF doc).
// `docAssetsInfo` says whether this server keeps them at all (a server
// without the store answers 404 or available: false, and the PDF import
// inlines its pages instead); `uploadDocAsset` stores one image under the
// doc and answers { url, file, bytes, existed }: `url` is what the HTML names.
export async function docAssetsInfo() {
  try {
    const info = await request('/api/doc/asset');
    return info && info.available === true ? info : null;
  } catch { return null; }
}
export function uploadDocAsset(slug, blob) {
  return request(`/api/doc/asset?slug=${encodeURIComponent(slug)}`, {
    method: 'PUT',
    headers: { 'Content-Type': blob.type || 'image/jpeg' },
    body: blob,
  });
}

export function saveDocumentVersion(slug, baseVersion, html, { keepalive = false } = {}) {
  // The slug rides in the query too: the server checks the edit right
  // before it reads a body that may be a multi-megabyte sheet.
  const body = JSON.stringify({ slug, baseVersion, html });
  return request(`/api/doc/versions?slug=${encodeURIComponent(slug)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    // A publish as the tab goes away (modeless editing) outlives the page
    // when it can: browsers cap a keepalive body at 64 KB.
    ...(keepalive && body.length < 60_000 ? { keepalive: true } : {}),
  });
}

// What the in-flight publish is waiting on, if anything. The CLI's device code
// goes to stderr, which the modal never sees, so the local server reads it off
// a file the CLI writes. Returns null whenever nothing is pending.
export function getPublishSignin(slug) {
  const query = new URLSearchParams({ slug });
  return request(`/api/publish/signin?${query}`).then((body) => body?.signin || null);
}

export function publishDocument(slug) {
  return request('/api/publish', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug }),
  });
}

// Self-serve raise of the hosted-doc cap (50→100, then →200). Requires a
// reason; agents use the same route with the upload token.
export function requestQuotaBump(reason) {
  return request('/api/quota/bump', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: String(reason || '').trim() }),
  });
}

// Renaming is a metadata edit: it changes what the document is called and
// touches neither its text nor its version history.
export function renameDocument(slug, title) {
  return request('/api/doc/title', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, title }),
  });
}

export function updateDocumentAccess(slug, access) {
  return request('/api/doc/access', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, access }),
  });
}

export function deleteDocument(slug) {
  const query = new URLSearchParams({ slug });
  return request(`/api/doc?${query}`, { method: 'DELETE' });
}

// Trash. Delete moves a doc (or a folder with its docs) here for 30 days;
// `target` is { slug } for a doc, { folder, team? } for a folder.
// `recent`: { slugs, folders } this browser just deleted, which a Trash list
// a moment behind its write would otherwise miss.
export function listTrash(team, recent = {}) {
  const params = new URLSearchParams();
  if (team) params.set('team', team);
  if (recent.slugs?.length) params.set('slugs', recent.slugs.join(','));
  if (recent.folders?.length) params.set('folders', recent.folders.join(','));
  const query = params.toString();
  return request(`/api/trash${query ? `?${query}` : ''}`);
}

export function restoreFromTrash(target) {
  return request('/api/trash/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(target),
  });
}

// A folder is erased a batch per request, like its delete.
export async function deleteForever(target) {
  for (let round = 0; round < 200; round += 1) {
    const body = await request('/api/trash/purge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(target),
    });
    if (!body || !body.remaining) return body;
  }
  throw new Error('Still deleting. Try again.');
}

// The bell's rows, newest first. `unread`: the unread rows alone (Needs you).
export function listNotifications(offset = 0, { unread = false } = {}) {
  const query = new URLSearchParams({ offset: String(offset), ...(unread ? { filter: 'unread' } : {}) });
  return request(`/api/notifications?${query}`);
}

// My docs' Comments (commentsSitesTabs): comments on your own docs and on
// your sites, in bounded pages like the team feed.
// `at`: an offset, or { cursor }, { doc } or {} (the first page, newest first).
function commentPage(path, at, id = {}) {
  const query = new URLSearchParams({ ...id, ...(typeof at === 'object' ? { paged: '1', ...at } : { offset: String(at) }) });
  return request(`${path}?${query}`);
}
export function listMyComments(at = 0) {
  return commentPage('/api/me/comments', at);
}

export function listTeamComments(team, at = 0) {
  return commentPage('/api/team/comments', at, { id: team });
}

// Raft / provider notify handoff (Connected App). Same endpoint for doc-level
// and single-comment "send to agent" — comment_ids length is what differs.
export function listNotifyTargets(slug) {
  const query = new URLSearchParams({ slug });
  return request(`/api/notify/targets?${query}`);
}

export function listNotifyHandoffs(slug, limit = 10) {
  const query = new URLSearchParams({ slug, limit: String(limit) });
  return request(`/api/notify/handoffs?${query}`);
}

// reply_as 'suggestions' (Ask/Edit v2): the agent is asked to send its
// edits with propose_edits, to show in the doc for the person to accept.
export function postNotifyHandoff({ slug, comment_ids, instruction, recipient, reply_as = null }) {
  const body = { slug, comment_ids: comment_ids || [] };
  if (reply_as) body.reply_as = reply_as;
  if (instruction != null) body.instruction = instruction;
  if (recipient) body.recipient = recipient;
  return request('/api/notify/handoff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// Which agent on a connected Raft server gets comments on docs no agent has
// worked on yet. Delivery is by handle.
export function setRaftFallbackAgent({ server_id, agent_name, agent_sub }) {
  return request('/api/me/connectors/raft/default', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ server_id, agent_name, agent_sub }),
  });
}

export function getRaftConnectAttempt(id) {
  return request(`/api/me/connectors/raft/attempt?id=${encodeURIComponent(id)}`);
}

export function resendNotifyHandoff({ slug, handoff_id }) {
  return request('/api/notify/handoff/resend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, handoff_id }),
  });
}

export function getUnreadNotificationCount() {
  return request('/api/notifications/unread');
}

export function answerAccessRequest({ slug, requester, action }) {
  return request('/api/doc/access-request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, requester, action }),
  });
}

// Notification email (#772): { available, on } for the signed-in person.
export function getEmailNotifications() {
  return request('/api/notifications/email');
}

export function setEmailNotifications(on) {
  return request('/api/notifications/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ on }),
  });
}

// Web push (#771): this browser's subscription for the bell.
export function getPushKey() {
  return request('/api/push/key');
}

export function savePushSubscription(subscription) {
  return request('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subscription }),
  });
}

export function dropPushSubscription(endpoint) {
  return request('/api/push/unsubscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint }),
  });
}

export function markAllNotificationsRead() {
  return request('/api/notifications/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ all: true }),
  });
}

// Every unread comment, reply and mention row on one doc (Needs you).
export function markDocNotificationsRead(slug) {
  return request('/api/notifications/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug }),
  });
}

export function markNotificationsRead(ids) {
  return request('/api/notifications/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
}

export function startDeviceSignIn() {
  return request('/api/auth/device/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
}

export function pollDeviceSignIn(deviceCode) {
  return request('/api/auth/device/poll', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_code: deviceCode }),
  });
}

// `team` (optional) targets that team's folders instead of My docs'.
export function moveDocsToFolder(slugs, folder, team) {
  return request('/api/folders/move', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slugs, folder: folder || null, team: team || undefined }),
  });
}

export function createFolder(name, parent, team) {
  return request('/api/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, parent: parent || undefined, team: team || undefined }),
  });
}

export function renameFolder(id, name, team) {
  return request('/api/folders', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, name, team: team || undefined }),
  });
}

// `share: false` stops sharing (the link dies); `team` names a team folder.
export function updateFolderAccess(id, { visibility, allowed_users, share } = {}, team) {
  const body = { id };
  if (visibility !== undefined) body.visibility = visibility;
  if (allowed_users !== undefined) body.allowed_users = allowed_users;
  if (share === false) body.share = false;
  if (team) body.team = team;
  return request('/api/folders', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// A folder goes to Trash with its docs a batch per request; this keeps
// asking until the server says nothing remains, and returns every doc taken.
export async function deleteFolder(id, team) {
  const docs = [];
  let after = '';
  for (let round = 0; round < 200; round += 1) {
    const query = new URLSearchParams({ id, batch: '1', ...(team ? { team } : {}), ...(after ? { after } : {}) });
    const body = await request(`/api/folders?${query}`, { method: 'DELETE' });
    docs.push(...((body && body.docs) || []));
    if (!body || !body.remaining) return { ...body, docs };
    after = body.after || '';
  }
  throw new Error('The folder is still being moved to Trash. Try again.');
}

function teamRequest(path, method, body) {
  return request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function createTeam(name, invites) {
  return teamRequest('/api/teams', 'POST', { name, invites });
}

export function listTeams() {
  return request('/api/teams');
}

export function getTeam(id) {
  return request(`/api/team?${new URLSearchParams({ id })}`);
}

export function getTeamGuests(id) {
  return request(`/api/team/guests?${new URLSearchParams({ id })}`);
}

export function changeTeamGuest(id, invitee, action) {
  return teamRequest('/api/team/guests', 'POST', { id, invitee, action });
}

export function requestTeamJoin(slug) {
  return teamRequest('/api/team/request-join', 'POST', { slug });
}

export function updateTeam(id, patch) {
  return teamRequest('/api/team', 'PATCH', { id, ...patch });
}

export function getTeamBackup(id) {
  return request(`/api/team/backup?${new URLSearchParams({ id })}`);
}

export function saveTeamBackup(id, backup) {
  return teamRequest('/api/team/backup', 'PUT', { id, ...backup });
}

export function syncTeamBackup(id) {
  return teamRequest('/api/team/backup', 'POST', { id });
}

export function removeTeamBackup(id) {
  return teamRequest('/api/team/backup', 'DELETE', { id });
}

// Team agents: every member lists them; an admin adds one (a one-time
// setup command comes back) or removes it.
export function listTeamAgents(id) {
  return request(`/api/team/agents?${new URLSearchParams({ id })}`);
}

export function addTeamAgent(id, name) {
  return teamRequest('/api/team/agents', 'POST', { id, name });
}

// A new one-time setup command for an agent not connected yet; the previous
// one stops working.
export function reissueTeamAgentSetup(id, agent) {
  return teamRequest('/api/team/agents', 'POST', { id, agent, action: 'reissue' });
}

export function removeTeamAgent(id, agent) {
  return teamRequest('/api/team/agents', 'DELETE', { id, agent });
}

export function getTeamBilling(id) {
  return request(`/api/team/billing?${new URLSearchParams({ id })}`);
}

// Returns a Stripe-hosted URL: Checkout (`interval` month|year) or the
// Customer Portal.
export function openTeamBilling(id, action, interval) {
  return teamRequest('/api/team/billing', 'POST', { id, action, ...(interval ? { interval } : {}) });
}

export function setTeamRole(id, accountId, role) {
  return teamRequest('/api/team/role', 'POST', { id, account_id: accountId, role });
}

export function removeTeamMember(id, accountId) {
  return teamRequest('/api/team/remove', 'POST', { id, account_id: accountId });
}

export function joinTeam(token) {
  return teamRequest('/api/team/join', 'POST', { token });
}

// Join without a link: the team's invite list names this handle or address.
export function acceptTeamInvite(id) {
  return teamRequest('/api/team/accept-invite', 'POST', { id });
}

export function moveDocsToTeam(slugs, team) {
  return teamRequest('/api/team/move', 'POST', { slugs, team: team || null });
}

// A whole My docs folder into a team. The server moves a bounded batch per
// call and says how many are `remaining`; each call hands back the team
// folders it made (`known`) and the docs already moved (`done`) so a stale
// read on the next one neither duplicates a folder nor re-reads every doc.
export async function moveFolderToTeam(folder, team, onProgress) {
  let known = [];
  const done = [];
  let moved = 0;
  const skipped = [];
  for (let round = 0; round < 100; round += 1) {
    const r = await teamRequest('/api/folders/move-to-team', 'POST', { folder, team, known, done });
    const progress = (r.results || []).filter((x) => !(x.status === 'skipped' && x.reason === 'not_owner'));
    known = r.folders || known;
    for (const x of progress) done.push(x.slug);
    for (const x of r.results || []) if (x.status === 'skipped' && !skipped.some((y) => y.slug === x.slug)) skipped.push(x);
    moved += r.moved || 0;
    if (onProgress) onProgress({ moved, remaining: r.remaining || 0 });
    if (!r.remaining || !progress.length) return { ...r, moved, skipped };
  }
  throw new Error('The move did not finish; try again to pick up where it stopped.');
}

// Ask this doc: the free server-side answer for a reader without an agent.
// Browser session only; the server keeps nothing but the count.
export function getAskAllowance(slug) {
  return request(`/api/docs/${encodeURIComponent(slug)}/ask`);
}

// With comment_id, the answer is posted as a reply under that comment (the
// asker's own) and the response carries the reply instead of the answer.
export function askDocument(slug, { question, version, selection, commentId = null }) {
  return request(`/api/docs/${encodeURIComponent(slug)}/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, version, ...(selection ? { selection } : {}), ...(commentId ? { comment_id: commentId } : {}) }),
  });
}

// Send to my agent: the reader's own agents and the questions this reader
// sent them about this doc. Browser session only; the server never offers
// anyone else's agent, and nobody else ever sees these answers.
export function getMyAgent(slug, { poll = false } = {}) {
  return request(`/api/docs/${encodeURIComponent(slug)}/my-agent${poll ? '?poll=1' : ''}`);
}

// The comment composer's one door to an agent: ask_only false hands the
// comment to EDIT the doc; true asks for an answer (only_me: privately).
export function handOff(slug, payload) {
  return request(`/api/docs/${encodeURIComponent(slug)}/hand-off`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// Make public: the asker's private answer goes under their new comment.
// kind 'ask' (tdoc AI) or 'my-agent'. The server posts what it kept.
export function publishAsk(slug, kind, { askId, commentId }) {
  return request(`/api/docs/${encodeURIComponent(slug)}/${kind}/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ask_id: askId, comment_id: commentId }),
  });
}

// commentId: the asker's own comment, answered in its thread. recipient:
// one of the asker's own agents (else the first that can be reached).
export function sendToMyAgent(slug, { question, passage, commentId = null, recipient = null }) {
  return request(`/api/docs/${encodeURIComponent(slug)}/my-agent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(question ? { question } : {}), ...(passage ? { passage } : {}),
      ...(commentId ? { comment_id: commentId } : {}), ...(recipient ? { recipient } : {}),
    }),
  });
}

// AI suggestions (Ask/Edit v2): tdoc AI answers a question, or proposes
// text edits that show in the doc until an editor accepts (publishes) or
// rejects them. scope: { kind: 'doc' } | { kind: 'selection', text } |
// { kind: 'comments', comment_ids }.
export function suggestEdits(slug, { instruction, baseVersion, scope }) {
  return request(`/api/docs/${encodeURIComponent(slug)}/suggest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ instruction, base_version: baseVersion, scope }),
  });
}

export function listSuggestions(slug) {
  return request(`/api/docs/${encodeURIComponent(slug)}/suggestions`);
}

export function decideSuggestion(slug, id, decision, editIds = null) {
  return request(`/api/docs/${encodeURIComponent(slug)}/suggestions/${encodeURIComponent(id)}/${decision === 'accept' ? 'accept' : 'reject'}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(editIds ? { edit_ids: editIds } : {}),
  });
}

// Accept edits from several sets at once, in ONE version (Accept all).
// sets: [{ id, editIds }] -> { version, sets: [{ id, accepted, stale, suggestion }] }
export function acceptSuggestions(slug, sets) {
  return request(`/api/docs/${encodeURIComponent(slug)}/suggestions/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sets: sets.map((s) => ({ id: s.id, edit_ids: s.editIds })) }),
  });
}

// Needs you's Mark done on "Review N edits" (the suggestions themselves stay).
export function markSuggestPendingDone(slug) {
  return request('/api/suggestions/pending/done', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug }),
  });
}
