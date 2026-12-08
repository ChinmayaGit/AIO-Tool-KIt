(() => {
  const wd = window.webdeck;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);
  const toast = (m, k) => wd.ui.toast(m, k);
  const fail = (e) => toast(e.message || String(e), 'error');
  const vids = wd.db.collection('videos');
  const histDb = wd.db.collection('history');
  const video = $('video');
  const VIDEO_EXT = ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'ogv', '3gp', 'wmv', 'flv', 'ts', 'mts', 'm2ts', 'mpg', 'mpeg'];
  const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus', 'oga'];
  const PLAYABLE = ['mp4', 'm4v', 'mov', 'webm', 'ogv', '3gp', ...AUDIO_EXT];
  const SUB_EXT = ['srt', 'vtt', 'ass', 'ssa'];
  const fmtT = (s) => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };
  const dirOf = (p) => p.replace(/[\\/][^\\/]*$/, '');
  const baseOf = (p) => p.split(/[\\/]/).pop();
  const stem = (n) => n.replace(/\.[^.]+$/, '');

  // ================================================================ library
  let list = [];
  let view = 'library';
  async function load() { list = await vids.find(); render(); }
  function render() {
    const q = $('filter').value.toLowerCase();
    const folder = $('folderSel').value;
    const sort = $('sort').value;
    const folders = [...new Set(list.map((v) => v.folder).filter(Boolean))].sort();
    const fv = $('folderSel').value;
    $('folderSel').innerHTML = `<option value="">All folders</option>${folders.map((f) => `<option value="${esc(f)}" ${f === fv ? 'selected' : ''}>${esc(f)}</option>`).join('')}`;
    $('folderSel').hidden = !folders.length;
    const shown = visible(q, folder, sort);
    $('sub').textContent = list.length ? `${list.length} item${list.length === 1 ? '' : 's'}` : 'Your videos, resumed where you left off';
    $('grid').innerHTML = shown.map((v) => `<div class="vid" data-id="${v._id}">
      <div class="thumb" ${v.poster ? `style="background-image:url('${esc(v.poster)}')"` : ''}>${v.poster ? '' : AUDIO_EXT.includes(v.ext) ? '🎵' : '🎬'}${v.duration ? `<span class="len">${fmtT(v.duration)}</span>` : ''}</div>
      <div class="prog"><div style="width:${v.finished ? 100 : v.duration ? Math.min(100, ((v.position || 0) / v.duration) * 100) : 0}%"></div></div>
      <div class="meta"><div class="wd-ellipsis" title="${esc(v.name)}">${v.finished ? '✓ ' : ''}${esc(v.name)}</div>
        <div class="wd-row wd-small wd-muted" style="gap:6px">${esc(v.folder || '')}${PLAYABLE.includes(v.ext) || v.playPath ? '' : '<span class="wd-badge wd-badge-amber" title="Will be converted when you play it">needs convert</span>'}</div></div>
      <button class="x" data-rm="${v._id}" title="Remove from library">✕</button></div>`).join('') ||
      '<div class="wd-empty" style="grid-column:1/-1"><div class="wd-empty-icon">📼</div>Add videos, music or a whole folder. Playback resumes where you stopped.</div>';
  }
  function visible(q = $('filter').value.toLowerCase(), folder = $('folderSel').value, sort = $('sort').value) {
    return list.filter((v) => (!q || v.name.toLowerCase().includes(q)) && (!folder || v.folder === folder)).sort((a, b) =>
      sort === 'name' ? a.name.localeCompare(b.name, undefined, { numeric: true }) : sort === 'added' ? b._createdAt.localeCompare(a._createdAt)
        : sort === 'unwatched' ? (!!a.finished - !!b.finished) || (a.position ? 1 : 0) - (b.position ? 1 : 0) || a.name.localeCompare(b.name, undefined, { numeric: true })
          : (b.watchedAt || '').localeCompare(a.watchedAt || ''));
  }
  $('filter').oninput = render;
  $('sort').onchange = render;
  $('folderSel').onchange = render;

  async function add(files, folder) {
    const known = new Set(list.map((v) => v.path));
    let n = 0;
    for (const f of files) {
      if (known.has(f.path) || ![...VIDEO_EXT, ...AUDIO_EXT].includes(f.ext)) continue;
      await vids.insert({ path: f.path, name: stem(f.name), ext: f.ext, size: f.size, folder: folder || '', position: 0 });
      n++;
    }
    await load();
    toast(n ? `Added ${n} item${n === 1 ? '' : 's'}` : 'Nothing new found', n ? 'ok' : undefined);
  }
  $('addFolder').onclick = async () => { try { const r = await wd.files.pickFolder({ extensions: [...VIDEO_EXT, ...AUDIO_EXT, ...SUB_EXT] }); if (r) await add(r.files, r.name); } catch (e) { fail(e); } };
  $('addFiles').onclick = async () => { try { await add(await wd.files.pick({ type: 'media', multiple: true, remember: true })); } catch (e) { fail(e); } };
  $('grid').addEventListener('click', async (e) => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { e.stopPropagation(); await vids.remove(rm.dataset.rm); return load(); }
    const card = e.target.closest('[data-id]');
    if (!card) return;
    const items = visible();
    // Like IINA: the rest of the folder becomes the playlist.
    const v = list.find((x) => x._id === card.dataset.id);
    const sameFolder = list.filter((x) => x.folder === v.folder && v.folder).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const pl = sameFolder.length > 1 ? sameFolder : items;
    open(pl, pl.findIndex((x) => x._id === v._id));
  });
  $('urlForm').onsubmit = (e) => {
    e.preventDefault();
    const u = $('url').value.trim();
    if (!/^https?:\/\//.test(u)) return toast('Paste a link starting with http', 'error');
    open([{ url: u, name: decodeURIComponent(u.split('/').pop().split('?')[0]) || u, ext: (u.match(/\.(\w+)(\?|$)/) || [])[1] || 'mp4' }], 0);
  };

  // ---- history
  async function renderHistory() {
    const q = $('hFilter').value.toLowerCase();
    const items = (await histDb.find(null, { sort: '-at', limit: 2000 }).catch(() => [])).filter((h) => !q || h.name.toLowerCase().includes(q));
    let day = '';
    $('history').innerHTML = items.map((h) => {
      const d = new Date(h.at).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
      const head = d !== day ? `<div class="day">${(day = d)}</div>` : '';
      return `${head}<div class="row" data-h="${h._id}">${h.poster ? `<img src="${esc(h.poster)}" alt="">` : '<span class="ph">🎬</span>'}
        <div style="flex:1;min-width:0"><div class="wd-ellipsis">${esc(h.name)}</div><div class="wd-small wd-muted">${new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · watched to ${fmtT(h.position)}${h.duration ? ` of ${fmtT(h.duration)}` : ''}${h.url ? ' · link' : ''}</div></div>
        <button class="wd-btn wd-btn-sm wd-btn-ghost" data-hrm="${h._id}">✕</button></div>`;
    }).join('') || '<div class="wd-empty">Everything you play is listed here, with where you stopped.</div>';
  }
  $('history').addEventListener('click', async (e) => {
    const rm = e.target.closest('[data-hrm]');
    if (rm) { await histDb.remove(rm.dataset.hrm); return renderHistory(); }
    const row = e.target.closest('[data-h]');
    if (!row) return;
    const h = await histDb.get(row.dataset.h);
    const v = h.path ? list.find((x) => x.path === h.path) : null;
    open([v || { path: h.path, url: h.url, name: h.name, ext: h.ext || 'mp4', position: h.position }], 0, { at: h.position });
  });
  $('hFilter').oninput = renderHistory;
  $('hClear').onclick = async () => { if (confirm('Clear the whole history?')) { await histDb.clear(); renderHistory(); } };
  $('tabs').onclick = (e) => {
    const b = e.target.closest('[data-view]');
    if (!b) return;
    view = b.dataset.view;
    for (const x of $('tabs').children) x.setAttribute('aria-selected', String(x === b));
    $('v-library').hidden = view !== 'library';
    $('v-history').hidden = view !== 'history';
    if (view === 'history') renderHistory();
  };

  // ================================================================ player state
  let playlist = [], idx = -1, item = null;
  let hls = null;
  let histId = null;
  let repeat = 'off', shuffle = false, autoNext = true;
  const vf = { brightness: 100, contrast: 100, saturate: 100, hue: 0, rotate: 0, flipH: false, flipV: false, zoom: 1, aspect: 'default' };
  let subStyle = { size: 100, color: '#ffffff', bg: 0.55, line: 'auto' };
  let subDelay = 0;
  let loadedSubs = []; // {label, track, cues:[{start,end,text}]}
  let ab = { a: null, b: null };
  let chapters = [];
  let toolsOk = null;

  async function toolsReady() {
    if (toolsOk !== null) return toolsOk;
    try { const s = await wd.tools.status(); toolsOk = !!(s.supported !== false && s.ffmpeg && s.ffmpeg.installed); } catch { toolsOk = false; }
    return toolsOk;
  }

  function osd(text) {
    $('osd').textContent = text;
    $('osd').style.opacity = 1;
    clearTimeout(osd.t);
    osd.t = setTimeout(() => ($('osd').style.opacity = 0), 1200);
  }

  async function srcFor(it) {
    if (it.url) return it.url;
    return (await wd.files.url(it.playPath || it.path)).url;
  }

  async function open(pl, i, opts = {}) {
    playlist = pl.slice();
    idx = i < 0 ? 0 : i;
    $('pw').hidden = false;
    await load_(opts);
  }

  async function load_(opts = {}) {
    await saveProgress();
    item = playlist[idx];
    if (!item) return;
    histId = null;
    ab = { a: null, b: null };
    chapters = item.chapters || [];
    clearSubs();
    subDelay = 0;
    if (hls) { hls.destroy(); hls = null; }
    const isAudio = AUDIO_EXT.includes(item.ext);
    $('pw').classList.toggle('music', isAudio);
    $('artBox').textContent = '🎵';
    $('artBox').style.backgroundImage = '';
    $('ptitle').textContent = item.name;
    document.title = `${item.name} · Video Player`;
    if (!item.url && !PLAYABLE.includes(item.ext) && !item.playPath) {
      const ok = await offerConvert(item);
      if (!ok) return;
    }
    try {
      const src = await srcFor(item);
      if (/\.m3u8(\?|$)/i.test(src) && !video.canPlayType('application/vnd.apple.mpegurl') && window.Hls && window.Hls.isSupported()) {
        hls = new window.Hls();
        hls.loadSource(src);
        hls.attachMedia(video);
      } else video.src = src;
      preview.src = /\.m3u8/i.test(src) ? '' : src;
      const at = opts.at != null ? opts.at : item.position > 3 && !item.finished ? item.position : 0;
      if (at) video.currentTime = at;
      video.playbackRate = +$('speed').value;
      applyFilters();
      await video.play();
      if (at > 5) osd(`Resumed at ${fmtT(at)}`);
    } catch (err) {
      if (err.name !== 'AbortError' && err.name !== 'NotAllowedError') fail(err);
    }
    setMediaSession();
    renderMarks();
    if (!$('side').hidden) renderSide();
    // Background work: subtitles next to the file, and chapters / embedded tracks via FFmpeg.
    if (item.path) {
      autoSubs(item).catch(() => {});
      probe(item).then(() => { renderMarks(); if (!$('side').hidden) renderSide(); }).catch(() => {});
    }
  }

  // ---- conversion for formats the web view can't decode (IINA plays them through mpv; here FFmpeg converts once)
  async function offerConvert(it) {
    if (!(await toolsReady())) {
      toast(`.${it.ext} files can't play in the built-in player. Install FFmpeg in Settings > Tools to convert them, or use Video Toolkit.`, 'error');
      closePlayer();
      return false;
    }
    if (!confirm(`"${it.name}" is a .${it.ext} file, which this player can't decode directly.\n\nConvert it to MP4 now? Most files only need repackaging, which takes seconds.`)) { closePlayer(); return false; }
    const outName = `${it.name.replace(/[\\/:*?"<>|]/g, '_')}.mp4`;
    const dir = await wd.files.downloadsDir();
    const outPath = `${dir}/Converted/${outName}`;
    osd('Converting… 0%');
    let dur = 0;
    const onLine = (l) => {
      const d = l.match(/Duration: (\d+):(\d+):(\d+\.\d+)/);
      if (d) dur = +d[1] * 3600 + +d[2] * 60 + +d[3];
      const t = l.match(/time=(\d+):(\d+):(\d+\.\d+)/);
      if (t && dur) { $('osd').textContent = `Converting… ${Math.min(99, Math.round(((+t[1] * 3600 + +t[2] * 60 + +t[3]) / dur) * 100))}%`; $('osd').style.opacity = 1; }
    };
    // Try a fast remux first; fall back to re-encoding (H.264/AAC).
    let r = await wd.tools.run('ffmpeg', ['-y', '-hide_banner', '-i', it.path, '-map', '0:v:0?', '-map', '0:a?', '-c', 'copy', '-c:a', 'aac', '-movflags', '+faststart', outName], { subdir: 'Converted', onLine }).catch((e) => ({ status: 'failed', error: e.message }));
    if (r.status !== 'done' || !(await canPlay(outPath))) {
      r = await wd.tools.run('ffmpeg', ['-y', '-hide_banner', '-i', it.path, '-map', '0:v:0?', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outName], { subdir: 'Converted', onLine }).catch((e) => ({ status: 'failed', error: e.message }));
    }
    if (r.status !== 'done') { toast(`Conversion failed${r.error ? ': ' + r.error : ''}`, 'error'); closePlayer(); return false; }
    it.playPath = outPath;
    if (it._id) await vids.update(it._id, { playPath: outPath });
    osd('Converted');
    return true;
  }
  async function canPlay(path) {
    try {
      const v = document.createElement('video');
      v.src = (await wd.files.url(path)).url;
      return await new Promise((res) => { v.onloadedmetadata = () => res(v.videoWidth > 0 || v.duration > 0); v.onerror = () => res(false); setTimeout(() => res(false), 8000); });
    } catch { return false; }
  }

  // ---- FFmpeg probe: chapters and embedded subtitle streams
  async function probe(it) {
    if (it.probed || !(await toolsReady())) return;
    const lines = [];
    const r = await wd.tools.run('ffmpeg', ['-hide_banner', '-i', it.path, '-f', 'ffmetadata', '-'], { subdir: 'Cache', onLine: (l) => lines.push(l) }).catch(() => null);
    if (!r) return;
    const all = (r.lines && r.lines.length ? r.lines : lines).map((l) => (typeof l === 'string' ? l : l.text || ''));
    const ch = [];
    let curr = null, tb = 1 / 1000;
    for (const l of all) {
      if (l.trim() === '[CHAPTER]') { curr = {}; ch.push(curr); continue; }
      if (!curr) continue;
      const m = l.match(/^(TIMEBASE|START|END|title)=(.*)$/);
      if (!m) continue;
      if (m[1] === 'TIMEBASE') { const [a, b] = m[2].split('/').map(Number); tb = a / b; curr.tb = tb; }
      if (m[1] === 'START') curr.start = +m[2];
      if (m[1] === 'END') curr.end = +m[2];
      if (m[1] === 'title') curr.title = m[2].replace(/\\(.)/g, '$1');
    }
    it.chapters = ch.filter((c) => c.start != null).map((c, i) => ({ t: c.start * (c.tb || tb), end: c.end * (c.tb || tb), title: c.title || `Chapter ${i + 1}` }));
    it.subStreams = [];
    let si = 0;
    for (const l of all) {
      const m = l.match(/Stream #\d+:(\d+)(?:\[\w+\])?(?:\((\w+)\))?: Subtitle: (\w+)/);
      if (m) it.subStreams.push({ index: si++, lang: m[2] || '', codec: m[3], text: !/pgs|dvd_sub|dvb_sub|hdmv/i.test(m[3]) });
    }
    it.audioStreams = all.filter((l) => /Stream #\d+:\d+.*: Audio:/.test(l)).map((l) => (l.match(/\((\w+)\): Audio: (\w+)/) || [0, '', (l.match(/Audio: (\w+)/) || [])[1]]).slice(1).filter(Boolean).join(' '));
    it.probed = true;
    if (it === item) chapters = it.chapters;
    if (it._id) vids.update(it._id, { chapters: it.chapters, subStreams: it.subStreams, audioStreams: it.audioStreams, probed: true }).catch(() => {});
  }

  // ================================================================ subtitles
  function clearSubs() {
    // Tracks made with addTextTrack can't be removed, so empty and hide them.
    for (const t of [...video.textTracks]) { t.mode = 'hidden'; for (const c of [...(t.cues || [])]) t.removeCue(c); t.mode = 'disabled'; }
    loadedSubs = [];
  }
  function parseTime(t) { const m = t.trim().replace(',', '.').match(/(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/); return m ? (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] : 0; }
  function parseSubs(text, ext) {
    const cues = [];
    text = text.replace(/^﻿/, '').replace(/\r/g, '');
    if (ext === 'ass' || ext === 'ssa') {
      let fmt = null;
      for (const l of text.split('\n')) {
        if (/^Format:/i.test(l) && !fmt) { fmt = l.slice(7).split(',').map((s) => s.trim().toLowerCase()); continue; }
        if (!/^Dialogue:/i.test(l) || !fmt) continue;
        const parts = l.slice(9).split(',');
        const rec = {};
        fmt.forEach((k, i) => (rec[k] = i === fmt.length - 1 ? parts.slice(i).join(',') : parts[i]));
        cues.push({ start: parseTime(rec.start), end: parseTime(rec.end), text: (rec.text || '').replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').trim() });
      }
      return cues;
    }
    for (const block of text.split(/\n\n+/)) {
      const m = block.match(/((?:\d+:)?\d+:\d+[.,]\d+)\s*-->\s*((?:\d+:)?\d+:\d+[.,]\d+)[^\n]*\n([\s\S]*)/);
      if (m) cues.push({ start: parseTime(m[1]), end: parseTime(m[2]), text: m[3].replace(/<(?!\/?(i|b|u)>)[^>]+>/g, '').trim() });
    }
    return cues;
  }
  function addSubs(label, cues, select = true) {
    if (!cues.length) { toast(`No subtitles found in ${label}`, 'error'); return; }
    const track = video.addTextTrack('subtitles', label);
    const sub = { label, track, cues };
    loadedSubs.push(sub);
    fillTrack(sub);
    if (select) selectSub(loadedSubs.length - 1);
    if (!$('side').hidden) renderSide();
  }
  function fillTrack(sub) {
    for (const c of [...(sub.track.cues || [])]) sub.track.removeCue(c);
    for (const c of sub.cues) {
      const cue = new VTTCue(Math.max(0, c.start + subDelay), Math.max(0.01, c.end + subDelay), c.text);
      if (subStyle.line !== 'auto') { cue.line = +subStyle.line; cue.snapToLines = false; }
      sub.track.addCue(cue);
    }
  }
  function selectSub(i) {
    loadedSubs.forEach((s, k) => (s.track.mode = k === i ? 'showing' : 'disabled'));
    $('btnSubs').classList.toggle('on', i >= 0);
    if (i >= 0) osd(`Subtitles: ${loadedSubs[i].label}`);
  }
  function shiftSubs(d) {
    subDelay = Math.round((subDelay + d) * 10) / 10;
    loadedSubs.forEach(fillTrack);
    osd(`Subtitle delay ${subDelay > 0 ? '+' : ''}${subDelay.toFixed(1)} s`);
    if (!$('side').hidden) renderSide();
  }
  function applySubStyle() {
    document.documentElement.style.setProperty('--sub-size', `${subStyle.size}%`);
    document.documentElement.style.setProperty('--sub-color', subStyle.color);
    document.documentElement.style.setProperty('--sub-bg', `rgba(0,0,0,${subStyle.bg})`);
    loadedSubs.forEach(fillTrack);
  }
  async function loadSubFile(path, name) {
    const text = await (await fetch((await wd.files.url(path)).url)).text();
    addSubs(name, parseSubs(text, (name.split('.').pop() || '').toLowerCase()));
  }
  // IINA-style matching: subtitle files in the same folder whose name starts with the video's name.
  async function autoSubs(it) {
    const dir = dirOf(it.path);
    let files = [];
    try { files = await wd.files.list(dir, { extensions: SUB_EXT, recursive: false }); } catch { return; }
    if (it !== item) return;
    const base = stem(baseOf(it.path)).toLowerCase();
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const matches = files.filter((f) => { const n = stem(f.name).toLowerCase(); return n === base || n.startsWith(base + '.') || norm(n).startsWith(norm(base)); });
    let first = true;
    for (const f of matches.slice(0, 6)) {
      const lang = (stem(f.name).slice(base.length).replace(/^[._\- ]+/, '') || 'default');
      await loadSubFile(f.path, `${lang} (${f.ext})`).catch(() => {});
      if (!first) loadedSubs[loadedSubs.length - 1].track.mode = 'disabled';
      first = false;
    }
  }
  async function extractEmbedded(s) {
    osd('Extracting subtitles…');
    const name = `${stem(baseOf(item.path)).replace(/[\\/:*?"<>|]/g, '_')}.${s.index}.vtt`;
    const r = await wd.tools.run('ffmpeg', ['-y', '-hide_banner', '-i', item.path, '-map', `0:s:${s.index}`, '-f', 'webvtt', name], { subdir: 'Subtitles' }).catch((e) => ({ status: 'failed', error: e.message }));
    if (r.status !== 'done') return toast('Could not extract that subtitle track', 'error');
    const dir = await wd.files.downloadsDir();
    await loadSubFile(`${dir}/Subtitles/${name}`, `${s.lang || 'Track ' + (s.index + 1)} (embedded)`);
  }

  // ---- online search (OpenSubtitles.org REST; searches by file hash like IINA, then by name)
  const LANGS = [['eng', 'English'], ['spa', 'Spanish'], ['fre', 'French'], ['ger', 'German'], ['ita', 'Italian'], ['por', 'Portuguese'], ['pob', 'Portuguese (BR)'], ['hin', 'Hindi'], ['ara', 'Arabic'], ['chi', 'Chinese'], ['jpn', 'Japanese'], ['kor', 'Korean'], ['rus', 'Russian'], ['tur', 'Turkish'], ['dut', 'Dutch'], ['pol', 'Polish'], ['swe', 'Swedish'], ['ind', 'Indonesian'], ['vie', 'Vietnamese'], ['ben', 'Bengali'], ['tam', 'Tamil'], ['tel', 'Telugu']];
  $('ssLang').innerHTML = LANGS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('');
  async function osHash(it) {
    // OpenSubtitles hash: file size + sum of the first and last 64 KB as little-endian 64-bit words.
    const url = (await wd.files.url(it.path)).url;
    const size = it.size || +(await fetch(url, { method: 'HEAD' })).headers.get('content-length');
    if (!size || size < 131072) return null;
    const part = async (start) => new Uint8Array(await (await fetch(url, { headers: { Range: `bytes=${start}-${start + 65535}` } })).arrayBuffer());
    const [a, b] = await Promise.all([part(0), part(size - 65536)]);
    if (a.length !== 65536 || b.length !== 65536) return null;
    let h = BigInt(size);
    for (const buf of [a, b]) {
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      for (let i = 0; i < 65536; i += 8) h = (h + dv.getBigUint64(i, true)) & 0xffffffffffffffffn;
    }
    return { hash: h.toString(16).padStart(16, '0'), size };
  }
  async function osSearch(q, lang) {
    $('ssList').innerHTML = '<div class="wd-muted">Searching…</div>';
    const headers = { 'X-User-Agent': 'TemporaryUserAgent' };
    const get = async (path) => { const r = await wd.net.fetch(`https://rest.opensubtitles.org/search/${path}/sublanguageid-${lang}`, { headers, timeout: 20 }); return r.ok ? JSON.parse(r.text || '[]') : []; };
    let res = [];
    let byHash = false;
    try {
      if (item.path && !item.url) {
        const h = await osHash(item).catch(() => null);
        if (h) { res = await get(`moviebytesize-${h.size}/moviehash-${h.hash}`); byHash = res.length > 0; }
      }
      if (!res.length) res = await get(`query-${encodeURIComponent(q.toLowerCase())}`);
    } catch (e) { $('ssList').innerHTML = `<div class="wd-error">${esc(e.message)}</div>`; return; }
    $('ssInfo').textContent = byHash ? 'Exact matches for this file (by file hash):' : res.length ? `${res.length} results by name. Pick one with the same release name as your file for the best timing.` : '';
    $('ssList').innerHTML = res.slice(0, 60).map((s, i) => `<div class="wd-row" style="padding:7px 4px;border-bottom:1px solid var(--wd-border);gap:8px"><div style="flex:1;min-width:0"><div class="wd-ellipsis">${esc(s.SubFileName)}</div><div class="wd-small wd-muted">${esc(s.MovieName || '')} ${s.MovieYear ? '(' + esc(s.MovieYear) + ')' : ''} · ${esc(s.LanguageName)} · ⤓ ${esc(s.SubDownloadsCnt || 0)}${s.SubHearingImpaired === '1' ? ' · HI' : ''}${s.MatchedBy === 'moviehash' ? ' · ✓ exact' : ''}</div></div><button class="wd-btn wd-btn-sm wd-btn-primary" data-os="${i}">Use</button></div>`).join('') || '<div class="wd-empty">No subtitles found. Try a shorter name (title and year).</div>';
    $('ssList').onclick = async (e) => {
      const b = e.target.closest('[data-os]');
      if (!b) return;
      const s = res[+b.dataset.os];
      b.disabled = true;
      b.textContent = '…';
      try {
        const r = await wd.net.fetch(s.SubDownloadLink, { as: 'base64', timeout: 30, headers });
        const bin = Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0));
        const text = new TextDecoder(s.SubEncoding && !/utf/i.test(s.SubEncoding) ? s.SubEncoding.toLowerCase() : 'utf-8').decode(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
        addSubs(`${s.LanguageName} (online)`, parseSubs(text, s.SubFormat || 'srt'));
        if (item._id) {
          // Keep a copy next to our other files so it loads again next time.
          await wd.files.save({ name: `${stem(baseOf(item.path || item.name))}.${s.ISO639 || 'sub'}.srt`, text, subdir: 'Subtitles' }).catch(() => {});
        }
        $('dlgSubSearch').close();
      } catch (err) { fail(err); b.disabled = false; b.textContent = 'Use'; }
    };
  }
  $('ssForm').onsubmit = (e) => { e.preventDefault(); osSearch($('ssQ').value.trim(), $('ssLang').value); };
  $('ssClose').onclick = () => $('dlgSubSearch').close();
  function openSubSearch() {
    $('ssQ').value = (item.name || '').replace(/[._]/g, ' ').replace(/\b(1080p|720p|2160p|4k|x264|x265|hevc|bluray|web-?dl|webrip|hdrip|aac|ddp?5\.1|h\.?264|yify|rarbg)\b.*$/i, '').trim();
    $('ssList').innerHTML = '';
    $('ssInfo').textContent = '';
    wd.kv.get('subLang', 'eng').then((l) => ($('ssLang').value = l));
    $('dlgSubSearch').showModal();
  }
  $('ssLang').onchange = () => wd.kv.set('subLang', $('ssLang').value);

  // ================================================================ video filters / transform
  function applyFilters() {
    video.style.filter = `brightness(${vf.brightness}%) contrast(${vf.contrast}%) saturate(${vf.saturate}%) hue-rotate(${vf.hue}deg)`;
    const rot = vf.rotate % 360;
    let scale = vf.zoom;
    if ((rot === 90 || rot === 270) && video.videoWidth) {
      // Fit the rotated picture inside the stage: the shown content is cw×ch before rotation, ch×cw after.
      const W = video.clientWidth || innerWidth, H = video.clientHeight || innerHeight, ar = video.videoWidth / video.videoHeight;
      const cw = Math.min(W, H * ar), ch = cw / ar;
      scale *= Math.min(W / ch, H / cw);
    }
    video.style.transform = `rotate(${rot}deg) scale(${vf.flipH ? -scale : scale}, ${vf.flipV ? -scale : scale})`;
    video.style.objectFit = vf.aspect === 'fill' ? 'fill' : vf.aspect === 'crop' ? 'cover' : 'contain';
    if (['16:9', '4:3', '21:9', '1:1'].includes(vf.aspect)) {
      const [w, h] = vf.aspect.split(':').map(Number);
      video.style.aspectRatio = `${w} / ${h}`;
      video.style.objectFit = 'fill';
      video.style.width = innerWidth / innerHeight > w / h ? 'auto' : '100%';
      video.style.height = innerWidth / innerHeight > w / h ? '100%' : 'auto';
    } else { video.style.aspectRatio = ''; video.style.width = '100%'; video.style.height = '100%'; }
  }

  addEventListener('resize', () => { if (item) applyFilters(); });

  // ================================================================ audio graph (volume boost + equalizer, local files only)
  let actx = null, gain = null, eqNodes = [];
  const EQ_BANDS = [60, 230, 910, 3600, 14000];
  const EQ_PRESETS = { Flat: [0, 0, 0, 0, 0], Bass: [6, 4, 0, 0, 0], Vocal: [-2, 0, 4, 3, 0], Treble: [0, 0, 0, 3, 6], 'Loudness': [5, 2, 0, 2, 5], 'Night (quiet loud parts)': [-3, 0, 2, 0, -3] };
  let eq = [0, 0, 0, 0, 0], boost = 1;
  function ensureGraph() {
    if (actx) return true;
    if (item && item.url) { toast('Boost and equalizer work for files on this device.', 'error'); return false; }
    try {
      actx = new AudioContext();
      const srcNode = actx.createMediaElementSource(video);
      eqNodes = EQ_BANDS.map((f, i) => { const n = actx.createBiquadFilter(); n.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking'; n.frequency.value = f; n.Q.value = 1; n.gain.value = eq[i]; return n; });
      gain = actx.createGain();
      gain.gain.value = boost;
      let node = srcNode;
      for (const n of eqNodes) { node.connect(n); node = n; }
      node.connect(gain);
      gain.connect(actx.destination);
      return true;
    } catch (e) { fail(e); return false; }
  }

  // ================================================================ side panel
  let sideTab = 'video';
  function openSide(tab) { sideTab = tab || sideTab; $('side').hidden = false; renderSide(); }
  function renderSide() {
    for (const b of $('sideTabs').children) b.classList.toggle('on', b.dataset.side === sideTab);
    $('sideTitle').textContent = { video: 'Video', audio: 'Audio', subs: 'Subtitles', list: 'Playlist', chapters: 'Chapters & bookmarks' }[sideTab];
    const B = $('sideBody');
    if (sideTab === 'video') {
      const sl = (k, label, min, max, unit = '%') => `<div class="rowx"><span>${label}</span><input type="range" data-vf="${k}" min="${min}" max="${max}" value="${vf[k]}"><span class="s" style="width:44px;text-align:right">${vf[k]}${unit}</span></div>`;
      B.innerHTML = `<div class="grp">Picture</div>${sl('brightness', 'Brightness', 30, 200)}${sl('contrast', 'Contrast', 30, 200)}${sl('saturate', 'Saturation', 0, 300)}${sl('hue', 'Hue', -180, 180, '°')}
        <div class="grp">Aspect</div><div class="rowx" style="flex-wrap:wrap">${[['default', 'Default'], ['16:9', '16:9'], ['4:3', '4:3'], ['21:9', '21:9'], ['1:1', '1:1'], ['crop', 'Crop to fill'], ['fill', 'Stretch']].map(([k, l]) => `<button class="pbtn ${vf.aspect === k ? 'on' : ''}" data-aspect="${k}">${l}</button>`).join('')}</div>
        <div class="grp">Zoom ${Math.round(vf.zoom * 100)}%</div><input type="range" data-zoom min="50" max="300" value="${Math.round(vf.zoom * 100)}">
        <div class="grp">Rotate and flip</div><div class="rowx" style="flex-wrap:wrap"><button class="pbtn" data-rot="-90">⟲ 90°</button><button class="pbtn" data-rot="90">⟳ 90°</button><button class="pbtn ${vf.flipH ? 'on' : ''}" data-flip="H">⇋ Mirror</button><button class="pbtn ${vf.flipV ? 'on' : ''}" data-flip="V">⇵ Flip</button></div>
        <div class="grp">Info</div><div class="s">${video.videoWidth ? `${video.videoWidth}×${video.videoHeight}` : 'Audio'} · ${fmtT(video.duration)}${item && item.size ? ` · ${wd.ui.formatBytes(item.size)}` : ''}${item && item.audioStreams && item.audioStreams.length ? `<br>Audio: ${esc(item.audioStreams.join(', '))}` : ''}</div>
        <div style="margin-top:14px"><button class="pbtn" data-vreset>Reset all</button></div>`;
    } else if (sideTab === 'audio') {
      B.innerHTML = `<div class="grp">Volume boost ${Math.round(boost * 100)}%</div><input type="range" data-boost min="100" max="300" value="${Math.round(boost * 100)}">
        <div class="grp">Equalizer</div><div class="rowx" style="flex-wrap:wrap;margin-bottom:8px">${Object.keys(EQ_PRESETS).map((k) => `<button class="pbtn" data-eqp="${esc(k)}">${esc(k)}</button>`).join('')}</div>
        ${EQ_BANDS.map((f, i) => `<div class="rowx"><span>${f >= 1000 ? f / 1000 + ' kHz' : f + ' Hz'}</span><input type="range" data-eq="${i}" min="-12" max="12" value="${eq[i]}"><span class="s" style="width:44px;text-align:right">${eq[i] > 0 ? '+' : ''}${eq[i]} dB</span></div>`).join('')}
        ${item && item.audioStreams && item.audioStreams.length > 1 ? `<div class="grp">Audio tracks</div><div class="s">This file has ${item.audioStreams.length} audio tracks (${esc(item.audioStreams.join(', '))}). The built-in player plays the first; convert the file to choose another.</div>` : ''}
        <p class="s" style="margin-top:12px;font-family:var(--wd-font)">Boost and equalizer apply to files on this device.</p>`;
    } else if (sideTab === 'subs') {
      const active = loadedSubs.findIndex((s) => s.track.mode === 'showing');
      B.innerHTML = `<div class="item ${active < 0 ? 'cur' : ''}" data-sub="-1"><span class="t">Off</span></div>
        ${loadedSubs.map((s, i) => `<div class="item ${i === active ? 'cur' : ''}" data-sub="${i}"><span class="t">${esc(s.label)}</span><span class="s">${s.cues.length}</span></div>`).join('')}
        ${item && item.subStreams && item.subStreams.length ? `<div class="grp">In the file</div>${item.subStreams.map((s, i) => `<div class="item" data-emb="${i}"><span class="t">${esc(s.lang || 'Track ' + (s.index + 1))} · ${esc(s.codec)}</span><span class="s">${s.text ? 'load' : 'image, can\'t show'}</span></div>`).join('')}` : ''}
        <div class="rowx" style="margin:10px 0;flex-wrap:wrap"><button class="pbtn" data-subload>Open file…</button><button class="pbtn" data-subsearch>Find online…</button></div>
        <div class="grp">Delay ${subDelay > 0 ? '+' : ''}${subDelay.toFixed(1)} s</div><div class="rowx"><button class="pbtn" data-sd="-0.5">−0.5</button><button class="pbtn" data-sd="-0.1">−0.1</button><button class="pbtn" data-sd="0">Reset</button><button class="pbtn" data-sd="0.1">+0.1</button><button class="pbtn" data-sd="0.5">+0.5</button></div>
        <div class="grp">Style</div>
        <div class="rowx"><span>Size</span><input type="range" data-ss="size" min="50" max="250" value="${subStyle.size}"></div>
        <div class="rowx"><span>Background</span><input type="range" data-ss="bg" min="0" max="100" value="${Math.round(subStyle.bg * 100)}"></div>
        <div class="rowx"><span>Position</span><input type="range" data-ss="line" min="5" max="95" value="${subStyle.line === 'auto' ? 90 : subStyle.line}"></div>
        <div class="rowx"><span>Color</span>${['#ffffff', '#ffe066', '#a5f3fc', '#bbf7d0'].map((c) => `<button class="pbtn ${subStyle.color === c ? 'on' : ''}" data-sc="${c}" style="color:${c}">Aa</button>`).join('')}</div>`;
    } else if (sideTab === 'list') {
      B.innerHTML = `<div class="rowx" style="margin-bottom:8px;flex-wrap:wrap"><button class="pbtn ${shuffle ? 'on' : ''}" data-pls="shuffle">⤮ Shuffle</button><button class="pbtn ${repeat !== 'off' ? 'on' : ''}" data-pls="repeat">${repeat === 'one' ? '🔂 One' : '🔁 ' + (repeat === 'all' ? 'All' : 'Off')}</button><button class="pbtn ${autoNext ? 'on' : ''}" data-pls="auto">Play next automatically</button></div>
        ${playlist.map((p, i) => `<div class="item ${i === idx ? 'cur' : ''}" data-pl="${i}"><span class="s">${i === idx ? '▶' : i + 1}</span><span class="t">${esc(p.name)}</span><span class="s">${p.duration ? fmtT(p.duration) : ''}</span><button class="pbtn" data-plrm="${i}" title="Remove">✕</button></div>`).join('')}
        <div class="rowx" style="margin-top:10px"><button class="pbtn" data-pladd>＋ Add files</button></div>`;
    } else if (sideTab === 'chapters') {
      const bms = (item && item.bookmarks) || [];
      B.innerHTML = `${chapters.length ? `<div class="grp">Chapters</div>${chapters.map((c, i) => `<div class="item ${curChapter() === i ? 'cur' : ''}" data-seek="${c.t}"><span class="t">${esc(c.title)}</span><span class="s">${fmtT(c.t)}</span></div>`).join('')}` : `<p class="s" style="font-family:var(--wd-font)">${item && item.probed ? 'This file has no chapters.' : 'Chapters are read with FFmpeg (Settings > Tools) for files on this device.'}</p>`}
        <div class="grp">Bookmarks</div>${bms.map((b, i) => `<div class="item" data-seek="${b.t}"><span class="t">${esc(b.title)}</span><span class="s">${fmtT(b.t)}</span><button class="pbtn" data-bmrm="${i}">✕</button></div>`).join('') || '<p class="s" style="font-family:var(--wd-font)">Press B to bookmark the current moment.</p>'}
        <div class="rowx" style="margin-top:8px"><button class="pbtn" data-bmadd>＋ Bookmark here</button></div>
        <div class="grp">A-B loop</div><div class="s" style="font-family:var(--wd-font)">${ab.a != null ? `A ${fmtT(ab.a)}${ab.b != null ? ` · B ${fmtT(ab.b)}` : ' · press L again to set B'}` : 'Press L to set the start, then the end.'}</div>`;
    }
  }
  $('sideTabs').onclick = (e) => { const b = e.target.closest('[data-side]'); if (b) { sideTab = b.dataset.side; renderSide(); } };
  $('sideClose').onclick = () => ($('side').hidden = true);
  $('sideBody').addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.vf) { vf[t.dataset.vf] = +t.value; t.nextElementSibling.textContent = `${t.value}${t.dataset.vf === 'hue' ? '°' : '%'}`; applyFilters(); }
    if ('zoom' in t.dataset) { vf.zoom = +t.value / 100; t.previousElementSibling.textContent = `Zoom ${t.value}%`; applyFilters(); }
    if ('boost' in t.dataset) { if (!ensureGraph()) return; boost = +t.value / 100; gain.gain.value = boost; t.previousElementSibling.textContent = `Volume boost ${t.value}%`; }
    if (t.dataset.eq) { if (!ensureGraph()) return; eq[+t.dataset.eq] = +t.value; eqNodes[+t.dataset.eq].gain.value = +t.value; t.nextElementSibling.textContent = `${+t.value > 0 ? '+' : ''}${t.value} dB`; }
    if (t.dataset.ss) { subStyle[t.dataset.ss] = t.dataset.ss === 'bg' ? +t.value / 100 : +t.value; applySubStyle(); wd.kv.set('subStyle', subStyle).catch(() => {}); }
  });
  $('sideBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-aspect],[data-rot],[data-flip],[data-vreset],[data-eqp],[data-sub],[data-emb],[data-subload],[data-subsearch],[data-sd],[data-sc],[data-pls],[data-pl],[data-plrm],[data-pladd],[data-seek],[data-bmadd],[data-bmrm]');
    if (!b) return;
    const d = b.dataset;
    if (d.aspect) { vf.aspect = d.aspect; applyFilters(); osd(`Aspect: ${b.textContent}`); }
    if (d.rot) { vf.rotate = (vf.rotate + +d.rot + 360) % 360; applyFilters(); osd(`Rotated ${vf.rotate}°`); }
    if (d.flip) { vf['flip' + d.flip] = !vf['flip' + d.flip]; applyFilters(); }
    if ('vreset' in d) { Object.assign(vf, { brightness: 100, contrast: 100, saturate: 100, hue: 0, rotate: 0, flipH: false, flipV: false, zoom: 1, aspect: 'default' }); applyFilters(); }
    if (d.eqp) { if (!ensureGraph()) return; eq = EQ_PRESETS[d.eqp].slice(); eq.forEach((g, i) => (eqNodes[i].gain.value = g)); osd(`Equalizer: ${d.eqp}`); }
    if (d.sub !== undefined && !d.subload && !d.subsearch && b.matches('[data-sub]')) selectSub(+d.sub);
    if (d.emb) await extractEmbedded(item.subStreams[+d.emb]);
    if ('subload' in d) { try { const [f] = await wd.files.pick({ extensions: SUB_EXT }); if (f) await loadSubFile(f.path, f.name); } catch (err) { fail(err); } }
    if ('subsearch' in d) openSubSearch();
    if (d.sd) { if (+d.sd === 0) { subDelay = 0; shiftSubs(0); } else shiftSubs(+d.sd); }
    if (d.sc) { subStyle.color = d.sc; applySubStyle(); wd.kv.set('subStyle', subStyle).catch(() => {}); }
    if (d.pls === 'shuffle') shuffle = !shuffle;
    if (d.pls === 'repeat') repeat = repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off';
    if (d.pls === 'auto') autoNext = !autoNext;
    if (d.plrm) { e.stopPropagation(); const i = +d.plrm; playlist.splice(i, 1); if (i < idx) idx--; else if (i === idx) { if (playlist.length) { idx = Math.min(idx, playlist.length - 1); load_(); } else closePlayer(); } }
    else if (d.pl) { idx = +d.pl; load_(); }
    if ('pladd' in d) { try { const fs = await wd.files.pick({ type: 'media', multiple: true }); for (const f of fs) playlist.push({ path: f.path, name: stem(f.name), ext: f.ext, size: f.size }); } catch (err) { fail(err); } }
    if (d.seek && !e.target.closest('[data-bmrm]')) { video.currentTime = +d.seek; }
    if ('bmadd' in d) addBookmark();
    if (d.bmrm) { e.stopPropagation(); item.bookmarks.splice(+d.bmrm, 1); saveBookmarks(); }
    applySubStyle();
    renderSide();
    renderMarks();
  });

  function curChapter() { let c = -1; chapters.forEach((ch, i) => { if (video.currentTime >= ch.t - 0.1) c = i; }); return c; }
  function addBookmark() {
    if (!item) return;
    item.bookmarks = item.bookmarks || [];
    const t = video.currentTime;
    item.bookmarks.push({ t, title: `Bookmark at ${fmtT(t)}` });
    item.bookmarks.sort((a, b) => a.t - b.t);
    saveBookmarks();
    osd(`Bookmarked ${fmtT(t)}`);
    renderMarks();
  }
  function saveBookmarks() { if (item && item._id) vids.update(item._id, { bookmarks: item.bookmarks }).catch(() => {}); }

  // ================================================================ OSC: seek bar, preview thumbnails, marks
  const preview = document.createElement('video');
  preview.muted = true;
  preview.preload = 'auto';
  let pvPending = null, pvBusy = false;
  function renderMarks() {
    const d = video.duration;
    if (!d || !isFinite(d)) { $('marks').innerHTML = ''; return; }
    $('marks').innerHTML = chapters.filter((c) => c.t > 0).map((c) => `<div class="ch" style="left:${(c.t / d) * 100}%" title="${esc(c.title)}"></div>`).join('') +
      ((item && item.bookmarks) || []).map((b) => `<div class="bm" style="left:${(b.t / d) * 100}%" title="${esc(b.title)}"></div>`).join('');
    $('abBar').hidden = ab.a == null;
    if (ab.a != null) { $('abBar').style.left = `${(ab.a / d) * 100}%`; $('abBar').style.width = `${(((ab.b != null ? ab.b : video.currentTime) - ab.a) / d) * 100}%`; }
  }
  function seekPos(e) {
    const r = $('seekWrap').getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  }
  let dragging = false;
  $('seekWrap').addEventListener('pointerdown', (e) => { dragging = true; $('seekWrap').setPointerCapture(e.pointerId); if (video.duration) video.currentTime = seekPos(e) * video.duration; });
  $('seekWrap').addEventListener('pointerup', () => { dragging = false; });
  $('seekWrap').addEventListener('pointermove', (e) => {
    if (!video.duration || !isFinite(video.duration)) return;
    const k = seekPos(e), t = k * video.duration;
    if (dragging) video.currentTime = t;
    $('preview').style.display = 'block';
    const r = $('seekWrap').getBoundingClientRect();
    $('preview').style.left = `${Math.min(r.width - 92, Math.max(92, k * r.width))}px`;
    const ch = chapters.filter((c) => c.t <= t).pop();
    $('pvTime').textContent = `${fmtT(t)}${ch ? ` · ${ch.title}` : ''}`;
    $('pvCanvas').style.display = preview.src && !$('pw').classList.contains('music') ? 'block' : 'none';
    if (preview.src) { pvPending = t; pumpPreview(); }
  });
  $('seekWrap').addEventListener('pointerleave', () => { $('preview').style.display = 'none'; pvPending = null; });
  function pumpPreview() {
    if (pvBusy || pvPending == null) return;
    pvBusy = true;
    const t = pvPending;
    pvPending = null;
    const done = () => {
      try {
        const c = $('pvCanvas');
        c.height = Math.round(c.width * (preview.videoHeight / preview.videoWidth || 9 / 16));
        c.getContext('2d').drawImage(preview, 0, 0, c.width, c.height);
      } catch {}
      pvBusy = false;
      pumpPreview();
    };
    preview.addEventListener('seeked', done, { once: true });
    if (preview.fastSeek) preview.fastSeek(t); else preview.currentTime = t;
    setTimeout(() => { if (pvBusy) { preview.removeEventListener('seeked', done); pvBusy = false; pumpPreview(); } }, 1200);
  }

  let showRemaining = false;
  $('time').onclick = () => { showRemaining = !showRemaining; tick(); };
  function tick() {
    const d = video.duration;
    const t = video.currentTime;
    $('time').textContent = `${fmtT(t)} / ${showRemaining && d ? '-' + fmtT(d - t) : fmtT(d)}`;
    if (d && isFinite(d)) {
      $('fill').style.width = `${(t / d) * 100}%`;
      const b = video.buffered;
      $('buf').style.width = b.length ? `${(b.end(b.length - 1) / d) * 100}%` : '0';
    }
    const c = curChapter();
    $('chapName').textContent = c >= 0 ? chapters[c].title : '';
    if (ab.a != null && ab.b != null && t >= ab.b) video.currentTime = ab.a;
  }
  video.addEventListener('timeupdate', () => { tick(); saveProgressThrottled(); });
  video.addEventListener('durationchange', () => { tick(); renderMarks(); });
  video.addEventListener('play', () => { $('pp').textContent = '❚❚'; if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; });
  video.addEventListener('pause', () => { $('pp').textContent = '▶'; if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'; saveProgress(); });
  video.addEventListener('volumechange', () => { $('vol').value = video.volume; $('btnMute').textContent = video.muted || video.volume === 0 ? '🔇' : '🔊'; });
  video.addEventListener('error', () => {
    if (!item) return;
    if (!item.url && !PLAYABLE.includes(item.ext) && !item.playPath) return;
    toast(item.url ? 'This link could not be played.' : `“${item.name}” could not be played. If it's an unusual codec, convert it to MP4 (needs FFmpeg).`, 'error');
  });
  video.addEventListener('ended', () => {
    saveProgress(true);
    if (repeat === 'one') { video.currentTime = 0; video.play(); return; }
    if (!autoNext) return;
    step(1, true);
  });
  video.addEventListener('loadedmetadata', async () => {
    if (!item) return;
    renderMarks();
    applyFilters();
    if (item._id && !item.duration) { item.duration = video.duration; vids.update(item._id, { duration: video.duration }).catch(() => {}); }
  });
  video.addEventListener('seeked', async () => {
    if (!item || !item._id || item.poster || video.videoWidth === 0 || video.currentTime < 2) return;
    try {
      const c = document.createElement('canvas');
      c.width = 320; c.height = Math.round((320 * video.videoHeight) / video.videoWidth);
      c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
      const poster = c.toDataURL('image/jpeg', 0.7);
      if (poster.length > 1500) { item.poster = poster; await vids.update(item._id, { poster }); }
    } catch {}
  });
  // Grab a poster from ~10% in once playback starts, without disturbing the viewer.
  video.addEventListener('playing', () => {
    if (!item || !item._id || item.poster || !preview.src) return;
    const it = item;
    const grab = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 320; c.height = Math.round((320 * preview.videoHeight) / preview.videoWidth) || 180;
        c.getContext('2d').drawImage(preview, 0, 0, c.width, c.height);
        const poster = c.toDataURL('image/jpeg', 0.7);
        if (poster.length > 1500) { it.poster = poster; vids.update(it._id, { poster }).catch(() => {}); }
      } catch {}
    };
    if (preview.readyState >= 1) { preview.addEventListener('seeked', grab, { once: true }); preview.currentTime = Math.min(60, (video.duration || 100) * 0.1); }
  }, { once: false });

  let lastSave = 0;
  function saveProgressThrottled() { if (Date.now() - lastSave > 5000) saveProgress(); }
  async function saveProgress(ended) {
    if (!item || !video.duration || !isFinite(video.duration)) return;
    lastSave = Date.now();
    const pos = ended ? video.duration : video.currentTime;
    const finished = ended || pos > video.duration * 0.95;
    if (item._id) {
      item.position = finished ? 0 : pos;
      item.finished = finished || (item.finished && pos < 5);
      vids.update(item._id, { position: item.position, finished: item.finished, watchedAt: new Date().toISOString() }).catch(() => {});
    }
    if (pos < 3 && !ended) return;
    const h = { name: item.name, path: item.path || null, url: item.url || null, ext: item.ext, position: pos, duration: video.duration, poster: item.poster || null, at: new Date().toISOString() };
    if (histId) histDb.update(histId, h).catch(() => {});
    else { histId = 'pending'; const doc = await histDb.insert(h).catch(() => null); histId = doc ? doc._id : null; }
  }

  function step(dir, auto) {
    if (!playlist.length) return;
    let n;
    if (shuffle && dir > 0) n = playlist.length > 1 ? (idx + 1 + Math.floor(Math.random() * (playlist.length - 1))) % playlist.length : idx;
    else n = idx + dir;
    if (n >= playlist.length) { if (repeat === 'all') n = 0; else { if (auto) osd('End of playlist'); return; } }
    if (n < 0) n = 0;
    idx = n;
    load_();
  }

  function setMediaSession() {
    if (!('mediaSession' in navigator) || !item) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: item.name, artwork: item.poster ? [{ src: item.poster, sizes: '320x180' }] : [] });
      navigator.mediaSession.setActionHandler('play', () => video.play());
      navigator.mediaSession.setActionHandler('pause', () => video.pause());
      navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
      navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
      navigator.mediaSession.setActionHandler('seekbackward', () => (video.currentTime -= 10));
      navigator.mediaSession.setActionHandler('seekforward', () => (video.currentTime += 10));
    } catch {}
  }

  async function closePlayer() {
    await saveProgress();
    video.pause();
    if (hls) { hls.destroy(); hls = null; }
    video.removeAttribute('src');
    video.load();
    preview.removeAttribute('src');
    $('pw').hidden = true;
    $('side').hidden = true;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    item = null;
    document.title = 'Video Player';
    load();
    if (view === 'history') renderHistory();
  }

  async function screenshot() {
    if (!video.videoWidth) return toast('Nothing to capture', 'error');
    try {
      const c = document.createElement('canvas');
      c.width = video.videoWidth; c.height = video.videoHeight;
      const g = c.getContext('2d');
      g.filter = video.style.filter || 'none';
      g.drawImage(video, 0, 0);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const r = await wd.files.save({ name: `${(item.name || 'video').replace(/[\\/:*?"<>|]/g, '_')} ${fmtT(video.currentTime).replace(/:/g, '.')}.png`, blob, subdir: 'Screenshots' });
      osd('Screenshot saved');
      toast(`Saved ${r.name || 'screenshot'}`, 'ok');
    } catch (e) { toast(item && item.url ? 'Screenshots of web videos are blocked by the site.' : e.message, 'error'); }
  }
  function frameStep(d) { video.pause(); video.currentTime = Math.max(0, video.currentTime + d / 30); osd(d > 0 ? 'Next frame' : 'Previous frame'); }
  function abLoop() {
    if (ab.a == null) { ab.a = video.currentTime; osd(`Loop start ${fmtT(ab.a)}`); }
    else if (ab.b == null) { if (video.currentTime <= ab.a) { ab.a = video.currentTime; return; } ab.b = video.currentTime; osd(`Looping ${fmtT(ab.a)} – ${fmtT(ab.b)}`); video.currentTime = ab.a; }
    else { ab = { a: null, b: null }; osd('Loop off'); }
    renderMarks();
    if (!$('side').hidden && sideTab === 'chapters') renderSide();
  }
  const speeds = [0.25, 0.5, 0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
  $('speed').innerHTML = speeds.map((s) => `<option value="${s}" ${s === 1 ? 'selected' : ''}>${s}×</option>`).join('');
  function setSpeed(s) { s = Math.min(4, Math.max(0.25, Math.round(s * 100) / 100)); video.playbackRate = s; if (!speeds.includes(s)) $('speed').insertAdjacentHTML('beforeend', `<option value="${s}">${s}×</option>`); $('speed').value = String(s); osd(`Speed ${s}×`); }
  $('speed').onchange = () => setSpeed(+$('speed').value);
  const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : $('pw').requestFullscreen?.().catch(() => {}));
  const pip = () => (document.pictureInPictureElement ? document.exitPictureInPicture() : video.requestPictureInPicture?.().catch((e) => fail(e)));
  const togglePlay = () => (video.paused ? video.play() : video.pause());

  $('pp').onclick = togglePlay;
  $('rew').onclick = () => (video.currentTime -= 10);
  $('fwd').onclick = () => (video.currentTime += 10);
  $('prev').onclick = () => (video.currentTime > 5 ? (video.currentTime = 0) : step(-1));
  $('next').onclick = () => step(1);
  $('btnMute').onclick = () => (video.muted = !video.muted);
  $('vol').oninput = () => { video.volume = +$('vol').value; video.muted = false; wd.kv.set('volume', video.volume).catch(() => {}); };
  $('btnFull').onclick = fullscreen;
  $('btnPip').onclick = pip;
  $('btnShot').onclick = screenshot;
  $('btnSubs').onclick = () => ($('side').hidden || sideTab !== 'subs' ? openSide('subs') : ($('side').hidden = true));
  $('btnList').onclick = () => ($('side').hidden || sideTab !== 'list' ? openSide('list') : ($('side').hidden = true));
  $('btnPanel').onclick = () => ($('side').hidden ? openSide(sideTab === 'list' || sideTab === 'subs' ? 'video' : sideTab) : ($('side').hidden = true));
  $('back').onclick = closePlayer;
  // Mouse: click to pause, double-click for fullscreen, wheel for volume.
  let clickT = null;
  $('stage').addEventListener('click', () => { clearTimeout(clickT); clickT = setTimeout(togglePlay, 220); });
  $('musicArt').addEventListener('click', togglePlay);
  $('stage').addEventListener('dblclick', () => { clearTimeout(clickT); fullscreen(); });
  $('pw').addEventListener('wheel', (e) => { if (e.target.closest('.side')) return; e.preventDefault(); video.volume = Math.min(1, Math.max(0, video.volume - Math.sign(e.deltaY) * 0.05)); osd(`Volume ${Math.round(video.volume * 100)}%`); }, { passive: false });
  let idle;
  const wake = () => { $('pw').classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => { if (!video.paused && $('side').hidden) $('pw').classList.add('idle'); }, 2500); };
  $('pw').addEventListener('mousemove', wake);
  $('pw').addEventListener('touchstart', wake, { passive: true });

  // ================================================================ keyboard shortcuts (customisable)
  const ACTIONS = [
    ['play', 'Play / pause', ' ', togglePlay], ['back5', 'Back 5 s', 'ArrowLeft', () => { video.currentTime -= 5; osd('−5 s'); }], ['fwd5', 'Forward 5 s', 'ArrowRight', () => { video.currentTime += 5; osd('+5 s'); }],
    ['back60', 'Back 1 min', 'Shift+ArrowLeft', () => { video.currentTime -= 60; osd('−1 min'); }], ['fwd60', 'Forward 1 min', 'Shift+ArrowRight', () => { video.currentTime += 60; osd('+1 min'); }],
    ['volUp', 'Volume up', 'ArrowUp', () => { video.volume = Math.min(1, video.volume + 0.05); osd(`Volume ${Math.round(video.volume * 100)}%`); }], ['volDown', 'Volume down', 'ArrowDown', () => { video.volume = Math.max(0, video.volume - 0.05); osd(`Volume ${Math.round(video.volume * 100)}%`); }],
    ['mute', 'Mute', 'm', () => { video.muted = !video.muted; osd(video.muted ? 'Muted' : 'Unmuted'); }], ['full', 'Fullscreen', 'f', fullscreen], ['pip', 'Picture-in-picture', 'p', pip],
    ['slower', 'Slower', '[', () => setSpeed(video.playbackRate - 0.1)], ['faster', 'Faster', ']', () => setSpeed(video.playbackRate + 0.1)], ['speed1', 'Normal speed', 'Backspace', () => setSpeed(1)],
    ['frameB', 'Previous frame', ',', () => frameStep(-1)], ['frameF', 'Next frame', '.', () => frameStep(1)], ['shot', 'Screenshot', 's', screenshot], ['ab', 'A-B loop', 'l', abLoop],
    ['bookmark', 'Bookmark', 'b', addBookmark], ['subs', 'Subtitles panel', 'v', () => $('btnSubs').click()], ['subEarlier', 'Subtitles earlier', 'z', () => shiftSubs(-0.1)], ['subLater', 'Subtitles later', 'x', () => shiftSubs(0.1)],
    ['next', 'Next file', 'n', () => step(1)], ['prev', 'Previous file', 'Shift+N', () => step(-1)], ['list', 'Playlist', 'Shift+L', () => $('btnList').click()], ['panel', 'Settings panel', 'Tab', () => $('btnPanel').click()],
    ['nextChapter', 'Next chapter', 'PageDown', () => { const c = chapters[curChapter() + 1]; if (c) video.currentTime = c.t; }], ['prevChapter', 'Previous chapter', 'PageUp', () => { const i = curChapter(); const c = chapters[video.currentTime - (chapters[i] || {}).t > 3 ? i : i - 1]; if (c) video.currentTime = c.t; }],
    ['close', 'Close player', 'Escape', () => (!$('side').hidden ? ($('side').hidden = true) : document.fullscreenElement ? document.exitFullscreen() : closePlayer())],
  ];
  let keymap = {};
  const keyName = (e) => (e.shiftKey && e.key.length > 1 || (e.shiftKey && /^[a-z]$/i.test(e.key)) ? 'Shift+' : '') + (e.key.length === 1 && e.shiftKey ? e.key.toUpperCase() : e.key);
  const label = (k) => (k === ' ' ? 'Space' : k);
  function renderKeys() {
    $('keyList').innerHTML = ACTIONS.map(([id, name]) => `<span>${esc(name)}</span><kbd data-key="${id}">${esc(label(keymap[id]))}</kbd>`).join('');
  }
  let waiting = null;
  $('keyList').onclick = (e) => { const k = e.target.closest('[data-key]'); if (!k) return; document.querySelectorAll('kbd.wait').forEach((x) => x.classList.remove('wait')); waiting = k.dataset.key; k.classList.add('wait'); k.textContent = 'Press a key…'; };
  $('btnKeys').onclick = () => { renderKeys(); $('dlgKeys').showModal(); };
  $('keysDone').onclick = () => { waiting = null; $('dlgKeys').close(); };
  $('keysReset').onclick = async () => { keymap = Object.fromEntries(ACTIONS.map(([id, , k]) => [id, k])); await wd.kv.set('keys', keymap); renderKeys(); };
  document.addEventListener('keydown', (e) => {
    if (waiting) {
      e.preventDefault();
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
      const k = keyName(e);
      for (const id of Object.keys(keymap)) if (keymap[id] === k && id !== waiting) keymap[id] = '';
      keymap[waiting] = k;
      waiting = null;
      wd.kv.set('keys', keymap).catch(() => {});
      renderKeys();
      return;
    }
    if ($('pw').hidden || e.target.closest('input:not([type=range]),textarea,select') || document.querySelector('dialog[open]')) return;
    const k = keyName(e);
    const act = ACTIONS.find(([id]) => keymap[id] === k);
    if (act) { e.preventDefault(); act[3](); wake(); }
  });

  // ================================================================ start
  (async () => {
    keymap = Object.assign(Object.fromEntries(ACTIONS.map(([id, , k]) => [id, k])), await wd.kv.get('keys', {}));
    subStyle = Object.assign(subStyle, await wd.kv.get('subStyle', {}));
    applySubStyle();
    video.volume = await wd.kv.get('volume', 1);
    await load();
  })();
})();
