/*
 * FFKit — a small toolkit shell for FFmpeg-based WebDeck apps.
 * Each tool is a recipe: input kind + option fields + build() returning FFmpeg args.
 * The shell renders the tool list, file pickers, options, progress and results.
 */
window.FFKit = (() => {
  const wd = window.webdeck;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);

  // ------------------------------------------------------------------ helpers
  const timeToSec = (t) => {
    const m = /(\d+):(\d+):([\d.]+)/.exec(t || '');
    return m ? +m[1] * 3600 + +m[2] * 60 + parseFloat(m[3]) : null;
  };
  /** "90", "1:30", "00:01:30.5" -> seconds */
  const parseTime = (s) => {
    if (s == null || String(s).trim() === '') return null;
    const parts = String(s).trim().split(':').map(Number);
    if (parts.some((n) => Number.isNaN(n))) return null;
    return parts.reduce((a, b) => a * 60 + b, 0);
  };
  const fmtTime = (sec) => {
    if (sec == null) return '?';
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  };
  const stem = (name) => name.replace(/\.[^.]+$/, '') || 'output';
  const ext = (name) => (name.match(/\.([^.]+)$/) || [])[1]?.toLowerCase() || '';

  /** Audio codec args per output format. */
  function audioCodec(format, bitrate) {
    switch (format) {
      case 'mp3': return ['-c:a', 'libmp3lame', '-b:a', bitrate || '192k'];
      case 'wav': return ['-c:a', 'pcm_s16le'];
      case 'flac': return ['-c:a', 'flac'];
      case 'ogg': return ['-c:a', 'libvorbis', '-b:a', bitrate || '192k'];
      case 'opus': return ['-c:a', 'libopus', '-b:a', bitrate || '128k'];
      case 'aac': case 'm4a': return ['-c:a', 'aac', '-b:a', bitrate || '192k'];
      default: return [];
    }
  }

  /** atempo only accepts 0.5–2, so chain it for bigger changes. */
  function atempo(speed) {
    const parts = [];
    let s = speed;
    while (s > 2) { parts.push(2); s /= 2; }
    while (s < 0.5) { parts.push(0.5); s /= 0.5; }
    parts.push(+s.toFixed(4));
    return parts.map((x) => 'atempo=' + x).join(',');
  }

  /** Reads duration / size / streams using ffmpeg itself (no ffprobe needed). */
  async function probe(path) {
    const t = await wd.tools.run('ffmpeg', ['-hide_banner', '-nostdin', '-i', path, '-f', 'null', '-t', '0', '-']);
    const text = t.lines.join('\n');
    const d = /Duration: (\d+:\d+:[\d.]+)/.exec(text);
    const v = /Stream #[^\n]*Video: ([^,\s(]+)[^\n]*?, (\d{2,5})x(\d{2,5})/.exec(text);
    const fps = /, ([\d.]+) fps/.exec(text);
    return {
      duration: d ? timeToSec(d[1]) : null,
      vcodec: v ? v[1] : null,
      width: v ? +v[2] : null,
      height: v ? +v[3] : null,
      fps: fps ? +fps[1] : null,
      hasVideo: !!v,
      hasAudio: /Stream #[^\n]*Audio: /.test(text),
      error: !d && /Invalid data|could not find|No such file/i.test(text) ? 'This file could not be read' : null,
    };
  }

  async function run(args, { duration, onProgress, onStart, subdir } = {}) {
    const full = ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', ...args];
    const errs = [];
    const task = await wd.tools.run('ffmpeg', full, {
      subdir,
      onStart,
      onLine: (l) => {
        const m = /^out_time=(\d+:\d+:[\d.]+)/.exec(l);
        if (m && duration && onProgress) onProgress(Math.max(0, Math.min(99.5, (timeToSec(m[1]) / duration) * 100)));
        if (!/^[a-z_]+=/.test(l)) errs.push(l);
      },
    });
    if (task.status === 'cancelled') throw new Error('Cancelled');
    if (task.status !== 'done') {
      const useful = errs.filter((l) => /error|invalid|not|fail|unable|cannot|unknown/i.test(l)).slice(-2);
      throw new Error((useful.length ? useful : errs.slice(-2)).join(' — ') || task.error || 'FFmpeg failed');
    }
    return task;
  }

  // ---------------------------------------------------------------- the shell
  /**
   * @param {{title:string, emoji:string, subtitle:string, tools:any[]}} cfg
   */
  function mount(cfg) {
    const state = { tool: null, files: [], audio: null, infos: new Map(), running: null, results: [], perFile: {}, jobs: {} };
    const isBatch = () => state.tool?.input === 'batch';
    let platform = 'macos';
    wd.app.info().then((i) => (platform = i.platform)).catch(() => {});

    document.body.innerHTML = `
      <div class="wd-app">
        <div class="wd-header">
          <div class="wd-icon">${cfg.emoji}</div>
          <div><h1>${esc(cfg.title)}</h1><div class="wd-sub">${esc(cfg.subtitle)}</div></div>
          <div class="wd-spacer"></div>
          <button class="wd-btn" id="ff-folder">Open output folder</button>
        </div>
        <div class="wd-card" id="ff-setup" hidden></div>
        <div class="wd-toolkit">
          <nav class="wd-toollist" id="ff-list"></nav>
          <main class="wd-stack" id="ff-main"></main>
        </div>
      </div>`;

    const groups = [...new Set(cfg.tools.map((t) => t.group))];
    $('ff-list').innerHTML = groups.map((g) => `<div class="wd-group">${esc(g)}</div>` +
      cfg.tools.filter((t) => t.group === g).map((t) => `<button data-tool="${t.id}">${esc(t.name)}</button>`).join('')).join('');
    $('ff-list').addEventListener('click', (e) => {
      const id = e.target.closest('[data-tool]')?.dataset.tool;
      if (id && !state.running) select(id);
    });
    $('ff-folder').onclick = () => wd.files.openFolder().catch((err) => wd.ui.toast(err.message, 'error'));

    async function checkSetup() {
      const s = await wd.tools.status().catch(() => null);
      const box = $('ff-setup');
      if (!s || !s.supported) {
        box.hidden = false;
        box.innerHTML = '<div class="wd-notice">This app needs FFmpeg, which runs on Android, macOS, Windows and Linux. It isn’t available on this device.</div>';
        return false;
      }
      if (s.ffmpeg.installed) { box.hidden = true; return true; }
      box.hidden = false;
      box.innerHTML = `<div class="wd-row"><div class="wd-grow"><h2>One-time setup</h2>
        <p class="wd-muted" id="ff-setup-msg">These tools run on FFmpeg, a free open-source media engine. It is downloaded once from its official builds; after that everything works offline and your files never leave this device.</p></div>
        <button class="wd-btn wd-btn-primary" id="ff-install">Install FFmpeg</button></div>`;
      $('ff-install').onclick = async () => {
        $('ff-install').disabled = true;
        try {
          await wd.tools.install('ffmpeg', (p) => ($('ff-setup-msg').textContent = p.message));
          wd.ui.toast('FFmpeg installed', 'ok');
        } catch (err) { wd.ui.toast(err.message, 'error'); }
        checkSetup().then(render);
      };
      return false;
    }

    function select(id) {
      state.tool = cfg.tools.find((t) => t.id === id);
      state.values = Object.fromEntries((state.tool.fields || []).map((f) => [f.id, f.value ?? (f.options ? f.options[0][0] : '')]));
      state.results = [];
      state.jobs = {};
      if (state.tool.input !== 'many' && state.tool.input !== 'batch') state.files = state.files.slice(0, 1);
      document.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.tool === id)));
      try { localStorage.setItem('ffkit-tool-' + cfg.title, id); } catch (_) {}
      render();
    }

    async function pick(kind) {
      try {
        const type = kind === 'audio' ? 'audio' : cfg.pickType || 'video';
        const multiple = kind === 'main' && (state.tool.input === 'many' || state.tool.input === 'batch');
        const picked = await wd.files.pick({ type, multiple });
        if (!picked.length) return;
        if (kind === 'audio') state.audio = picked[0];
        else state.files = multiple ? [...state.files, ...picked] : [picked[0]];
        state.results = [];
        // Picking the same file twice in a batch adds it once.
        if (multiple) state.files = state.files.filter((f, i, a) => a.findIndex((x) => x.path === f.path) === i);
        render();
        for (const f of kind === 'audio' ? [picked[0]] : picked) {
          if (!state.infos.has(f.path)) {
            state.infos.set(f.path, null);
            probe(f.path).then((info) => { state.infos.set(f.path, info); render(); }).catch(() => {});
          }
        }
      } catch (err) { wd.ui.toast(err.message, 'error'); }
    }

    const pct = (a, b) => (a && b ? Math.round(((b - a) / a) * 100) : null);
    function fileRow(f, removable) {
      const info = state.infos.get(f.path);
      const t = state.tool;
      const job = state.jobs[f.id];
      let extra = '';
      if (isBatch() && t.perFile) {
        const pf = t.fields.find((x) => x.id === t.perFile);
        const cur = state.perFile[f.id] || '';
        extra = `<select class="wd-select" style="width:auto;min-width:110px" data-perfile="${esc(f.id)}" aria-label="Output for ${esc(f.name)}" ${state.running ? 'disabled' : ''}>
          <option value="">Same as all</option>${pf.options.map(([val, label]) => `<option value="${esc(val)}" ${cur === val ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
      }
      let status = '';
      if (job) {
        if (job.state === 'running') status = `<div class="wd-progress" style="margin-top:6px"><div style="width:${job.pct || 0}%"></div></div>`;
        else if (job.state === 'done') {
          const ch = pct(f.size, job.size);
          status = `<div class="wd-small" style="margin-top:4px">✅ ${esc(job.name)}${job.size != null ? ` · ${wd.ui.formatBytes(f.size)} → <b>${wd.ui.formatBytes(job.size)}</b>${ch != null ? ` <span style="color:${ch <= 0 ? 'var(--wd-green)' : 'var(--wd-amber)'}">${ch > 0 ? '+' : ''}${ch}%</span>` : ''}` : ''}
            <a href="#" data-open="${esc(job.path)}">Open</a> · <a href="#" data-reveal="${esc(job.path)}">Show</a></div>`;
        } else if (job.state === 'error') status = `<div class="wd-error" style="margin-top:4px">${esc(job.error)}</div>`;
        else if (job.state === 'waiting') status = '<div class="wd-small wd-muted" style="margin-top:4px">Waiting…</div>';
      }
      const meta = info === undefined || info === null ? 'Reading…' : info.error ? info.error
        : [fmtTime(info.duration), info.width ? `${info.width}×${info.height}` : '', info.fps ? Math.round(info.fps) + ' fps' : '', info.hasAudio ? 'audio' : (info.hasVideo ? 'no audio' : '')].filter(Boolean).join(' · ');
      return `<div class="wd-item"><div class="wd-grow"><div class="wd-ellipsis">${esc(f.name)}</div>
        <div class="wd-small wd-muted">${wd.ui.formatBytes(f.size)} · ${esc(meta)}</div>${status}</div>
        ${extra}
        ${removable && !state.running ? `<button class="wd-btn wd-btn-sm wd-btn-ghost" data-remove="${esc(f.id)}" aria-label="Remove ${esc(f.name)}">✕</button>` : ''}</div>`;
    }

    function fieldHtml(f) {
      if (f.show && !f.show(state.values, ctx())) return '';
      const v = state.values[f.id];
      let input;
      if (f.type === 'select') {
        input = `<select class="wd-select" data-field="${f.id}">${f.options.map(([val, label]) => `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
      } else if (f.type === 'range') {
        input = `<input type="range" data-field="${f.id}" min="${f.min}" max="${f.max}" step="${f.step || 1}" value="${esc(v)}"><div class="wd-small wd-muted">${esc(f.format ? f.format(v) : v)}</div>`;
      } else {
        input = `<input class="wd-input" data-field="${f.id}" type="${f.type === 'number' ? 'number' : 'text'}" ${f.min != null ? `min="${f.min}"` : ''} placeholder="${esc(f.placeholder || '')}" value="${esc(v)}">`;
      }
      return `<div class="wd-field"><label class="wd-label">${esc(f.label)}</label>${input}${f.hint ? `<div class="wd-small wd-muted" style="margin-top:4px">${esc(f.hint)}</div>` : ''}</div>`;
    }

    function ctx(file = state.files[0]) {
      const v = file && isBatch() && state.tool.perFile && state.perFile[file.id]
        ? { ...state.values, [state.tool.perFile]: state.perFile[file.id] } : state.values;
      return {
        file, files: state.files, audio: state.audio, v, platform,
        info: file ? state.infos.get(file.path) : null,
        infos: state.files.map((f) => state.infos.get(f.path)),
        audioInfo: state.audio ? state.infos.get(state.audio.path) : null,
        out: (suffix, e) => `${stem(file.name)} (${suffix}).${e || ext(file.name)}`,
        stem: file ? stem(file.name) : '',
        ext: file ? ext(file.name) : '',
      };
    }

    function batchSummary() {
      if (!isBatch() || state.running) return '';
      const done = state.files.map((f) => [f, state.jobs[f.id]]).filter(([, j]) => j?.state === 'done');
      if (!done.length) return '';
      const before = done.reduce((s, [f]) => s + (f.size || 0), 0);
      const after = done.reduce((s, [, j]) => s + (j.size || 0), 0);
      const ch = pct(before, after);
      const failed = state.files.filter((f) => state.jobs[f.id]?.state === 'error').length;
      return `<div class="wd-item"><div class="wd-grow"><b>${done.length} file${done.length === 1 ? '' : 's'} done</b>${failed ? ` · ${failed} failed` : ''}
        <div class="wd-small wd-muted">${wd.ui.formatBytes(before)} → ${wd.ui.formatBytes(after)}${ch != null ? ` (${ch > 0 ? '+' : ''}${ch}%)` : ''} · saved to Downloads/Toolkit</div></div>
        ${done.length > 1 && window.JSZip ? '<button class="wd-btn wd-btn-sm" data-zip="1">Save all as ZIP</button>' : ''}</div>`;
    }

    async function sizeOf(path) {
      try {
        const url = await wd.files.url(path);
        const r = await fetch(url, { method: 'HEAD' });
        const n = +r.headers.get('content-length');
        if (n) return n;
        return (await (await fetch(url)).blob()).size;
      } catch (_) { return null; }
    }

    async function zipAll() {
      const done = state.files.map((f) => state.jobs[f.id]).filter((j) => j?.state === 'done');
      const zip = new window.JSZip();
      const used = new Set();
      for (const j of done) {
        let name = j.name, n = 1;
        while (used.has(name)) name = j.name.replace(/(\.[^.]+)$/, ` (${++n})$1`);
        used.add(name);
        zip.file(name, await (await fetch(await wd.files.url(j.path))).blob());
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      const r = await wd.files.save({ name: `${cfg.title} ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '-')}.zip`, blob });
      wd.ui.toast(`Saved ${r.name}`, 'ok');
    }

    function render() {
      const t = state.tool;
      if (!t) return;
      const c = ctx();
      const needAudio = t.input === 'video+audio';
      const ready = state.files.length >= (t.input === 'many' ? 2 : 1) && (!needAudio || state.audio) &&
        state.files.every((f) => state.infos.get(f.path)) && (!needAudio || state.infos.get(state.audio.path));
      let problem = null;
      if (ready && t.validate) {
        if (isBatch()) {
          // In a batch, a file that can't be done is skipped; only block when none can.
          const bad = state.files.map((f) => [f, t.validate(ctx(f))]).filter(([, p]) => p);
          if (bad.length === state.files.length) problem = bad[0][1];
          else if (bad.length) problem = null, c.skipNote = `${bad.length} file${bad.length === 1 ? '' : 's'} will be skipped: ${bad[0][1]}`;
        } else problem = t.validate(c);
      }
      const pickLabel = cfg.pickType === 'audio' ? 'audio' : 'video';
      $('ff-main').innerHTML = `
        <div class="wd-card">
          <h2>${esc(t.name)}</h2>
          <p class="wd-muted" style="margin-top:4px">${esc(t.desc)}</p>
          ${t.note ? `<div class="wd-notice" style="margin-top:10px">${esc(t.note)}</div>` : ''}
        </div>
        <div class="wd-card wd-stack">
          <div class="wd-row"><b class="wd-grow">${t.input === 'many' ? `${pickLabel[0].toUpperCase() + pickLabel.slice(1)} files (in order)` : isBatch() ? `Files${state.files.length ? ` (${state.files.length})` : ''}` : 'Input'}</b>
            ${isBatch() && state.files.length > 1 && !state.running ? '<button class="wd-btn wd-btn-sm wd-btn-ghost" data-clear="1">Clear</button>' : ''}
            <button class="wd-btn wd-btn-sm" data-pick="main" ${state.running ? 'disabled' : ''}>${state.files.length && t.input !== 'many' && !isBatch() ? 'Change' : t.input === 'many' || isBatch() ? 'Add files' : `Choose ${pickLabel}`}</button></div>
          ${state.files.map((f) => fileRow(f, t.input === 'many' || isBatch())).join('') || `<div class="wd-muted wd-small">No ${pickLabel} chosen.${isBatch() ? ' Add one or many files; each can get its own output format.' : ''}</div>`}
          ${needAudio ? `<div class="wd-row"><b class="wd-grow">Music / audio track</b><button class="wd-btn wd-btn-sm" data-pick="audio">${state.audio ? 'Change' : 'Choose audio'}</button></div>
            ${state.audio ? fileRow(state.audio, false) : '<div class="wd-muted wd-small">No audio chosen.</div>'}` : ''}
        </div>
        ${(t.fields || []).length ? `<div class="wd-card"><div class="wd-fields">${t.fields.map(fieldHtml).join('')}</div></div>` : ''}
        <div class="wd-card wd-stack">
          ${problem ? `<div class="wd-error">${esc(problem)}</div>` : ''}
          ${!problem && c.skipNote ? `<div class="wd-notice">${esc(c.skipNote)}</div>` : ''}
          <div class="wd-row">
            <button class="wd-btn wd-btn-primary" id="ff-run" ${!ready || problem || state.running ? 'disabled' : ''}>${state.running ? 'Working…' : esc(t.action || 'Start') + (isBatch() && state.files.length > 1 ? ` ${state.files.length} files` : '')}</button>
            ${state.running ? '<button class="wd-btn" id="ff-cancel">Cancel</button>' : ''}
            <div class="wd-grow"></div>
          </div>
          ${state.running ? `<div class="wd-progress ${state.running.pct == null ? 'wd-indeterminate' : ''}"><div style="width:${state.running.pct || 0}%"></div></div>
            <div class="wd-small wd-muted">${state.running.pct == null ? 'Working…' : state.running.pct.toFixed(1) + '%'}${state.running.label ? ' · ' + esc(state.running.label) : ''}</div>` : ''}
          ${batchSummary()}
          ${state.results.map((r) => r.error ? `<div class="wd-error">${esc(r.error)}</div>` :
            `<div class="wd-item"><div class="wd-grow"><div class="wd-ellipsis">✅ ${esc(r.name)}</div><div class="wd-small wd-muted">${esc(r.detail || '')}</div></div>
             ${r.path ? `<button class="wd-btn wd-btn-sm" data-open="${esc(r.path)}">Open</button><button class="wd-btn wd-btn-sm" data-reveal="${esc(r.path)}">Show</button>` : ''}</div>`).join('')}
        </div>`;
    }

    $('ff-main').addEventListener('input', (e) => {
      if (e.target.dataset.perfile) { state.perFile[e.target.dataset.perfile] = e.target.value; delete state.jobs[e.target.dataset.perfile]; return render(); }
      const id = e.target.dataset.field;
      if (!id) return;
      state.values[id] = e.target.value;
      const f = state.tool.fields.find((x) => x.id === id);
      // Selects and sliders re-render immediately; text inputs on blur ("change") to keep focus.
      if (f.type === 'select' || f.type === 'range') render();
    });
    $('ff-main').addEventListener('change', (e) => { if (e.target.dataset.field) render(); });

    $('ff-main').addEventListener('click', async (e) => {
      const b = e.target.closest('button, a[data-open], a[data-reveal]');
      if (!b) return;
      if (b.tagName === 'A') e.preventDefault();
      if (b.dataset.pick) return pick(b.dataset.pick);
      if (b.dataset.clear) { state.files = []; state.jobs = {}; return render(); }
      if (b.dataset.zip) { b.disabled = true; return zipAll().catch((err) => wd.ui.toast(err.message, 'error')).finally(render); }
      if (b.dataset.remove) { state.files = state.files.filter((f) => f.id !== b.dataset.remove); return render(); }
      if (b.dataset.open) return wd.files.open(b.dataset.open).catch((err) => wd.ui.toast(err.message, 'error'));
      if (b.dataset.reveal) return wd.files.reveal(b.dataset.reveal).catch((err) => wd.ui.toast(err.message, 'error'));
      if (b.id === 'ff-cancel' && state.running?.taskId) return wd.tools.cancel(state.running.taskId);
      if (b.id === 'ff-run') return start();
    });

    async function startBatch() {
      const t = state.tool;
      const list = state.files.filter((f) => !(t.validate && t.validate(ctx(f))));
      state.jobs = {};
      list.forEach((f) => { state.jobs[f.id] = { state: 'waiting' }; });
      state.running = { pct: 0, taskId: null, label: '' };
      state.results = [];
      render();
      let ok = 0;
      for (let i = 0; i < list.length; i++) {
        if (!state.running) break; // cancelled
        const f = list[i];
        const job = state.jobs[f.id];
        job.state = 'running'; job.pct = 0;
        state.running.label = `file ${i + 1} of ${list.length}: ${f.name}`;
        render();
        try {
          const spec = t.build(ctx(f));
          const task = await run(spec.args, {
            duration: spec.duration,
            onStart: (tk) => (state.running.taskId = tk.id),
            onProgress: (p) => { job.pct = p; state.running.pct = ((i + p / 100) / list.length) * 100; render(); },
          });
          const out = (task.outputFiles || [])[0];
          if (!out) throw new Error('FFmpeg finished but produced no file');
          Object.assign(job, { state: 'done', path: out, name: out.split(/[\\/]/).pop(), size: await sizeOf(out) });
          ok++;
        } catch (err) {
          Object.assign(job, { state: 'error', error: err.message });
          if (err.message === 'Cancelled') { state.running = null; break; }
        }
        render();
      }
      state.running = null;
      render();
      if (ok) wd.notify(`${t.name} finished`, `${ok} of ${list.length} file${list.length === 1 ? '' : 's'} done`).catch(() => {});
    }

    async function start() {
      if (!(await checkSetup())) return;
      if (isBatch()) return startBatch();
      const t = state.tool;
      const c = ctx();
      let job;
      try { job = t.build(c); } catch (err) { wd.ui.toast(err.message, 'error'); return; }
      state.running = { pct: job.duration ? 0 : null, taskId: null };
      state.results = [];
      render();
      try {
        const task = await run(job.args, {
          duration: job.duration,
          subdir: job.subdir,
          onStart: (tk) => (state.running.taskId = tk.id),
          onProgress: (p) => { state.running.pct = p; render(); },
        });
        const files = (task.outputFiles || []).sort();
        if (!files.length) throw new Error('FFmpeg finished but produced no file');
        state.results = files.length > 3 && job.subdir
          ? [{ name: `${files.length} files in “${job.subdir}”`, path: files[0], detail: 'Saved to Downloads/Toolkit' }]
          : files.map((p) => ({ name: p.split(/[\\/]/).pop(), path: p, detail: 'Saved to Downloads/Toolkit' }));
        wd.notify(`${t.name} finished`, state.results.map((r) => r.name).join(', ')).catch(() => {});
      } catch (err) {
        state.results = [{ error: err.message }];
      }
      state.running = null;
      render();
    }

    checkSetup();
    let first = cfg.tools[0].id;
    try { first = localStorage.getItem('ffkit-tool-' + cfg.title) || first; } catch (_) {}
    select(cfg.tools.some((t) => t.id === first) ? first : cfg.tools[0].id);
  }

  return { mount, probe, run, audioCodec, atempo, parseTime, fmtTime, stem, ext };
})();
