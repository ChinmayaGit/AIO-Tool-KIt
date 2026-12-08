// Device Chat. Messaging features follow Element (github.com/element-hq/element-web):
// replies, reactions, edits, deletes, pins, read receipts, typing, attachments, search,
// forwarding, formatting. The code is our own and runs over Device Link.
//
// Channels:  chat      → messages {mid, text, reply?, file?, fwd?}  (older versions read only {text})
//            chat_ev   → {k: react|edit|del|pin, mid, …}           (no notification)
//            chat_live → {k: typing|read}                           (cleared regularly)
(() => {
  'use strict';
  const wd = window.webdeck;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);
  const { setup, icon } = window.LinkKit;
  const db = wd.db.collection('msgs');

  const EMOJI = '👍 ❤️ 😂 😮 😢 🙏 🎉 🔥 👀 ✅ 👏 😊 😍 🤔 😅 🙌 💯 👌 😎 🤝 🥳 😴 🤯 😡 👎 💡 📌 ⭐ 🚀 ☕ 🍕 🎵 🙈 😇 🤗 😬 🫡 ❌ ⚡ 🌟'.split(' ');
  const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
  const IMG = /\.(png|jpe?g|gif|webp|bmp|avif|heic)$/i;
  const S = {
    peers: [], peer: null, msgs: [], seen: new Set(), cursor: 0, typing: {}, theirRead: {}, myRead: {}, readSent: {},
    reply: null, edit: null, pending: [], q: '', hits: [], hit: -1, pinIdx: 0, files: [], urls: new Map(), onlineBefore: {}, peerKey: '',
  };
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  const atMs = (x) => (typeof x === 'number' ? x : Date.parse(x) || Date.now());
  const peerOf = (id) => S.peers.find((p) => p.id === id);
  const thread = (peer = S.peer) => S.msgs.filter((m) => m.peer === peer).sort((a, b) => a.at - b.at);
  const find = (peer, mid) => S.msgs.find((m) => m.peer === peer && m.mid === mid);
  const size = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n > 1024 ? Math.round(n / 1024) + ' KB' : (n || 0) + ' B');
  const snippet = (m) => (m.deleted ? 'Message deleted' : m.text ? m.text.replace(/\s+/g, ' ').slice(0, 90) : m.file ? '📎 ' + m.file.name : '');
  const isImg = (f) => f && (/^image\//.test(f.type || '') || IMG.test(f.name || ''));

  // ---------------------------------------------------------------- storage
  async function insert(doc) { const d = await db.insert(doc); S.msgs.push(d); return d; }
  async function upd(d, patch) { Object.assign(d, patch); const { _id, ...rest } = d; await db.update(_id, rest); }
  let kvTimer = 0;
  function saveState() {
    clearTimeout(kvTimer);
    kvTimer = setTimeout(() => wd.kv.set('state', { cursor: S.cursor, seen: [...S.seen].slice(-800), theirRead: S.theirRead, myRead: S.myRead, readSent: S.readSent }), 400);
  }

  /** Finds where a file from a peer was saved (the receiver may rename it "name (2).ext"). */
  function resolveFile(peer, name, at) {
    const stem = name.replace(/(\.[^.]+)?$/, ''), ext = (/\.[^.]+$/.exec(name) || [''])[0];
    const re = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\(\\d+\\))?${ext.replace('.', '\\.')}$`);
    const c = S.files.filter((f) => f.peer === peer && re.test(f.name) && f.at <= at + 60000).sort((a, b) => b.at - a.at)[0];
    return c ? c.path : null;
  }

  // ----------------------------------------------------------------- ingest
  async function handle(m) {
    const p = m.payload || {}, peer = m.peerId, at = atMs(m.at), mine = !!m.outgoing;
    switch (m.channel) {
      case 'files':
        if (!mine) {
          S.files.push({ peer, name: p.name, path: p.path, at });
          // A file message may have arrived before we saw the file.
          for (const d of S.msgs) if (d.peer === peer && !d.out && d.file && !d.file.path) { const path = resolveFile(peer, d.file.name, d.at); if (path) await upd(d, { file: { ...d.file, path } }); }
        }
        return true;
      case 'chat': {
        const mid = p.mid || m.id;
        const ex = find(peer, mid);
        if (ex) { if (mine && ex.status !== 'sent') { await upd(ex, { status: 'sent', error: '' }); return true; } return false; }
        const file = p.file ? { name: p.file.name, size: p.file.size, type: p.file.type || '' } : null;
        const text = file && p.text === `📎 ${file.name}` ? '' : p.text || '';
        if (file && !mine) file.path = resolveFile(peer, file.name, at);
        await insert({ mid, peer, out: mine, text, at, reply: p.reply || null, fwd: !!p.fwd, file, reactions: {}, status: mine ? 'sent' : '' });
        if (!mine) delete S.typing[peer];
        return true;
      }
      case 'chat_ev':
        return applyEv(peer, p, mine);
      case 'chat_live':
        if (mine) return false;
        if (p.k === 'typing') { S.typing[peer] = Date.now() + 6000; return true; }
        if (p.k === 'read') {
          const d = find(peer, p.mid);
          if (d && d.at > (S.theirRead[peer] || 0)) { S.theirRead[peer] = d.at; saveState(); return true; }
        }
        return false;
      default:
        return false;
    }
  }
  async function applyEv(peer, p, mine) {
    const d = find(peer, p.mid);
    if (!d) return false;
    if (p.k === 'react') {
      const r = { ...(d.reactions || {}) }, who = mine ? 'me' : 'them';
      const set = new Set(r[p.emoji] || []);
      p.on ? set.add(who) : set.delete(who);
      if (set.size) r[p.emoji] = [...set]; else delete r[p.emoji];
      await upd(d, { reactions: r });
    } else if (p.k === 'edit' && d.out === mine && !d.deleted) await upd(d, { text: p.text, edited: true });
    else if (p.k === 'del' && d.out === mine) await upd(d, { deleted: true, text: '', file: null, reactions: {}, pinned: false });
    else if (p.k === 'pin') await upd(d, { pinned: !!p.on });
    else return false;
    return true;
  }
  let ingesting = false;
  async function ingest() {
    if (ingesting) return false;
    ingesting = true;
    try {
      const all = (await wd.link.inbox({ since: Math.max(0, S.cursor - 15000) })).sort((a, b) => atMs(a.at) - atMs(b.at));
      let changed = false, live = 0;
      for (const m of all) {
        if (m.channel === 'chat_live') live++;
        if (S.seen.has(m.id)) continue;
        S.seen.add(m.id);
        S.cursor = Math.max(S.cursor, atMs(m.at));
        if (await handle(m)) changed = true;
      }
      if (changed) saveState();
      // Typing and read notes are only useful for a moment; keep the shared inbox small.
      if (live > 60) wd.link.clearInbox('chat_live').catch(() => {});
      return changed;
    } catch (_) { return false; } finally { ingesting = false; }
  }

  // ---------------------------------------------------------------- sending
  async function deliver(d) {
    const peer = d.peer;
    await upd(d, { status: 'sending', error: '' });
    renderThread();
    try {
      if (d.file && d.file.path && !d.file.sent) { await wd.link.sendFile(peer, d.file.path); await upd(d, { file: { ...d.file, sent: true } }); }
      const payload = { mid: d.mid, text: d.text || (d.file ? `📎 ${d.file.name}` : '') };
      if (d.reply) payload.reply = d.reply;
      if (d.fwd) payload.fwd = true;
      if (d.file) payload.file = { name: d.file.name, size: d.file.size, type: d.file.type || '' };
      await wd.link.send(peer, 'chat', payload);
      await upd(d, { status: 'sent' });
    } catch (e) {
      await upd(d, { status: 'failed', error: e.message || 'Not sent' });
    }
    renderThread(); renderRooms();
  }
  async function sendOne({ text = '', file = null, reply = null, fwd = false, peer = S.peer }) {
    const d = await insert({ mid: uid(), peer, out: true, text, at: Date.now(), reply, fwd, file, reactions: {}, status: 'sending' });
    stick = true;
    await deliver(d);
  }
  async function sendEv(d, payload) {
    try {
      await wd.link.send(d.peer, 'chat_ev', { mid: d.mid, ...payload });
      await applyEv(d.peer, { mid: d.mid, ...payload }, true);
      renderThread(); renderRooms();
    } catch (e) { wd.ui.toast(`Not sent: ${e.message}`, 'error'); }
  }
  async function submit() {
    const text = $('text').value.replace(/\s+$/, '');
    if (S.edit) {
      const d = S.edit;
      clearCtx();
      $('text').value = ''; autosize();
      if (text.trim() && text !== d.text) await sendEv(d, { k: 'edit', text });
      return;
    }
    const files = S.pending.splice(0);
    if (!text.trim() && !files.length) return;
    const reply = S.reply ? { mid: S.reply.mid, text: snippet(S.reply) } : null;
    clearCtx(); renderPending();
    $('text').value = ''; autosize();
    for (const f of files) await sendOne({ file: { name: f.name, size: f.size, type: f.type || '', path: f.path }, reply: text.trim() ? null : reply });
    if (text.trim()) await sendOne({ text, reply });
  }

  // ------------------------------------------------------------- read/typing
  let lastTyping = 0;
  function typingPing() {
    if (!S.peer || !$('text').value.trim() || Date.now() - lastTyping < 3500 || !peerOf(S.peer)?.online) return;
    lastTyping = Date.now();
    wd.link.send(S.peer, 'chat_live', { k: 'typing' }).catch(() => {});
  }
  function markRead() {
    if (!S.peer || document.hidden || $('chat').hidden || (innerWidth <= 760 && !$('chat').classList.contains('open'))) return;
    const last = thread().filter((m) => !m.out).pop();
    if (!last) return;
    if ((S.myRead[S.peer] || 0) < last.at) { S.myRead[S.peer] = last.at; saveState(); renderRooms(); }
    if (S.readSent[S.peer] !== last.mid && peerOf(S.peer)?.online) {
      const peer = S.peer;
      wd.link.send(peer, 'chat_live', { k: 'read', mid: last.mid }).then(() => { S.readSent[peer] = last.mid; saveState(); }).catch(() => {});
    }
  }

  // ----------------------------------------------------------------- render
  const fmtInline = (s) => s
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?]|$)/g, '$1<i>$2</i>')
    .replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
    .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="#" data-url="$1">$1</a>');
  function fmt(text) {
    const parts = esc(text).split(/```(?:[\w+-]*\n)?([\s\S]*?)```/);
    return parts.map((p, i) => (i % 2 ? `<pre>${p.replace(/\n$/, '')}</pre>` : fmtInline(p))).join('');
  }
  const emojiOnly = (t) => t && t.length <= 12 && /^(\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u.test(t) && !/\d/.test(t);
  const dayLabel = (t) => {
    const d = new Date(t), today = new Date(); today.setHours(0, 0, 0, 0);
    const diff = Math.round((today - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
    return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: diff < 7 ? 'long' : undefined, day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  };

  function renderRooms() {
    const rows = S.peers.map((p) => {
      const t = thread(p.id), last = t.filter((m) => !m.deleted).pop();
      const unread = t.filter((m) => !m.out && m.at > (S.myRead[p.id] || 0)).length;
      return { p, last, unread, at: last ? last.at : 0 };
    }).sort((a, b) => b.at - a.at || a.p.name.localeCompare(b.p.name));
    $('rooms').innerHTML = rows.map(({ p, last, unread }) => `<div class="room ${p.id === S.peer ? 'on' : ''}" data-peer="${esc(p.id)}">
      <div class="av">${icon(p.platform)}<i class="dot ${p.online ? 'on' : ''}"></i></div>
      <div style="min-width:0;flex:1"><div class="nm">${esc(p.name)}</div><div class="pv">${S.typing[p.id] > Date.now() ? '<i>typing…</i>' : last ? (last.out ? 'You: ' : '') + esc(snippet(last)) : p.online ? 'Online' : 'Offline'}</div></div>
      ${unread && p.id !== S.peer ? `<span class="badge">${unread}</span>` : last ? `<span class="wd-small wd-muted">${new Date(last.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>` : ''}</div>`).join('');
  }

  let stick = true;
  function renderThread() {
    const p = peerOf(S.peer);
    if (!p) return;
    $('tAv').innerHTML = `${icon(p.platform)}<i class="dot ${p.online ? 'on' : ''}"></i>`;
    $('tName').textContent = p.name;
    const typing = S.typing[p.id] > Date.now();
    $('tStatus').textContent = typing ? 'typing…' : p.online ? 'Online' : 'Offline · messages send when it is back';
    $('tStatus').className = 'st' + (typing ? ' typing' : '');
    $('typing').textContent = typing ? `${p.name} is typing…` : '';
    const t = thread();
    const box = $('msgs');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    const top = box.scrollTop;
    let html = '', prev = null;
    const theirRead = S.theirRead[p.id] || 0;
    const hits = new Set(S.hits.map((m) => m.mid));
    for (const m of t) {
      if (!prev || dayLabel(prev.at) !== dayLabel(m.at)) html += `<div class="day">${dayLabel(m.at)}</div>`;
      const gap = !prev || prev.out !== m.out || m.at - prev.at > 300000;
      const q = m.reply && (find(p.id, m.reply.mid) || m.reply);
      const quote = m.reply ? `<span class="quote" data-jump="${esc(m.reply.mid)}">${q.out === undefined ? '' : q.out ? 'You: ' : esc(p.name) + ': '}${esc(q.mid && q.deleted ? 'Message deleted' : snippet(q) || m.reply.text || '')}</span>` : '';
      let body;
      if (m.deleted) body = `<div class="b deleted">🗑 Message deleted</div>`;
      else {
        let file = '';
        if (m.file) {
          if (isImg(m.file) && m.file.path) file = `<img class="att" data-path="${esc(m.file.path)}" alt="${esc(m.file.name)}">`;
          else file = `<div class="file"><span class="ic">${isImg(m.file) ? '🖼' : '📄'}</span><div style="min-width:0"><div class="wd-ellipsis"><b>${esc(m.file.name)}</b></div><div class="wd-small" style="opacity:.75">${size(m.file.size)}${m.file.path ? '' : m.out ? '' : ' · waiting for the file…'}</div></div>${m.file.path ? `<button class="wd-btn wd-btn-sm" data-openf="${esc(m.mid)}">Open</button>` : ''}</div>`;
        }
        const big = !m.file && !m.reply && emojiOnly(m.text);
        body = `<div class="b" ${big ? 'style="font-size:34px;background:none;padding:0 4px"' : ''}>${m.fwd ? '<span class="fwd">↪ Forwarded</span>' : ''}${quote}${file}${m.text ? fmt(m.text) : ''}</div>`;
      }
      const react = Object.entries(m.reactions || {}).map(([e, who]) => `<button data-react="${esc(e)}" class="${who.includes('me') ? 'mine' : ''}" title="${who.map((w) => (w === 'me' ? 'You' : esc(p.name))).join(', ')}">${e} ${who.length > 1 ? who.length : ''}</button>`).join('');
      const tick = !m.out ? '' : m.status === 'failed' ? `<span class="fail" data-retry="${esc(m.mid)}" title="${esc(m.error || '')}">⚠ Not sent · tap to retry</span>` : m.status === 'sending' ? '<span>🕓</span>' : m.at <= theirRead ? '<span class="tick" title="Read">✓✓</span>' : '<span class="tick" title="Delivered" style="opacity:.6">✓</span>';
      const acts = m.deleted ? '' : `<div class="acts">${QUICK.slice(0, 3).map((e) => `<button data-qr="${e}" title="React ${e}">${e}</button>`).join('')}<button data-act="react" title="React">😊</button><button data-act="reply" title="Reply">↩</button>${m.out && m.text && !m.file ? '<button data-act="edit" title="Edit">✎</button>' : ''}<button data-act="more" title="More">⋯</button></div>`;
      html += `<div class="m ${m.out ? 'out' : 'in'} ${gap ? 'gap' : ''} ${hits.has(m.mid) ? 'hit' : ''}" data-mid="${esc(m.mid)}">${acts}${body}
        ${react ? `<div class="reacts">${react}</div>` : ''}
        <div class="meta">${m.pinned ? '📌' : ''}${new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${m.edited && !m.deleted ? ' · edited' : ''} ${tick}</div></div>`;
      prev = m;
    }
    box.innerHTML = html || `<div class="wd-muted" style="margin:auto;text-align:center">No messages yet.<br>Say hi 👋</div>`;
    box.querySelectorAll('img[data-path]').forEach(async (img) => {
      const path = img.dataset.path;
      try {
        if (!S.urls.has(path)) S.urls.set(path, await wd.files.url(path));
        img.src = S.urls.get(path);
        img.onload = () => { if (stick) box.scrollTop = box.scrollHeight; };
      } catch (_) { img.replaceWith(Object.assign(document.createElement('div'), { className: 'wd-small', textContent: '🖼 ' + img.alt + ' (file moved)' })); }
    });
    if (stick || atBottom) box.scrollTop = box.scrollHeight; else box.scrollTop = top;
    stick = false;
    const pins = t.filter((m) => m.pinned && !m.deleted);
    $('pinBar').hidden = !pins.length;
    if (pins.length) {
      S.pinIdx %= pins.length;
      const pm = pins[pins.length - 1 - S.pinIdx];
      $('pinText').textContent = snippet(pm);
      $('pinText').dataset.mid = pm.mid;
      $('pinCount').textContent = pins.length > 1 ? `${S.pinIdx + 1}/${pins.length}` : '';
    }
  }
  function renderPending() {
    $('pending').hidden = !S.pending.length;
    $('pending').innerHTML = S.pending.map((f, i) => `<div class="pf">${f.url && isImg(f) ? `<img src="${esc(f.url)}" alt="">` : '📄'}<span class="wd-ellipsis" style="max-width:160px">${esc(f.name)}</span><span class="wd-muted">${size(f.size)}</span><button class="wd-btn wd-btn-sm" data-unpend="${i}">✕</button></div>`).join('');
  }
  function jump(mid) {
    const el = $('msgs').querySelector(`[data-mid="${CSS.escape(mid)}"]`);
    if (!el) return wd.ui.toast('That message is no longer here', 'error');
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1400);
  }

  // ------------------------------------------------------------ composer ui
  function setCtx(kind, d) {
    S.reply = kind === 'reply' ? d : null;
    S.edit = kind === 'edit' ? d : null;
    $('ctx').hidden = false;
    $('ctxKind').textContent = kind === 'reply' ? `↩ Replying to ${d.out ? 'yourself' : peerOf(d.peer)?.name || ''}` : '✎ Editing';
    $('ctxText').textContent = snippet(d);
    if (kind === 'edit') { $('text').value = d.text; autosize(); }
    $('text').focus();
  }
  function clearCtx() {
    if (S.edit) { $('text').value = ''; autosize(); }
    S.reply = S.edit = null;
    $('ctx').hidden = true;
  }
  function autosize() { const t = $('text'); t.style.height = 'auto'; t.style.height = Math.min(180, t.scrollHeight + 2) + 'px'; }

  function closePop() { $('pop').hidden = true; }
  function pop(anchor, html, bind) {
    const el = $('pop');
    el.innerHTML = html;
    el.hidden = false;
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
    el.style.top = (r.top - h - 6 > 8 ? r.top - h - 6 : Math.min(innerHeight - h - 8, r.bottom + 6)) + 'px';
    bind(el);
  }
  const emojiGrid = () => `<div class="emojis">${EMOJI.map((e) => `<button data-e="${e}">${e}</button>`).join('')}</div>`;
  document.addEventListener('mousedown', (e) => { if (!$('pop').hidden && !$('pop').contains(e.target)) closePop(); });

  function ask(title, text, ok = 'OK', danger = false) {
    return new Promise((resolve) => {
      $('dlgCard').innerHTML = `<h3 style="margin-top:0">${esc(title)}</h3><p class="wd-muted">${esc(text)}</p><div class="wd-row" style="justify-content:flex-end;gap:8px;margin-top:14px"><button class="wd-btn" data-no>Cancel</button><button class="wd-btn ${danger ? 'wd-btn-danger' : 'wd-btn-primary'}" data-yes>${esc(ok)}</button></div>`;
      $('dlg').hidden = false;
      const done = (v) => { $('dlg').hidden = true; resolve(v); };
      $('dlgCard').querySelector('[data-no]').onclick = () => done(false);
      $('dlgCard').querySelector('[data-yes]').onclick = () => done(true);
    });
  }

  function msgMenu(anchor, d) {
    const others = S.peers.filter((p) => p.id !== d.peer);
    const items = [
      ['copy', '⧉ Copy text', !!d.text],
      ['pin', d.pinned ? '📌 Unpin' : '📌 Pin', true],
      ['fwd', '↪ Forward…', others.length > 0],
      ['save', '⬇ Save file', !!(d.file && d.file.path)],
      ['del', '🗑 Delete for everyone', d.out],
      ['hide', '🙈 Remove from this device', true],
    ].filter((x) => x[2]);
    pop(anchor, `<div class="menu">${items.map(([k, l]) => `<button data-k="${k}">${l}</button>`).join('')}</div>`, (el) => {
      el.querySelectorAll('[data-k]').forEach((b) => (b.onclick = async () => {
        closePop();
        const k = b.dataset.k;
        if (k === 'copy') { await navigator.clipboard.writeText(d.text).catch(() => {}); wd.ui.toast('Copied', 'ok'); }
        if (k === 'pin') sendEv(d, { k: 'pin', on: !d.pinned });
        if (k === 'del' && (await ask('Delete this message?', 'It is removed on both devices.', 'Delete', true))) sendEv(d, { k: 'del' });
        if (k === 'hide') { await db.remove(d._id); S.msgs = S.msgs.filter((x) => x !== d); renderThread(); renderRooms(); }
        if (k === 'save') wd.files.open(d.file.path).catch((e) => wd.ui.toast(e.message, 'error'));
        if (k === 'fwd') pop(anchor, `<div class="menu">${others.map((p) => `<button data-to="${esc(p.id)}">${icon(p.platform)} ${esc(p.name)}</button>`).join('')}</div>`, (el2) => {
          el2.querySelectorAll('[data-to]').forEach((x) => (x.onclick = async () => {
            closePop();
            await sendOne({ peer: x.dataset.to, text: d.text, fwd: true, file: d.file && d.file.path ? { name: d.file.name, size: d.file.size, type: d.file.type, path: d.file.path } : null });
            wd.ui.toast(`Forwarded to ${peerOf(x.dataset.to)?.name}`, 'ok');
          }));
        });
      }));
    });
  }

  // ------------------------------------------------------------------ events
  $('rooms').addEventListener('click', (e) => {
    const r = e.target.closest('[data-peer]');
    if (!r) return;
    openPeer(r.dataset.peer);
  });
  function openPeer(id) {
    if (S.peer !== id) { clearCtx(); S.pending = []; renderPending(); closeSearch(); }
    S.peer = id;
    wd.kv.set('peer', id);
    stick = true;
    $('chat').classList.add('open');
    renderRooms(); renderThread(); markRead();
    if (innerWidth > 760) $('text').focus();
  }
  $('back').onclick = () => { $('chat').classList.remove('open'); renderRooms(); };

  $('msgs').addEventListener('click', async (e) => {
    const t = e.target;
    const u = t.closest('[data-url]');
    if (u) { e.preventDefault(); wd.openUrl(u.dataset.url); return; }
    const j = t.closest('[data-jump]');
    if (j) return jump(j.dataset.jump);
    const mEl = t.closest('.m');
    if (!mEl) return;
    const d = find(S.peer, mEl.dataset.mid);
    if (!d) return;
    if (t.closest('[data-retry]')) return deliver(d);
    if (t.matches('img.att')) {
      const lb = Object.assign(document.createElement('div'), { className: 'lightbox' });
      lb.innerHTML = `<img src="${esc(t.src)}" alt="">`;
      lb.onclick = () => lb.remove();
      document.body.appendChild(lb);
      return;
    }
    if (t.closest('[data-openf]')) return wd.files.open(d.file.path).catch((err) => wd.ui.toast(err.message, 'error'));
    const qr = t.closest('[data-qr]'), rb = t.closest('[data-react]');
    if (qr || rb) {
      const emoji = (qr || rb).dataset.qr || rb.dataset.react;
      const mine = (d.reactions?.[emoji] || []).includes('me');
      return sendEv(d, { k: 'react', emoji, on: !mine });
    }
    const act = t.closest('[data-act]')?.dataset.act;
    if (act === 'reply') return setCtx('reply', d);
    if (act === 'edit') return setCtx('edit', d);
    if (act === 'react') return pop(t, emojiGrid(), (el) => el.querySelectorAll('[data-e]').forEach((b) => (b.onclick = () => { closePop(); const mine = (d.reactions?.[b.dataset.e] || []).includes('me'); sendEv(d, { k: 'react', emoji: b.dataset.e, on: !mine }); })));
    if (act === 'more') return msgMenu(t, d);
    // Touch screens: tap a message to show its actions.
    if (!t.closest('.acts')) { $('msgs').querySelectorAll('.showacts').forEach((x) => x !== mEl && x.classList.remove('showacts')); mEl.classList.toggle('showacts'); }
  });
  $('msgs').addEventListener('dblclick', (e) => { const mEl = e.target.closest('.m'); const d = mEl && find(S.peer, mEl.dataset.mid); if (d && !d.deleted) setCtx('reply', d); });

  $('send').onclick = submit;
  $('text').addEventListener('input', () => { autosize(); typingPing(); });
  $('text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); return; }
    if (e.key === 'Escape' && (S.reply || S.edit)) { e.preventDefault(); clearCtx(); return; }
    if (e.key === 'ArrowUp' && !$('text').value) {
      // Like Element: ↑ in an empty composer edits your last message.
      const last = thread().filter((m) => m.out && !m.deleted && m.text && !m.file).pop();
      if (last) { e.preventDefault(); setCtx('edit', last); }
    }
  });
  $('ctxX').onclick = clearCtx;
  $('emojiBtn').onclick = () => pop($('emojiBtn'), emojiGrid(), (el) => el.querySelectorAll('[data-e]').forEach((b) => (b.onclick = () => {
    const t = $('text'), s = t.selectionStart ?? t.value.length;
    t.setRangeText(b.dataset.e, s, t.selectionEnd ?? s, 'end');
    t.focus(); autosize();
  })));
  $('attach').onclick = async () => {
    try {
      const files = await wd.files.pick({ multiple: true, remember: true });
      for (const f of files || []) S.pending.push({ name: f.name, size: f.size, path: f.path, url: f.url, type: IMG.test(f.name) ? 'image/' + String(f.ext || '').toLowerCase().replace('jpg', 'jpeg') : '' });
      renderPending();
      $('text').focus();
    } catch (e) { wd.ui.toast(e.message, 'error'); }
  };
  $('pending').addEventListener('click', (e) => { const b = e.target.closest('[data-unpend]'); if (b) { S.pending.splice(+b.dataset.unpend, 1); renderPending(); } });
  async function addBlobs(list) {
    for (const f of list) {
      try {
        const r = await wd.files.upload(f);
        S.pending.push({ name: r.name || f.name || 'file', size: r.size ?? f.size, path: r.path, url: r.url, type: f.type || '' });
      } catch (e) { wd.ui.toast(`Could not add ${f.name}: ${e.message}`, 'error'); }
    }
    renderPending();
  }
  $('text').addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addBlobs(files.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `pasted-${Date.now()}${i ? '-' + i : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type })))); }
  });
  let dragDepth = 0;
  $('thread').addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; $('drop').hidden = false; } });
  $('thread').addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').hidden = true; } });
  $('thread').addEventListener('dragover', (e) => e.preventDefault());
  $('thread').addEventListener('drop', (e) => { e.preventDefault(); dragDepth = 0; $('drop').hidden = true; if (e.dataTransfer?.files?.length) addBlobs([...e.dataTransfer.files]); });

  // search
  function runSearch() {
    const q = $('q').value.trim().toLowerCase();
    S.hits = q ? thread().filter((m) => !m.deleted && ((m.text || '').toLowerCase().includes(q) || (m.file?.name || '').toLowerCase().includes(q))) : [];
    S.hit = S.hits.length - 1;
    $('qCount').textContent = q ? (S.hits.length ? `${S.hit + 1}/${S.hits.length}` : 'No matches') : '';
    renderThread();
    if (S.hits.length) jump(S.hits[S.hit].mid);
  }
  function stepHit(dir) {
    if (!S.hits.length) return;
    S.hit = (S.hit + dir + S.hits.length) % S.hits.length;
    $('qCount').textContent = `${S.hit + 1}/${S.hits.length}`;
    jump(S.hits[S.hit].mid);
  }
  function closeSearch() { $('searchBar').hidden = true; $('q').value = ''; S.hits = []; $('qCount').textContent = ''; }
  $('searchBtn').onclick = () => { $('searchBar').hidden = !$('searchBar').hidden; if (!$('searchBar').hidden) $('q').focus(); else { closeSearch(); renderThread(); } };
  $('q').addEventListener('input', runSearch);
  $('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') stepHit(e.shiftKey ? 1 : -1); if (e.key === 'Escape') { closeSearch(); renderThread(); } });
  $('qPrev').onclick = () => stepHit(-1);
  $('qNext').onclick = () => stepHit(1);
  $('qClose').onclick = () => { closeSearch(); renderThread(); };
  $('pinBar').onclick = () => { const mid = $('pinText').dataset.mid; if (mid) jump(mid); S.pinIdx++; renderThread(); };

  $('moreBtn').onclick = () => pop($('moreBtn'), `<div class="menu">
      <button data-k="export">⬇ Save this chat as text</button>
      <button data-k="files">📂 Open received files</button>
      <button data-k="link">⚙ Device Link and pairing</button>
      <button data-k="clear">🗑 Clear this chat on this device</button></div>`, (el) => el.querySelectorAll('[data-k]').forEach((b) => (b.onclick = async () => {
    closePop();
    const p = peerOf(S.peer);
    if (b.dataset.k === 'export') {
      const lines = thread().map((m) => `[${new Date(m.at).toLocaleString()}] ${m.out ? 'You' : p.name}: ${m.deleted ? '(deleted)' : (m.file ? `[file: ${m.file.name}] ` : '') + m.text}${m.edited ? ' (edited)' : ''}`);
      try { const r = await wd.files.save({ name: `Chat with ${p.name.replace(/[\\/:*?"<>|]/g, '')}.txt`, text: lines.join('\n') + '\n' }); wd.ui.toast(`Saved ${r.name}`, 'ok'); } catch (e) { wd.ui.toast(e.message, 'error'); }
    }
    if (b.dataset.k === 'files') { try { const dir = await wd.link.receivedDir(); await wd.files.reveal(dir); } catch (e) { wd.ui.toast(e.message, 'error'); } }
    if (b.dataset.k === 'link') { const d = $('setupWrap').querySelector('details'); if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth' }); } }
    if (b.dataset.k === 'clear' && (await ask(`Clear the chat with ${p.name}?`, 'Messages are removed from this device only.', 'Clear', true))) {
      for (const m of thread()) await db.remove(m._id);
      S.msgs = S.msgs.filter((m) => m.peer !== S.peer);
      renderThread(); renderRooms();
    }
  })));
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !$('chat').hidden) { e.preventDefault(); $('searchBar').hidden = false; $('q').focus(); }
    if (e.key === 'Escape') closePop();
  });
  document.addEventListener('visibilitychange', markRead);
  addEventListener('focus', markRead);

  // -------------------------------------------------------------------- loop
  async function refreshPeers(force) {
    let peers;
    try { peers = (await wd.link.peers()).filter((p) => p.paired); } catch (_) { peers = []; }
    const key = peers.map((p) => p.id + p.online).join();
    const changed = force || key !== S.peerKey;
    S.peerKey = key;
    // A device coming back online gets the messages that failed while it was away.
    for (const p of peers) {
      if (p.online && S.onlineBefore[p.id] === false) for (const d of S.msgs) if (d.peer === p.id && d.out && d.status === 'failed') deliver(d);
      S.onlineBefore[p.id] = p.online;
    }
    S.peers = peers;
    return changed;
  }
  async function mountSetup() {
    const on = await setup($('setup'), () => boot());
    const paired = S.peers.length > 0;
    // Once a device is paired, tuck the pairing card away.
    if (on && paired && !$('setupWrap').querySelector('details')) {
      const det = document.createElement('details');
      det.className = 'lk';
      det.innerHTML = '<summary>Device Link · pair another device</summary>';
      det.appendChild($('setup'));
      $('setupWrap').appendChild(det);
    }
    return on;
  }
  async function boot() {
    await refreshPeers(true);
    const on = await mountSetup();
    $('chat').hidden = !on || !S.peers.length;
    if (!on || !S.peers.length) return;
    if (!S.peer || !peerOf(S.peer)) S.peer = (await wd.kv.get('peer', null)) || S.peers[0].id;
    if (!peerOf(S.peer)) S.peer = S.peers[0].id;
    renderRooms();
    if (innerWidth > 760) { $('chat').classList.add('open'); stick = true; renderThread(); markRead(); }
  }
  let tick = 0;
  async function loop() {
    try {
      tick++;
      const peersChanged = await refreshPeers(false);
      if (peersChanged && (S.peers.length === 0) !== $('chat').hidden) await boot();
      else if (peersChanged) await setup($("setup"), () => boot());
      const changed = await ingest();
      const typingNow = S.peers.some((p) => S.typing[p.id] > Date.now() - 1600);
      if (changed || peersChanged || typingNow) { renderRooms(); if (S.peer && !$('chat').hidden) renderThread(); }
      if (changed) markRead();
    } catch (_) { /* keep polling */ }
    setTimeout(loop, 1500);
  }

  (async () => {
    const st = await wd.kv.get('state', null);
    if (st) Object.assign(S, { cursor: st.cursor || 0, seen: new Set(st.seen || []), theirRead: st.theirRead || {}, myRead: st.myRead || {}, readSent: st.readSent || {} });
    S.msgs = await db.find(null, { sort: 'at' });
    await boot();
    await ingest();
    renderRooms();
    if (S.peer && !$('chat').hidden) { stick = true; renderThread(); markRead(); }
    window.__chat = { S, ingest };
    loop();
  })();
})();
