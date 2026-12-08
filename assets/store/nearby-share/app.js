/* shareAnything: LocalSend-compatible sharing, plus paired Device Link devices. */
(() => {
  const wd = window.webdeck;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => wd.ui.formatBytes(n || 0);
  const ICON = { mobile: '📱', desktop: '💻', web: '🌐', headless: '🖥️', server: '🗄️', android: '📱', ios: '📱', macos: '💻', windows: '🖥️', linux: '🐧' };
  const LIVE = ['pending', 'waiting', 'transferring'];

  let view = 'send';
  let status = null;
  let devices = [];
  let linkPeers = [];
  let transfers = [];
  let selection = []; // {kind:'file'|'text', path?, name, size, text?}
  let multi = false;
  const picked = new Set();
  let prefs = { copyText: false, showLink: true };
  const shownIncoming = new Set();
  const shownMessages = new Set();
  let linkQueue = []; // sends to Device Link peers, shown alongside LocalSend transfers

  // ------------------------------------------------------------ helpers
  const toast = (m, k) => wd.ui.toast(m, k);
  const fail = (e) => toast(e.message || String(e), 'error');
  const devIcon = (d) => ICON[(d.deviceType || '').toLowerCase()] || ICON[(d.deviceModel || '').toLowerCase()] || '💻';
  const pct = (t) => (t.total ? Math.min(100, Math.round((t.done / t.total) * 100)) : t.status === 'done' ? 100 : 0);
  const STATUS = { pending: 'Waiting for you', waiting: 'Waiting for the other device to accept…', transferring: 'Transferring', done: 'Done', declined: 'Declined', failed: 'Failed', cancelled: 'Cancelled' };

  function setView(v) {
    view = v;
    for (const b of document.querySelectorAll('#tabs .wd-tab')) b.setAttribute('aria-selected', String(b.dataset.view === v));
    for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== `v-${v}`;
    render();
  }

  // ------------------------------------------------------------ data
  async function refresh() {
    try {
      status = await wd.share.status();
    } catch (e) {
      $('errBox').hidden = false;
      $('errBox').textContent = e.message;
      return;
    }
    if (status.running) {
      [devices, transfers] = await Promise.all([wd.share.devices().catch(() => []), wd.share.transfers().catch(() => [])]);
    } else {
      devices = [];
      transfers = await wd.share.transfers().catch(() => []);
    }
    if (prefs.showLink) {
      try {
        const st = await wd.link.status();
        linkPeers = st.enabled ? (await wd.link.peers()).filter((p) => p.paired) : [];
      } catch { linkPeers = []; }
    } else linkPeers = [];
    handleIncoming();
    render();
  }

  function handleIncoming() {
    const pending = transfers.find((t) => t.incoming && t.status === 'pending' && !shownIncoming.has(t.id));
    if (pending && !$('dlgIncoming').open) showIncoming(pending);
    for (const t of transfers) {
      if (t.incoming && t.text != null && t.status === 'done' && !shownMessages.has(t.id)) {
        shownMessages.add(t.id);
        wd.kv.set('seenMessages', [...shownMessages].slice(-100)).catch(() => {});
        if (prefs.copyText) wd.link.clipboard.copy(t.text).catch(() => navigator.clipboard?.writeText(t.text));
        showMessage(`Message from ${t.peer}`, t.text);
      }
    }
  }

  // ------------------------------------------------------------ render
  function render() {
    if (!status) return;
    $('offCard').hidden = status.running;
    $('errBox').hidden = !status.error;
    if (status.error) $('errBox').textContent = status.error;
    const live = transfers.filter((t) => LIVE.includes(t.status)).length + linkQueue.filter((x) => x.status === 'transferring').length;
    $('tabs').querySelector('[data-view=history]').textContent = live ? `History (${live})` : 'History';
    if (view === 'receive') renderReceive();
    if (view === 'send') renderSend();
    if (view === 'history') renderHistory();
  }

  function renderReceive() {
    $('radar').classList.toggle('on', status.running);
    $('rAlias').textContent = status.alias;
    $('rInfo').textContent = status.running ? `${(status.addresses || []).join(', ') || 'No network'} · port ${status.port}${status.pin ? ' · PIN on' : ''}` : 'Not visible';
    for (const b of $('quick').children) b.setAttribute('aria-pressed', String(b.dataset.q === status.autoAccept));
    $('quickHint').textContent = { ask: 'You are asked before anything is saved.', favorites: 'Files from your starred devices are saved without asking.', all: 'Everything sent to you is saved without asking. Turn this off on public networks.' }[status.autoAccept];
    const inc = transfers.filter((t) => t.incoming);
    $('incoming').innerHTML = inc.length ? inc.slice(0, 20).map(xferHtml).join('') : `<div class="empty">${status.running ? `Ready. Other devices see this one as “${esc(status.alias)}”.` : 'Turn on shareAnything to receive.'}</div>`;
  }

  function renderSend() {
    const total = selection.reduce((s, x) => s + (x.size || 0), 0);
    $('selection').innerHTML = selection.map((x, i) => `<span class="chip" title="${esc(x.name)}"><span>${x.kind === 'text' ? '✏️ ' : ''}${esc(x.name)}</span><button data-rm="${i}" aria-label="Remove">×</button></span>`).join('');
    $('selBar').hidden = !selection.length;
    $('selSum').textContent = `${selection.length} item${selection.length === 1 ? '' : 's'} · ${fmt(total)}`;
    $('multi').textContent = multi ? 'Done selecting' : 'Select several';
    $('multiBar').hidden = !multi;
    $('sendMulti').disabled = !picked.size || !selection.length;
    $('sendMulti').textContent = picked.size ? `Send to ${picked.size} device${picked.size === 1 ? '' : 's'}` : 'Send to selected';

    const rows = [];
    for (const d of devices) {
      rows.push(`<div class="dev ${picked.has(d.id) ? 'sel' : ''}" data-dev="${esc(d.id)}" data-kind="ls">
        <span class="ic">${devIcon(d)}</span>
        <div class="wd-grow" style="min-width:0"><div class="t">${esc(d.alias)}<span class="tag">${esc(d.deviceModel || 'LocalSend')}</span></div><div class="s">${esc(d.ip)} · ${d.https ? 'encrypted' : 'unencrypted'}</div></div>
        <button class="star ${d.favorite ? 'on' : ''}" data-fav="${esc(d.id)}" title="${d.favorite ? 'Remove from favorites' : 'Add to favorites'}">${d.favorite ? '★' : '☆'}</button>
        ${multi ? `<input type="checkbox" data-pick="${esc(d.id)}" ${picked.has(d.id) ? 'checked' : ''}>` : `<button class="wd-btn wd-btn-sm wd-btn-primary" data-send="${esc(d.id)}" ${selection.length ? '' : 'disabled'}>Send</button>`}
      </div>`);
    }
    for (const p of linkPeers) {
      const id = `link:${p.id}`;
      rows.push(`<div class="dev ${picked.has(id) ? 'sel' : ''}" data-dev="${esc(id)}" data-kind="link">
        <span class="ic">${ICON[p.platform] || '💻'}</span>
        <div class="wd-grow" style="min-width:0"><div class="t">${esc(p.name)}<span class="tag">PAIRED</span></div><div class="s">Device Link · ${p.online ? 'online' : 'offline'}</div></div>
        ${multi ? `<input type="checkbox" data-pick="${esc(id)}" ${picked.has(id) ? 'checked' : ''}>` : `<button class="wd-btn wd-btn-sm wd-btn-primary" data-send="${esc(id)}" ${selection.length && p.online ? '' : 'disabled'}>Send</button>`}
      </div>`);
    }
    $('devices').innerHTML = rows.join('') || `<div class="empty">${status.running ? 'Looking for devices… Open LocalSend or shareAnything on the other device.' : 'Turn on shareAnything to find devices.'}</div>`;
    const out = [...linkQueue.map(linkXferHtml), ...transfers.filter((t) => !t.incoming).slice(0, 10).map(xferHtml)];
    $('outgoing').innerHTML = out.join('') || '<div class="empty">Choose what to send, then tap a device.</div>';
  }

  function renderHistory() {
    const q = $('hSearch').value.trim().toLowerCase();
    const list = transfers.filter((t) => !q || t.peer.toLowerCase().includes(q) || (t.text || '').toLowerCase().includes(q) || t.files.some((f) => f.name.toLowerCase().includes(q)));
    $('history').innerHTML = list.length ? list.map(xferHtml).join('') : '<div class="empty">Files and messages you send or receive appear here.</div>';
  }

  function xferHtml(t) {
    const live = LIVE.includes(t.status);
    const head = t.text != null
      ? `${t.incoming ? 'Message from' : 'Message to'} <b>${esc(t.peer)}</b>`
      : `${t.incoming ? '⬇️ From' : '⬆️ To'} <b>${esc(t.peer)}</b> · ${t.files.length} file${t.files.length === 1 ? '' : 's'} · ${fmt(t.total)}`;
    const sub = [STATUS[t.status] || t.status, t.status === 'transferring' && t.speed ? `${fmt(t.speed)}/s` : '', t.error || '', wd.ui.timeAgo(t.startedAt)].filter(Boolean).join(' · ');
    const files = t.text != null
      ? `<div class="flist"><div><span class="nm">${esc(t.text.length > 160 ? t.text.slice(0, 160) + '…' : t.text)}</span><button class="wd-btn wd-btn-sm" data-msg="${esc(t.id)}">View</button></div></div>`
      : `<div class="flist">${t.files.slice(0, 6).map((f) => `<div><span class="nm">${esc(f.name)}</span><span>${f.status === 'done' ? '✓' : f.status === 'failed' ? '✕' : f.status === 'transferring' ? `${Math.round((f.done / (f.size || 1)) * 100)}%` : ''}</span>
          ${t.incoming && f.status === 'done' && f.path ? `<button class="wd-btn wd-btn-sm" data-open="${esc(f.path)}">Open</button><button class="wd-btn wd-btn-sm wd-btn-ghost" data-show="${esc(f.path)}">Show</button>` : ''}</div>`).join('')}${t.files.length > 6 ? `<div>+ ${t.files.length - 6} more</div>` : ''}</div>`;
    return `<div class="xfer"><div class="wd-row"><div class="wd-grow" style="min-width:0">${head}<div class="wd-small wd-muted">${esc(sub)}</div></div>
        ${t.status === 'pending' ? `<button class="wd-btn wd-btn-sm" data-decline="${esc(t.id)}">Decline</button><button class="wd-btn wd-btn-sm wd-btn-primary" data-accept="${esc(t.id)}">Accept</button>` : ''}
        ${live && t.status !== 'pending' ? `<button class="wd-btn wd-btn-sm" data-cancel="${esc(t.id)}">Cancel</button>` : ''}</div>
      ${t.status === 'transferring' || (t.status === 'done' && t.text == null) ? `<div class="bar"><i style="width:${pct(t)}%"></i></div>` : ''}${files}</div>`;
  }

  function linkXferHtml(x) {
    return `<div class="xfer"><div>⬆️ To <b>${esc(x.peer)}</b> <span class="tag">DEVICE LINK</span></div>
      <div class="wd-small wd-muted">${esc(x.status === 'transferring' ? `Sending ${x.index + 1} of ${x.count}…` : x.status === 'done' ? `Sent ${x.count} item${x.count === 1 ? '' : 's'}` : `Failed: ${x.error || ''}`)}</div>
      <div class="bar"><i style="width:${Math.round(((x.status === 'done' ? x.count : x.index) / (x.count || 1)) * 100)}%"></i></div></div>`;
  }

  // ------------------------------------------------------------ dialogs
  function showIncoming(t) {
    shownIncoming.add(t.id);
    const d = $('dlgIncoming');
    const isText = t.text != null;
    $('iTitle').textContent = isText ? `Message from ${t.peer}` : `${t.peer} wants to send you ${t.files.length === 1 ? 'a file' : `${t.files.length} files`}`;
    $('iSub').textContent = isText ? '' : `${fmt(t.total)} · saved to Downloads/Toolkit/Received`;
    $('iBody').innerHTML = isText ? `<div class="msg">${esc(t.text)}</div>` : `<div class="flist">${t.files.slice(0, 12).map((f) => `<div><span class="nm">${esc(f.name)}</span><span>${fmt(f.size)}</span></div>`).join('')}${t.files.length > 12 ? `<div>+ ${t.files.length - 12} more</div>` : ''}</div>`;
    const done = async (accept) => {
      d.close();
      try { await wd.share.respond(t.id, accept); } catch (e) { fail(e); }
      if (accept && !isText) setView('receive');
      refresh();
    };
    $('iYes').onclick = () => done(true);
    $('iNo').onclick = () => done(false);
    d.oncancel = (e) => { e.preventDefault(); done(false); };
    d.showModal();
  }

  function showMessage(title, text) {
    $('mTitle').textContent = title;
    $('mBody').textContent = text;
    const url = /^https?:\/\/\S+$/i.test(text.trim()) ? text.trim() : null;
    $('mOpen').hidden = !url;
    $('mOpen').onclick = () => wd.openUrl(url).catch(fail);
    $('mCopy').onclick = async () => {
      try { await wd.link.clipboard.copy(text); } catch { await navigator.clipboard?.writeText(text).catch(() => {}); }
      toast('Copied', 'ok');
    };
    if (!$('dlgMsg').open) $('dlgMsg').showModal();
  }

  // ------------------------------------------------------------ selection
  async function addFiles(opts) {
    try {
      const files = await wd.files.pick(Object.assign({ multiple: true }, opts));
      for (const f of files) selection.push({ kind: 'file', path: f.path, name: f.name, size: f.size });
      render();
    } catch (e) { fail(e); }
  }

  async function addFolder() {
    try {
      const r = await wd.files.pickFolder({ recursive: true });
      if (!r) return;
      const base = r.path.replace(/[\\/]+$/, '');
      for (const f of r.files) {
        const rel = f.path.startsWith(base) ? f.path.slice(base.length).replace(/^[\\/]+/, '').replace(/\\/g, '/') : f.name;
        selection.push({ kind: 'file', path: f.path, name: `${r.name}/${rel}`, size: f.size });
      }
      if (!r.files.length) toast('That folder is empty');
      render();
    } catch (e) { fail(e); }
  }

  // ------------------------------------------------------------ sending
  async function sendTo(id) {
    if (!selection.length) return toast('Choose something to send first');
    if (id.startsWith('link:')) return sendViaLink(id.slice(5));
    const files = selection.filter((x) => x.kind === 'file');
    const texts = selection.filter((x) => x.kind === 'text');
    const dev = devices.find((d) => d.id === id);
    let pin;
    const go = async () => {
      // LocalSend sends a message on its own, so files and each text go as separate sessions.
      if (files.length) {
        const t = await wd.share.send(id, { paths: files.map((f) => f.path), names: files.map((f) => f.name), pin });
        await waitOutcome(t.id, dev);
      }
      for (const x of texts) await waitOutcome((await wd.share.send(id, { text: x.text, pin })).id, dev);
    };
    try {
      await go();
    } catch (e) {
      if (e.needPin) {
        pin = await askPin(dev ? dev.alias : 'This device');
        if (pin) await go().catch(fail);
      } else fail(e);
    }
    refresh();
  }

  /** Polls a transfer until it leaves the "waiting" state; throws {needPin} for PIN prompts. */
  async function waitOutcome(id, dev) {
    for (let i = 0; i < 400; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const t = (await wd.share.transfers()).find((x) => x.id === id);
      if (!t) return;
      transfers = transfers.map((x) => (x.id === id ? t : x));
      if (!transfers.some((x) => x.id === id)) transfers.unshift(t);
      render();
      if (t.status === 'failed' && /^PIN/.test(t.error || '')) { const err = new Error(t.error); err.needPin = true; throw err; }
      if (t.status === 'declined') { toast(`${dev ? dev.alias : 'The device'} declined`, 'error'); return; }
      if (t.status === 'failed') { toast(t.error || 'Failed', 'error'); return; }
      if (t.status === 'done') { toast(t.text != null ? 'Message sent' : `Sent to ${t.peer}`, 'ok'); return; }
      if (t.status === 'cancelled') return;
    }
  }

  function askPin(name) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog');
      dlg.innerHTML = `<h2 style="margin-bottom:6px">PIN needed</h2><p class="wd-small wd-muted" style="margin-bottom:10px">${esc(name)} asks for a PIN.</p>
        <input class="wd-input" inputmode="numeric" placeholder="PIN"><div class="wd-row" style="margin-top:12px"><div class="wd-spacer"></div><button class="wd-btn" data-x>Cancel</button><button class="wd-btn wd-btn-primary" data-ok>Send</button></div>`;
      document.body.appendChild(dlg);
      const close = (v) => { dlg.close(); dlg.remove(); resolve(v); };
      dlg.querySelector('[data-x]').onclick = () => close(null);
      dlg.querySelector('[data-ok]').onclick = () => close(dlg.querySelector('input').value.trim() || null);
      dlg.showModal();
    });
  }

  async function sendViaLink(peerId) {
    const peer = linkPeers.find((p) => p.id === peerId);
    const items = selection.slice();
    const x = { peer: peer ? peer.name : 'device', count: items.length, index: 0, status: 'transferring' };
    linkQueue.unshift(x);
    render();
    try {
      for (const [i, it] of items.entries()) {
        x.index = i;
        render();
        if (it.kind === 'text') await wd.link.clipboard.share(it.text);
        else await wd.link.sendFile(peerId, it.path);
      }
      x.status = 'done';
      toast(`Sent to ${x.peer}`, 'ok');
    } catch (e) {
      x.status = 'failed';
      x.error = e.message;
      fail(e);
    }
    linkQueue = linkQueue.slice(0, 5);
    render();
  }

  // ------------------------------------------------------------ events
  $('tabs').addEventListener('click', (e) => { const b = e.target.closest('.wd-tab'); if (b) setView(b.dataset.view); });
  $('btnOn').onclick = async () => { try { await wd.share.enable(true); } catch (e) { fail(e); } refresh(); };
  $('pFiles').onclick = () => addFiles({});
  $('pMedia').onclick = () => addFiles({ type: 'media' });
  $('pFolder').onclick = addFolder;
  $('pText').onclick = () => { $('tBody').value = ''; $('dlgText').showModal(); };
  $('tCancel').onclick = () => $('dlgText').close();
  $('tPaste').onclick = async () => {
    try { $('tBody').value = await navigator.clipboard.readText(); } catch {
      try { const h = await wd.link.clipboard.history(); if (h && h[0]) $('tBody').value = h[0].text || h[0]; } catch { toast('Paste with Ctrl/Cmd+V'); }
    }
  };
  $('tOk').onclick = () => {
    const text = $('tBody').value;
    if (!text.trim()) return;
    selection.push({ kind: 'text', text, name: text.length > 40 ? text.slice(0, 40) + '…' : text, size: new Blob([text]).size });
    $('dlgText').close();
    render();
  };
  $('selClear').onclick = () => { selection = []; render(); };
  $('selection').addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (b) { selection.splice(+b.dataset.rm, 1); render(); } });

  $('multi').onclick = () => { multi = !multi; if (!multi) picked.clear(); render(); };
  $('sendMulti').onclick = async () => {
    const ids = [...picked];
    multi = false;
    picked.clear();
    render();
    await Promise.all(ids.map((id) => sendTo(id)));
  };
  $('scan').onclick = async () => {
    const b = $('scan');
    b.disabled = true;
    b.textContent = 'Scanning…';
    try { const n = await wd.share.scan(); toast(n ? `Found ${n} new device${n === 1 ? '' : 's'}` : 'No new devices found'); } catch (e) { fail(e); }
    b.disabled = false;
    b.textContent = 'Scan network';
    refresh();
  };
  $('addIp').onclick = () => { $('aAddr').value = ''; $('dlgAdd').showModal(); };
  $('aCancel').onclick = () => $('dlgAdd').close();
  $('aOk').onclick = async () => {
    const v = $('aAddr').value.trim();
    if (!v) return;
    $('aOk').disabled = true;
    try { const d = await wd.share.addDevice(v); toast(`Added ${d.alias}`, 'ok'); $('dlgAdd').close(); } catch (e) { fail(e); }
    $('aOk').disabled = false;
    refresh();
  };

  $('devices').addEventListener('click', async (e) => {
    const fav = e.target.closest('[data-fav]');
    if (fav) {
      const d = devices.find((x) => x.id === fav.dataset.fav);
      await wd.share.configure({ favorite: fav.dataset.fav, favoriteOn: !(d && d.favorite) }).catch(fail);
      return refresh();
    }
    const s = e.target.closest('[data-send]');
    if (s) return sendTo(s.dataset.send);
    const row = e.target.closest('[data-dev]');
    if (row && multi) {
      const id = row.dataset.dev;
      picked.has(id) ? picked.delete(id) : picked.add(id);
      render();
    }
  });

  document.body.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.open) return wd.files.open(b.dataset.open).catch(fail);
    if (b.dataset.show) return wd.files.reveal(b.dataset.show).catch(fail);
    if (b.dataset.accept || b.dataset.decline) {
      shownIncoming.add(b.dataset.accept || b.dataset.decline);
      await wd.share.respond(b.dataset.accept || b.dataset.decline, !!b.dataset.accept).catch(fail);
      return refresh();
    }
    if (b.dataset.cancel) { await wd.share.cancel(b.dataset.cancel).catch(fail); return refresh(); }
    if (b.dataset.msg) { const t = transfers.find((x) => x.id === b.dataset.msg); if (t) showMessage(`${t.incoming ? 'From' : 'To'} ${t.peer}`, t.text); }
  });

  $('mClose').onclick = () => $('dlgMsg').close();
  const openRecv = async () => { try { const dir = await wd.link.receivedDir(); await wd.files.reveal(dir).catch(() => toast(dir)); } catch (e) { fail(e); } };
  $('openRecv').onclick = openRecv;
  $('hFolder').onclick = openRecv;
  $('hClear').onclick = async () => { await wd.share.clear().catch(fail); linkQueue = []; refresh(); };
  $('hSearch').oninput = renderHistory;
  $('quick').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-q]');
    if (!b) return;
    await wd.share.configure({ autoAccept: b.dataset.q }).catch(fail);
    refresh();
  });

  $('btnSettings').onclick = () => {
    if (!status) return;
    $('sOn').checked = status.enabled;
    $('sAlias').value = status.alias;
    $('sPin').value = '';
    $('sPin').placeholder = status.pin ? 'PIN is set (type to change, or clear below)' : 'No PIN';
    $('sAuto').value = status.autoAccept;
    $('sCopy').checked = prefs.copyText;
    $('sLink').checked = prefs.showLink;
    $('sFp').textContent = status.fingerprint ? `Security fingerprint: ${status.fingerprint.slice(0, 16)}…` : '';
    $('dlgSettings').showModal();
  };
  $('sDone').onclick = async () => {
    const opts = { alias: $('sAlias').value, autoAccept: $('sAuto').value };
    const pinVal = $('sPin').value.trim();
    if (pinVal) opts.pin = pinVal;
    prefs = { copyText: $('sCopy').checked, showLink: $('sLink').checked };
    await wd.kv.set('prefs', prefs).catch(() => {});
    try {
      await wd.share.configure(opts);
      if ($('sOn').checked !== status.enabled) await wd.share.enable($('sOn').checked);
    } catch (e) { fail(e); }
    $('dlgSettings').close();
    refresh();
  };
  // Long-press-free way to remove the PIN: an empty field plus this link.
  $('sPin').addEventListener('keydown', async (e) => {
    if (e.key === 'Backspace' && !$('sPin').value && status.pin) {
      await wd.share.configure({ pin: '' }).catch(fail);
      $('sPin').placeholder = 'No PIN';
      toast('PIN removed');
      refresh();
    }
  });

  // ------------------------------------------------------------ start
  (async () => {
    prefs = Object.assign(prefs, await wd.kv.get('prefs', {}).catch(() => ({})));
    for (const id of await wd.kv.get('seenMessages', []).catch(() => [])) shownMessages.add(id);
    await refresh();
    if (status && status.running) wd.share.refresh().catch(() => {});
    const tick = async () => {
      await refresh();
      const busy = transfers.some((t) => LIVE.includes(t.status));
      setTimeout(tick, busy ? 800 : 2500);
    };
    setTimeout(tick, 2500);
  })();
})();
