/* Free-library search adapters. Each returns [{source, id, title, author, year, cover, formats?, resolve?}]. */
window.BookSources = (() => {
  const wd = window.webdeck;
  const json = async (url) => { const r = await wd.net.fetch(url, { timeout: 40 }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };

  /** Finds downloadable, non-lending files of an Internet Archive item. */
  async function iaFormats(identifier) {
    const meta = await json(`https://archive.org/metadata/${encodeURIComponent(identifier)}`);
    if (meta.metadata && String(meta.metadata['access-restricted-item']) === 'true') throw new Error('This copy is lending-only on archive.org (borrow it there).');
    const files = (meta.files || []).filter((f) => !f.private);
    const md = meta.metadata || {};
    const url0 = (f) => `https://archive.org/download/${encodeURIComponent(identifier)}/${f.name.split('/').map(encodeURIComponent).join('/')}`;
    // Comics: the archive's own EPUB/TXT for these is OCR of speech bubbles (nearly empty),
    // so use the uploaded pages instead.
    const isComic = [].concat(md.collection || []).some((c) => /comic/i.test(c)) || files.some((f) => /\.(cbz|cbr)$/i.test(f.name)) || /\bcomic/i.test([].concat(md.subject || []).join(' '));
    if (isComic) {
      const orig = files.filter((f) => f.source !== 'derivative' && f.source !== 'metadata');
      const by = (re) => orig.filter((f) => re.test(f.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const cbz = by(/\.cbz$/i)[0], zip = by(/\.zip$/i).find((f) => !/_(jp2|daisy|images)\.zip$/i.test(f.name));
      const pdf = by(/\.pdf$/i).find((f) => !/_text\.pdf$/i.test(f.name)), cbr = by(/\.(cbr|rar|cb7|7z)$/i)[0];
      const images = by(/\.(jpe?g|png|webp|gif)$/i).filter((f) => !/^__ia_thumb|_itemimage|_thumb\.|^history\//i.test(f.name));
      const out = [];
      if (cbz) out.push({ type: 'cbz', url: url0(cbz), size: +cbz.size || 0 });
      else if (zip) out.push({ type: 'cbz', url: url0(zip), size: +zip.size || 0 });
      if (pdf) out.push({ type: 'pdf', url: url0(pdf), size: +pdf.size || 0 });
      // A CBR is fetched whole and unpacked on the device (archive.org's per-page extraction is very slow).
      if (!out.length && cbr) out.push({ type: 'cbr', url: url0(cbr), size: +cbr.size || 0 });
      if (!out.length && images.length >= 2) out.push({ type: 'cbz', pages: images.map(url0) });
      if (!out.length) throw new Error('No readable comic pages in this archive.org item.');
      return out;
    }
    const pick = (re) => files.find((f) => re.test(f.name));
    const out = [];
    const epub = pick(/\.epub$/i), pdf = pick(/\.pdf$/i) , txt = pick(/_djvu\.txt$|\.txt$/i);
    const url = (f) => `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(f.name)}`;
    if (epub) out.push({ type: 'epub', url: url(epub), size: +epub.size || 0 });
    if (pdf) out.push({ type: 'pdf', url: url(pdf), size: +pdf.size || 0 });
    if (txt) out.push({ type: 'txt', url: url(txt), size: +txt.size || 0 });
    if (!out.length) throw new Error('No downloadable e-book files in this item.');
    return out;
  }

  const sources = {
    gutenberg: {
      label: 'Project Gutenberg',
      async search(q) {
        const d = await json(`https://gutendex.com/books/?search=${encodeURIComponent(q)}`);
        return this.fromGutendex(d);
      },
      fromGutendex(d) {
        return d.results.slice(0, 24).map((b) => {
          const f = b.formats || {};
          const formats = [];
          const epub = f['application/epub+zip'];
          if (epub) formats.push({ type: 'epub', url: epub });
          const txt = Object.keys(f).find((k) => k.startsWith('text/plain'));
          if (txt && !/\.zip$/.test(f[txt])) formats.push({ type: 'txt', url: f[txt] });
          return {
            source: 'gutenberg', id: 'pg' + b.id, title: b.title,
            author: (b.authors || []).map((a) => a.name.split(', ').reverse().join(' ')).join(', '),
            year: null, cover: f['image/jpeg'] || null, formats, page: `https://www.gutenberg.org/ebooks/${b.id}`,
            extra: `${(b.download_count || 0).toLocaleString()} downloads`,
          };
        }).filter((b) => b.formats.length);
      },
    },
    standard: {
      label: 'Standard Ebooks',
      // The OPDS/"all" feeds need a patron login now, so search the public catalog page instead.
      async search(q) {
        const r = await wd.net.fetch(`https://standardebooks.org/ebooks?query=${encodeURIComponent(q)}&per-page=24`, { timeout: 25 });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const doc = new DOMParser().parseFromString(r.text, 'text/html');
        return [...doc.querySelectorAll('li[typeof="schema:Book"]')].map((li) => {
          const about = li.getAttribute('about');
          const names = [...li.querySelectorAll('[property="schema:name"]')].map((x) => x.textContent.trim());
          const img = li.querySelector('img');
          return seBook(about, names[0], names.slice(1).join(', '), img ? new URL(img.getAttribute('src'), 'https://standardebooks.org').href : null);
        }).filter((b) => b.title);
      },
    },
    openlibrary: {
      label: 'Open Library',
      async search(q) {
        const d = await json(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&fields=key,title,author_name,first_publish_year,ia,ebook_access,cover_i&limit=40`);
        return d.docs.filter((b) => b.ebook_access === 'public' && (b.ia || []).length).slice(0, 20).map((b) => ({
          source: 'openlibrary', id: 'ol' + b.key, title: b.title, author: (b.author_name || []).join(', '), year: b.first_publish_year || null,
          cover: b.cover_i ? `https://covers.openlibrary.org/b/id/${b.cover_i}-M.jpg` : null,
          page: `https://openlibrary.org${b.key}`, ia: b.ia, resolve: async () => {
            for (const id of b.ia.slice(0, 4)) { try { return await iaFormats(id); } catch (_) { /* try the next scan */ } }
            throw new Error('No freely downloadable copy found.');
          },
        }));
      },
    },
    archive: {
      label: 'Internet Archive',
      async search(q) {
        // Quotes, colons and brackets are search syntax on archive.org; plain words find the same items.
        const words = q.replace(/[^\p{L}\p{N}\s]+/gu, ' ').trim() || q;
        const query = `(${words}) AND mediatype:texts AND NOT access-restricted-item:true`;
        const d = await json(`https://archive.org/advancedsearch.php?q=${encodeURIComponent(query)}&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=year&fl[]=downloads&sort[]=downloads+desc&rows=20&output=json`);
        return d.response.docs.map((b) => ({
          source: 'archive', id: 'ia' + b.identifier, title: Array.isArray(b.title) ? b.title[0] : b.title,
          author: [].concat(b.creator || []).join(', '), year: b.year || null,
          cover: `https://archive.org/services/img/${b.identifier}`, page: `https://archive.org/details/${b.identifier}`,
          extra: b.downloads ? `${(+b.downloads).toLocaleString()} downloads` : '', resolve: () => iaFormats(b.identifier),
        }));
      },
    },
  };
  /** Standard Ebooks hands out downloads through a page that refreshes to a tokenised file URL. */
  function seBook(about, title, author, cover) {
    const slug = about.replace(/^\/ebooks\//, '').split('/').join('_');
    return {
      source: 'standard', id: 'se' + about, title, author, year: null, cover, page: `https://standardebooks.org${about}`, extra: 'Carefully formatted edition',
      resolve: async () => {
        const url = `https://standardebooks.org${about}/downloads/${slug}.epub`;
        const r = await wd.net.fetch(url, { timeout: 25, maxBytes: 200000 });
        if (/epub\+zip/.test((r.headers || {})['content-type'] || '')) return [{ type: 'epub', url }];
        const m = (r.text || '').match(/http-equiv="refresh"[^>]*url=([^"]+)"/i);
        if (!m) throw new Error('Standard Ebooks did not offer a download link.');
        return [{ type: 'epub', url: new URL(m[1].replace(/&amp;/g, '&'), 'https://standardebooks.org').href }];
      },
    };
  }

  /** Front page shelves for Discover. */
  const front = {
    async newest() {
      const r = await wd.net.fetch('https://standardebooks.org/feeds/atom/new-releases', { timeout: 25 });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const doc = new DOMParser().parseFromString(r.text, 'application/xml');
      return [...doc.getElementsByTagName('entry')].slice(0, 24).map((e) => {
        const links = [...e.getElementsByTagName('link')];
        const page = links.find((l) => l.getAttribute('rel') === 'alternate');
        const about = page ? new URL(page.getAttribute('href')).pathname : '';
        const thumb = [...e.getElementsByTagName('*')].find((x) => x.localName === 'thumbnail' || (x.localName === 'link' && /thumbnail/.test(x.getAttribute('rel') || '')));
        const img = thumb ? thumb.getAttribute('url') || thumb.getAttribute('href') : null;
        const b = seBook(about, e.getElementsByTagName('title')[0]?.textContent || '', [...e.getElementsByTagName('author')].map((a) => a.getElementsByTagName('name')[0]?.textContent).filter(Boolean).join(', '), img);
        b.summary = (e.getElementsByTagName('summary')[0]?.textContent || '').trim();
        return b;
      }).filter((b) => b.title && b.page);
    },
    async topic(t) {
      const d = await json(`https://gutendex.com/books/?topic=${encodeURIComponent(t)}&languages=en`);
      return sources.gutenberg.fromGutendex(d).slice(0, 24);
    },
  };
  return { sources, front };
})();
