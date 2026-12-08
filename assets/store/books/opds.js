/* OPDS 1.x (Atom) and OPDS 2.0 (JSON) catalog client.
 * load(url, auth) → {title, entries, next, search, groups}
 *   entry: {kind:'nav'|'book', title, href?, author, summary, cover, links:[{href,type,rel}], acquire:[{href,type,rel}], restricted, series, seriesIndex, language, issued}
 */
window.Opds = (() => {
  const wd = window.webdeck;
  const authHeader = (auth) => (auth && auth.user ? { Authorization: 'Basic ' + btoa(unescape(encodeURIComponent(`${auth.user}:${auth.pass || ''}`))) } : {});
  const abs = (h, base) => { try { return new URL(h, base).href; } catch { return h; } };
  const BOOK_TYPES = /epub\+zip|application\/pdf|x-cbz|comicbook\+zip|vnd\.comicbook|x-fictionbook|fb2|text\/plain|text\/html|application\/zip/i;
  const typeExt = (t, href) => {
    if (/epub/i.test(t) || /\.epub(\?|$)/i.test(href)) return 'epub';
    if (/pdf/i.test(t) || /\.pdf(\?|$)/i.test(href)) return 'pdf';
    if (/cbz|comicbook\+zip/i.test(t) || /\.cbz(\?|$)/i.test(href)) return 'cbz';
    if (/fictionbook|fb2/i.test(t) || /\.fb2(\?|$)/i.test(href)) return 'fb2';
    if (/text\/plain/i.test(t)) return 'txt';
    if (/text\/html/i.test(t)) return 'html';
    if (/kepub|mobi|azw|x-mobipocket/i.test(t)) return null;
    return null;
  };

  async function get(url, auth, accept) {
    const r = await wd.net.fetch(url, { timeout: 30, headers: { Accept: accept || 'application/atom+xml, application/opds+json, application/json;q=0.9, */*;q=0.5', ...authHeader(auth) } });
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error('The catalog asked for a user name and password (or rejected them).'), { code: 'auth' });
    if (!r.ok) throw new Error(`The catalog answered HTTP ${r.status}`);
    return r;
  }

  function parseAtom(xml, base) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror') || !doc.documentElement || !/feed|entry/i.test(doc.documentElement.localName)) return null;
    const kids = (el, name) => [...el.children].filter((c) => c.localName === name);
    const txt = (el, name) => (kids(el, name)[0] || {}).textContent || '';
    const linksOf = (el) => kids(el, 'link').map((l) => ({ href: abs(l.getAttribute('href') || '', base), type: l.getAttribute('type') || '', rel: l.getAttribute('rel') || '', title: l.getAttribute('title') || '', count: l.getAttribute('thr:count') || '' }));
    const root = doc.documentElement;
    const rootLinks = linksOf(root);
    const entries = (root.localName === 'entry' ? [root] : kids(root, 'entry')).map((e) => {
      const links = linksOf(e);
      const acquire = links.filter((l) => /acquisition/.test(l.rel) || (BOOK_TYPES.test(l.type) && !/image|thumbnail/.test(l.rel)));
      const cover = links.find((l) => /opds-spec.org\/image$|\/cover$|^cover$/.test(l.rel)) || links.find((l) => /image|thumbnail/.test(l.rel));
      const thumb = links.find((l) => /thumbnail/.test(l.rel)) || cover;
      const nav = links.find((l) => /navigation|opds-catalog|atom\+xml|opds\+json/.test(l.type) && !/acquisition|image|thumbnail|alternate$/.test(l.rel)) || (!acquire.length ? links.find((l) => /subsection|collection|related|alternate/.test(l.rel) && /xml|json/.test(l.type)) : null);
      const series = [...e.getElementsByTagName('*')].find((x) => /belongs-to-collection|series/.test(x.localName) || x.getAttribute('property') === 'belongs-to-collection');
      return {
        kind: acquire.length ? 'book' : 'nav',
        id: txt(e, 'id'),
        title: txt(e, 'title') || 'Untitled',
        author: kids(e, 'author').map((a) => txt(a, 'name')).filter(Boolean).join(', '),
        summary: (txt(e, 'summary') || txt(e, 'content')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400),
        cover: thumb ? thumb.href : null,
        href: nav ? nav.href : null,
        count: nav ? nav.count : '',
        acquire: acquire.map((l) => ({ ...l, ext: typeExt(l.type, l.href), restricted: /borrow|buy|subscribe|sample/.test(l.rel) })),
        issued: (txt(e, 'issued') || txt(e, 'published') || '').slice(0, 4),
        language: txt(e, 'language'),
        series: series ? series.getAttribute('name') || series.textContent : '',
        page: (links.find((l) => l.rel === 'alternate' && /html/.test(l.type)) || {}).href || null,
      };
    });
    const searchLink = rootLinks.find((l) => l.rel === 'search');
    return {
      title: txt(root, 'title') || 'Catalog',
      entries,
      next: (rootLinks.find((l) => l.rel === 'next') || {}).href || null,
      searchLink: searchLink || null,
      facets: rootLinks.filter((l) => /facet/.test(l.rel)).map((l) => ({ title: l.title, href: l.href })),
    };
  }

  function parseJson(j, base) {
    if (!j || typeof j !== 'object' || !(j.metadata || j.publications || j.navigation || j.groups)) return null;
    const pub = (p) => {
      const links = (p.links || []).map((l) => ({ href: abs(l.href, base), type: l.type || '', rel: [].concat(l.rel || '').join(' ') }));
      const acquire = links.filter((l) => /acquisition/.test(l.rel));
      const img = (p.images || [])[0];
      const m = p.metadata || {};
      const names = (v) => [].concat(v || []).map((a) => (typeof a === 'string' ? a : a.name)).filter(Boolean).join(', ');
      const ser = m.belongsTo && [].concat(m.belongsTo.series || [])[0];
      return {
        kind: acquire.length ? 'book' : 'nav', id: m.identifier || '', title: m.title || 'Untitled', author: names(m.author),
        summary: String(m.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400),
        cover: img ? abs(img.href, base) : null, href: acquire.length ? null : (links.find((l) => /json/.test(l.type)) || links[0] || {}).href,
        acquire: acquire.map((l) => ({ ...l, ext: typeExt(l.type, l.href), restricted: /borrow|buy|subscribe|sample/.test(l.rel) })),
        issued: String(m.published || '').slice(0, 4), language: [].concat(m.language || [])[0] || '',
        series: ser ? (typeof ser === 'string' ? ser : ser.name) : '', seriesIndex: ser && ser.position,
      };
    };
    const nav = (n) => ({ kind: 'nav', title: n.title || 'Untitled', href: abs(n.href, base), summary: '', acquire: [] });
    const groups = (j.groups || []).map((g) => ({ title: (g.metadata || {}).title || '', more: ((g.links || []).find((l) => l.rel === 'self') || {}).href, entries: [...(g.navigation || []).map(nav), ...(g.publications || []).map(pub)] }));
    const links = (j.links || []).map((l) => ({ ...l, href: abs(l.href, base) }));
    const search = links.find((l) => l.rel === 'search');
    return {
      title: (j.metadata || {}).title || 'Catalog',
      entries: [...(j.navigation || []).map(nav), ...(j.publications || []).map(pub)],
      groups: groups.filter((g) => g.entries.length),
      next: (links.find((l) => l.rel === 'next') || {}).href || null,
      searchLink: search ? { href: search.href, type: search.type || 'application/opds+json', templated: search.templated } : null,
      facets: [],
    };
  }

  async function load(url, auth) {
    const r = await get(url, auth);
    const text = r.text || '';
    let feed = null;
    if (/^\s*[{[]/.test(text)) { try { feed = parseJson(JSON.parse(text), r.url || url); } catch {} }
    else feed = parseAtom(text, r.url || url);
    if (!feed) {
      // A web page: look for <link rel="alternate" type="application/atom+xml;profile=opds-catalog">.
      const doc = new DOMParser().parseFromString(text, 'text/html');
      const l = [...doc.querySelectorAll('link[rel=alternate],link[rel=search]')].find((x) => /opds|atom/.test(x.getAttribute('type') || ''));
      if (l) return load(abs(l.getAttribute('href'), url), auth);
      throw new Error('That address is not an OPDS catalog.');
    }
    feed.url = r.url || url;
    return feed;
  }

  /** Builds a search URL from the catalog's search link (OpenSearch description or a URI template). */
  async function searchUrl(feed, q, auth) {
    const s = feed.searchLink;
    if (!s) return null;
    const fill = (tpl) => tpl.replace(/\{searchTerms\??\}|\{query\}/g, encodeURIComponent(q)).replace(/\{[^}]+\?\}/g, '').replace(/\{startPage\}/g, '1').replace(/\{count\}/g, '50');
    if (/opensearchdescription/.test(s.type)) {
      const r = await get(s.href, auth, 'application/opensearchdescription+xml');
      const doc = new DOMParser().parseFromString(r.text, 'application/xml');
      const urls = [...doc.getElementsByTagName('Url')];
      const u = urls.find((x) => /atom|opds/.test(x.getAttribute('type') || '')) || urls[0];
      return u ? abs(fill(u.getAttribute('template')), s.href) : null;
    }
    return abs(fill(s.href), feed.url);
  }

  return { load, searchUrl, authHeader };
})();
