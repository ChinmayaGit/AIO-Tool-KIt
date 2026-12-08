/* Music server clients: OpenSubsonic/Subsonic (Navidrome, Gonic, Airsonic, Ampache…) and Jellyfin.
 * Both are normalised to the same shapes:
 *   Album  {id, name, artist, artistId, year, cover, songCount, duration, starred, genre}
 *   Artist {id, name, cover, albumCount, starred}
 *   Song   {id, title, artist, artistId, album, albumId, duration, track, disc, year, genre, cover, starred, rating, url, serverId}
 *   Playlist {id, name, songCount, duration, cover, owner, smart, comment}
 */
window.MusicServers = (() => {
  const wd = window.webdeck;

  // ---------------------------------------------------------------- md5 (Subsonic token auth)
  function md5(str) {
    const bytes = new TextEncoder().encode(str);
    const n = ((bytes.length + 8) >> 6) + 1;
    const words = new Uint32Array(n * 16);
    for (let i = 0; i < bytes.length; i++) words[i >> 2] |= bytes[i] << ((i % 4) * 8);
    words[bytes.length >> 2] |= 0x80 << ((bytes.length % 4) * 8);
    words[n * 16 - 2] = bytes.length * 8;
    const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let blk = 0; blk < n; blk++) {
      let a = a0, b = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i++) {
        let f, g;
        if (i < 16) { f = (b & c) | (~b & d); g = i; }
        else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
        else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
        else { f = c ^ (b | ~d); g = (7 * i) % 16; }
        const tmp = d;
        d = c;
        c = b;
        const x = (a + f + K[i] + words[blk * 16 + g]) >>> 0;
        const s = S[(i >> 4) * 4 + (i % 4)];
        b = (b + ((x << s) | (x >>> (32 - s)))) >>> 0;
        a = tmp;
      }
      a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
    }
    return [a0, b0, c0, d0].map((v) => [0, 8, 16, 24].map((s) => ((v >>> s) & 255).toString(16).padStart(2, '0')).join('')).join('');
  }

  const randomHex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
  const trimUrl = (u) => u.trim().replace(/\/+$/, '').replace(/^(?!https?:\/\/)/i, 'http://');
  const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);

  class HttpError extends Error {
    constructor(msg, status) { super(msg); this.status = status; }
  }

  async function req(url, opts = {}) {
    let r;
    try {
      r = await wd.net.fetch(url, Object.assign({ timeout: 25 }, opts));
    } catch (e) {
      throw new Error(/local addresses/i.test(e.message) ? 'This server is on your local network: allow local network access for Music.' : e.message);
    }
    if (r.status === 401 || r.status === 403) throw new HttpError('The server refused the login. Check the user name and password.', r.status);
    if (r.status >= 400) throw new HttpError(`The server answered ${r.status}`, r.status);
    return r;
  }

  // ================================================================ Subsonic
  class Subsonic {
    constructor(cfg) {
      this.cfg = cfg; // {id, type:'subsonic', name, url, user, salt, token, apiKey?, navidrome?, ndToken?}
      this.kind = 'subsonic';
    }

    static async login({ url, user, password, name }) {
      const base = trimUrl(url);
      const salt = randomHex(8);
      const cfg = { id: 'srv' + randomHex(4), type: 'subsonic', name: name || '', url: base, user, salt, token: md5(password + salt) };
      const s = new Subsonic(cfg);
      const ping = await s.call('ping');
      cfg.serverType = ping.type || 'Subsonic';
      cfg.serverVersion = ping.serverVersion || ping.version || '';
      cfg.openSubsonic = !!ping.openSubsonic;
      cfg.navidrome = /navidrome/i.test(ping.type || '');
      if (!cfg.name) cfg.name = `${cfg.serverType} · ${new URL(base).hostname}`;
      if (cfg.navidrome) {
        // Navidrome's own API (smart playlists) uses a separate session token.
        try { await s.navidromeLogin(password); } catch {}
      }
      if (cfg.openSubsonic) {
        try { cfg.extensions = (await s.call('getOpenSubsonicExtensions')).openSubsonicExtensions.map((e) => e.name); } catch { cfg.extensions = []; }
      }
      return s;
    }

    params(extra) {
      const p = new URLSearchParams({ u: this.cfg.user, t: this.cfg.token, s: this.cfg.salt, v: '1.16.1', c: 'AIOToolKit', f: 'json' });
      for (const [k, v] of Object.entries(extra || {})) {
        for (const x of arr(v)) if (x !== undefined && x !== null && x !== '') p.append(k, x);
      }
      return p;
    }
    rawUrl(method, extra) { return `${this.cfg.url}/rest/${method}?${this.params(extra)}`; }

    async call(method, extra) {
      const r = await req(this.rawUrl(method, extra));
      let j;
      try { j = JSON.parse(r.text)['subsonic-response']; } catch { throw new Error('That address did not answer like a Subsonic or Navidrome server.'); }
      if (!j) throw new Error('That address did not answer like a Subsonic or Navidrome server.');
      if (j.status !== 'ok') {
        const e = j.error || {};
        throw new HttpError(e.code === 40 || e.code === 41 ? 'Wrong user name or password.' : e.message || 'The server reported an error', e.code === 40 ? 401 : 400);
      }
      return j;
    }

    cover(id, size = 300) { return id ? this.rawUrl('getCoverArt', { id, size }) : ''; }
    streamUrl(song, opts = {}) {
      return this.rawUrl('stream', { id: song.id, maxBitRate: opts.maxBitRate || undefined, format: opts.format && opts.format !== 'raw' ? opts.format : undefined, estimateContentLength: 'true' });
    }
    downloadUrl(song) { return this.rawUrl('download', { id: song.id }); }

    song(s) {
      return {
        id: s.id, title: s.title || '', artist: s.artist || s.displayArtist || '', artistId: s.artistId || '', album: s.album || '', albumId: s.albumId || '',
        duration: s.duration || 0, track: s.track || 0, disc: s.discNumber || 1, year: s.year || 0, genre: s.genre || '', cover: this.cover(s.coverArt),
        starred: !!s.starred, rating: s.userRating || 0, playCount: s.playCount || 0, suffix: s.suffix || '', bitRate: s.bitRate || 0, serverId: this.cfg.id,
        replayGain: s.replayGain || null,
      };
    }
    album(a) {
      return { id: a.id, name: a.name || a.title || a.album || '', artist: a.artist || a.displayArtist || '', artistId: a.artistId || '', year: a.year || 0, cover: this.cover(a.coverArt), songCount: a.songCount || 0, duration: a.duration || 0, starred: !!a.starred, genre: a.genre || '', playCount: a.playCount || 0 };
    }
    artist(a) { return { id: a.id, name: a.name, cover: this.cover(a.coverArt || a.id), albumCount: a.albumCount || 0, starred: !!a.starred }; }
    playlist(p) { return { id: p.id, name: p.name, songCount: p.songCount || 0, duration: p.duration || 0, cover: this.cover(p.coverArt), owner: p.owner || '', comment: p.comment || '', smart: false, public: !!p.public }; }

    async albums({ sort = 'newest', offset = 0, size = 60, genre } = {}) {
      const type = { newest: 'newest', name: 'alphabeticalByName', artist: 'alphabeticalByArtist', frequent: 'frequent', recent: 'recent', random: 'random', starred: 'starred', year: 'byYear', genre: 'byGenre' }[genre ? 'genre' : sort] || 'newest';
      const j = await this.call('getAlbumList2', { type, size, offset, genre, fromYear: type === 'byYear' ? 3000 : undefined, toYear: type === 'byYear' ? 0 : undefined });
      return arr(j.albumList2 && j.albumList2.album).map((a) => this.album(a));
    }
    async album_(id) {
      const j = await this.call('getAlbum', { id });
      const a = j.album;
      return { ...this.album(a), songs: arr(a.song).map((s) => this.song(s)) };
    }
    async artists() {
      const j = await this.call('getArtists');
      return arr(j.artists && j.artists.index).flatMap((i) => arr(i.artist)).map((a) => this.artist(a));
    }
    async artist_(id) {
      const j = await this.call('getArtist', { id });
      const a = j.artist;
      let info = {};
      try { info = (await this.call('getArtistInfo2', { id, count: 12 })).artistInfo2 || {}; } catch {}
      let top = [];
      try { top = arr((await this.call('getTopSongs', { artist: a.name, count: 10 })).topSongs.song).map((s) => this.song(s)); } catch {}
      return { ...this.artist(a), albums: arr(a.album).map((x) => this.album(x)), bio: (info.biography || '').replace(/<a[^>]*>.*?<\/a>/g, '').trim(), image: info.largeImageUrl || '', similar: arr(info.similarArtist).map((x) => this.artist(x)), top };
    }
    async genres() {
      const j = await this.call('getGenres');
      return arr(j.genres && j.genres.genre).map((g) => ({ name: g.value, songCount: g.songCount || 0, albumCount: g.albumCount || 0 })).sort((a, b) => b.albumCount - a.albumCount);
    }
    async search(q) {
      const j = await this.call('search3', { query: q, artistCount: 12, albumCount: 24, songCount: 60 });
      const r = j.searchResult3 || {};
      return { artists: arr(r.artist).map((a) => this.artist(a)), albums: arr(r.album).map((a) => this.album(a)), songs: arr(r.song).map((s) => this.song(s)) };
    }
    async starred() {
      const r = (await this.call('getStarred2')).starred2 || {};
      return { artists: arr(r.artist).map((a) => this.artist(a)), albums: arr(r.album).map((a) => this.album(a)), songs: arr(r.song).map((s) => this.song(s)) };
    }
    async randomSongs(size = 50, genre) { return arr((await this.call('getRandomSongs', { size, genre })).randomSongs.song).map((s) => this.song(s)); }
    async star(kind, id, on) {
      const key = kind === 'album' ? 'albumId' : kind === 'artist' ? 'artistId' : 'id';
      await this.call(on ? 'star' : 'unstar', { [key]: id });
    }
    async rate(id, rating) { await this.call('setRating', { id, rating }); }

    // ---- playlists
    async playlists() {
      const list = arr((await this.call('getPlaylists')).playlists.playlist).map((p) => this.playlist(p));
      if (this.cfg.navidrome) {
        try {
          const nd = await this.nd('GET', '/api/playlist?_start=0&_end=500');
          const smart = new Set(nd.filter((p) => p.rules).map((p) => p.id));
          for (const p of list) p.smart = smart.has(p.id);
        } catch {}
      }
      return list;
    }
    async playlist_(id) {
      const p = (await this.call('getPlaylist', { id })).playlist;
      return { ...this.playlist(p), songs: arr(p.entry).map((s) => this.song(s)) };
    }
    async createPlaylist(name, songIds = []) { const j = await this.call('createPlaylist', { name, songId: songIds }); return j.playlist ? this.playlist(j.playlist) : null; }
    async addToPlaylist(id, songIds) { await this.call('updatePlaylist', { playlistId: id, songIdToAdd: songIds }); }
    async removeFromPlaylist(id, indexes) { await this.call('updatePlaylist', { playlistId: id, songIndexToRemove: indexes }); }
    async renamePlaylist(id, name, comment) { await this.call('updatePlaylist', { playlistId: id, name, comment }); }
    async deletePlaylist(id) { await this.call('deletePlaylist', { id }); }

    // ---- playback reporting
    async nowPlaying(song) { await this.call('scrobble', { id: song.id, submission: 'false' }).catch(() => {}); }
    async scrobble(song, at) { await this.call('scrobble', { id: song.id, submission: 'true', time: at || Date.now() }).catch(() => {}); }
    async progress() {}
    async stopped() {}

    // ---- lyrics: OpenSubsonic structured lyrics (synced), then classic getLyrics
    async lyrics(song) {
      if (this.cfg.openSubsonic) {
        try {
          const j = await this.call('getLyricsBySongId', { id: song.id });
          const list = arr(j.lyricsList && j.lyricsList.structuredLyrics);
          const synced = list.find((l) => l.synced) || list[0];
          if (synced && arr(synced.line).length) {
            return { synced: !!synced.synced, lines: arr(synced.line).map((l) => ({ t: synced.synced ? (l.start || 0) / 1000 + (synced.offset || 0) / 1000 : null, text: l.value || '' })), source: 'server' };
          }
        } catch {}
      }
      try {
        const j = await this.call('getLyrics', { artist: song.artist, title: song.title });
        const v = j.lyrics && j.lyrics.value;
        if (v && v.trim()) return { synced: false, lines: v.split(/\r?\n/).map((text) => ({ t: null, text })), source: 'server' };
      } catch {}
      return null;
    }

    // ---- Navidrome native API (smart playlists)
    async navidromeLogin(password) {
      const r = await req(`${this.cfg.url}/auth/login`, { method: 'POST', body: { username: this.cfg.user, password } });
      const j = JSON.parse(r.text);
      if (!j.token) throw new Error('Navidrome login failed');
      this.cfg.ndToken = j.token;
      return j.token;
    }
    async nd(method, path, body) {
      if (!this.cfg.ndToken) throw new Error('Sign in again to edit smart playlists.');
      const r = await req(`${this.cfg.url}${path}`, { method, body, headers: { 'X-ND-Authorization': `Bearer ${this.cfg.ndToken}` } });
      const refreshed = r.headers && (r.headers['x-nd-authorization'] || '').replace(/^Bearer\s+/i, '');
      if (refreshed) this.cfg.ndToken = refreshed;
      return r.text ? JSON.parse(r.text) : null;
    }
    async smartPlaylist(id) { return this.nd('GET', `/api/playlist/${encodeURIComponent(id)}`); }
    async saveSmartPlaylist({ id, name, comment, rules, isPublic }) {
      const body = { name, comment: comment || '', public: !!isPublic, rules };
      return id ? this.nd('PUT', `/api/playlist/${encodeURIComponent(id)}`, { id, ...body }) : this.nd('POST', '/api/playlist', body);
    }
  }

  // ================================================================ Jellyfin
  class Jellyfin {
    constructor(cfg) {
      this.cfg = cfg; // {id, type:'jellyfin', name, url, user, userId, token, deviceId}
      this.kind = 'jellyfin';
    }
    static authHeader(cfg, token) {
      return `MediaBrowser Client="AIO Tool Kit", Device="AIO Tool Kit", DeviceId="${cfg.deviceId}", Version="3.0.0"${token ? `, Token="${token}"` : ''}`;
    }
    static async login({ url, user, password, name }) {
      const base = trimUrl(url);
      const cfg = { id: 'srv' + randomHex(4), type: 'jellyfin', name: name || '', url: base, user, deviceId: 'aio-' + randomHex(8) };
      const r = await req(`${base}/Users/AuthenticateByName`, { method: 'POST', body: { Username: user, Pw: password }, headers: { Authorization: Jellyfin.authHeader(cfg), 'X-Emby-Authorization': Jellyfin.authHeader(cfg) } });
      let j;
      try { j = JSON.parse(r.text); } catch { throw new Error('That address did not answer like a Jellyfin server.'); }
      cfg.token = j.AccessToken;
      cfg.userId = j.User && j.User.Id;
      if (!cfg.token || !cfg.userId) throw new Error('Jellyfin did not return a session.');
      try { const info = JSON.parse((await req(`${base}/System/Info/Public`)).text); cfg.serverVersion = info.Version; if (!cfg.name) cfg.name = `${info.ServerName || 'Jellyfin'} · Jellyfin`; } catch {}
      cfg.serverType = 'Jellyfin';
      if (!cfg.name) cfg.name = `Jellyfin · ${new URL(base).hostname}`;
      return new Jellyfin(cfg);
    }
    headers() { return { Authorization: Jellyfin.authHeader(this.cfg, this.cfg.token), 'X-Emby-Authorization': Jellyfin.authHeader(this.cfg, this.cfg.token), 'X-Emby-Token': this.cfg.token }; }
    async get(path, q) {
      const qs = new URLSearchParams(Object.entries(q || {}).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
      const r = await req(`${this.cfg.url}${path}${qs ? '?' + qs : ''}`, { headers: this.headers() });
      return r.text ? JSON.parse(r.text) : null;
    }
    async send(method, path, q, body) {
      const qs = new URLSearchParams(Object.entries(q || {}).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
      const r = await req(`${this.cfg.url}${path}${qs ? '?' + qs : ''}`, { method, body: body || undefined, headers: this.headers() });
      try { return r.text ? JSON.parse(r.text) : null; } catch { return null; }
    }
    img(id, tag, size = 300) { return id ? `${this.cfg.url}/Items/${id}/Images/Primary?maxHeight=${size}&quality=90${tag ? `&tag=${tag}` : ''}&api_key=${this.cfg.token}` : ''; }
    streamUrl(song, opts = {}) {
      const fmt = opts.format && opts.format !== 'raw' ? opts.format : 'mp3';
      const p = new URLSearchParams({
        UserId: this.cfg.userId, DeviceId: this.cfg.deviceId, api_key: this.cfg.token,
        // Formats the web player plays as-is; anything else is transcoded.
        Container: opts.format && opts.format !== 'raw' ? fmt : 'opus,webm|opus,mp3,aac,m4a|aac,m4b|aac,flac,webma,webm|webma,wav,ogg',
        TranscodingContainer: fmt, TranscodingProtocol: 'http', AudioCodec: fmt,
        MaxStreamingBitrate: String(opts.maxBitRate ? opts.maxBitRate * 1000 : 999999999),
        PlaySessionId: this.session || (this.session = randomHex(8)),
      });
      return `${this.cfg.url}/Audio/${song.id}/universal?${p}`;
    }
    downloadUrl(song) { return `${this.cfg.url}/Items/${song.id}/Download?api_key=${this.cfg.token}`; }
    song(s) {
      const ud = s.UserData || {};
      return {
        id: s.Id, title: s.Name || '', artist: arr(s.Artists).join(', ') || s.AlbumArtist || '', artistId: (arr(s.ArtistItems)[0] || {}).Id || '', album: s.Album || '', albumId: s.AlbumId || '',
        duration: Math.round((s.RunTimeTicks || 0) / 1e7), track: s.IndexNumber || 0, disc: s.ParentIndexNumber || 1, year: s.ProductionYear || 0, genre: arr(s.Genres)[0] || '',
        cover: s.ImageTags && s.ImageTags.Primary ? this.img(s.Id, s.ImageTags.Primary) : this.img(s.AlbumId, s.AlbumPrimaryImageTag), starred: !!ud.IsFavorite, rating: 0, playCount: ud.PlayCount || 0,
        serverId: this.cfg.id, playlistItemId: s.PlaylistItemId || null,
      };
    }
    album(a) {
      const ud = a.UserData || {};
      return { id: a.Id, name: a.Name || '', artist: a.AlbumArtist || arr(a.Artists).join(', '), artistId: (arr(a.AlbumArtists)[0] || {}).Id || '', year: a.ProductionYear || 0, cover: this.img(a.Id, a.ImageTags && a.ImageTags.Primary), songCount: a.ChildCount || a.SongCount || 0, duration: Math.round((a.RunTimeTicks || 0) / 1e7), starred: !!ud.IsFavorite, genre: arr(a.Genres)[0] || '', playCount: ud.PlayCount || 0 };
    }
    artist(a) { return { id: a.Id, name: a.Name, cover: this.img(a.Id, a.ImageTags && a.ImageTags.Primary), albumCount: a.AlbumCount || 0, starred: !!(a.UserData && a.UserData.IsFavorite) }; }
    playlist(p) { return { id: p.Id, name: p.Name, songCount: p.ChildCount || 0, duration: Math.round((p.RunTimeTicks || 0) / 1e7), cover: this.img(p.Id, p.ImageTags && p.ImageTags.Primary), owner: '', comment: p.Overview || '', smart: false }; }
    items(q) { return this.get(`/Users/${this.cfg.userId}/Items`, { Recursive: 'true', Fields: 'Genres,ChildCount,ProductionYear,AlbumArtists,DateCreated,PrimaryImageAspectRatio', EnableImageTypes: 'Primary', ...q }); }

    async albums({ sort = 'newest', offset = 0, size = 60, genre } = {}) {
      const s = { newest: ['DateCreated', 'Descending'], name: ['SortName', 'Ascending'], artist: ['AlbumArtist,SortName', 'Ascending'], frequent: ['PlayCount', 'Descending'], recent: ['DatePlayed', 'Descending'], random: ['Random', 'Ascending'], starred: ['SortName', 'Ascending'], year: ['ProductionYear,SortName', 'Descending'] }[sort] || ['DateCreated', 'Descending'];
      const j = await this.items({ IncludeItemTypes: 'MusicAlbum', SortBy: s[0], SortOrder: s[1], StartIndex: offset, Limit: size, Filters: sort === 'starred' ? 'IsFavorite' : sort === 'recent' ? 'IsPlayed' : undefined, Genres: genre });
      return arr(j.Items).map((a) => this.album(a));
    }
    async album_(id) {
      const a = await this.get(`/Users/${this.cfg.userId}/Items/${id}`);
      const j = await this.items({ ParentId: id, IncludeItemTypes: 'Audio', SortBy: 'ParentIndexNumber,IndexNumber,SortName' });
      return { ...this.album(a), songs: arr(j.Items).map((s) => this.song(s)) };
    }
    async artists() {
      const j = await this.get('/Artists/AlbumArtists', { userId: this.cfg.userId, SortBy: 'SortName', Fields: 'PrimaryImageAspectRatio', EnableImageTypes: 'Primary' });
      return arr(j.Items).map((a) => this.artist(a));
    }
    async artist_(id) {
      const a = await this.get(`/Users/${this.cfg.userId}/Items/${id}`);
      const albums = await this.items({ IncludeItemTypes: 'MusicAlbum', AlbumArtistIds: id, SortBy: 'ProductionYear,SortName', SortOrder: 'Descending' });
      const top = await this.items({ IncludeItemTypes: 'Audio', ArtistIds: id, SortBy: 'PlayCount', SortOrder: 'Descending', Limit: 10 });
      let similar = [];
      try { similar = arr((await this.get(`/Artists/${id}/Similar`, { userId: this.cfg.userId, limit: 12 })).Items).map((x) => this.artist(x)); } catch {}
      return { ...this.artist(a), albums: arr(albums.Items).map((x) => this.album(x)), bio: (a.Overview || '').trim(), image: '', similar, top: arr(top.Items).map((s) => this.song(s)) };
    }
    async genres() {
      const j = await this.get('/MusicGenres', { userId: this.cfg.userId, SortBy: 'SortName', Fields: 'ItemCounts' });
      return arr(j.Items).map((g) => ({ name: g.Name, songCount: g.SongCount || 0, albumCount: g.AlbumCount || 0 }));
    }
    async search(q) {
      const [ar, al, so] = await Promise.all([
        this.get('/Artists', { userId: this.cfg.userId, searchTerm: q, Limit: 12 }),
        this.items({ searchTerm: q, IncludeItemTypes: 'MusicAlbum', Limit: 24 }),
        this.items({ searchTerm: q, IncludeItemTypes: 'Audio', Limit: 60 }),
      ]);
      return { artists: arr(ar.Items).map((a) => this.artist(a)), albums: arr(al.Items).map((a) => this.album(a)), songs: arr(so.Items).map((s) => this.song(s)) };
    }
    async starred() {
      const [ar, al, so] = await Promise.all([
        this.items({ IncludeItemTypes: 'MusicArtist', Filters: 'IsFavorite' }),
        this.items({ IncludeItemTypes: 'MusicAlbum', Filters: 'IsFavorite' }),
        this.items({ IncludeItemTypes: 'Audio', Filters: 'IsFavorite' }),
      ]);
      return { artists: arr(ar.Items).map((a) => this.artist(a)), albums: arr(al.Items).map((a) => this.album(a)), songs: arr(so.Items).map((s) => this.song(s)) };
    }
    async randomSongs(size = 50, genre) { return arr((await this.items({ IncludeItemTypes: 'Audio', SortBy: 'Random', Limit: size, Genres: genre })).Items).map((s) => this.song(s)); }
    async star(kind, id, on) { await this.send(on ? 'POST' : 'DELETE', `/Users/${this.cfg.userId}/FavoriteItems/${id}`); }
    async rate() { throw new Error('Jellyfin does not support star ratings.'); }

    async playlists() { return arr((await this.items({ IncludeItemTypes: 'Playlist', SortBy: 'SortName' })).Items).map((p) => this.playlist(p)); }
    async playlist_(id) {
      const p = await this.get(`/Users/${this.cfg.userId}/Items/${id}`);
      const j = await this.get(`/Playlists/${id}/Items`, { userId: this.cfg.userId, Fields: 'Genres,ProductionYear' });
      return { ...this.playlist(p), songs: arr(j.Items).map((s) => this.song(s)) };
    }
    async createPlaylist(name, songIds = []) { const j = await this.send('POST', '/Playlists', null, { Name: name, Ids: songIds, UserId: this.cfg.userId, MediaType: 'Audio' }); return j && j.Id ? { id: j.Id, name } : null; }
    async addToPlaylist(id, songIds) { await this.send('POST', `/Playlists/${id}/Items`, { ids: songIds.join(','), userId: this.cfg.userId }); }
    async removeFromPlaylist(id, indexes, songs) { await this.send('DELETE', `/Playlists/${id}/Items`, { entryIds: indexes.map((i) => songs[i] && songs[i].playlistItemId).filter(Boolean).join(',') }); }
    async renamePlaylist(id, name) { await this.send('POST', `/Items/${id}`, null, { Id: id, Name: name }); }
    async deletePlaylist(id) { await this.send('DELETE', `/Items/${id}`); }

    async nowPlaying(song) { await this.send('POST', '/Sessions/Playing', null, { ItemId: song.id, PlaySessionId: this.session, CanSeek: true, PositionTicks: 0 }).catch(() => {}); }
    async progress(song, pos, paused) { await this.send('POST', '/Sessions/Playing/Progress', null, { ItemId: song.id, PlaySessionId: this.session, PositionTicks: Math.round(pos * 1e7), IsPaused: !!paused }).catch(() => {}); }
    async stopped(song, pos) { await this.send('POST', '/Sessions/Playing/Stopped', null, { ItemId: song.id, PlaySessionId: this.session, PositionTicks: Math.round(pos * 1e7) }).catch(() => {}); }
    async scrobble(song) { await this.send('POST', `/Users/${this.cfg.userId}/PlayedItems/${song.id}`).catch(() => {}); }

    async lyrics(song) {
      try {
        const j = await this.get(`/Audio/${song.id}/Lyrics`);
        const list = arr(j && j.Lyrics);
        if (list.length) {
          const synced = list.some((l) => l.Start != null);
          return { synced, lines: list.map((l) => ({ t: l.Start != null ? l.Start / 1e7 : null, text: l.Text || '' })), source: 'server' };
        }
      } catch {}
      return null;
    }
  }

  function make(cfg) { return cfg.type === 'jellyfin' ? new Jellyfin(cfg) : new Subsonic(cfg); }
  async function login(type, opts) { return type === 'jellyfin' ? Jellyfin.login(opts) : Subsonic.login(opts); }

  // ---------------------------------------------------------------- LRCLIB fallback
  function parseLrc(text) {
    const lines = [];
    for (const raw of String(text || '').split(/\r?\n/)) {
      const tags = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      const body = raw.replace(/\[[^\]]*\]/g, '').trim();
      for (const t of tags) lines.push({ t: +t[1] * 60 + +t[2], text: body });
    }
    return lines.sort((a, b) => a.t - b.t);
  }
  async function lrclib(song) {
    try {
      const q = new URLSearchParams({ track_name: song.title, artist_name: song.artist || '', album_name: song.album || '', duration: String(Math.round(song.duration || 0)) });
      let r = await wd.net.fetch(`https://lrclib.net/api/get?${q}`, { timeout: 12, headers: { 'User-Agent': 'AIO-Tool-Kit-Music/3.0' } });
      let j = r.ok ? JSON.parse(r.text) : null;
      if (!j || (!j.syncedLyrics && !j.plainLyrics)) {
        r = await wd.net.fetch(`https://lrclib.net/api/search?${new URLSearchParams({ track_name: song.title, artist_name: song.artist || '' })}`, { timeout: 12, headers: { 'User-Agent': 'AIO-Tool-Kit-Music/3.0' } });
        const list = r.ok ? JSON.parse(r.text) : [];
        j = list.find((x) => x.syncedLyrics) || list[0];
      }
      if (!j) return null;
      if (j.syncedLyrics) return { synced: true, lines: parseLrc(j.syncedLyrics), source: 'LRCLIB' };
      if (j.plainLyrics) return { synced: false, lines: j.plainLyrics.split(/\r?\n/).map((text) => ({ t: null, text })), source: 'LRCLIB' };
    } catch {}
    return null;
  }

  return { make, login, md5, lrclib, parseLrc, Subsonic, Jellyfin };
})();
