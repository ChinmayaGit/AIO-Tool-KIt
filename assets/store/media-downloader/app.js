(() => {
  const wd = window.webdeck;
  const $ = (id) => document.getElementById(id);
  const esc = wd.ui.escape;
  const col = wd.db.collection('downloads');
  const REQUIRED = ['yt-dlp', 'ffmpeg'];

  const DEFAULTS = { conc: 2, name: 'title', rate: '', cookies: '', remote: false };
  const S = { ...DEFAULTS };
  const DEFAULT_TEMPLATES = [
    { id: 't1', name: 'Best quality, no re-encode', args: '-f "bv*+ba/b" --merge-output-format mkv --embed-metadata' },
    { id: 't2', name: '720p, small files', args: '-f "bv*[height<=720]+ba/b[height<=720]" -S "vcodec:h264" --merge-output-format mp4' },
    { id: 't3', name: 'All subtitles, no video', args: '--skip-download --write-subs --write-auto-subs --sub-langs all --convert-subs srt' },
  ];
  let templates = DEFAULT_TEMPLATES.slice();
  let downloads = []; // newest first
  const live = {}; // _id -> {progress, speed, eta, file, item, of, phase}
  let toolsReady = false, supported = true;

  // ------------------------------------------------------------------ setup
  async function checkTools() {
    let status;
    try { status = await wd.tools.status(); } catch (e) {
      $('setup').hidden = false;
      $('setupTools').innerHTML = `<div class="wd-error">${esc(e.message)}</div>`;
      return false;
    }
    supported = !!status.supported;
    if (!supported) {
      $('setup').hidden = true;
      $('main').hidden = false;
      $('go').textContent = 'Send to device';
      renderRemote();
      return false;
    }
    const missing = REQUIRED.filter((t) => !status[t].installed);
    const busy = REQUIRED.filter((t) => status[t].installing);
    if (busy.length) setTimeout(checkTools, 1500);
    $('setup').hidden = missing.length === 0;
    $('go').disabled = missing.length > 0;
    $('setupTools').innerHTML = REQUIRED.map((t) => {
      const s = status[t];
      const right = s.installed ? '<span class="wd-badge wd-badge-green">Ready</span>'
        : s.installing ? `<span class="wd-badge wd-badge-blue">${s.installing.progress != null ? Math.round(s.installing.progress * 100) + '%' : 'Downloading…'}</span>`
          : `<button class="wd-btn wd-btn-primary wd-btn-sm" data-install="${t}">Install</button>`;
      return `<div class="setup-tool"><div class="wd-grow"><b>${esc(s.name)}</b>
        <div class="wd-small wd-muted" id="msg-${t}">${t === 'yt-dlp' ? 'Fetches the media' : 'Merges video + audio, cuts clips, embeds subtitles'}</div></div>${right}</div>`;
    }).join('');
    toolsReady = missing.length === 0;
    if (toolsReady) pump();
    return toolsReady;
  }

  $('setupTools').addEventListener('click', async (e) => {
    const tool = e.target.dataset.install;
    if (!tool) return;
    e.target.disabled = true; e.target.textContent = 'Installing…';
    try {
      await wd.tools.install(tool, (p) => { const msg = $('msg-' + tool); if (msg) msg.textContent = p.message; });
      wd.ui.toast(tool + ' installed', 'ok');
    } catch (err) { wd.ui.toast(err.message, 'error'); }
    checkTools();
  });

  // ---------------------------------------------------------------- helpers
  /** Splits a command line like a shell would (quotes and backslashes), without running anything. */
  function splitArgs(s) {
    const out = []; let cur = '', q = null, any = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (c === q) q = null;
        else if (c === '\\' && q === '"' && i + 1 < s.length && /["\\$`]/.test(s[i + 1])) cur += s[++i];
        else cur += c;
      } else if (c === '"' || c === "'") { q = c; any = true; }
      else if (c === '\\' && i + 1 < s.length) { cur += s[++i]; any = true; }
      else if (/\s/.test(c)) { if (cur || any) out.push(cur); cur = ''; any = false; }
      else { cur += c; any = true; }
    }
    if (q) throw new Error('Unclosed quote in template');
    if (cur || any) out.push(cur);
    return out;
  }

  const toSeconds = (t) => {
    t = String(t || '').trim();
    if (!t) return null;
    const parts = t.split(':').map(Number);
    if (parts.some(isNaN)) return NaN;
    return parts.reduce((a, b) => a * 60 + b, 0);
  };

  function outTemplate(playlist) {
    const base = {
      title: '%(title).150B.%(ext)s',
      'title-id': '%(title).140B [%(id)s].%(ext)s',
      uploader: '%(uploader,channel|Unknown).60B - %(title).140B.%(ext)s',
      date: '%(upload_date>%Y-%m-%d|)s %(title).140B.%(ext)s',
    }[S.name] || '%(title).150B.%(ext)s';
    return playlist ? `%(playlist_title|Playlist).80B/%(playlist_index)03d - ${base}` : base;
  }

  /** Options shared by every download, from the option checkboxes and settings. */
  function commonArgs({ playlist, container, subLangs }) {
    const args = ['--newline', '--no-mtime', '--no-colors', '-o', outTemplate(playlist)];
    if (S.rate) args.push('-r', S.rate);
    if (S.cookies) args.push('--cookies-from-browser', S.cookies);
    if ($('meta').checked) args.push('--embed-metadata', '--embed-chapters', ...(container === 'webm' ? [] : ['--embed-thumbnail']));
    if ($('saveThumb').checked) args.push('--write-thumbnail', '--convert-thumbnails', 'jpg');
    if ($('subs').checked) {
      const mode = $('subMode').value;
      args.push('--write-subs', '--sub-langs', subLangs || $('subLangs').value.trim() || 'en.*,en');
      if ($('autoSubs').checked) args.push('--write-auto-subs');
      if (mode !== 'file') args.push('--embed-subs');
      if (mode === 'both') args.push('-k');
    }
    if ($('sponsor').checked) args.push('--sponsorblock-remove', 'sponsor,selfpromo,interaction');
    const from = toSeconds($('clipFrom').value), to = toSeconds($('clipTo').value);
    if (from != null || to != null) {
      if (isNaN(from) || isNaN(to)) throw new Error('Clip times should look like 1:30 or 90');
      args.push('--download-sections', `*${from ?? 0}-${to ?? 'inf'}`, '--force-keyframes-at-cuts');
    }
    return args;
  }

  function presetFormat(q, container) {
    const res = q === 'best' ? 'res' : 'res:' + q;
    const codecs = container === 'mp4' ? ',vcodec:h264,acodec:m4a' : container === 'webm' ? ',vcodec:vp9,acodec:opus' : '';
    return ['-f', 'bv*+ba/b', '-S', res + codecs, '--merge-output-format', container];
  }

  const mb = (n) => (n ? (n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : Math.max(0.1, n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB') : '');
  const sizeOf = (f, dur) => f.filesize || f.filesize_approx || (f.tbr && dur ? (f.tbr * 1000 / 8) * dur : 0);
  const fmtDur = (s) => (s ? `${Math.floor(s / 3600) ? Math.floor(s / 3600) + ':' : ''}${String(Math.floor((s % 3600) / 60)).padStart(Math.floor(s / 3600) ? 2 : 1, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');

  // ------------------------------------------------- analyse a link (yt-dlp -J)
  let analyzed = null; // single: {url, info, video, subs}; playlist: {url, info, entries, picked:Set}
  let choice = null;

  async function analyze(url, noPlaylist) {
    $('go').disabled = true;
    $('go').textContent = 'Reading link…';
    $('picker').hidden = false;
    $('picker').innerHTML = '<div class="wd-progress wd-indeterminate"><div></div></div><p class="wd-small wd-muted" style="margin-top:8px">Fetching available qualities…</p>';
    try {
      const args = ['-J', '--flat-playlist', '--no-warnings', ...(noPlaylist ? ['--no-playlist'] : [])];
      if (S.cookies) args.push('--cookies-from-browser', S.cookies);
      const task = await wd.tools.run('yt-dlp', [...args, '--', url]);
      const jsonLine = task.lines.find((l) => l.startsWith('{'));
      if (task.status !== 'done' || !jsonLine) {
        const err = task.lines.filter((l) => l.startsWith('ERROR')).pop() || task.error || 'Could not read this link';
        throw new Error(err.replace(/^ERROR:\s*/, ''));
      }
      const info = JSON.parse(jsonLine);
      if (info._type === 'playlist' && Array.isArray(info.entries)) {
        const entries = info.entries.filter(Boolean).map((e, i) => ({ index: i + 1, title: e.title || e.id || `Item ${i + 1}`, duration: e.duration, id: e.id }));
        analyzed = { url, info, entries, picked: new Set(entries.map((e) => e.index)), playlist: true };
        renderPicker();
        return;
      }
      const dur = info.duration || 0;
      const formats = info.formats || [];
      const audioOnly = formats.filter((f) => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'));
      const bestAudio = audioOnly.slice().sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0))[0];
      // Best stream per resolution, preferring H.264/MP4 for compatibility at equal height.
      const byHeight = new Map();
      for (const f of formats.filter((x) => x.vcodec && x.vcodec !== 'none' && x.height)) {
        const cur = byHeight.get(f.height);
        const score = (x) => (x.tbr || 0) + (/avc|h264/.test(x.vcodec) ? 1e5 : 0) + (x.fps > 30 ? 5e4 : 0);
        if (!cur || score(f) > score(cur)) byHeight.set(f.height, f);
      }
      const video = [...byHeight.values()].sort((a, b) => b.height - a.height).map((f) => {
        const needsAudio = !f.acodec || f.acodec === 'none';
        const size = sizeOf(f, dur) + (needsAudio && bestAudio ? sizeOf(bestAudio, dur) : 0);
        return {
          id: needsAudio ? `${f.format_id}+bestaudio/best` : f.format_id,
          label: `${f.height}p${f.fps > 30 ? Math.round(f.fps) : ''}`,
          detail: [f.ext.toUpperCase(), f.fps ? Math.round(f.fps) + ' fps' : '', (f.vcodec || '').split('.')[0], f.dynamic_range && f.dynamic_range !== 'SDR' ? f.dynamic_range : '', mb(size) ? '~' + mb(size) : ''].filter(Boolean).join(' · '),
          height: f.height,
        };
      });
      if (!video.length) video.push({ id: 'best', label: 'Best', detail: (info.ext || '').toUpperCase(), height: info.height || 0 });
      const subs = [...new Set([...Object.keys(info.subtitles || {}).map((k) => k), ...Object.keys(info.automatic_captions || {}).filter((k) => /^(en|es|fr|de|hi|ja|pt|ru|zh|ar|ko|it)(-orig)?$/.test(k)).map((k) => k + ' (auto)')])].filter((k) => k !== 'live_chat');
      analyzed = { url, info, video, subs, pickedSubs: new Set(subs.filter((k) => /^en\b/.test(k) && !k.includes('auto'))), playlist: false };
      choice = video.find((v) => v.height <= Number($('vq').value === 'best' ? 9999 : $('vq').value)) || video[0];
      renderPicker();
    } catch (err) {
      $('picker').innerHTML = `<div class="wd-error">${esc(err.message)}</div>`;
    } finally {
      $('go').disabled = !toolsReady;
      $('go').textContent = 'Get formats';
    }
  }

  function renderPicker() {
    if (!analyzed) return;
    const { info } = analyzed;
    if (analyzed.playlist) {
      const n = analyzed.picked.size;
      const total = analyzed.entries.reduce((s, e) => s + (e.duration || 0), 0);
      $('picker').innerHTML = `
        <div class="wd-row" style="margin-bottom:10px;flex-wrap:wrap"><div class="wd-grow"><h2 style="margin-bottom:2px">${esc(info.title || 'Playlist')}</h2>
          <div class="wd-small wd-muted">${esc([info.uploader || info.channel, `${analyzed.entries.length} videos`, total ? fmtDur(total) : ''].filter(Boolean).join(' · '))}</div></div>
          ${/[?&]v=/.test(analyzed.url) ? '<button class="wd-btn wd-btn-sm" id="pickOnlyOne">Only the video in the link</button>' : ''}</div>
        <div class="wd-row" style="gap:6px;margin-bottom:8px;flex-wrap:wrap">
          <button class="wd-btn wd-btn-sm" id="pickAll">Select all</button><button class="wd-btn wd-btn-sm" id="pickNone">Select none</button>
          <input class="wd-input" id="pickRange" placeholder="Range, e.g. 1-10,15" style="max-width:200px"><button class="wd-btn wd-btn-sm" id="pickRangeGo">Apply</button>
        </div>
        <div class="entries">${analyzed.entries.map((e) => `<label class="entry"><input type="checkbox" data-entry="${e.index}" ${analyzed.picked.has(e.index) ? 'checked' : ''}><span class="n">${e.index}</span><span class="t" title="${esc(e.title)}">${esc(e.title)}</span><span class="wd-small wd-muted">${fmtDur(e.duration)}</span></label>`).join('')}</div>
        <div class="wd-row" style="margin-top:14px"><span class="wd-small wd-muted">Uses the quality and format chosen above.</span><div class="wd-spacer"></div>
          <button class="wd-btn" id="pickCancel">Cancel</button><button class="wd-btn wd-btn-primary" id="pickGo" ${n ? '' : 'disabled'}>Download ${n} video${n === 1 ? '' : 's'}</button></div>`;
      return;
    }
    const { video, subs } = analyzed;
    $('picker').innerHTML = `
      <div class="media-head">${info.thumbnail ? `<img src="${esc(info.thumbnail)}" alt="" referrerpolicy="no-referrer">` : ''}
        <div class="wd-grow"><h2 style="margin-bottom:4px">${esc(info.title || analyzed.url)}</h2>
        <div class="wd-small wd-muted">${esc([info.uploader || info.channel, fmtDur(info.duration), info.extractor_key].filter(Boolean).join(' · '))}</div></div></div>
      <label class="wd-label">Video quality</label>
      <div class="choices">${video.map((c, i) => `<button class="choice" data-choice="${i}" aria-pressed="${c === choice}"><b>${esc(c.label)}</b><span>${esc(c.detail)}</span></button>`).join('')}</div>
      ${$('subs').checked ? `<label class="wd-label" style="margin-top:12px">Subtitles</label>${subs.length ? `<div class="subs">${subs.map((k) => `<label><input type="checkbox" data-sub="${esc(k)}" ${analyzed.pickedSubs.has(k) ? 'checked' : ''}>${esc(k)}</label>`).join('')}</div>` : '<div class="wd-small wd-muted">This video has no subtitles.</div>'}` : ''}
      <div class="wd-row" style="margin-top:14px;flex-wrap:wrap"><label class="wd-label" style="margin:0">Save as</label>
        <select class="wd-select" id="pickOut" style="width:auto">${[['mp4', 'MP4'], ['mkv', 'MKV'], ['webm', 'WebM']].map(([v, l]) => `<option value="${v}" ${v === $('vc').value ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <div class="wd-spacer"></div>
        <button class="wd-btn" id="pickCancel">Cancel</button><button class="wd-btn wd-btn-primary" id="pickGo">Download</button></div>`;
  }

  function parseRange(text, max) {
    const set = new Set();
    for (const part of text.split(',').map((s) => s.trim()).filter(Boolean)) {
      const m = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
      if (!m) throw new Error(`"${part}" is not a number or range`);
      const a = +m[1], b = m[2] ? +m[2] : a;
      for (let i = Math.min(a, b); i <= Math.max(a, b) && i <= max; i++) if (i >= 1) set.add(i);
    }
    return set;
  }

  $('picker').addEventListener('click', async (e) => {
    const c = e.target.closest('[data-choice]');
    if (c) { choice = analyzed.video[+c.dataset.choice]; renderPicker(); return; }
    const t = e.target;
    if (t.dataset.entry) { const i = +t.dataset.entry; t.checked ? analyzed.picked.add(i) : analyzed.picked.delete(i); renderPickerCount(); return; }
    if (t.dataset.sub) { t.checked ? analyzed.pickedSubs.add(t.dataset.sub) : analyzed.pickedSubs.delete(t.dataset.sub); return; }
    if (t.id === 'pickAll') { analyzed.entries.forEach((x) => analyzed.picked.add(x.index)); renderPicker(); return; }
    if (t.id === 'pickNone') { analyzed.picked.clear(); renderPicker(); return; }
    if (t.id === 'pickRangeGo') { try { analyzed.picked = parseRange($('pickRange').value, analyzed.entries.length); renderPicker(); } catch (err) { wd.ui.toast(err.message, 'error'); } return; }
    if (t.id === 'pickOnlyOne') { const url = analyzed.url; analyzed = null; analyze(url, true); return; }
    if (t.id === 'pickCancel') { analyzed = null; $('picker').hidden = true; return; }
    if (t.id !== 'pickGo') return;
    try {
      if (analyzed.playlist) {
        const items = [...analyzed.picked].sort((a, b) => a - b);
        const container = $('vc').value;
        const all = items.length === analyzed.entries.length;
        const args = [...commonArgs({ playlist: true, container }), ...presetFormat($('vq').value, container), '--yes-playlist', ...(all ? [] : ['--playlist-items', items.join(',')])];
        await enqueue({ url: analyzed.url, args, title: analyzed.info.title || 'Playlist', label: `Playlist · ${items.length} video${items.length === 1 ? '' : 's'} · ${$('vq').selectedOptions[0].textContent.split(' ')[0]} · ${container.toUpperCase()}`, playlist: true, count: items.length });
      } else {
        const out = $('pickOut').value;
        const langs = [...analyzed.pickedSubs].map((k) => k.replace(' (auto)', ''));
        const autoWas = $('autoSubs').checked;
        if ([...analyzed.pickedSubs].some((k) => k.includes('(auto)'))) $('autoSubs').checked = true;
        const args = [...commonArgs({ playlist: false, container: out, subLangs: langs.join(',') }), '--no-playlist', '-f', choice ? choice.id : 'bv*+ba/b', '--merge-output-format', out];
        $('autoSubs').checked = autoWas;
        await enqueue({ url: analyzed.url, args, title: analyzed.info.title, thumb: analyzed.info.thumbnail, label: `${choice ? choice.label : 'Best'} · ${out.toUpperCase()}${$('clipFrom').value || $('clipTo').value ? ' · clip' : ''}` });
      }
      analyzed = null;
      $('picker').hidden = true;
      $('url').value = '';
      // A clip range belongs to one video; don't carry it over to the next link.
      $('clipFrom').value = ''; $('clipTo').value = '';
    } catch (err) { wd.ui.toast(err.message, 'error'); }
  });
  function renderPickerCount() {
    const n = analyzed.picked.size, b = $('pickGo');
    b.disabled = !n; b.textContent = `Download ${n} video${n === 1 ? '' : 's'}`;
  }

  // --------------------------------------------------------------- the queue
  async function enqueue({ url, args, label, title, thumb, playlist, count, remote }) {
    const doc = await col.insert({ url, mode: 'video', label, title: title || null, thumb: thumb || null, status: 'queued', files: [], playlist: !!playlist, count: count || null, args: [...args, '--', url], remote: remote || null });
    downloads.unshift(doc);
    render();
    pump();
    return doc;
  }

  let pumping = false;
  async function pump() {
    if (pumping || !toolsReady) return;
    pumping = true;
    try {
      for (;;) {
        const active = downloads.filter((d) => d.status === 'running' || d.status === 'starting').length;
        if (active >= Number(S.conc || 2)) break;
        const next = downloads.filter((d) => d.status === 'queued').pop(); // oldest first
        if (!next) break;
        next.status = 'starting';
        await col.update(next._id, { status: 'starting' });
        try {
          const task = await wd.call('tools.run', { tool: 'yt-dlp', args: next.args });
          Object.assign(next, await col.update(next._id, { status: 'running', taskId: task.id }));
          track(next);
        } catch (err) {
          Object.assign(next, await col.update(next._id, { status: 'failed', error: err.message }));
        }
      }
    } finally { pumping = false; render(); }
  }

  function parseLine(state, line) {
    let m;
    if ((m = line.match(/^\[download\]\s+([\d.]+)%(?:\s+of\s+~?\s*(\S+))?(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/))) {
      state.progress = parseFloat(m[1]);
      state.size = m[2] || state.size;
      state.speed = m[3] && !m[3].startsWith('Unknown') ? m[3] : state.speed;
      state.eta = m[4] && m[4] !== 'Unknown' ? m[4] : state.eta;
      state.phase = null;
    } else if ((m = line.match(/^\[download\] Downloading (?:item|video) (\d+) of (\d+)/))) {
      state.item = +m[1]; state.of = +m[2];
    } else if ((m = line.match(/^\[(?:download|ExtractAudio)\] Destination: (.+)$/))) {
      state.file = m[1].split(/[\\/]/).pop();
    } else if ((m = line.match(/^\[Merger\] Merging formats into "(.+)"$/))) {
      state.file = m[1].split(/[\\/]/).pop(); state.phase = 'Merging…';
    } else if ((m = line.match(/^\[download\] (.+) has already been downloaded/))) {
      state.file = m[1].split(/[\\/]/).pop(); state.progress = 100;
    } else if (/^\[SponsorBlock\]|^\[ModifyChapters\]/.test(line)) {
      state.phase = 'Removing sponsors…';
    } else if (/^\[(ExtractAudio|EmbedThumbnail|EmbedSubtitle|Metadata|FixupM3u8|VideoConvertor|ThumbnailsConvertor)\]/.test(line)) {
      state.phase = 'Processing…';
    } else if (line.startsWith('ERROR:')) {
      state.error = line.replace(/^ERROR:\s*/, '');
    }
  }

  async function track(doc) {
    const state = (live[doc._id] = live[doc._id] || { progress: 0 });
    let cursor = 0;
    for (;;) {
      let task;
      try { task = await wd.call('tasks.get', { id: doc.taskId, since: cursor }); } catch (e) {
        Object.assign(doc, await col.update(doc._id, { status: 'failed', error: 'Interrupted (the app was closed)' }));
        delete live[doc._id]; render(); pump();
        return;
      }
      cursor = task.cursor;
      task.lines.forEach((l) => parseLine(state, l));
      if (task.status !== 'running') {
        const files = (task.outputFiles || []).filter((f) => !/\.(part|ytdl|json|description)$/i.test(f));
        const media = files.filter((f) => !/\.(jpe?g|png|webp|vtt|srt|ass|lrc)$/i.test(f));
        const status = task.status === 'done' ? 'done' : task.status;
        const error = status === 'failed' ? state.error || task.error || 'Download failed' : null;
        Object.assign(doc, await col.update(doc._id, { status, files: media.length ? media : files, error, file: state.file || null }));
        delete live[doc._id];
        render();
        if (status === 'done') {
          const name = doc.title || doc.file || (files[0] || '').split(/[\\/]/).pop() || doc.url;
          wd.notify('Download finished', name).catch(() => {});
          if (doc.remote) sendBack(doc);
        } else if (doc.remote) {
          wd.link.send(doc.remote.peer, 'vdl_status', { reqId: doc.remote.reqId, status, error }).catch(() => {});
        }
        pump();
        return;
      }
      render();
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  // ------------------------------------------------------ other devices (Device Link)
  async function linkOn() {
    try { const st = await wd.link.status(); return st.enabled; } catch (_) { return false; }
  }
  async function renderRemote() {
    $('remote').hidden = false;
    const el = $('remotePeers');
    if (!(await linkOn())) { el.innerHTML = '<div class="wd-notice">Turn on Device Link in Settings and pair a computer or Android phone first.</div>'; return; }
    const peers = (await wd.link.peers()).filter((p) => p.paired);
    el.innerHTML = peers.length ? `<label class="wd-label">Download on</label><select class="wd-select" id="remotePeer">${peers.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.online ? '' : ' (offline)'}</option>`).join('')}</select>`
      : '<div class="wd-notice">No paired devices yet. Pair one in Settings → Device Link.</div>';
    $('go').disabled = !peers.length;
  }
  async function sendRemote(url) {
    const peer = $('remotePeer') && $('remotePeer').value;
    if (!peer) return wd.ui.toast('Pick a device first', 'error');
    const reqId = Math.random().toString(36).slice(2);
    const opts = { quality: $('vq').value, container: $('vc').value, subs: $('subs').checked, meta: $('meta').checked, sponsor: $('sponsor').checked };
    try {
      await wd.link.send(peer, 'vdl_req', { reqId, url, opts });
      const name = $('remotePeer').selectedOptions[0].textContent;
      const doc = await col.insert({ url, mode: 'video', label: `Downloading on ${name}`, status: 'remote', files: [], remoteReq: { peer, reqId, at: Date.now() } });
      downloads.unshift(doc); render();
      $('url').value = '';
      wd.ui.toast(`Sent to ${name}. Keep Video Downloader open there.`, 'ok');
    } catch (err) { wd.ui.toast(err.message, 'error'); }
  }
  async function sendBack(doc) {
    let sent = 0;
    for (const f of doc.files || []) {
      try { await wd.link.sendFile(doc.remote.peer, f); sent++; } catch (err) { wd.ui.toast(`Could not send ${f.split(/[\\/]/).pop()}: ${err.message}`, 'error'); }
    }
    wd.link.send(doc.remote.peer, 'vdl_status', { reqId: doc.remote.reqId, status: 'done', files: sent }).catch(() => {});
    if (sent) wd.ui.toast(`Sent ${sent} file${sent === 1 ? '' : 's'} back to ${doc.remote.peerName}`, 'ok');
  }
  let handled = new Set();
  async function pollRemote() {
    if (!(await linkOn())) return;
    let msgs = [];
    try { msgs = await wd.link.inbox({ channel: 'vdl_req' }); } catch (_) { return; }
    for (const m of msgs.filter((x) => !x.outgoing && !handled.has(x.id))) {
      handled.add(m.id);
      await wd.kv.set('handledReqs', [...handled].slice(-200));
      if (!S.remote || !supported) continue;
      const p = m.payload || {};
      if (!/^https?:\/\//i.test(p.url || '')) continue;
      const o = p.opts || {};
      $('subs').checked = !!o.subs; $('meta').checked = o.meta !== false; $('sponsor').checked = !!o.sponsor;
      const container = ['mp4', 'mkv', 'webm'].includes(o.container) ? o.container : 'mp4';
      const quality = /^(best|\d{3,4})$/.test(o.quality || '') ? o.quality : '1080';
      const args = [...commonArgs({ playlist: false, container }), '--no-playlist', ...presetFormat(quality, container)];
      await enqueue({ url: p.url, args, label: `For ${m.peerName} · ${quality === 'best' ? 'best' : quality + 'p'} · ${container.toUpperCase()}`, remote: { peer: m.peerId, peerName: m.peerName, reqId: p.reqId } });
      wd.ui.toast(`${m.peerName} asked to download a video`, 'ok');
    }
    // Status replies for requests this device sent.
    let replies = [];
    try { replies = await wd.link.inbox({ channel: 'vdl_status' }); } catch (_) { return; }
    for (const r of replies.filter((x) => !x.outgoing)) {
      const d = downloads.find((x) => x.status === 'remote' && x.remoteReq && x.remoteReq.reqId === r.payload.reqId);
      if (!d) continue;
      const status = r.payload.status === 'done' ? 'done' : 'failed';
      Object.assign(d, await col.update(d._id, { status, error: r.payload.error || null, label: status === 'done' ? `Received from ${r.peerName} · see Received files` : d.label }));
      render();
    }
  }

  // -------------------------------------------------------------- rendering
  function render() {
    const list = $('list');
    const q = $('search').value.trim().toLowerCase();
    const shown = downloads.filter((d) => !q || [d.title, d.file, d.url, d.label].some((x) => String(x || '').toLowerCase().includes(q)));
    const queued = downloads.filter((d) => d.status === 'queued').length;
    const running = downloads.filter((d) => d.status === 'running' || d.status === 'starting').length;
    $('queueBadge').hidden = !queued && !running;
    $('queueBadge').textContent = `${running} downloading${queued ? ` · ${queued} waiting` : ''}`;
    if (!shown.length) {
      list.innerHTML = `<div class="wd-empty"><div class="wd-empty-icon">🎬</div>${q ? 'No downloads match.' : 'Paste a link above to start.'}</div>`;
      return;
    }
    list.innerHTML = shown.map((d) => {
      const s = live[d._id];
      const name = (s && s.file) || d.title || d.file || d.url;
      let body = '', actions = '';
      if (d.status === 'running' || d.status === 'starting') {
        const pct = s ? s.progress || 0 : 0;
        const indet = !s || (!s.progress && !s.phase) || s.phase;
        body = `<div class="wd-progress ${indet ? 'wd-indeterminate' : ''}" style="margin-top:8px"><div style="width:${pct}%"></div></div>
          <div class="progress-line"><span>${s && s.phase ? esc(s.phase) : pct.toFixed(1) + '%'}</span>
          ${s && s.of ? `<span>item ${s.item}/${s.of}</span>` : ''}
          ${s && s.size ? `<span>${esc(s.size)}</span>` : ''}${s && s.speed ? `<span>${esc(s.speed)}</span>` : ''}${s && s.eta ? `<span>ETA ${esc(s.eta)}</span>` : ''}</div>`;
        actions = `<button class="wd-btn wd-btn-sm" data-cancel="${d._id}">Cancel</button>`;
      } else if (d.status === 'queued') {
        body = `<div class="wd-small wd-muted">${esc(d.label || '')} · waiting</div>`;
        actions = `<button class="wd-btn wd-btn-sm" data-unqueue="${d._id}">Cancel</button>`;
      } else if (d.status === 'remote') {
        body = `<div class="wd-small wd-muted">${esc(d.label)} · ${wd.ui.timeAgo(d._createdAt)}</div>`;
      } else if (d.status === 'done') {
        body = `<div class="wd-small wd-muted">${esc(d.label || '')}${d.remote ? ' · sent back to ' + esc(d.remote.peerName) : ''} · ${wd.ui.timeAgo(d._updatedAt)}</div>`;
        actions = d.files && d.files.length && !d.playlist
          ? `<button class="wd-btn wd-btn-sm" data-open="${d._id}">Play</button><button class="wd-btn wd-btn-sm" data-reveal="${d._id}">Show</button>`
          : (d.remoteReq ? '' : '<button class="wd-btn wd-btn-sm" data-folder="1">Open folder</button>');
      } else {
        body = `<div class="wd-small" style="color:var(--wd-red)">${esc(d.error || d.status)}</div>`;
        actions = d.args ? `<button class="wd-btn wd-btn-sm" data-retry="${d._id}">Retry</button>` : `<button class="wd-btn wd-btn-sm" data-edit="${d._id}">Try again</button>`;
      }
      const badge = d.status === 'done' ? '<span class="wd-badge wd-badge-green">Done</span>'
        : d.status === 'cancelled' ? '<span class="wd-badge">Cancelled</span>'
          : d.status === 'failed' ? '<span class="wd-badge wd-badge-red">Failed</span>'
            : d.status === 'queued' ? '<span class="wd-badge">Queued</span>'
              : d.status === 'remote' ? '<span class="wd-badge wd-badge-blue">On another device</span>' : '';
      return `<div class="wd-item dl">
        <div class="kind">${d.mode === 'audio' ? '🎵' : d.playlist ? '📃' : '🎬'}</div>
        <div class="wd-grow" style="min-width:0"><div class="wd-row"><div class="title wd-ellipsis wd-grow" title="${esc(name)}">${esc(name)}</div>${badge}</div>${body}</div>
        <div class="wd-row">${actions}<button class="wd-btn wd-btn-sm wd-btn-ghost" data-copy="${d._id}" title="Copy link">🔗</button><button class="wd-btn wd-btn-sm wd-btn-ghost" data-remove="${d._id}" title="Remove from list">✕</button></div>
      </div>`;
    }).join('');
  }

  $('list').addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const find = (id) => downloads.find((d) => d._id === id);
    try {
      if (t.dataset.cancel) await wd.tools.cancel(find(t.dataset.cancel).taskId);
      if (t.dataset.unqueue) { const d = find(t.dataset.unqueue); Object.assign(d, await col.update(d._id, { status: 'cancelled' })); render(); }
      if (t.dataset.reveal) await wd.files.reveal(find(t.dataset.reveal).files[0]);
      if (t.dataset.open) await wd.files.open(find(t.dataset.open).files[0]);
      if (t.dataset.folder) await wd.files.openFolder();
      if (t.dataset.copy) { await navigator.clipboard.writeText(find(t.dataset.copy).url); wd.ui.toast('Link copied', 'ok'); }
      if (t.dataset.retry) {
        const d = find(t.dataset.retry);
        Object.assign(d, await col.update(d._id, { status: 'queued', error: null }));
        live[d._id] = { progress: 0 };
        render(); pump();
      }
      if (t.dataset.edit) { const d = find(t.dataset.edit); $('url').value = d.url; $('url').focus(); }
      if (t.dataset.remove) {
        const d = find(t.dataset.remove);
        if (d.status === 'running') await wd.tools.cancel(d.taskId).catch(() => {});
        await col.remove(d._id);
        downloads = downloads.filter((x) => x !== d);
        render();
      }
    } catch (err) { wd.ui.toast(err.message, 'error'); }
  });

  // ------------------------------------------------------------------ forms
  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('url').value.trim();
    if (!/^https?:\/\//i.test(url)) { wd.ui.toast('Paste a full http(s) link', 'error'); return; }
    if (!supported) return sendRemote(url);
    if (!(await checkTools())) return;
    const tpl = templates.find((x) => x.id === $('tplSel').value);
    if (tpl) {
      try {
        const own = splitArgs(tpl.args);
        const args = ['--newline', '--no-colors', ...(own.includes('-o') || own.includes('--output') ? [] : ['-o', outTemplate(false)]), ...own];
        await enqueue({ url, args, label: `Template · ${tpl.name}` });
        $('url').value = '';
      } catch (err) { wd.ui.toast(err.message, 'error'); }
      return;
    }
    await analyze(url);
  });

  $('paste').onclick = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      const m = text.match(/https?:\/\/\S+/);
      if (!m) return wd.ui.toast('No link on the clipboard');
      $('url').value = m[0];
    } catch (_) { wd.ui.toast('Clipboard is not available here. Long-press the box to paste.', 'error'); }
  };
  $('advToggle').onclick = () => { const a = $('adv'); a.hidden = !a.hidden; $('advToggle').textContent = a.hidden ? 'More options ▾' : 'Fewer options ▴'; };
  $('search').oninput = render;
  $('clearDone').onclick = async () => {
    const keep = (d) => ['running', 'starting', 'queued', 'remote'].includes(d.status);
    for (const d of downloads.filter((x) => !keep(x))) await col.remove(d._id);
    downloads = downloads.filter(keep);
    render();
  };
  $('openFolder').onclick = () => wd.files.openFolder().catch((e) => wd.ui.toast(e.message, 'error'));

  // ------------------------------------------------------- settings & templates
  const saveSettings = () => wd.kv.set('settings', S).catch(() => {});
  function fillTemplates() {
    const sel = $('tplSel'), cur = sel.value;
    sel.innerHTML = '<option value="">None (use the options)</option>' + templates.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
    sel.value = templates.some((t) => t.id === cur) ? cur : '';
    $('tplList').innerHTML = templates.map((t) => `<div class="tpl"><div class="wd-grow"><b>${esc(t.name)}</b><br><code>${esc(t.args)}</code></div><button class="wd-btn wd-btn-sm wd-btn-ghost" data-deltpl="${esc(t.id)}">Delete</button></div>`).join('') || '<div class="wd-small wd-muted">No templates.</div>';
  }
  $('btnSettings').onclick = () => {
    $('sConc').value = String(S.conc); $('sName').value = S.name; $('sRate').value = S.rate; $('sCookies').value = S.cookies; $('sRemote').checked = !!S.remote;
    fillTemplates();
    $('dlgSettings').showModal();
  };
  $('sDone').onclick = () => $('dlgSettings').close();
  for (const [id, key] of [['sConc', 'conc'], ['sName', 'name'], ['sRate', 'rate'], ['sCookies', 'cookies'], ['sRemote', 'remote']]) {
    $(id).onchange = (e) => { S[key] = e.target.type === 'checkbox' ? e.target.checked : key === 'conc' ? Number(e.target.value) : e.target.value; saveSettings(); if (key === 'conc') pump(); };
  }
  $('tplAdd').onclick = async () => {
    const name = $('tplName').value.trim(), args = $('tplArgs').value.trim();
    if (!name || !args) return wd.ui.toast('Give the template a name and options', 'error');
    try { splitArgs(args); } catch (err) { return wd.ui.toast(err.message, 'error'); }
    templates.push({ id: 't' + Date.now().toString(36), name, args });
    await wd.kv.set('templates', templates);
    $('tplName').value = ''; $('tplArgs').value = '';
    fillTemplates();
  };
  $('tplList').addEventListener('click', async (e) => {
    const id = e.target.dataset.deltpl;
    if (!id) return;
    templates = templates.filter((t) => t.id !== id);
    await wd.kv.set('templates', templates);
    fillTemplates();
  });

  // ------------------------------------------------------------------- init
  (async () => {
    try { Object.assign(S, (await wd.kv.get('settings', {})) || {}); } catch (_) {}
    try { const t = await wd.kv.get('templates', null); if (Array.isArray(t)) templates = t; } catch (_) {}
    try { handled = new Set((await wd.kv.get('handledReqs', [])) || []); } catch (_) {}
    fillTemplates();
    downloads = await col.find(null, { sort: '-_createdAt', limit: 150 });
    for (const d of downloads.filter((x) => x.status === 'starting')) Object.assign(d, await col.update(d._id, { status: 'queued' }));
    render();
    await checkTools();
    downloads.filter((d) => d.status === 'running' && d.taskId).forEach(track);
    pump();
    pollRemote();
    setInterval(pollRemote, 5000);
  })();
})();
