// In-call features for Calls, following Jitsi Meet's feature set (github.com/jitsi/jitsi-meet,
// Apache-2.0): chat, reactions, raise hand, screen sharing, device and audio settings,
// connection quality and stats, local recording, tile view, picture-in-picture and
// keyboard shortcuts. A data channel carries chat and state; media changes use
// replaceTrack on a video sender reserved at call setup, so no renegotiation is needed
// (older app versions without the data channel still get a plain call).
window.CallMeet = (() => {
  'use strict';
  const wd = window.webdeck;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  const REACTIONS = ['👍', '👏', '😂', '😮', '❤️', '🎉', '🤔', '👋'];

  let H = null;              // hooks from app.js: getPc, getLocal, isCaller, peerName, toast
  let dc = null;             // data channel
  let remoteStream = null;
  let remoteVideoTrack = null;
  let remote = null;         // last state from the other side, null for older versions
  const me = { mic: true, cam: false, screen: false, hand: false, rec: false };
  let screenTrack = null, camTrack = null;
  let chat = [], unread = 0;
  let statsTimer = null, lastBytes = null, showStats = false;
  let rec = null, recChunks = [], recStart = 0, recTimer = null, recCtx = null;
  let tile = false, pttDown = false;
  const prefs = { ns: true, ec: true, agc: true, hd: true, mic: '', cam: '', spk: '', facing: 'user' };

  // ------------------------------------------------------------------ setup
  async function init(hooks) {
    H = hooks;
    Object.assign(prefs, (await wd.kv.get('meet_prefs', {})) || {});
    $('btnShare').hidden = !(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
    $('btnPip').hidden = !document.pictureInPictureEnabled;
    bind();
  }
  const savePrefs = () => wd.kv.set('meet_prefs', prefs);
  /** getUserMedia constraints with the user's devices and audio processing choices. */
  function constraints(video) {
    const audio = { echoCancellation: prefs.ec, noiseSuppression: prefs.ns, autoGainControl: prefs.agc, ...(prefs.mic ? { deviceId: { exact: prefs.mic } } : {}) };
    const v = video ? { ...(prefs.cam ? { deviceId: { exact: prefs.cam } } : { facingMode: prefs.facing }), width: { ideal: prefs.hd ? 1280 : 640 }, height: { ideal: prefs.hd ? 720 : 360 } } : false;
    return { audio, video: v };
  }

  /** Called for every new RTCPeerConnection. */
  function attach(pc) {
    remote = null;
    remoteStream = new MediaStream();
    remoteVideoTrack = null;
    const local = H.getLocal();
    me.mic = local ? local.getAudioTracks().some((t) => t.enabled) : true;
    me.cam = !!(local && local.getVideoTracks().some((t) => t.enabled && t.readyState === 'live'));
    camTrack = local ? local.getVideoTracks()[0] || null : null;
    if (H.isCaller()) {
      // Reserve a video sender even in a voice call, so camera or screen can start later.
      // Only when the other side has this version: older ones would show a black video.
      if (H.peerMeet() && !pc.getTransceivers().some((t) => t.receiver.track && t.receiver.track.kind === 'video')) {
        pc.addTransceiver('video', { direction: 'sendrecv', streams: local ? [local] : [] });
      }
      setupChannel(pc.createDataChannel('webdeck-meet', { ordered: true }));
    }
    pc.ondatachannel = (e) => setupChannel(e.channel);
    pc.ontrack = (e) => {
      const t = e.track;
      if (!remoteStream.getTracks().includes(t)) remoteStream.addTrack(t);
      if (t.kind === 'video') {
        remoteVideoTrack = t;
        t.onmute = t.onunmute = updateRemoteVideo;
      }
      const v = $('remoteVideo');
      if (v.srcObject !== remoteStream) v.srcObject = remoteStream;
      v.muted = false;
      v.play().catch(() => {});
      if (prefs.spk && v.setSinkId) v.setSinkId(prefs.spk).catch(() => {});
      updateRemoteVideo();
    };
    startStats(pc);
    renderBadges();
  }
  /** Callee: answer with a video sender too, so this side can also start camera or screen later. */
  function prepareAnswer(pc) {
    for (const t of pc.getTransceivers()) {
      if (t.receiver.track && t.receiver.track.kind === 'video' && !t.sender.track && t.direction !== 'sendrecv') {
        try { t.direction = 'sendrecv'; } catch (_) {}
      }
    }
  }
  const videoSender = () => {
    const pc = H.getPc();
    if (!pc) return null;
    const t = pc.getTransceivers().find((x) => x.receiver.track && x.receiver.track.kind === 'video' && x.direction !== 'stopped');
    return t ? t.sender : null;
  };
  const audioSender = () => H.getPc()?.getSenders().find((s) => s.track && s.track.kind === 'audio') || null;

  function setupChannel(ch) {
    dc = ch;
    ch.onopen = () => { sendState(); renderBadges(); $('btnChat').disabled = false; };
    ch.onclose = () => { if (dc === ch) dc = null; };
    ch.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch (_) { return; }
      if (m.t === 'state') { const wasRec = remote?.rec; remote = m; updateRemoteVideo(); renderBadges(); if (m.rec && !wasRec) H.toast(`${H.peerName()} started recording this call`, 'ok'); }
      else if (m.t === 'chat') { chat.push({ from: 'them', text: String(m.text || '').slice(0, 4000), at: Date.now() }); if ($('meetChat').hidden) { unread++; H.toast(`${H.peerName()}: ${String(m.text).slice(0, 60)}`, 'ok'); } renderChat(); }
      else if (m.t === 'react') floatReaction(m.e, true);
    };
  }
  const send = (obj) => { if (dc && dc.readyState === 'open') { dc.send(JSON.stringify(obj)); return true; } return false; };
  const sendState = () => send({ t: 'state', ...me });

  /** Shows the remote video only when the other side is really sending camera or screen. */
  function updateRemoteVideo() {
    const v = $('remoteVideo');
    const on = remote ? (remote.cam || remote.screen) : !!(remoteVideoTrack && !remoteVideoTrack.muted && remoteVideoTrack.readyState === 'live');
    v.style.display = on ? 'block' : 'none';
    v.style.objectFit = remote && remote.screen ? 'contain' : 'cover';
    $('callOverlayText').hidden = on;
    $('btnPip').disabled = !on;
  }

  // --------------------------------------------------------------- controls
  function onMicChanged(muted) { me.mic = !muted; sendState(); }
  async function toggleCam() {
    const local = H.getLocal();
    if (!local) return;
    if (me.screen) await stopShare(true);
    let track = local.getVideoTracks().find((t) => t.readyState === 'live');
    if (!track) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: constraints(true).video });
        track = s.getVideoTracks()[0];
        local.addTrack(track);
        camTrack = track;
        await videoSender()?.replaceTrack(track);
        me.cam = true;
      } catch (e) { H.toast('Camera not available: ' + e.message, 'err'); return; }
    } else {
      me.cam = !track.enabled || !me.cam;
      track.enabled = me.cam;
      await videoSender()?.replaceTrack(me.cam ? track : null).catch(() => {});
    }
    showLocal();
    $('btnToggleCam').classList.toggle('active', !me.cam);
    sendState();
  }
  function showLocal() {
    const local = H.getLocal();
    const v = $('localVideo');
    const show = me.screen || me.cam;
    if (me.screen && screenTrack) { v.srcObject = new MediaStream([screenTrack]); v.style.transform = 'none'; }
    else { v.srcObject = local; v.style.transform = prefs.facing === 'environment' ? 'none' : 'scaleX(-1)'; }
    $('localPip').hidden = !show;
    $('localPip').style.display = show ? 'block' : 'none';
  }
  async function toggleShare() { return me.screen ? stopShare() : startShare(); }
  async function startShare() {
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false });
      screenTrack = s.getVideoTracks()[0];
      screenTrack.contentHint = 'detail';
      screenTrack.onended = () => stopShare();
      const sender = videoSender();
      if (!sender) throw new Error('This call cannot carry video. Call again to share your screen.');
      await sender.replaceTrack(screenTrack);
      me.screen = true;
      $('btnShare').classList.add('on');
      showLocal(); sendState();
      H.toast('You are sharing your screen', 'ok');
    } catch (e) {
      if (screenTrack) screenTrack.stop();
      screenTrack = null;
      if (e.name !== 'NotAllowedError') H.toast('Could not share the screen: ' + e.message, 'err');
    }
  }
  async function stopShare(quiet) {
    if (screenTrack) { screenTrack.onended = null; screenTrack.stop(); }
    screenTrack = null;
    me.screen = false;
    $('btnShare').classList.remove('on');
    const cam = H.getLocal()?.getVideoTracks().find((t) => t.readyState === 'live');
    await videoSender()?.replaceTrack(me.cam && cam ? cam : null).catch(() => {});
    showLocal();
    if (!quiet) sendState();
  }
  function toggleHand() {
    me.hand = !me.hand;
    $('btnHand').classList.toggle('on', me.hand);
    sendState();
    if (!dc) H.toast('The other device needs the latest Calls app to see a raised hand', 'err');
  }
  function react(e) {
    floatReaction(e, false);
    if (!send({ t: 'react', e })) H.toast('The other device needs the latest Calls app for reactions', 'err');
  }
  function floatReaction(e, theirs) {
    const el = document.createElement('div');
    el.className = 'reaction-float';
    el.textContent = e;
    el.style.left = (theirs ? 12 + Math.random() * 30 : 58 + Math.random() * 30) + '%';
    $('callStage').appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  // -------------------------------------------------------------------- chat
  function renderChat() {
    $('meetChatList').innerHTML = chat.length ? chat.map((m) => `<div class="mc ${m.from}"><div>${esc(m.text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="#" data-url="$1">$1</a>')}</div><small>${m.from === 'me' ? 'You' : esc(H.peerName())} · ${new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small></div>`).join('') : '<div class="wd-small" style="color:#94A3B8;text-align:center;margin-top:20px">Messages here are only part of this call.</div>';
    $('meetChatList').scrollTop = $('meetChatList').scrollHeight;
    $('chatBadge').hidden = !unread;
    $('chatBadge').textContent = unread;
  }
  function toggleChat(force) {
    const open = force ?? $('meetChat').hidden;
    $('meetChat').hidden = !open;
    if (open) { unread = 0; renderChat(); $('meetChatInput').focus(); }
    $('btnChat').classList.toggle('on', open);
  }
  function sendChat() {
    const text = $('meetChatInput').value.trim();
    if (!text) return;
    if (!send({ t: 'chat', text })) { H.toast('Chat needs the latest Calls app on the other device', 'err'); return; }
    chat.push({ from: 'me', text, at: Date.now() });
    $('meetChatInput').value = '';
    renderChat();
  }

  // --------------------------------------------------------------- badges/stats
  function renderBadges() {
    const b = [];
    if (remote) {
      if (!remote.mic) b.push('<span class="pb">🔇 Muted</span>');
      if (remote.hand) b.push('<span class="pb hand">✋ Hand raised</span>');
      if (remote.screen) b.push('<span class="pb">🖥 Presenting</span>');
      if (remote.rec) b.push('<span class="pb rec">⏺ Recording</span>');
    }
    if (me.rec) b.push(`<span class="pb rec">⏺ REC ${fmtDur((Date.now() - recStart) / 1000)}</span>`);
    if (me.hand) b.push('<span class="pb hand">✋ You</span>');
    $('peerBadges').innerHTML = b.join('');
  }
  const fmtDur = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function startStats(pc) {
    clearInterval(statsTimer);
    lastBytes = null;
    statsTimer = setInterval(async () => {
      if (!pc || pc.connectionState === 'closed') return clearInterval(statsTimer);
      let rtt = null, lost = 0, got = 0, inB = 0, outB = 0, w = 0, h = 0, fps = 0, codec = '', relay = false;
      try {
        const st = await pc.getStats();
        st.forEach((r) => {
          if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') { rtt = r.currentRoundTripTime; const lc = st.get(r.localCandidateId); relay = lc && lc.candidateType === 'relay'; }
          if (r.type === 'inbound-rtp') { lost += r.packetsLost || 0; got += r.packetsReceived || 0; inB += r.bytesReceived || 0; if (r.kind === 'video' && r.frameWidth) { w = r.frameWidth; h = r.frameHeight; fps = r.framesPerSecond || 0; } if (r.codecId && st.get(r.codecId)) codec += (codec ? ' / ' : '') + st.get(r.codecId).mimeType.split('/')[1]; }
          if (r.type === 'outbound-rtp') outB += r.bytesSent || 0;
        });
      } catch (_) { return; }
      const now = Date.now();
      let inK = 0, outK = 0;
      if (lastBytes) { const dt = (now - lastBytes.t) / 1000; inK = Math.max(0, (inB - lastBytes.inB) * 8 / 1000 / dt); outK = Math.max(0, (outB - lastBytes.outB) * 8 / 1000 / dt); }
      lastBytes = { t: now, inB, outB };
      const loss = got + lost ? (lost / (got + lost)) * 100 : 0;
      const q = rtt === null ? 0 : rtt < 0.2 && loss < 2 ? 3 : rtt < 0.45 && loss < 6 ? 2 : 1;
      $('quality').innerHTML = `<i class="${q >= 1 ? 'on' : ''}"></i><i class="${q >= 2 ? 'on' : ''}"></i><i class="${q >= 3 ? 'on' : ''}"></i>`;
      $('quality').title = ['Connecting…', 'Poor connection', 'Fair connection', 'Good connection'][q];
      $('quality').className = 'quality q' + q;
      $('meetStats').hidden = !showStats;
      if (showStats) {
        $('meetStats').innerHTML = [
          ['Round trip', rtt === null ? '–' : Math.round(rtt * 1000) + ' ms'], ['Packet loss', loss.toFixed(1) + ' %'],
          ['Download', Math.round(inK) + ' kbps'], ['Upload', Math.round(outK) + ' kbps'],
          ['Video', w ? `${w}×${h} @ ${Math.round(fps)} fps` : 'none'], ['Codecs', codec || '–'], ['Route', relay ? 'Relay server' : 'Direct'],
        ].map(([k, v]) => `<div><span>${k}</span><b>${esc(v)}</b></div>`).join('');
      }
      if (me.rec) renderBadges();
    }, 2000);
  }

  // --------------------------------------------------------------- recording
  async function toggleRecord() { return rec ? stopRecord() : startRecord(); }
  function startRecord() {
    if (!window.MediaRecorder) return H.toast('Recording is not supported here', 'err');
    try {
      recCtx = new (window.AudioContext || window.webkitAudioContext)();
      const dest = recCtx.createMediaStreamDestination();
      const add = (s) => { if (s && s.getAudioTracks().length) recCtx.createMediaStreamSource(new MediaStream(s.getAudioTracks())).connect(dest); };
      add(remoteStream);
      add(H.getLocal());
      const tracks = [...dest.stream.getAudioTracks()];
      const vid = remote && (remote.cam || remote.screen) && remoteVideoTrack ? remoteVideoTrack : null;
      if (vid) tracks.push(vid);
      const type = vid ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported(t)) : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
      rec = new MediaRecorder(new MediaStream(tracks), type ? { mimeType: type } : undefined);
      recChunks = [];
      rec.ondataavailable = (e) => e.data.size && recChunks.push(e.data);
      rec.onstop = saveRecording;
      rec.start(1000);
      recStart = Date.now();
      me.rec = true;
      $('btnRecord').classList.add('on');
      $('btnRecord').textContent = '⏹ Stop recording';
      sendState(); renderBadges();
      H.toast('Recording. The other side is told.', 'ok');
    } catch (e) { rec = null; H.toast('Could not record: ' + e.message, 'err'); }
  }
  function stopRecord() {
    if (!rec) return;
    me.rec = false;
    $('btnRecord').classList.remove('on');
    $('btnRecord').textContent = '⏺ Record this call';
    try { rec.stop(); } catch (_) {}
    sendState(); renderBadges();
  }
  async function saveRecording() {
    const r = rec;
    rec = null;
    const type = r.mimeType || 'video/webm';
    const blob = new Blob(recChunks, { type });
    recChunks = [];
    recCtx?.close().catch(() => {});
    recCtx = null;
    const ext = /mp4/.test(type) ? (type.startsWith('audio') ? 'm4a' : 'mp4') : 'webm';
    const d = new Date();
    const name = `Call with ${H.peerName().replace(/[\\/:*?"<>|]/g, '')} ${d.toISOString().slice(0, 10)} ${String(d.getHours()).padStart(2, '0')}-${String(d.getMinutes()).padStart(2, '0')}.${ext}`;
    try {
      const saved = await wd.files.save({ name, blob });
      H.toast(`Recording saved: ${saved.name}`, 'ok');
    } catch (e) { H.toast('Could not save the recording: ' + e.message, 'err'); }
  }

  // ------------------------------------------------------------ device settings
  async function settings() {
    let devs = [];
    try { devs = await navigator.mediaDevices.enumerateDevices(); } catch (_) {}
    const opts = (kind, cur) => `<option value="">Default</option>${devs.filter((d) => d.kind === kind).map((d, i) => `<option value="${esc(d.deviceId)}" ${d.deviceId === cur ? 'selected' : ''}>${esc(d.label || `${kind} ${i + 1}`)}</option>`).join('')}`;
    const canSink = 'setSinkId' in HTMLMediaElement.prototype;
    $('meetDlgCard').innerHTML = `<h3 style="margin:0 0 12px">Audio & video</h3>
      <label class="ml">Microphone<select class="wd-select" id="msMic">${opts('audioinput', prefs.mic)}</select></label>
      <label class="ml">Camera<select class="wd-select" id="msCam">${opts('videoinput', prefs.cam)}</select></label>
      ${canSink ? `<label class="ml">Speaker<select class="wd-select" id="msSpk">${opts('audiooutput', prefs.spk)}</select></label>` : ''}
      <label class="mc2"><input type="checkbox" id="msNs" ${prefs.ns ? 'checked' : ''}> Noise suppression</label>
      <label class="mc2"><input type="checkbox" id="msEc" ${prefs.ec ? 'checked' : ''}> Echo cancellation</label>
      <label class="mc2"><input type="checkbox" id="msAgc" ${prefs.agc ? 'checked' : ''}> Automatic volume</label>
      <label class="mc2"><input type="checkbox" id="msHd" ${prefs.hd ? 'checked' : ''}> HD video (720p)</label>
      <p class="wd-small" style="color:#94A3B8;margin:10px 0 0">Keys: M mute · V camera · D share screen · C chat · R raise hand · T tile view · F full screen · S stats · hold Space to talk while muted.</p>
      <div style="display:flex;justify-content:flex-end;margin-top:14px"><button class="wd-btn wd-btn-primary" id="msDone">Done</button></div>`;
    $('meetDlg').hidden = false;
    $('msDone').onclick = () => { $('meetDlg').hidden = true; };
    $('meetDlgCard').onchange = async (e) => {
      const id = e.target.id;
      if (id === 'msMic') { prefs.mic = e.target.value; await switchMic(); }
      if (id === 'msCam') { prefs.cam = e.target.value; await switchCam(); }
      if (id === 'msSpk') { prefs.spk = e.target.value; $('remoteVideo').setSinkId?.(prefs.spk).catch((err) => H.toast(err.message, 'err')); }
      if (id === 'msNs' || id === 'msEc' || id === 'msAgc') {
        prefs[{ msNs: 'ns', msEc: 'ec', msAgc: 'agc' }[id]] = e.target.checked;
        const t = H.getLocal()?.getAudioTracks()[0];
        // Some devices only apply these when the microphone is reopened.
        try { await t?.applyConstraints({ echoCancellation: prefs.ec, noiseSuppression: prefs.ns, autoGainControl: prefs.agc }); } catch (_) { await switchMic(); }
      }
      if (id === 'msHd') { prefs.hd = e.target.checked; const t = H.getLocal()?.getVideoTracks()[0]; t?.applyConstraints({ width: { ideal: prefs.hd ? 1280 : 640 }, height: { ideal: prefs.hd ? 720 : 360 } }).catch(() => {}); }
      savePrefs();
    };
  }
  async function switchMic() {
    const local = H.getLocal();
    if (!local) return;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: constraints(false).audio });
      const nt = s.getAudioTracks()[0];
      const old = local.getAudioTracks()[0];
      nt.enabled = me.mic;
      await audioSender()?.replaceTrack(nt);
      if (old) { local.removeTrack(old); old.stop(); }
      local.addTrack(nt);
    } catch (e) { H.toast('Could not switch microphone: ' + e.message, 'err'); }
  }
  async function switchCam() {
    const local = H.getLocal();
    const old = local?.getVideoTracks()[0];
    if (!local || !old || !me.cam) return;
    try {
      old.stop();
      const s = await navigator.mediaDevices.getUserMedia({ video: constraints(true).video });
      const nt = s.getVideoTracks()[0];
      local.removeTrack(old);
      local.addTrack(nt);
      camTrack = nt;
      if (!me.screen) await videoSender()?.replaceTrack(nt);
      showLocal();
    } catch (e) { H.toast('Could not switch camera: ' + e.message, 'err'); }
  }
  async function flipCam() {
    prefs.facing = prefs.facing === 'user' ? 'environment' : 'user';
    prefs.cam = '';
    savePrefs();
    await switchCam();
  }

  // ------------------------------------------------------------------ layout
  function toggleTile() { tile = !tile; $('callStage').classList.toggle('tile', tile); $('btnTile').classList.toggle('on', tile); }
  async function pip() {
    try { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await $('remoteVideo').requestPictureInPicture(); } catch (e) { H.toast(e.message, 'err'); }
  }
  async function full() {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await $('callStage').requestFullscreen(); } catch (e) { H.toast(e.message, 'err'); }
  }
  function moreMenu() {
    const el = $('meetMenu');
    el.hidden = !el.hidden;
  }

  function bind() {
    $('btnShare').onclick = toggleShare;
    $('btnChat').onclick = () => toggleChat();
    $('btnHand').onclick = toggleHand;
    $('btnReact').onclick = () => { $('reactBar').hidden = !$('reactBar').hidden; };
    $('reactBar').innerHTML = REACTIONS.map((e) => `<button data-e="${e}">${e}</button>`).join('');
    $('reactBar').onclick = (e) => { const b = e.target.closest('[data-e]'); if (b) { react(b.dataset.e); $('reactBar').hidden = true; } };
    $('btnMore').onclick = moreMenu;
    $('meetMenu').onclick = (e) => {
      if (e.target.closest('button')) $('meetMenu').hidden = true;
      const k = e.target.closest('[data-k]')?.dataset.k;
      if (!k) return;
      ({ settings, stats: () => { showStats = !showStats; $('meetStats').hidden = !showStats; }, tile: toggleTile, flip: flipCam, full })[k]?.();
    };
    $('btnRecord').onclick = toggleRecord;
    $('btnPip').onclick = pip;
    $('btnTile').onclick = toggleTile;
    $('meetChatSend').onclick = sendChat;
    $('meetChatInput').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } if (e.key === 'Escape') toggleChat(false); };
    $('meetChatClose').onclick = () => toggleChat(false);
    $('meetChatList').onclick = (e) => { const u = e.target.closest('[data-url]'); if (u) { e.preventDefault(); wd.openUrl(u.dataset.url); } };
    $('localPip').ondblclick = toggleTile;
  }

  /** Keyboard shortcuts while in a call. Returns true when the key was used. */
  function key(e, down = true) {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.code === 'Space') {
      // Push to talk while muted.
      if (!H.isMuted() && !pttDown) return true;
      if (down && !pttDown && H.isMuted()) { pttDown = true; H.setMuted(false, true); }
      if (!down && pttDown) { pttDown = false; H.setMuted(true, true); }
      e.preventDefault();
      return true;
    }
    if (!down) return false;
    const k = e.key.toLowerCase();
    const map = { m: () => H.toggleMic(), v: toggleCam, d: () => $('btnShare').hidden || toggleShare(), c: () => toggleChat(), r: toggleHand, t: toggleTile, f: full, s: () => { showStats = !showStats; $('meetStats').hidden = !showStats; } };
    if (map[k]) { e.preventDefault(); map[k](); return true; }
    return false;
  }

  function reset() {
    clearInterval(statsTimer);
    if (rec) stopRecord();
    if (screenTrack) { screenTrack.onended = null; screenTrack.stop(); }
    screenTrack = null;
    camTrack = null;
    try { dc?.close(); } catch (_) {}
    dc = null; remote = null; remoteStream = null; remoteVideoTrack = null;
    Object.assign(me, { mic: true, cam: false, screen: false, hand: false, rec: false });
    chat = []; unread = 0;
    for (const id of ['btnShare', 'btnHand', 'btnChat', 'btnRecord', 'btnTile']) $(id).classList.remove('on');
    $('callStage').classList.remove('tile'); tile = false;
    $('meetChat').hidden = true; $('reactBar').hidden = true; $('meetMenu').hidden = true; $('meetStats').hidden = true; $('meetDlg').hidden = true;
    $('peerBadges').innerHTML = '';
    $('quality').innerHTML = '';
    $('chatBadge').hidden = true;
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  }

  return { init, constraints, attach, prepareAnswer, toggleCam, onMicChanged, key, reset, showLocal, state: () => ({ me, remote, chat, dc: dc && dc.readyState }) };
})();
