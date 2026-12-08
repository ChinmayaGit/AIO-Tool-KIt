// Password Vault helpers: generator, TOTP codes, card brands, breach check and
// Bitwarden-compatible import/export. The Bitwarden parts follow Bitwarden's published
// export formats (bitwarden.com/help/condition-bitwarden-import, /encrypted-export);
// no Bitwarden code is used.
(function () {
  'use strict';
  const te = new TextEncoder(), td = new TextDecoder();
  const b64 = (buf) => { const a = new Uint8Array(buf); let s = ''; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
  function randInt(n) {
    const lim = Math.floor(0x100000000 / n) * n, b = new Uint32Array(1);
    do crypto.getRandomValues(b); while (b[0] >= lim);
    return b[0] % n;
  }

  // ------------------------------------------------------------- generator
  const SETS = { upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', lower: 'abcdefghijklmnopqrstuvwxyz', number: '0123456789', special: '!@#$%^&*' };
  const AMBIG = /[IlO01]/g;
  /** Password like Bitwarden's generator: length, character sets, minimum numbers and specials, avoid ambiguous. */
  function password(o = {}) {
    const opt = { length: 20, upper: true, lower: true, number: true, special: true, minNumber: 1, minSpecial: 1, avoidAmbiguous: false, ...o };
    const set = (k) => (opt.avoidAmbiguous ? SETS[k].replace(AMBIG, '') : SETS[k]);
    const on = ['upper', 'lower', 'number', 'special'].filter((k) => opt[k]);
    if (!on.length) on.push('lower');
    const must = [];
    if (opt.upper) must.push(set('upper'));
    if (opt.lower) must.push(set('lower'));
    for (let i = opt.number ? Math.max(1, opt.minNumber) : 0; i > 0; i--) must.push(set('number'));
    for (let i = opt.special ? Math.max(1, opt.minSpecial) : 0; i > 0; i--) must.push(set('special'));
    const all = on.map(set).join('');
    const len = Math.max(opt.length, must.length, 4);
    const out = must.map((s) => s[randInt(s.length)]);
    while (out.length < len) out.push(all[randInt(all.length)]);
    for (let i = out.length - 1; i > 0; i--) { const j = randInt(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
    return { value: out.join(''), bits: Math.round(len * Math.log2(all.length)) };
  }
  /** Passphrase from the EFF large wordlist. */
  function passphrase(o = {}) {
    const opt = { words: 5, separator: '-', capitalize: true, number: true, ...o };
    const W = window.EFF_WORDS || [];
    const n = Math.max(3, Math.min(20, opt.words));
    const words = Array.from({ length: n }, () => W[randInt(W.length)]).map((w) => (opt.capitalize ? w[0].toUpperCase() + w.slice(1) : w));
    if (opt.number) { const i = randInt(n); words[i] += randInt(10); }
    return { value: words.join(opt.separator), bits: Math.round(n * Math.log2(W.length || 2) + (opt.number ? Math.log2(10 * n) : 0)) };
  }
  const COMMON = new Set('password 123456 12345678 123456789 1234567890 qwerty qwerty123 abc123 111111 000000 iloveyou admin welcome letmein monkey dragon sunshine princess football baseball password1 passw0rd 1q2w3e4r zaq12wsx'.split(' '));
  /** 0..1 estimate. Guessable patterns (common words, repeats, runs) count against it. */
  function strength(pw) {
    if (!pw) return 0;
    if (COMMON.has(pw.toLowerCase())) return 0.05;
    let pool = 0;
    if (/[a-z]/.test(pw)) pool += 26;
    if (/[A-Z]/.test(pw)) pool += 26;
    if (/\d/.test(pw)) pool += 10;
    if (/[^a-zA-Z0-9]/.test(pw)) pool += 32;
    let len = pw.length;
    len -= (pw.match(/(.)\1{2,}/g) || []).reduce((n, m) => n + m.length - 1, 0);
    len -= (pw.toLowerCase().match(/(?:abc|bcd|cde|def|123|234|345|456|567|678|789|qwe|wer|ert|asd|sdf|zxc)/g) || []).length;
    // A passphrase of real words is strong because of its length, even without symbols.
    return Math.max(0, Math.min(1, (Math.max(1, len) * Math.log2(pool || 1)) / 90));
  }
  const strengthLabel = (s) => (s < 0.35 ? ['Weak', 'var(--wd-red)'] : s < 0.6 ? ['Fair', 'var(--wd-amber)'] : s < 0.8 ? ['Good', 'var(--wd-green)'] : ['Strong', 'var(--wd-green)']);

  // ------------------------------------------------------------------ TOTP
  function base32(s) {
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const clean = s.toUpperCase().replace(/[\s=-]/g, '');
    let bits = 0, val = 0;
    const out = [];
    for (const c of clean) {
      const i = A.indexOf(c);
      if (i < 0) throw new Error('The key has characters an authenticator key cannot have.');
      val = (val << 5) | i; bits += 5;
      if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
    }
    return new Uint8Array(out);
  }
  /** Reads a raw base32 key or an otpauth:// link. */
  function parseTotp(text) {
    const t = String(text || '').trim();
    if (!t) return null;
    if (/^otpauth:\/\//i.test(t)) {
      const u = new URL(t);
      const p = u.searchParams;
      return { secret: p.get('secret') || '', digits: +p.get('digits') || 6, period: +p.get('period') || 30, algo: (p.get('algorithm') || 'SHA1').toUpperCase().replace(/^SHA(\d)/, 'SHA-$1'), issuer: p.get('issuer') || decodeURIComponent(u.pathname.replace(/^\/+(totp\/)?/, '')).split(':')[0] };
    }
    return { secret: t, digits: 6, period: 30, algo: 'SHA-1' };
  }
  /** Returns { code, left } for now. */
  async function totp(text, now = Date.now()) {
    const p = parseTotp(text);
    if (!p) return null;
    const key = await crypto.subtle.importKey('raw', base32(p.secret), { name: 'HMAC', hash: p.algo }, false, ['sign']);
    const step = Math.floor(now / 1000 / p.period);
    const msg = new DataView(new ArrayBuffer(8));
    msg.setUint32(0, Math.floor(step / 0x100000000)); msg.setUint32(4, step >>> 0);
    const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg.buffer));
    const o = h[h.length - 1] & 15;
    const bin = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
    const code = String(bin % 10 ** p.digits).padStart(p.digits, '0');
    return { code, left: p.period - (Math.floor(now / 1000) % p.period), period: p.period };
  }

  // ----------------------------------------------------------- card brands
  function cardBrand(num) {
    const n = String(num || '').replace(/\D/g, '');
    if (!n) return '';
    if (/^4/.test(n)) return 'Visa';
    if (/^3[47]/.test(n)) return 'Amex';
    if (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(n)) return 'Mastercard';
    if (/^(6011|64[4-9]|65)/.test(n) && !/^(6521|6522)/.test(n)) return 'Discover';
    if (/^(60|6521|6522|81|82|508|353|356)/.test(n)) return 'RuPay';
    if (/^35(2[89]|[3-8])/.test(n)) return 'JCB';
    if (/^3(0[0-5]|[689])/.test(n)) return 'Diners Club';
    if (/^62/.test(n)) return 'UnionPay';
    if (/^(5[06-9]|6)/.test(n)) return 'Maestro';
    return 'Other';
  }
  function luhn(num) {
    const d = String(num || '').replace(/\D/g, '');
    if (d.length < 12) return false;
    let s = 0;
    for (let i = 0; i < d.length; i++) { let x = +d[d.length - 1 - i]; if (i % 2) { x *= 2; if (x > 9) x -= 9; } s += x; }
    return s % 10 === 0;
  }
  /** "MM/YY" or "MM/YYYY" → { month, year } (year 4 digits). */
  function expiry(s) {
    const m = /^\s*(\d{1,2})\s*[/\-.]\s*(\d{2}|\d{4})\s*$/.exec(s || '');
    if (!m) return null;
    return { month: +m[1], year: m[2].length === 2 ? 2000 + +m[2] : +m[2] };
  }

  // ------------------------------------------------------------ breach check
  /** Have I Been Pwned "range" lookup: only the first 5 hex digits of the SHA-1 leave the device. */
  async function pwnedCount(pw, fetcher) {
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-1', te.encode(pw)))].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    const text = await fetcher(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
    const suffix = hash.slice(5);
    for (const line of text.split('\n')) {
      const [s, c] = line.trim().split(':');
      if (s === suffix) return +c || 0;
    }
    return 0;
  }

  // ------------------------------------------------------------------- CSV
  function parseCsv(text) {
    const rows = [];
    let row = [], f = '', q = false;
    const s = text.replace(/^﻿/, '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows.filter((r) => r.some((x) => x.trim()));
  }
  const csvCell = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const toCsv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';

  // -------------------------------------------------- our entries ⇄ Bitwarden
  // Labels used for bank and PIN entries when they travel as Bitwarden secure notes,
  // so they come back as the same kind of entry.
  const BANK_FIELDS = [['bank', 'Bank name'], ['holder', 'Account holder'], ['account', 'Account number'], ['ifsc', 'IFSC / routing / sort code'], ['swift', 'SWIFT / BIC'], ['branch', 'Branch']];
  const SECRET_KEYS = new Set(['account', 'pin', 'cvv', 'number', 'password', 'totp', 'ssn', 'passportNumber', 'licenseNumber']);
  const IDENTITY_KEYS = ['title', 'firstName', 'middleName', 'lastName', 'company', 'email', 'phone', 'address1', 'address2', 'address3', 'city', 'state', 'postalCode', 'country', 'username', 'ssn', 'passportNumber', 'licenseNumber'];

  function toBitwarden(entries) {
    const folders = [...new Set(entries.map((e) => e.folder).filter(Boolean))].map((name) => ({ id: crypto.randomUUID(), name }));
    const fid = Object.fromEntries(folders.map((f) => [f.name, f.id]));
    const items = entries.map((e) => {
      const f = e.fields || {};
      const fields = (e.custom || []).map((c) => ({ name: c.label, value: c.value, type: c.secret ? 1 : 0, linkedId: null }));
      const it = {
        id: crypto.randomUUID(), organizationId: null, folderId: fid[e.folder] || null, type: 2, reprompt: 0, name: e.title, notes: e.notes || null,
        favorite: !!e.fav, fields, collectionIds: null,
        creationDate: new Date(e.created || e.updated || Date.now()).toISOString(), revisionDate: new Date(e.updated || Date.now()).toISOString(), deletedDate: e.deleted ? new Date(e.deleted).toISOString() : null,
      };
      if (e.type === 'login') {
        it.type = 1;
        it.login = { uris: f.url ? [{ match: null, uri: f.url }] : [], username: f.username || null, password: f.password || null, totp: f.totp || null, fido2Credentials: [] };
        it.passwordHistory = (e.history || []).map((h) => ({ lastUsedDate: new Date(h.date).toISOString(), password: h.password }));
      } else if (e.type === 'card') {
        it.type = 3;
        const ex = expiry(f.expiry);
        it.card = { cardholderName: f.holder || null, brand: cardBrand(f.number) || null, number: f.number || null, expMonth: ex ? String(ex.month) : null, expYear: ex ? String(ex.year) : null, code: f.cvv || null };
        if (f.bank) fields.push({ name: 'Bank / issuer', value: f.bank, type: 0, linkedId: null });
        if (f.pin) fields.push({ name: 'Card PIN', value: f.pin, type: 1, linkedId: null });
      } else if (e.type === 'identity') {
        it.type = 4;
        it.identity = Object.fromEntries(IDENTITY_KEYS.map((k) => [k, f[k] || null]));
      } else {
        it.secureNote = { type: 0 };
        if (e.type === 'bank') for (const [k, label] of BANK_FIELDS) { if (f[k]) fields.push({ name: label, value: f[k], type: SECRET_KEYS.has(k) ? 1 : 0, linkedId: null }); }
        if (e.type === 'pin' && f.pin) fields.push({ name: 'PIN / passcode', value: f.pin, type: 1, linkedId: null });
      }
      return it;
    });
    return { encrypted: false, folders, items };
  }

  function fromBitwarden(json) {
    const folders = Object.fromEntries((json.folders || []).map((f) => [f.id, f.name]));
    const out = [];
    for (const it of json.items || []) {
      const custom = (it.fields || []).filter((x) => x.type !== 3).map((x) => ({ label: x.name || '', value: x.type === 2 ? String(x.value === 'true' || x.value === true) : x.value ?? '', secret: x.type === 1 }));
      const e = { type: 'note', title: it.name || 'Untitled', fields: {}, custom, notes: it.notes || '', links: [], fav: !!it.favorite, folder: folders[it.folderId] || '', created: Date.parse(it.creationDate) || Date.now() };
      const take = (label) => { const i = e.custom.findIndex((c) => c.label.toLowerCase() === label.toLowerCase()); return i < 0 ? '' : e.custom.splice(i, 1)[0].value; };
      if (it.type === 1 && it.login) {
        const l = it.login;
        e.type = 'login';
        e.fields = { url: (l.uris || [])[0]?.uri || '', username: l.username || '', password: l.password || '', totp: l.totp || '' };
        (l.uris || []).slice(1).forEach((u, i) => e.custom.push({ label: `Website ${i + 2}`, value: u.uri, secret: false }));
        e.history = (it.passwordHistory || []).map((h) => ({ password: h.password, date: Date.parse(h.lastUsedDate) || Date.now() }));
      } else if (it.type === 3 && it.card) {
        const c = it.card;
        e.type = 'card';
        e.fields = { holder: c.cardholderName || '', number: c.number || '', cvv: c.code || '', expiry: c.expMonth && c.expYear ? `${String(c.expMonth).padStart(2, '0')}/${String(c.expYear).slice(-2)}` : '', bank: take('Bank / issuer'), pin: take('Card PIN') };
      } else if (it.type === 4 && it.identity) {
        e.type = 'identity';
        e.fields = Object.fromEntries(IDENTITY_KEYS.map((k) => [k, it.identity[k] || '']));
      } else if (it.type === 5 && it.sshKey) {
        e.custom.push({ label: 'Public key', value: it.sshKey.publicKey || '', secret: false }, { label: 'Private key', value: it.sshKey.privateKey || '', secret: true }, { label: 'Fingerprint', value: it.sshKey.keyFingerprint || '', secret: false });
      } else if (e.custom.some((c) => c.label === 'Account number')) {
        e.type = 'bank';
        for (const [k, label] of BANK_FIELDS) e.fields[k] = take(label);
      } else if (e.custom.length === 1 && e.custom[0].label === 'PIN / passcode') {
        e.type = 'pin';
        e.fields.pin = take('PIN / passcode');
      }
      e.fields = Object.fromEntries(Object.entries(e.fields).filter(([, v]) => v));
      if (it.deletedDate) e.deleted = Date.parse(it.deletedDate);
      out.push(e);
    }
    return out;
  }

  /** CSV from Bitwarden, Chrome/Edge, Firefox, Safari, LastPass, 1Password, KeePass and similar. */
  function fromCsv(text) {
    const rows = parseCsv(text);
    if (rows.length < 2) return [];
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const col = (...names) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
    const ix = {
      type: col('type'), name: col('name', 'title', 'account', 'entry'), url: col('login_uri', 'url', 'website', 'web site', 'uri', 'login url'),
      user: col('login_username', 'username', 'user name', 'login name', 'login', 'email', 'user'), pass: col('login_password', 'password'),
      totp: col('login_totp', 'totp', 'otpauth', 'one-time password', 'otp'), notes: col('notes', 'note', 'extra', 'comments'),
      folder: col('folder', 'grouping', 'group', 'category'), fav: col('favorite', 'fav'), fields: col('fields'),
    };
    if (ix.pass < 0 && ix.notes < 0) throw new Error('This CSV has no password or notes column.');
    const get = (r, i) => (i >= 0 ? (r[i] || '').trim() : '');
    return rows.slice(1).map((r) => {
      const url = get(r, ix.url);
      let title = get(r, ix.name);
      if (!title && url) { try { title = new URL(/^\w+:/.test(url) ? url : 'https://' + url).hostname.replace(/^www\./, ''); } catch (_) { title = url; } }
      const isNote = /^(note|securenote)$/i.test(get(r, ix.type)) || (url === 'http://sn' /* LastPass notes */);
      const custom = get(r, ix.fields).split('\n').map((l) => /^([^:]+):\s?(.*)$/.exec(l)).filter(Boolean).map((m) => ({ label: m[1].trim(), value: m[2], secret: false }));
      const e = { type: isNote ? 'note' : 'login', title: title || 'Untitled', fields: {}, custom, notes: get(r, ix.notes), links: [], fav: /^(1|true|yes)$/i.test(get(r, ix.fav)), folder: get(r, ix.folder).replace(/^\(none\)$/i, '') };
      if (!isNote) e.fields = Object.fromEntries(Object.entries({ url: isNote ? '' : url, username: get(r, ix.user), password: get(r, ix.pass), totp: get(r, ix.totp) }).filter(([, v]) => v));
      return e;
    }).filter((e) => e.title !== 'Untitled' || Object.keys(e.fields).length || e.notes);
  }

  /** Bitwarden CSV only carries logins and notes, like Bitwarden's own CSV export. */
  function toCsvBitwarden(entries) {
    const rows = [['folder', 'favorite', 'type', 'name', 'notes', 'fields', 'reprompt', 'login_uri', 'login_username', 'login_password', 'login_totp']];
    for (const e of entries) {
      if (e.type !== 'login' && e.type !== 'note') continue;
      const f = e.fields || {};
      rows.push([e.folder || '', e.fav ? 1 : '', e.type === 'login' ? 'login' : 'note', e.title, e.notes || '', (e.custom || []).map((c) => `${c.label}: ${c.value}`).join('\n'), 0, f.url || '', f.username || '', f.password || '', f.totp || '']);
    }
    return toCsv(rows);
  }

  // ----------------------------------------- Bitwarden password-protected JSON
  // PBKDF2-SHA256(password, salt) → 32 bytes, stretched with HKDF-Expand into an AES-256-CBC key
  // and an HMAC-SHA256 key. Encrypted strings are "2.<iv>|<ciphertext>|<mac>" in base64.
  async function hkdfExpand(prk, info) {
    const k = await crypto.subtle.importKey('raw', prk, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const msg = new Uint8Array([...te.encode(info), 1]);
    return new Uint8Array(await crypto.subtle.sign('HMAC', k, msg));
  }
  async function bwKeys(password, salt, iterations) {
    const base = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveBits']);
    const master = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: te.encode(salt), iterations, hash: 'SHA-256' }, base, 256));
    const enc = await hkdfExpand(master, 'enc'), mac = await hkdfExpand(master, 'mac');
    return {
      enc: await crypto.subtle.importKey('raw', enc, 'AES-CBC', false, ['encrypt', 'decrypt']),
      mac: await crypto.subtle.importKey('raw', mac, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']),
    };
  }
  async function encString(keys, text) {
    const iv = rand(16);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, keys.enc, te.encode(text)));
    const mac = await crypto.subtle.sign('HMAC', keys.mac, new Uint8Array([...iv, ...ct]));
    return `2.${b64(iv)}|${b64(ct)}|${b64(mac)}`;
  }
  async function decString(keys, s) {
    const m = /^2\.([^|]+)\|([^|]+)\|([^|]+)$/.exec(s || '');
    if (!m) throw new Error('Unknown encryption type in this file.');
    const iv = unb64(m[1]), ct = unb64(m[2]), mac = unb64(m[3]);
    const ok = await crypto.subtle.verify('HMAC', keys.mac, mac, new Uint8Array([...iv, ...ct]));
    if (!ok) throw Object.assign(new Error('Wrong file password.'), { code: 'password' });
    return td.decode(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, keys.enc, ct));
  }
  async function encryptBitwarden(plainJson, password, iterations = 600000) {
    const salt = b64(rand(16));
    const keys = await bwKeys(password, salt, iterations);
    return {
      encrypted: true, passwordProtected: true, salt, kdfType: 0, kdfIterations: iterations,
      encKeyValidation_DO_NOT_EDIT: await encString(keys, crypto.randomUUID()),
      data: await encString(keys, JSON.stringify(plainJson)),
    };
  }
  async function decryptBitwarden(file, password) {
    if (!file.passwordProtected) throw new Error('This Bitwarden export is locked to a Bitwarden account. In Bitwarden, export again and choose “Password protected”, or export unencrypted JSON.');
    if (file.kdfType && file.kdfType !== 0) throw new Error('This file uses Argon2id. In Bitwarden, set the export to PBKDF2 or export unencrypted JSON.');
    const keys = await bwKeys(password, file.salt, file.kdfIterations || 600000);
    await decString(keys, file.encKeyValidation_DO_NOT_EDIT);
    return JSON.parse(await decString(keys, file.data));
  }

  window.VaultKit = {
    password, passphrase, strength, strengthLabel, parseTotp, totp, cardBrand, luhn, expiry, pwnedCount,
    parseCsv, toCsv, toBitwarden, fromBitwarden, fromCsv, toCsvBitwarden, encryptBitwarden, decryptBitwarden, IDENTITY_KEYS,
  };
})();
