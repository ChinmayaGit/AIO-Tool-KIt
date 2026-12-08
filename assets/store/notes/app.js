// Notes & Checklists. The feature set (docs with links and backlinks, journals, tags,
// folders, favourites, trash, outline, templates, quick search, slash menu) follows
// AFFiNE (github.com/toeverything/AFFiNE); the code is our own.
(() => {
  'use strict';
  const wd = window.webdeck;
  const $ = (id) => document.getElementById(id);
  const esc = MD.esc;
  const col = wd.db.collection('notes');

  const COLORS = ['', '#EAB308', '#388BFD', '#10B981', '#EC4899', '#8B5CF6', '#F97316', '#64748B'];
  const ICONS = '📄 📝 📌 ✅ 📚 💡 🎯 🗓️ 🧠 🛒 ✈️ 🏠 💼 🎨 🔬 🎵 🍳 💰 ❤️ ⭐ 🔥 🌱 🧩 🐞 📈 🧾 🎁 🏃 🔒 🌍 🛠️ 💬'.split(' ');
  const S = {
    docs: [], cur: null, view: 'all', arg: '', filter: '', sort: '-updatedAt', mode: innerWidth > 1000 ? 'split' : 'edit',
    panel: true, showDone: false, folders: [], titleAtFocus: null,
  };

  // ------------------------------------------------------------------ helpers
  const nowIso = () => new Date().toISOString();
  const pad = (n) => String(n).padStart(2, '0');
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const dayTitle = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }); };
  const when = (iso) => {
    if (!iso) return '';
    const d = new Date(iso), diff = (Date.now() - d) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
    if (dayKey(d) === dayKey()) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  };
  const live = (d) => !d.trashedAt;
  const titleOf = (d) => d.title || 'Untitled';
  const norm = (d) => Object.assign(d, {
    title: d.title ?? '', content: d.content ?? '', color: d.color ?? '', icon: d.icon ?? '', tags: Array.isArray(d.tags) ? d.tags : [],
    folder: d.folder ?? '', favorite: !!d.favorite, journal: d.journal ?? '', trashedAt: d.trashedAt ?? null,
    createdAt: d.createdAt || d.updatedAt || nowIso(), updatedAt: d.updatedAt || nowIso(),
  });
  const tagsOf = (d) => [...new Set([...d.tags, ...MD.inlineTags(d.content)])];
  const tasksOf = (d) => {
    const out = [];
    d.content.split('\n').forEach((l, i) => { const m = /^\s*(?:>\s?)*\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(l); if (m) out.push({ line: i, done: m[1] !== ' ', text: m[2] }); });
    return out;
  };
  const findByTitle = (t) => { const k = t.trim().toLowerCase(); return S.docs.find((d) => live(d) && titleOf(d).toLowerCase() === k); };
  const plain = (s) => s.replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`~=[\]|-]+/g, ' ').replace(/\(https?:[^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const safeName = (s) => (s || 'Untitled').replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 80) || 'Untitled';

  // ------------------------------------------------------------------ storage
  const timers = new Map();
  function save(d, patch, delay = 0) {
    Object.assign(d, patch, { updatedAt: nowIso() });
    clearTimeout(timers.get(d._id));
    const run = async () => {
      timers.delete(d._id);
      const { _id, ...rest } = d;
      try { await col.update(_id, rest); } catch (e) { wd.ui.toast('Could not save: ' + e.message, 'error'); }
    };
    if (delay) timers.set(d._id, setTimeout(run, delay)); else return run();
  }
  async function flush() {
    for (const [id, t] of timers) { clearTimeout(t); const d = S.docs.find((x) => x._id === id); timers.delete(id); if (d) { const { _id, ...rest } = d; await col.update(_id, rest); } }
  }
  async function create(fields = {}) {
    const d = norm({ title: '', content: '', createdAt: nowIso(), updatedAt: nowIso(), ...fields });
    const saved = norm(await col.insert(d));
    S.docs.unshift(saved);
    return saved;
  }

  // ---------------------------------------------------------------- templates
  const TEMPLATES = [
    { id: 'blank', icon: '📄', name: 'Blank doc', title: '', content: '' },
    { id: 'todo', icon: '✅', name: 'To-do list', title: 'To-do', content: '## Today\n- [ ] \n\n## Later\n- [ ] \n' },
    { id: 'meeting', icon: '💬', name: 'Meeting notes', title: () => `Meeting – ${new Date().toLocaleDateString()}`, content: '**Who:** \n**When:** \n\n## Agenda\n1. \n\n## Notes\n- \n\n## Decisions\n- \n\n## Action items\n- [ ] Owner – task\n' },
    { id: 'project', icon: '🎯', name: 'Project plan', title: 'Project', content: '> [!note] Goal\n> What does done look like?\n\n## Milestones\n| Milestone | Date | Status |\n| --- | --- | --- |\n| | | |\n\n## Tasks\n- [ ] \n\n## Risks\n- \n\n## Links\n- [[ ]]\n' },
    { id: 'reading', icon: '📚', name: 'Reading notes', title: 'Book title', content: '**Author:** \n**Started:** \n**Rating:** ⭐⭐⭐⭐⭐\n\n## Key ideas\n- \n\n## Quotes\n> \n\n## What I will do with it\n- [ ] \n' },
    { id: 'weekly', icon: '📈', name: 'Weekly review', title: () => `Week of ${new Date().toLocaleDateString()}`, content: '## Wins\n- \n\n## What did not go well\n- \n\n## Next week\n- [ ] \n\n## Notes\n' },
    { id: 'shopping', icon: '🛒', name: 'Shopping list', title: 'Shopping', content: '- [ ] \n' },
  ];
  const JOURNAL_BODY = '## Tasks\n- [ ] \n\n## Notes\n\n';

  const GUIDE = `Welcome! This is your space for notes, checklists and journals. Everything stays on this device.

## The basics
- [x] Write in **Markdown** on the left, see it on the right (switch with ✎ ◫ 👁 or Ctrl+E)
- [ ] Tick a box in the preview to check it off
- [ ] Type \`/\` at the start of a line to add a heading, to-do, table, callout and more
- [ ] Type \`[[\` to link to another doc, like [[Ideas]]. Click a link to a doc that does not exist yet to make it
- [ ] Add tags by writing \`#something\` in the text, or with the ＋ tag box above

## Find things
- **Ctrl+K** searches every doc
- **Journals** gives you one doc per day — press 🗓️ Today
- **Tasks** shows every open to-do from all your docs
- Deleted docs go to the **Trash** until you empty it

> [!tip] Templates
> Use the ▾ next to ＋ New doc for meeting notes, to-do lists, project plans and more.

| Shortcut | Does |
| --- | --- |
| Ctrl+B / Ctrl+I | Bold / italic |
| Ctrl+Enter | Tick the to-do under the cursor |
| Tab / Shift+Tab | Indent / outdent a list item |
`;

  // ---------------------------------------------------------------- dialogs
  function dialog(html, setup) {
    return new Promise((resolve) => {
      const dlg = $('dlg'), card = $('dlgCard');
      card.innerHTML = html;
      dlg.hidden = false;
      const done = (v) => { dlg.hidden = true; card.innerHTML = ''; document.removeEventListener('keydown', key, true); resolve(v); };
      const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
      document.addEventListener('keydown', key, true);
      dlg.onclick = (e) => { if (e.target === dlg) done(false); };
      card.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => done(false)));
      setup(card, done);
    });
  }
  function ask({ title, text = '', ok = 'OK', danger = false, input = null, placeholder = '' }) {
    return dialog(`<h3 style="margin-top:0">${esc(title)}</h3>${text ? `<p class="wd-muted">${esc(text)}</p>` : ''}
      ${input !== null ? `<input class="wd-input" id="dlgInput" value="${esc(input)}" placeholder="${esc(placeholder)}">` : ''}
      <div class="row-end"><button class="wd-btn" data-close>Cancel</button><button class="wd-btn ${danger ? 'wd-btn-danger' : 'wd-btn-primary'}" id="dlgOk">${esc(ok)}</button></div>`,
    (card, done) => {
      const inp = card.querySelector('#dlgInput');
      const go = () => done(inp ? inp.value.trim() || false : true);
      card.querySelector('#dlgOk').onclick = go;
      if (inp) { inp.focus(); inp.select(); inp.onkeydown = (e) => { if (e.key === 'Enter') go(); }; } else card.querySelector('#dlgOk').focus();
    });
  }

  // ------------------------------------------------------------- popup menus
  let popState = null;
  function closePop() { $('pop').hidden = true; popState = null; }
  /** items: [{icon, label, hint, run, danger}] ; at: {x, y} or an element. */
  function menu(at, items, opts = {}) {
    const pop = $('pop');
    popState = { items, sel: 0, ...opts };
    drawPop();
    pop.hidden = false;
    let x, y;
    if (at instanceof Element) { const r = at.getBoundingClientRect(); x = r.left; y = r.bottom + 4; } else ({ x, y } = at);
    const w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(x, innerWidth - w - 8)) + 'px';
    pop.style.top = (y + h > innerHeight - 8 ? Math.max(8, y - h - 28) : y) + 'px';
  }
  function drawPop() {
    const p = popState;
    if (p.html) { $('pop').innerHTML = p.html; p.bind?.($('pop')); return; }
    $('pop').innerHTML = p.items.length ? p.items.map((it, i) => `<button data-i="${i}" class="${i === p.sel && p.keys ? 'on' : ''} ${it.danger ? 'danger' : ''}"><span>${it.icon || ''}</span><span>${esc(it.label)}</span>${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</button>`).join('') : '<div class="wd-small wd-muted" style="padding:8px">No matches</div>';
    $('pop').querySelectorAll('[data-i]').forEach((b) => (b.onmousedown = (e) => { e.preventDefault(); const it = p.items[+b.dataset.i]; closePop(); it.run(); }));
  }
  document.addEventListener('mousedown', (e) => { if (!$('pop').hidden && !$('pop').contains(e.target)) closePop(); });

  // ------------------------------------------------------------------- nav
  function counts() {
    const l = S.docs.filter(live);
    const tags = {}, folders = {};
    for (const d of l) { for (const t of tagsOf(d)) tags[t] = (tags[t] || 0) + 1; if (d.folder) folders[d.folder] = (folders[d.folder] || 0) + 1; }
    return {
      all: l.length, journals: l.filter((d) => d.journal).length, favs: l.filter((d) => d.favorite).length,
      tasks: l.reduce((n, d) => n + tasksOf(d).filter((t) => !t.done).length, 0), trash: S.docs.length - l.length, tags, folders,
    };
  }
  function renderNav() {
    const c = counts();
    const allFolders = [...new Set([...S.folders, ...Object.keys(c.folders)])].sort((a, b) => a.localeCompare(b));
    const btn = (view, arg, icon, label, n, more = '') => `<button data-view="${view}" data-arg="${esc(arg)}" class="${S.view === view && S.arg === arg ? 'on' : ''}"><span>${icon}</span><span class="wd-ellipsis">${esc(label)}</span><span class="n">${n || ''}</span>${more}</button>`;
    $('nav').innerHTML = [
      btn('today', '', '🗓️', 'Today', ''),
      btn('all', '', '📄', 'All docs', c.all),
      btn('journals', '', '📅', 'Journals', c.journals),
      btn('favs', '', '⭐', 'Favourites', c.favs),
      btn('tasks', '', '☑️', 'Tasks', c.tasks),
      `<div class="sec">Folders<button id="addFolder" title="New folder">＋</button></div>`,
      allFolders.map((f) => btn('folder', f, '📁', f, c.folders[f], `<span class="more" data-folder-menu="${esc(f)}">⋯</span>`)).join('') || '<div class="wd-small wd-muted" style="padding:0 10px">No folders yet</div>',
      Object.keys(c.tags).length ? `<div class="sec">Tags</div>` + Object.entries(c.tags).sort((a, b) => b[1] - a[1]).map(([t, n]) => btn('tag', t, '#', t, n)).join('') : '',
      `<div class="sec"></div>`,
      btn('trash', '', '🗑', 'Trash', c.trash),
    ].join('');
    $('nav').querySelectorAll('[data-view]').forEach((b) => (b.onclick = (e) => {
      const m = e.target.closest('[data-folder-menu]');
      if (m) { e.stopPropagation(); folderMenu(m, m.dataset.folderMenu); return; }
      if (b.dataset.view === 'today') { openJournal(dayKey()); return; }
      setView(b.dataset.view, b.dataset.arg);
    }));
    $('addFolder').onclick = async () => {
      const name = await ask({ title: 'New folder', input: '', placeholder: 'Folder name', ok: 'Create' });
      if (!name) return;
      if (!S.folders.includes(name)) { S.folders.push(name); await wd.kv.set('folders', S.folders); }
      if (S.cur && !S.cur.trashedAt && !S.cur.folder) { save(S.cur, { folder: name }); renderProps(); }
      setView('folder', name);
    };
    $('tagList').innerHTML = Object.keys(c.tags).map((t) => `<option value="${esc(t)}">`).join('');
    $('docFolder').innerHTML = `<option value="">📁 No folder</option>${allFolders.map((f) => `<option value="${esc(f)}">📁 ${esc(f)}</option>`).join('')}<option value="__new">＋ New folder…</option>`;
    if (S.cur) $('docFolder').value = S.cur.folder;
  }
  function folderMenu(el, name) {
    menu(el, [
      { icon: '✏️', label: 'Rename', run: async () => {
        const nn = await ask({ title: 'Rename folder', input: name, ok: 'Rename' });
        if (!nn || nn === name) return;
        S.folders = S.folders.map((f) => (f === name ? nn : f));
        await wd.kv.set('folders', S.folders);
        await Promise.all(S.docs.filter((d) => d.folder === name).map((d) => save(d, { folder: nn })));
        if (S.view === 'folder' && S.arg === name) S.arg = nn;
        refresh();
      } },
      { icon: '🗑', label: 'Delete folder (keeps its docs)', danger: true, run: async () => {
        S.folders = S.folders.filter((f) => f !== name);
        await wd.kv.set('folders', S.folders);
        await Promise.all(S.docs.filter((d) => d.folder === name).map((d) => save(d, { folder: '' })));
        if (S.view === 'folder' && S.arg === name) S.view = 'all', S.arg = '';
        refresh();
      } },
    ]);
  }
  function setView(view, arg = '') {
    S.view = view; S.arg = arg; S.filter = ''; $('filter').value = '';
    renderNav(); renderList();
    $('nt').classList.remove('opened');
  }

  // ------------------------------------------------------------------ list
  function listDocs() {
    let l;
    switch (S.view) {
      case 'journals': l = S.docs.filter((d) => live(d) && d.journal).sort((a, b) => b.journal.localeCompare(a.journal)); break;
      case 'favs': l = S.docs.filter((d) => live(d) && d.favorite); break;
      case 'folder': l = S.docs.filter((d) => live(d) && d.folder === S.arg); break;
      case 'tag': l = S.docs.filter((d) => live(d) && tagsOf(d).includes(S.arg)); break;
      case 'trash': l = S.docs.filter((d) => !live(d)).sort((a, b) => b.trashedAt.localeCompare(a.trashedAt)); break;
      default: l = S.docs.filter(live);
    }
    if (S.view !== 'journals' && S.view !== 'trash') {
      const k = S.sort.replace('-', '');
      l = [...l].sort((a, b) => (k === 'title' ? titleOf(a).localeCompare(titleOf(b)) : String(b[k]).localeCompare(String(a[k]))));
      if (S.view === 'all') l.sort((a, b) => b.favorite - a.favorite);
    }
    const q = S.filter.toLowerCase();
    return q ? l.filter((d) => titleOf(d).toLowerCase().includes(q) || d.content.toLowerCase().includes(q) || tagsOf(d).some((t) => t.includes(q.replace(/^#/, '')))) : l;
  }
  function snippet(d, q) {
    const text = plain(d.content);
    if (q) {
      const i = text.toLowerCase().indexOf(q.toLowerCase());
      if (i >= 0) {
        const from = Math.max(0, i - 30);
        return (from ? '…' : '') + esc(text.slice(from, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length, i + q.length + 80));
      }
    }
    return esc(text.slice(0, 120)) || '<i>Empty</i>';
  }
  function docItem(d, q = '') {
    const t = tasksOf(d), done = t.filter((x) => x.done).length;
    const meta = [d.journal ? '' : when(d.updatedAt), t.length ? `☑ ${done}/${t.length}` : '', d.folder ? `📁 ${esc(d.folder)}` : '', tagsOf(d).slice(0, 3).map((x) => '#' + esc(x)).join(' ')].filter(Boolean).join(' · ');
    return `<div class="di ${S.cur === d ? 'on' : ''}" data-id="${esc(d._id)}" style="border-left-color:${esc(d.color || 'transparent')}">
      <span class="ic">${esc(d.icon || (d.journal ? '🗓️' : '📄'))}</span>
      <div style="min-width:0;flex:1"><div class="t">${esc(titleOf(d))}${d.favorite ? ' <span style="color:#f59e0b">★</span>' : ''}</div><div class="s">${snippet(d, q)}</div>${meta ? `<div class="m">${meta}</div>` : ''}</div></div>`;
  }
  function renderList() {
    const titles = { all: 'All docs', journals: 'Journals', favs: 'Favourites', tasks: 'Tasks', trash: 'Trash', folder: '📁 ' + S.arg, tag: '#' + S.arg };
    $('listTitle').textContent = titles[S.view] || 'Docs';
    $('jumpDate').hidden = S.view !== 'journals';
    $('emptyTrash').hidden = S.view !== 'trash' || !S.docs.some((d) => !live(d));
    $('doneWrap').hidden = S.view !== 'tasks';
    $('sort').hidden = ['journals', 'trash', 'tasks'].includes(S.view);
    if (S.view === 'tasks') return renderTasks();
    const l = listDocs();
    const empty = { trash: 'The trash is empty.', favs: 'Tap ☆ on a doc to keep it here.', journals: 'Press 🗓️ Today to start a journal.', tasks: '' }[S.view] || (S.filter ? 'Nothing matches.' : 'No docs yet.');
    $('docList').innerHTML = l.length ? l.map((d) => docItem(d, S.filter)).join('') : `<div class="wd-small wd-muted" style="padding:10px">${empty}</div>`;
    $('docList').querySelectorAll('[data-id]').forEach((el) => (el.onclick = () => open(S.docs.find((d) => d._id === el.dataset.id))));
  }
  function renderTasks() {
    const q = S.filter.toLowerCase();
    const groups = S.docs.filter(live).map((d) => ({ d, t: tasksOf(d).filter((t) => (S.showDone || !t.done) && t.text.trim() && (!q || t.text.toLowerCase().includes(q))) })).filter((g) => g.t.length);
    $('docList').innerHTML = groups.length ? groups.map(({ d, t }) => t.map((x) => `<div class="task-row ${x.done ? 'done' : ''}">
        <input type="checkbox" data-doc="${esc(d._id)}" data-line="${x.line}" ${x.done ? 'checked' : ''}>
        <div style="min-width:0"><span>${MD.inline(x.text)}</span><div class="from" data-open="${esc(d._id)}">${esc(d.icon || '📄')} ${esc(titleOf(d))}</div></div></div>`).join('')).join('')
      : `<div class="wd-small wd-muted" style="padding:10px">${S.showDone ? 'No to-dos yet.' : 'All done! 🎉'} Write <code>- [ ] something</code> in any doc.</div>`;
    $('docList').querySelectorAll('input[data-doc]').forEach((c) => (c.onchange = () => { toggleTask(S.docs.find((d) => d._id === c.dataset.doc), +c.dataset.line); setTimeout(renderTasks, 250); }));
    $('docList').querySelectorAll('[data-open]').forEach((c) => (c.onclick = () => open(S.docs.find((d) => d._id === c.dataset.open))));
  }

  // ------------------------------------------------------------------- doc
  function open(d) {
    if (!d) return;
    if (S.cur && S.cur !== d) { maybeRelink(); }
    S.cur = d;
    wd.kv.set('last', d._id);
    $('emptyDoc').style.display = 'none';
    $('docBody').style.display = 'flex';
    $('docTitle').value = d.title;
    $('editor').value = d.content;
    const trashed = !live(d);
    $('trashBanner').hidden = !trashed;
    $('editor').readOnly = $('docTitle').readOnly = trashed;
    $('toolbar').style.display = trashed || S.mode === 'read' ? 'none' : '';
    S.titleAtFocus = d.title;
    renderProps(); renderPreview(); renderPanel(); renderList();
    $('nt').classList.add('opened');
    if (!d.title && !trashed) $('docTitle').focus();
  }
  function showEmpty() {
    S.cur = null;
    $('emptyDoc').style.display = '';
    $('docBody').style.display = 'none';
    $('nt').classList.remove('opened');
    renderList();
  }
  function renderProps() {
    const d = S.cur;
    $('docIcon').textContent = d.icon || (d.journal ? '🗓️' : '📄');
    $('fav').textContent = d.favorite ? '★' : '☆';
    $('fav').classList.toggle('on', d.favorite);
    $('docFolder').value = d.folder;
    const inline = MD.inlineTags(d.content);
    $('tagChips').innerHTML = d.tags.map((t) => `<span class="chip">#${esc(t)}<button data-rm="${esc(t)}" title="Remove">×</button></span>`).join('') + inline.filter((t) => !d.tags.includes(t)).map((t) => `<span class="chip" title="Written in the text" style="opacity:.7">#${esc(t)}</span>`).join('');
    $('tagChips').querySelectorAll('[data-rm]').forEach((b) => (b.onclick = () => { save(d, { tags: d.tags.filter((t) => t !== b.dataset.rm) }); renderProps(); renderNav(); }));
    $('swatches').innerHTML = COLORS.map((c) => `<button data-c="${c}" class="${(d.color || '') === c ? 'on' : ''}" style="background:${c || 'transparent'};${c ? '' : 'border-color:var(--wd-glass-border)'}" title="${c ? 'Colour' : 'No colour'}"></button>`).join('');
    $('swatches').querySelectorAll('[data-c]').forEach((b) => (b.onclick = () => { save(d, { color: b.dataset.c }); renderProps(); renderList(); }));
    document.querySelectorAll('#modes [data-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === S.mode)));
    $('panes').className = 'panes ' + S.mode;
  }
  function renderPreview() {
    const d = S.cur;
    const { html } = MD.render(d.content);
    $('preview').innerHTML = (d.journal ? `<p class="wd-muted wd-small">${esc(dayTitle(d.journal))}</p>` : '') + (html || '<p class="wd-muted">Nothing here yet.</p>');
    $('preview').querySelectorAll('a.doclink').forEach((a) => { if (!findByTitle(a.dataset.doc)) a.classList.add('missing'); });
  }
  let panelTimer = 0;
  function renderPanel() {
    const d = S.cur;
    if (!d) return;
    const { headings } = MD.render(d.content);
    $('outline').innerHTML = headings.length ? headings.map((h) => `<a data-line="${h.line}" data-hid="${esc(h.id)}" style="padding-left:${(h.level - 1) * 12 + 6}px">${esc(h.text)}</a>`).join('') : '<div class="wd-small wd-muted">Add headings with # to see them here.</div>';
    $('outline').querySelectorAll('a').forEach((a) => (a.onclick = () => jumpTo(+a.dataset.line, a.dataset.hid)));
    const me = titleOf(d).toLowerCase();
    const back = S.docs.filter((x) => x !== d && live(x) && MD.links(x.content).some((l) => l.toLowerCase() === me));
    $('backlinks').innerHTML = back.length ? back.map((x) => {
      const line = x.content.split('\n').find((l) => l.toLowerCase().includes('[[' + me)) || '';
      return `<a data-id="${esc(x._id)}">${esc(x.icon || '📄')} ${esc(titleOf(x))}<small>${esc(plain(line).slice(0, 90))}</small></a>`;
    }).join('') : '<div class="wd-small wd-muted">No docs link here yet.</div>';
    const outs = [...new Set(MD.links(d.content))];
    $('outlinks').innerHTML = outs.length ? outs.map((t) => { const x = findByTitle(t); return `<a data-title="${esc(t)}" style="${x ? '' : 'opacity:.6'}">${esc(x?.icon || '📄')} ${esc(t)}${x ? '' : ' <small>not made yet</small>'}</a>`; }).join('') : '<div class="wd-small wd-muted">Type [[ to link a doc.</div>';
    $('backlinks').querySelectorAll('[data-id]').forEach((a) => (a.onclick = () => open(S.docs.find((x) => x._id === a.dataset.id))));
    $('outlinks').querySelectorAll('[data-title]').forEach((a) => (a.onclick = () => openLink(a.dataset.title)));
    const t = tasksOf(d), done = t.filter((x) => x.done).length;
    $('progress').innerHTML = t.length ? `<div class="progress"><div style="width:${(done / t.length) * 100}%"></div></div>${done} of ${t.length} done` : 'No to-dos yet';
    const words = (plain(d.content).match(/\S+/g) || []).length;
    $('info').innerHTML = [['Created', when(d.createdAt)], ['Edited', when(d.updatedAt)], ['Words', words], ['Characters', d.content.length], ['Reading', `${Math.max(1, Math.round(words / 220))} min`]].map(([k, v]) => `<div><span>${k}</span><b>${esc(v)}</b></div>`).join('');
  }
  function jumpTo(line, hid) {
    if (S.mode !== 'edit') { const el = $('preview').querySelector(`#${CSS.escape(hid)}`); el?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    if (S.mode !== 'read') {
      const ed = $('editor');
      const pos = ed.value.split('\n').slice(0, line).reduce((n, l) => n + l.length + 1, 0);
      ed.focus(); ed.setSelectionRange(pos, pos);
      const lh = parseFloat(getComputedStyle(ed).lineHeight) || 24;
      ed.scrollTop = Math.max(0, line * lh - 40);
    }
  }

  function onContentChange() {
    const d = S.cur;
    save(d, { content: $('editor').value }, 500);
    renderPreview();
    clearTimeout(panelTimer);
    panelTimer = setTimeout(() => { renderPanel(); renderProps(); renderList(); renderNav(); }, 600);
  }

  /** Ticks or unticks the to-do on a line. */
  function toggleTask(d, line) {
    const lines = d.content.split('\n');
    if (!/\[( |x|X)\]/.test(lines[line] || '')) return;
    lines[line] = lines[line].replace(/\[( |x|X)\]/, (m) => (m === '[ ]' ? '[x]' : '[ ]'));
    const content = lines.join('\n');
    if (d === S.cur) {
      const ed = $('editor'), s = ed.selectionStart, e = ed.selectionEnd, top = ed.scrollTop;
      ed.value = content; ed.setSelectionRange(s, e); ed.scrollTop = top;
    }
    save(d, { content });
    if (d === S.cur) { const top = $('preview').scrollTop; renderPreview(); $('preview').scrollTop = top; renderPanel(); }
    renderNav();
  }

  /** When a doc is renamed, links to its old title in other docs follow it. */
  function maybeRelink() {
    const d = S.cur, old = S.titleAtFocus;
    if (!d || old === null || !old.trim() || old === d.title || !d.title.trim()) { S.titleAtFocus = d ? d.title : null; return; }
    const re = new RegExp(`\\[\\[\\s*${reEsc(old.trim())}\\s*\\]\\]`, 'gi');
    let n = 0;
    for (const x of S.docs) {
      if (x === d || !re.test(x.content)) continue;
      re.lastIndex = 0;
      save(x, { content: x.content.replace(re, `[[${d.title.trim()}]]`) });
      n++;
    }
    if (n) wd.ui.toast(`Updated links in ${n} doc${n > 1 ? 's' : ''}`, 'ok');
    S.titleAtFocus = d.title;
  }

  async function openLink(title) {
    const t = title.trim();
    if (!t) return;
    const d = findByTitle(t);
    if (d) return open(d);
    const ok = await ask({ title: `Make “${t}”?`, text: 'No doc has this title yet.', ok: 'Create doc' });
    if (!ok) return;
    open(await create({ title: t, folder: S.cur?.folder || '' }));
    refresh();
  }

  async function openJournal(key) {
    let d = S.docs.find((x) => live(x) && x.journal === key);
    if (!d) d = await create({ journal: key, title: dayTitle(key), icon: '🗓️', content: JOURNAL_BODY });
    S.view = 'journals'; S.arg = '';
    renderNav();
    open(d);
  }

  async function newDoc(tpl = TEMPLATES[0]) {
    const fields = { title: typeof tpl.title === 'function' ? tpl.title() : tpl.title, content: tpl.content, icon: tpl.id === 'blank' ? '' : tpl.icon };
    if (S.view === 'folder') fields.folder = S.arg;
    if (S.view === 'tag') fields.tags = [S.arg];
    if (S.view === 'favs') fields.favorite = true;
    if (['trash', 'tasks', 'journals'].includes(S.view)) setView('all');
    const d = await create(fields);
    refresh();
    open(d);
    if (fields.title) { const ed = $('editor'); const p = fields.content.indexOf('[ ] ') >= 0 ? fields.content.indexOf('[ ] ') + 4 : fields.content.length; if (S.mode !== 'read') { ed.focus(); ed.setSelectionRange(p, p); } }
  }

  async function trash(d) {
    await save(d, { trashedAt: nowIso(), favorite: d.favorite });
    wd.ui.toast(`“${titleOf(d)}” moved to the trash`, 'ok');
    if (S.cur === d) showEmpty();
    refresh();
  }
  async function restore(d) {
    await save(d, { trashedAt: null });
    wd.ui.toast('Restored', 'ok');
    refresh();
    open(d);
  }
  async function destroy(d) {
    if (!(await ask({ title: `Delete “${titleOf(d)}” forever?`, text: 'This cannot be undone.', ok: 'Delete forever', danger: true }))) return;
    await col.remove(d._id);
    S.docs = S.docs.filter((x) => x !== d);
    if (S.cur === d) showEmpty();
    refresh();
  }
  async function duplicate(d) {
    const c = await create({ title: `${titleOf(d)} (copy)`, content: d.content, icon: d.icon, color: d.color, tags: [...d.tags], folder: d.folder });
    refresh(); open(c);
  }

  function refresh() { renderNav(); renderList(); if (S.cur) { renderProps(); renderPanel(); } }

  // ----------------------------------------------------------------- export
  const stripMd = (s) => s.replace(/^#{1,6}\s+/gm, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|\W)[*_]([^*_]+)[*_]/g, '$1$2').replace(/~~([^~]+)~~/g, '$1').replace(/==([^=]+)==/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/^\s*[-*+]\s+\[x\]\s+/gim, '☑ ').replace(/^\s*[-*+]\s+\[ \]\s+/gm, '☐ ').replace(/^\s*[-*+]\s+/gm, '• ').replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/!?\[([^\]]*)\]\(([^)]+)\)/g, '$1 ($2)').replace(/^>\s?\[!\w+\]\s*/gm, '').replace(/^>\s?/gm, '').replace(/^```.*$/gm, '');
  const asMarkdown = (d) => {
    const fm = ['---', `title: ${JSON.stringify(titleOf(d))}`];
    const tags = tagsOf(d);
    if (tags.length) fm.push(`tags: [${tags.map((t) => JSON.stringify(t)).join(', ')}]`);
    if (d.journal) fm.push(`journal: ${d.journal}`);
    fm.push(`created: ${d.createdAt}`, `updated: ${d.updatedAt}`, '---', '');
    return fm.join('\n') + `# ${titleOf(d)}\n\n${d.content}`;
  };
  const asHtml = (d) => `<!doctype html><html><head><meta charset="utf-8"><title>${esc(titleOf(d))}</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>
body{font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#1f2328}
code{background:#f0f0f0;padding:1px 5px;border-radius:5px}pre{background:#f6f8fa;padding:12px;border-radius:8px;overflow:auto}pre code{background:none}
blockquote{border-left:3px solid #ddd;margin:0;padding:2px 12px;color:#555}.callout{background:#eef5ff;border-radius:10px;padding:10px 14px;margin:.6em 0}
ul.tasks{list-style:none;padding-left:.3em}li.task.done>span{text-decoration:line-through;opacity:.6}table{border-collapse:collapse}th,td{border:1px solid #ddd;padding:5px 10px}
img{max-width:100%}mark{background:#fff3a3}a.tagref{text-decoration:none;background:#eef;padding:0 6px;border-radius:99px}</style></head>
<body><h1>${esc((d.icon ? d.icon + ' ' : '') + titleOf(d))}</h1>${MD.render(d.content).html.replace(/<input type="checkbox"/g, '<input type="checkbox" disabled')}</body></html>`;
  async function exportDoc(d, kind) {
    const name = safeName(titleOf(d));
    const out = kind === 'md' ? { name: name + '.md', text: asMarkdown(d) } : kind === 'txt' ? { name: name + '.txt', text: `${titleOf(d)}\n\n${stripMd(d.content)}` } : { name: name + '.html', text: asHtml(d) };
    try {
      const r = await wd.files.save(out);
      wd.ui.toast(`Saved ${r?.name || out.name} to Downloads › Toolkit`, 'ok');
    } catch (e) { wd.ui.toast('Could not save: ' + e.message, 'error'); }
  }
  async function exportAll() {
    if (!window.JSZip) return wd.ui.toast('ZIP support is not available.', 'error');
    const zip = new JSZip(), used = new Set();
    const l = S.docs.filter(live);
    for (const d of l) {
      const dir = d.journal ? 'Journals/' : d.folder ? safeName(d.folder) + '/' : '';
      let base = dir + safeName(d.journal || titleOf(d)), n = 2, p = base;
      while (used.has(p.toLowerCase())) p = `${base} (${n++})`;
      used.add(p.toLowerCase());
      zip.file(p + '.md', asMarkdown(d));
    }
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    try {
      const r = await wd.files.save({ name: `Notes ${dayKey()}.zip`, blob });
      wd.ui.toast(`Exported ${l.length} docs to ${r?.name || 'a ZIP'} in Downloads › Toolkit`, 'ok');
    } catch (e) { wd.ui.toast('Could not save: ' + e.message, 'error'); }
  }
  /** Turns a Markdown file into a doc: front matter and a leading # heading become the title and tags. */
  function parseImport(name, text) {
    let body = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n'), title = name.replace(/\.(md|markdown|txt)$/i, ''), tags = [], journal = '';
    const fm = /^---\n([\s\S]*?)\n---\n?/.exec(body);
    if (fm) {
      body = body.slice(fm[0].length);
      for (const l of fm[1].split('\n')) {
        const m = /^(\w+):\s*(.*)$/.exec(l);
        if (!m) continue;
        const v = m[2].trim();
        if (m[1] === 'title') title = v.replace(/^["']|["']$/g, '');
        if (m[1] === 'tags') tags = v.replace(/^\[|\]$/g, '').split(',').map((t) => t.trim().replace(/^["'#]|["']$/g, '').toLowerCase()).filter(Boolean);
        if (m[1] === 'journal' && /^\d{4}-\d{2}-\d{2}$/.test(v)) journal = v;
      }
    }
    const h = /^\s*#\s+(.+)\n*/.exec(body);
    if (h) { title = h[1].trim(); body = body.slice(h[0].length); }
    return { title, content: body, tags, journal, icon: journal ? '🗓️' : '' };
  }
  async function importFiles() {
    let files;
    try { files = await wd.files.pick({ multiple: true, extensions: ['md', 'markdown', 'txt'] }); } catch (e) { return wd.ui.toast(e.message, 'error'); }
    if (!files?.length) return;
    let n = 0, last = null;
    for (const f of files) {
      try {
        const text = await (await fetch(f.url)).text();
        last = await create(parseImport(f.name, text));
        n++;
      } catch (e) { wd.ui.toast(`Could not read ${f.name}: ${e.message}`, 'error'); }
    }
    if (n) { wd.ui.toast(`Imported ${n} doc${n > 1 ? 's' : ''}`, 'ok'); setView('all'); open(last); }
  }

  // ----------------------------------------------------------------- search
  function quickSearch() {
    dialog(`<input class="wd-input" id="qs" placeholder="Search docs, or type a title to make one…" autocomplete="off"><div class="results" id="qsRes"></div>`, (card, done) => {
      const inp = card.querySelector('#qs'), res = card.querySelector('#qsRes');
      let items = [], sel = 0;
      const draw = () => {
        const q = inp.value.trim().toLowerCase();
        const scored = S.docs.filter(live).map((d) => {
          const t = titleOf(d).toLowerCase();
          const s = !q ? 1 : t === q ? 100 : t.startsWith(q) ? 50 : t.includes(q) ? 30 : tagsOf(d).includes(q.replace(/^#/, '')) ? 20 : d.content.toLowerCase().includes(q) ? 10 : 0;
          return { d, s };
        }).filter((x) => x.s).sort((a, b) => b.s - a.s || b.d.updatedAt.localeCompare(a.d.updatedAt)).slice(0, 12);
        items = scored.map(({ d }) => ({ html: docItem(d, q), run: () => open(d) }));
        if (q && !findByTitle(inp.value)) items.push({ html: `<div class="di"><span class="ic">＋</span><div class="t">New doc “${esc(inp.value.trim())}”</div></div>`, run: async () => { open(await create({ title: inp.value.trim() })); refresh(); } });
        if (!q) items.unshift({ html: '<div class="di"><span class="ic">🗓️</span><div class="t">Today\'s journal</div></div>', run: () => openJournal(dayKey()) });
        sel = Math.min(sel, Math.max(0, items.length - 1));
        res.innerHTML = items.map((it, i) => `<div data-i="${i}" style="border-radius:12px;${i === sel ? 'background:rgba(var(--wd-accent-rgb),.12)' : ''}">${it.html}</div>`).join('') || '<div class="wd-small wd-muted">Nothing found.</div>';
        res.querySelectorAll('[data-i]').forEach((el) => (el.onclick = () => { done(); items[+el.dataset.i].run(); }));
      };
      inp.oninput = () => { sel = 0; draw(); };
      inp.onkeydown = (e) => {
        if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); draw(); e.preventDefault(); }
        if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
        if (e.key === 'Enter' && items[sel]) { done(); items[sel].run(); }
      };
      draw();
      inp.focus();
    });
  }

  // ----------------------------------------------------------------- editor
  const ed = $('editor');
  /** Replaces a range through the browser's editing commands so Ctrl+Z still works. */
  function replaceRange(start, end, text, caretFrom = null, caretTo = null) {
    ed.focus();
    ed.setSelectionRange(start, end);
    const ok = text ? document.execCommand('insertText', false, text) : document.execCommand('delete');
    if (!ok) { ed.setRangeText(text, start, end, 'end'); ed.dispatchEvent(new Event('input')); }
    if (caretFrom !== null) ed.setSelectionRange(start + caretFrom, start + (caretTo ?? caretFrom));
  }
  const lineBounds = (pos) => ({ start: ed.value.lastIndexOf('\n', pos - 1) + 1, end: ((i) => (i < 0 ? ed.value.length : i))(ed.value.indexOf('\n', pos)) });

  function wrap(before, after = before, placeholder = 'text') {
    const s = ed.selectionStart, e = ed.selectionEnd, sel = ed.value.slice(s, e);
    if (sel && ed.value.slice(s - before.length, s) === before && ed.value.slice(e, e + after.length) === after) {
      replaceRange(s - before.length, e + after.length, sel, 0, sel.length); return;
    }
    const inner = sel || placeholder;
    replaceRange(s, e, before + inner + after, before.length, before.length + inner.length);
  }
  const PREFIX = { h1: '# ', h2: '## ', h3: '### ', todo: '- [ ] ', bullet: '- ', numbered: '1. ', quote: '> ' };
  const anyPrefix = /^(\s*)(#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|>\s?)?/;
  function linePrefix(kind) {
    const s = ed.selectionStart, e = ed.selectionEnd;
    const from = lineBounds(s).start, to = lineBounds(e).end;
    const lines = ed.value.slice(from, to).split('\n');
    const want = PREFIX[kind];
    const allHave = lines.every((l) => l.replace(/^\s*/, '').startsWith(kind === 'numbered' ? '' : want) && (kind !== 'numbered' || /^\s*\d+[.)]\s/.test(l)));
    let n = 1;
    const out = lines.map((l) => {
      const m = anyPrefix.exec(l);
      const rest = l.slice(m[0].length);
      if (allHave) return m[1] + rest;
      return m[1] + (kind === 'numbered' ? `${n++}. ` : want) + rest;
    }).join('\n');
    replaceRange(from, to, out, out.length);
  }
  const FMT = {
    bold: () => wrap('**'), italic: () => wrap('_'), strike: () => wrap('~~'), mark: () => wrap('=='), code: () => wrap('`', '`', 'code'),
    link: () => { const s = ed.selectionStart, e = ed.selectionEnd, t = ed.value.slice(s, e) || 'link'; replaceRange(s, e, `[${t}](https://)`, t.length + 3, t.length + 11); },
    doclink: () => { const s = ed.selectionStart, e = ed.selectionEnd, t = ed.value.slice(s, e); if (t) replaceRange(s, e, `[[${t}]]`, t.length + 4); else { replaceRange(s, e, '[['); autoComplete(); } },
    slash: () => { const s = ed.selectionStart, { start } = lineBounds(s); const pre = ed.value.slice(start, s).trim() ? '\n/' : '/'; replaceRange(s, ed.selectionEnd, pre); autoComplete(); },
  };
  for (const k of Object.keys(PREFIX)) FMT[k] = () => linePrefix(k);

  const BLOCKS = [
    { k: 'text', icon: '¶', label: 'Text', ins: '' },
    { k: 'h1', icon: 'H1', label: 'Heading 1', ins: '# ' },
    { k: 'h2', icon: 'H2', label: 'Heading 2', ins: '## ' },
    { k: 'h3', icon: 'H3', label: 'Heading 3', ins: '### ' },
    { k: 'todo', icon: '☑', label: 'To-do', ins: '- [ ] ' },
    { k: 'bullet', icon: '•', label: 'Bulleted list', ins: '- ' },
    { k: 'numbered', icon: '1.', label: 'Numbered list', ins: '1. ' },
    { k: 'quote', icon: '❝', label: 'Quote', ins: '> ' },
    { k: 'note', icon: 'ℹ️', label: 'Callout – note', ins: '> [!note] Note\n> ' },
    { k: 'tip', icon: '💡', label: 'Callout – tip', ins: '> [!tip] Tip\n> ' },
    { k: 'warning', icon: '⚠️', label: 'Callout – warning', ins: '> [!warning] Warning\n> ' },
    { k: 'code', icon: '</>', label: 'Code block', ins: '```\n\u0001\n```\n' },
    { k: 'table', icon: '▦', label: 'Table', ins: '| Column | Column |\n| --- | --- |\n| \u0001 | |\n' },
    { k: 'divider', icon: '—', label: 'Divider', ins: '---\n' },
    { k: 'link', icon: '📄', label: 'Link to a doc', ins: '[[' , then: true },
    { k: 'image', icon: '🖼', label: 'Image from the web', ins: '![](https://\u0001)' },
    { k: 'date', icon: '📅', label: 'Today\'s date', ins: () => new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) },
    { k: 'time', icon: '🕒', label: 'Time now', ins: () => new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) },
  ];

  /** Opens the slash menu or the [[ doc picker if the text before the caret asks for one. */
  function autoComplete() {
    if (ed.readOnly) return;
    const pos = ed.selectionStart;
    if (pos !== ed.selectionEnd) return closePop();
    const { start } = lineBounds(pos);
    const before = ed.value.slice(start, pos);
    const slash = /(^\s*|\s)\/([\w-]*)$/.exec(before);
    const link = /\[\[([^\]\n]*)$/.exec(before);
    if (link) {
      const q = link[1].toLowerCase(), from = pos - link[1].length - 2;
      const docs = S.docs.filter((d) => live(d) && d !== S.cur && titleOf(d).toLowerCase().includes(q)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8);
      const items = docs.map((d) => ({ icon: d.icon || '📄', label: titleOf(d), run: () => insertLink(from, titleOf(d)) }));
      if (link[1].trim() && !findByTitle(link[1])) items.push({ icon: '＋', label: `New doc “${link[1].trim()}”`, hint: 'link', run: () => insertLink(from, link[1].trim()) });
      return showAt(items);
    }
    if (slash) {
      const q = slash[2].toLowerCase(), from = pos - slash[2].length - 1;
      const items = BLOCKS.filter((b) => !q || b.label.toLowerCase().includes(q) || b.k.startsWith(q)).map((b) => ({ icon: b.icon, label: b.label, run: () => insertBlock(from, b) }));
      return showAt(items, from);
    }
    closePop();
  }
  function insertLink(from, title) {
    const end = ed.value.slice(ed.selectionStart, ed.selectionStart + 2) === ']]' ? ed.selectionStart + 2 : ed.selectionStart;
    replaceRange(from, end, `[[${title}]]`, title.length + 4);
  }
  function insertBlock(from, b) {
    let text = typeof b.ins === 'function' ? b.ins() : b.ins;
    const pos = ed.selectionStart;
    const { start } = lineBounds(from);
    // Block-level inserts at the start of a line replace any list/heading marker already there.
    const lineStart = ed.value.slice(start, from).trim() === '' && !['date', 'time', 'link', 'image'].includes(b.k);
    const s = lineStart ? start : from;
    const caret = text.indexOf('\u0001');
    text = text.replace('\u0001', '');
    replaceRange(s, pos, text, caret >= 0 ? caret : text.length);
    if (b.then) autoComplete();
  }
  /** Places the menu under the caret. */
  function showAt(items, keyFrom) {
    if (!items.length) return closePop();
    const r = caretXY();
    menu({ x: r.x, y: r.y }, items, { keys: true });
  }
  function caretXY() {
    const m = $('mirror'), cs = getComputedStyle(ed);
    for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderLeftWidth', 'boxSizing', 'tabSize']) m.style[p] = cs[p];
    m.style.width = ed.clientWidth + 'px';
    m.textContent = ed.value.slice(0, ed.selectionStart);
    const span = document.createElement('span');
    span.textContent = '​';
    m.appendChild(span);
    const er = ed.getBoundingClientRect();
    return { x: er.left + span.offsetLeft - ed.scrollLeft, y: er.top + span.offsetTop - ed.scrollTop + (parseFloat(cs.lineHeight) || 22) + 2 };
  }

  ed.addEventListener('input', () => { onContentChange(); autoComplete(); });
  ed.addEventListener('click', () => { if (popState?.keys) autoComplete(); });
  ed.addEventListener('blur', () => setTimeout(() => { if (popState?.keys && document.activeElement !== ed) closePop(); }, 150));
  ed.addEventListener('keydown', (e) => {
    if (popState?.keys && !$('pop').hidden) {
      const p = popState;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { p.sel = (p.sel + (e.key === 'ArrowDown' ? 1 : -1) + p.items.length) % p.items.length; drawPop(); $('pop').querySelector('.on')?.scrollIntoView({ block: 'nearest' }); e.preventDefault(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { const it = p.items[p.sel]; closePop(); it?.run(); e.preventDefault(); return; }
      if (e.key === 'Escape') { closePop(); e.preventDefault(); e.stopPropagation(); return; }
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'i')) { e.preventDefault(); FMT[e.key === 'b' ? 'bold' : 'italic'](); return; }
    if (mod && e.key === 'Enter') {
      e.preventDefault();
      const n = ed.value.slice(0, ed.selectionStart).split('\n').length - 1;
      toggleTask(S.cur, n);
      return;
    }
    if (e.key === 'Tab' && !mod) {
      const { start, end } = lineBounds(ed.selectionStart);
      const line = ed.value.slice(start, end);
      if (/^\s*([-*+]|\d+[.)])\s/.test(line) || ed.selectionStart !== ed.selectionEnd) {
        e.preventDefault();
        const from = start, to = lineBounds(ed.selectionEnd).end;
        const lines = ed.value.slice(from, to).split('\n');
        const out = lines.map((l) => (e.shiftKey ? l.replace(/^ {1,2}|^\t/, '') : '  ' + l)).join('\n');
        const caret = ed.selectionStart + (e.shiftKey ? out.length - (to - from) : 2);
        replaceRange(from, to, out);
        if (lines.length === 1) ed.setSelectionRange(Math.max(from, caret), Math.max(from, caret));
      } else if (!e.shiftKey) { e.preventDefault(); replaceRange(ed.selectionStart, ed.selectionEnd, '  '); }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !mod && ed.selectionStart === ed.selectionEnd) {
      // Keep lists going; an empty item ends the list.
      const pos = ed.selectionStart, { start } = lineBounds(pos);
      const before = ed.value.slice(start, pos);
      const m = /^(\s*(?:>\s?)*)(\s*)([-*+]\s+\[[ xX]\]\s+|[-*+]\s+|(\d+)([.)])\s+|>\s?)(.*)$/.exec(before);
      if (!m) return;
      e.preventDefault();
      if (!m[6].trim() && pos === lineBounds(pos).end) { replaceRange(start, pos, m[1] + m[2]); return; }
      let marker = m[3];
      if (/\[[ xX]\]/.test(marker)) marker = marker.replace(/\[[xX]\]/, '[ ]');
      if (m[4]) marker = `${+m[4] + 1}${m[5]} `;
      replaceRange(pos, pos, '\n' + m[1] + m[2] + marker);
    }
  });

  // ------------------------------------------------------------------ wiring
  function setMode(m) {
    S.mode = m; wd.kv.set('mode', m);
    if (S.cur) { renderProps(); $('toolbar').style.display = !live(S.cur) || m === 'read' ? 'none' : ''; }
  }
  document.querySelectorAll('#modes [data-mode]').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  document.querySelectorAll('#toolbar [data-fmt]').forEach((b) => { b.onmousedown = (e) => e.preventDefault(); b.onclick = () => FMT[b.dataset.fmt](); });

  $('docTitle').addEventListener('focus', () => (S.titleAtFocus = S.cur?.title ?? null));
  $('docTitle').addEventListener('input', () => {
    save(S.cur, { title: $('docTitle').value }, 500);
    clearTimeout(panelTimer);
    panelTimer = setTimeout(() => renderList(), 400);
  });
  $('docTitle').addEventListener('change', () => { maybeRelink(); refresh(); });
  $('docTitle').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (S.mode !== 'read') { ed.focus(); ed.setSelectionRange(0, 0); } } });

  $('fav').onclick = () => { save(S.cur, { favorite: !S.cur.favorite }); renderProps(); renderNav(); renderList(); };
  $('docFolder').onchange = async () => {
    let v = $('docFolder').value;
    if (v === '__new') {
      v = await ask({ title: 'New folder', input: '', placeholder: 'Folder name', ok: 'Create' });
      if (!v) { $('docFolder').value = S.cur.folder; return; }
      if (!S.folders.includes(v)) { S.folders.push(v); await wd.kv.set('folders', S.folders); }
    }
    save(S.cur, { folder: v }); refresh();
  };
  $('tagInput').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ',') return;
    e.preventDefault();
    const t = $('tagInput').value.trim().replace(/^#/, '').toLowerCase().replace(/\s+/g, '-');
    $('tagInput').value = '';
    if (!t || S.cur.tags.includes(t)) return;
    save(S.cur, { tags: [...S.cur.tags, t] }); renderProps(); renderNav(); renderList();
  });
  $('docIcon').onclick = () => {
    menu($('docIcon'), [], {
      html: `<div class="emojis">${ICONS.map((i) => `<button data-e="${i}">${i}</button>`).join('')}</div><button data-e="">✕ No icon</button>`,
      bind: (pop) => pop.querySelectorAll('[data-e]').forEach((b) => (b.onclick = () => { closePop(); save(S.cur, { icon: b.dataset.e }); renderProps(); renderList(); })),
    });
  };
  $('docMenu').onclick = () => {
    const d = S.cur;
    menu($('docMenu'), live(d) ? [
      { icon: '⧉', label: 'Duplicate', run: () => duplicate(d) },
      { icon: '⬇', label: 'Export as Markdown (.md)', run: () => exportDoc(d, 'md') },
      { icon: '⬇', label: 'Export as web page (.html)', run: () => exportDoc(d, 'html') },
      { icon: '⬇', label: 'Export as plain text (.txt)', run: () => exportDoc(d, 'txt') },
      { icon: '📋', label: 'Copy as Markdown', run: async () => { await navigator.clipboard.writeText(d.content); wd.ui.toast('Copied', 'ok'); } },
      { icon: '🗑', label: 'Move to trash', danger: true, run: () => trash(d) },
    ] : [{ icon: '↩', label: 'Restore', run: () => restore(d) }, { icon: '🗑', label: 'Delete forever', danger: true, run: () => destroy(d) }]);
  };
  $('restore').onclick = () => restore(S.cur);
  $('destroy').onclick = () => destroy(S.cur);
  $('emptyTrash').onclick = async () => {
    const l = S.docs.filter((d) => !live(d));
    if (!(await ask({ title: `Delete ${l.length} doc${l.length > 1 ? 's' : ''} forever?`, text: 'Everything in the trash will be gone for good.', ok: 'Empty trash', danger: true }))) return;
    for (const d of l) await col.remove(d._id);
    S.docs = S.docs.filter(live);
    if (S.cur && !S.docs.includes(S.cur)) showEmpty();
    refresh();
  };
  $('panelBtn').onclick = async () => {
    if (innerWidth <= 1150) { $('nt').classList.toggle('showpanel'); return; }
    S.panel = !S.panel; $('nt').classList.toggle('nopanel', !S.panel); wd.kv.set('panel', S.panel);
  };
  $('back').onclick = () => { $('nt').classList.remove('opened'); renderList(); };

  $('preview').addEventListener('change', (e) => { if (e.target.matches('input[data-line]')) toggleTask(S.cur, +e.target.dataset.line); });
  $('preview').addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    e.preventDefault();
    if (a.classList.contains('doclink')) openLink(a.dataset.doc);
    else if (a.classList.contains('tagref')) setView('tag', a.dataset.tag);
    else if (/^https?:/i.test(a.getAttribute('href'))) wd.openUrl(a.getAttribute('href'));
  });
  $('preview').addEventListener('dblclick', (e) => {
    // Double-click a paragraph in read mode to edit there.
    if (S.mode !== 'read' || !live(S.cur) || e.target.closest('a,input')) return;
    setMode('split');
  });

  $('newDoc').onclick = () => newDoc();
  $('emptyNew').onclick = () => newDoc();
  $('emptyToday').onclick = () => openJournal(dayKey());
  $('newMenu').onclick = () => menu($('newMenu'), [
    ...TEMPLATES.map((t) => ({ icon: t.icon, label: t.name, run: () => newDoc(t) })),
    { icon: '🗓️', label: 'Today\'s journal', run: () => openJournal(dayKey()) },
  ]);
  $('moreMenu').onclick = () => menu($('moreMenu'), [
    { icon: '⬆', label: 'Import Markdown or text files…', run: importFiles },
    { icon: '🗜', label: 'Export all docs (.zip of Markdown)', run: exportAll },
    { icon: '📘', label: 'Open the getting-started guide', run: async () => { let g = findByTitle('Getting started'); if (!g) { g = await create({ title: 'Getting started', icon: '👋', content: GUIDE }); refresh(); } open(g); } },
  ]);
  $('searchBtn').onclick = quickSearch;
  $('filter').oninput = () => { S.filter = $('filter').value.trim(); renderList(); };
  $('sort').onchange = () => { S.sort = $('sort').value; wd.kv.set('sort', S.sort); renderList(); };
  $('showDone').onchange = () => { S.showDone = $('showDone').checked; renderTasks(); };
  $('jumpDate').onchange = () => { if ($('jumpDate').value) openJournal($('jumpDate').value); };

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); quickSearch(); }
    else if (mod && e.key.toLowerCase() === 'e' && S.cur) { e.preventDefault(); setMode({ edit: 'split', split: 'read', read: 'edit' }[S.mode]); }
    else if (mod && e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newDoc(); }
    else if (e.key === 'Escape' && !$('pop').hidden) closePop();
  });
  addEventListener('beforeunload', () => { flush(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

  // -------------------------------------------------------------------- init
  async function init() {
    const [docs, folders, sort, mode, panel, last, seeded] = await Promise.all([
      col.find(null, { sort: '-updatedAt' }), wd.kv.get('folders', []), wd.kv.get('sort', '-updatedAt'), wd.kv.get('mode', null), wd.kv.get('panel', true), wd.kv.get('last', null), wd.kv.get('seeded', false),
    ]);
    S.docs = docs.map(norm);
    S.folders = Array.isArray(folders) ? folders : [];
    S.sort = sort; $('sort').value = sort;
    if (mode) S.mode = mode;
    S.panel = panel !== false; $('nt').classList.toggle('nopanel', !S.panel);
    // The old built-in sample note becomes the new guide (only if the user never changed it).
    const old = S.docs.find((d) => d.title === 'Welcome to WebDeck Notes' && d.content.includes('Hello from WebDeck'));
    if (old) await save(old, { title: 'Getting started', icon: '👋', content: GUIDE });
    if (!seeded) {
      if (!S.docs.length) await create({ title: 'Getting started', icon: '👋', content: GUIDE });
      await wd.kv.set('seeded', true);
    }
    refresh();
    const d = S.docs.find((x) => x._id === last) || S.docs.find(live);
    if (d && innerWidth > 800) open(d); else showEmpty();
    window.__notes = { S, open, toggleTask, parseImport, openJournal };
  }
  init().catch((e) => wd.ui.toast('Notes could not start: ' + e.message, 'error'));
})();
