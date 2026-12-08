/* Manga sources. Each source:
 *   browse({mode:'popular'|'latest'|'search', query, page, filters}) → {items:[{sid,title,cover,author,status}], hasMore}
 *   details(sid) → {title, cover, author, artist, description, status, tags[], url, rating, follows, related[]}
 *   chapters(sid) → [{sid, num, vol, title, group, date, pages, external}]
 *   pages(chapter) → [{url} | {fetch:()=>Promise<blobUrl>}]
 */
window.MangaSources = (() => {
  const wd = window.webdeck;
  const API = 'https://api.mangadex.org';
  const qs = (o) => Object.entries(o).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => `${encodeURIComponent(k)}=${encodeURIComponent(x)}`) : v == null || v === '' ? [] : [`${encodeURIComponent(k)}=${encodeURIComponent(v)}`])).join('&');
  async function getJson(url, opts = {}) {
    const r = await wd.net.fetch(url, { timeout: 30, ...opts });
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error('The server refused the sign-in.'), { code: 'auth' });
    if (r.status === 429) throw new Error('The source is rate-limiting requests. Wait a minute and try again.');
    if (!r.ok) throw new Error(`The source answered HTTP ${r.status}`);
    return JSON.parse(r.text);
  }
  const b64ToUrl = (b64, type) => URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: type || 'image/jpeg' }));

  // ======================================================================= MangaDex
  const mdTitle = (a) => a.title.en || (a.altTitles || []).map((t) => t.en).find(Boolean) || Object.values(a.title)[0] || 'Untitled';
  const mdCover = (m, size = 256) => { const c = (m.relationships || []).find((r) => r.type === 'cover_art'); return c && c.attributes ? `https://uploads.mangadex.org/covers/${m.id}/${c.attributes.fileName}.${size}.jpg` : null; };
  const mdPeople = (m, type) => [...new Set((m.relationships || []).filter((r) => r.type === type && r.attributes).map((r) => r.attributes.name))].join(', ');
  const mdItem = (m) => ({ sid: m.id, title: mdTitle(m.attributes), cover: mdCover(m), author: mdPeople(m, 'author'), status: m.attributes.status, year: m.attributes.year, rating: m.attributes.contentRating });
  let mdTags = null;
  const mangadex = {
    id: 'mangadex', name: 'MangaDex', lang: true, filters: true,
    async tags() {
      if (!mdTags) mdTags = (await getJson(`${API}/manga/tag`)).data.map((t) => ({ id: t.id, name: t.attributes.name.en, group: t.attributes.group })).sort((a, b) => a.name.localeCompare(b.name));
      return mdTags;
    },
    async browse({ mode, query, page = 0, filters = {}, settings }) {
      const order = mode === 'latest' ? { 'order[latestUploadedChapter]': 'desc' } : mode === 'search' && query ? { 'order[relevance]': 'desc' } : { 'order[followedCount]': 'desc' };
      const d = await getJson(`${API}/manga?${qs({
        limit: 24, offset: page * 24, title: mode === 'search' ? query : '', 'includes[]': ['cover_art', 'author'],
        'contentRating[]': settings.ratings, 'availableTranslatedLanguage[]': [settings.lang], hasAvailableChapters: 'true',
        'includedTags[]': filters.tags || [], 'excludedTags[]': filters.exclude || [], 'status[]': filters.status ? [filters.status] : [],
        'publicationDemographic[]': filters.demo ? [filters.demo] : [], ...order,
      })}`);
      return { items: d.data.map(mdItem), hasMore: d.offset + d.data.length < d.total };
    },
    async details(sid) {
      const [d, st] = await Promise.all([getJson(`${API}/manga/${sid}?${qs({ 'includes[]': ['cover_art', 'author', 'artist'] })}`), getJson(`${API}/statistics/manga/${sid}`).catch(() => null)]);
      const m = d.data, a = m.attributes;
      const s = st && st.statistics && st.statistics[sid];
      const rel = (m.relationships || []).filter((r) => r.type === 'manga');
      let related = [];
      if (rel.length) {
        try {
          const r = await getJson(`${API}/manga?${qs({ 'ids[]': rel.slice(0, 20).map((x) => x.id), limit: 20, 'includes[]': ['cover_art'], 'contentRating[]': ['safe', 'suggestive', 'erotica'] })}`);
          related = r.data.map((x) => ({ ...mdItem(x), relation: (rel.find((y) => y.id === x.id) || {}).related || '' }));
        } catch {}
      }
      return {
        title: mdTitle(a), cover: mdCover(m, 512), author: mdPeople(m, 'author'), artist: mdPeople(m, 'artist'),
        description: (a.description.en || Object.values(a.description)[0] || '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\r/g, ''),
        status: a.status, year: a.year, tags: a.tags.map((t) => t.attributes.name.en), demographic: a.publicationDemographic, contentRating: a.contentRating,
        url: `https://mangadex.org/title/${sid}`, rating: s && s.rating ? s.rating.bayesian : null, follows: s ? s.follows : null, related,
        altTitles: (a.altTitles || []).map((t) => Object.values(t)[0]).slice(0, 8),
      };
    },
    async chapters(sid, settings) {
      const out = [];
      for (let offset = 0; offset < 10000; offset += 500) {
        const d = await getJson(`${API}/manga/${sid}/feed?${qs({ limit: 500, offset, 'translatedLanguage[]': [settings.lang], 'order[volume]': 'asc', 'order[chapter]': 'asc', 'includes[]': ['scanlation_group'], 'contentRating[]': ['safe', 'suggestive', 'erotica', 'pornographic'] })}`);
        for (const c of d.data) {
          const a = c.attributes;
          out.push({ sid: c.id, num: a.chapter || '', vol: a.volume || '', title: a.title || '', group: (c.relationships || []).filter((r) => r.type === 'scanlation_group' && r.attributes).map((r) => r.attributes.name).join(', '), date: a.publishAt || a.readableAt, pages: a.pages, external: a.externalUrl || null });
        }
        if (offset + d.data.length >= d.total) break;
      }
      return out;
    },
    async pages(ch, settings) {
      if (ch.external) throw Object.assign(new Error('This chapter is only on the publisher’s site.'), { external: ch.external });
      const d = await getJson(`${API}/at-home/server/${ch.sid}`);
      const saver = settings.dataSaver;
      return (saver ? d.chapter.dataSaver : d.chapter.data).map((f) => ({ url: `${d.baseUrl}/${saver ? 'data-saver' : 'data'}/${d.chapter.hash}/${f}` }));
    },
  };

  // ======================================================================= Komga (self-hosted)
  function komga(server) {
    const auth = { Authorization: 'Basic ' + btoa(unescape(encodeURIComponent(`${server.user}:${server.pass || ''}`))) };
    const base = server.url.replace(/\/+$/, '');
    const J = (p) => getJson(`${base}${p}`, { headers: auth });
    const img = async (p) => { const r = await wd.net.fetch(`${base}${p}`, { headers: auth, as: 'base64', timeout: 60 }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return b64ToUrl(r.base64, (r.headers || {})['content-type']); };
    const item = (s) => ({ sid: s.id, title: s.metadata.title || s.name, cover: { komga: `/api/v1/series/${s.id}/thumbnail` }, author: ((s.booksMetadata || {}).authors || []).filter((a) => a.role === 'writer').map((a) => a.name).join(', '), status: (s.metadata.status || '').toLowerCase(), count: s.booksCount });
    return {
      id: `komga:${server._id}`, name: server.name, auth: true,
      img,
      async browse({ mode, query, page = 0 }) {
        const d = mode === 'latest' ? await J(`/api/v1/series/latest?page=${page}&size=24`) : await J(`/api/v1/series?${qs({ search: mode === 'search' ? query : '', page, size: 24, sort: mode === 'popular' ? 'metadata.titleSort,asc' : '' })}`);
        return { items: d.content.map(item), hasMore: !d.last };
      },
      async details(sid) {
        const s = await J(`/api/v1/series/${sid}`);
        return { title: s.metadata.title || s.name, cover: { komga: `/api/v1/series/${sid}/thumbnail` }, author: ((s.booksMetadata || {}).authors || []).map((a) => a.name).join(', '), description: s.metadata.summary || (s.booksMetadata || {}).summary || '', status: (s.metadata.status || '').toLowerCase(), tags: [...(s.metadata.genres || []), ...(s.metadata.tags || [])], url: `${base}/series/${sid}`, related: [] };
      },
      async chapters(sid) {
        const d = await J(`/api/v1/series/${sid}/books?size=2000&sort=metadata.numberSort,asc`);
        return d.content.map((b) => ({ sid: b.id, num: String(b.metadata.number || b.number || ''), vol: '', title: b.metadata.title || b.name, group: '', date: b.created || b.fileLastModified, pages: b.media.pagesCount, remoteRead: b.readProgress ? { page: b.readProgress.page, completed: b.readProgress.completed } : null }));
      },
      async pages(ch) {
        const n = ch.pages || (await J(`/api/v1/books/${ch.sid}/pages`)).length;
        return Array.from({ length: n }, (_, i) => ({ fetch: () => img(`/api/v1/books/${ch.sid}/pages/${i + 1}`) }));
      },
      async progress(ch, page, completed) {
        await wd.net.fetch(`${base}/api/v1/books/${ch.sid}/read-progress`, { method: 'PATCH', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ page, completed }), timeout: 20 }).catch(() => {});
      },
      async test() { await J('/api/v1/series?size=1'); },
    };
  }

  // ======================================================================= local files (CBZ/ZIP, folders of images)
  const IMG = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
  const zipCache = new Map();
  async function zipPages(path) {
    if (!zipCache.has(path)) {
      const url = (await wd.files.url(path)).url;
      const zip = await JSZip.loadAsync(await (await fetch(url)).arrayBuffer());
      zipCache.clear();
      zipCache.set(path, zip);
    }
    const zip = zipCache.get(path);
    return Object.values(zip.files).filter((f) => !f.dir && IMG.test(f.name) && !/__MACOSX/.test(f.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((f) => ({ fetch: async () => URL.createObjectURL(await f.async('blob')) }));
  }
  const local = {
    id: 'local', name: 'This device',
    async pages(ch) {
      if (ch.images) return Promise.all(ch.images.map(async (p) => ({ url: (await wd.files.url(p)).url })));
      return zipPages(ch.path || ch.downloaded);
    },
    /** Groups picked files into series → chapters. */
    group(root, files) {
      const series = {};
      const dirOf = (p) => p.replace(/[\\/][^\\/]*$/, '');
      const nameOf = (p) => p.split(/[\\/]/).pop();
      const add = (sdir, ch) => { (series[sdir] ||= { path: sdir, title: nameOf(sdir), chapters: [] }).chapters.push(ch); };
      const imgDirs = {};
      for (const f of files) {
        if (/\.(cbz|zip)$/i.test(f.name)) add(dirOf(f.path), { name: f.name.replace(/\.[^.]+$/, ''), path: f.path });
        else if (IMG.test(f.name)) (imgDirs[dirOf(f.path)] ||= []).push(f.path);
      }
      for (const [d, imgs] of Object.entries(imgDirs)) {
        imgs.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        const parent = d === root ? d : dirOf(d);
        add(parent, { name: nameOf(d), images: imgs });
      }
      return Object.values(series).map((s) => {
        s.chapters.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        s.chapters.forEach((c, i) => { const m = c.name.match(/(?:ch(?:apter)?|#|c)\.?\s*(\d+(?:\.\d+)?)/i) || c.name.match(/(\d+(?:\.\d+)?)(?!.*\d)/); c.num = m ? String(+m[1]) : String(i + 1); });
        return s;
      });
    },
  };

  return { mangadex, komga, local, b64ToUrl, getJson };
})();
