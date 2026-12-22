/*
 * AIO Tool Kit Runtime SDK — injected into every runtime app as window.webdeck.
 * Apps are static HTML/JS; AIO Tool Kit provides storage, network, files,
 * notifications, background jobs and helper tools through this API.
 * Docs: docs/building-apps.md
 */
(function () {
  'use strict';
  if (window.webdeck) return;

  // Platform the app runs on ('android', 'ios', 'macos', 'windows', 'linux'); phones get a
  // `wd-mobile` class on <html>, where the shared stylesheet hides the in-app title header
  // (the Toolkit shell already shows the app's name).
  const PLATFORM = window.__webdeckPlatform || 'web';
  const MOBILE = PLATFORM === 'android' || PLATFORM === 'ios';
  document.documentElement.classList.add('wd-platform-' + PLATFORM);
  if (MOBILE) document.documentElement.classList.add('wd-mobile');

  const API = '/__webdeck/api';

  async function call(method, params) {
    let res;
    try {
      res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-WebDeck': '1' },
        body: JSON.stringify({ method, params: params || {} }),
      });
    } catch (e) {
      const err = new Error('AIO Tool Kit runtime is not reachable: ' + e.message);
      err.code = 'unreachable';
      throw err;
    }
    let body;
    try {
      body = await res.json();
    } catch (_) {
      const err = new Error('Invalid response from AIO Tool Kit runtime (' + res.status + ')');
      err.code = 'internal';
      throw err;
    }
    if (!body.ok) {
      const err = new Error(body.error || 'AIO Tool Kit call failed');
      err.code = body.code;
      throw err;
    }
    return body.result;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Polls a host task until it ends, streaming its output to opts.onLine. */
  async function followTask(task, opts) {
    if (opts.onStart) opts.onStart(task);
    let cursor = 0;
    const all = [];
    for (;;) {
      task = await call('tasks.get', { id: task.id, since: cursor });
      cursor = task.cursor;
      for (const line of task.lines) { all.push(line); if (opts.onLine) opts.onLine(line); }
      if (task.status !== 'running') break;
      await sleep(opts.pollMs || 300);
    }
    if (all.length > 1000) all.splice(0, all.length - 1000);
    task.lines = all;
    return task;
  }

  function collection(name) {
    return {
      find: (where, opts) => call('db.find', Object.assign({ collection: name, where: where || null }, opts || {})),
      get: (id) => call('db.get', { collection: name, id }),
      insert: (doc) => call('db.insert', { collection: name, doc }),
      update: (id, patch) => call('db.update', { collection: name, id, patch }),
      remove: (id) => call('db.remove', { collection: name, id }),
      removeWhere: (where) => call('db.removeWhere', { collection: name, where: where || null }),
      clear: () => call('db.removeWhere', { collection: name, where: null }),
    };
  }

  function wrapResponse(r) {
    r.json = () => JSON.parse(r.text);
    r.html = () => new DOMParser().parseFromString(r.text || '', 'text/html');
    return r;
  }

  const qs = new URLSearchParams(location.search);
  const jobId = qs.get('webdeck_job');
  const runId = qs.get('webdeck_run');

  const webdeck = {
    /** Where the app runs: 'android', 'ios', 'macos', 'windows' or 'linux'. */
    platform: PLATFORM,
    isMobile: MOBILE,
    version: '1.0.0',
    call,

    app: {
      info: () => call('app.info'),
    },

    /** Document storage scoped to this app. webdeck.db.collection('items').insert({...}) */
    db: {
      collection,
      collections: () => call('db.collections'),
    },

    /** Simple key/value storage scoped to this app. */
    kv: {
      get: (key, fallback) => call('kv.get', { key }).then((v) => (v === null || v === undefined ? fallback : v)),
      set: (key, value) => call('kv.set', { key, value }),
      remove: (key) => call('kv.set', { key, value: null }),
      all: () => call('kv.all'),
    },

    /** Server-side fetch without CORS limits. Requires "net". */
    net: {
      fetch: (url, opts) => call('net.fetch', Object.assign({ url }, opts || {})).then(wrapResponse),
      /**
       * Streams a file to ~/Downloads/Toolkit/<App>/ (needs "net" + "files"). No size limit.
       * opts: {name, subdir, headers, onProgress({received,total}), onStart(d)}. Resolves with {path, name, status}.
       */
      download: async (url, opts) => {
        opts = opts || {};
        let d = await call('net.download', { url, name: opts.name, subdir: opts.subdir, headers: opts.headers });
        if (opts.onStart) opts.onStart(d);
        while (d.status === 'running') {
          await sleep(400);
          d = await call('downloads.get', { id: d.id });
          if (opts.onProgress) opts.onProgress(d);
        }
        if (d.status !== 'done') throw Object.assign(new Error(d.error || 'Download ' + d.status), { code: d.status });
        return d;
      },
      cancelDownload: (id, opts) => call('downloads.cancel', Object.assign({ id }, opts || {})),
    },

    /** Terminal access (needs "shell"). Runs through the user's login shell; no TTY. */
    shell: {
      home: () => call('shell.home'),
      run: async (command, opts) => {
        opts = opts || {};
        let task = await call('shell.run', { command, cwd: opts.cwd });
        if (opts.onStart) opts.onStart(task);
        let cursor = 0;
        const all = [];
        for (;;) {
          task = await call('tasks.get', { id: task.id, since: cursor });
          cursor = task.cursor;
          for (const line of task.lines) { all.push(line); if (opts.onLine) opts.onLine(line); }
          if (task.status !== 'running') break;
          await sleep(opts.pollMs || 250);
        }
        task.lines = all;
        return task;
      },
      cancel: (taskId) => call('tasks.cancel', { id: taskId }),
    },

    /**
     * Python 3 (needs "shell"). Built in on Android; on desktop it uses the system Python
     * or installs a portable one (webdeck.tools.install('python')).
     * run({script: 'main.py' | code: 'print(1)', args, cwd, onLine, onStart}) → task with lines.
     * Relative script paths point into this app's folder, so apps can ship their own .py files.
     */
    python: {
      status: () => call('python.status'),
      /**
       * Makes sure Python is on the device: it is only downloaded when an app first needs it
       * (asks the user). opts.onProgress({message, progress}) follows the download.
       */
      ensure: async (opts) => {
        opts = opts || {};
        let st = await call('python.status');
        if (st.installed) return st;
        if (!st.installing) await call('python.install');
        for (;;) {
          await sleep(700);
          st = await call('python.status');
          if (st.installed) return st;
          if (!st.installing) throw Object.assign(new Error('Python could not be installed' + (st.error ? ': ' + st.error : '. Check your connection and try again.')), { code: 'not_installed' });
          if (opts.onProgress) opts.onProgress(st.installing);
        }
      },
      run: async (opts) => {
        opts = typeof opts === 'string' ? { script: opts } : (opts || {});
        await webdeck.python.ensure(opts);
        const task = await call('python.run', { script: opts.script, code: opts.code, args: opts.args || [], cwd: opts.cwd });
        return followTask(task, opts);
      },
      /** pip into AIO Tool Kit's private package folder: pip(['install', 'requests']). */
      pip: async (args, opts) => {
        opts = opts || {};
        await webdeck.python.ensure(opts);
        const task = await call('python.pip', { args: Array.isArray(args) ? args : String(args).split(/\s+/) });
        return followTask(task, opts);
      },
    },

    /** Requires "files". */
    files: {
      /** Native picker. Returns [{id, name, size, path, ext, url}] — url is same-origin, safe for <img>/canvas. */
      pick: (opts) => call('files.pick', opts || {}),
      /** Pick a folder; returns {path, name, files:[…]} filtered by opts.extensions. Access is remembered. */
      pickFolder: (opts) => call('files.pickFolder', opts || {}),
      /** List files in a remembered folder (or the app's downloads folder). */
      list: (path, opts) => call('files.list', Object.assign({ path }, opts || {})),
      /** Same-origin URL for a file the app may read (picked with remember, in a remembered folder, or saved by the app). */
      url: (path) => call('files.url', { path }),
      /** Registers a File/Blob (e.g. from drag & drop) with the host; returns the same shape as pick(). */
      upload: async (file) => {
        const res = await fetch('/__webdeck/upload?name=' + encodeURIComponent(file.name || 'file'), {
          method: 'POST',
          headers: { 'X-WebDeck': '1' },
          body: file,
        });
        const body = await res.json();
        if (!body.ok) throw Object.assign(new Error(body.error), { code: body.code });
        return body.result;
      },
      /** Save to ~/Downloads/Toolkit/<App>/ — pass {name, text} or {name, base64 | blob}. */
      save: async (opts) => {
        if (opts && opts.blob instanceof Blob) {
          const b64 = await new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result));
            fr.onerror = () => reject(fr.error);
            fr.readAsDataURL(opts.blob);
          });
          opts = Object.assign({}, opts, { base64: b64 });
          delete opts.blob;
        }
        return call('files.save', opts);
      },
      /** Deletes a file (or, with recursive, a folder) inside this app's own downloads folder. */
      remove: (path, opts) => call('files.remove', Object.assign({ path }, opts || {})),
      reveal: (path) => call('files.reveal', { path }),
      open: (path) => call('files.open', { path }),
      openFolder: () => call('files.openFolder'),
      downloadsDir: () => call('files.downloadsDir'),
    },

    /** Requires "notify". */
    notify: (title, body, opts) => call('notify', Object.assign({ title, body: body || '' }, opts || {})),

    /**
     * Device lock: fingerprint / Face ID / Touch ID / Windows Hello. Always available.
     * Secrets are private to this app and only returned after a successful biometric check.
     */
    auth: {
      /** { biometric: bool } */
      status: () => call('auth.status'),
      /** Shows the system prompt; resolves true when the user passed. */
      verify: (reason) => call('auth.verify', { reason }),
      /** Stores a string after a biometric check (pass null to delete, no prompt). */
      setSecret: (key, value, reason) => call('auth.setSecret', { key, value: value == null ? null : String(value), reason }),
      hasSecret: (key) => call('auth.hasSecret', { key }),
      /** Prompts for biometrics, then resolves with the stored string (or null if none). */
      getSecret: (key, reason) => call('auth.getSecret', { key, reason }),
    },

    /** Opens an http(s) link in the system browser. */
    openUrl: (url) => call('system.openUrl', { url }),

    /** Helper programs (yt-dlp, ffmpeg, pandoc, libreoffice). Requires "tools". Desktop only. */
    tools: {
      status: (opts) => call('tools.status', opts || {}),
      /** Asks the user, then downloads the tool in the background. Resolves when installed. */
      install: async (tool, onProgress) => {
        await call('tools.install', { tool });
        for (;;) {
          await sleep(700);
          const s = await call('tools.status');
          const t = s[tool];
          if (t && t.installing) {
            if (onProgress) onProgress(t.installing);
            continue;
          }
          if (t && t.installed) return t;
          throw new Error('Installing ' + tool + ' failed' + (t && t.error ? ': ' + t.error : '. Check your connection and try again.'));
        }
      },
      /**
       * Runs a tool in this app's downloads folder (or opts.subdir inside it). Streams output lines to opts.onLine.
       * Resolves with {status, exitCode, outputFiles, lines}. opts.onStart receives the task (for cancel()).
       */
      run: async (tool, args, opts) => {
        opts = opts || {};
        let task = await call('tools.run', { tool, args: args || [], subdir: opts.subdir });
        if (opts.onStart) opts.onStart(task);
        let cursor = 0;
        const all = [];
        for (;;) {
          task = await call('tasks.get', { id: task.id, since: cursor });
          cursor = task.cursor;
          for (const line of task.lines) {
            all.push(line);
            if (opts.onLine) opts.onLine(line);
          }
          if (task.status !== 'running') break;
          await sleep(opts.pollMs || 400);
        }
        if (all.length > 400) all.splice(0, all.length - 400);
        task.lines = all;
        return task;
      },
      cancel: (taskId) => call('tasks.cancel', { id: taskId }),
    },

    /**
     * A private Suwayomi-Server that Toolkit downloads and runs on 127.0.0.1, for Mihon extensions.
     * Requires "tools". Desktop only: status().supported is false elsewhere.
     */
    suwayomi: {
      status: () => call('suwayomi.status'),
      /** Asks the user, then downloads it (about 330 MB). Resolves when installed. */
      install: async (onProgress) => {
        await call('suwayomi.install');
        for (;;) {
          await sleep(800);
          const s = await call('suwayomi.status');
          if (s.installing) { if (onProgress) onProgress(s.installing); continue; }
          if (s.installed) return s;
          throw new Error('Installing Suwayomi failed' + (s.error ? ': ' + s.error : '. Check your connection and try again.'));
        }
      },
      /** Starts it (if needed) and resolves once it answers, with its status ({url, version…}). */
      start: (port) => call('suwayomi.start', port ? { port } : {}),
      stop: () => call('suwayomi.stop'),
      uninstall: (keepData) => call('suwayomi.uninstall', { keepData: keepData !== false }),
    },

    /** AIO Tool Kit Cloud: reach other AIO Tool Kit users over the internet by number. Requires "link". */
    cloud: {
      status: () => call('cloud.status'),
      connect: () => call('cloud.connect'),
      available: (number) => call('cloud.available', { number }),
      setProfile: (profile) => call('cloud.setProfile', profile || {}),
      lookup: (number) => call('cloud.lookup', { number }),
      /** { iceServers, relay } for RTCPeerConnection; includes TURN relays when configured. */
      iceServers: () => call('cloud.iceServers'),
      send: (to, channel, payload) => call('cloud.send', { to, channel, payload }),
      inbox: (opts) => call('cloud.inbox', opts || {}),
    },

    /** Device Link: paired AIO Tool Kit devices on the local network. Requires "link". */
    link: {
      status: () => call('link.status'),
      enable: (enabled) => call('link.enable', { enabled: enabled !== false }),
      setName: (name) => call('link.setName', { name }),
      peers: () => call('link.peers'),
      pairCode: () => call('link.pairCode'),
      pair: (addr, code, port) => call('link.pair', { addr, code, port }),
      unpair: (id) => call('link.unpair', { id }),
      send: (peer, channel, payload) => call('link.send', { peer, channel, payload }),
      sendFile: (peer, path) => call('link.sendFile', { peer, path }),
      inbox: (opts) => call('link.inbox', opts || {}),
      clearInbox: (channel) => call('link.clearInbox', { channel }),
      receivedDir: () => call('link.receivedDir'),
      clipboard: {
        history: () => call('link.clipboard', { action: 'history' }),
        setSync: (enabled) => call('link.clipboard', { action: 'setSync', enabled }),
        share: (text) => call('link.clipboard', { action: 'share', text }),
        copy: (text) => call('link.clipboard', { action: 'copy', text }),
      },
    },

    /** shareAnything: send to / receive from LocalSend-compatible devices. Requires "link". */
    share: {
      status: () => call('share.status'),
      enable: (enabled) => call('share.enable', { enabled: enabled !== false }),
      configure: (opts) => call('share.configure', opts || {}),
      devices: () => call('share.devices'),
      refresh: () => call('share.refresh'),
      scan: () => call('share.scan'),
      addDevice: (address, port) => call('share.addDevice', { address, port }),
      send: (device, opts) => call('share.send', Object.assign({ device }, opts || {})),
      transfers: () => call('share.transfers'),
      respond: (id, accept) => call('share.respond', { id, accept: accept !== false }),
      cancel: (id) => call('share.cancel', { id }),
      clear: () => call('share.clear'),
    },

    /** Background jobs declared in webdeck.json. Requires "jobs". */
    jobs: {
      list: () => call('jobs.list'),
      run: (id) => call('jobs.run', { id }),
    },

    /**
     * Present when this page was opened by the scheduler to run a job.
     * Do the work, then call webdeck.job.done('summary') (or fail(error)).
     */
    job: {
      active: !!(jobId && runId),
      id: jobId,
      runId,
      done: (summary) => call('job.done', { runId, summary: summary == null ? '' : String(summary) }),
      fail: (error) => call('job.fail', { runId, error: String(error && error.message ? error.message : error) }),
      log: (message) => call('job.log', { runId, message: String(message) }),
      /** Runs fn, then reports done/fail automatically. */
      run: async (fn) => {
        try {
          const summary = await fn();
          await webdeck.job.done(summary);
        } catch (e) {
          await webdeck.job.fail(e);
        }
      },
    },

    /** Small UI helpers shared by apps. */
    ui: {
      toast(message, kind) {
        let host = document.getElementById('wd-toasts');
        if (!host) {
          host = document.createElement('div');
          host.id = 'wd-toasts';
          host.className = 'wd-toasts';
          document.body.appendChild(host);
        }
        const el = document.createElement('div');
        el.className = 'wd-toast' + (kind ? ' wd-toast-' + kind : '');
        el.textContent = message;
        host.appendChild(el);
        setTimeout(() => el.classList.add('wd-toast-out'), 3200);
        setTimeout(() => el.remove(), 3700);
      },
      escape(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      },
      formatBytes(n) {
        if (!n && n !== 0) return '';
        const u = ['B', 'KB', 'MB', 'GB'];
        let i = 0;
        while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
        return (i ? n.toFixed(1) : n) + ' ' + u[i];
      },
      timeAgo(iso) {
        if (!iso) return 'never';
        const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
        if (s < 60) return 'just now';
        if (s < 3600) return Math.round(s / 60) + 'm ago';
        if (s < 86400) return Math.round(s / 3600) + 'h ago';
        return Math.round(s / 86400) + 'd ago';
      },
    },
  };

  // Phone keyboards capitalize and "correct" the first word, which breaks links, commands and
  // code. Turn that off for fields that look like they hold one, unless the app chose otherwise.
  const TECHNICAL = /url|link|http|www\.|command|cmd|path|folder|regex|json|query|token|api|key|host|email|user|ssh|git/i;
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!el || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    if (el.hasAttribute('autocapitalize')) return;
    const hint = [el.type, el.id, el.name, el.placeholder, el.getAttribute('inputmode'), el.className].join(' ');
    if (['url', 'email', 'password'].includes(el.type) || TECHNICAL.test(hint) || el.classList.contains('wd-mono')) {
      el.setAttribute('autocapitalize', 'off');
      el.setAttribute('autocorrect', 'off');
      el.spellcheck = false;
    }
  }, true);

  // Phone WebViews ignore <a download> links (and a.click() on them), so files an app
  // "downloads" that way would silently go nowhere. On phones they are saved into the app's
  // folder in Downloads instead (Android: Download/Toolkit/<App>, iOS: Files › AIO Tool Kit).
  if (MOBILE) {
    const saveLink = (a) => {
      const href = a.href;
      const name = a.getAttribute('download') || decodeURIComponent((href.split(/[?#]/)[0].split('/').pop() || '')) || 'download';
      // Start reading at once: apps often revoke a blob: URL right after click().
      const blob = fetch(href).then((r) => r.blob());
      (async () => {
        const data = await blob;
        const b64 = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result));
          fr.onerror = () => reject(fr.error);
          fr.readAsDataURL(data);
        });
        const saved = await call('files.saveDownload', { name, base64: b64 });
        webdeck.ui.toast('Saved ' + saved.name + (PLATFORM === 'ios' ? ' to Files › AIO Tool Kit' : ' to Downloads › Toolkit'), 'ok');
      })().catch((e) => webdeck.ui.toast('Could not save ' + name + ': ' + e.message, 'error'));
    };
    const isDownload = (a) => a && a.hasAttribute('download') && a.href && !/^javascript:/i.test(a.href);
    const nativeClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (isDownload(this)) return saveLink(this);
      return nativeClick.call(this);
    };
    document.addEventListener('click', (e) => {
      const a = e.target && e.target.closest ? e.target.closest('a[download]') : null;
      if (!isDownload(a) || e.defaultPrevented) return;
      e.preventDefault();
      saveLink(a);
    });
  }

  window.webdeck = webdeck;
  window.dispatchEvent(new Event('webdeck:ready'));
})();
