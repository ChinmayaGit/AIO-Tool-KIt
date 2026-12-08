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
    try { return JSON.parse(r.text); }
    catch {
      const host = new URL(url).host;
      throw new Error(/challenge|captcha|cloudflare|just a moment/i.test(r.text || '') ? `${host} asked for a browser check instead of answering. Try again later.` : `${host} sent a web page instead of data (HTTP ${r.status}).`);
    }
  }
  const b64ToUrl = (b64, type) => URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: type || 'image/jpeg' }));

  // ======================================================================= MangaDex
  const mdTitle = (a) => a.title.en || (a.altTitles || []).map((t) => t.en).find(Boolean) || Object.values(a.title)[0] || 'Untitled';
  const mdCover = (m, size = 256) => { const c = (m.relationships || []).find((r) => r.type === 'cover_art'); return c && c.attributes ? `https://uploads.mangadex.org/covers/${m.id}/${c.attributes.fileName}.${size}.jpg` : null; };
  const mdPeople = (m, type) => [...new Set((m.relationships || []).filter((r) => r.type === type && r.attributes).map((r) => r.attributes.name))].join(', ');
  const mdItem = (m) => ({ sid: m.id, title: mdTitle(m.attributes), cover: mdCover(m), author: mdPeople(m, 'author'), status: m.attributes.status, year: m.attributes.year, rating: m.attributes.contentRating });
  // MangaDex sends anything that claims to be a browser (Toolkit's default User-Agent) to a bot
  // check, and asks API clients to name themselves instead.
  const MD_HEADERS = { 'User-Agent': 'AIOToolKit-Manga/2.2', Accept: 'application/json' };
  const mdJson = (url) => getJson(url, { headers: MD_HEADERS });
  let mdTags = null;
  const mangadex = {
    id: 'mangadex', name: 'MangaDex', lang: true, filters: true,
    async tags() {
      if (!mdTags) mdTags = (await mdJson(`${API}/manga/tag`)).data.map((t) => ({ id: t.id, name: t.attributes.name.en, group: t.attributes.group })).sort((a, b) => a.name.localeCompare(b.name));
      return mdTags;
    },
    async browse({ mode, query, page = 0, filters = {}, settings }) {
      const order = mode === 'latest' ? { 'order[latestUploadedChapter]': 'desc' } : mode === 'search' && query ? { 'order[relevance]': 'desc' } : { 'order[followedCount]': 'desc' };
      const d = await mdJson(`${API}/manga?${qs({
        limit: 24, offset: page * 24, title: mode === 'search' ? query : '', 'includes[]': ['cover_art', 'author'],
        'contentRating[]': settings.ratings, 'availableTranslatedLanguage[]': [settings.lang], hasAvailableChapters: 'true',
        'includedTags[]': filters.tags || [], 'excludedTags[]': filters.exclude || [], 'status[]': filters.status ? [filters.status] : [],
        'publicationDemographic[]': filters.demo ? [filters.demo] : [], ...order,
      })}`);
      return { items: d.data.map(mdItem), hasMore: d.offset + d.data.length < d.total };
    },
    async details(sid) {
      const [d, st] = await Promise.all([mdJson(`${API}/manga/${sid}?${qs({ 'includes[]': ['cover_art', 'author', 'artist'] })}`), mdJson(`${API}/statistics/manga/${sid}`).catch(() => null)]);
      const m = d.data, a = m.attributes;
      const s = st && st.statistics && st.statistics[sid];
      const rel = (m.relationships || []).filter((r) => r.type === 'manga');
      let related = [];
      if (rel.length) {
        try {
          const r = await mdJson(`${API}/manga?${qs({ 'ids[]': rel.slice(0, 20).map((x) => x.id), limit: 20, 'includes[]': ['cover_art'], 'contentRating[]': ['safe', 'suggestive', 'erotica'] })}`);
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
        const d = await mdJson(`${API}/manga/${sid}/feed?${qs({ limit: 500, offset, 'translatedLanguage[]': [settings.lang], 'order[volume]': 'asc', 'order[chapter]': 'asc', 'includes[]': ['scanlation_group'], 'contentRating[]': ['safe', 'suggestive', 'erotica', 'pornographic'] })}`);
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
      const d = await mdJson(`${API}/at-home/server/${ch.sid}`);
      const saver = settings.dataSaver;
      return (saver ? d.chapter.dataSaver : d.chapter.data).map((f) => ({ url: `${d.baseUrl}/${saver ? 'data-saver' : 'data'}/${d.chapter.hash}/${f}`, headers: MD_HEADERS }));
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
    return Object.values(zip.files).filter((f) => !f.dir && IMG.test(f.name) && !/(^|\/)(__MACOSX\/|\._)/.test(f.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((f) => ({ fetch: async () => URL.createObjectURL(await f.async('blob')) }));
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


  // ======================================================================= Internet Archive comics
  // Western comics in archive.org's public "comics" collection. Each readable file of an item
  // (CBZ/ZIP/CBR/CB7/PDF) is a chapter, so complete-run uploads read as a series.
  const IA = 'https://archive.org';
  const iaMeta = new Map();
  async function iaItem(id) {
    if (!iaMeta.has(id)) iaMeta.set(id, getJson(`${IA}/metadata/${encodeURIComponent(id)}`).catch((e) => { iaMeta.delete(id); throw e; }));
    return iaMeta.get(id);
  }
  const iaUrl = (id, name) => `${IA}/download/${encodeURIComponent(id)}/${name.split('/').map(encodeURIComponent).join('/')}`;
  const plain = (h) => String(h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').trim();
  const one = (v) => (Array.isArray(v) ? v[0] : v) || '';
  // Big archives are downloaded once into Cache/ and read from there; the last few are kept.
  const cacheFiles = [];
  async function cachedBlob(url, name) {
    const hit = cacheFiles.find((c) => c.url === url);
    if (hit) return (await fetch((await wd.files.url(hit.path)).url)).blob();
    const d = await wd.net.download(url, { name: name.replace(/[\\/:*?"<>|]/g, '_').slice(-120), subdir: 'Cache' });
    cacheFiles.push({ url, path: d.path });
    while (cacheFiles.length > 3) wd.files.remove(cacheFiles.shift().path).catch(() => {});
    return (await fetch((await wd.files.url(d.path)).url)).blob();
  }
  async function pdfPages(blob) {
    if (!window.pdfjsLib) throw new Error('PDF support is not loaded.');
    pdfjsLib.GlobalWorkerOptions.workerSrc = '/__webdeck/vendor/pdf.worker.min.js';
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
    return Array.from({ length: pdf.numPages }, (_, i) => ({
      fetch: async () => {
        const page = await pdf.getPage(i + 1);
        const vp = page.getViewport({ scale: Math.min(3, 1600 / page.getViewport({ scale: 1 }).width) });
        const c = document.createElement('canvas');
        c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        return URL.createObjectURL(await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)));
      },
    }));
  }
  const archive = {
    id: 'archive', name: 'Internet Archive Comics',
    async browse({ mode, query, page = 0 }) {
      const words = String(query || '').replace(/[^\p{L}\p{N}\s]+/gu, ' ').trim();
      const q = `collection:comics AND mediatype:texts AND NOT access-restricted-item:true${mode === 'search' && words ? ` AND (${words})` : ''}`;
      const d = await getJson(`${IA}/advancedsearch.php?${qs({ q, 'fl[]': ['identifier', 'title', 'creator', 'year'], 'sort[]': mode === 'latest' ? 'publicdate desc' : 'downloads desc', rows: 24, page: page + 1, output: 'json' })}`);
      const r = d.response;
      return { items: r.docs.map((b) => ({ sid: b.identifier, title: one(b.title) || b.identifier, cover: `${IA}/services/img/${b.identifier}`, author: [].concat(b.creator || []).join(', '), year: b.year })), hasMore: (page + 1) * 24 < r.numFound };
    },
    async details(sid) {
      const md = (await iaItem(sid)).metadata || {};
      return { title: one(md.title) || sid, cover: `${IA}/services/img/${sid}`, author: [].concat(md.creator || []).join(', '), description: plain(one(md.description)), status: '', year: md.year || (md.date || '').slice(0, 4), tags: [].concat(md.subject || []).flatMap((t) => String(t).split(/;\s*/)).filter(Boolean).slice(0, 12), url: `${IA}/details/${sid}`, related: [] };
    },
    async chapters(sid) {
      const meta = await iaItem(sid);
      const md = meta.metadata || {};
      const files = (meta.files || []).filter((f) => !f.private && f.source !== 'derivative' && f.source !== 'metadata');
      const kindOf = (n) => (/\.(cbz|zip)$/i.test(n) && !/_(jp2|daisy|images)\.zip$/i.test(n) ? 'zip' : /\.(cbr|rar|cb7|7z|cbt)$/i.test(n) ? 'archive' : /\.pdf$/i.test(n) && !/_text\.pdf$/i.test(n) ? 'pdf' : '');
      let list = files.filter((f) => kindOf(f.name)).map((f) => ({ name: f.name, kind: kindOf(f.name) }));
      // Prefer page archives over PDFs of the same issue.
      if (list.some((c) => c.kind !== 'pdf')) list = list.filter((c) => c.kind !== 'pdf');
      list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const date = md.publicdate || md.addeddate || md.date;
      if (!list.length) {
        const imgs = files.filter((f) => IMG.test(f.name) && !/^__ia_thumb|_itemimage|_thumb\.|^history\//i.test(f.name));
        if (imgs.length < 2) throw new Error('No readable comic pages in this archive.org item.');
        return [{ sid: `${sid}#images`, num: '1', vol: '', title: one(md.title) || sid, group: '', date, pages: imgs.length }];
      }
      return list.map((c, i) => {
        const base = c.name.split('/').pop().replace(/\.[^.]+$/, '');
        // Issue number = the last number outside (year) and [group] tags.
        const m = base.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').match(/(\d{1,4}(?:\.\d+)?)(?!.*\d)/);
        return { sid: `${sid}#${c.name}`, num: list.length === 1 ? '1' : m ? String(+m[1]) : String(i + 1), vol: '', title: list.length === 1 ? '' : base, group: '', date, file: c.name, kind: c.kind };
      });
    },
    async pages(ch) {
      const [id, ...rest] = ch.sid.split('#');
      const name = rest.join('#');
      if (name === 'images') {
        const meta = await iaItem(id);
        return (meta.files || []).filter((f) => f.source !== 'derivative' && IMG.test(f.name) && !/^__ia_thumb|_itemimage|_thumb\.|^history\//i.test(f.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((f) => ({ url: iaUrl(id, f.name) }));
      }
      const blob = await cachedBlob(iaUrl(id, name), `${id}-${name.split('/').pop()}`);
      if (/\.pdf$/i.test(name)) return pdfPages(blob);
      const pages = await window.ComicArchive.pages(blob);
      return pages.map((p) => ({ fetch: async () => URL.createObjectURL(p.blob) }));
    },
  };

  // ======================================================================= Suwayomi (keiyoushi / Mihon extensions)
  // Suwayomi-Server (MPL-2.0) runs Mihon extensions, such as the keiyoushi repository, on a
  // computer and serves them over GraphQL. Every installed extension source becomes a source here.
  const KEIYOUSHI = 'https://github.com/keiyoushi/extensions/raw/repo/index.pb';
  function suwayomi(server) {
    const base = server.url.replace(/\/+$/, '');
    const headers = server.user ? { Authorization: 'Basic ' + btoa(unescape(encodeURIComponent(`${server.user}:${server.pass || ''}`))) } : {};
    async function gql(query, variables = {}, timeout = 120) {
      let r;
      try {
        r = await wd.net.fetch(`${base}/api/graphql`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ query, variables }), timeout });
      } catch (e) { throw new Error(`Suwayomi server not reachable at ${base}. Is it running? (${e.message})`); }
      if (r.status === 401) throw new Error('Suwayomi asked for a user name and password.');
      if (!r.ok) throw new Error(`Suwayomi returned HTTP ${r.status}`);
      const d = r.json();
      if (d.errors && d.errors.length) throw Object.assign(new Error(d.errors[0].message), { gql: d.errors });
      return d.data;
    }
    const img = async (p) => {
      const r = await wd.net.fetch(/^https?:/.test(p) ? p : `${base}${p}`, { headers, as: 'base64', timeout: 90 });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return b64ToUrl(r.base64, (r.headers || {})['content-type']);
    };
    const cover = (u) => (u ? { path: u } : null);
    const STATUS = { ONGOING: 'ongoing', COMPLETED: 'completed', LICENSED: 'licensed', PUBLISHING_FINISHED: 'completed', CANCELLED: 'cancelled', ON_HIATUS: 'hiatus' };
    const MANGA = 'id title thumbnailUrl author artist description genre status realUrl';
    function source(srcId, meta = {}) {
      return {
        id: `suwa:${server._id}:${srcId}`, name: `${meta.displayName || meta.name || 'Extension'} (extension)`, auth: true, latest: meta.supportsLatest !== false,
        img,
        async browse({ mode, query, page = 0 }) {
          const type = mode === 'search' && query ? 'SEARCH' : mode === 'latest' && meta.supportsLatest !== false ? 'LATEST' : 'POPULAR';
          const d = await gql(`mutation($input: FetchSourceMangaInput!) { fetchSourceManga(input: $input) { hasNextPage mangas { id title thumbnailUrl author status } } }`, { input: { source: String(srcId), type, page: page + 1, query: type === 'SEARCH' ? query : null } });
          const r = d.fetchSourceManga;
          return { items: r.mangas.map((m) => ({ sid: String(m.id), title: m.title, cover: cover(m.thumbnailUrl), author: m.author || '', status: STATUS[m.status] || '' })), hasMore: r.hasNextPage };
        },
        async details(sid) {
          const m = (await gql(`mutation($input: FetchMangaInput!) { fetchManga(input: $input) { manga { ${MANGA} } } }`, { input: { id: +sid } })).fetchManga.manga;
          return { title: m.title, cover: cover(m.thumbnailUrl), author: m.author || '', artist: m.artist || '', description: m.description || '', status: STATUS[m.status] || '', tags: m.genre || [], url: m.realUrl || '', related: [] };
        },
        async chapters(sid) {
          const d = await gql(`mutation($input: FetchChaptersInput!) { fetchChapters(input: $input) { chapters { id name chapterNumber uploadDate scanlator sourceOrder pageCount } } }`, { input: { mangaId: +sid } });
          return d.fetchChapters.chapters.slice().sort((a, b) => b.sourceOrder - a.sourceOrder).map((c) => ({
            sid: String(c.id), num: c.chapterNumber >= 0 ? String(+(+c.chapterNumber).toFixed(2)) : '', vol: '', title: c.name || '', group: c.scanlator || '',
            date: +c.uploadDate ? new Date(+c.uploadDate).toISOString() : null, pages: c.pageCount > 0 ? c.pageCount : undefined,
          }));
        },
        async pages(ch) {
          const d = await gql(`mutation($input: FetchChapterPagesInput!) { fetchChapterPages(input: $input) { pages } }`, { input: { chapterId: +ch.sid } });
          return d.fetchChapterPages.pages.map((u) => ({ fetch: () => img(u) }));
        },
      };
    }
    return {
      base, img, gql, source,
      async info() { return (await gql('query { aboutServer { name version buildType } }')).aboutServer; },
      async sources() {
        const d = await gql('query { sources { nodes { id name lang displayName isNsfw supportsLatest iconUrl } } }');
        return d.sources.nodes.filter((x) => String(x.id) !== '0').sort((a, b) => a.displayName.localeCompare(b.displayName));
      },
      async extensions(refresh) {
        const F = 'pkgName name lang versionName isInstalled hasUpdate isNsfw iconUrl';
        if (refresh) return (await gql(`mutation { fetchExtensions(input: {}) { extensions { ${F} } } }`, {}, 180)).fetchExtensions.extensions;
        return (await gql(`query { extensions { nodes { ${F} } } }`)).extensions.nodes;
      },
      async setExtension(pkgName, patch) {
        const d = await gql('mutation($input: UpdateExtensionInput!) { updateExtension(input: $input) { extension { pkgName isInstalled hasUpdate } } }', { input: { id: pkgName, patch } }, 300);
        return d.updateExtension.extension;
      },
      /** Adds the keiyoushi repository. Newer servers take it as an extension store; older ones as a repo setting. */
      async addKeiyoushi() {
        try {
          await gql('mutation($input: AddExtensionStoreInput!) { addExtensionStore(input: $input) { extensionStore { indexUrl } } }', { input: { indexUrl: KEIYOUSHI } }, 120);
          return 'store';
        } catch (e) {
          if (!/addExtensionStore|Cannot query field|Unknown type|FieldUndefined|ValidationError/i.test(e.message + JSON.stringify(e.gql || ''))) throw e;
        }
        const repos = (await gql('query { settings { extensionRepos } }')).settings.extensionRepos || [];
        if (!repos.includes(KEIYOUSHI)) await gql('mutation($input: SetSettingsInput!) { setSettings(input: $input) { settings { extensionRepos } } }', { input: { settings: { extensionRepos: [...repos, KEIYOUSHI] } } });
        return 'repo';
      },
      async test() { await gql('query { sources { totalCount } }'); },
    };
  }

  return { mangadex, komga, local, archive, suwayomi, KEIYOUSHI, b64ToUrl, getJson };
})();
